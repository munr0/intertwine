// Draws a layout. Lines and dots are SVG; the text of each row is HTML, for ellipses and keyboard focus.

import { select, type Selection } from 'd3-selection';
import { edgePath, ROW, SELECTED, TRUNK, type Edge, type Layout, type Row } from '../core/layout.ts';
import type { Branch, Commit, Graph } from '../protocol.ts';
import { byId, el } from './dom.ts';

const LANE = 16;
const PAD = 14;
const RADIUS = 4.5;

export interface Handlers {
	activate(row: Row): void;
	/** The pointer or the keyboard is on a row. */
	point(row: Row, element: HTMLElement, how: 'pointer' | 'keyboard'): void;
	leave(): void;
}

interface Item { row: Row; x: number; y: number }
interface Line { edge: Edge; from: Item; to: Item; lane: number; sync: string }

const colours = ['purple', 'orange', 'green', 'red', 'yellow'];

export class Scene {
	private readonly scroll: HTMLElement;
	private readonly handlers: Handlers;
	private readonly rows = select(byId('rows')) as Selection<HTMLElement, unknown, null, undefined>;
	private readonly dots = select<SVGGElement, unknown>('#dots');
	private readonly edges = select<SVGGElement, unknown>('#edges');
	private readonly colourOf = new Map<string, string>();
	private graph?: Graph;
	private result?: Layout;
	/** The row that Tab goes to. */
	private current?: string;

	constructor(scroll: HTMLElement, handlers: Handlers) {
		this.scroll = scroll;
		this.handlers = handlers;
		new ResizeObserver(() => this.draw()).observe(scroll);
		// On the document, so keys work as soon as VS Code focuses the view, before any row has been clicked.
		document.addEventListener('keydown', event => {
			if (!(event.target as Element).closest('select, button')) this.onKey(event);
		});
		window.addEventListener('focus', () => {
			if (document.activeElement === document.body) this.setCurrent(this.current)?.focus({ preventScroll: true });
		});
	}

	update(graph: Graph, result: Layout): void {
		this.graph = graph;
		this.result = result;
		this.pickColours(result);
		this.draw();
	}

	private draw(): void {
		if (!this.result || !this.graph || !this.scroll.clientWidth) return;
		const { rows, edges, width } = this.result;
		const graph = this.graph;
		// However many lanes there are, they never take more than a third of the width.
		const laneWidth = Math.min(LANE, (this.scroll.clientWidth / 3 - PAD) / width);
		const xOf = (lane: number) => PAD + lane * laneWidth;
		const items = rows.map((row, i): Item => ({ row, x: xOf(row.lane ?? 0), y: i * ROW + ROW / 2 }));
		const byRow = new Map(items.map(item => [item.row.id, item]));
		const lines = edges.map((edge): Line => {
			const from = byRow.get(edge.from)!;
			return { edge, from, to: byRow.get(edge.to)!, lane: xOf(edge.lane), sync: from.row.commit?.sync ?? 'both' };
		});
		const canvas = byId('canvas');
		canvas.style.height = `${rows.length * ROW}px`;
		canvas.style.setProperty('--graph', `${xOf(width - 1) + PAD}px`);

		// Focus stays on the same commit. If that is gone, it moves to whatever took its place.
		const focused = document.activeElement?.closest<HTMLElement>('.row');
		if (!byRow.has(this.current ?? '')) {
			const index = this.current ? this.rows.selectAll<HTMLElement, Item>('.row').data().findIndex(item => item.row.id === this.current) : -1;
			this.current = rows[Math.max(0, Math.min(index, rows.length - 1))]?.id;
		}

		this.edges.selectAll<SVGPathElement, Line>('path').data(lines, line => line.edge.id).join('path')
			.attr('class', line => line.sync)
			.attr('data-from', line => line.edge.from)
			.attr('data-to', line => line.edge.to)
			.style('--line', line => this.colour(line.edge.line))
			.attr('d', line => edgePath(line.from.x, line.from.y, line.lane, line.to.x, line.to.y));

		this.dots.selectAll<SVGGElement, Item>('g').data(items.filter(item => item.row.lane !== undefined), item => item.row.id)
			.join(enter => {
				const group = enter.append('g');
				group.append('path').attr('class', 'stub').attr('d', `M0 0C2 5 5 7 9 8`);
				group.append('circle').attr('class', 'back');
				group.append('path').attr('class', 'face');
				return group;
			})
			.attr('data-id', item => item.row.id)
			.attr('class', item => dotClass(item.row, graph))
			.style('--line', item => this.colour(item.row.line))
			.attr('transform', item => `translate(${item.x} ${item.y})`)
			.each(function (item) {
				select(this).select('.back').attr('r', RADIUS + (item.row.id === graph.head.hash ? 3 : 1.5));
				select(this).select('.face').attr('d', item.row.commit && !item.row.commit.gap ? circle(RADIUS) : [-5, 0, 5].map(y => circle(1.5, y)).join(''));
			});

		const names = namesByCommit(graph);
		this.rows.selectAll<HTMLElement, Item>('.row').data(items, item => item.row.id)
			.join(enter => enter.append(() => this.makeRow()))
			.order()
			.attr('data-id', item => item.row.id)
			.attr('tabindex', item => item.row.id === this.current ? 0 : -1)
			.style('--line', item => this.colour(item.row.line))
			.style('transform', item => `translateY(${item.y - ROW / 2}px)`)
			.each((item, i, all) => fill(all[i], item.row, graph, names.get(item.row.id) ?? []));

		if (focused && !focused.isConnected) this.focus(this.current);
	}

	private makeRow(): HTMLElement {
		const row = el('div', 'row');
		row.setAttribute('role', 'treeitem');
		const data = () => (select(row).datum() as Item).row;
		row.addEventListener('click', () => {
			this.setCurrent(data().id);
			this.handlers.activate(data());
		});
		row.addEventListener('pointerenter', () => this.handlers.point(data(), row, 'pointer'));
		row.addEventListener('pointerleave', () => this.handlers.leave());
		row.addEventListener('blur', () => this.handlers.leave());
		return row;
	}

	private onKey(event: KeyboardEvent): void {
		const rows = this.result?.rows ?? [];
		const at = rows.findIndex(row => row.id === this.current);
		const page = Math.max(1, Math.floor(this.scroll.clientHeight / ROW) - 1);
		const step: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -Infinity, End: Infinity };
		const row = rows[at];
		if (event.ctrlKey || event.altKey || event.metaKey || !row) return;
		if (event.key in step) {
			const next = rows[Math.max(0, Math.min(rows.length - 1, at + step[event.key]))];
			const element = this.focus(next.id);
			if (element) this.handlers.point(next, element, 'keyboard');
		} else if (event.key === 'Enter' || event.key === ' ') {
			this.handlers.activate(row);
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
			else if (line === SELECTED) this.colourOf.set(line, 'selected');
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

/** The remote's name goes first when there is little room: the rest says more. */
function branchLabel(name: string, remote = false): HTMLElement {
	const cut = remote ? name.indexOf('/') : -1;
	return cut < 0 ? el('span', 'branch', name) : el('span', 'branch', el('span', 'remote-name', name.slice(0, cut)), name.slice(cut));
}

function fill(element: HTMLElement, row: Row, graph: Graph, names: Branch[]): void {
	const { commit, fold } = row;
	const text = fold ? `${fold.count.toLocaleString()} commits on ${graph.trunk!.name}`
		: commit!.gap?.count ? `${commit!.gap.count.toLocaleString()} more commits are not shown`
			: commit!.gap ? 'Older history is not shown'
				: commit!.subject || '(no message)';
	const isHead = commit?.hash === graph.head.hash;
	const labels = [
		...isHead && !graph.head.branch ? ['HEAD'] : [],
		...names.map(branch => branch.name),
	];
	// Rebuilding only what changed keeps hover and selection steady.
	const key = JSON.stringify([text, labels, commit?.author, commit?.sync, isHead, fold?.open]);
	if (element.dataset.key === key) return;
	element.dataset.key = key;
	element.className = `row ${fold ? 'fold' : commit!.gap ? 'gap' : commit!.sync}${isHead ? ' head' : ''}`;
	if (fold) element.setAttribute('aria-expanded', String(fold.open));
	const label = commit && !commit.gap ? [...labels, text, commit.author, syncText[commit.sync]].join(', ') : text;
	element.setAttribute('aria-label', label);
	const [first, ...others] = labels;
	element.replaceChildren(
		...first ? [branchLabel(first, names[0]?.remote && labels.length === names.length)] : [],
		...others.length ? [el('span', 'others', `+${others.length}`)] : [],
		el('span', 'subject', text),
		...commit?.author ? [el('span', 'author', commit.author)] : [],
	);
	// Shown instead when the view is narrow.
	const initials = commit?.author.split(/\s+/).map(word => [...word][0]).filter((_, i, all) => i === 0 || i === all.length - 1).join('');
	element.querySelector<HTMLElement>('.author')?.setAttribute('data-initials', initials ?? '');
}
