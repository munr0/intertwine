import * as vscode from 'vscode';
import type { GitDirs } from '../core/graph.ts';

/** Git writes many files per command. Wait until it has been quiet for this long. */
const QUIET = 250;
/** But never put a refresh off for longer than this, such as while an editor is open for a commit message. */
const LONGEST = 10_000;

const isGit = (command: string) => /^\s*(&\s*)?(["']?)([^"'\s]*[\\/])?git(\.exe)?\2(\s|$)/i.test(command);

/** Notices anything that may have changed the graph, and asks for a refresh. */
export class Triggers implements vscode.Disposable {
	private readonly refresh: () => void;
	private readonly subscriptions: vscode.Disposable[];
	private watchers: vscode.Disposable[] = [];
	private readonly running = new Set<vscode.TerminalShellExecution>();
	private timer?: NodeJS.Timeout;
	/** When the oldest change that is still waiting came in. */
	private waiting = 0;

	constructor(refresh: () => void) {
		this.refresh = refresh;
		this.subscriptions = [
			vscode.window.onDidStartTerminalShellExecution(({ execution }) => {
				if (isGit(execution.commandLine.value)) this.running.add(execution);
			}),
			vscode.window.onDidEndTerminalShellExecution(({ execution }) => {
				this.running.delete(execution);
				if (isGit(execution.commandLine.value)) this.now();
			}),
			vscode.window.onDidCloseTerminal(() => this.running.clear()),
		];
	}

	/** Watches the files that change with every commit, fetch, switch and rebase. */
	watch({ dir, common }: GitDirs): void {
		for (const watcher of this.watchers) watcher.dispose();
		const watch = (folder: string, pattern: string) => {
			const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(folder), pattern));
			const soon = () => this.soon();
			return [watcher, watcher.onDidChange(soon), watcher.onDidCreate(soon), watcher.onDidDelete(soon)];
		};
		// In a linked worktree, HEAD is in its own folder and the branches are in the main one.
		this.watchers = [
			...watch(dir, '{HEAD,MERGE_HEAD,CHERRY_PICK_HEAD,REVERT_HEAD,rebase-merge,rebase-apply,sequencer}'),
			...watch(common, '{packed-refs,refs/**,reftable/**}'),
		];
	}

	/** For events that come in bursts, or before Git is done. */
	soon(): void {
		this.waiting ||= Date.now();
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			// A rebase moves commits one at a time. Showing each step would hide what became of them.
			if (this.running.size && Date.now() - this.waiting < LONGEST) this.soon();
			else this.now();
		}, QUIET);
	}

	private now(): void {
		clearTimeout(this.timer);
		this.waiting = 0;
		this.refresh();
	}

	dispose(): void {
		clearTimeout(this.timer);
		for (const item of [...this.subscriptions, ...this.watchers]) item.dispose();
	}
}
