import type { Commit } from '../protocol.ts';
import type { Git } from './git.ts';

/** An old hash, and the hash of the same commit after it was rewritten. */
export type Move = [from: string, to: string];

/** By hash. Empty for a commit without a diff. They never change, so they can be kept. */
export type PatchIds = Map<string, string>;

/** A huge diff mustn't hold up the graph; the fallback needs no diffs. The checks allow more, because they aren't about speed. */
export const patience = { milliseconds: 500 };

/** Far more patch IDs than two graphs can need. */
const MOST = 2000;

/**
 * What became of each commit between two graphs, so a rebase can be seen as commits moving. One that was pushed stays
 * on the remote as an old copy. Then your new version comes out of it, and it is in both graphs. When that is undone,
 * the new version goes back into it.
 */
export async function findMoves(git: Git, before: Commit[], after: Commit[], signal?: AbortSignal, patches?: PatchIds): Promise<Move[]> {
	const moves = await matchCommits(git, before, after, signal, patches);
	const known = new Set([...before.map(commit => commit.hash), ...moves.map(([, to]) => to)]);
	const splits = after.filter(({ hash, copy }) => copy && known.has(hash) && !known.has(copy)).map(({ hash, copy }): Move => [hash, copy!]);
	const left = new Set([...after.map(commit => commit.hash), ...moves.map(([from]) => from)]);
	const joins = before.filter(({ hash, copy }) => copy && left.has(hash) && !left.has(copy)).map(({ hash, copy }): Move => [copy!, hash]);
	return [...moves, ...splits, ...joins];
}

/** Pairs commits that are only in the first list with commits that are only in the second. */
export async function matchCommits(git: Git, before: Commit[], after: Commit[], signal?: AbortSignal, patches: PatchIds = new Map()): Promise<Move[]> {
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
	if (patches.size > MOST) patches.clear();
	const hopeful = (commits: Commit[]) => commits.some(({ hash }) => patches.get(hash) !== '');
	if (hopeful(gone) && hopeful(added)) await readPatchIds(git, [...gone, ...added].map(commit => commit.hash).filter(hash => !patches.has(hash)), patches, signal);
	pair(commit => patches.get(commit.hash));
	// Some diffs change while resolving conflicts, and some commits have none.
	pair(commit => JSON.stringify([commit.author, commit.email, commit.date, commit.subject]));
	// An amend can change both. It keeps the date on which the commit was first made.
	pair(commit => JSON.stringify([commit.author, commit.email, commit.date]));
	return moves;
}

async function readPatchIds(git: Git, hashes: string[], patches: PatchIds, signal?: AbortSignal): Promise<void> {
	if (!hashes.length) return;
	const limit = AbortSignal.any([AbortSignal.timeout(patience.milliseconds), ...signal ? [signal] : []]);
	try {
		const diffs = await git.raw([
			'log', '-p', '--no-walk=unsorted', '--stdin', '--format=commit %H', '--no-show-signature', '--no-color', '--no-ext-diff', '--no-textconv',
			'--no-renames', '--src-prefix=a/', '--dst-prefix=b/', '--submodule=short', '--unified=3',
		], { input: hashes, signal: limit });
		const lines = await git.lines(['patch-id', '--stable'], { input: diffs, signal: limit });
		const found = new Map(lines.map(line => line.split(' ').reverse() as [string, string]));
		for (const hash of hashes) patches.set(hash, found.get(hash) ?? '');
	} catch (error) {
		if (signal?.aborted) throw error;
		// Too slow, or Git has already cleaned up the old commits. What was too slow once isn't tried on every update.
		if (limit.aborted) for (const hash of hashes) patches.set(hash, '');
	}
}
