// Reads the graph: which branches are entangled with the selected one, and every commit that shows it.
//
// The rules are defined by the plain queries in SPEC.md, section 12. This uses faster equivalents,
// and `verify` compares the two on random repos.

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Branch, Commit, Graph, LocalBranch, Operation, Sync } from '../protocol.ts';
import type { Git } from './git.ts';
import { matchCommits, type PatchIds } from './match.ts';

export interface GraphOptions {
	/** The `intertwine.trunk` setting. */
	trunk?: string;
	/** Trunk commits to show below the oldest point that a shown branch touches. */
	trunkContext?: number;
	/** The most commits to load from trunk, and from everything else. */
	limit?: number;
	/** Remembers the last graph of this repo, so that an unchanged one isn't read again. */
	cache?: GraphCache;
	signal?: AbortSignal;
}

export interface GraphCache { key?: string; graph?: Graph; patches?: PatchIds; offTrunk?: OffTrunk; walk?: { key: string; found: TrunkWalk } }

/** The parents of every commit that isn't on trunk. Only trunk itself can make that out of date, so it is kept, and added to. */
interface OffTrunk { base: string; walked: Set<string>; parents: Map<string, string[]> }

/** Trunk's own line from its tip down, and how far down the lowest touched commit is. `side` leads there from commits beside it. */
/** `cut` is the first commit below the part that is shown, if there is one. */
interface TrunkWalk { spine: string[]; cut?: string; depth: number; side: string[] }

/** Where Git keeps this repo's files. In a linked worktree, `dir` and `common` differ. */
export interface GitDirs { root: string; dir: string; common: string }

interface Ref extends Branch { full: string; date: number; worktree: string; symref: string; upstream: string }

export async function findDirs(git: Git): Promise<GitDirs | undefined> {
	const paths = await git.maybe(['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir']);
	if (!paths) return undefined;
	const [root, dir, common] = paths.split('\n');
	return { root, dir, common: resolve(git.cwd, common) };
}

/** `undefined` when there are no commits yet. With a `cache`, the same object as last time when nothing has changed. */
export async function readGraph(git: Git, dirs: GitDirs, options: GraphOptions = {}): Promise<Graph | undefined> {
	const { limit = 500, cache = {}, signal } = options;
	const patches = cache.patches ??= new Map();
	// VS Code only warns about a setting that is out of range.
	const trunkContext = Math.max(0, Math.floor(options.trunkContext ?? 10));
	const run = (args: string[], input?: string[]) => git.lines(args, { signal, input });

	const [position, refLines] = await Promise.all([
		// The hash, then the branch, or just `HEAD` when it is detached. Fails when there are no commits.
		git.maybe(['rev-parse', 'HEAD^{commit}', '--symbolic-full-name', 'HEAD'], { signal }),
		listRefs(git, signal),
	]);
	if (!position) return undefined;
	const { operation, onBranch } = readOperation(dirs.dir);
	const shallow = readShallow(dirs.common);
	// Commits never change, so the same refs and settings always give the same graph.
	const key = JSON.stringify([position, refLines, operation, onBranch, shallow, options.trunk, trunkContext, limit]);
	if (cache.graph && cache.key === key) return cache.graph;

	const refs = parseRefs(refLines);
	const [head, headRef] = position.split('\n');
	const branchName = headRef.startsWith('refs/heads/') ? headRef.slice('refs/heads/'.length) : undefined;
	const trunk = findTrunk(refs, options.trunk);

	// In a rebase or a bisect, HEAD is somewhere on the way, and the branch itself still holds the commits that are yours.
	const moving = refs.find(ref => ref.full === `refs/heads/${onBranch}`);
	const yourBranch = moving ?? refs.find(ref => ref.full === headRef);
	const counterpart = yourBranch && findCounterpart(refs, yourBranch);
	const mine = [head, ...moving ? [moving.hash] : []];
	const yours = [...mine, ...counterpart ? [counterpart.hash] : []];
	// Related branches: any that contain one of the selected branch's own commits.
	const parents = trunk ? await readOffTrunk(git, trunk.hash, [head, ...refs.map(ref => ref.hash)], shallow, cache, signal) : new Map<string, string[]>();
	const own = reach(yours, parents);
	const related = reach(own, childrenOf(parents));
	const branches: Branch[] = [];
	for (const ref of refs) {
		const isTrunk = ref.full === trunk?.full;
		const shown = isTrunk || ref.full === headRef || (related.has(ref.hash) && !ref.symref)
			|| ref === moving || ref === counterpart;
		if (shown) branches.push(toBranch(ref));
	}

	const tips = [...new Set([head, ...branches.map(branch => branch.hash)])];
	const notTrunk = trunk ? [`^${trunk.hash}`] : [];
	const hasRemotes = refs.some(ref => ref.remote);
	const [commits, localOnly, remoteOnly] = await Promise.all([
		readCommits(git, [`--max-count=${limit + 1}`], [...tips, ...notTrunk], signal),
		// Without remotes every commit is local only, and listing them all would take a while.
		hasRemotes ? run(['rev-list', '--stdin', '--not', '--remotes'], tips) : [],
		hasRemotes ? run(['rev-list', '--stdin', '--not', '--branches', 'HEAD'], tips) : [],
	]);
	const cutOff = commits.length > limit;
	if (cutOff) commits.length = limit;

	// Takes about as long as reading trunk, so it runs beside that. Awaited below; until then, a failure isn't an unhandled one.
	const marked = counterpart && markCopies(git, commits, mine, counterpart.hash, patches, signal);
	marked?.catch(() => undefined);

	const gaps: Commit[] = [];
	/** Where the branch commits that were cut off lead to, and how many there are in all. */
	let joins: string[] = [];
	let total: number | undefined;
	if (trunk) {
		const loaded = new Set(commits.map(commit => commit.hash));
		// Where the shown branches leave trunk, or merged it.
		let touched = commits.flatMap(commit => commit.parents).filter(parent => !loaded.has(parent));
		if (cutOff) {
			// Some of those are only branch commits that the limit left out. The real ones are further down.
			const all = reach(tips, parents);
			touched = [...all].flatMap(hash => parents.get(hash)!).filter(hash => !parents.has(hash));
			total = all.size;
		}
		touched.push(...yours.filter(hash => !own.has(hash)));
		const line = await readTrunk(git, trunk.hash, [...new Set(touched)], shallow, trunkContext, limit, cache, signal);
		commits.push(...line.commits);
		gaps.push(...line.gaps);
		const present = new Set(line.commits.map(commit => commit.hash));
		joins = [...new Set(touched)].filter(hash => present.has(hash));
	}
	if (cutOff) {
		total ??= Number(await git.text(['rev-list', '--count', ...tips], { signal }));
		gaps.push(gap('gap:branches', joins, false, total - limit));
	}

	const [local, remote] = [new Set(localOnly), new Set(remoteOnly)];
	const syncOf = (hash: string): Sync => !hasRemotes || local.has(hash) ? 'local' : remote.has(hash) ? 'remote' : 'both';

	const all = [...commits, ...gaps];
	connect(all, gaps, new Set(shallow));
	for (const commit of all) commit.sync = syncOf(commit.hash.replace(/^gap:/, ''));
	await marked;
	const graph: Graph = {
		root: dirs.root,
		head: { hash: head, branch: branchName },
		trunk: trunk && toBranch(trunk),
		counterpart: counterpart && toBranch(counterpart),
		badTrunk: trunk ? undefined : options.trunk || undefined,
		branches,
		commits: inOrder(all, [head, ...counterpart ? [counterpart.hash] : [], ...branches.filter(branch => branch.name !== trunk?.name).map(branch => branch.hash)]),
		locals: refs.filter(ref => !ref.remote).sort((a, b) => b.date - a.date).map((ref): LocalBranch => ({
			name: ref.name,
			// Not a comparison with HEAD, which a switch can have moved between the two reads.
			worktree: ref.worktree && ref.worktree !== dirs.root ? ref.worktree : undefined,
		})),
		operation,
		onBranch: moving?.name,
	};
	if (!signal?.aborted) Object.assign(cache, { key, graph });
	return graph;
}

const toBranch = ({ name, hash, remote }: Ref): Branch => ({ name, hash, remote });

function listRefs(git: Git, signal?: AbortSignal): Promise<string[]> {
	const format = ['refname', 'objectname', 'objecttype', 'symref', 'committerdate:unix', 'worktreepath', 'upstream'].map(field => `%(${field})`).join('%00');
	return git.lines(['for-each-ref', `--format=${format}`, 'refs/heads', 'refs/remotes'], { signal });
}

function parseRefs(lines: string[]): Ref[] {
	return lines.flatMap(line => {
		const [full, hash, type, symref, date, worktree, upstream] = line.split('\0');
		if (type !== 'commit') return [];
		const remote = full.startsWith('refs/remotes/');
		return [{ full, hash, symref, remote, name: full.replace(/^refs\/(heads|remotes)\//, ''), date: Number(date), worktree, upstream }];
	});
}

/** Remote branches with the same name. */
const namesakes = (refs: Ref[], { name }: Ref) => refs.filter(ref => ref.remote && !ref.symref && ref.name.endsWith(`/${name}`));

/** The remote branch that a local one is set to follow, unless that has another name. */
const findFollowed = (refs: Ref[], branch: Ref) => namesakes(refs, branch).find(ref => ref.full === branch.upstream);

/** The remote copy of a branch: the one it is set to follow, unless that is some other branch, else the one with its name. */
function findCounterpart(refs: Ref[], branch: Ref): Ref | undefined {
	const remote = namesakes(refs, branch);
	return findFollowed(refs, branch) ?? remote.find(ref => ref.name === `origin/${branch.name}`)
		?? remote.find(ref => ref.name.replace(/^[^/]+\//, '') === branch.name);
}

/** Marks the commits on your remote branch that you have in another version, such as from before a rebase. */
async function markCopies(git: Git, commits: Commit[], yours: string[], remote: string, patches: PatchIds, signal?: AbortSignal): Promise<void> {
	const byHash = new Map(commits.map(commit => [commit.hash, commit]));
	const parents = new Map(commits.map(commit => [commit.hash, commit.parents]));
	const below = (tips: string[]) => [...reach(tips, parents)].map(hash => byHash.get(hash)!);
	for (const [from, to] of await matchCommits(git, below([remote]), below(yours), signal, patches)) {
		const [copy, own] = [byHash.get(from)!, byHash.get(to)!];
		const same = patches.get(from) && patches.get(from) === patches.get(to);
		// If theirs is newer and not the same, someone has changed your commit, and that has to be seen.
		if (same || copy.committed <= own.committed) copy.copy = to;
	}
}

function findTrunk(refs: Ref[], setting?: string): Ref | undefined {
	const find = (...names: string[]) => names.map(name => refs.find(ref => ref.full === name)).find(ref => ref);
	if (setting) return find(setting, `refs/heads/${setting}`, `refs/remotes/${setting}`);
	const origin = refs.find(ref => ref.full === 'refs/remotes/origin/HEAD')?.symref;
	const trunk = find(
		...origin ? [origin] : [],
		'refs/remotes/origin/main', 'refs/heads/main',
		'refs/remotes/origin/master', 'refs/heads/master',
	);
	// In a fork, `origin` is your own copy, and is often out of date. Your local branch says which remote it really follows.
	const local = trunk && find(`refs/heads/${trunk.name.replace(/^origin\//, '')}`);
	return (local && findFollowed(refs, local)) ?? trunk;
}

/**
 * Asking Git which branches contain a commit walks the history once for each branch, which takes seconds with
 * thousands of them. This walks it once for all, and after that only for branches that have moved.
 */
async function readOffTrunk(git: Git, trunk: string, tips: string[], shallow: string[], cache: GraphCache, signal?: AbortSignal): Promise<OffTrunk['parents']> {
	const base = [trunk, ...shallow].join();
	const known = cache.offTrunk?.base === base ? cache.offTrunk : cache.offTrunk = { base, walked: new Set(), parents: new Map() };
	const moved = [...new Set(tips)].filter(tip => !known.walked.has(tip));
	if (moved.length) {
		for (const line of await git.lines(['rev-list', '--parents', '--stdin'], { signal, input: [...moved, `^${trunk}`] })) {
			const [hash, ...parents] = line.split(' ');
			known.parents.set(hash, parents);
		}
		for (const tip of moved) known.walked.add(tip);
	}
	return known.parents;
}

function childrenOf(parents: Map<string, string[]>): Map<string, string[]> {
	const children = new Map([...parents.keys()].map(hash => [hash, [] as string[]]));
	for (const [hash, above] of parents) for (const parent of above) children.get(parent)?.push(hash);
	return children;
}

/** Everything that `next` leads to from here, as far as it knows. */
function reach(from: Iterable<string>, next: Map<string, string[]>): Set<string> {
	const found = new Set<string>();
	for (const queue = [...from]; queue.length;) {
		const hash = queue.pop()!;
		const more = next.get(hash);
		if (!more || found.has(hash)) continue;
		found.add(hash);
		queue.push(...more);
	}
	return found;
}

const fields = ['%H', '%P', '%an', '%ae', '%at', '%ct', '%s', '%B'];

async function readCommits(git: Git, args: string[], revs: string[], signal?: AbortSignal, trunk = false): Promise<Commit[]> {
	const output = await git.raw(
		['log', '--topo-order', '-z', '--no-show-signature', '--no-color', `--format=${fields.join('%x00')}`, ...args, '--stdin'],
		{ signal, input: revs },
	);
	const values = output.toString().split('\0');
	const commits: Commit[] = [];
	for (let i = 0; i + fields.length <= values.length; i += fields.length) {
		const [hash, parents, author, email, date, committed, subject, message] = values.slice(i, i + fields.length);
		commits.push({
			hash, author, email, subject, trunk, date: Number(date), committed: Number(committed), message: message.trim(), sync: 'both',
			parents: parents ? [...new Set(parents.split(' '))] : [],
		});
	}
	return commits;
}

function gap(hash: string, parents: string[], trunk: boolean, count?: number): Commit {
	return { hash, parents, trunk, author: '', email: '', date: 0, committed: 0, subject: '', message: '', sync: 'both', gap: { count } };
}

/**
 * Trunk, from its tip to `context` commits below the oldest one that is touched. Follows first parents only:
 * side branches that were merged into trunk are finished work, and stay hidden like any other branch,
 * unless a shown branch grew from one.
 */
async function readTrunk(git: Git, tip: string, touched: string[], shallow: string[], context: number, limit: number, cache: GraphCache, signal?: AbortSignal):
	Promise<{ commits: Commit[]; gaps: Commit[] }> {
	// A new commit on your own branch touches trunk where the last one did, and that can be a long way down.
	const key = [tip, context, ...touched, ...shallow].join();
	if (cache.walk?.key !== key) cache.walk = { key, found: await walkTrunk(git, tip, touched, context, signal) };
	const { spine, cut, depth, side } = cache.walk.found;

	// With too many to load, keep the newest and whatever the shown branches touch. The rest become gaps.
	const wanted = new Set([...spine.slice(0, limit), ...touched, ...side.slice(0, limit), ...spine.slice(depth)]);
	const commits = await readCommits(git, ['--no-walk=unsorted'], [...wanted], signal, true);
	const below = new Set(spine.slice(depth));
	for (const commit of commits) if (below.has(commit.hash)) commit.context = true;
	const gaps: Commit[] = [];
	for (let i = 0; i < spine.length; i++) {
		if (wanted.has(spine[i])) continue;
		const start = i;
		while (!wanted.has(spine[i])) i++;
		gaps.push(gap(`gap:${spine[start]}`, [spine[i]], true, i - start));
	}
	if (cut) gaps.push(gap(`gap:${cut}`, [], true));
	return { commits, gaps };
}

async function walkTrunk(git: Git, tip: string, touched: string[], context: number, signal?: AbortSignal): Promise<TrunkWalk> {
	// Most branches leave trunk near its tip, so try a short stretch before reading all of it.
	for (let max = 2000; ; max *= 20) {
		const lines = await git.lines(['rev-list', '--first-parent', '--parents', `--max-count=${max}`, '--stdin'], { signal, input: [tip, ...touched] });
		const next = new Map<string, string | undefined>(lines.map(line => {
			const [hash, first] = line.split(' ');
			return [hash, first];
		}));
		const spine: string[] = [];
		for (let hash: string | undefined = tip; hash && next.has(hash); hash = next.get(hash)) spine.push(hash);
		const at = new Map(spine.map((hash, i) => [hash, i]));
		let depth = 0;
		const side: string[] = [];
		// Whether every touched commit was followed all the way to trunk's line, or to a first commit.
		let complete = true;
		for (const start of touched) {
			let hash: string | undefined = start;
			for (; hash && next.has(hash) && !at.has(hash); hash = next.get(hash)) side.push(hash);
			if (hash && at.has(hash)) depth = Math.max(depth, at.get(hash)!);
			else if (hash) complete = false;
		}
		const end = depth + context + 1;
		if (lines.length < max || complete && spine.length > end) return { spine: spine.slice(0, end), cut: spine[end], depth, side };
	}
}

/** Points every parent that isn't loaded at the gap that stands for it, so no line just stops. */
function connect(commits: Commit[], gaps: Commit[], shallow: Set<string>): void {
	const present = new Set(commits.map(commit => commit.hash));
	const branchGap = gaps.find(item => !item.trunk);
	const end = gap('gap:end', [], true);
	for (const commit of [...commits]) {
		if (shallow.has(commit.hash) && !commit.parents.length) commit.parents = ['shallow'];
		const [first] = commit.parents;
		// Work merged into trunk from elsewhere: not shown, but marked on the merge.
		if (commit.trunk) commit.hidden = commit.parents.filter(parent => parent !== first && !present.has(parent)).length || undefined;
		const parents = commit.parents.filter(parent => !commit.hidden || parent === first || present.has(parent));
		commit.parents = [...new Set(parents.map(parent => {
			if (present.has(parent)) return parent;
			if (present.has(`gap:${parent}`)) return `gap:${parent}`;
			if (!commit.trunk && branchGap) return branchGap.hash;
			if (commits.at(-1) !== end) commits.push(end);
			return end.hash;
		}))];
	}
}

/** Commits whose parents a shallow clone left out. */
function readShallow(common: string): string[] {
	const file = join(common, 'shallow');
	return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
}

/**
 * Children before parents. Walks down from the selected branch, and puts everything else just above the
 * first commit that needs it: other branches above the commit they share, trunk above the fork. Adding or
 * removing a branch tip only adds or removes its own rows, so nothing else is ever shuffled.
 */
export function inOrder(commits: Commit[], tips: string[]): Commit[] {
	const byHash = new Map(commits.map(commit => [commit.hash, commit]));
	const children = new Map(commits.map(commit => [commit.hash, [] as Commit[]]));
	for (const commit of commits) for (const parent of commit.parents) children.get(parent)!.push(commit);
	// Taken from the end, so trunk goes last and stays next to the commit it continues from. A commit's
	// date and hash never change, so neither does this order.
	for (const list of children.values()) {
		list.sort((a, b) => Number(b.trunk) - Number(a.trunk) || a.date - b.date || (a.hash < b.hash ? -1 : 1));
	}
	const sorted = new Set<Commit>();
	const add = (from: Commit) => {
		for (const stack = [from]; stack.length;) {
			const commit = stack.at(-1)!;
			const above = children.get(commit.hash)!;
			while (above.length && sorted.has(above.at(-1)!)) above.pop();
			if (above.length) {
				stack.push(above.pop()!);
			} else {
				sorted.add(commit);
				stack.pop();
			}
		}
	};
	for (const tip of [...tips, ...byHash.keys()]) {
		for (let commit = byHash.get(tip); commit && !sorted.has(commit); commit = byHash.get(commit.parents[0])) add(commit);
	}
	return [...sorted];
}

/** Whether Git is part-way through moving commits one at a time, or has stopped there. */
export function isMidway(dir: string): boolean {
	return ['rebase-merge', 'rebase-apply', 'sequencer'].some(name => existsSync(join(dir, name)));
}

function readOperation(dir: string): { operation?: Operation; onBranch?: string } {
	const has = (name: string) => existsSync(join(dir, name));
	const read = (name: string) => has(name) ? readFileSync(join(dir, name), 'utf8').trim() : '';
	for (const folder of ['rebase-merge', 'rebase-apply']) {
		if (!has(folder)) continue;
		if (has(join(folder, 'applying'))) return { operation: 'am' };
		// A full name, or `detached HEAD`.
		const [, onBranch] = /^refs\/heads\/(.+)/.exec(read(join(folder, 'head-name'))) ?? [];
		return { operation: 'rebase', onBranch };
	}
	if (has('MERGE_HEAD')) return { operation: 'merge' };
	if (has('REVERT_HEAD')) return { operation: 'revert' };
	if (has('CHERRY_PICK_HEAD') || has('sequencer')) return { operation: 'cherry-pick' };
	// It says where the bisect began, which is a hash if that wasn't a branch. Then nothing is called that, and nothing is shown for it.
	if (has('BISECT_LOG')) return { operation: 'bisect', onBranch: read('BISECT_START') || undefined };
	return {};
}
