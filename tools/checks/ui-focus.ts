// Focus mode in a real window: every trigger, and what comes back.

import { assert, check, equal } from '../check.ts';
import { diffLoaded, keyboardIn, openUi, runUi, sideBarIcon, steady } from '../ui.ts';
import { until } from '../vscode.ts';

const { window, window: { page }, commits } = await openUi('team', { show: false });

/** `sideBar` and `panel` are the name of what they show, or empty when closed. */
interface Parts { sideBar: string; auxiliaryBar: boolean; panel: string; editor: boolean }

const parts = () => page.evaluate((): Parts => {
	const open = (part: string) => {
		const { width = 0, height = 0 } = document.querySelector(`.part.${part}`)?.getBoundingClientRect() ?? {};
		return width > 0 && height > 0;
	};
	const shown = (part: string, bar: string) => !open(part) ? '' : document.querySelector(`.part.${bar} .action-item.checked .action-label`)?.getAttribute('aria-label')?.replace(/ [(-].*/, '') ?? '?';
	return { sideBar: shown('sidebar', 'activitybar'), auxiliaryBar: open('auxiliarybar'), panel: shown('panel', 'panel'), editor: open('editor') };
});
const shows = (what: string, wanted: Partial<Parts>) => until(what, async () => {
	const now = await parts();
	return Object.entries(wanted).every(([part, value]) => now[part as keyof Parts] === value) || Promise.reject(new Error(JSON.stringify(now)));
});
const tabs = () => page.locator('.tabs-container .tab .label-name').allInnerTexts();
/**
 * Waits for the layout, the tabs and the focus to stay the same for half a second. While an editor is still opening or
 * closing, VS Code un-maximizes the panel by itself; no person presses a key that soon.
 */
function settled(): Promise<void> {
	return steady('the window to settle', async () => [await parts(), await tabs(), await page.title(), await page.evaluate(() => document.activeElement?.className)]);
}
/** The graph on the left, and the terminal over everything else. */
const inFocus = { sideBar: 'Intertwine', auxiliaryBar: false, panel: 'Terminal', editor: false };

/** An ordinary editor tab, which must survive everything. */
async function openFile(): Promise<void> {
	if ((await tabs()).includes('T1.txt')) return;
	await arrange({ sideBar: 'Explorer', panel: 'Terminal' });
	await page.locator('.explorer-folders-view .monaco-list-row', { hasText: 'T1.txt' }).first().dblclick();
	await until('an editor tab', async () => (await tabs()).includes('T1.txt'));
}

const commands: Record<string, string> = {
	Terminal: 'Terminal: Focus Terminal', Problems: 'Problems: Focus on Problems View', Output: 'Output: Focus on Output View', 'Debug Console': 'Debug Console: Focus on Debug Console View',
};
const toggles = { sideBar: 'View: Toggle Primary Side Bar Visibility', auxiliaryBar: 'View: Toggle Secondary Side Bar Visibility', panel: 'View: Toggle Panel Visibility' };

/** Opens or closes parts, the way a person would. */
async function arrange(wanted: Partial<Omit<Parts, 'editor'>>): Promise<void> {
	for (const [part, value] of Object.entries(wanted) as [keyof typeof toggles, string | boolean][]) {
		if ((await parts())[part] === value) continue;
		if (part === 'sideBar' && value) await sideBarIcon(page, String(value)).click();
		else await window.command(typeof value === 'string' && value ? commands[value] : toggles[part]);
		await shows(`${part}: ${value}`, { [part]: value });
	}
	await settled();
}

const presses = {
	keybinding: () => page.keyboard.press('Control+Alt+G'),
	'status bar': () => page.locator('.statusbar-item', { hasText: 'Graph' }).click(),
};
const typing = () => keyboardIn(page, '.terminal-wrapper');
/** On its text: the oldest version leaves a strip above that, where a click does nothing. */
async function clickTerminal(): Promise<void> {
	await page.locator('.terminal-wrapper.active .xterm-screen').click({ position: { x: 150, y: 20 } });
	await until('focus in the Terminal', typing);
}

const inFile = () => keyboardIn(page, '.part.editor');
/** By its button. In the oldest version, the palette can undo a maximized panel just by opening. */
async function maximize(): Promise<void> {
	await page.locator('.part.panel .title [aria-label^="Maximize Panel"]').click();
	await shows('the panel to be maximized', { editor: false });
	await settled();
}

// First, while the window has no terminal yet.
check('the status bar button closes a terminal that only focus mode has opened', async () => {
	await arrange({ sideBar: 'Explorer', auxiliaryBar: false, panel: '' });
	const thereAndBack = async (panel: string) => {
		await presses['status bar']();
		await shows('focus mode', inFocus);
		await until('focus in the Terminal', typing);
		await settled();
		await presses['status bar']();
		await shows(`the layout to come back, with the panel: ${panel}`, { sideBar: 'Explorer', panel, editor: true });
		await settled();
	};
	await thereAndBack('');
	// There is a terminal now, but nobody has used it.
	await thereAndBack('');
	await window.type('echo used');
	await settled();
	await thereAndBack('Terminal');
});

check('the keybinding opens focus mode and brings back exactly what was there', async () => {
	await openFile();
	for (const [sideBar, auxiliaryBar, panel] of [
		['Explorer', true, 'Terminal'], ['Search', false, 'Problems'], ['Source Control', true, 'Output'], ['Run and Debug', false, 'Debug Console'],
		['Extensions', true, ''], ['Intertwine', false, 'Terminal'], ['Intertwine', true, ''], ['', false, 'Terminal'], ['', true, 'Problems'], ['', false, ''],
	] as [string, boolean, string][]) {
		const before = { sideBar, auxiliaryBar, panel };
		await arrange(before);
		await page.keyboard.press('Control+Alt+G');
		await shows(`focus mode from ${JSON.stringify(before)}`, inFocus);
		await until('focus in the Terminal', typing);
		await settled();
		await page.keyboard.press('Control+Alt+G');
		await shows(`the layout to come back: ${JSON.stringify(before)}`, { ...before, editor: true });
		equal(await tabs(), ['T1.txt'], 'editor tabs');
		await settled();
	}
});

check('focus mode outlives a reload of the window', async () => {
	await openFile();
	const before = { sideBar: 'Search', auxiliaryBar: true, panel: 'Terminal' };
	await arrange(before);
	await page.keyboard.press('Control+Alt+G');
	await shows('focus mode', inFocus);
	await settled();
	await page.evaluate(() => { document.body.dataset.old = 'yes'; });
	await window.command('Developer: Reload Window');
	await until('the new window', () => page.evaluate(() => !document.body.dataset.old).catch(() => false));
	await until('the graph', async () => (await window.graph()).locator('.row').count());
	await until('the extension', () => page.locator('.statusbar-item', { hasText: 'Graph' }).count());
	await settled();
	await shows('focus mode, after the reload', inFocus);
	await settled();
	await page.keyboard.press('Control+Alt+G');
	await shows('the layout from before the reload', { ...before, editor: true });
	equal(await tabs(), ['T1.txt'], 'editor tabs');
});

check('the command palette and the status bar button go back to the Explorer, or to the graph if it was open', async () => {
	await openFile();
	// So that they leave the terminal open too.
	await window.type('echo used');
	for (const [name, press] of Object.entries({ palette: () => window.command('Intertwine: Toggle Focus Mode'), 'status bar': presses['status bar'] })) {
		// Nothing tells them what is open, so they leave the secondary side bar alone.
		for (const [sideBar, auxiliaryBar, panel] of [['Explorer', false, 'Terminal'], ['Explorer', true, ''], ['Intertwine', false, 'Problems']] as [string, boolean, string][]) {
			await arrange({ sideBar, auxiliaryBar, panel });
			await press();
			await shows(`focus mode by ${name}`, { ...inFocus, auxiliaryBar });
			await until('focus in the Terminal', typing);
			await settled();
			await press();
			await shows(`the layout to come back by ${name}`, { sideBar, auxiliaryBar, panel: 'Terminal', editor: true });
			equal(await tabs(), ['T1.txt'], 'editor tabs');
			await settled();
		}
	}
});

check('a panel that was maximized already is left so, and the side bars come back', async () => {
	await openFile();
	const before = { sideBar: 'Explorer', auxiliaryBar: true, panel: 'Terminal' };
	await arrange(before);
	await maximize();
	await page.keyboard.press('Control+Alt+G');
	await shows('focus mode', inFocus);
	await settled();
	await page.keyboard.press('Control+Alt+G');
	await shows('the layout to come back', { ...before, editor: false });
	await settled();
	// VS Code opens a panel the way it was closed, which must not turn the toggle around.
	await page.locator('.part.panel .title').locator('[aria-label^="Hide Panel"], [aria-label^="Close Panel"]').click();
	await shows('no panel', { panel: '', editor: true });
	await settled();
	await page.keyboard.press('Control+Alt+G');
	await shows('focus mode, from a panel that was closed', inFocus);
	await settled();
	await page.keyboard.press('Control+Alt+G');
	await shows('no panel again', { ...before, panel: '', editor: true });
});

check('a slow computer gets the time it needs', async () => {
	await openFile();
	const before = { sideBar: 'Intertwine', auxiliaryBar: false, panel: 'Terminal' };
	await arrange(before);
	// Every change of size takes the page most of a second, as on a busy computer.
	await (await window.graph()).evaluate(() => {
		addEventListener('resize', () => { for (const end = performance.now() + 800; performance.now() < end;); }, { capture: true });
	});
	for (const press of Object.values(presses)) {
		await press();
		await shows('focus mode', inFocus);
		await settled();
		await press();
		await shows('the layout to come back', { ...before, editor: true });
		await settled();
	}
});

check('leaving never moves the keyboard from the Terminal into a file', async () => {
	await openFile();
	for (const [name, press] of Object.entries(presses)) {
		for (const from of ['the Terminal', 'a file']) {
			await arrange({ sideBar: 'Explorer', auxiliaryBar: false, panel: 'Terminal' });
			if (from === 'a file') await page.locator('.part.editor .view-lines').first().click();
			else await clickTerminal();
			await until(`focus in ${from}`, from === 'a file' ? inFile : typing);
			await settled();
			await press();
			await shows('focus mode', inFocus);
			await until('focus in the Terminal', typing);
			await settled();
			await press();
			await shows('the layout to come back', { sideBar: 'Explorer', editor: true });
			await settled();
			assert(await typing(), `${name}, from ${from}: the keyboard isn't in the Terminal`);
		}
	}
	// Without a terminal to go back to, it is the file's turn.
	await arrange({ panel: '' });
	await page.keyboard.press('Control+Alt+G');
	await shows('focus mode', inFocus);
	await settled();
	await page.keyboard.press('Control+Alt+G');
	await shows('no panel', { panel: '', editor: true });
	await until('focus in the file', inFile);
	equal(await page.locator('.tab.dirty').count(), 0, 'changed files');
});

check('opening a commit from focus mode shows the diff, and the next press returns to focus mode', async () => {
	await openFile();
	for (const press of Object.values(presses)) {
		await arrange({ sideBar: 'Explorer', auxiliaryBar: false, panel: 'Terminal' });
		await press();
		await shows('focus mode', inFocus);
		await settled();
		await (await window.graph()).locator(`.row[data-id="${commits.get('F2')}"]`).click();
		await shows('the diff above the terminal', { ...inFocus, editor: true });
		await diffLoaded(page);
		await settled();
		await press();
		await shows('focus mode again', inFocus);
		await settled();
		await press();
		await shows('the layout from before', { sideBar: 'Explorer', auxiliaryBar: false, panel: 'Terminal', editor: true });
		equal((await tabs()).length, 2, 'both tabs are still there');
		await page.locator('.tab', { hasText: 'Validate email' }).click();
		await page.keyboard.press('Control+F4');
		await settled();
	}
});

await runUi();
