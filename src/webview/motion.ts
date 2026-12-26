// Moves numbers from where they are to where they should be, all along the same curve.

import { easeCubicInOut, easeCubicOut } from 'd3-ease';
import { timer, type Timer } from 'd3-timer';

export const DURATION = 420;

type Values = Record<string, number>;

/** A set of numbers that are on their way somewhere. */
export class Moving<T extends Values> {
	readonly now: T;
	private from: T;
	private to: T;

	constructor(start: T) {
		this.now = { ...start };
		this.from = { ...start };
		this.to = { ...start };
	}

	/** Heads for new values from wherever it is, even half way through an earlier move. */
	aim(to: Partial<T>): void {
		this.from = { ...this.now };
		this.to = { ...this.now, ...to };
	}

	get still(): boolean {
		return Object.keys(this.to).every(key => this.now[key] === this.to[key]);
	}

	step(progress: number): void {
		for (const key in this.to) {
			const name = key as keyof T;
			this.now[name] = (progress === 1 ? this.to[name] : this.from[name] + (this.to[name] - this.from[name]) * progress) as T[keyof T];
		}
	}
}

/** Runs one animation at a time. Starting another takes over from the last. */
export class Clock {
	private running?: Timer;

	/** Calls `frame` with the progress from 0 to 1. With reduced motion, only once, at the end. */
	start(frame: (progress: number) => void, instant = false): void {
		// Something that is already moving shouldn't slow down first.
		const ease = this.running ? easeCubicOut : easeCubicInOut;
		this.stop();
		if (instant || document.body.classList.contains('vscode-reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches) {
			frame(1);
			return;
		}
		frame(0);
		this.running = timer(elapsed => {
			const done = elapsed >= DURATION;
			if (done) this.stop();
			frame(done ? 1 : ease(elapsed / DURATION));
		});
	}

	stop(): void {
		this.running?.stop();
		this.running = undefined;
	}
}
