import { basename } from 'node:path';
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
			api.onDidOpenRepository(() => this.refresh()),
			api.onDidCloseRepository(() => this.refresh()),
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
		const repo = await this.pickRepo();
		if (!repo) {
			this.graph = undefined;
			this.post({ type: 'empty', text: 'Open a folder with a Git repo to see its graph.' });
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
		if (this.view.visible) this.fetcher.follow(repo.git);
		const repoName = this.api.repositories.length > 1 ? basename(repo.dirs.root) : undefined;
		this.post(graph ? { type: 'graph', graph, moves, answered, repo: repoName, stale: this.fetcher.stale } : { type: 'empty', text: 'No commits yet. The graph starts with your first one.' });
	}

	private post(message: ToWebview): void {
		const text = JSON.stringify(message);
		if (text === this.sent) return;
		this.sent = text;
		this.view.post(message);
	}

	private moved(): void {
		if (this.findSource()?.rootUri.toString() !== this.repo?.source.rootUri.toString()) this.refresh();
	}

	/** The repo of the active terminal, else the one already shown, else the first. */
	private findSource(): Repository | undefined {
		const { repositories } = this.api;
		const terminal = vscode.window.activeTerminal;
		const created = terminal && 'cwd' in terminal.creationOptions ? terminal.creationOptions.cwd : undefined;
		const folder = terminal?.shellIntegration?.cwd ?? (typeof created === 'string' ? vscode.Uri.file(created) : created);
		const key = (uri: vscode.Uri) => process.platform === 'win32' ? `${uri.fsPath}\\`.toLowerCase() : `${uri.fsPath}/`;
		// The deepest one, because a repo can be inside another.
		const around = folder ? repositories.filter(repo => key(folder).startsWith(key(repo.rootUri))) : [];
		return around.sort((a, b) => b.rootUri.fsPath.length - a.rootUri.fsPath.length)[0]
			?? repositories.find(repo => repo.rootUri.toString() === this.repo?.source.rootUri.toString())
			?? repositories[0];
	}

	private async pickRepo(): Promise<Repo | undefined> {
		const source = this.findSource();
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
