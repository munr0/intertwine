import * as vscode from 'vscode';
import { Git } from '../core/git.ts';
import { findDirs, readGraph, type GitDirs } from '../core/graph.ts';
import type { FromWebview, Graph } from '../protocol.ts';
import { openChanges } from './diff.ts';
import type { GitApi, Repository } from './git-api.ts';
import type { GraphView } from './view.ts';

interface Repo { git: Git; dirs: GitDirs; source: Repository }

/** Ties the repo to the view: reads the graph, sends it, and acts on what comes back. */
export class Controller implements vscode.Disposable {
	private readonly api: GitApi;
	private readonly view: GraphView;
	private readonly subscriptions: vscode.Disposable[] = [];
	private repo?: Repo;
	private graph?: Graph;
	/** The refresh that is running, and whether another is wanted after it. */
	private running?: Promise<void>;
	private again = false;

	constructor(api: GitApi, view: GraphView) {
		this.api = api;
		this.view = view;
		this.subscriptions.push(
			view.onMessage(message => void this.act(message)),
			view.onVisible(visible => visible && this.refresh()),
			api.onDidChangeState(() => this.refresh()),
			api.onDidOpenRepository(() => this.refresh()),
			api.onDidCloseRepository(() => this.refresh()),
			vscode.workspace.onDidChangeConfiguration(event => event.affectsConfiguration('intertwine') && this.refresh()),
		);
		this.refresh();
	}

	/** Reads the graph again. Calls that arrive while one is running are folded into one more. */
	refresh(): void {
		if (!this.view.visible) return;
		if (this.running) {
			this.again = true;
			return;
		}
		this.running = this.read()
			.catch(error => this.view.post({ type: 'empty', text: `Git could not read this repo: ${error instanceof Error ? error.message : String(error)}` }))
			.finally(() => {
				this.running = undefined;
				if (!this.again) return;
				this.again = false;
				this.refresh();
			});
	}

	private async read(): Promise<void> {
		if (this.api.state !== 'initialized') return;
		const repo = await this.pickRepo();
		if (!repo) {
			this.graph = undefined;
			this.view.post({ type: 'empty', text: 'Open a folder with a Git repo to see its graph.' });
			return;
		}
		const settings = vscode.workspace.getConfiguration('intertwine', repo.source.rootUri);
		this.graph = await readGraph(repo.git, repo.dirs, {
			trunk: settings.get<string>('trunk')?.trim(),
			trunkContext: settings.get<number>('trunkContext'),
		});
		this.view.post(this.graph ? { type: 'graph', graph: this.graph } : { type: 'empty', text: 'No commits yet. The graph starts with your first one.' });
	}

	private async pickRepo(): Promise<Repo | undefined> {
		const source = this.api.repositories[0];
		if (source && source === this.repo?.source) return this.repo;
		this.repo = undefined;
		if (!source) return undefined;
		const git = new Git(source.rootUri.fsPath, this.api.git.path);
		const dirs = await findDirs(git);
		return this.repo = dirs && { git, dirs, source };
	}

	private async act(message: FromWebview): Promise<void> {
		try {
			if (message.type === 'ready') this.refresh();
			const commit = message.type === 'open' && this.graph?.commits.find(item => item.hash === message.hash);
			if (commit && this.repo) await openChanges(this.api, this.repo.git, this.repo.dirs.root, commit);
		} catch (error) {
			void vscode.window.showErrorMessage(`Intertwine: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	dispose(): void {
		for (const subscription of this.subscriptions) subscription.dispose();
	}
}
