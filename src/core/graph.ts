// Reads the graph: which branches are entangled with the selected one, and every commit that shows it.
//
// The rules are defined by the plain queries in SPEC.md, section 12. This uses faster equivalents,
// and `verify` compares the two on random repos.

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Branch, Commit, Graph, LocalBranch, Operation, Sync } from '../protocol.ts';
import type { Git } from './git.ts';

export interface GraphOptions {
	/** The `intertwine.trunk` setting. */
	trunk?: string;
	/** Trunk commits to show below the oldest point that a shown branch touches. */
	trunkContext?: number;
	/** The most commits to load from trunk, and from everything else. */
	limit?: number;
	signal?: AbortSignal;
}

/** Where Git keeps this repo's files. In a linked worktree, `dir` and `common` differ. */
export interface GitDirs { root: string; dir: string; common: string }

interface Ref extends Branch { full: string; date: number; worktree: string; symref: string }

export async function findDirs(git: Git): Promise<GitDirs | undefined> {
	const paths = await git.maybe(['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir']);
	if (!paths) return undefined;
	const [root, dir, common] = paths.split('\n');
	return { root, dir, common: resolve(git.cwd, common) };
}

/** `undefined` when there are no commits yet. */
export async function readGraph(git: Git, dirs: GitDirs, options: GraphOptions = {}): Promise<Graph | undefined> {
	const { trunkContext = 10, limit = 500, signal } = options;
	const run = (args: string[], revs?: string[]) =>
		git.lines(args, { signal, input: revs?.map(rev => `${rev}\n`).join('') });

	const [position, refs] = await Promise.all([
		// The hash, then the branch, or just `HEAD` when it is detached. Fails when there are no commits.
		git.maybe(['rev-parse', 'HEAD^{commit}', '--symbolic-full-name', 'HEAD'], { signal }),
		readRefs(git, signal),
	]);
	if (!position) return undefined;

	const [head, headRef] = position.split('\n');
	const branchName = headRef.startsWith('refs/heads/') ? headRef.slice('refs/heads/'.length) : undefined;
	const { operation, rebasing } = readOperation(dirs.dir);
	const trunk = findTrunk(refs, options.trunk);

	// Related branches: any that contain one of the selected branch's own commits. If a branch has one of
	// those commits it also has the oldest one below it, so only those need testing, all in one process.
	const own = trunk ? await run(['rev-list', '--parents', head, `^${trunk.hash}`]) : [];
	const related = new Set(await containing(git, bottoms(own), signal));
	const branches: Branch[] = [];
	for (const ref of refs) {
		const isTrunk = ref.full === trunk?.full;
		const shown = isTrunk || ref.full === headRef || (related.has(ref.full) && !ref.symref)
			// Its commits are still yours while Git moves them one at a time.
			|| ref.full === `refs/heads/${rebasing}`;
		if (shown) branches.push({ name: ref.name, hash: ref.hash, remote: ref.remote });
	}

	const tips = [...new Set([head, ...branches.map(branch => branch.hash)])];
	const notTrunk = trunk ? [`^${trunk.hash}`] : [];
	const commits = await readCommits(git, [`--max-count=${limit + 1}`], [...tips, ...notTrunk], signal);
	const cutOff = commits.length > limit;
	if (cutOff) commits.length = limit;

	let trunkCommits: Commit[] = [];
	const gaps: Commit[] = [];
	const cut: string[] = [];
	if (trunk) {
		const loaded = new Set(commits.map(commit => commit.hash));
		let touched = [...new Set(commits.flatMap(commit => commit.parents).filter(parent => !loaded.has(parent)))];
		// When the limit left some branch commits out, those are missing parents too, and the real
		// points where the branches leave trunk are further down.
		if (cutOff) {
			const lines = await run(['rev-list', '--boundary', '--stdin'], [...tips, ...notTrunk]);
			touched = lines.filter(line => line.startsWith('-')).map(line => line.slice(1));
		}
		if (!own.length) touched.push(head);
		const read = await readTrunk(git, trunk.hash, [...new Set(touched)], trunkContext, limit, signal);
		trunkCommits = read.commits;
		gaps.push(...read.gaps);
		if (read.cut) cut.push(`^${read.cut}`);
		if (cutOff) {
			const total = Number(await git.text(['rev-list', '--count', ...tips, ...notTrunk], { signal }));
			const present = new Set(trunkCommits.map(commit => commit.hash));
			gaps.push(gap('gap:branches', touched.filter(hash => present.has(hash)), false, total - limit));
		}
	} else if (cutOff) {
		const total = Number(await git.text(['rev-list', '--count', ...tips], { signal }));
		gaps.push(gap('gap:branches', [], false, total - limit));
	}

	const [localOnly, remoteOnly] = (await Promise.all([
		run(['rev-list', '--stdin', '--not', '--remotes'], [...tips, ...cut]),
		run(['rev-list', '--stdin', '--not', '--branches', 'HEAD'], [...tips, ...cut]),
	])).map(hashes => new Set(hashes));
	const syncOf = (hash: string): Sync => localOnly.has(hash) ? 'local' : remoteOnly.has(hash) ? 'remote' : 'both';

	const all = [...commits, ...trunkCommits, ...gaps];
	connect(all, gaps, readShallow(dirs.common));
	for (const commit of all) commit.sync = syncOf(commit.gap ? commit.hash.replace(/^gap:/, '') : commit.hash);
	return {
		root: dirs.root,
		head: { hash: head, branch: branchName },
		trunk: trunk && { name: trunk.name, hash: trunk.hash, remote: trunk.remote },
		badTrunk: trunk ? undefined : options.trunk || undefined,
		branches,
		commits: inOrder(all, [head, ...branches.filter(branch => branch.name !== trunk?.name).map(branch => branch.hash)]),
		locals: refs.filter(ref => !ref.remote).sort((a, b) => b.date - a.date).map((ref): LocalBranch => ({
			name: ref.name,
			worktree: ref.worktree && ref.full !== headRef ? ref.worktree : undefined,
		})),
		operation,
		rebasing,
	};
}

async function readRefs(git: Git, signal?: AbortSignal): Promise<Ref[]> {
	const format = ['refname', 'objectname', 'objecttype', 'symref', 'committerdate:unix', 'worktreepath'].map(field => `%(${field})`).join('%00');
	const lines = await git.lines(['for-each-ref', `--format=${format}`, 'refs/heads', 'refs/remotes'], { signal });
	return lines.flatMap(line => {
		const [full, hash, type, symref, date, worktree] = line.split('\0');
		if (type !== 'commit') return [];
		const remote = full.startsWith('refs/remotes/');
		return [{ full, hash, symref, remote, name: full.replace(/^refs\/(heads|remotes)\//, ''), date: Number(date), worktree }];
	});
}

function findTrunk(refs: Ref[], setting?: string): Ref | undefined {
	const find = (...names: string[]) => names.map(name => refs.find(ref => ref.full === name)).find(ref => ref);
	if (setting) return find(setting, `refs/heads/${setting}`, `refs/remotes/${setting}`);
	const origin = refs.find(ref => ref.full === 'refs/remotes/origin/HEAD')?.symref;
	return find(
		...origin ? [origin] : [],
		'refs/remotes/origin/main', 'refs/heads/main',
		'refs/remotes/origin/master', 'refs/heads/master',
	);
}

/** From `rev-list --parents`: the commits with no parent in the same list. */
function bottoms(lines: string[]): string[] {
	const rows = lines.map(line => line.split(' '));
	const own = new Set(rows.map(([hash]) => hash));
	return rows.filter(([, ...parents]) => !parents.some(parent => own.has(parent))).map(([hash]) => hash);
}

/** Full names of the branches that contain any of these commits. */
async function containing(git: Git, hashes: string[], signal?: AbortSignal): Promise<string[]> {
	const found: string[] = [];
	// Windows limits a command line to 32,767 characters.
	for (let i = 0; i < hashes.length; i += 400) {
		const args = hashes.slice(i, i + 400).flatMap(hash => ['--contains', hash]);
		found.push(...await git.lines(['for-each-ref', '--format=%(refname)', ...args, 'refs/heads', 'refs/remotes'], { signal }));
	}
	return found;
}

const fields = ['%H', '%P', '%an', '%ae', '%at', '%s', '%B'];

async function readCommits(git: Git, args: string[], revs: string[], signal?: AbortSignal, trunk = false): Promise<Commit[]> {
	const output = await git.raw(
		['log', '--topo-order', '-z', '--no-show-signature', '--no-color', `--format=${fields.join('%x00')}`, ...args, '--stdin'],
		{ signal, input: revs.map(rev => `${rev}\n`).join('') },
	);
	const values = output.toString().split('\0');
	const commits: Commit[] = [];
	for (let i = 0; i + fields.length <= values.length; i += fields.length) {
		const [hash, parents, author, email, date, subject, message] = values.slice(i, i + fields.length);
		commits.push({
			hash, author, email, subject, trunk, date: Number(date), message: message.trim(), sync: 'both',
			parents: parents ? [...new Set(parents.split(' '))] : [],
		});
	}
	return commits;
}

function gap(hash: string, parents: string[], trunk: boolean, count?: number): Commit {
	return { hash, parents, trunk, author: '', email: '', date: 0, subject: '', message: '', sync: 'both', gap: { count } };
}

/**
 * Trunk, from its tip to `context` commits below the oldest one that is touched. Follows first parents
 * for the depth, so merged side branches don't use up the context.
 */
async function readTrunk(git: Git, tip: string, touched: string[], context: number, limit: number, signal?: AbortSignal):
	Promise<{ commits: Commit[]; gaps: Commit[]; cut?: string }> {
	// The newest commit that everything touched has in common, then the trunk commits above it.
	const base = touched.length > 1
		? await git.lines(['merge-base', '--octopus', '--all', ...touched], { signal }).catch(() => [])
		: touched;
	const above = touched.length
		? await git.lines(['rev-list', '--first-parent', '--stdin'], { signal, input: [tip, ...base.map(hash => `^${hash}`)].join('\n') + '\n' })
		: [];
	const from = above.length ? `${above.at(-1)}^` : tip;
	// Fails when the list above already ends at the first commit.
	const below = (await git.maybe(['rev-list', '--first-parent', `--max-count=${context + 2}`, from], { signal }))?.split('\n') ?? [];
	const cut = below.length === context + 2 ? below.pop() : undefined;
	const spine = [...above, ...below];

	const commits = await readCommits(git, [`--max-count=${limit + 1}`], [tip, ...touched, ...cut ? [`^${cut}`] : []], signal, true);
	const gaps: Commit[] = [];
	if (commits.length > limit) {
		// Too many to load: keep the newest, and whatever the shown branches touch. The rest becomes gaps.
		commits.length = limit;
		const loaded = new Set(commits.map(commit => commit.hash));
		const missing = [...touched, ...below].filter(hash => !loaded.has(hash));
		if (missing.length) commits.push(...await readCommits(git, ['--no-walk'], [...new Set(missing)], signal, true));
		for (const commit of commits) loaded.add(commit.hash);
		for (let i = 0; i < spine.length; i++) {
			if (loaded.has(spine[i])) continue;
			const start = i;
			while (i < spine.length && !loaded.has(spine[i])) i++;
			gaps.push(gap(`gap:${spine[start]}`, spine[i] ? [spine[i]] : [], true, i - start));
		}
		// Point the commit above each gap at it.
		const first = new Map(gaps.map(item => [item.hash.slice(4), item.hash]));
		for (const commit of commits) commit.parents = commit.parents.map(parent => first.get(parent) ?? parent);
	}
	if (cut) {
		gaps.push(gap(`gap:${cut}`, [], true));
		for (const commit of commits) commit.parents = commit.parents.map(parent => parent === cut ? `gap:${cut}` : parent);
	}
	return { commits, gaps, cut };
}

/** Points every parent that isn't loaded at the gap that stands for it, so no line just stops. */
function connect(commits: Commit[], gaps: Commit[], shallow: Set<string>): void {
	const present = new Set(commits.map(commit => commit.hash));
	const branchGap = gaps.find(item => !item.trunk);
	const trunkGap = gaps.findLast(item => item.trunk);
	const end = () => {
		const item = gap('gap:end', [], true);
		commits.push(item);
		present.add(item.hash);
		return item;
	};
	let last = trunkGap;
	for (const commit of [...commits]) {
		if (shallow.has(commit.hash) && !commit.parents.length) commit.parents = ['shallow'];
		commit.parents = [...new Set(commit.parents.map(parent => {
			if (present.has(parent)) return parent;
			return (!commit.trunk && branchGap || (last ??= end())).hash;
		}))];
	}
}

/** Commits whose parents a shallow clone left out. */
function readShallow(common: string): Set<string> {
	const file = join(common, 'shallow');
	return new Set(existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : []);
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

function readOperation(dir: string): { operation?: Operation; rebasing?: string } {
	const has = (name: string) => existsSync(join(dir, name));
	for (const folder of ['rebase-merge', 'rebase-apply']) {
		if (!has(folder)) continue;
		const file = join(dir, folder, 'head-name');
		const name = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
		return { operation: 'rebase', rebasing: name.startsWith('refs/heads/') ? name.slice(11) : undefined };
	}
	if (has('MERGE_HEAD')) return { operation: 'merge' };
	if (has('REVERT_HEAD')) return { operation: 'revert' };
	if (has('CHERRY_PICK_HEAD') || has('sequencer')) return { operation: 'cherry-pick' };
	return {};
}
