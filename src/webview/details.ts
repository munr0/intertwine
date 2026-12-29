import type { Commit, Graph, Size } from '../protocol.ts';
import { el, icon } from './dom.ts';
import { syncText } from './scene.ts';

const DELAY = 300;
/** So that holding an arrow key down doesn't count every commit on the way. */
const COUNT_DELAY = 100;

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const CLOCK = 'M3.2 5.2A5.5 5.5 0 1 1 2.5 8M2.5 2.5v3h3M8 5v3.2l2 1.3';
const COMMIT = 'M8 1.5v4M8 10.5v4M10.5 8a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0';

const units = [['year', 31_557_600], ['month', 2_629_800], ['week', 604_800], ['day', 86_400], ['hour', 3600], ['minute', 60]] as const;

/** Such as `3 days ago`. */
function ago(seconds: number): string {
	const passed = seconds - Date.now() / 1000;
	const [unit, length] = units.find(([, length]) => Math.abs(passed) >= length) ?? ['second', 1];
	return relative.format(Math.trunc(passed / length), unit);
}

/** Marks what is between backticks as code, as VS Code does in its own hover. */
function withCode(text: string): (string | Node)[] {
	return text.split(/`([^`\n]+)`/).map((part, i) => i % 2 ? el('code', '', part) : part);
}

/** Such as `3 files changed`. */
const counted = (count: number, one: string, many: string) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/**
 * The card with a commit's details, laid out like the hover of VS Code's own graph. It never takes the pointer, so it can't get in the way of the rows below,
 * and it never outlives the pointer or the focus that opened it.
 */
export class Details {
	private readonly card: HTMLElement;
	private readonly count: (hash: string) => void;
	private timer = 0;
	private countTimer = 0;
	/** Commits never change, so each is counted once. */
	private readonly asked = new Set<string>();
	/** `undefined` when it can't be counted. */
	private readonly sizes = new Map<string, Size | undefined>();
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
		const date = new Date(commit.date * 1000).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' });
		card.replaceChildren(
			el('div', 'facts', el('b', '', commit.author), ', ', icon(CLOCK), ` ${ago(commit.date)} (${date})`),
			// A small gap instead of an empty line, so that more of the message fits.
			el('div', 'message', ...(commit.message || '(no message)').split(/\n{2,}/).map(part => el('div', 'paragraph', ...withCode(part)))),
			el('div', 'read-on', 'Scroll to read on'),
			// Its line is there from the start, so nothing moves when the answer comes.
			el('div', 'facts size', '…'),
			el('div', 'facts foot',
				el('span', 'hash', icon(COMMIT), commit.hash.slice(0, 7)),
				[' | ' + syncText[commit.sync], ...branches].join(' · '),
				...commit.copy ? [` · A copy of your ${commit.copy.slice(0, 7)}`] : [],
				...commit.hidden ? [' · Merges a branch that nothing here grew from, so it is hidden'] : [],
			),
		);
		card.hidden = false;
		card.dataset.hash = commit.hash;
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

	counted(hash: string, size: Size | undefined): void {
		this.sizes.set(hash, size);
		if (hash !== this.shown?.hash) return;
		this.showSize();
		// It can take another line now.
		this.place();
	}

	private showSize(): void {
		const { hash } = this.shown!;
		if (!this.sizes.has(hash)) return;
		const line = this.card.querySelector<HTMLElement>('.size')!;
		const size = this.sizes.get(hash);
		line.hidden = !size;
		if (!size) return;
		const { files, added, deleted } = size;
		line.replaceChildren(
			files ? `${counted(files, 'file', 'files')} changed` : 'No files changed',
			...added ? [', ', el('span', 'added', `${counted(added, 'insertion', 'insertions')}(+)`)] : [],
			...deleted ? [', ', el('span', 'deleted', `${counted(deleted, 'deletion', 'deletions')}(-)`)] : [],
		);
	}

	private place(): void {
		if (!this.shown) return;
		const { card, shown: { row } } = this;
		card.classList.remove('tight', 'long');
		card.style.maxHeight = '';
		// Where it was last would limit how wide it can get.
		card.style.left = '4px';
		// Below the row if it fits, else on the side with more room. Never over the row itself.
		const at = row.getBoundingClientRect();
		const below = window.innerHeight - at.bottom - 4;
		const above = at.top - 4;
		let height = card.offsetHeight;
		const under = height <= below || below >= above;
		const room = under ? below : above;
		if (height > room) {
			card.classList.add('tight');
			height = card.offsetHeight;
		}
		card.classList.toggle('long', height > room);
		card.style.maxHeight = `${room}px`;
		card.style.top = under ? `${at.bottom}px` : `${at.top - Math.min(height, room)}px`;
		const graphWidth = parseFloat(getComputedStyle(row).paddingLeft);
		card.style.left = `${Math.max(4, Math.min(graphWidth, window.innerWidth - card.offsetWidth - 4))}px`;
	}
}
