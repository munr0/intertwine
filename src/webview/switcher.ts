import type { Graph } from '../protocol.ts';
import { el } from './dom.ts';

/** Keys that change a closed `<select>` at once, on Windows and Linux. */
const browsing = /^(Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|.)$/;

/** The branch dropdown. Picking a branch checks it out. */
export class Switcher {
	private readonly select: HTMLSelectElement;
	private readonly pick: (branch: string, id: number) => void;
	/** The branch that is checked out, or on its way. */
	private actual = '';
	private key = '';
	/** Set while a key press, not a pick from the list, is about to change the value. */
	private byKey = false;
	/** The last switch that was asked for. IDs keep growing, even when the page is made anew. */
	private asked = 0;

	constructor(select: HTMLSelectElement, pick: (branch: string, id: number) => void) {
		this.select = select;
		this.pick = pick;
		// Arrow keys on a closed dropdown would check out every branch on the way. They only browse; Enter picks.
		select.addEventListener('keydown', event => {
			const opens = event.key === ' ' || event.altKey || event.key === 'F4';
			this.byKey = !opens && !event.ctrlKey && !event.metaKey && browsing.test(event.key);
			if (event.key === 'Enter' && select.value !== this.actual) {
				event.preventDefault();
				this.commit();
			} else if (event.key === 'Escape') {
				select.value = this.actual;
			}
		});
		select.addEventListener('pointerdown', () => { this.byKey = false; });
		select.addEventListener('change', () => {
			if (!this.byKey) this.commit();
		});
		select.addEventListener('blur', () => { select.value = this.actual; });
	}

	update({ head, locals, operation, onBranch }: Graph, answered = 0): void {
		const { select } = this;
		const detached = onBranch ? `${onBranch} (${operation === 'bisect' ? 'bisecting' : 'rebasing'})` : `detached @ ${head.hash.slice(0, 7)}`;
		const options = [
			...head.branch ? [] : [{ value: '', text: detached, disabled: false }],
			...locals.map(({ name, worktree }) => ({ value: name, text: worktree ? `${name} (in ${worktree})` : name, disabled: !!worktree })),
		];
		// Rebuilding the list would close it under the pointer, so only do it when it is out of date.
		const key = JSON.stringify(options);
		if (key !== this.key) {
			this.key = key;
			select.replaceChildren(...options.map(({ value, text, disabled }) => {
				const option = el('option', '', text) as HTMLOptionElement;
				option.value = value;
				option.disabled = disabled;
				return option;
			}));
		}
		// A graph from before the last pick says nothing about it.
		if (answered >= this.asked) this.actual = head.branch ?? '';
		select.value = this.actual;
		select.disabled = !!operation;
		select.title = operation ? `Finish or abort the ${operation} to switch branches` : 'Switch branch';
	}

	private commit(): void {
		const { value } = this.select;
		// The empty one is where HEAD already is.
		if (!value || value === this.actual) return;
		// Until the answer comes, so that changing your mind at once works too.
		this.actual = value;
		this.asked = Date.now();
		this.pick(value, this.asked);
	}
}
