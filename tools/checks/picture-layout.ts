// Section 4 on thousands of random graphs, straight from the layout. `picture-page` checks the real page.

import { edgePath, layout, ROW, type Layout } from '../../src/core/layout.ts';
import type { Graph } from '../../src/protocol.ts';
import { assert, check, equal, run } from '../check.ts';
import { graphOfHistory, random, randomHistory, type History } from '../random.ts';
import { checkPicture, type Picture, type Point } from '../rules.ts';

const LANE = 14;

/** Follows an SVG path made of M, L and C. */
function sample(path: string): Point[] {
	const points: Point[] = [];
	for (const [, command, rest] of path.matchAll(/([MLC])([^MLC]*)/g)) {
		const v = rest.trim().split(/\s+/).map(Number);
		if (command === 'M') points.push({ x: v[0], y: v[1] });
		const from = points.at(-1)!;
		const at = (t: number): Point => command === 'L'
			? { x: from.x + (v[0] - from.x) * t, y: from.y + (v[1] - from.y) * t }
			: { x: cubic(t, from.x, v[0], v[2], v[4]), y: cubic(t, from.y, v[1], v[3], v[5]) };
		if (command !== 'M') for (let i = 1; i <= 48; i++) points.push(at(i / 48));
	}
	return points;
}
const cubic = (t: number, a: number, b: number, c: number, d: number) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * d;

function draw(result: Layout): Picture {
	const at = new Map(result.rows.map((row, i) => [row.id, { x: (row.lane ?? NaN) * LANE, y: i * ROW }]));
	return {
		laneWidth: LANE, left: 0, radius: 4,
		dots: result.rows.filter(row => row.lane !== undefined).map(row => ({ id: row.id, ...at.get(row.id)! })),
		lines: result.edges.map(edge => {
			const [from, to] = [at.get(edge.from)!, at.get(edge.to)!];
			return { from: edge.from, to: edge.to, points: sample(edgePath(from.x, from.y, edge.lane * LANE, to.x, to.y)) };
		}),
	};
}

const seeds = Number(process.env.SEEDS ?? 2000);
const firstSeed = Number(process.env.SEED ?? 1);

function forSeeds(body: (seed: number) => void): void {
	for (let seed = firstSeed; seed < firstSeed + seeds; seed++) {
		try {
			body(seed);
		} catch (error) {
			throw new Error(`SEED=${seed} SEEDS=1: ${(error as Error).message}`, { cause: error });
		}
	}
}

check(`${seeds} random graphs follow every rule`, () => {
	let folds = 0;
	forSeeds(seed => {
		const graph = graphOfHistory(randomHistory(random(seed)), seed % 3 ? 10 : 2);
		const result = layout(graph);
		folds += result.rows.filter(row => row.fold).length;
		checkPicture(graph, draw(result));
	});
	assert(seeds < 1000 || folds > 200, `only ${folds} folds were tried`);
});

check('unfolding shows the commits, and still follows every rule', () => {
	forSeeds(seed => {
		const graph = graphOfHistory(randomHistory(random(seed)), 2);
		const open = new Set(layout(graph).rows.filter(row => row.fold).map(row => row.id));
		if (!open.size) return;
		const result = layout(graph, open);
		equal(result.rows.filter(row => row.commit).length, graph.commits.length, 'commits shown');
		equal(result.rows.filter(row => row.fold?.open).length, open.size, 'headers to fold them again');
		checkPicture(graph, draw(result), open);
	});
});

/** A commit on one branch, a new branch, or a deleted one. Says which branch. */
function change(history: History, seed: number): { next: History; changed: string } | undefined {
	const pick = random(seed * 7919);
	const others = [...history.refs.keys()].filter(ref => ref !== `refs/heads/${history.head}`);
	const ref = others[pick(others.length)];
	if (!ref) return undefined;
	const refs = new Map(history.refs);
	if (pick(4) === 0) {
		refs.delete(ref);
		return { next: { ...history, refs }, changed: ref };
	}
	const commit = { name: `new${seed}`, parents: [refs.get(ref)!], message: 'New', author: 'Sam Ortiz' };
	refs.set(ref, commit.name);
	return { next: { ...history, refs, commits: [...history.commits, commit] }, changed: ref };
}

/** Commits by the line they are on, with the line's ends. */
const lanesOf = (result: Layout) => new Map(result.rows.map(row => [row.id, row.lane]));

check('a change to one branch leaves the others in their lanes', () => {
	let compared = 0;
	forSeeds(seed => {
		const history = randomHistory(random(seed));
		const step = change(history, seed);
		if (!step) return;
		const before: Graph = graphOfHistory(history);
		const after = graphOfHistory(step.next);
		if (before.trunk?.hash !== after.trunk?.hash) return;
		const first = layout(before);
		const second = layout(after, new Set(), first.memory);
		checkPicture(after, draw(second));
		const [old, now] = [lanesOf(first), lanesOf(second)];
		const same = new Set(first.memory.whole.filter(line => second.memory.whole.includes(line)));
		// Rows keep their order too: a push to one branch can't shuffle another.
		const kept = first.rows.map(row => row.id).filter(id => now.has(id));
		equal(second.rows.map(row => row.id).filter(id => old.has(id)), kept, 'row order');
		for (const line of same) {
			const [top, bottom] = line.split('..');
			for (const id of [top, bottom]) equal(now.get(id), old.get(id), `lane of ${id}, whose branch did not change`);
			compared++;
		}
	});
	assert(seeds < 1000 || compared > 1000, `only ${compared} lines were compared`);
});

check('lanes are reused, so the graph stays narrow', () => {
	forSeeds(seed => {
		const result = layout(graphOfHistory(randomHistory(random(seed))));
		const busiest = Math.max(...result.rows.map((_, row) => result.edges.filter(edge => {
			const index = (id: string) => result.rows.findIndex(item => item.id === id);
			return index(edge.from) <= row && index(edge.to) >= row;
		}).length));
		assert(result.width <= busiest + 3, `${result.width} lanes for at most ${busiest} lines side by side`);
	});
});

await run();
