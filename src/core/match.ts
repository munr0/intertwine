import type { Commit } from '../protocol.ts';
import type { Git } from './git.ts';

/** An old hash, and the hash of the same commit after it was rewritten. */
export type Move = [from: string, to: string];

/** Milliseconds. A huge diff mustn't hold up the graph; the fallback needs no diffs. */
const LONGEST = 500;

/** Pairs commits that went away with commits that appeared, so a rebase can be seen as commits moving. */
export async function matchCommits(git: Git, before: Commit[], after: Commit[], signal?: AbortSignal): Promise<Move[]> {
	const [old, now] = [new Set(before.map(commit => commit.hash)), new Set(after.map(commit => commit.hash))];
	// Trunk isn't rewritten, and other trunk commits come into view with every switch.
	const ownOnly = (commits: Commit[], others: Set<string>) => commits.filter(commit => !commit.trunk && !commit.gap && !others.has(commit.hash));
	const gone = ownOnly(before, now);
	const added = ownOnly(after, old);
	if (!gone.length || !added.length) return [];

	const moves: Move[] = [];
	const taken = new Set<string>();
	const pair = (key: (commit: Commit) => string | undefined) => {
		const waiting = new Map<string, Commit[]>();
		for (const commit of gone) {
			const name = key(commit);
			if (name && !taken.has(commit.hash)) waiting.set(name, [...waiting.get(name) ?? [], commit]);
		}
		for (const commit of added) {
			if (taken.has(commit.hash)) continue;
			const match = waiting.get(key(commit) ?? '')?.shift();
			if (!match) continue;
			moves.push([match.hash, commit.hash]);
			taken.add(match.hash).add(commit.hash);
		}
	};

	// The same diff has the same patch ID, whatever it is on top of.
	const patches = await patchIds(git, [...gone, ...added].map(commit => commit.hash), signal);
	pair(commit => patches.get(commit.hash));
	// Some diffs change while resolving conflicts, and some commits have none.
	pair(commit => JSON.stringify([commit.author, commit.email, commit.date, commit.subject]));
	return moves;
}

async function patchIds(git: Git, hashes: string[], signal?: AbortSignal): Promise<Map<string, string>> {
	const limit = AbortSignal.any([AbortSignal.timeout(LONGEST), ...signal ? [signal] : []]);
	try {
		const diffs = await git.raw([
			'log', '-p', '--no-walk=unsorted', '--stdin', '--format=commit %H', '--no-show-signature', '--no-color', '--no-ext-diff', '--no-textconv',
			'--no-renames', '--src-prefix=a/', '--dst-prefix=b/', '--submodule=short', '--unified=3',
		], { input: hashes.map(hash => `${hash}\n`).join(''), signal: limit });
		const lines = await git.lines(['patch-id', '--stable'], { input: diffs, signal: limit });
		return new Map(lines.map(line => line.split(' ').reverse() as [string, string]));
	} catch (error) {
		if (signal?.aborted) throw error;
		// Too slow, or Git has already cleaned up the old commits.
		return new Map();
	}
}
