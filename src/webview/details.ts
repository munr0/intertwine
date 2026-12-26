import type { Commit, Graph } from '../protocol.ts';
import { el } from './dom.ts';
import { syncText } from './scene.ts';

const DELAY = 300;

/** The card with a commit's details. It never outlives the pointer or the focus that opened it. */
export class Details {
	private readonly card: HTMLElement;
	private timer = 0;

	constructor(card: HTMLElement, scroll: HTMLElement) {
		this.card = card;
		card.addEventListener('pointerleave', () => this.hide());
		scroll.addEventListener('scroll', () => this.hide(), { passive: true });
		window.addEventListener('blur', () => this.hide());
		document.documentElement.addEventListener('pointerleave', () => this.hide());
	}

	show(commit: Commit, graph: Graph, row: HTMLElement, how: 'pointer' | 'keyboard'): void {
		clearTimeout(this.timer);
		// Quick to follow the pointer once open, but it doesn't flash up in passing.
		this.timer = window.setTimeout(() => this.open(commit, graph, row), this.card.hidden && how === 'pointer' ? DELAY : 0);
	}

	hide(): void {
		clearTimeout(this.timer);
		// Lets the pointer move from the row into a card that needs scrolling.
		this.timer = window.setTimeout(() => {
			if (!this.card.matches('.long:hover')) this.close();
		}, this.card.matches('.long') ? 60 : 0);
		if (!this.card.matches('.long')) this.close();
	}

	close(): void {
		clearTimeout(this.timer);
		this.card.hidden = true;
	}

	private open(commit: Commit, graph: Graph, row: HTMLElement): void {
		if (!row.isConnected) return;
		const { card } = this;
		const branches = graph.branches.filter(branch => branch.hash === commit.hash).map(branch => branch.name);
		const date = new Date(commit.date * 1000);
		card.replaceChildren(
			el('div', 'message', commit.message || '(no message)'),
			el('dl', '',
				el('dt', '', 'Commit'), el('dd', 'hash', commit.hash),
				el('dt', '', 'Author'), el('dd', '', `${commit.author} <${commit.email}>`),
				el('dt', '', 'Date'), el('dd', '', date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })),
				...branches.length ? [el('dt', '', branches.length > 1 ? 'Branches' : 'Branch'), el('dd', '', branches.join(', '))] : [],
				el('dt', '', 'State'), el('dd', '', syncText[commit.sync]),
				...commit.hidden ? [el('dt', '', 'Merged'), el('dd', '', 'A branch that nothing here grew from, so it is hidden')] : [],
			),
		);
		card.hidden = false;
		card.classList.remove('long');
		card.style.maxHeight = '';
		// Below the row if it fits, else on the side with more room. Never over the row itself.
		const at = row.getBoundingClientRect();
		const below = window.innerHeight - at.bottom - 4;
		const above = at.top - 4;
		const height = card.offsetHeight;
		const under = height <= below || below >= above;
		const room = under ? below : above;
		card.style.maxHeight = `${room}px`;
		card.style.top = under ? `${at.bottom}px` : `${at.top - Math.min(height, room)}px`;
		const graphWidth = parseFloat(getComputedStyle(row).paddingLeft);
		card.style.left = `${Math.max(4, Math.min(graphWidth, window.innerWidth - card.offsetWidth - 4))}px`;
		// Only a card that needs scrolling takes the pointer. Others let it through to the rows below.
		card.classList.toggle('long', height > room);
	}
}
