// Random repos, from a seed, so any failure can be replayed.

import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inOrder } from '../src/core/graph.ts';
import type { Branch, Commit, Graph } from '../src/protocol.ts';
import { gitAsync, RepoBuilder } from './repo.ts';

export type Random = (below: number) => number;

/** mulberry32: small, fast and the same everywhere. */
export function random(seed: number): Random {
	return below => {
		seed = seed + 0x6D2B79F5 | 0;
		let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
		t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
		return Math.floor(((t ^ t >>> 14) >>> 0) / 4294967296 * below);
	};
}

const strangeConfig = `
[log]
	showSignature = true
	decorate = full
	date = relative
	follow = true
	abbrevCommit = true
[format]
	pretty = oneline
[color]
	ui = always
[core]
	abbrev = 5
	quotePath = true
[diff]
	noprefix = true
	mnemonicPrefix = true
	external = does-not-exist
[i18n]
	logOutputEncoding = ISO-8859-1
`;

const messages = ['Fix it', 'Ünïcode – ✓', 'Subject\n\nBody line one\nBody line two', '  odd   spacing ', 'Two\nline subject', ''];

/** A history in memory. Commits are named; refs and HEAD point at names. */
export interface History {
	commits: { name: string; parents: string[]; message: string; author: string }[];
	/** Full ref name to commit name. */
	refs: Map<string, string>;
	/** A local branch name, or a commit name when detached. */
	head: string;
	detached: boolean;
	/** Commits that are only on your remote branch count as copies of yours, except every fifth. */
	copies: boolean;
}

/** Branches that fork from anywhere, merges of older commits, remotes ahead, behind or gone. */
export function randomHistory(pick: Random): History {
	const chance = (percent: number) => pick(100) < percent;
	const commits: History['commits'] = [];
	const lines = new Map([['main', '']]);
	const any = () => commits[pick(commits.length)].name;
	const count = 4 + pick(pick(4) ? 30 : 90);
	for (let i = 0; i < count; i++) {
		const all = [...lines.keys()];
		let line = chance(45) ? 'main' : all[pick(all.length)];
		if (i > 1 && lines.size < 9 && chance(18)) {
			line = `b${lines.size}`;
			// Now and then a history of its own.
			lines.set(line, chance(4) ? '' : any());
		}
		const tip = lines.get(line);
		const parents = tip ? [tip] : [];
		if (tip && chance(18)) {
			// Any commit, not only a branch tip.
			const other = any();
			if (other !== tip) parents.push(other);
		}
		commits.push({ name: `c${i}`, parents, message: messages[pick(messages.length)], author: chance(20) ? 'Zoë Åström' : 'Sam Ortiz' });
		lines.set(line, `c${i}`);
	}
	const refs = new Map([['refs/heads/zz', any()]]);
	for (const [line, tip] of lines) {
		if (!tip) continue;
		const anywhere = () => chance(60) ? tip : any();
		if (line === 'main' ? chance(85) : chance(70)) refs.set(`refs/heads/${line}`, tip);
		if (line === 'main' ? chance(75) : chance(55)) refs.set(`refs/remotes/origin/${line}`, anywhere());
		if (chance(10)) refs.set(`refs/remotes/fork/${line}`, anywhere());
	}
	const branches = [...refs.keys()].filter(ref => ref.startsWith('refs/heads/')).map(ref => ref.slice(11));
	const detached = chance(15);
	const head = detached ? any() : branches[pick(branches.length)];
	return { commits, refs, detached, head, copies: chance(50) };
}

export async function randomRepo(dir: string, seed: number): Promise<{ notes: string[] }> {
	const pick = random(seed);
	const chance = (percent: number) => pick(100) < percent;
	const history = randomHistory(pick);
	const builder = new RepoBuilder();
	for (const { name, ...commit } of history.commits) builder.commit(name, commit);
	for (const [ref, name] of history.refs) builder.branch(ref.replace(/^refs\/(heads|remotes)\//, ''), name, ref.startsWith('refs/remotes/'));
	if (!history.detached) builder.on(history.head);
	const hashes = builder.build(dir, { checkout: false });
	const notes: string[] = [];
	if (history.detached) {
		notes.push('detached');
		writeFileSync(join(dir, '.git', 'HEAD'), `${hashes.get(history.head)!}\n`);
	}
	if (chance(15)) {
		const free = [...history.refs.keys()].find(ref => ref.startsWith('refs/heads/') && ref !== `refs/heads/${history.head}`);
		if (free) {
			notes.push('worktree');
			await gitAsync(dir, 'worktree', 'add', '-q', join(dir, '..', `worktree-${seed}`), free.slice(11));
		}
	}
	if (chance(40)) {
		notes.push('strange config');
		appendFileSync(join(dir, '.git', 'config'), strangeConfig);
	}
	return { notes };
}

/** What the graph should hold, by full ref name and commit. */
/** `context` is trunk's own line from the oldest touched commit down. */
export interface Answer { trunk?: string; remote?: string; shown: Set<string>; own: Set<string>; expected: Set<string>; context: Set<string>; localOnly: Set<string>; remoteOnly: Set<string> }

const minus = (a: Set<string>, b: Set<string>) => new Set([...a].filter(item => !b.has(item)));

/** The remote branch with the name of yours, from `origin` if there is a choice. No random repo sets one to follow. */
export function remoteOf(refs: string[], selected: string): string | undefined {
	const name = selected.replace('refs/heads/', '');
	const found = name ? refs.filter(ref => ref.startsWith('refs/remotes/') && ref.split('/').slice(3).join('/') === name) : [];
	return found.find(ref => ref.startsWith('refs/remotes/origin/')) ?? found[0];
}

/** The definitions in SPEC.md worked out from the raw commit graph, with no Git process at all. */
export function fromCommits(parents: Map<string, string[]>, hashes: Map<string, string>, head: string, context: number, trunk: string | undefined, selected: string): Answer {
	const reach = (...from: string[]) => {
		const seen = new Set<string>();
		for (const queue = [...from]; queue.length;) {
			const hash = queue.pop()!;
			if (seen.has(hash)) continue;
			seen.add(hash);
			queue.push(...parents.get(hash)!);
		}
		return seen;
	};
	const onTrunk = trunk ? reach(hashes.get(trunk)!) : new Set<string>();
	const remote = remoteOf([...hashes.keys()], selected);
	const yours = [head, ...remote ? [hashes.get(remote)!] : []];
	const mine = reach(...yours);
	const shown = new Set([trunk, selected, remote].filter(name => name) as string[]);
	if (trunk) for (const [ref, hash] of hashes) if ([...reach(hash)].some(item => mine.has(item) && !onTrunk.has(item))) shown.add(ref);
	const own = minus(reach(head, ...[...shown].map(ref => hashes.get(ref)!)), onTrunk);
	const expected = new Set(own);
	const below = new Set<string>();
	if (trunk) {
		const line = (from: string) => {
			const found: string[] = [];
			for (let hash: string | undefined = from; hash; hash = parents.get(hash)![0]) found.push(hash);
			return found;
		};
		const spine = line(hashes.get(trunk)!);
		const touched = [...own].flatMap(hash => parents.get(hash)!).filter(hash => !own.has(hash));
		touched.push(...yours.filter(hash => onTrunk.has(hash)));
		let depth = 0;
		for (const hash of touched) {
			const path = line(hash);
			const end = path.findIndex(item => spine.includes(item));
			for (const item of end < 0 ? path : path.slice(0, end)) expected.add(item);
			if (end >= 0) depth = Math.max(depth, spine.indexOf(path[end]));
		}
		for (const hash of spine.slice(0, depth + context + 1)) expected.add(hash);
		for (const hash of spine.slice(depth, depth + context + 1)) below.add(hash);
	}
	const locals = reach(head, ...[...hashes].filter(([ref]) => ref.startsWith('refs/heads/')).map(([, hash]) => hash));
	const remotes = reach(...[...hashes].filter(([ref]) => ref.startsWith('refs/remotes/')).map(([, hash]) => hash));
	return { trunk, remote, shown, own, expected, context: below, localOnly: minus(locals, remotes), remoteOnly: minus(remotes, locals) };
}

/** The graph that the core would read from a repo with this history. */
export function graphOfHistory(history: History, context = 10): Graph {
	const parents = new Map(history.commits.map(commit => [commit.name, commit.parents]));
	const head = history.detached ? history.head : history.refs.get(`refs/heads/${history.head}`)!;
	const trunk = ['refs/remotes/origin/main', 'refs/heads/main'].find(ref => history.refs.has(ref));
	const answer = fromCommits(parents, history.refs, head, context, trunk, history.detached ? '' : `refs/heads/${history.head}`);
	const branch = (ref: string): Branch => ({ name: ref.replace(/^refs\/(heads|remotes)\//, ''), hash: history.refs.get(ref)!, remote: ref.startsWith('refs/remotes/') });
	const branches = [...answer.shown].sort().map(branch);
	const base = { email: 'sam@example.com', date: 1767603600, committed: 1767603600 };
	const behind = new Set<string>();
	if (history.copies && answer.remote) {
		const below = (from: string, found: Set<string>) => {
			for (const queue = [from]; queue.length;) {
				const name = queue.pop()!;
				if (!found.has(name) && found.add(name)) queue.push(...parents.get(name)!);
			}
			return found;
		};
		const here = below(head, new Set());
		for (const name of below(history.refs.get(answer.remote)!, new Set())) if (!here.has(name) && answer.own.has(name) && Number(/\d+/.exec(name)) % 5) behind.add(name);
	}
	const commits = history.commits.filter(commit => answer.expected.has(commit.name)).map((commit): Commit => ({
		...base, hash: commit.name, author: commit.author, subject: `${commit.name} ${commit.message.split('\n')[0]}`, message: commit.message,
		parents: [...new Set(commit.parents.flatMap((parent, i) => answer.expected.has(parent) ? parent : i ? [] : 'gap:end'))],
		hidden: commit.parents.filter((parent, i) => i && !answer.expected.has(parent)).length || undefined,
		sync: answer.localOnly.has(commit.name) ? 'local' : answer.remoteOnly.has(commit.name) ? 'remote' : 'both', trunk: !answer.own.has(commit.name),
		context: answer.context.has(commit.name) || undefined, copy: behind.has(commit.name) ? head : undefined,
	}));
	if (commits.some(commit => commit.parents.includes('gap:end'))) {
		commits.push({ ...base, hash: 'gap:end', author: '', subject: '', message: '', parents: [], sync: 'both', trunk: true, gap: {} });
	}
	return {
		root: 'C:/project', head: { hash: head, branch: history.detached ? undefined : history.head }, trunk: trunk && branch(trunk), counterpart: answer.remote && branch(answer.remote).name, branches,
		commits: inOrder(commits, [head, ...answer.remote ? [history.refs.get(answer.remote)!] : [], ...branches.filter(item => item.name !== (trunk && branch(trunk).name)).map(item => item.hash)]),
		locals: [...history.refs.keys()].filter(ref => ref.startsWith('refs/heads/')).map(ref => ({ name: ref.slice(11) })),
	} as Graph;
}
