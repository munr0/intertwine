import { basename, dirname, resolve } from 'node:path';
import * as vscode from 'vscode';
import { readSize } from '../core/changes.ts';
import { Git } from '../core/git.ts';
import { findDirs, readGraph, type GitDirs, type GraphCache } from '../core/graph.ts';
import { findMoves } from '../core/match.ts';
import type { FromWebview, Graph, ToWebview } from '../protocol.ts';
import { openChanges, titleOf } from './diff.ts';
import { Fetcher } from './fetcher.ts';
import type { GitApi, Repository } from './git-api.ts';
import { switchBranch } from './switch.ts';
import { Triggers } from './triggers.ts';
import { GraphView } from './view.ts';

interface Repo { git: Git; dirs: GitDirs; source: Repository; cache: GraphCache }

/** What is on screen, and what it was read from. Replaced as a whole, so its parts always belong together. */
interface Shown {
	repo?: Repo;
	graph?: Graph;
	/** A repo that the view offers to open. */
	offered?: string;
}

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

async function copy(hash: string): Promise<void> {
	await vscode.env.clipboard.writeText(hash);
	vscode.window.setStatusBarMessage(`$(check) Copied ${hash.slice(0, 7)}`, 3000);
}

/** Ties the repo to the view: reads the graph, sends it, and acts on what comes back. */
export class Controller implements vscode.Disposable {
	private readonly api: GitApi;
	private readonly view: GraphView;
	private readonly triggers = new Triggers(
		restart => this.refresh(restart),
		// If they could reach the remote, so may the next background fetch.
		command => /\b(fetch|pull|push)\b/.test(command) && this.fetcher.retry(),
		() => {
			if (!this.view.visible && vscode.workspace.getConfiguration('intertwine').get<boolean>('openOnGitCommand')) void this.view.reveal();
		},
	);
	private readonly fetcher = new Fetcher(() => this.refresh(), () => this.triggers.busy);
	private readonly subscriptions: vscode.Disposable[] = [];
	/** The repo that is watched. While it is being read, another can still be on screen. */
	private repo?: Repo;
	private shown: Shown = {};
	/** The repo around the active terminal's folder, whether VS Code has opened it or not. */
	private terminal?: { folder: string; dirs: Promise<GitDirs | undefined> };
	/** Listens to VS Code's own view of the repo. */
	private following?: vscode.Disposable;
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
				if (visible) return this.refresh();
				this.running?.abort();
				this.fetcher.follow(undefined);
			}),
			api.onDidChangeState(() => this.refresh()),
			api.onDidOpenRepository(() => this.reopened()),
			api.onDidCloseRepository(() => this.reopened()),
			// Another terminal, or another folder in the same one, can mean another repo.
			vscode.window.onDidChangeActiveTerminal(() => this.moved()),
			vscode.window.onDidChangeTerminalShellIntegration(({ terminal }) => terminal === vscode.window.activeTerminal && this.moved()),
			vscode.window.tabGroups.onDidChangeTabs(() => this.markOpened()),
			vscode.window.tabGroups.onDidChangeTabGroups(() => this.markOpened()),
			// From the menu of a row, which passes on what the row says about itself.
			vscode.commands.registerCommand('intertwine.copyHash', (row?: { hash?: string }) => row?.hash && copy(row.hash)),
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
			.catch((error: unknown): [Shown, ToWebview] => [{}, { type: 'empty', text: `Git could not read this repo: ${error instanceof Error ? error.message : String(error)}` }])
			.then(next => {
				if (!next || running.signal.aborted) return;
				const [shown, message] = next;
				// Whatever asked for this read, a command can have started moving commits before or during it.
				if (this.triggers.unsettled(shown.graph?.operation)) {
					this.triggers.soon();
					return;
				}
				this.triggers.shown();
				this.shown = shown;
				this.fetcher.follow(shown.repo?.git);
				this.post(message);
				this.markOpened();
			})
			.finally(() => {
				this.running = undefined;
				if (!this.again) return;
				this.again = false;
				this.refresh();
			});
	}

	/** Finds the repo to show, and reads it. `undefined` while VS Code is still looking for repos. */
	private async read(signal: AbortSignal): Promise<[Shown, ToWebview] | undefined> {
		if (this.api.state !== 'initialized') return undefined;
		const here = await this.terminalDirs();
		const repo = await this.pickRepo(here);
		if (!repo) {
			const open = (here ?? await this.workspaceDirs())?.root;
			const text = open ? `VS Code hasn't opened the Git repo that this folder is in: ${open}` : 'Open a folder with a Git repo to see its graph.';
			return [{ offered: open }, { type: 'empty', text, open }];
		}
		const { answered } = this;
		const settings = vscode.workspace.getConfiguration('intertwine', repo.source.rootUri);
		const graph = await readGraph(repo.git, repo.dirs, {
			trunk: settings.get<string>('trunk')?.trim(),
			trunkContext: settings.get<number>('trunkContext'),
			cache: repo.cache,
			signal,
		});
		const elsewhere = here && here.root !== repo.dirs.root ? here.root : undefined;
		const name = this.api.repositories.length > 1 ? this.nameOf(repo.source) : undefined;
		const shown: Shown = { repo, graph, offered: elsewhere };
		if (!graph) return [shown, { type: 'empty', text: await this.whyEmpty(repo.git, name) }];
		const last = this.shown.graph;
		const moves = last && last !== graph && last.root === graph.root ? await findMoves(repo.git, last.commits, graph.commits, signal, repo.cache.patches) : [];
		return [shown, { type: 'graph', graph, moves, answered, repo: name, elsewhere, stale: this.fetcher.staleOf(repo.git) }];
	}

	/** Finds the commit in view by the name of its tab, so this also works for tabs from before a reload. */
	private markOpened(): void {
		const names = vscode.window.tabGroups.all.flatMap(({ activeTab }) => activeTab?.label ?? []);
		const commit = this.shown.graph?.commits.find(commit => !commit.gap && names.some(name => name.startsWith(titleOf(commit))));
		this.view.tell({ type: 'opened', hash: commit?.hash });
	}

	private post(message: ToWebview): void {
		// The same graph once more, now without the moves that led to it, is nothing new.
		const text = JSON.stringify({ ...message, moves: undefined });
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
		if (!this.shown.offered) return;
		const opened = await this.api.openRepository(vscode.Uri.file(this.shown.offered));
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
		return this.repo = { git, dirs, source, cache: {} };
	}

	private async act(message: FromWebview): Promise<void> {
		try {
			if (message.type === 'ready') this.markOpened();
			if (message.type === 'open-repo') await this.openOffered();
			if (message.type === 'copy') await copy(message.hash);
			const { repo, graph } = this.shown;
			if (!repo || !graph) return;
			const { git, dirs, source } = repo;
			if (message.type === 'open') {
				const commit = graph.commits.find(item => item.hash === message.hash);
				if (commit) await openChanges(this.api, git, dirs.root, commit);
			} else if (message.type === 'count') {
				this.view.tell({ type: 'counted', hash: message.hash, size: await readSize(git, message.hash) });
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
