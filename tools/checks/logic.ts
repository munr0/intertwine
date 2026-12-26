// The core compared with the plain queries in SPEC.md, section 12, on random repos and named cases.

import { join } from 'node:path';
import { Git } from '../../src/core/git.ts';
import { findDirs, readGraph, type GraphOptions } from '../../src/core/graph.ts';
import type { Graph } from '../../src/protocol.ts';
import { assert, check, equal, run } from '../check.ts';
import { randomRepo } from '../random.ts';
import { gitAsync, removeTemp, tempDir } from '../repo.ts';

const root = tempDir('logic');

async function graphOf(dir: string, options?: GraphOptions): Promise<Graph> {
	const git = new Git(dir);
	const graph = await readGraph(git, (await findDirs(git))!, options);
	assert(graph, 'no graph');
	return graph;
}

const minus = (a: Set<string>, b: Set<string>) => new Set([...a].filter(item => !b.has(item)));
const short = (hashes: Iterable<string>) => [...hashes].map(hash => hash.slice(0, 9)).sort();

interface Answer { trunk?: string; shown: Set<string>; own: Set<string>; expected: Set<string>; localOnly: Set<string>; remoteOnly: Set<string> }

const ask = async (dir: string, ...args: string[]) => gitAsync(dir,
	// Undo any strange config in the repo, so these queries say what they mean.
	'-c', 'log.showSignature=false', '-c', 'color.ui=false', '-c', 'core.abbrev=40', '-c', 'log.follow=false', '-c', 'i18n.logOutputEncoding=UTF-8', ...args);

/** The answer by the plain queries, with none of the core's shortcuts. Several processes per branch, so slow. */
async function plain(dir: string, context: number, trunk: string | undefined, refs: string[], selected: string): Promise<Answer> {
	const list = async (...args: string[]) => (await ask(dir, ...args)).split('\n').filter(line => line);
	const passes = async (...args: string[]) => ask(dir, ...args).then(() => true, () => false);

	const shown = new Set([trunk, selected].filter(name => name) as string[]);
	if (trunk) {
		for (const ref of refs) {
			for (const base of await list('merge-base', '--all', ref, 'HEAD').catch(() => [])) {
				if (!await passes('merge-base', '--is-ancestor', base, trunk)) shown.add(ref);
			}
		}
	}
	const tips = ['HEAD', ...shown];
	const own = new Set(await list('rev-list', ...tips, ...trunk ? ['--not', trunk] : []));
	const expected = new Set(own);
	if (trunk) {
		const spine = await list('rev-list', '--first-parent', trunk);
		const touched = new Set<string>();
		for (const line of own.size ? await list('rev-list', '--parents', ...tips, '--not', trunk) : []) {
			for (const parent of line.split(' ').slice(1)) if (!own.has(parent)) touched.add(parent);
		}
		if (await passes('merge-base', '--is-ancestor', 'HEAD', trunk)) touched.add((await list('rev-parse', 'HEAD'))[0]);
		// How far down trunk's own line the oldest touched commit reaches.
		let depth = 0;
		for (const hash of touched) depth = Math.max(depth, Number(await ask(dir, 'rev-list', '--first-parent', '--count', trunk, `^${hash}`)));
		const cut = spine[depth + context + 1];
		for (const hash of await list('rev-list', trunk, ...cut ? ['--not', cut] : [])) expected.add(hash);
	}
	return {
		trunk, shown, own, expected,
		localOnly: new Set(await list('rev-list', '--branches', 'HEAD', '--not', '--remotes')),
		remoteOnly: new Set(await list('rev-list', '--remotes', '--not', '--branches', 'HEAD')),
	};
}

/** The same definitions worked out from the raw commit graph, with no Git process at all. */
function fromCommits(parents: Map<string, string[]>, hashes: Map<string, string>, head: string, context: number, trunk: string | undefined, selected: string): Answer {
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
	const mine = reach(head);
	const shown = new Set([trunk, selected].filter(name => name) as string[]);
	if (trunk) for (const [ref, hash] of hashes) if ([...reach(hash)].some(item => mine.has(item) && !onTrunk.has(item))) shown.add(ref);
	const own = minus(reach(head, ...[...shown].map(ref => hashes.get(ref)!)), onTrunk);
	let expected = own;
	if (trunk) {
		const spine: string[] = [];
		for (let hash: string | undefined = hashes.get(trunk); hash; hash = parents.get(hash)![0]) spine.push(hash);
		const touched = [...own].flatMap(hash => parents.get(hash)!).filter(hash => !own.has(hash));
		if (onTrunk.has(head)) touched.push(head);
		const depth = Math.max(0, ...touched.map(hash => {
			const below = reach(hash);
			const at = spine.findIndex(item => below.has(item));
			return at < 0 ? spine.length : at;
		}));
		const cut = spine[depth + context + 1];
		expected = new Set([...own, ...minus(onTrunk, cut ? reach(cut) : new Set())]);
	}
	const locals = reach(head, ...[...hashes].filter(([ref]) => ref.startsWith('refs/heads/')).map(([, hash]) => hash));
	const remotes = reach(...[...hashes].filter(([ref]) => ref.startsWith('refs/remotes/')).map(([, hash]) => hash));
	return { trunk, shown, own, expected, localOnly: minus(locals, remotes), remoteOnly: minus(remotes, locals) };
}

async function findAnswer(dir: string, context: number, slow: boolean) {
	const [refLines, records, worktreeText] = await Promise.all([
		ask(dir, 'for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(objectname)%00%(symref)%00%(HEAD)%00%(committerdate:unix)', 'refs/heads', 'refs/remotes'),
		ask(dir, 'log', '-z', '--branches', '--remotes', 'HEAD', '--format=tformat:%H%x01%P%x01%an%x01%at%x01%s%x01%B'),
		ask(dir, 'worktree', 'list', '--porcelain'),
	]);
	const refs = refLines.split('\n').map(line => line.split('\0'));
	const real = refs.filter(([, , symref]) => !symref);
	const names = real.map(([ref]) => ref);
	const origin = refs.find(([ref]) => ref === 'refs/remotes/origin/HEAD')?.[2] ?? '';
	const trunk = [origin, 'refs/remotes/origin/main', 'refs/heads/main', 'refs/remotes/origin/master', 'refs/heads/master'].find(name => names.includes(name));
	const [main, ...linked] = worktreeText.split('\n\n').map(block => ({
		path: /^worktree (.*)$/m.exec(block)?.[1], head: /^HEAD (.*)$/m.exec(block)![1], branch: /^branch refs\/heads\/(.*)$/m.exec(block)?.[1],
	}));
	const selected = main.branch ? `refs/heads/${main.branch}` : '';
	const facts = new Map(records.split('\0').map(record => {
		const [hash, ...rest] = record.split('\x01');
		return [hash, rest];
	}));
	const answer = fromCommits(
		new Map([...facts].map(([hash, [parents]]) => [hash, parents ? parents.split(' ') : []])),
		new Map(real.map(([ref, hash]) => [ref, hash])), main.head, context, trunk, selected,
	);
	if (slow) {
		// Proves the quick answer as well as the core.
		const other = await plain(dir, context, trunk, names, selected);
		for (const key of ['shown', 'own', 'expected', 'localOnly', 'remoteOnly'] as const) equal(short(answer[key]), short(other[key]), `the two answers differ on ${key}`);
	}
	return { ...answer, facts, worktrees: linked, locals: real.filter(([ref]) => ref.startsWith('refs/heads/')) };
}

async function compare(dir: string, context: number, slow: boolean): Promise<void> {
	const [graph, answer] = await Promise.all([graphOf(dir, { trunkContext: context }), findAnswer(dir, context, slow)]);
	const name = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//, '');
	equal(graph.trunk?.name, answer.trunk && name(answer.trunk), 'trunk');
	equal(graph.branches.map(branch => branch.name).sort(), [...answer.shown].map(name).sort(), 'shown branches');

	const real = graph.commits.filter(commit => !commit.gap);
	equal(real.length, new Set(real.map(commit => commit.hash)).size, 'commits listed twice');
	equal(short(real.map(commit => commit.hash)), short(answer.expected), 'shown commits');
	equal(short(real.filter(commit => !commit.trunk).map(commit => commit.hash)), short(answer.own), 'commits not on trunk');
	for (const commit of real) {
		const id = commit.hash.slice(0, 9);
		const [parents, author, date, subject, message] = answer.facts.get(commit.hash)!;
		equal([commit.author, String(commit.date), commit.subject, commit.message], [author, date, subject, message.trim()], `text of ${id}`);
		equal(commit.sync, answer.localOnly.has(commit.hash) ? 'local' : answer.remoteOnly.has(commit.hash) ? 'remote' : 'both', `sync state of ${id}`);
		const real = parents ? [...new Set(parents.split(' '))] : [];
		equal(commit.parents.filter(parent => !parent.startsWith('gap:')).sort(), real.filter(parent => answer.expected.has(parent)).sort(), `parents of ${id}`);
		equal(commit.parents.some(parent => parent.startsWith('gap:')), real.some(parent => !answer.expected.has(parent)), `${id} says when a parent is cut off`);
	}
	const row = new Map(graph.commits.map((commit, i) => [commit.hash, i]));
	for (const commit of graph.commits) {
		for (const parent of commit.parents) assert(row.get(parent)! > row.get(commit.hash)!, `${commit.hash.slice(0, 9)} must come before its parent`);
	}

	const dates = new Map(answer.locals.map(([ref, , , , date]) => [name(ref), date]));
	equal(graph.locals.map(branch => branch.name).sort(), [...dates.keys()].sort(), 'branches in the switcher');
	const order = graph.locals.map(branch => Number(dates.get(branch.name)));
	equal(order, order.toSorted((a, b) => b - a), 'switcher order');
	for (const { path, branch } of answer.worktrees.filter(worktree => worktree.branch)) {
		equal(graph.locals.find(local => local.name === branch)?.worktree, path, `worktree of ${branch}`);
	}
}

const seeds = Number(process.env.SEEDS ?? 100);
const firstSeed = Number(process.env.SEED ?? 1);

check(`${seeds} random repos match the plain queries`, async () => {
	const seen: Record<string, number> = {};
	const queue = Array.from({ length: seeds }, (_, i) => firstSeed + i);
	const failures: string[] = [];
	await Promise.all(Array.from({ length: 8 }, async () => {
		for (let seed = queue.shift(); seed !== undefined; seed = queue.shift()) {
			const dir = join(root, `repo-${seed}`);
			try {
				const { notes } = await randomRepo(dir, seed);
				for (const note of notes) seen[note] = (seen[note] ?? 0) + 1;
				await compare(dir, seed % 4 ? 10 : 1, seed % 5 === 0);
			} catch (error) {
				failures.push(`SEED=${seed} SEEDS=1: ${(error as Error).message}`);
			}
		}
	}));
	assert(!failures.length, `${failures.length} failed\n${failures.slice(0, 4).join('\n')}`);
	for (const note of ['detached', 'worktree', 'strange config']) assert(seeds < 100 || seen[note] >= 5, `too few random repos with: ${note}`);
});

await run(() => removeTemp(root));
