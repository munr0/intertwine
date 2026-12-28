// Makes the pictures for the README, from the real extension in a real window: node tools/record.ts
// With `demo` after it, only the GIF.
// Needs ffmpeg on the PATH for the GIF.

import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Locator, Page } from 'playwright';
import { git, pushFromTeammate, removeTemp } from './repo.ts';
import type { ScenarioName } from './scenarios.ts';
import { openUi, showsSubject, sideBarIcon, type Ui } from './ui.ts';
import { project } from './vscode.ts';

const media = join(project, 'media');
/** Single frames, because a video's compression makes still parts flicker, and a GIF would have to store that. */
const film = join(project, '.tmp', 'film');
rmSync(film, { recursive: true, force: true });
for (const folder of [media, film]) mkdirSync(folder, { recursive: true });

/** Opens a scenario with the graph and a terminal showing, and a short prompt that says nothing about this computer. */
async function openTidy(name: ScenarioName, size: { width: number; height: number }, settings: Record<string, unknown> = {}): Promise<Ui> {
	const ui = await openUi(name, { size, terminal: true, settings: { 'workbench.sash.hoverDelay': 60_000, 'workbench.secondarySideBar.defaultVisibility': 'hidden', ...settings } });
	const { window } = ui;
	// VS Code opens a terminal by itself, sometimes just after one was asked for. Two would show a list of them.
	if (await window.page.locator('.terminal-tabs-entry').count() > 1) {
		await window.close();
		removeTemp(ui.root);
		return openTidy(name, size, settings);
	}
	// It says "Extension Development Host", which nobody who installs the extension will see.
	await window.page.locator('.window-title').evaluate(element => { element.style.visibility = 'hidden'; });
	await window.type(process.platform === 'win32' ? "$Global:__VSCodeState.OriginalPrompt = { '> ' }" : "PS1='> '");
	await window.type('clear');
	// Room for whole branch names. The edge of the side bar is what drags it.
	const { x, width } = (await window.page.locator('.part.sidebar').boundingBox())!;
	await window.page.mouse.move(x + width, 200);
	await window.page.mouse.down();
	await window.page.mouse.move(x + width + 20, 200, { steps: 3 });
	await window.page.mouse.move(size.width * 0.42, 200, { steps: 8 });
	await window.page.mouse.up();
	// The pointer is still where it clicked, and would leave a tooltip in the picture.
	await window.leaveGraph();
	await window.page.mouse.move(5, 5);
	await window.focusTerminal();
	return ui;
}

/** Types like a person, so there is time to look. */
async function type(page: Page, text: string, pause: number): Promise<void> {
	await page.locator('.terminal-wrapper.active .xterm-helper-textarea').first().focus();
	await page.keyboard.type(text, { delay: 30 });
	await sleep(250);
	await page.keyboard.press('Enter');
	await sleep(pause);
}

if (process.argv[2] !== 'demo') {
	const team = await openTidy('team', { width: 1200, height: 560 });
	await team.window.page.keyboard.press('Control+Alt+G');
	await sleep(1500);
	await type(team.window.page, 'git status', 800);
	await team.window.screenshot(join(media, 'focus-mode.png'));
	await team.window.close();
	removeTemp(team.root);
}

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

/** Presses the shortcut, and shows its keys first, for as long as it takes to read them. */
async function toggleFocusMode(page: Page): Promise<void> {
	await page.evaluate(() => {
		const keys = document.createElement('div');
		keys.id = 'keys';
		Object.assign(keys.style, { position: 'fixed', left: '71%', bottom: '52px', transform: 'translateX(-50%)', zIndex: '999999', pointerEvents: 'none', display: 'flex', gap: '8px', padding: '10px 12px', borderRadius: '10px', background: '#000c' });
		for (const name of ['Ctrl', 'Alt', 'G']) {
			const key = document.createElement('div');
			key.textContent = name;
			Object.assign(key.style, { font: '600 20px "Segoe WPC", "Segoe UI", sans-serif', color: '#fff', padding: '4px 12px', borderRadius: '6px', border: '1px solid #888', borderBottomWidth: '3px', background: '#333' });
			keys.append(key);
		}
		document.body.append(keys);
	});
	await sleep(700);
	await page.keyboard.press('Control+Alt+G');
	await sleep(400);
	await page.evaluate(() => { document.getElementById('keys')!.remove(); });
}

const size = { width: 1000, height: 480 };
// Little of trunk, to have room for larger text.
const { window, window: { page }, root, dir, remote } = await openTidy('demo', size, { 'intertwine.trunkContext': 3, 'editor.minimap.enabled': false });
// An everyday window, with code open and no terminal. The one made ready above stays, out of sight.
await sideBarIcon(page, 'Explorer').click();
await page.locator('.explorer-folders-view .monaco-list-row', { hasText: 'src' }).first().click();
await page.locator('.explorer-folders-view .monaco-list-row', { hasText: 'router.ts' }).dblclick();
await page.locator('.part.editor .view-line', { hasText: 'Handler' }).first().click();
await page.keyboard.press('Control+J');
await page.mouse.move(5, 5);
const pointer = new Pointer(page);
await pointer.show(size.width * 0.72, size.height * 0.75);
await sleep(1500);
const times: number[] = [];
/** How wide a frame is, in the units of `size`. Its number of pixels also depends on the display. */
const widths: number[] = [];
const nameOf = (i: number) => `${String(i).padStart(5, '0')}.jpg`;
// Not Playwright's own recorder: on a scaled display the page can be 1000.00006 pixels wide, and it drops every such frame.
const recorder = await page.context().newCDPSession(page);
recorder.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
	writeFileSync(join(film, nameOf(times.length)), data, 'base64');
	times.push(metadata.timestamp!);
	widths.push(metadata.deviceWidth);
	// The last ones can come while the window closes.
	recorder.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined);
});
await recorder.send('Page.startScreencast', { format: 'jpeg', quality: 100 });
try {
	await sleep(600);
	await toggleFocusMode(page);
	// Only now, because the graph is a new page each time it opens.
	const graph = await window.graph();
	const teammate = graph.locator('.row:not(.leaving)', { hasText: 'Test empty password' }).first();
	await sleep(300);
	await pick(page, pointer, graph.locator('#branch'), 'login');
	await showsSubject(graph, 'Remember me checkbox');
	await sleep(500);
	// Only now, or the switch would have to carry it along.
	writeFileSync(join(dir, 'src', 'remember.ts'), 'export const remember = (days = 14) => days * 86_400;\n');
	await pointer.to(page.locator('.terminal-wrapper.active'), 260, 600);
	await type(page, 'git commit -qam "Forget after two weeks"', 1000);
	await type(page, 'git push -q', 1000);
	// A teammate pushes, and the background fetch brings it in. That runs every few minutes, so this one is given a hand.
	pushFromTeammate(remote!, 'sam/login-tests', 'Test empty password');
	git(dir, 'fetch', '-q');
	await showsSubject(graph, 'Test empty password');
	await sleep(1000);
	await type(page, 'git rebase -q origin/main', 2300);
	// Still on the old version.
	await pointer.to(teammate, 230, 600);
	await teammate.hover();
	await sleep(1200);
	await toggleFocusMode(page);
	await sleep(500);
} finally {
	await recorder.send('Page.stopScreencast');
}
await window.close();
removeTemp(root);

// A frame only comes when something has changed, so each says how long it stays. The last needs a line of its own after that.
writeFileSync(join(film, 'list.txt'), times.map((time, i) => `file '${nameOf(i)}'\nduration ${(times[i + 1] ?? time + 1.5) - time}\n`).join('') + `file '${nameOf(times.length - 1)}'\n`);

function ffmpeg(...args: string[]): void {
	if (spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' }).status) throw new Error('ffmpeg could not make the GIF');
}
// Some frames show the whole window, larger than the page, which is then in the top left corner.
const pixels = spawnSync('ffprobe', ['-v', 'error', '-f', 'concat', '-show_entries', 'frame=width', '-of', 'csv=p=0', join(film, 'list.txt')], { encoding: 'utf8' }).stdout.trim().split(/\s+/);
const crop = [...new Map(widths.map((width, i) => [pixels[i], width]))].reduce((rest, [pixels, width]) => `if(eq(iw,${pixels}),iw/${width},${rest})`, '1');
// In a step of its own, because the colors have to be picked for all frames together.
const steady = join(film, 'steady.mkv');
ffmpeg('-f', 'concat', '-i', join(film, 'list.txt'), '-vf', `crop='${size.width}*${crop}':'${size.height}*${crop}':0:0,scale=${size.width}:${size.height}:flags=lanczos,format=gbrp`, '-c:v', 'ffv1', '-fps_mode', 'passthrough', steady);
ffmpeg('-i', steady, '-vf', 'fps=25,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle', join(media, 'demo.gif'));
process.exit();
