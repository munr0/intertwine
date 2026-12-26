import { basename, dirname, resolve } from 'node:path';
import * as vscode from 'vscode';
import { Git } from '../core/git.ts';
import { findDirs, readGraph, type GitDirs } from '../core/graph.ts';
import { matchCommits } from '../core/match.ts';
import type { FromWebview, Graph, ToWebview } from '../protocol.ts';
import { openChanges } from './diff.ts';
import { Fetcher } from './fetcher.ts';
import type { GitApi, Repository } from './git-api.ts';
import { switchBranch } from './switch.ts';
import { Triggers } from './triggers.ts';
import { GraphView } from './view.ts';

interface Repo { git: Git; dirs: GitDirs; source: Repository }

/** Where the active terminal is, if that is known and on this computer. */
function terminalFolder(): string | undefined {
	const terminal = vscode.window.activeTerminal;
	const created = terminal && 'cwd' in terminal.creationOptions ? terminal.creationOptions.cwd : undefined;
	const folder = terminal?.shellIntegration?.cwd ?? (typeof created === 'string' ? vscode.Uri.file(created) : created);
	return folder?.scheme === 'file' ? folder.fsPath : undefined;
}

function samePath(a: string, b: string): boolean {
	const plain = (path: string) => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);
	return plain(a) === plain(b);
}

/** Ties the repo to the view: reads the graph, sends it, and acts on what comes back. */
export class Controller implements vscode.Disposable {
	private readonly api: GitApi;
	private readonly view: GraphView;
	private readonly triggers = new Triggers(
		restart => this.refresh(restart),
		// If they could reach the remote, so may the next background fetch.
		command => /\b(fetch|pull|push)\b/.test(command) && this.fetcher.retry(),
	);
	private readonly fetcher = new Fetcher(() => this.refresh(), () => this.triggers.busy);
	private readonly subscriptions: vscode.Disposable[] = [];
	private repo?: Repo;
	/** The repo around the active terminal's folder, whether VS Code has opened it or not. */
	private terminal?: { folder: string; dirs: Promise<GitDirs | undefined> };
	/** A repo that the view offers to open. */
	private offered?: string;
	/** Listens to VS Code's own view of the repo. */
	private following?: vscode.Disposable;
	private graph?: Graph;
	/** Stops the refresh that is running. `again` is set when another is wanted after it. */
	private running?: AbortController;
	private again = false;
	/** The last switch that was asked for, and the last that finished. */
	private asked = 0;
	private answered = 0;
	/** The last message sent, to stay quiet when nothing has changed. */
	private sent = '';
	/** Switches run one at a time. When they overlap, VS Code's Git extension can report success on the wrong branch. */
	private switching: Promise<unknown> = Promise.resolve();

	constructor(api: GitApi, view: GraphView) {
		this.api = api;
		this.view = view;
		this.subscriptions.push(
			this.triggers,
			this.fetcher,
			view.onMessage(message => void this.act(message)),
			view.onVisible(visible => {
				if (visible) this.refresh();
				else this.fetcher.follow(undefined);
			}),
			api.onDidChangeState(() => this.refresh()),
			api.onDidOpenRepository(() => this.reopened()),
			api.onDidCloseRepository(() => this.reopened()),
			// Another terminal, or another folder in the same one, can mean another repo.
			vscode.window.onDidChangeActiveTerminal(() => this.moved()),
			vscode.window.onDidChangeTerminalShellIntegration(({ terminal }) => terminal === vscode.window.activeTerminal && this.moved()),
			vscode.workspace.onDidChangeConfiguration(event => {
				if (!event.affectsConfiguration('intertwine')) return;
				this.refresh();
				this.fetcher.schedule();
			}),
		);
		this.refresh();
	}

	/**
	 * Reads the graph again. If a read is running, another follows it. `restart` drops the running one instead,
	 * when it is known to be out of date. File events alone don't say that: they can arrive long after the change.
	 */
	refresh(restart = false): void {
		if (!this.view.visible) return;
		if (this.running) {
			if (restart) this.running.abort();
			this.again = true;
			return;
		}
		const running = this.running = new AbortController();
		void this.read(running.signal)
			.catch(error => {
				if (running.signal.aborted) return;
				this.post({ type: 'empty', text: `Git could not read this repo: ${error instanceof Error ? error.message : String(error)}` });
			})
			.finally(() => {
				this.running = undefined;
				if (!this.again) return;
				this.again = false;
				this.refresh();
			});
	}

	private async read(signal: AbortSignal): Promise<void> {
		if (this.api.state !== 'initialized') return;
		const here = await this.terminalDirs();
		const repo = await this.pickRepo(here);
		if (!repo) {
			this.graph = undefined;
			const open = this.offered = (here ?? await this.workspaceDirs())?.root;
			this.post(open ? { type: 'empty', text: `VS Code hasn't opened the Git repo that this folder is in: ${open}`, open }
				: { type: 'empty', text: 'Open a folder with a Git repo to see its graph.' });
			return;
		}
		const { answered } = this;
		const settings = vscode.workspace.getConfiguration('intertwine', repo.source.rootUri);
		const graph = await readGraph(repo.git, repo.dirs, {
			trunk: settings.get<string>('trunk')?.trim(),
			trunkContext: settings.get<number>('trunkContext'),
			signal,
		});
		const moves = graph && this.graph?.root === graph.root ? await matchCommits(repo.git, this.graph.commits, graph.commits, signal) : [];
		if (signal.aborted) return;
		this.graph = graph;
		const elsewhere = this.offered = here && here.root !== repo.dirs.root ? here.root : undefined;
		if (this.view.visible) this.fetcher.follow(repo.git);
		const name = this.api.repositories.length > 1 ? this.nameOf(repo.source) : undefined;
		this.post(graph ? { type: 'graph', graph, moves, answered, repo: name, elsewhere, stale: this.fetcher.stale } : { type: 'empty', text: await this.whyEmpty(repo.git, name) });
	}

	private post(message: ToWebview): void {
		const text = JSON.stringify(message);
		if (text === this.sent) return;
		this.sent = text;
		this.view.post(message);
	}

	private moved(): void {
		if (terminalFolder() !== this.terminal?.folder) this.refresh();
	}

	private reopened(): void {
		this.terminal = undefined;
		this.refresh();
	}

	/** Git knows best which repo a folder is in: a worktree, for one, can be inside the folder of another. */
	private async terminalDirs(): Promise<GitDirs | undefined> {
		const folder = terminalFolder();
		if (!folder) return this.terminal = undefined;
		if (folder !== this.terminal?.folder) this.terminal = { folder, dirs: this.dirsAround(folder) };
		const { terminal } = this;
		const dirs = await terminal.dirs;
		// Ask again next time, because it can become one.
		if (!dirs && this.terminal === terminal) this.terminal = undefined;
		return dirs;
	}

	private dirsAround(folder: string): Promise<GitDirs | undefined> {
		// The folder may be gone by now, which isn't worth a word.
		return findDirs(new Git(folder, this.api.git.path)).catch(() => undefined);
	}

	/** The repo of an open folder, when VS Code found it but didn't open it, such as one that starts further up. */
	private async workspaceDirs(): Promise<GitDirs | undefined> {
		for (const { uri } of vscode.workspace.workspaceFolders ?? []) {
			const dirs = uri.scheme === 'file' && await this.dirsAround(uri.fsPath);
			if (dirs) return dirs;
		}
		return undefined;
	}

	/** The folder's name, with the one above it when another repo has the same name. */
	private nameOf(repo: Repository): string {
		const name = basename(repo.rootUri.fsPath);
		const alike = this.api.repositories.filter(other => basename(other.rootUri.fsPath) === name);
		return alike.length > 1 ? `${basename(dirname(repo.rootUri.fsPath))}/${name}` : name;
	}

	private async whyEmpty(git: Git, name: string | undefined): Promise<string> {
		const [branch, others] = await Promise.all([git.maybe(['symbolic-ref', '--short', 'HEAD']), git.maybe(['for-each-ref', '--count=1', 'refs/heads'])]);
		const where = name ? ` in ${name}` : '';
		return others?.trim() ? `No commits on ${branch?.trim() ?? 'this branch'}${where} yet. The graph starts with your first one. To go back, use git switch.`
			: `No commits${where} yet. The graph starts with your first one.`;
	}

	/** The repo of the active terminal, else the one already shown, else the first. */
	private findSource(here: GitDirs | undefined): Repository | undefined {
		const { repositories } = this.api;
		return repositories.find(repo => here && samePath(repo.rootUri.fsPath, here.root))
			?? repositories.find(repo => repo.rootUri.toString() === this.repo?.source.rootUri.toString())
			?? repositories[0];
	}

	/** Opens the repo that was offered, which makes it show up in the Source Control view too. */
	private async openOffered(): Promise<void> {
		if (!this.offered) return;
		const opened = await this.api.openRepository(vscode.Uri.file(this.offered));
		// Older versions of VS Code only open a repo further up after asking.
		if (!opened) await vscode.commands.executeCommand('git.openRepositoriesInParentFolders');
	}

	private async pickRepo(here: GitDirs | undefined): Promise<Repo | undefined> {
		const source = this.findSource(here);
		if (!source) return this.repo = undefined;
		// The API wraps each repo in a new object every time, so compare folders.
		if (source.rootUri.toString() === this.repo?.source.rootUri.toString()) return this.repo;
		const git = new Git(source.rootUri.fsPath, this.api.git.path);
		const dirs = await findDirs(git);
		this.following?.dispose();
		if (!dirs) return this.repo = undefined;
		this.following = source.state.onDidChange(() => this.triggers.soon());
		this.triggers.watch(dirs);
		return this.repo = { git, dirs, source };
	}

	private async act(message: FromWebview): Promise<void> {
		try {
			if (message.type === 'ready') this.refresh();
			if (message.type === 'open-repo') await this.openOffered();
			if (!this.repo || !this.graph) return;
			const { git, dirs, source } = this.repo;
			if (message.type === 'open') {
				const commit = this.graph.commits.find(item => item.hash === message.hash);
				if (commit) await openChanges(this.api, git, dirs.root, commit);
				if (message.stay) await vscode.commands.executeCommand(`${GraphView.id}.focus`);
			} else if (message.type === 'switch') {
				this.asked = message.id;
				// A newer pick replaces the ones still waiting.
				const turn = this.switching.then(() => message.id === this.asked ? switchBranch(source, git, message.branch) : undefined);
				this.switching = turn.catch(() => undefined);
				await turn;
			}
		} catch (error) {
			void vscode.window.showErrorMessage(`Intertwine: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			// Whatever happened, the dropdown goes back to the branch that is really checked out.
			if (message.type === 'switch') {
				this.answered = Math.max(this.answered, message.id);
				this.refresh();
			}
		}
	}

	dispose(): void {
		this.following?.dispose();
		for (const subscription of this.subscriptions) subscription.dispose();
	}
}
