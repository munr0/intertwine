// Turns a graph into rows, lanes and lines. Pure, so it runs in the webview and in the checks.

import type { Commit, Graph } from '../protocol.ts';

export interface Row {
	/** The commit's hash, or an ID for a fold. */
	id: string;
	/** Missing for the header of an open fold, which has no dot: the lines just pass by. */
	lane?: number;
	commit?: Commit;
	/** Set on the row that stands for, or heads, a stretch of trunk. `merged` when none of it is on trunk's own line. */
	fold?: { count: number; open: boolean; merged: boolean };
	/** The open fold that it is part of. */
	inside?: string;
	/** Whose line it is on: `TRUNK`, `SELECTED`, a branch name, or a hash for a merged line with no name. */
	line: string;
}

export interface Edge {
	id: string;
	from: string;
	to: string;
	/** The line that carries on from a commit to its first parent. The others are merges. */
	first: boolean;
	/** The lane it runs down between its two ends. */
	lane: number;
	/** Whose colour it has. */
	line: string;
}

export interface Layout {
	rows: Row[];
	edges: Edge[];
	/** How many lanes wide it is. */
	width: number;
	/** The closed fold that each hidden commit is in. */
	folded: Map<string, string>;
	memory: LaneMemory;
}

/** Where things were, so that what hasn't changed stays put. */
export interface LaneMemory {
	/** Lane of each commit, and of each `track:` line. */
	lanes: Record<string, number>;
	/** The lines that were drawn, as `<top>..<bottom>`. */
	whole: string[];
}

interface Node {
	id: string;
	parents: string[];
	/** The parent that its own line goes on to. The others are merges. */
	first?: string;
	commit?: Commit;
}

/** A vertical stretch of one lane: a line of commits, or only a line. Rows are inclusive. */
interface Strip { key: string; name: string; nodes: Node[]; top: number; bottom: number; lane?: number }

/** Names that no branch can have, because of the colon. */
export const TRUNK = ':trunk';
export const SELECTED = ':selected';

/** Folding fewer rows than this saves too little to hide anything. */
const MIN_FOLD = 3;

export function layout(graph: Graph, open: ReadonlySet<string> = new Set(), memory?: LaneMemory): Layout {
	const { rows, nodes, spine, folded } = fold(graph, open);
	const rowOf = new Map(rows.map((row, i) => [row.id, i]));
	const strips = findStrips(graph, nodes, spine);
	const stripOf = new Map(strips.flatMap(strip => strip.nodes.map(node => [node.id, strip] as const)));

	// Lines that a strip doesn't carry itself: merges, whose parent is on another strip.
	const tracks = new Map<string, Strip>();
	const edges: (Omit<Edge, 'lane'> & { strip: Strip })[] = [];
	for (const strip of strips) {
		strip.top = rowOf.get(strip.nodes[0].id)!;
		strip.bottom = rowOf.get(strip.nodes.at(-1)!.id)!;
	}
	for (const node of nodes) {
		const own = stripOf.get(node.id)!;
		const row = rowOf.get(node.id)!;
		for (const parent of node.parents) {
			const target = stripOf.get(parent)!;
			const targetRow = rowOf.get(parent)!;
			let strip = own;
			if (parent === node.first) {
				own.bottom = Math.max(own.bottom, target === own ? own.bottom : targetRow - 1);
			} else if (target.nodes[0].id === parent) {
				// Nothing sits above the parent in its lane, so the line can come down it.
				strip = target;
				target.top = Math.min(target.top, row + 1);
			} else {
				// Something newer is above the parent, so the line needs a lane of its own to get past.
				const key = `track:${parent}`;
				strip = tracks.get(key) ?? { key, name: '', nodes: [], top: Infinity, bottom: targetRow - 1 };
				strip.top = Math.min(strip.top, row + 1);
				tracks.set(key, strip);
			}
			edges.push({ id: `${node.id}>${parent}`, from: node.id, to: parent, first: parent === node.first, strip, line: parent === node.first ? own.name : target.name });
		}
	}

	const all = [...strips, ...tracks.values()].filter(strip => strip.top <= strip.bottom);
	assignLanes(all, memory);
	for (const row of rows) {
		const strip = stripOf.get(row.id);
		if (strip) {
			row.lane = strip.lane;
			row.line = strip.name;
		}
	}
	return {
		rows,
		folded,
		// A merge into the very next row goes straight there and needs no lane.
		edges: edges.map(({ strip, ...edge }) => ({ ...edge, lane: strip.lane ?? stripOf.get(edge.to)!.lane! })),
		width: Math.max(...all.map(strip => strip.lane! + 1)),
		memory: {
			lanes: Object.fromEntries(all.flatMap(strip => strip.nodes.length ? strip.nodes.map(node => [node.id, strip.lane!]) : [[strip.key, strip.lane!]])),
			whole: strips.map(wholeId),
		},
	};
}

/** Picks the rows to show, folding stretches of trunk that nothing shown touches. */
function fold(graph: Graph, open: ReadonlySet<string>): { rows: Row[]; nodes: Node[]; spine: Set<string>; folded: Map<string, string> } {
	const byHash = new Map(graph.commits.map(commit => [commit.hash, commit]));
	const line = (from = '') => {
		const hashes = new Map<string, number>();
		for (let commit = byHash.get(from); commit; commit = byHash.get(commit.parents[0])) hashes.set(commit.hash, hashes.size);
		return hashes;
	};
	const spine = line(graph.trunk?.hash);
	const selected = line(graph.head.hash);

	const keep = new Set([graph.head.hash, ...graph.branches.map(branch => branch.hash)]);
	for (const commit of graph.commits) if (!commit.trunk) for (const parent of commit.parents) keep.add(parent);
	// How far down trunk the shown branches reach. Everything below that is context, and stays.
	const depth = new Map<string, number>();
	let deepest = 0;
	for (const commit of graph.commits.toReversed()) {
		depth.set(commit.hash, spine.get(commit.hash) ?? Math.min(...commit.parents.map(parent => depth.get(parent)!)));
		if (commit.trunk && keep.has(commit.hash) && commit.hash !== graph.trunk?.hash) deepest = Math.max(deepest, Math.min(depth.get(commit.hash)!, spine.size));
	}
	const foldable = (commit: Commit) => commit.trunk && !keep.has(commit.hash)
		&& (commit.gap ? commit.gap.count !== undefined && spine.get(commit.hash)! < deepest : !spine.has(commit.hash) || spine.get(commit.hash)! < deepest);

	const rows: Row[] = [];
	const nodes: Node[] = [];
	const inFold = new Map<string, string>();
	const show = (commit: Commit, inside?: string) => {
		rows.push({ id: commit.hash, commit, inside, line: '' });
		nodes.push({ id: commit.hash, parents: commit.parents, first: commit.parents[0], commit });
	};
	for (let i = 0; i < graph.commits.length; i++) {
		const run: Commit[] = [];
		// Trunk's own commits and ones that were merged into it don't share a fold: they are on different lines.
		const own = (commit: Commit) => spine.has(commit.hash);
		while (i < graph.commits.length && foldable(graph.commits[i]) && (!run.length || own(run[0]) === own(graph.commits[i]))) run.push(graph.commits[i++]);
		if (run.length >= MIN_FOLD) {
			// Named after its oldest commit, so it stays the same fold as trunk grows.
			const id = `fold:${run.at(-1)!.hash}`;
			const count = run.reduce((sum, commit) => sum + (commit.gap?.count ?? 1), 0);
			const merged = !own(run[0]);
			rows.push({ id, fold: { count, open: open.has(id), merged }, line: '' });
			if (open.has(id)) {
				for (const commit of run) show(commit, id);
			} else {
				for (const commit of run) inFold.set(commit.hash, id);
				// Merged commits can be from several branches. The fold follows yours, if it is one of them.
				const along = run.findLast(commit => selected.has(commit.hash)) ?? run.at(-1)!;
				nodes.push({ id, parents: run.flatMap(commit => commit.parents), first: along.parents[0] });
				if (!merged) spine.set(id, spine.get(along.hash)!);
			}
		} else {
			for (const commit of run) show(commit);
		}
		if (i < graph.commits.length && !foldable(graph.commits[i])) show(graph.commits[i]);
		// The next run starts here, so look at it again.
		else i--;
	}
	const placeOf = (hash: string) => inFold.get(hash) ?? hash;
	for (const node of nodes) {
		node.parents = [...new Set(node.parents.map(placeOf))].filter(parent => parent !== node.id);
		node.first &&= placeOf(node.first);
	}
	return { rows, nodes, spine: new Set(spine.keys()), folded: inFold };
}

/** Splits the graph into lines of first parents. Each keeps one lane from end to end. */
function findStrips(graph: Graph, nodes: Node[], spine: Set<string>): Strip[] {
	const byId = new Map(nodes.map(node => [node.id, node]));
	const names = new Map<string, string>();
	for (const branch of graph.branches) if (!names.has(branch.hash)) names.set(branch.hash, branch.name);
	const taken = new Set<string>();
	const strips: Strip[] = [];
	const follow = (start: Node | undefined, pinned?: string) => {
		const line: Node[] = [];
		for (let node = start; node && !taken.has(node.id); node = byId.get(node.first ?? '')) {
			taken.add(node.id);
			line.push(node);
		}
		if (!line.length) return;
		// A merged line whose branch is gone is known by its oldest commit, which stays when others change.
		const name = pinned ?? line.map(node => names.get(node.id)).find(found => found)
			?? (line[0].commit?.trunk === false ? line.at(-1)!.id : TRUNK);
		strips.push({ key: pinned ?? line[0].id, name, nodes: line, top: 0, bottom: 0 });
	};
	follow(nodes.find(node => spine.has(node.id)), TRUNK);
	follow(byId.get(graph.head.hash), SELECTED);
	nodes.forEach(node => follow(node));
	return strips;
}

const wholeId = (strip: Strip) => `${strip.nodes[0].id}..${strip.nodes.at(-1)!.id}`;

function assignLanes(strips: Strip[], memory?: LaneMemory): void {
	const used: Strip[][] = [];
	const fits = (strip: Strip, lane: number) => (used[lane] ?? []).every(other => other.bottom < strip.top || other.top > strip.bottom);
	const place = (strip: Strip, lane: number) => {
		strip.lane = lane;
		(used[lane] ??= []).push(strip);
	};
	const before = (strip: Strip) => {
		const known = strip.nodes.findLast(node => memory?.lanes[node.id] !== undefined);
		return memory?.lanes[known?.id ?? strip.key];
	};
	const whole = new Set(memory?.whole);
	// What hasn't changed chooses first, then what has, then what is new.
	const rank = (strip: Strip) => before(strip) === undefined ? 2 : strip.nodes.length && whole.has(wholeId(strip)) ? 0 : 1;
	const rest: Strip[] = [];
	for (const strip of strips) {
		if (strip.key === TRUNK) place(strip, 0);
		else if (strip.key === SELECTED) place(strip, 1);
		else rest.push(strip);
	}
	const ranks = new Map(rest.map(strip => [strip, rank(strip)]));
	for (const strip of rest.sort((a, b) => ranks.get(a)! - ranks.get(b)! || a.top - b.top)) {
		const last = before(strip);
		let lane = last !== undefined && last > 1 && fits(strip, last) ? last : 2;
		while (!fits(strip, lane)) lane++;
		place(strip, lane);
	}
}

/** Sizes in pixels. */
export const ROW = 24;

/**
 * The line between two dots, by way of `lane`. Bends take at most one row, just below the child and just
 * above the parent, so a line crosses other lanes only between rows. Works for any positions, so it can
 * be redrawn on every frame of an animation.
 */
export function edgePath(x1: number, y1: number, lane: number, x2: number, y2: number): string {
	const middle = (y1 + y2) / 2;
	const out = lane === x1 ? y1 : lane === x2 ? Math.min(y1 + ROW, y2) : Math.min(y1 + ROW, middle);
	const back = lane === x2 ? y2 : lane === x1 ? Math.max(y2 - ROW, y1) : Math.max(y2 - ROW, middle);
	const bend = (fromX: number, fromY: number, toX: number, toY: number) =>
		fromX === toX ? ` L${n(toX)} ${n(toY)}` : ` C${n(fromX)} ${n((fromY + toY) / 2)} ${n(toX)} ${n((fromY + toY) / 2)} ${n(toX)} ${n(toY)}`;
	return `M${n(x1)} ${n(y1)}${bend(x1, y1, lane, out)}${back > out ? ` L${n(lane)} ${n(back)}` : ''}${bend(lane, back, x2, y2)}`;
}

const n = (value: number) => Math.round(value * 100) / 100;
