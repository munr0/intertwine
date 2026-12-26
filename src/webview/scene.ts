// Draws a layout. Lines and dots are SVG; the text of each row is HTML, for ellipses and keyboard focus.

import { select, type Selection } from 'd3-selection';
import { edgePath, ROW, SELECTED, TRUNK, type Edge, type Fold, type Layout, type Row } from '../core/layout.ts';
import type { Branch, Commit, Graph } from '../protocol.ts';
import { byId, el } from './dom.ts';
import { Clock, Moving } from './motion.ts';

const LANE = 16;
const PAD = 14;
const RADIUS = 4.5;
/** Four dashes and gaps go around a dot. */
const GAP = 2.8;
const DASH = 2 * Math.PI * RADIUS / 4 - GAP;

export interface Handlers {
	/** `stay` keeps the keyboard in the graph. */
	activate(row: Row, stay?: boolean): void;
	copy(hash: string): void;
	/** The pointer or the keyboard is on a row. */
	point(row: Row, element: HTMLElement, how: 'pointer' | 'keyboard'): void;
	/** It has left. Only what it opened itself should close. */
	leave(how?: 'pointer'): void;
	/** Read on in details that don't fit. */
	scroll(by: number): void;
}

/** One row and its dot, for as long as it is on screen. */
interface Item {
	/** Its identity, which stays the same when a rebase gives the commit a new hash. */
	key: string;
	row: Row;
	/** Position, and three amounts from 0 to 1: visible, solid (not dashed) and faint. */
	at: Moving<{ x: number; y: number; shown: number; solid: number; faint: number }>;
	leaving: boolean;
}

/** One line, from a commit to a parent. */
interface Line {
	key: string;
	edge: Edge;
	from: Item;
	to: Item;
	/** `dx` and `dy` say how far its lower end still is from the parent, after a commit got a new one. */
	at: Moving<{ lane: number; dx: number; dy: number; shown: number; solid: number; faint: number }>;
	leaving: boolean;
}

const looks = {
	both: { solid: 1, faint: 0 },
	local: { solid: 0, faint: 0 },
	remote: { solid: 1, faint: 1 },
};
const lookOf = (row: Row) => looks[row.commit?.sync ?? (row.fold?.remote ? 'remote' : 'both')];

const colours = ['purple', 'orange', 'green', 'red', 'yellow'];

export class Scene {
	private readonly scroll: HTMLElement;
	private readonly handlers: Handlers;
	private readonly canvas = byId('canvas');
	private readonly rows = select(byId('rows')) as Selection<HTMLElement, unknown, null, undefined>;
	private readonly dots = select<SVGGElement, unknown>('#dots');
	private readonly edges = select<SVGGElement, unknown>('#edges');
	private readonly colourOf = new Map<string, string>();
	private readonly clock = new Clock();
	private readonly items = new Map<string, Item>();
	/** The key of each row ID on screen. */
	private readonly keys = new Map<string, string>();
	private made = 0;
	private readonly lines = new Map<string, Line>();
	/** Where the text starts. */
	private readonly text = new Moving({ left: 0 });
	private graph?: Graph;
	private result?: Layout;
	/** The row that Tab goes to. */
	private current?: string;
	/** The commit whose changes are in view in the editor. */
	private opened?: string;
	/** The row that the pointer is on, once it has moved there, and where the pointer was last. */
	private pointed?: HTMLElement;
	private pointer = { x: -1, y: -1 };
	/** The distance between lanes that the layout was last placed with, or `undefined` if it couldn't be. */
	private laneWidth?: number;

	constructor(scroll: HTMLElement, handlers: Handlers) {
		this.scroll = scroll;
		this.handlers = handlers;
		// Nothing else depends on the size, so most of the time there is nothing to do.
		new ResizeObserver(() => this.fitLanes() !== this.laneWidth && this.place(true)).observe(scroll);
		// On the document, so keys work as soon as VS Code focuses the view, before any row has been clicked.
		document.addEventListener('keydown', event => {
			if (!(event.target as Element).closest('select, button')) this.onKey(event);
		});
		document.addEventListener('pointerdown', event => { this.pointer = { x: event.screenX, y: event.screenY }; });
		window.addEventListener('focus', () => {
			if (document.activeElement === document.body) this.setCurrent(this.current)?.focus({ preventScroll: true });
		});
	}

	/**
	 * Shows a new layout. `moves` pairs the old and new hashes of rewritten commits. `instant` skips the
	 * animation, for a graph that has nothing to do with the last one.
	 */
	update(graph: Graph, result: Layout, moves: [string, string][], instant = false): void {
		const shown = new Set(this.result?.rows.map(row => row.id));
		this.graph = graph;
		this.result = result;
		this.pickColours(result);
		const stays = new Set(moves.length ? graph.commits.map(commit => commit.hash) : []);
		const twins = new Map<Item, Item>();
		const homes = new Map<string, string>();
		for (const [from, to] of moves) {
			const key = this.keys.get(from);
			if (!key) continue;
			// Back into an old copy, which is on screen already.
			if (shown.has(to)) {
				homes.set(from, to);
				if (this.current === from) this.current = to;
				continue;
			}
			if (stays.has(from)) twins.set(this.items.get(key)!, this.twin(key, from));
			else this.keys.delete(from);
			this.keys.set(to, key);
			if (this.current === from) this.current = to;
		}
		// The lines down from what is left behind stay too.
		for (const line of [...this.lines.values()]) {
			const from = twins.get(line.from);
			if (!from) continue;
			const to = twins.get(line.to) ?? line.to;
			const key = lineKey(line.edge, from, to);
			this.lines.set(key, { ...line, key, from, to, at: new Moving({ ...line.at.now }) });
		}
		this.place(instant || !this.items.size, homes);
	}

	/** Leaves an old copy of a commit where it is, when its row and dot go on as your new version. */
	private twin(key: string, id: string): Item {
		const { row, at } = this.items.get(key)!;
		const twin: Item = { key: `row ${++this.made}`, row, leaving: false, at: new Moving({ ...at.now }) };
		this.items.set(twin.key, twin);
		this.keys.set(id, twin.key);
		return twin;
	}

	markOpened(hash: string | undefined): void {
		this.opened = hash;
		this.rows.selectAll<HTMLElement, Item>('.row').call(rows => this.showOpened(rows));
	}

	private showOpened(rows: Selection<HTMLElement, Item, HTMLElement, unknown>): void {
		rows.classed('opened', item => item.row.id === this.opened).attr('aria-current', item => item.row.id === this.opened || null);
	}

	/** However many lanes there are, they never take more than a third of the width. `undefined` when there is nothing to draw, or nowhere. */
	private fitLanes(): number | undefined {
		const { clientWidth } = this.scroll;
		return this.result && clientWidth ? Math.min(LANE, (clientWidth / 3 - PAD) / this.result.width) : undefined;
	}

	/** Gives everything its new place, and sets it moving. */
	private place(instant: boolean, homes = new Map<string, string>()): void {
		const laneWidth = this.laneWidth = this.fitLanes();
		if (laneWidth === undefined) return;
		const { rows, edges, width, folded } = this.result!;
		const xOf = (lane: number) => PAD + lane * laneWidth;
		const target = new Map(rows.map((row, i) => [row.id, { x: xOf(row.lane ?? 0), y: i * ROW + ROW / 2 }]));
		const places = new Map([...this.items].map(([key, item]) => [key, { ...item.at.now }]));
		const before = (id: string) => places.get(this.keys.get(id) ?? '');
		const byHash = new Map(this.graph!.commits.map(commit => [commit.hash, commit]));

		/** Where something new grows from: its fold, or else the nearest commit below it that was here before. */
		const origin = (row: Row) => {
			const own = target.get(row.id)!;
			const fold = row.inside && before(row.inside);
			if (fold) return { x: own.x, y: fold.y };
			// A fold comes from the first commit that goes into it.
			const hidden = row.fold && [...folded].find(([, id]) => id === row.id)?.[0];
			if (hidden) return before(hidden) ?? own;
			for (let commit = row.commit; commit; commit = byHash.get(commit.parents[0])) {
				const found = before(commit.hash);
				if (found) return found;
			}
			return own;
		};

		const byRow = new Map<string, Item>();
		for (const row of rows) {
			const key = this.keys.get(row.id) ?? `row ${++this.made}`;
			this.keys.set(row.id, key);
			let item = this.items.get(key);
			if (!item) {
				const { x, y } = origin(row);
				item = { key, row, leaving: false, at: new Moving({ x, y, shown: 0, ...lookOf(row) }) };
				this.items.set(item.key, item);
			}
			item.row = row;
			item.leaving = false;
			item.at.aim({ ...target.get(row.id)!, shown: 1, ...lookOf(row) });
			byRow.set(row.id, item);
		}
		for (const item of this.items.values()) {
			if (byRow.get(item.row.id) === item) continue;
			item.leaving = true;
			// Folded commits go into their fold, and undone ones into their old copy. The rest fade where they are.
			const home = homes.get(item.row.id) ?? item.row.id;
			item.at.aim({ shown: 0, ...target.get(folded.get(home) ?? homes.get(item.row.id) ?? '') });
		}

		const kept = new Set<Line>();
		for (const edge of edges) {
			const [from, to] = [byRow.get(edge.from)!, byRow.get(edge.to)!];
			const key = lineKey(edge, from, to);
			let line = this.lines.get(key);
			if (line) {
				const [last, next] = [line.to.at.now, to.at.now];
				line.at.now.dx += last.x - next.x;
				line.at.now.dy += last.y - next.y;
			} else {
				line = { key, edge, from, to, leaving: false, at: new Moving({ lane: from.at.now.x, dx: 0, dy: 0, shown: 0, ...lookOf(from.row) }) };
				this.lines.set(key, line);
			}
			Object.assign(line, { edge, from, to, leaving: false });
			line.at.aim({ lane: xOf(edge.lane), dx: 0, dy: 0, shown: 1, ...lookOf(from.row) });
			kept.add(line);
		}
		for (const line of this.lines.values()) {
			if (kept.has(line)) continue;
			line.leaving = true;
			line.at.aim({ shown: 0 });
		}

		this.text.aim({ left: xOf(width - 1) + PAD });
		// Tall enough for whatever is on its way out.
		const height = rows.length * ROW;
		this.canvas.style.height = `${Math.max(height, this.canvas.offsetHeight)}px`;
		const anchor = this.findAnchor(byRow);
		this.join();
		this.canvas.classList.add('moving');
		this.clock.start(progress => {
			this.step(progress);
			anchor();
			if (progress < 1) return;
			this.canvas.style.height = `${height}px`;
			this.canvas.classList.remove('moving');
			const before = this.items.size + this.lines.size;
			for (const map of [this.items, this.lines]) for (const [key, { leaving }] of map) if (leaving) map.delete(key);
			if (this.items.size + this.lines.size === before) return;
			for (const [id, key] of this.keys) if (!this.items.has(key)) this.keys.delete(id);
			this.join();
		}, instant);
	}

	/** When scrolled down, keeps the topmost visible commit where it is while rows come and go above it. */
	private findAnchor(byRow: Map<string, Item>): () => void {
		const { scrollTop } = this.scroll;
		const item = scrollTop < ROW ? undefined : [...byRow.values()].filter(({ at }) => at.now.shown && at.now.y >= scrollTop)
			.reduce<Item | undefined>((best, next) => !best || next.at.now.y < best.at.now.y ? next : best, undefined);
		if (!item) return () => undefined;
		const start = item.at.now.y;
		let last = scrollTop;
		return () => {
			// The user scrolls: let them.
			if (Math.abs(this.scroll.scrollTop - last) > 1) return;
			this.scroll.scrollTop = scrollTop + item.at.now.y - start;
			last = this.scroll.scrollTop;
		};
	}

	/** Makes the elements match the items and lines. */
	private join(): void {
		const graph = this.graph!;
		const items = [...this.items.values()];
		const live = this.result!.rows;

		// Focus stays on the same commit. If that is gone, it moves to whatever took its place.
		const focused = document.activeElement?.closest<HTMLElement>('.row');
		let gone = false;
		if (!live.some(row => row.id === this.current)) {
			const order = this.rows.selectAll<HTMLElement, Item>('.row').data().map(item => item.row.id);
			const index = order.indexOf(this.current ?? '');
			const next = order.slice(Math.max(0, index)).find(id => live.some(row => row.id === id));
			this.current = next ?? live[index < 0 ? 0 : live.length - 1]?.id;
			gone = !!focused;
		}

		this.edges.selectAll<SVGPathElement, Line>('path').data(this.lines.values(), line => line.key).join('path')
			.attr('data-from', line => line.edge.from)
			.attr('data-to', line => line.edge.to)
			.classed('leaving', line => line.leaving)
			.filter((line, i, all) => !line.leaving || !all[i].style.getPropertyValue('--line'))
			.style('--line', line => this.colour(line.edge.line));

		this.dots.selectAll<SVGGElement, Item>('g').data(items.filter(item => item.row.lane !== undefined), item => item.key)
			.join(enter => {
				const group = enter.append('g');
				group.append('path').attr('class', 'stub').attr('d', 'M0 0C2 5 5 7 9 8');
				group.append('circle').attr('class', 'back');
				group.append('path').attr('class', 'face');
				return group;
			})
			.attr('data-id', item => item.row.id)
			.attr('class', item => `${dotClass(item.row, graph)}${item.leaving ? ' leaving' : ''}`)
			// What is leaving keeps the colour it had, if it had one.
			.filter((item, i, all) => !item.leaving || !all[i].style.getPropertyValue('--line'))
			.style('--line', item => this.colour(item.row.line))
			.each(function (item) {
				select(this).select('.back').attr('r', RADIUS + (item.row.id === graph.head.hash ? 3 : 1.5));
				select(this).select('.face').attr('d', item.row.commit && !item.row.commit.gap ? circle(RADIUS) : [-5, 0, 5].map(y => circle(1.5, y)).join(''));
			});

		const names = namesByCommit(graph);
		const place = new Map(live.map((row, i) => [row.id, i]));
		this.rows.selectAll<HTMLElement, Item>('.row')
			.data(items.toSorted((a, b) => (place.get(a.row.id) ?? Infinity) - (place.get(b.row.id) ?? Infinity)), item => item.key)
			.join(enter => enter.append(() => this.makeRow()))
			.order()
			.attr('data-id', item => item.row.id)
			.attr('tabindex', item => item.row.id === this.current ? 0 : -1)
			.attr('aria-hidden', item => item.leaving || null)
			.each((item, i, all) => {
				all[i].classList.toggle('leaving', item.leaving);
				if (item.leaving && all[i].dataset.key) return;
				all[i].style.setProperty('--line', this.colour(item.row.line));
				fill(all[i], item.row, graph, names.get(item.row.fold?.tip ?? item.row.id) ?? []);
			})
			.call(rows => this.showOpened(rows));

		if (gone) {
			this.focus(this.current);
		} else if (focused?.isConnected && document.activeElement !== focused) {
			// Moving an element among its siblings takes its focus away.
			focused.focus({ preventScroll: true });
		}
	}

	/** Draws one frame. Lines are drawn from where their two dots are, so they can't come apart. */
	private step(progress: number): void {
		const moved = new Set<Item>();
		for (const item of this.items.values()) {
			if (progress && item.at.still) continue;
			item.at.step(progress);
			moved.add(item);
		}
		this.text.step(progress);
		this.canvas.style.setProperty('--graph', `${this.text.now.left}px`);

		this.edges.selectAll<SVGPathElement, Line>('path').each((line, i, all) => {
			if (progress && line.at.still && !moved.has(line.from) && !moved.has(line.to)) return;
			line.at.step(progress);
			const { lane, dx, dy, shown, solid, faint } = line.at.now;
			const [from, to] = [line.from.at.now, line.to.at.now];
			select(all[i])
				.attr('d', edgePath(from.x, from.y, lane, to.x + dx, to.y + dy))
				.attr('stroke-dasharray', solid === 1 ? null : `${4 + 3 * solid} ${3 - 3 * solid}`)
				.style('opacity', opacity(shown, faint));
		});

		this.dots.selectAll<SVGGElement, Item>('g').each((item, i, all) => {
			if (!moved.has(item)) return;
			const { x, y, shown, solid, faint } = item.at.now;
			const group = select(all[i]).attr('transform', `translate(${x} ${y}) scale(${shown})`);
			group.select('.face')
				// Four dashes around the circle, which grow until they meet.
				.attr('stroke-dasharray', solid === 1 ? null : `${DASH + GAP * solid} ${GAP - GAP * solid}`)
				.attr('fill-opacity', solid)
				.style('opacity', opacity(1, faint));
			group.select('.stub').style('opacity', opacity(1, faint));
		});

		this.rows.selectAll<HTMLElement, Item>('.row').each((item, i, all) => {
			if (!moved.has(item)) return;
			all[i].style.transform = `translateY(${item.at.now.y - ROW / 2}px)`;
			// Old text is gone before new text appears, so the two are never read on top of each other.
			all[i].style.opacity = String(Math.max(0, item.at.now.shown * 2 - 1));
		});
	}

	private makeRow(): HTMLElement {
		const row = el('div', 'row');
		row.setAttribute('role', 'treeitem');
		const data = () => (select(row).datum() as Item).row;
		row.addEventListener('click', () => {
			this.setCurrent(data().id);
			this.handlers.activate(data());
		});
		// Rows also move under a pointer that is still, which says nothing about what its owner is looking at.
		row.addEventListener('pointermove', event => {
			const still = event.screenX === this.pointer.x && event.screenY === this.pointer.y;
			this.pointer = { x: event.screenX, y: event.screenY };
			if (still || this.pointed === row) return;
			this.pointed = row;
			this.handlers.point(data(), row, 'pointer');
		});
		row.addEventListener('pointerleave', () => {
			this.pointed = undefined;
			this.handlers.leave('pointer');
		});
		row.addEventListener('blur', () => this.handlers.leave());
		return row;
	}

	private onKey(event: KeyboardEvent): void {
		const rows = this.result?.rows ?? [];
		const at = rows.findIndex(row => row.id === this.current);
		const page = Math.max(1, Math.floor(this.scroll.clientHeight / ROW) - 1);
		const step: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -Infinity, End: Infinity };
		const row = rows[at];
		if ((event.ctrlKey || event.metaKey) && event.key === 'c' && row?.commit && !row.commit.gap) this.handlers.copy(row.commit.hash);
		if (event.ctrlKey || event.altKey || event.metaKey || !row) return;
		if (event.shiftKey && /^Arrow(Up|Down)$/.test(event.key)) {
			this.handlers.scroll(event.key === 'ArrowDown' ? 40 : -40);
		} else if (event.key in step) {
			const next = rows[Math.max(0, Math.min(rows.length - 1, at + step[event.key]))];
			const element = this.focus(next.id);
			if (element) this.handlers.point(next, element, 'keyboard');
		} else if (event.key === 'Enter' || event.key === ' ') {
			this.handlers.activate(row, event.key === ' ');
		} else if (row.fold && (event.key === 'ArrowRight' && !row.fold.open || event.key === 'ArrowLeft' && row.fold.open)) {
			this.handlers.activate(row);
		} else if (event.key === 'Escape') {
			this.handlers.leave();
		} else {
			return;
		}
		event.preventDefault();
	}

	private setCurrent(id: string | undefined): HTMLElement | undefined {
		this.current = id;
		let current: HTMLElement | undefined;
		this.rows.selectAll<HTMLElement, Item>('.row').each(({ row }, i, all) => {
			all[i].tabIndex = row.id === id ? 0 : -1;
			if (row.id === id) current = all[i];
		});
		return current;
	}

	private focus(id: string | undefined): HTMLElement | undefined {
		const element = this.setCurrent(id);
		element?.focus({ preventScroll: true });
		element?.scrollIntoView({ block: 'nearest' });
		return element;
	}

	private colour(line: string): string {
		return `var(--${this.colourOf.get(line) ?? 'trunk'})`;
	}

	/** A branch keeps its colour while it is on screen. Two branches share one only when there are more than colours. */
	private pickColours({ rows }: Layout): void {
		const lines = new Set(rows.map(row => row.line));
		for (const line of this.colourOf.keys()) if (!lines.has(line)) this.colourOf.delete(line);
		for (const line of lines) {
			if (line === TRUNK || line === '') this.colourOf.set(line, 'trunk');
			else if (line === SELECTED || line === this.graph?.counterpart) this.colourOf.set(line, 'selected');
			else if (!this.colourOf.has(line)) {
				const name = line.replace(/^[^/]+\//, '');
				const start = [...name].reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)!) >>> 0, 7) % colours.length;
				const order = colours.map((_, i) => colours[(start + i) % colours.length]);
				const used = [...this.colourOf.values()];
				const uses = (colour: string) => used.filter(item => item === colour).length;
				this.colourOf.set(line, order.reduce((best, colour) => uses(colour) < uses(best) ? colour : best));
			}
		}
	}
}

/** A line is known by its child, so that it stays the same one when a rebase gives the child a new parent. */
const lineKey = (edge: Edge, from: Item, to: Item) => edge.first ? from.key : `${from.key}>${to.key}`;

/** `shown` and `faint` go from 0 to 1. How much a faint one fades depends on the theme, so `style.css` says. */
const opacity = (shown: number, faint: number) => faint ? `calc(${shown} * (1 - ${faint} * var(--fade)))` : String(shown);

const circle = (r: number, y = 0) => `M${-r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;

function dotClass(row: Row, graph: Graph): string {
	if (!row.commit || row.commit.gap) return 'more';
	return `${row.commit.sync}${row.id === graph.head.hash ? ' head' : ''}${row.commit.hidden ? ' hides' : ''}`;
}

/** Branch names to show at each commit. A remote branch level with its local one adds nothing, so it is left to the details. */
function namesByCommit(graph: Graph): Map<string, Branch[]> {
	const names = new Map<string, Branch[]>();
	for (const branch of graph.branches) names.set(branch.hash, [...names.get(branch.hash) ?? [], branch]);
	const isHead = (branch: Branch) => !branch.remote && branch.name === graph.head.branch;
	for (const list of names.values()) {
		const locals = new Set(list.filter(branch => !branch.remote).map(branch => branch.name));
		const shown = list.filter(branch => !branch.remote || !locals.has(branch.name.replace(/^[^/]+\//, '')));
		list.splice(0, list.length, ...shown.sort((a, b) => Number(isHead(b)) - Number(isHead(a)) || Number(a.remote) - Number(b.remote)));
	}
	return names;
}

export const syncText: Record<Commit['sync'], string> = {
	both: 'Local and pushed',
	local: 'Local only, not pushed yet',
	remote: 'Remote only, not on any local branch',
};

/** The remote's name gives way first when there is little room: the rest says more. */
function branchLabel(name: string, remote = false): HTMLElement {
	const cut = remote ? name.indexOf('/') : 0;
	const parts = remote ? [el('span', 'remote-name', name.slice(0, cut))] : [];
	if (name.length <= 24) return el('span', 'branch', ...parts, name.slice(cut));
	// The end of a long name often says which one it is, so the middle gives way instead.
	return el('span', 'branch long', el('span', 'start', ...parts, name.slice(cut, -8)), el('span', 'end', name.slice(-8)));
}

function foldText({ count, kind, old }: Fold, graph: Graph): string {
	const number = count.toLocaleString();
	if (kind === 'copies') return `${number} ${old ? 'old ' : ''}copies of your commits`;
	return `${number} commits ${kind === 'merged' ? 'already merged into' : 'on'} ${graph.trunk!.name}`;
}

function fill(element: HTMLElement, row: Row, graph: Graph, names: Branch[]): void {
	const { commit, fold } = row;
	const text = fold ? foldText(fold, graph)
		: commit!.gap?.count ? `${commit!.gap.count.toLocaleString()} more commits are not shown`
			: commit!.gap ? 'Older history is not shown'
				: commit!.subject || '(no message)';
	const isHead = commit?.hash === graph.head.hash;
	const labels = [
		...isHead && !graph.head.branch ? ['HEAD'] : [],
		...names.map(branch => branch.name),
	];
	// Rebuilding only what changed keeps hover and selection steady.
	const key = JSON.stringify([row.id, text, labels, commit?.author, commit?.sync, isHead, fold?.open]);
	if (element.dataset.key === key) return;
	element.dataset.key = key;
	element.className = `row ${fold ? 'fold' : commit!.gap ? 'gap' : commit!.sync}${isHead ? ' head' : ''}`;
	if (fold) element.setAttribute('aria-expanded', String(fold.open));
	// For the menu that VS Code shows on a right click.
	if (commit && !commit.gap) element.dataset.vscodeContext = JSON.stringify({ webviewSection: 'commit', hash: commit.hash });
	const label = commit && !commit.gap ? [...labels, text, commit.author, syncText[commit.sync]].join(', ') : text;
	element.setAttribute('aria-label', label);
	// HEAD alone doesn't say where you are, so the first branch there is named too.
	const [first, ...others] = labels;
	const second = first === 'HEAD' && names.length ? others.shift() : undefined;
	element.replaceChildren(
		...first ? [branchLabel(first, names[0]?.remote && labels.length === names.length)] : [],
		...second ? [branchLabel(second, names[0].remote)] : [],
		...others.length ? [el('span', 'others', `+${others.length}`)] : [],
		el('span', 'subject', text),
		...commit?.author ? [el('span', 'author', commit.author)] : [],
	);
	// Shown instead when the view is narrow.
	const initials = commit?.author.match(/(?<![\p{L}\p{N}])\p{L}/gu)?.filter((_, i, all) => i === 0 || i === all.length - 1).join('');
	element.querySelector<HTMLElement>('.author')?.setAttribute('data-initials', initials ?? '');
}
