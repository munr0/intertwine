// Types shared by the core, the extension and the webview.

/** Where a commit is: on a local branch and a remote one, or only one of them. */
export type Sync = 'both' | 'local' | 'remote';

export interface Commit {
	hash: string;
	/** Every parent is in the same graph. Parents that a limit cut off are replaced by a gap. */
	parents: string[];
	author: string;
	email: string;
	/** Author date, in seconds since the epoch. */
	date: number;
	/** Committer date: when this version of it was made. */
	committed: number;
	subject: string;
	/** The full message, including the subject. */
	message: string;
	sync: Sync;
	/** Reachable from trunk. */
	trunk: boolean;
	/** On trunk's own line, at or below the oldest commit that a shown branch touches. */
	context?: boolean;
	/** On your remote branch only: the hash of your own version of this commit, which is the same or newer. */
	copy?: string;
	/** How many merged parents aren't shown. Only on trunk, where merged side branches are finished work. */
	hidden?: number;
	/** Set when this isn't a commit, but stands for history that a limit cut off. */
	gap?: { count?: number };
}

export interface Branch {
	/** Short name, such as `login` or `origin/login`. */
	name: string;
	hash: string;
	remote: boolean;
}

export interface LocalBranch {
	name: string;
	/** Set when the branch is checked out in another worktree. */
	worktree?: string;
}

/** `am` applies patches from a mailbox. */
export type Operation = 'rebase' | 'am' | 'merge' | 'cherry-pick' | 'revert' | 'bisect';

export interface Graph {
	/** The top folder of the worktree. */
	root: string;
	/** `branch` is missing when HEAD is detached. */
	head: { hash: string; branch?: string };
	trunk?: Branch;
	/** Your branch's remote copy, such as `origin/login`. */
	counterpart?: Branch;
	/** The trunk setting, when it names a branch that doesn't exist. */
	badTrunk?: string;
	/** Every branch that is shown, including trunk and the selected one. */
	branches: Branch[];
	/** Children always come before their parents. */
	commits: Commit[];
	/** For the switcher, most recently committed first. */
	locals: LocalBranch[];
	/** Set while Git is part-way through something, which blocks switching. */
	operation?: Operation;
	/** The branch that is being rebased or bisected, while HEAD is detached. */
	onBranch?: string;
}

/** The last background fetch failed, so remote branches may be out of date. */
export interface Stale {
	/** When a fetch last worked, in milliseconds since the epoch. */
	since?: number;
	reason: string;
}

/** Sent to the webview. */
export type ToWebview =
	| {
		type: 'graph';
		graph: Graph;
		/** Old and new hashes of commits that were rewritten since the last graph. */
		moves?: [from: string, to: string][];
		/** The ID of the last switch that finished before the graph was read. */
		answered?: number;
		/** The repo's name, when there is more than one to choose from. */
		repo?: string;
		/** The top folder of the repo or worktree that the terminal is in, when VS Code hasn't opened it. */
		elsewhere?: string;
		stale?: Stale;
	}
	/** Shown instead of a graph. `open` is a repo that could be opened. */
	| { type: 'empty'; text: string; open?: string }
	/** The commit whose changes can be seen in the editor, if there is one. */
	| { type: 'opened'; hash?: string }
	/** Ask whether to put the Terminal beside the graph. */
	| { type: 'offer' }
	/** Ask for a sign of life, once the page has drawn whatever came before. */
	| { type: 'ping'; id: number };

/** Sent by the webview. */
export type FromWebview =
	| { type: 'ready' }
	/** The answer to the offer. */
	| { type: 'terminal'; move: boolean }
	/** The size of the view, whenever it changes. `share` is how much of the window's height it has, from 0 to 1. */
	| { type: 'size'; width: number; height: number; share: number }
	/** The answer to a `ping`. */
	| { type: 'pong'; id: number }
	/** The keyboard came to the graph, or left it. */
	| { type: 'focus'; here: boolean }
	/** Open the repo that the last message named, in VS Code. */
	| { type: 'open-repo' }
	/** Open the changes of a commit. `stay` keeps the focus in the graph. */
	| { type: 'open'; hash: string; stay: boolean }
	/** Put a commit's hash on the clipboard. */
	| { type: 'copy'; hash: string }
	/** Check out a local branch. Always answered with a graph, whether it worked or not. */
	| { type: 'switch'; branch: string; id: number };
