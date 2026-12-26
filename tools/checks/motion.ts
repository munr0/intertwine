// Every animation in SPEC.md, section 9, frame by frame. The graphs come from real repos and real Git
// commands; the page's clock is stopped and moved by hand, so the numbers are exact on any machine.

import { Git } from '../../src/core/git.ts';
import { findMoves, type Move } from '../../src/core/match.ts';
import type { Graph } from '../../src/protocol.ts';
import { assert, check, equal, run } from '../check.ts';
import { GraphPage, openBrowser, type Sample } from '../page.ts';
import { git, graphOf, pushFromTeammate, removeTemp } from '../repo.ts';
import { buildScenario, type Scenario, type ScenarioName } from '../scenarios.ts';

const browser = await openBrowser();
const built: Scenario[] = [];
const FRAME = 24;

function build(name: ScenarioName): Scenario {
	const scenario = buildScenario(name);
	built.push(scenario);
	return scenario;
}

const near = (a: number, b: number, by = 0.02) => Math.abs(a - b) <= by;

/** True of every frame: rows, dots and lines are together. */
function assertTogether(sample: Sample): void {
	for (const [id, dot] of Object.entries(sample.dots)) {
		assert(near(sample.rows[id].y, dot.y), `the row of ${id.slice(0, 9)} is at ${sample.rows[id].y}, and its dot at ${dot.y}`);
		// Text comes in the second half of its dot's way in, and goes in the first half of its way out.
		assert(near(sample.rows[id].opacity, Math.max(0, dot.scale * 2 - 1), 0.04), `the row and dot of ${id.slice(0, 9)} don't appear together`);
	}
	for (const line of sample.lines) {
		const from = sample.dots[line.from];
		assert(near(line.start.x, from.x) && near(line.start.y, from.y), `the line from ${line.from.slice(0, 9)} has come off its dot`);
	}
}

/** Samples every frame, from now until all is still. */
async function untilStill(page: GraphPage): Promise<Sample[]> {
	const samples = [await page.sample()];
	while (samples.at(-1)!.moving) {
		assert(samples.length < 60, 'the animation never ends');
		await page.page.clock.runFor(FRAME);
		samples.push(await page.sample());
	}
	return samples;
}

/** Shows a graph, and samples every frame of what happens. */
async function play(page: GraphPage, graph: Graph, moves: Move[] = []): Promise<Sample[]> {
	await page.send({ type: 'graph', graph, moves, answered: Infinity });
	const samples = await untilStill(page);
	assert(samples.length > 8, `only ${samples.length} frames: that is a jump, not an animation`);
	samples.forEach(assertTogether);
	return samples;
}

const track = (samples: Sample[], id: string) => samples.map(sample => sample.dots[id]);
const rising = (values: number[]) => values.every((value, i) => !i || value >= values[i - 1] - 0.001);

/** Moves smoothly one way, with no jump of more than a few pixels between frames. */
function assertSmooth(values: number[], what: string): void {
	const [start, end] = [values[0], values.at(-1)!];
	assert(rising(end >= start ? values : values.map(value => -value)), `${what} goes back and forth: ${values.map(Math.round).join(' ')}`);
	const biggest = Math.max(...values.map((value, i) => i ? Math.abs(value - values[i - 1]) : 0));
	assert(biggest <= Math.max(3, Math.abs(end - start) * 0.25), `${what} jumps by ${biggest.toFixed(1)}`);
}

/** Commits that are in the same place at the end never moved at all, and the others moved smoothly. */
function assertOthersCalm(before: Sample, samples: Sample[]): void {
	const after = samples.at(-1)!;
	for (const id of Object.keys(before.dots)) {
		if (!after.dots[id]) continue;
		for (const axis of ['x', 'y'] as const) {
			const values = [before.dots[id][axis], ...track(samples, id).map(dot => dot[axis])];
			if (near(values[0], values.at(-1)!)) assert(values.every(value => near(value, values[0])), `${id.slice(0, 9)} should have stayed still`);
			else assertSmooth(values, `${axis} of ${id.slice(0, 9)}`);
		}
		assert(track(samples, id).every(dot => dot.scale === 1), `${id.slice(0, 9)} flickered`);
	}
}

const team = build('team');
const page = await GraphPage.open(browser, { frozen: true, height: 700 });
const read = () => graphOf(team.dir);
const { dir, remote, commits } = team;

check('commit: the new one grows in at the top of its lane', async () => {
	await page.show(await read());
	const before = await page.sample();
	git(dir, 'commit', '-q', '--allow-empty', '-m', 'New work');
	const graph = await read();
	const samples = await play(page, graph);
	const dots = track(samples, graph.head.hash);
	equal([dots[0].scale, dots.at(-1)!.scale], [0, 1], 'size of the new commit, first and last');
	assertSmooth(dots.map(dot => dot.scale * 24), 'its size');
	const top = before.dots[commits.get('F4')!];
	assert(dots.every(dot => near(dot.x, top.x) && near(dot.y, top.y)), 'it must grow at the top of its lane, without moving');
	assert(near(samples.at(-1)!.dots[commits.get('F4')!].y, top.y + 24), 'the commit below must make room');
	assertOthersCalm(before, samples);
});

check('push: dashed becomes solid, and nothing moves', async () => {
	const before = await page.sample();
	const hashes = git(dir, 'rev-list', 'origin/login..login').split('\n');
	git(dir, 'push', '-q', 'origin', 'login');
	const samples = await play(page, await read());
	for (const hash of hashes) {
		const dots = track(samples, hash);
		assert(before.dots[hash].gap > 2 && dots.at(-1)!.gap === 0, 'dashes must close');
		assertSmooth(dots.map(dot => dot.gap * 8), 'the gap between dashes');
		equal([before.dots[hash].fill, dots.at(-1)!.fill], [0, 1], 'fill');
		const gaps = samples.map(sample => sample.lines.find(line => line.from === hash)!.gap);
		assert(gaps[0] === 3 && gaps.at(-1) === 0 && rising(gaps.map(gap => -gap)), `the line must become solid too: ${gaps.join(' ')}`);
	}
	for (const [id, dot] of Object.entries(before.dots)) {
		assert(track(samples, id).every(now => now.x === dot.x && now.y === dot.y && now.scale === 1), `${id.slice(0, 9)} moved`);
	}
});

check('fetch: faint commits grow off the shared commit', async () => {
	const before = await page.sample();
	const shared = git(dir, 'rev-parse', 'login');
	pushFromTeammate(remote!, 'login', 'Sam adds one');
	const tip = pushFromTeammate(remote!, 'login', 'Sam adds another');
	git(dir, 'fetch', '-q');
	const samples = await play(page, await read());
	for (const hash of [tip, git(dir, 'rev-parse', `${tip}^`)]) {
		const dots = track(samples, hash);
		assert(near(dots[0].x, before.dots[shared].x) && near(dots[0].y, before.dots[shared].y) && dots[0].scale === 0, 'it must start at the shared commit');
		assert(dots.every(dot => dot.opacity > 0.2 && dot.opacity < 0.7), 'it must be faint all the way');
		assertSmooth(dots.map(dot => dot.y), 'its way up');
	}
	assertOthersCalm(before, samples);
});

check('a push to one branch does not move the others sideways', async () => {
	const before = await page.sample();
	pushFromTeammate(remote!, 'sam/login-tests', 'Sam tests more');
	git(dir, 'fetch', '-q');
	const samples = await play(page, await read());
	for (const [id, dot] of Object.entries(before.dots)) assert(track(samples, id).every(now => near(now.x, dot.x)), `${id.slice(0, 9)} changed lanes`);
	assertOthersCalm(before, samples);
});

check('reset: the commits that are gone fade out where they were', async () => {
	git(dir, 'reset', '-q', '--hard', 'HEAD');
	git(dir, 'commit', '-q', '--allow-empty', '-m', 'Mistake one');
	git(dir, 'commit', '-q', '--allow-empty', '-m', 'Mistake two');
	await page.show(await read());
	const before = await page.sample();
	const gone = git(dir, 'rev-list', 'HEAD~2..HEAD').split('\n');
	const colour = () => page.page.locator(`#dots > [data-id="${gone[0]}"]`).evaluate(group => (group as SVGGElement).style.getPropertyValue('--line'));
	const coloured = await colour();
	git(dir, 'reset', '-q', '--hard', 'HEAD~2');
	const next = await read();
	await page.send({ type: 'graph', graph: next, answered: Infinity });
	equal(await colour(), coloured, 'the colour of a commit on its way out');
	const samples = await play(page, next);
	for (const hash of gone) {
		const dots = track(samples.slice(0, -1), hash);
		assert(dots.every(dot => dot && near(dot.x, before.dots[hash].x) && near(dot.y, before.dots[hash].y)), 'it must stay where it was');
		assert(rising(dots.map(dot => -dot.scale)) && dots.at(-1)!.scale < 0.1, 'it must fade away');
		assert(!samples.at(-1)!.dots[hash] && !samples.at(-1)!.rows[hash], 'and then be gone');
	}
	assertOthersCalm(before, samples);
});

check('switching to another branch never puts old text over new', async () => {
	const { dir } = build('conflict');
	const before = await graphOf(dir);
	git(dir, 'switch', '-q', before.head.branch === 'green' ? 'blue' : 'green');
	const after = await graphOf(dir);
	await page.show(before);
	const [first, samples] = [await page.sample(), await play(page, after)];
	const last = samples.at(-1)!;
	const seen = { old: 0, new: 0 };
	for (const { rows } of samples) {
		const old = Object.keys(rows).filter(id => !last.rows[id] && rows[id].opacity > 0.01);
		const fresh = Object.keys(rows).filter(id => !first.rows[id] && rows[id].opacity > 0.01);
		seen.old += old.length;
		seen.new += fresh.length;
		assert(!old.length || !fresh.length, `${old.length} old rows and ${fresh.length} new ones can be read at once`);
	}
	assert(seen.old && seen.new, 'nothing came or went, so this shows nothing');
});

check('a change in the middle of another goes on from where things are', async () => {
	const start = await read();
	git(dir, 'commit', '-q', '--allow-empty', '-m', 'Quick one');
	const first = await read();
	git(dir, 'commit', '-q', '--allow-empty', '-m', 'Quick two');
	const second = await read();
	for (const [name, last] of Object.entries({ 'another commit': second, 'back again': start })) {
		await page.show(start);
		await page.send({ type: 'graph', graph: first, answered: Infinity });
		await page.page.clock.runFor(200);
		const middle = await page.sample();
		assert(middle.moving, 'it must still be moving');
		const samples = await play(page, last);
		for (const [id, dot] of Object.entries(middle.dots)) {
			const now = samples[0].dots[id];
			assert(near(now.x, dot.x) && near(now.y, dot.y) && near(now.scale, dot.scale), `${name}: ${id.slice(0, 9)} jumped`);
			const ys = track(samples, id).filter(item => item).map(item => item.y);
			assertSmooth(ys, `${name}: y of ${id.slice(0, 9)}`);
		}
		for (const line of middle.lines) {
			const now = samples[0].lines.find(item => item.from === line.from && item.to === line.to);
			if (now) assert(near(now.end.x, line.end.x, 0.1) && near(now.end.y, line.end.y, 0.1), `${name}: a line jumped`);
		}
	}
	// The end is right too, not only the way there.
	const fresh = await GraphPage.open(browser, { frozen: true, height: 700 });
	await page.show(second);
	await fresh.show(second);
	equal((await page.sample()).rows, (await fresh.sample()).rows, 'where it ends');
	await fresh.close();
});

check('opening and closing a fold unrolls it, and rolls it up again', async () => {
	const graph = await read();
	await page.show(graph);
	const before = await page.sample();
	const id = Object.keys(before.dots).find(item => item.startsWith('fold:'))!;
	const fold = page.page.locator('.row.fold');
	const toggle = async () => {
		await fold.dispatchEvent('click');
		return untilStill(page);
	};
	const opening = await toggle();
	const shown = Object.keys(opening.at(-1)!.dots).filter(hash => !before.dots[hash]);
	equal(shown.length, 11, 'commits in the fold');
	assert(shown.every(hash => near(opening[0].dots[hash].y, before.dots[id].y)), 'they must come out of the fold');
	const closing = await toggle();
	const last = closing.at(-2)!;
	assert(shown.every(hash => Math.abs(last.dots[hash].y - before.dots[id].y) < 24), 'they must go back into the fold');
	equal(Object.keys(closing.at(-1)!.dots).sort(), Object.keys(before.dots).sort(), 'dots, once closed');
});

check('when scrolled down, what you are reading stays put', async () => {
	const small = await GraphPage.open(browser, { frozen: true, height: 200 });
	await small.show(await read());
	await small.page.locator('#scroll').evaluate(element => { element.scrollTop = 120; });
	const onScreen = () => small.page.locator('.row').evaluateAll(rows => Object.fromEntries(rows.map(row => [row.getAttribute('data-id'), row.getBoundingClientRect().y])));
	const before = await onScreen();
	const visible = Object.keys(before).filter(id => before[id] > 40 && before[id] < 160);
	git(dir, 'commit', '-q', '--allow-empty', '-m', 'Above the view');
	await small.send({ type: 'graph', graph: await read(), answered: Infinity });
	for (let i = 0; i < 20; i++) {
		const now = await onScreen();
		for (const id of visible) assert(near(now[id], before[id], 1.1), `${id.slice(0, 9)} went from ${before[id]} to ${now[id]}`);
		await small.page.clock.runFor(FRAME);
	}
	await small.close();
});

/** Runs a command, and plays what becomes of the graph, with rewritten commits matched. */
async function rewrite(where: GraphPage, scenario: Scenario, act: () => void) {
	const old = await graphOf(scenario.dir);
	await where.show(old);
	const before = await where.sample();
	act();
	const graph = await graphOf(scenario.dir);
	const moves = await findMoves(new Git(scenario.dir), old.commits, graph.commits);
	const samples = await play(where, graph, moves);
	return { before, moves, samples, old, graph };
}

/** The dot of one commit through a rewrite: under its old hash, then its new one. */
function assertSlides(before: Sample, samples: Sample[], [from, to]: Move): void {
	const dots = [before.dots[from], ...track(samples, to)];
	assert(dots.every(dot => dot && dot.scale === 1), `${from.slice(0, 9)} must stay visible all the way`);
	assertSmooth(dots.map(dot => dot.y), `y of ${from.slice(0, 9)}`);
	assertSmooth(dots.map(dot => dot.x), `x of ${from.slice(0, 9)}`);
	assert(!samples[0].dots[from], 'the old hash must be gone, not beside the new one');
}

/** A commit that was pushed: your new version comes out of the old copy, which stays, or goes into a fold. */
function assertSplits(before: Sample, samples: Sample[], [from, to]: Move): void {
	const start = before.dots[from];
	for (const id of [from, to]) assert(near(samples[0].dots[id].y, start.y) && near(samples[0].dots[id].x, start.x) && samples[0].dots[id].scale === 1, `${id.slice(0, 9)} must start where the old one was`);
	const dots = [start, ...track(samples, to)];
	assert(dots.every(dot => dot.scale === 1), `${to.slice(0, 9)} must stay visible all the way`);
	assertSmooth(dots.map(dot => dot.y), `y of ${to.slice(0, 9)}`);
	const old = track(samples, from).filter(dot => dot);
	assertSmooth([start, ...old].map(dot => dot.y), `y of the old ${from.slice(0, 9)}`);
}

/** The other way round. */
function assertJoins(before: Sample, samples: Sample[], [from, to]: Move): void {
	const dots = [before.dots[from], ...track(samples, from).filter(dot => dot)];
	assert(rising(dots.map(dot => -dot.scale)) && dots.at(-1)!.scale < 0.1, `${from.slice(0, 9)} must fade`);
	assertSmooth(dots.map(dot => dot.y), `y of ${from.slice(0, 9)}`);
	assert(Math.abs(dots.at(-1)!.y - samples.at(-1)!.dots[to].y) < 12, `${from.slice(0, 9)} must go into ${to.slice(0, 9)}`);
}

function assertMoves({ before, samples, moves, graph }: Awaited<ReturnType<typeof rewrite>>): void {
	const there = new Set(graph.commits.map(commit => commit.hash));
	for (const move of moves) {
		const [from, to] = move;
		if (there.has(from)) assertSplits(before, samples, move);
		else if (before.dots[to]) assertJoins(before, samples, move);
		// Also when the old copy was in a fold: it has no place of its own to go back into, so your commit simply takes over.
		else assertSlides(before, samples, move);
	}
}

const search = build('rebase');
const wide = await GraphPage.open(browser, { frozen: true, height: 700 });

check('rebase: every commit slides to its new place, and its line follows', async () => {
	const played = await rewrite(wide, search, () => git(search.dir, 'rebase', '-q', 'origin/main'));
	const { before, moves, samples, graph } = played;
	equal(moves.length, 3, 'matched commits');
	equal(graph.commits.filter(commit => commit.copy).map(commit => commit.hash), [search.commits.get('F1')], 'only the first was pushed, so only that stays');
	assertMoves(played);
	const [oldest] = moves.find(([from]) => from === search.commits.get('F1'))!.slice(1);
	const ends = samples.map(sample => sample.lines.find(line => line.from === oldest)!.end);
	const old = before.lines.find(line => line.from === search.commits.get('F1'))!.end;
	assert(near(ends[0].y, old.y), 'its line must start from the old parent');
	assert(near(ends.at(-1)!.y, samples.at(-1)!.dots[search.commits.get('T8')!].y), 'and end at the new one');
	assertSmooth(ends.map(end => end.y), 'the lower end of its line');
	assertOthersCalm(before, samples);
});

check('amend: the commit stays where it is and changes its text', async () => {
	const { before, moves, samples, graph } = await rewrite(wide, search, () => git(search.dir, 'commit', '-q', '--amend', '-m', 'Highlight every match'));
	equal(moves.length, 1, 'matched commits');
	assertSlides(before, samples, moves[0]);
	assert(near(samples.at(-1)!.dots[graph.head.hash].y, before.dots[moves[0][0]].y), 'it must not move');
	equal(await wide.page.locator(`.row[data-id="${graph.head.hash}"] .subject`).innerText(), 'Highlight every match', 'text');
});

check('drop and reorder: the dropped commit fades, and the rest slide', async () => {
	const { before, moves, samples, old } = await rewrite(wide, search, () => {
		const [three, two, one] = git(search.dir, 'rev-list', 'origin/main..HEAD').split('\n');
		git(search.dir, 'reset', '-q', '--hard', 'origin/main');
		git(search.dir, 'cherry-pick', three, one);
		void two;
	});
	const bySubject = (subject: string) => old.commits.find(commit => commit.subject === subject)!.hash;
	equal(moves.map(([from]) => from).sort(), [bySubject('Highlight every match'), bySubject('Add search box')].sort(), 'matched commits');
	for (const move of moves) assertSlides(before, samples, move);
	const dropped = track(samples.slice(0, -1), bySubject('Rank results'));
	assert(rising(dropped.map(dot => -dot.scale)) && dropped.at(-1)!.scale < 0.1, 'the dropped commit must fade');
	const y = (hash: string, sample: Sample) => sample.dots[hash].y;
	const [first, second] = moves;
	assert((y(first[0], before) < y(second[0], before)) !== (y(first[1], samples.at(-1)!) < y(second[1], samples.at(-1)!)), 'the two must trade places');
});

check('squash: one commit is left, and the others fade into nothing', async () => {
	const { samples, graph, old } = await rewrite(wide, search, () => {
		git(search.dir, 'reset', '-q', '--soft', 'origin/main');
		git(search.dir, 'commit', '-q', '-m', 'All in one');
	});
	const pushed = search.commits.get('F1');
	equal(graph.commits.filter(commit => !commit.trunk).map(commit => commit.hash).sort(), [graph.head.hash, pushed].sort(), 'commits left');
	const gone = old.commits.filter(commit => !commit.trunk && commit.hash !== pushed).map(commit => commit.hash);
	assert(gone.every(hash => !samples.at(-1)!.dots[hash]), 'the old ones must go');
	assert(track(samples, graph.head.hash)[0].scale === 0 && track(samples, graph.head.hash).at(-1)!.scale === 1, 'the new one must grow in');
});

check('rebase of pushed work: it splits, the old copies fold away, and a push clears them', async () => {
	const pushed = build('rebase');
	const git_ = (...args: string[]) => git(pushed.dir, ...args);
	git_('push', '-q', 'origin', 'search');
	git_('fetch', '-q');
	const played = await rewrite(wide, pushed, () => git_('rebase', '-q', 'origin/main'));
	equal([played.moves.length, played.graph.commits.filter(commit => commit.copy).length], [3, 3], 'pairs, and copies');
	assertMoves(played);
	const fold = `fold:${pushed.commits.get('F1')}`;
	const names = ['F1', 'F2', 'F3'].map(name => pushed.commits.get(name)!);
	const end = played.samples.at(-1)!;
	assert(end.dots[fold] && names.every(hash => !end.dots[hash]), 'the old copies must end up in one fold');
	assert(names.every(hash => Math.abs(played.samples.at(-2)!.dots[hash].y - end.dots[fold].y) < 24), 'and go into it');
	equal(await wide.page.locator('.row.fold', { hasText: 'copies' }).innerText(), 'origin/search\n3 old copies of your commits', 'its text');

	pushFromTeammate(pushed.remote!, 'search', 'By a teammate');
	const theirs = await rewrite(wide, pushed, () => git_('fetch', '-q'));
	const tip = git_('rev-parse', 'origin/search');
	assert(theirs.samples.at(-1)!.dots[tip]?.scale === 1 && theirs.samples.at(-1)!.dots[fold], 'a teammate\'s commit must show, on top of the fold');

	const cleared = await rewrite(wide, pushed, () => git_('push', '-q', '-f', 'origin', 'search'));
	const last = cleared.samples.at(-1)!;
	assert(!last.dots[tip] && !last.dots[fold], 'a push must clear what it replaced');
	assertOthersCalm(cleared.before, cleared.samples);
	equal(await wide.page.locator('.row.local').count(), 0, 'commits that are not pushed');
	await wide.show(await graphOf(search.dir));
});

check('undoing a rebase slides the commits back', async () => {
	const { dir } = search;
	git(dir, 'reset', '-q', '--hard', search.commits.get('F3')!);
	const { moves } = await rewrite(wide, search, () => git(dir, 'rebase', '-q', 'origin/main'));
	const back = await rewrite(wide, search, () => git(dir, 'reset', '-q', '--hard', 'ORIG_HEAD'));
	equal(back.moves.map(([from, to]) => `${to}>${from}`).sort(), moves.map(([from, to]) => `${from}>${to}`).sort(), 'the same pairs, the other way round');
	assertMoves(back);

	// Someone else's commit on top of what you pushed is there all along.
	git(dir, 'push', '-q', '-f', 'origin', 'search');
	const theirs = pushFromTeammate(search.remote!, 'search', 'On top of yours');
	git(dir, 'fetch', '-q');
	git(dir, 'rebase', '-q', 'origin/main');
	const again = await rewrite(wide, search, () => git(dir, 'reset', '-q', '--hard', 'ORIG_HEAD'));
	assertMoves(again);
	assert([again.before, ...again.samples].every(sample => sample.dots[theirs]?.scale === 1), 'a teammate\'s commit must stay in view');
	// Old and new at once: each needs a dot of its own.
	const both = await rewrite(wide, search, () => {
		git(dir, 'branch', 'backup');
		git(dir, 'rebase', '-q', '--onto', 'HEAD~2', 'HEAD~1');
	});
	const rows = await wide.page.locator('.row').count();
	equal(rows, new Set(both.graph.commits.map(commit => commit.hash)).size, 'rows');
});

check('with reduced motion, changes apply at once', async () => {
	const graph = await read();
	git(dir, 'commit', '-q', '--allow-empty', '-m', 'Without motion');
	const next = await read();
	const byClass = await GraphPage.open(browser, { frozen: true });
	await byClass.page.evaluate(() => document.body.classList.add('vscode-reduce-motion'));
	for (const calm of [await GraphPage.open(browser, { frozen: true, reducedMotion: true }), byClass]) {
		await calm.show(graph);
		await calm.send({ type: 'graph', graph: next, answered: Infinity });
		const sample = await calm.sample();
		assert(!sample.moving, 'something is still moving');
		assert(Object.values(sample.dots).every(dot => dot.scale === 1 && Number.isInteger(dot.y / 12)), 'everything must be in place already');
		assertTogether(sample);
		await calm.close();
	}
});

await run(async () => {
	await browser.close();
	built.forEach(scenario => removeTemp(scenario.root));
});
