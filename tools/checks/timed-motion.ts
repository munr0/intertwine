// The animations in a real window, in real time, after commands typed in the terminal.

import { assert, check } from '../check.ts';
import { git, pushFromTeammate } from '../repo.ts';
import { openUi, runUi } from '../ui.ts';

const { dir, remote, graph, window } = await openUi('rebase', { terminal: true });

interface Frame { time: number; dots: Record<string, { y: number; scale: number; gap: number }> }

/** Records every frame that the window draws, from now until it has been still for a while after moving. */
async function record(act: () => Promise<void>): Promise<Frame[]> {
	const frames = graph.evaluate(() => new Promise<Frame[]>((resolve, reject) => {
		const frames: Frame[] = [];
		const start = performance.now();
		let moved = 0;
		const next = () => {
			const moving = !!document.querySelector('.moving');
			if (moving) moved = performance.now();
			if (moving || moved) {
				frames.push({
					time: performance.now(),
					dots: Object.fromEntries([...document.querySelectorAll<SVGGElement>('#dots > g')].map(group => {
						const [, y, scale] = /translate\(\S+ (\S+)\) scale\((\S+)\)/.exec(group.getAttribute('transform')!)!.map(Number);
						return [group.dataset.id!, { y, scale, gap: Number(group.querySelector('.face')!.getAttribute('stroke-dasharray')?.split(' ')[1] ?? 0) }];
					})),
				});
			}
			if (moved && performance.now() - moved > 100) resolve(frames);
			else if (performance.now() - start > 20_000) reject(new Error('nothing moved'));
			else requestAnimationFrame(next);
		};
		next();
	}));
	await act();
	return frames;
}

const between = (values: number[], low: number, high: number) => values.filter(value => value > low && value < high).length;

/** Enough frames, spread over a time that the eye can follow. */
function assertPlayed(frames: Frame[], values: number[], low: number, high: number, what: string): void {
	const steps = between(values, low, high);
	assert(steps >= 8, `${what} took only ${steps} steps: ${values.map(value => value.toFixed(1)).join(' ')}`);
	const time = frames.at(-1)!.time - frames[0].time;
	assert(time > 300 && time < 1500, `it took ${Math.round(time)} ms`);
}

check('commit, push and fetch are animated in a real window', async () => {
	let frames = await record(() => window.type('git commit -q --allow-empty -m "Real one"'));
	let hash = git(dir, 'rev-parse', 'HEAD');
	assertPlayed(frames, frames.map(frame => frame.dots[hash]?.scale ?? 0), 0.02, 0.98, 'growing in');

	frames = await record(() => window.type('git push -q origin search'));
	assertPlayed(frames, frames.map(frame => frame.dots[hash].gap), 0.02, 2.78, 'becoming solid');
	const ys = Object.keys(frames[0].dots).map(id => new Set(frames.map(frame => frame.dots[id].y)).size);
	assert(ys.every(size => size === 1), 'a push must not move anything');

	hash = pushFromTeammate(remote!, 'search', 'From Sam');
	frames = await record(() => window.type('git fetch -q'));
	assertPlayed(frames, frames.map(frame => frame.dots[hash]?.scale ?? 0), 0.02, 0.98, 'the fetched commit');
});

await runUi();
