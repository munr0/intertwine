import * as vscode from 'vscode';
import { quietFetch } from '../core/fetch.ts';
import type { Git } from '../core/git.ts';
import type { Stale } from '../protocol.ts';

/** Milliseconds. Opening the graph again fetches again, but not when views are only being moved about. */
const RECENT = 5000;
const TIMEOUT = 120_000;

interface Record { tried: number; fetched?: number; stale?: Stale }

/** Fetches in the background while the graph is visible, so other people's work shows up by itself. */
export class Fetcher implements vscode.Disposable {
	private readonly done: () => void;
	private readonly busy: () => boolean;
	/** By folder, because the graph can move between repos. */
	private readonly records = new Map<string, Record>();
	private git?: Git;
	private timer?: NodeJS.Timeout;
	private running?: AbortController;

	/** `busy` says when the user is running Git, which a fetch could get in the way of. */
	constructor(done: () => void, busy: () => boolean) {
		this.done = done;
		this.busy = busy;
	}

	/** Set when the last fetch of this repo failed. */
	staleOf(git: Git): Stale | undefined {
		return this.records.get(git.cwd)?.stale;
	}

	/** Fetches this repo from now on, starting at once. `undefined` stops it, when the graph is hidden. */
	follow(git: Git | undefined): void {
		if (git === this.git) return;
		this.git = git;
		this.schedule(RECENT);
	}

	/** Works out when to fetch next: an interval after the last one, or sooner if asked. */
	schedule(soonest = Infinity): void {
		clearTimeout(this.timer);
		if (!this.git) return;
		const settings = vscode.workspace.getConfiguration('intertwine', vscode.Uri.file(this.git.cwd));
		if (!settings.get('autoFetch', true)) return;
		const interval = Math.max(0.05, settings.get('fetchInterval', 5)) * 60_000;
		const tried = this.records.get(this.git.cwd)?.tried ?? 0;
		const wait = tried + Math.min(interval, soonest) - Date.now();
		this.timer = setTimeout(() => void this.fetch(), Math.max(0, wait));
	}

	/** Fetches again now if the last one failed: something may just have been fixed. */
	retry(): void {
		if (this.git && this.staleOf(this.git)) void this.fetch();
	}

	private async fetch(): Promise<void> {
		const { git } = this;
		if (!git || this.running) return;
		if (this.busy()) {
			this.timer = setTimeout(() => void this.fetch(), 2000);
			return;
		}
		const before = this.records.get(git.cwd);
		this.running = new AbortController();
		const timeout = setTimeout(() => this.running?.abort(), TIMEOUT);
		const record: Record = { tried: Date.now(), fetched: before?.fetched };
		try {
			await quietFetch(git, this.running.signal);
			record.fetched = Date.now();
		} catch (error) {
			record.stale = { since: record.fetched, reason: this.running.signal.aborted ? 'It took too long.' : (error as Error).message };
		} finally {
			clearTimeout(timeout);
			this.running = undefined;
		}
		this.records.set(git.cwd, record);
		this.done();
		this.schedule();
	}

	dispose(): void {
		clearTimeout(this.timer);
		this.running?.abort();
	}
}
