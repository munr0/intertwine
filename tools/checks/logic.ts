// The core compared with the plain queries in SPEC.md, section 12, on random repos.

import { join } from 'node:path';
import { assert, check, equal, run } from '../check.ts';
import { fromCommits, randomRepo, remoteOf, type Answer } from '../random.ts';
import { gitAsync, graphOf, removeTemp, tempDir } from '../repo.ts';

const root = tempDir('logic');

const short = (hashes: Iterable<string>) => [...hashes].map(hash => hash.slice(0, 9)).sort();

const ask = async (dir: string, ...args: string[]) => gitAsync(dir,
	// Undo any strange config in the repo, so these queries say what they mean.
	'-c', 'log.showSignature=false', '-c', 'color.ui=false', '-c', 'core.abbrev=40', '-c', 'log.follow=false', '-c', 'i18n.logOutputEncoding=UTF-8', ...args);

/** The answer by the plain queries, with none of the core's shortcuts. Several processes per branch, so slow. */
async function plain(dir: string, context: number, trunk: string | undefined, refs: string[], selected: string): Promise<Answer> {
	const list = async (...args: string[]) => (await ask(dir, ...args)).split('\n').filter(line => line);
	const passes = async (...args: string[]) => ask(dir, ...args).then(() => true, () => false);

	const remote = remoteOf(refs, selected);
	const yours = ['HEAD', ...remote ? [remote] : []];
	const shown = new Set([trunk, selected, remote].filter(name => name) as string[]);
	if (trunk) {
		for (const ref of refs) {
			for (const mine of yours) {
				for (const base of await list('merge-base', '--all', ref, mine).catch(() => [])) {
					if (!await passes('merge-base', '--is-ancestor', base, trunk)) shown.add(ref);
				}
			}
		}
	}
	const tips = ['HEAD', ...shown];
	const own = new Set(await list('rev-list', ...tips, ...trunk ? ['--not', trunk] : []));
	const expected = new Set(own);
	const below = new Set<string>();
	if (trunk) {
		const spine = await list('rev-list', '--first-parent', trunk);
		const touched = new Set<string>();
		for (const line of own.size ? await list('rev-list', '--parents', ...tips, '--not', trunk) : []) {
			for (const parent of line.split(' ').slice(1)) if (!own.has(parent)) touched.add(parent);
		}
		for (const mine of yours) if (await passes('merge-base', '--is-ancestor', mine, trunk)) touched.add((await list('rev-parse', mine))[0]);
		// How far down trunk's own line the touched commits lead, each by its own first parents.
		let depth = 0;
		for (const hash of touched) {
			const line = await list('rev-list', '--first-parent', hash);
			const end = line.findIndex(item => spine.includes(item));
			for (const item of end < 0 ? line : line.slice(0, end)) expected.add(item);
			if (end >= 0) depth = Math.max(depth, spine.indexOf(line[end]));
		}
		for (const hash of spine.slice(0, depth + context + 1)) expected.add(hash);
		for (const hash of spine.slice(depth, depth + context + 1)) below.add(hash);
	}
	return {
		trunk, shown, own, expected, context: below,
		localOnly: new Set(await list('rev-list', '--branches', 'HEAD', '--not', '--remotes')),
		remoteOnly: new Set(await list('rev-list', '--remotes', '--not', '--branches', 'HEAD')),
	};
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
		for (const key of ['shown', 'own', 'expected', 'context', 'localOnly', 'remoteOnly'] as const) equal(short(answer[key]), short(other[key]), `the two answers differ on ${key}`);
	}
	return { ...answer, facts, worktrees: linked, locals: real.filter(([ref]) => ref.startsWith('refs/heads/')) };
}

async function compare(dir: string, context: number, slow: boolean): Promise<void> {
	const [graph, answer] = await Promise.all([graphOf(dir, { trunkContext: context }), findAnswer(dir, context, slow)]);
	const name = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//, '');
	equal(graph.trunk?.name, answer.trunk && name(answer.trunk), 'trunk');
	equal(graph.counterpart?.name, answer.remote && name(answer.remote), 'remote branch of yours');
	equal(graph.branches.map(branch => branch.name).sort(), [...answer.shown].map(name).sort(), 'shown branches');

	const real = graph.commits.filter(commit => !commit.gap);
	equal(real.length, new Set(real.map(commit => commit.hash)).size, 'commits listed twice');
	equal(short(real.map(commit => commit.hash)), short(answer.expected), 'shown commits');
	equal(short(real.filter(commit => !commit.trunk).map(commit => commit.hash)), short(answer.own), 'commits not on trunk');
	equal(short(real.filter(commit => commit.context).map(commit => commit.hash)), short(answer.context), 'trunk below the branches');
	for (const commit of real) {
		const id = commit.hash.slice(0, 9);
		const [parents, author, date, subject, message] = answer.facts.get(commit.hash)!;
		equal([commit.author, String(commit.date), commit.subject, commit.message], [author, date, subject, message.trim()], `text of ${id}`);
		equal(commit.sync, answer.localOnly.has(commit.hash) ? 'local' : answer.remoteOnly.has(commit.hash) ? 'remote' : 'both', `sync state of ${id}`);
		const real = parents ? [...new Set(parents.split(' '))] : [];
		equal(commit.parents.filter(parent => !parent.startsWith('gap:')).sort(), real.filter(parent => answer.expected.has(parent)).sort(), `parents of ${id}`);
		const missing = real.filter(parent => !answer.expected.has(parent));
		const firstCut = missing.includes(real[0]);
		equal(commit.parents.filter(parent => parent.startsWith('gap:')).length, firstCut ? 1 : 0, `${id} says when its line is cut off`);
		equal(commit.hidden ?? 0, missing.length - Number(firstCut), `${id} says how many merged parents are hidden`);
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
