// The rules in SPEC.md, section 4, checked on whatever was drawn: the layout itself, or the real page.

import type { Graph } from '../src/protocol.ts';
import { assert, equal } from './check.ts';

export interface Point { x: number; y: number }

export interface Picture {
	/** One per dot, by the commit's hash or the fold's ID. */
	dots: (Point & { id: string })[];
	/** Lines, sampled closely along their length. */
	lines: { from: string; to: string; points: Point[] }[];
	/** Pixels from one lane to the next. */
	laneWidth: number;
	/** The x position of lane 0. */
	left: number;
	radius: number;
}

export function checkPicture(graph: Graph, picture: Picture, open: ReadonlySet<string> = new Set()): void {
	const dots = new Map(picture.dots.map(dot => [dot.id, dot]));
	equal(dots.size, picture.dots.length, 'a dot is drawn twice');
	const laneOf = (dot: Point) => Math.round((dot.x - picture.left) / picture.laneWidth);

	// Every commit has a dot, or is in a fold. Work out which fold from the rows around it.
	const placeOf = new Map<string, string>();
	const foldIds = picture.dots.filter(dot => dot.id.startsWith('fold:')).map(dot => dot.id);
	let hidden: string[] = [];
	for (const commit of graph.commits) {
		if (dots.has(commit.hash)) {
			assert(!hidden.length, `${hidden[0]} is neither drawn nor folded`);
			placeOf.set(commit.hash, commit.hash);
			continue;
		}
		assert(commit.trunk || commit.copy, `${commit.hash} is neither on trunk nor a copy, so it must be drawn`);
		hidden.push(commit.hash);
		if (foldIds.includes(`fold:${commit.hash}`)) {
			for (const hash of hidden) placeOf.set(hash, `fold:${commit.hash}`);
			hidden = [];
		}
	}
	assert(!hidden.length, `${hidden[0]} is neither drawn nor folded`);
	equal(new Set(placeOf.values()).size, dots.size, 'a dot stands for nothing');

	// Lines join every commit to every parent, and nothing else.
	const wanted = new Set<string>();
	for (const commit of graph.commits) {
		for (const parent of commit.parents) {
			const [from, to] = [placeOf.get(commit.hash)!, placeOf.get(parent)!];
			if (from !== to) wanted.add(`${from}>${to}`);
		}
	}
	equal(picture.lines.map(line => `${line.from}>${line.to}`).sort(), [...wanted].sort(), 'lines');

	// Children above parents, one dot per row.
	const rows = picture.dots.map(dot => dot.y).sort((a, b) => a - b);
	for (let i = 1; i < rows.length; i++) assert(rows[i] - rows[i - 1] > picture.radius * 2, 'two dots share a row');
	for (const line of picture.lines) {
		const [from, to] = [dots.get(line.from)!, dots.get(line.to)!];
		assert(from.y < to.y, `${line.from} must be above its parent ${line.to}`);
		// Lines visibly start and end at their own commits.
		const near = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) < 1;
		assert(near(line.points[0], from), `the line from ${line.from} starts somewhere else`);
		assert(near(line.points.at(-1)!, to), `the line to ${line.to} ends somewhere else`);
		// And never touch another one.
		for (const dot of picture.dots) {
			if (dot === from || dot === to || dot.y < from.y || dot.y > to.y) continue;
			for (const point of line.points) {
				assert(Math.hypot(point.x - dot.x, point.y - dot.y) > picture.radius + 1, `the line ${line.from} > ${line.to} passes through ${dot.id}`);
			}
		}
	}

	// Lines may cross between rows. At a row they run straight down a lane, and two may share it only if
	// they end at the same commit.
	for (const dot of picture.dots) {
		const lanes = new Map<number, string>();
		for (const line of picture.lines) {
			const [from, to] = [dots.get(line.from)!, dots.get(line.to)!];
			if (from.y >= dot.y || to.y <= dot.y) continue;
			const point = line.points.reduce((best, item) => Math.abs(item.y - dot.y) < Math.abs(best.y - dot.y) ? item : best);
			const lane = laneOf(point);
			assert(Math.abs(point.x - picture.left - lane * picture.laneWidth) < 0.5, `${line.from} > ${line.to} is between lanes at ${dot.id}`);
			const other = lanes.get(lane);
			assert(!other || other === line.to, `lines to ${line.to} and ${other} run on top of each other at ${dot.id}`);
			lanes.set(lane, line.to);
		}
	}

	// Trunk in lane 0, the selected branch in lane 1, and nobody else in either.
	const byHash = new Map(graph.commits.map(commit => [commit.hash, commit]));
	const chain = (from: string | undefined) => {
		const places: string[] = [];
		for (let commit = byHash.get(from ?? ''); commit; commit = byHash.get(commit.parents[0])) places.push(placeOf.get(commit.hash)!);
		return new Set(places);
	};
	const trunk = chain(graph.trunk?.hash);
	// Once it reaches trunk, or a fold on trunk, it has ended.
	const own = [...chain(graph.head.hash)];
	const end = own.findIndex(place => trunk.has(place));
	const selected = new Set(end < 0 ? own : own.slice(0, end));
	for (const dot of picture.dots) {
		const lane = laneOf(dot);
		if (trunk.has(dot.id)) equal(lane, 0, `lane of ${dot.id}, on trunk`);
		else if (selected.has(dot.id)) equal(lane, 1, `lane of ${dot.id}, on the selected branch`);
		else assert(lane > 1, `${dot.id} is in lane ${lane}, which is reserved`);
	}

	// Long untouched stretches of trunk are folded, and what a shown branch touches is not.
	const isCopy = (hash: string) => !!byHash.get(hash)?.copy;
	const remoteLine = new Set<string>();
	for (let commit = byHash.get(graph.branches.find(branch => branch.name === graph.counterpart)?.hash ?? ''); commit; commit = byHash.get(commit.parents[0])) remoteLine.add(commit.hash);
	const touched = new Set([
		graph.head.hash,
		...graph.branches.filter(branch => branch.name !== graph.counterpart || !isCopy(branch.hash)).map(branch => branch.hash),
		...graph.commits.filter(commit => !commit.trunk).flatMap(commit => commit.parents.filter(parent => !remoteLine.has(commit.hash) || !isCopy(parent))),
	]);
	for (const hash of touched) assert(dots.has(hash), `${hash} is touched, so it must not be folded`);
	const spine = [...chain(graph.trunk?.hash)];
	const lastTouched = spine.findLastIndex(place => touched.has(place));
	if (!open.size && graph.trunk && lastTouched >= 0) {
		let run = 0;
		for (const place of spine.slice(0, lastTouched)) {
			run = touched.has(place) || foldIds.includes(place) ? 0 : run + 1;
			assert(run < 3 || !consecutive(place), `${run} untouched trunk rows in a row are not folded`);
		}
	}
	// Copies of your own commits are folded, two or more at a time.
	const loose = graph.commits.map(commit => !!commit.copy && !touched.has(commit.hash) && dots.has(commit.hash));
	if (!open.size) assert(!loose.some((copy, i) => copy && loose[i + 1]), 'two copies in a row are not folded');
	function consecutive(place: string): boolean {
		const at = picture.dots.toSorted((a, b) => a.y - b.y).map(dot => dot.id);
		const i = at.indexOf(place);
		const previous = spine.indexOf(place) - 2;
		return at[i - 2] === spine[previous];
	}
}
