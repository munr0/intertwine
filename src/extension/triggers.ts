import * as vscode from 'vscode';
import { isMidway, type GitDirs } from '../core/graph.ts';
import type { Operation } from '../protocol.ts';

/** Git writes many files per command. Wait until it has been quiet for this long. */
const QUIET = 250;
/** But never put a refresh off for longer than this, such as while an editor is open for a rebase. */
const LONGEST = 10_000;
/** These move commits one at a time. */
const stepwise = new Set<Operation | undefined>(['rebase', 'am', 'cherry-pick', 'revert']);

const isGit = (command: string) => /^\s*(&\s*)?(["']?)([^"'\s]*[\\/])?git(\.exe)?\2(\s|$)/i.test(command);

/** Notices anything that may have changed the graph, and asks for a refresh. */
export class Triggers implements vscode.Disposable {
	private readonly refresh: (restart: boolean) => void;
	private readonly ran: (command: string) => void;
	private readonly typed: () => void;
	private readonly subscriptions: vscode.Disposable[];
	private watchers: vscode.Disposable[] = [];
	private readonly running = new Map<vscode.Terminal, vscode.TerminalShellExecution>();
	private timer?: NodeJS.Timeout;
	private dirs?: GitDirs;
	/** When a `git` command started, or the graph was last shown since. */
	private since = 0;

	/** `ran` hears of each `git` command that worked, and `typed` of each that starts in the terminal in use. */
	constructor(refresh: (restart: boolean) => void, ran: (command: string) => void, typed: () => void) {
		this.refresh = refresh;
		this.ran = ran;
		this.typed = typed;
		this.subscriptions = [
			vscode.window.onDidStartTerminalShellExecution(({ terminal, execution }) => {
				if (!isGit(execution.commandLine.value)) return;
				this.running.set(terminal, execution);
				this.since = Date.now();
				// Others can be a tool's, at work on its own.
				if (terminal === vscode.window.activeTerminal) this.typed();
			}),
			vscode.window.onDidEndTerminalShellExecution(({ terminal, execution, exitCode }) => {
				// This can come after the next command has started.
				if (this.running.get(terminal) === execution) this.running.delete(terminal);
				if (!isGit(execution.commandLine.value)) return;
				this.now(true);
				if (!exitCode) this.ran(execution.commandLine.value);
			}),
			vscode.window.onDidCloseTerminal(terminal => this.running.delete(terminal)),
		];
	}

	/** Whether a `git` command is running in a terminal. */
	get busy(): boolean {
		return this.running.size > 0;
	}

	/**
	 * Whether a command is still moving commits one at a time. Showing each step would hide what became of them.
	 * `operation` is what a graph was in the middle of when it was read, which can be over by now.
	 */
	unsettled(operation?: Operation): boolean {
		return this.busy && Date.now() - this.since < LONGEST && (stepwise.has(operation) || !!this.dirs && isMidway(this.dirs.dir));
	}

	/** The graph has been shown. */
	shown(): void {
		this.since = Date.now();
	}

	/** Watches the files that change with every commit, fetch, switch and rebase. */
	watch(dirs: GitDirs): void {
		this.dirs = dirs;
		const { dir, common } = dirs;
		for (const watcher of this.watchers) watcher.dispose();
		const watch = (folder: string, pattern: string) => {
			const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(folder), pattern));
			const soon = () => this.soon();
			return [watcher, watcher.onDidChange(soon), watcher.onDidCreate(soon), watcher.onDidDelete(soon)];
		};
		// In a linked worktree, HEAD is in its own folder and the branches are in the main one.
		this.watchers = [
			...watch(dir, '{HEAD,MERGE_HEAD,CHERRY_PICK_HEAD,REVERT_HEAD,BISECT_LOG,rebase-merge,rebase-apply,sequencer}'),
			...watch(common, '{packed-refs,refs/**,reftable/**}'),
		];
	}

	/** For events that come in bursts, or before Git is done. */
	soon(): void {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			if (this.unsettled()) this.soon();
			else this.now(false);
		}, QUIET);
	}

	private now(restart: boolean): void {
		clearTimeout(this.timer);
		this.refresh(restart);
	}

	dispose(): void {
		clearTimeout(this.timer);
		for (const item of [...this.subscriptions, ...this.watchers]) item.dispose();
	}
}
