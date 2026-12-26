// Every animation in SPEC.md, section 9, frame by frame. The graphs come from real repos and real Git
// commands; the page's clock is stopped and moved by hand, so the numbers are exact on any machine.

import type { Graph } from '../../src/protocol.ts';
import { assert, check, equal, run } from '../check.ts';
import { GraphPage, graphOf, openBrowser, type Sample } from '../page.ts';
import { git, pushFromTeammate, removeTemp } from '../repo.ts';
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
		assert(near(sample.rows[id].opacity, dot.scale), `the row and dot of ${id.slice(0, 9)} don't appear together`);
	}
	for (const line of sample.lines) {
		const from = sample.dots[line.from];
		assert(near(line.start.x, from.x) && near(line.start.y, from.y), `the line from ${line.from.slice(0, 9)} has come off its dot`);
	}
}

/** Shows a graph, and samples every frame until all is still. */
async function play(page: GraphPage, graph: Graph): Promise<Sample[]> {
	await page.send({ type: 'graph', graph, answered: Infinity });
	const samples = [await page.sample()];
	while (samples.at(-1)!.moving) {
		assert(samples.length < 60, 'the animation never ends');
		await page.page.clock.runFor(FRAME);
		samples.push(await page.sample());
	}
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
const read = async () => (await graphOf(team.dir))!;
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
	const inside = async (act: () => Promise<unknown>) => {
		await act();
		const samples = [await page.sample()];
		while (samples.at(-1)!.moving) {
			await page.page.clock.runFor(FRAME);
			samples.push(await page.sample());
		}
		return samples;
	};
	const opening = await inside(() => fold.dispatchEvent('click'));
	const shown = Object.keys(opening.at(-1)!.dots).filter(hash => !before.dots[hash]);
	equal(shown.length, 11, 'commits in the fold');
	assert(shown.every(hash => near(opening[0].dots[hash].y, before.dots[id].y)), 'they must come out of the fold');
	const closing = await inside(() => fold.dispatchEvent('click'));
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
