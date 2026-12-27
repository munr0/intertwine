// Makes the pictures for the README, from the real extension in a real window: node tools/record.ts
// Needs ffmpeg on the PATH for the GIF.

import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Locator, Page } from 'playwright';
import { git, pushFromTeammate, removeTemp } from './repo.ts';
import type { ScenarioName } from './scenarios.ts';
import { openUi, type Ui } from './ui.ts';
import { project, until } from './vscode.ts';

const media = join(project, 'media');
/** Single frames, because a video's compression makes still parts flicker, and a GIF would have to store that. */
const film = join(project, '.tmp', 'film');
rmSync(film, { recursive: true, force: true });
for (const folder of [media, film]) mkdirSync(folder, { recursive: true });

/** Opens a scenario in focus mode, with a short prompt that says nothing about this computer. */
async function openFocused(name: ScenarioName, size: { width: number; height: number }): Promise<Ui> {
	const ui = await openUi(name, { size, terminal: true, settings: { 'window.title': 'Intertwine', 'workbench.sash.hoverDelay': 60_000 } });
	const { window } = ui;
	// VS Code opens a terminal by itself, sometimes just after one was asked for. Two would show a list of them.
	if (await window.page.locator('.terminal-tabs-entry').count() > 1) {
		await window.close();
		removeTemp(ui.root);
		return openFocused(name, size);
	}
	await window.type(process.platform === 'win32' ? "$Global:__VSCodeState.OriginalPrompt = { '> ' }" : "PS1='> '");
	await window.type('clear');
	// Room for whole branch names. The edge of the side bar is what drags it.
	const { x, width } = (await window.page.locator('.part.sidebar').boundingBox())!;
	await window.page.mouse.move(x + width, 200);
	await window.page.mouse.down();
	await window.page.mouse.move(x + width + 20, 200, { steps: 3 });
	await window.page.mouse.move(size.width * 0.42, 200, { steps: 8 });
	await window.page.mouse.up();
	await window.focusTerminal();
	await window.page.keyboard.press('Control+Alt+G');
	// The pointer is still where it clicked, and would leave a tooltip in the picture.
	await window.leaveGraph();
	await window.page.mouse.move(5, 5);
	await sleep(1500);
	return ui;
}

/** Types like a person, so there is time to look. */
async function type(page: Page, text: string, pause = 1500): Promise<void> {
	await page.locator('.terminal-wrapper.active .xterm-helper-textarea').first().focus();
	await page.keyboard.type(text, { delay: 30 });
	await sleep(250);
	await page.keyboard.press('Enter');
	await sleep(pause);
}

const team = await openFocused('team', { width: 1200, height: 560 });
await team.window.focusTerminal();
await type(team.window.page, 'git status', 800);
await team.window.screenshot(join(media, 'focus-mode.png'));
await team.window.close();
removeTemp(team.root);

/** A recording has no pointer of its own, so this draws one. */
class Pointer {
	private readonly page: Page;
	private at = { x: 0, y: 0 };

	constructor(page: Page) {
		this.page = page;
	}

	async show(x: number, y: number): Promise<void> {
		this.at = { x, y };
		await this.page.evaluate(([x, y]) => {
			const make = (name: string, attributes: Record<string, string>) => {
				const element = document.createElementNS('http://www.w3.org/2000/svg', name);
				for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
				return element;
			};
			const arrow = make('svg', { id: 'pointer', width: '20', height: '26', viewBox: '0 0 20 26' });
			arrow.append(make('path', { d: 'M2 2v18l4.6-4.2 3 6.8 3.2-1.4-3-6.6H16z', fill: '#fff', stroke: '#000', 'stroke-width': '1.4', 'stroke-linejoin': 'round' }));
			Object.assign(arrow.style, { position: 'fixed', left: '-2px', top: '-2px', zIndex: '1000000', pointerEvents: 'none', transform: `translate(${x}px, ${y}px)` });
			document.body.append(arrow);
		}, [x, y]);
	}

	/**
	 * Glides there like a hand would, slower at both ends. The real one stays behind: whatever it crosses would never
	 * hear that it left again, and keep a tooltip open.
	 */
	async to(target: Locator, dx: number, time = 750): Promise<void> {
		const box = (await target.boundingBox())!;
		const [from, to] = [this.at, { x: box.x + dx, y: box.y + box.height / 2 }];
		const start = Date.now();
		for (let t = 0; t < 1;) {
			t = Math.min(1, (Date.now() - start) / time);
			const eased = t * t * (3 - 2 * t);
			this.at = { x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased };
			await this.page.evaluate(({ x, y }) => { document.getElementById('pointer')!.style.transform = `translate(${x}px, ${y}px)`; }, this.at);
			await sleep(12);
		}
	}
}

/**
 * Picks a branch in the dropdown. The system draws the open list, outside the page, so a recording never has it.
 * This draws one with the same entries, and the real dropdown does the switch.
 */
async function pick(page: Page, pointer: Pointer, dropdown: Locator, branch: string): Promise<void> {
	await pointer.to(dropdown, 40, 700);
	await sleep(200);
	const box = (await dropdown.boundingBox())!;
	const names = await dropdown.locator('option').allInnerTexts();
	const current = await dropdown.inputValue();
	await page.evaluate(({ box, names, current }) => {
		const list = document.createElement('div');
		list.id = 'list';
		Object.assign(list.style, {
			position: 'fixed', left: `${box.x}px`, top: `${box.y + box.height + 1}px`, minWidth: `${box.width}px`, boxSizing: 'border-box', zIndex: '999999',
			font: '13px "Segoe WPC", "Segoe UI", sans-serif', color: 'var(--vscode-dropdown-foreground)', background: 'var(--vscode-dropdown-background)',
			border: '1px solid var(--vscode-dropdown-border)', borderRadius: '4px', overflow: 'hidden', boxShadow: '0 2px 8px #0008',
		});
		for (const name of names) {
			const entry = document.createElement('div');
			entry.textContent = name;
			entry.style.padding = '2px 8px';
			if (name === current) entry.style.background = 'var(--vscode-list-activeSelectionBackground)';
			list.append(entry);
		}
		document.querySelector('.monaco-workbench')!.append(list);
	}, { box, names, current });
	await sleep(450);
	const entry = page.locator('#list > div').getByText(branch, { exact: true });
	await pointer.to(entry, 36, 350);
	await entry.evaluate(element => {
		for (const other of element.parentElement!.children) (other as HTMLElement).style.background = '';
		element.style.background = 'var(--vscode-list-activeSelectionBackground)';
	});
	await sleep(350);
	await page.evaluate(() => { document.getElementById('list')!.remove(); });
	await dropdown.selectOption(branch);
}

const size = { width: 1160, height: 520 };
const { window, window: { page }, root, dir, remote } = await openFocused('demo', size);
const graph = await window.graph();
const row = (subject: string) => graph.locator('.row:not(.leaving)', { hasText: subject }).first();
await window.focusTerminal();
const pointer = new Pointer(page);
await pointer.show(size.width * 0.72, size.height * 0.75);
await sleep(500);
const times: number[] = [];
const nameOf = (i: number) => `${String(i).padStart(5, '0')}.jpg`;
await page.screencast.start({
	size, quality: 100, fps: 50,
	onFrame({ data, timestamp }) {
		writeFileSync(join(film, nameOf(times.length)), data);
		times.push(timestamp);
	},
});
try {
	await sleep(1000);
	await pick(page, pointer, graph.locator('#branch'), 'login');
	await until('the other branch', () => row('Remember me checkbox').count());
	await sleep(800);
	// Only now, or the switch would have to carry it along.
	writeFileSync(join(dir, 'src', 'remember.ts'), 'export const remember = (days = 14) => days * 86_400;\n');
	await pointer.to(page.locator('.terminal-wrapper.active'), 260, 600);
	await type(page, 'git commit -qam "Forget after two weeks"', 1300);
	// A teammate pushes, and the background fetch brings it in. That runs every few minutes, so this one is given a hand.
	pushFromTeammate(remote!, 'sam/login-tests', 'Test empty password');
	git(dir, 'fetch', '-q');
	await until('the new commit', () => row('Test empty password').count());
	await sleep(1400);
	await type(page, 'git rebase -q origin/main', 2400);
	await type(page, 'git push -q --force-with-lease', 1700);
	await pointer.to(row('Validate email'), 230);
	await row('Validate email').hover();
	await sleep(1600);
	await row('Validate email').click();
	await page.locator('.multiDiffEntry').first().waitFor();
	await sleep(900);
	// Out of the way of the code, and of the graph.
	await pointer.to(page.locator('.terminal-wrapper.active'), 260, 600);
	await sleep(300);
} finally {
	await page.screencast.stop();
}
await window.close();
removeTemp(root);

// A frame only comes when something has changed, so each says how long it stays. The last needs a line of its own after that.
writeFileSync(join(film, 'list.txt'), times.map((time, i) => `file '${nameOf(i)}'\nduration ${((times[i + 1] ?? time + 1500) - time) / 1000}\n`).join('') + `file '${nameOf(times.length - 1)}'\n`);
const { status } = spawnSync('ffmpeg', [
	'-y', '-loglevel', 'error', '-f', 'concat', '-i', join(film, 'list.txt'), '-vf', 'fps=25,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle', join(media, 'demo.gif'),
], { stdio: 'inherit' });
if (status) throw new Error('ffmpeg could not make the GIF');
process.exit();
