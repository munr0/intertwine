// Makes the pictures for the README, from the real extension in a real window: node tools/record.ts
// Needs ffmpeg on the PATH for the GIF.

import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Page } from 'playwright';
import { removeTemp } from './repo.ts';
import type { ScenarioName } from './scenarios.ts';
import { openUi, type Ui } from './ui.ts';
import { project } from './vscode.ts';

const media = join(project, 'media');
const video = join(project, '.tmp', 'demo.webm');
mkdirSync(media, { recursive: true });

/** Opens a scenario in focus mode, with a short prompt that says nothing about this computer. */
async function openFocused(name: ScenarioName, size: { width: number; height: number }): Promise<Ui> {
	const ui = await openUi(name, { size, terminal: true, settings: { 'window.title': 'Intertwine' } });
	const { window } = ui;
	// VS Code opens a terminal by itself, sometimes just after one was asked for. Two would show a list of them.
	if (await window.page.locator('.terminal-tabs-entry').count() > 1) {
		await window.close();
		removeTemp(ui.root);
		return openFocused(name, size);
	}
	await window.type(process.platform === 'win32' ? "$Global:__VSCodeState.OriginalPrompt = { '> ' }" : "PS1='> '");
	await window.type('clear');
	await window.command('Intertwine: Toggle Focus Mode');
	// The pointer is still where it clicked, and would leave a tooltip in the picture.
	await window.leaveGraph();
	await window.page.mouse.move(5, 5);
	await sleep(1500);
	return ui;
}

/** Types like a person, so there is time to look. */
async function type(page: Page, text: string, pause = 1500): Promise<void> {
	await page.locator('.terminal-wrapper.active .xterm-helper-textarea').first().focus();
	await page.keyboard.type(text, { delay: 35 });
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

const { window, window: { page }, root } = await openFocused('rebase', { width: 1160, height: 420 });
await window.focusTerminal();
await page.screencast.start({ path: video, size: { width: 1160, height: 420 }, fps: 30 });
try {
	await sleep(700);
	await type(page, 'git commit --allow-empty -m "Rank by date"', 1700);
	await type(page, 'git push -q', 1900);
	await type(page, 'git rebase origin/main', 2600);
} finally {
	await page.screencast.stop();
}
await window.close();
removeTemp(root);

const { status } = spawnSync('ffmpeg', [
	'-y', '-loglevel', 'error', '-i', video, '-vf', 'fps=20,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle', join(media, 'demo.gif'),
], { stdio: 'inherit' });
if (status) throw new Error('ffmpeg could not make the GIF');
process.exit();
