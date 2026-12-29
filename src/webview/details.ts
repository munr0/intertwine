import type { Commit, Graph, Size } from '../protocol.ts';
import { el } from './dom.ts';
import { syncText } from './scene.ts';

const DELAY = 300;
/** So that holding an arrow key down doesn't count every commit on the way. */
const COUNT_DELAY = 100;

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const units = [['year', 31_557_600], ['month', 2_629_800], ['week', 604_800], ['day', 86_400], ['hour', 3600], ['minute', 60]] as const;

/** Such as `3 days ago`. */
function ago(seconds: number): string {
	const passed = seconds - Date.now() / 1000;
	const [unit, length] = units.find(([, length]) => Math.abs(passed) >= length) ?? ['second', 1];
	return relative.format(Math.trunc(passed / length), unit);
}

/**
 * The card with a commit's details. It never takes the pointer, so it can't get in the way of the rows below,
 * and it never outlives the pointer or the focus that opened it.
 */
export class Details {
	private readonly card: HTMLElement;
	private readonly count: (hash: string) => void;
	private timer = 0;
	private countTimer = 0;
	/** Commits never change, so each is counted once, even if there is no answer. */
	private readonly asked = new Set<string>();
	private readonly sizes = new Map<string, Size>();
	/** The commit in the card, and its row. */
	private shown?: { hash: string; row: HTMLElement };
	/** The keyboard opened the card, so it follows its row, and closes only when the keyboard leaves. */
	private byKey = false;

	/** `count` asks how much a commit changed. The answer goes to `counted`. */
	constructor(card: HTMLElement, scroll: HTMLElement, count: (hash: string) => void) {
		this.card = card;
		this.count = count;
		// The arrow keys scroll too, to reach the row whose details they show.
		scroll.addEventListener('scroll', () => this.byKey ? this.place() : this.hide(), { passive: true });
		// The wheel first reads a card that is too long to show at once, and only then moves the graph.
		scroll.addEventListener('wheel', event => {
			if (this.scroll(event.deltaY)) event.preventDefault();
			else this.byKey = false;
		}, { passive: false });
		window.addEventListener('blur', () => this.hide());
		document.documentElement.addEventListener('pointerleave', () => this.leave());
	}

	show(commit: Commit, graph: Graph, row: HTMLElement, how: 'pointer' | 'keyboard'): void {
		clearTimeout(this.timer);
		this.byKey = how === 'keyboard';
		// Quick to follow the pointer once open, but it doesn't flash up in passing.
		this.timer = window.setTimeout(() => this.open(commit, graph, row), this.card.hidden && how === 'pointer' ? DELAY : 0);
	}

	/** The pointer has left a row. That is no reason to close what the keyboard opened. */
	leave(): void {
		if (!this.byKey) this.hide();
	}

	hide(): void {
		clearTimeout(this.timer);
		clearTimeout(this.countTimer);
		this.byKey = false;
		this.shown = undefined;
		this.card.hidden = true;
	}

	/** Scrolls a card that doesn't fit. `false` when there is nothing left to scroll that way. */
	private scroll(by: number): boolean {
		if (this.card.hidden) return false;
		// The message, then the rest, in a view so low that even that doesn't fit.
		return [this.card.querySelector('.message')!, this.card].some(part => {
			const before = part.scrollTop;
			part.scrollTop += by;
			return part.scrollTop !== before;
		});
	}

	private open(commit: Commit, graph: Graph, row: HTMLElement): void {
		if (!row.isConnected) return;
		const { card } = this;
		const branches = graph.branches.filter(branch => branch.hash === commit.hash).map(branch => branch.name);
		const date = new Date(commit.date * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
		card.replaceChildren(
			// A small gap instead of an empty line, so that more of the message fits.
			el('div', 'message', ...(commit.message || '(no message)').split(/\n{2,}/).map(part => el('div', 'paragraph', part))),
			el('div', 'read-on', 'Scroll to read on'),
			el('div', 'facts', `${commit.author} <${commit.email}>, ${ago(commit.date)} (${date})`),
			el('div', 'facts', [syncText[commit.sync], ...branches].join(' · '), el('span', 'size')),
			...commit.copy ? [el('div', 'facts', `A copy of your ${commit.copy.slice(0, 7)}`)] : [],
			...commit.hidden ? [el('div', 'facts', 'Merges a branch that nothing here grew from, so it is hidden')] : [],
			el('div', 'facts hash', commit.hash),
		);
		card.hidden = false;
		this.shown = { hash: commit.hash, row };
		this.showSize();
		this.place();
		card.scrollTop = 0;
		clearTimeout(this.countTimer);
		if (this.asked.has(commit.hash)) return;
		this.countTimer = window.setTimeout(() => {
			this.asked.add(commit.hash);
			this.count(commit.hash);
		}, COUNT_DELAY);
	}

	counted(hash: string, size: Size): void {
		this.sizes.set(hash, size);
		if (hash !== this.shown?.hash) return;
		this.showSize();
		// It can take another line now.
		this.place();
	}

	private showSize(): void {
		const size = this.sizes.get(this.shown!.hash);
		if (!size) return;
		const { files, added, deleted } = size;
		this.card.querySelector('.size')!.replaceChildren(
			' · ',
			el('span', 'counts', `${files.toLocaleString()} ${files === 1 ? 'file' : 'files'}`,
				...added ? [' ', el('span', 'added', `+${added.toLocaleString()}`)] : [],
				...deleted ? [' ', el('span', 'deleted', `−${deleted.toLocaleString()}`)] : []),
		);
	}

	private place(): void {
		if (!this.shown) return;
		const { card, shown: { row } } = this;
		card.classList.remove('long');
		card.style.maxHeight = '';
		// Below the row if it fits, else on the side with more room. Never over the row itself.
		const at = row.getBoundingClientRect();
		const below = window.innerHeight - at.bottom - 4;
		const above = at.top - 4;
		const height = card.offsetHeight;
		const under = height <= below || below >= above;
		const room = under ? below : above;
		card.classList.toggle('long', height > room);
		card.style.maxHeight = `${room}px`;
		card.style.top = under ? `${at.bottom}px` : `${at.top - Math.min(height, room)}px`;
		const graphWidth = parseFloat(getComputedStyle(row).paddingLeft);
		card.style.left = `${Math.max(4, Math.min(graphWidth, window.innerWidth - card.offsetWidth - 4))}px`;
	}
}
