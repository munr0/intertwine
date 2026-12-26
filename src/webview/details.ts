import type { Commit, Graph } from '../protocol.ts';
import { el } from './dom.ts';
import { syncText } from './scene.ts';

const DELAY = 300;

/**
 * The card with a commit's details. It never takes the pointer, so it can't get in the way of the rows below,
 * and it never outlives the pointer or the focus that opened it.
 */
export class Details {
	private readonly card: HTMLElement;
	private timer = 0;
	/** Puts the card beside its row again. Only set when the keyboard opened it. */
	private follow?: () => void;

	constructor(card: HTMLElement, scroll: HTMLElement) {
		this.card = card;
		// The arrow keys scroll too, to reach the row whose details they show.
		scroll.addEventListener('scroll', () => this.follow ? this.follow() : this.hide(), { passive: true });
		// The wheel first reads a card that is too long to show at once, and only then moves the graph.
		scroll.addEventListener('wheel', event => {
			if (this.scroll(event.deltaY)) event.preventDefault();
			else this.follow = undefined;
		}, { passive: false });
		window.addEventListener('blur', () => this.hide());
		document.documentElement.addEventListener('pointerleave', () => this.leave());
	}

	show(commit: Commit, graph: Graph, row: HTMLElement, how: 'pointer' | 'keyboard'): void {
		clearTimeout(this.timer);
		this.follow = how === 'keyboard' ? () => this.place(row) : undefined;
		// Quick to follow the pointer once open, but it doesn't flash up in passing.
		this.timer = window.setTimeout(() => this.open(commit, graph, row), this.card.hidden && how === 'pointer' ? DELAY : 0);
	}

	/** The pointer has left a row. That is no reason to close what the keyboard opened. */
	leave(): void {
		if (!this.follow) this.hide();
	}

	hide(): void {
		clearTimeout(this.timer);
		this.follow = undefined;
		this.card.hidden = true;
	}

	/** Scrolls a card that doesn't fit. `false` when there is nothing left to scroll that way. */
	scroll(by: number): boolean {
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
			// The keys only get here when the graph has the focus.
			el('div', 'read-on', this.follow ? 'Press Shift+↓ to read on' : 'Scroll to read on'),
			el('div', 'facts', `${commit.author} <${commit.email}>, ${date}`),
			el('div', 'facts', [syncText[commit.sync], ...branches].join(' · ')),
			...commit.copy ? [el('div', 'facts', `A copy of your ${commit.copy.slice(0, 7)}`)] : [],
			...commit.hidden ? [el('div', 'facts', 'Merges a branch that nothing here grew from, so it is hidden')] : [],
			el('div', 'facts hash', commit.hash),
		);
		card.hidden = false;
		this.place(row);
		card.scrollTop = 0;
	}

	private place(row: HTMLElement): void {
		const { card } = this;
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
