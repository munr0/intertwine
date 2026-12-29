// Named cases for the core that random repos don't reach: limits, missing trunks, shallow clones,
// operations in progress, and repos with a great many refs.

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSize } from '../../src/core/changes.ts';
import { quietFetch } from '../../src/core/fetch.ts';
import { Git } from '../../src/core/git.ts';
import { matchCommits } from '../../src/core/match.ts';
import { findDirs, readGraph, type GraphCache, type GraphOptions } from '../../src/core/graph.ts';
import type { Graph } from '../../src/protocol.ts';
import { assert, check, equal, run } from '../check.ts';
import { git, graphOf, maybeGraph, RepoBuilder, removeTemp, tempDir } from '../repo.ts';

const root = tempDir('cases');
let count = 0;
const folder = () => join(root, `repo-${count++}`);

/** Every parent is present, so no line can just stop. */
function assertConnected(graph: Graph): void {
	const hashes = new Set(graph.commits.map(commit => commit.hash));
	for (const commit of graph.commits) for (const parent of commit.parents) assert(hashes.has(parent), `${commit.subject} lost its parent`);
}

const names = (graph: Graph) => graph.branches.map(branch => branch.name).sort();

function feature(trunkLength: number, fork: number, own = 1): RepoBuilder {
	const builder = new RepoBuilder().chain('T', trunkLength).chain('F', own, `T${fork}`);
	return builder.on('work').branch('origin/main', `T${trunkLength}`).branch('work', `F${own}`);
}

check('trunk setting wins, then origin/HEAD, then main, then master', async () => {
	const dir = folder();
	const builder = new RepoBuilder().chain('T', 3).chain('F', 1, 'T1')
		.branch('work', 'F1').branch('main', 'T2').branch('master', 'T1').branch('origin/master', 'T3').branch('develop', 'T3').branch('origin/main', 'T3');
	builder.on('work').build(dir, { checkout: false });
	equal((await graphOf(dir)).trunk?.name, 'origin/main', 'from origin/HEAD');
	equal((await graphOf(dir, { trunk: 'develop' })).trunk?.name, 'develop', 'from the setting');
	equal((await graphOf(dir, { trunk: 'origin/master' })).trunk?.name, 'origin/master', 'from the setting, a remote branch');
	git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/master');
	equal((await graphOf(dir)).trunk?.name, 'origin/master', 'from origin/HEAD, when it is master');
	git(dir, 'symbolic-ref', '-d', 'refs/remotes/origin/HEAD');
	equal((await graphOf(dir)).trunk?.name, 'origin/main', 'origin/main first');
	git(dir, 'update-ref', '-d', 'refs/remotes/origin/main');
	equal((await graphOf(dir)).trunk?.name, 'main', 'then main');
	git(dir, 'update-ref', '-d', 'refs/heads/main');
	equal((await graphOf(dir)).trunk?.name, 'origin/master', 'then origin/master');
	git(dir, 'update-ref', '-d', 'refs/remotes/origin/master');
	equal((await graphOf(dir)).trunk?.name, 'master', 'then master');
});

check('in a fork, trunk is the remote branch that your own main follows', async () => {
	const dir = folder();
	new RepoBuilder().chain('T', 5).chain('F', 1, 'T5').branch('work', 'F1').branch('main', 'T5').branch('origin/main', 'T2').branch('upstream/main', 'T5', true)
		.on('work').build(dir, { checkout: false });
	equal((await graphOf(dir)).trunk?.name, 'origin/main', 'when main follows nothing');
	for (const remote of ['origin', 'upstream']) git(dir, 'remote', 'add', remote, `../${remote}.git`);
	const follow = (remote: string, branch: string) => {
		git(dir, 'config', 'branch.main.remote', remote);
		git(dir, 'config', 'branch.main.merge', `refs/heads/${branch}`);
	};
	follow('upstream', 'main');
	const graph = await graphOf(dir);
	equal(graph.trunk?.name, 'upstream/main', 'when main follows the original');
	equal(graph.commits.filter(commit => !commit.trunk).map(commit => commit.subject), ['F1'], 'what the fork is behind by is not yours');
	equal((await graphOf(dir, { trunk: 'origin/main' })).trunk?.name, 'origin/main', 'the setting still wins');
	follow('origin', 'main');
	equal((await graphOf(dir)).trunk?.name, 'origin/main', 'when main follows the fork');
	git(dir, 'update-ref', 'refs/remotes/upstream/develop', 'refs/heads/main');
	follow('upstream', 'develop');
	equal((await graphOf(dir)).trunk?.name, 'origin/main', 'when main follows a branch with another name');
});

check('the size of a commit counts its files and lines', async () => {
	const dir = folder();
	const lines = (count: number) => 'line\n'.repeat(count);
	const commits = new RepoBuilder()
		.commit('A', { files: { 'a.txt': lines(3), 'b.txt': lines(2) } })
		.commit('B', { parents: ['A'], files: { 'a.txt': lines(1), 'c.txt': lines(4) } })
		.commit('C', { parents: ['A'], files: { 'd.txt': lines(1) } })
		.commit('M', { parents: ['B', 'C'], files: {} })
		.commit('E', { parents: ['M'], files: {} })
		.branch('main', 'E').build(dir, { checkout: false });
	const size = (name: string) => readSize(new Git(dir), commits.get(name)!);
	equal(await size('A'), { files: 2, added: 5, deleted: 0 }, 'the first commit');
	equal(await size('B'), { files: 2, added: 4, deleted: 2 }, 'an ordinary one');
	equal(await size('M'), { files: 1, added: 1, deleted: 0 }, 'a merge, against its first parent');
	equal(await size('E'), { files: 0, added: 0, deleted: 0 }, 'an empty one');
	equal(await readSize(new Git(dir), 'f'.repeat(40)), undefined, 'one that is not there');
});

check('no trunk: only the selected branch', async () => {
	const dir = folder();
	const builder = new RepoBuilder().chain('A', 3).chain('B', 2, 'A2').branch('work', 'A3').branch('other', 'B2');
	builder.on('work').build(dir, { checkout: false });
	for (const options of [{}, { trunk: 'nope' }]) {
		const graph = await graphOf(dir, options);
		equal(graph.trunk, undefined, 'trunk');
		equal(graph.badTrunk, options.trunk, 'the setting that did not match');
		equal(names(graph), ['work'], 'branches');
		equal(graph.commits.map(commit => commit.subject), ['A3', 'A2', 'A1'], 'commits');
	}
});

check('a branch with no commits of its own shows trunk and its tip', async () => {
	const dir = folder();
	const builder = new RepoBuilder().chain('T', 40).branch('origin/main', 'T40').branch('work', 'T30').branch('other', 'T35');
	builder.on('work').build(dir, { checkout: false });
	const graph = await graphOf(dir);
	equal(names(graph), ['origin/main', 'work'], 'branches');
	equal(graph.commits.filter(commit => !commit.gap).length, 21, 'trunk from its tip to 10 below the branch');
});

check('the remote copy of your branch is always shown, and no other', async () => {
	const dir = folder();
	// Not one commit in common, as after a rebase of everything.
	const hashes = feature(5, 3).chain('X', 2, 'T3').branch('origin/work', 'X2').branch('origin/sam/work', 'X1').branch('origin/develop', 'T4').build(dir, { checkout: false });
	const shown = async () => { const graph = await graphOf(dir); return [graph.counterpart?.name, names(graph)]; };
	equal(await shown(), ['origin/work', ['origin/main', 'origin/sam/work', 'origin/work', 'work']], 'by its name, with a branch that shares its commits');
	git(dir, 'config', 'remote.origin.url', '.');
	git(dir, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
	git(dir, 'config', 'branch.work.remote', 'origin');
	git(dir, 'config', 'branch.work.merge', 'refs/heads/sam/work');
	equal((await shown())[0], 'origin/sam/work', 'the one it follows, when that has its name too');
	git(dir, 'config', 'branch.work.merge', 'refs/heads/develop');
	equal((await shown())[0], 'origin/work', 'not the one it follows, when that is another branch');
	git(dir, 'update-ref', 'refs/remotes/origin/work', hashes.get('T1')!);
	const merged = await graphOf(dir);
	assert(merged.commits.some(commit => commit.hash === hashes.get('T1')), 'a remote copy far down trunk must be in the graph');
	equal(names(merged).includes('origin/work'), true, 'its name, with nothing of its own left');
	assertConnected(merged);
	git(dir, 'update-ref', '-d', 'refs/remotes/origin/work');
	git(dir, 'switch', '-q', '--detach', 'work');
	equal(await shown(), [undefined, ['origin/main', 'work']], 'none for a detached HEAD');
});

check('what is remembered between reads never changes the graph', async () => {
	const dir = folder();
	const hashes = feature(8, 3, 5).chain('S', 2, 'F2').branch('origin/sam', 'S2').chain('X', 2, 'T7').branch('origin/other', 'X2').build(dir);
	const cache: GraphCache = {};
	const commit = (name: string) => git(dir, 'commit', '-q', '--allow-empty', '-m', name);
	const steps: [name: string, act: () => unknown][] = [
		['at first', () => undefined],
		['a commit', () => commit('One more')],
		['a branch on yours', () => git(dir, 'branch', 'helper', 'HEAD~1')],
		['trunk moves on', () => git(dir, 'update-ref', 'refs/remotes/origin/main', git(dir, 'commit-tree', 'origin/main^{tree}', '-p', 'origin/main', '-m', 'Trunk moved'))],
		['a rebase', () => git(dir, 'rebase', '-q', 'origin/main')],
		['yours is merged', () => git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD~1')],
		['and taken back', () => git(dir, 'update-ref', 'refs/remotes/origin/main', hashes.get('T6')!)],
		['another branch', () => git(dir, 'switch', '-q', '--detach', 'origin/other')],
		['a merge of yours', () => git(dir, 'merge', '-q', '--no-ff', '-m', 'Merge', hashes.get('F3')!)],
		['a branch goes', () => git(dir, 'update-ref', '-d', 'refs/remotes/origin/sam')],
	];
	for (const [name, act] of steps) {
		act();
		const [kept, fresh] = await Promise.all([graphOf(dir, { cache }), graphOf(dir)]);
		equal(kept, fresh, name);
	}
});

check('older copies of your commits on the remote are recognised, and changes by others are not', async () => {
	const dir = folder();
	const hashes = feature(5, 3, 3).branch('origin/work', 'F3').build(dir);
	const copies = async () => { const { commits } = await graphOf(dir); return commits.filter(commit => commit.copy).map(commit => `${commit.subject} of ${commits.find(own => own.hash === commit.copy)!.subject}`).sort(); };
	equal(await copies(), [], 'nothing is a copy while both are the same');
	git(dir, 'rebase', '-q', 'origin/main');
	equal(await copies(), ['F1 of F1', 'F2 of F2', 'F3 of F3'], 'after a rebase');
	writeFileSync(join(dir, 'F3.txt'), 'changed\n');
	git(dir, 'commit', '-q', '-a', '--amend', '-m', 'Reworked');
	equal(await copies(), ['F1 of F1', 'F2 of F2', 'F3 of Reworked'], 'after an amend of all of it');
	// A teammate rewrites the last one, later than you did.
	git(dir, 'switch', '-q', '--detach', hashes.get('F3')!);
	writeFileSync(join(dir, 'F3.txt'), 'by a teammate\n');
	const later = `${Math.floor(Date.now() / 1000) + 60} +0000`;
	git(dir, '-c', 'user.name=Sam', 'commit', '-q', '-a', '--amend', '--no-edit');
	const raw = git(dir, 'cat-file', 'commit', 'HEAD').replace(/^committer .*$/m, `committer Sam <sam@example.com> ${later}`);
	writeFileSync(join(dir, '..', 'raw'), `${raw}\n`);
	git(dir, 'update-ref', 'refs/remotes/origin/work', git(dir, 'hash-object', '-t', 'commit', '-w', join(dir, '..', 'raw')));
	git(dir, 'switch', '-q', 'work');
	equal(await copies(), ['F1 of F1', 'F2 of F2'], 'after a teammate changed one');
});

check('tags and stashes are never shown', async () => {
	const dir = folder();
	// Both sit on top of your own work, so they would count as related if they were branches.
	const hashes = feature(5, 3).chain('X', 1, 'F1').build(dir, { checkout: false });
	git(dir, 'tag', 'v1', hashes.get('X1')!);
	git(dir, 'update-ref', 'refs/stash', hashes.get('X1')!);
	const graph = await graphOf(dir);
	equal(names(graph), ['origin/main', 'work'], 'branches');
	assert(!graph.commits.some(commit => commit.hash === hashes.get('X1')), 'the commit they point at is shown');
});

check('an unchanged repo is not read again, and any change is noticed', async () => {
	const dir = folder();
	feature(5, 3).build(dir);
	const cache: GraphCache = {};
	const read = (options?: GraphOptions) => graphOf(dir, { ...options, cache });
	let last = await read();
	assert(await read() === last, 'the same repo gave another graph');
	const changes: Record<string, () => unknown> = {
		'a commit': () => git(dir, 'commit', '-q', '--allow-empty', '-m', 'More'),
		'a push': () => git(dir, 'update-ref', 'refs/remotes/origin/work', 'HEAD'),
		'a new branch': () => git(dir, 'branch', 'idea'),
		'a detached HEAD': () => git(dir, 'switch', '-q', '--detach'),
		'a rebase in progress': () => mkdirSync(join(dir, '.git', 'rebase-merge')),
	};
	for (const [name, change] of Object.entries(changes)) {
		change();
		const next = await read();
		assert(next !== last, `${name} was not noticed`);
		last = next;
	}
	assert(await read({ trunkContext: 1 }) !== last, 'a setting was not noticed');
});

check('limits say what they left out and never drop a connection', async () => {
	const dir = folder();
	feature(3000, 800, 3).build(dir, { checkout: false });
	const graph = await graphOf(dir, { limit: 100 });
	assertConnected(graph);
	const real = graph.commits.filter(commit => !commit.gap);
	assert(real.length < 130, `loaded ${real.length} commits`);
	const subjects = real.map(commit => commit.subject);
	for (const subject of ['F1', 'T3000', 'T800', 'T790']) assert(subjects.includes(subject), `${subject} is missing`);
	const left = graph.commits.flatMap(commit => commit.gap?.count ?? []).reduce((a, b) => a + b, 0);
	equal(left + real.length, 3 + (3000 - 790 + 1), 'loaded and left-out commits add up');
	equal(graph.commits.at(-1)?.gap, {}, 'the last row says that history goes on');

	const long = folder();
	feature(20, 15, 300).build(long, { checkout: false });
	const capped = await graphOf(long, { limit: 100 });
	assertConnected(capped);
	equal(capped.commits.find(commit => commit.hash === 'gap:branches')?.gap?.count, 200, 'branch commits left out');
	const fork = capped.commits.find(commit => commit.subject === 'T15')!;
	equal(capped.commits.find(commit => commit.hash === 'gap:branches')?.parents, [fork.hash], 'the cut branch still joins trunk');
});

check('a shallow clone says its history is cut', async () => {
	const dir = folder();
	feature(9, 5, 2).build(dir, { checkout: false });
	const clone = folder();
	git(root, 'clone', '-q', '--depth=2', '--no-single-branch', `file://${dir.replaceAll('\\', '/')}`, clone);
	const graph = await graphOf(clone);
	assertConnected(graph);
	assert(graph.commits.some(commit => commit.gap), 'no gap is shown');
});

check('histories that share nothing are both shown whole', async () => {
	const dir = folder();
	const builder = new RepoBuilder().chain('T', 30).chain('O', 3).branch('main', 'T30').branch('work', 'O3');
	builder.on('work').build(dir, { checkout: false });
	const graph = await graphOf(dir);
	assertConnected(graph);
	equal(graph.commits.filter(commit => !commit.trunk).map(commit => commit.subject), ['O3', 'O2', 'O1'], 'own commits');
	equal(graph.commits.filter(commit => commit.trunk && !commit.gap).length, 11, 'trunk tip and 10 below');
});

check('operations in progress are recognised', async () => {
	const dir = folder();
	const builder = new RepoBuilder().commit('T1', { files: { a: '1\n' } }).commit('T2', { parents: ['T1'], files: { a: '2\n' } })
		.commit('F1', { parents: ['T1'], files: { b: '1\n' } }).commit('F2', { parents: ['F1'], files: { a: '3\n' } })
		.commit('S1', { parents: ['F1'] })
		.branch('main', 'T2').branch('work', 'F2').branch('stacked', 'S1');
	const hashes = builder.on('work').build(dir);
	const fails = (...args: string[]) => { try { git(dir, ...args); } catch { return; } throw new Error(`git ${args[0]} should have stopped`); };
	equal((await graphOf(dir)).operation, undefined, 'at rest');
	fails('merge', 'main');
	equal((await graphOf(dir)).operation, 'merge', 'merge');
	git(dir, 'merge', '--abort');
	fails('cherry-pick', 'main');
	equal((await graphOf(dir)).operation, 'cherry-pick', 'cherry-pick');
	git(dir, 'cherry-pick', '--abort');
	fails('revert', hashes.get('T1')!);
	equal((await graphOf(dir)).operation, 'revert', 'revert');
	git(dir, 'revert', '--abort');
	git(dir, 'bisect', 'start', 'work', hashes.get('T1')!);
	{
		const graph = await graphOf(dir);
		equal([graph.operation, graph.onBranch, graph.head.branch], ['bisect', 'work', undefined], 'bisect');
		assert(names(graph).includes('work'), 'the branch being bisected must stay visible');
	}
	git(dir, 'bisect', 'reset');
	const patch = join(dir, '..', 'two.patch');
	writeFileSync(patch, git(dir, 'format-patch', '-1', '--stdout', 'main') + '\n');
	fails('am', patch);
	{
		const graph = await graphOf(dir);
		equal([graph.operation, graph.onBranch, graph.head.branch], ['am', undefined, 'work'], 'am');
	}
	git(dir, 'am', '--abort');
	for (const backend of ['--merge', '--apply']) {
		fails('rebase', backend, 'main');
		const graph = await graphOf(dir);
		equal([graph.operation, graph.onBranch, graph.head.branch], ['rebase', 'work', undefined], `rebase ${backend}`);
		equal(names(graph), ['main', 'stacked', 'work'], 'the branch being rebased must stay visible, and so must what is entangled with it');
		git(dir, 'rebase', '--abort');
	}
});

check('no repo, or no commits, gives no graph', async () => {
	const dir = folder();
	new RepoBuilder().build(dir, { checkout: false });
	equal(await maybeGraph(dir), undefined, 'an empty repo');
	equal(await maybeGraph(root), undefined, 'a plain folder');
});

check('works from a subfolder and from a linked worktree', async () => {
	const dir = folder();
	feature(5, 3, 2).chain('X', 1, 'F1').branch('side', 'X1').build(dir);
	const linked = join(root, 'linked');
	git(dir, 'worktree', 'add', '-q', linked, 'side');
	const graph = await graphOf(linked);
	equal(graph.head.branch, 'side', 'selected');
	assert(graph.locals.find(local => local.name === 'work')?.worktree, 'the main worktree has the other branch');
	equal(graph.locals.find(local => local.name === 'side')?.worktree, undefined, 'its own branch is not greyed out');
});

check('a switch in the middle of a read does not put your own branch in another worktree', async () => {
	const dir = folder();
	feature(5, 3, 1).branch('side', 'T2').build(dir);
	const repo = new Git(dir);
	const dirs = (await findDirs(repo))!;
	// HEAD as it was, and the branches as they are after the switch.
	const position = await repo.maybe(['rev-parse', 'HEAD^{commit}', '--symbolic-full-name', 'HEAD']);
	git(dir, 'switch', '-q', 'side');
	const maybe = repo.maybe.bind(repo);
	repo.maybe = (args, options) => args.includes('--symbolic-full-name') ? Promise.resolve(position) : maybe(args, options);
	equal((await readGraph(repo, dirs))!.locals.filter(local => local.worktree), [], 'greyed out branches');
});

check('rewritten commits are matched by patch, then by author, date and subject', async () => {
	const dir = folder();
	const file = (text: string) => ({ files: { 'a.txt': text } });
	const builder = new RepoBuilder().commit('T1', file('1\n2\n3\n4\n5\n6\n7\n8\n9\n')).commit('T2', { parents: ['T1'], ...file('1\n2\n3\n4\n5\n6\n7\n8\nnine\n') })
		.commit('Same diff', { parents: ['T1'], files: { 'b.txt': 'b\n' } })
		.commit('Conflicts', { parents: ['Same diff'], ...file('1\n2\n3\n4\n5\n6\n7\n8\n9!\n') })
		.commit('Reworded', { parents: ['Conflicts'], files: { 'c.txt': 'c\n' } })
		.commit('Dropped', { parents: ['Reworded'], files: { 'd.txt': 'd\n' } })
		.branch('main', 'T2').branch('work', 'Dropped');
	const hashes = builder.on('work').build(dir);
	git(dir, 'commit', '-q', '--allow-empty', '-m', 'No diff');
	const strange = ['[diff]', 'noprefix = true', 'external = nope', '[color]', 'ui = always', '[format]', 'pretty = oneline', '[log]', 'showSignature = true', ''];
	appendFileSync(join(dir, '.git', 'config'), strange.join('\n'));
	const before = await graphOf(dir);
	const [none, dropped, reworded] = git(dir, 'rev-list', '-3', 'HEAD').split('\n');
	git(dir, 'checkout', '-q', '-B', 'work', 'main');
	git(dir, 'cherry-pick', hashes.get('Same diff')!);
	try { git(dir, 'cherry-pick', hashes.get('Conflicts')!); } catch { /* It should. */ }
	writeFileSync(join(dir, 'a.txt'), '1\n2\n3\n4\n5\n6\n7\n8\nnine!\n');
	git(dir, 'add', '.');
	git(dir, 'cherry-pick', '--continue');
	git(dir, 'cherry-pick', reworded);
	git(dir, 'commit', '-q', '--amend', '-m', 'Other words', '--date=2026-03-01T00:00:00Z');
	git(dir, 'cherry-pick', '--allow-empty', none);
	// The same words, but another commit.
	git(dir, 'commit', '-q', '--allow-empty', '-m', 'Dropped');
	const after = await graphOf(dir);
	const subject = (graph: Graph, hash: string) => graph.commits.find(commit => commit.hash === hash)!.subject;
	const moves = await matchCommits(new Git(dir), before.commits, after.commits);
	equal(moves.map(([from, to]) => `${subject(before, from)} > ${subject(after, to)}`).sort(), ['Conflicts > Conflicts', 'No diff > No diff', 'Reworded > Other words', 'Same diff > Same diff'], 'pairs');
	assert(!moves.some(([from]) => from === dropped), 'a dropped commit has no match');
	equal(await matchCommits(new Git(dir), after.commits, after.commits), [], 'nothing changed, nothing to match');
});

check('a background fetch never lets SSH, or any helper, ask for something', async () => {
	const dir = folder();
	feature(5, 3).build(dir, { checkout: false });
	const log = join(root, 'ssh.json').replaceAll('\\', '/');
	const script = join(root, 'ssh.cjs').replaceAll('\\', '/');
	writeFileSync(script, `require('fs').writeFileSync('${log}', JSON.stringify({ args: process.argv.slice(2), env: process.env })); process.exit(1);`);
	git(dir, 'remote', 'add', 'origin', 'ssh://example.invalid/repo.git');
	git(dir, 'config', 'core.sshCommand', `"${process.execPath.replaceAll('\\', '/')}" "${script}"`);
	git(dir, 'config', 'core.askPass', 'should-not-run');
	await quietFetch(new Git(dir)).then(() => { throw new Error('the fetch should have failed'); }, () => undefined);
	const { args, env } = JSON.parse(readFileSync(log, 'utf8')) as { args: string[]; env: Record<string, string> };
	assert(args.join(' ').includes('-o BatchMode=yes'), `SSH was run with: ${args.join(' ')}`);
	equal([env.GIT_TERMINAL_PROMPT, env.GCM_INTERACTIVE, env.GIT_ASKPASS ?? ''], ['0', 'never', ''], 'environment');

	const alone = folder();
	feature(5, 3).build(alone, { checkout: false });
	await quietFetch(new Git(alone));
});

check('3,000 unrelated branches do not slow it down', async () => {
	const dir = folder();
	const builder = feature(1500, 1400, 3).chain('U', 300, 'T1000');
	const hashes = builder.build(dir, { checkout: false });
	appendFileSync(join(dir, '.git', 'packed-refs'), Array.from({ length: 3000 }, (_, i) =>
		`${hashes.get(`U${i % 300 + 1}`)} refs/remotes/origin/user/branch-${String(i).padStart(4, '0')}\n`).join(''));
	const start = performance.now();
	const graph = await graphOf(dir);
	const time = performance.now() - start;
	equal(names(graph), ['origin/main', 'work'], 'branches');
	assert(time < 3000, `took ${Math.round(time)} ms`);
	console.log(`        read in ${Math.round(time)} ms`);
});

await run(() => removeTemp(root));
