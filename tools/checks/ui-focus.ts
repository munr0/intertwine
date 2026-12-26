// Focus mode in a real window: every trigger, what comes back, and the first-use offer.

import { setTimeout as sleep } from 'node:timers/promises';
import { assert, check, equal } from '../check.ts';
import { openUi, runUi, showGraph, steady } from '../ui.ts';
import { OLDEST, until, type Window } from '../vscode.ts';

const [main, plain] = await Promise.all([openUi('team', { show: false }), openUi('team', { show: false })]);
const { window, window: { page }, commits } = main;

interface Parts { sideBar: boolean; auxiliaryBar: boolean; panel: boolean; editor: boolean; maximized: boolean }

const parts = (where: Window) => where.page.evaluate((): Parts => {
	const height = (part: string) => document.querySelector(`.part.${part}`)?.getBoundingClientRect().height ?? 0;
	const width = (part: string) => document.querySelector(`.part.${part}`)?.getBoundingClientRect().width ?? 0;
	const [panel, editor] = [height('panel'), height('editor')];
	return { sideBar: width('sidebar') > 0, auxiliaryBar: width('auxiliarybar') > 0, panel: panel > 0, editor: editor > 0, maximized: panel > 0 && !editor };
});
const shows = (what: string, wanted: Partial<Parts>, where = window) => until(what, async () => {
	const now = await parts(where);
	return Object.entries(wanted).every(([part, visible]) => now[part as keyof Parts] === visible);
});
const tabs = () => page.locator('.tabs-container .tab .label-name').allInnerTexts();
/**
 * Waits for the layout, the tabs and the focus to stay the same for half a second. While an editor is still opening or
 * closing, VS Code un-maximizes the panel by itself; no person presses a key that soon.
 */
function settled(): Promise<void> {
	return steady('the window to settle', async () => [await parts(window), await tabs(), await page.title(), await page.evaluate(() => document.activeElement?.className)]);
}
const graphHasFocus = (where = window) => until('focus in the graph', () => where.graphFocused());
const inFocus = { sideBar: false, auxiliaryBar: false, panel: true, editor: false, maximized: true };

/** An ordinary editor tab, which must survive everything. */
async function openFile(): Promise<void> {
	if ((await tabs()).includes('T1.txt')) return;
	await page.locator('.explorer-folders-view .monaco-list-row', { hasText: 'T1.txt' }).first().dblclick();
	await until('an editor tab', async () => (await tabs()).includes('T1.txt'));
}

/** Opens or closes a part, by the same commands a person would use. */
async function set(part: 'sideBar' | 'auxiliaryBar' | 'panel', visible: boolean, where = window): Promise<void> {
	if ((await parts(where))[part] === visible) return;
	await where.command({ sideBar: 'View: Toggle Primary Side Bar Visibility', auxiliaryBar: 'View: Toggle Secondary Side Bar Visibility', panel: 'View: Toggle Panel Visibility' }[part]);
	await shows(`${part} to be ${visible ? 'open' : 'closed'}`, { [part]: visible }, where);
}

async function arrange(wanted: Partial<Record<'sideBar' | 'auxiliaryBar' | 'panel', boolean>>): Promise<void> {
	for (const [part, visible] of Object.entries(wanted)) await set(part as keyof typeof wanted, visible);
}

const presses = {
	keybinding: () => page.keyboard.press('Control+Alt+G'),
	'status bar': () => page.locator('.statusbar-item', { hasText: 'Graph' }).click(),
};
const typing = (where = window) => where.page.evaluate(() => !!document.activeElement?.closest('.terminal-wrapper'));
/** On its text: the oldest version leaves a strip above that, where a click does nothing. */
async function clickTerminal(): Promise<void> {
	await page.locator('.terminal-wrapper.active .xterm-screen').click({ position: { x: 150, y: 20 } });
	await until('focus in the Terminal', () => typing());
}

/** By its button. In the oldest version, the palette can undo a maximized panel just by opening. */
async function maximize(maximized: boolean): Promise<void> {
	await page.locator('.part.panel .title').locator('[aria-label^="Maximize Panel"], [aria-label^="Restore Panel"]').click();
	await shows(`the panel to be ${maximized ? '' : 'un'}maximized`, { maximized });
	await settled();
}

check('the first time, it offers to put the Terminal beside the graph, and changes nothing until then', async () => {
	const offer = (await showGraph(window)).locator('#offer');
	await offer.waitFor();
	assert(await page.locator('.part.panel .composite-bar', { hasText: 'Terminal' }).count(), 'the Terminal must still be where it was');
	await offer.getByRole('button', { name: 'Move Terminal' }).click();
	await until('the Terminal beside the graph', async () => {
		const [graph, terminal] = [await (await (await window.graph()).frameElement()).boundingBox(), await page.locator('.part.panel .terminal-wrapper.active').boundingBox()];
		return graph && terminal && terminal.x >= graph.x + graph.width && Math.abs(terminal.y - graph.y) < 60;
	});
});

check('the offer is made only once', async () => {
	await window.command('View: Toggle Panel Visibility');
	const graph = await showGraph(window);
	await sleep(500);
	equal(await graph.locator('#offer').isVisible(), false, 'the offer, after an answer');
});

check('the keybinding opens focus mode and brings back exactly what was there', async () => {
	await openFile();
	for (const before of [{ sideBar: true, auxiliaryBar: true }, { sideBar: true, auxiliaryBar: false }, { sideBar: false, auxiliaryBar: true }, { sideBar: false, auxiliaryBar: false }]) {
		for (const panel of [true, false]) {
			await arrange({ ...before, panel });
			await settled();
			await page.keyboard.press('Control+Alt+G');
			await shows('focus mode', inFocus);
			await graphHasFocus();
			await page.keyboard.press('Control+Alt+G');
			await shows(`the layout to come back: ${JSON.stringify({ ...before, panel })}`, { ...before, panel, editor: true, maximized: false });
			equal(await tabs(), ['T1.txt'], 'editor tabs');
			await settled();
		}
	}
});

check('focus mode outlives a reload of the window', async () => {
	await openFile();
	const before = { sideBar: false, auxiliaryBar: true };
	await arrange(before);
	await showGraph(window);
	await settled();
	await page.keyboard.press('Control+Alt+G');
	await shows('focus mode', inFocus);
	await graphHasFocus();
	await settled();
	await page.evaluate(() => { document.body.dataset.old = 'yes'; });
	await window.command('Developer: Reload Window');
	await until('the new window', () => page.evaluate(() => !document.body.dataset.old).catch(() => false));
	await until('the graph', async () => (await window.graph()).locator('.row').count());
	await until('the extension', () => page.locator('.statusbar-item', { hasText: 'Graph' }).count());
	await settled();
	if (process.env.VSCODE_VERSION === OLDEST) {
		// This one never brings back a maximized panel, so the first press goes back to focus mode.
		await shows('focus mode without the maximized panel', { ...inFocus, editor: true, maximized: false });
		await page.keyboard.press('Control+Alt+G');
	}
	await shows('focus mode, after the reload', inFocus);
	await settled();
	await page.keyboard.press('Control+Alt+G');
	await shows('the layout from before the reload', { ...before, panel: true, editor: true, maximized: false });
	equal(await tabs(), ['T1.txt'], 'editor tabs');
});

check('the command palette, the view button and the status bar button do the same', async () => {
	const triggers: Record<string, () => Promise<void>> = {
		palette: () => window.command('Intertwine: Toggle Focus Mode'),
		'view button': async () => {
			await page.locator('.part.panel .pane-header, .part.panel .title').first().hover();
			await page.locator('.part.panel').getByRole('button', { name: /^Toggle Focus Mode/ }).first().click();
		},
		'status bar': presses['status bar'],
	};
	for (const [name, press] of Object.entries(triggers)) {
		// Nothing tells the status bar button what is open. It finds out from how the graph changes size.
		for (const before of [{ sideBar: true, auxiliaryBar: false }, { sideBar: false, auxiliaryBar: true }, ...name === 'status bar' ? [{ sideBar: true, auxiliaryBar: true }, { sideBar: false, auxiliaryBar: false }] : []]) {
			await arrange(before);
			await showGraph(window);
			await press();
			await shows(`focus mode by ${name}`, inFocus);
			await settled();
			await press();
			await shows(`the layout to come back by ${name}`, { ...before, panel: true, editor: true, maximized: false });
			equal(await tabs(), ['T1.txt'], 'editor tabs');
			await settled();
		}
	}
});

check('a panel that was maximized already is left so, and the side bars come back', async () => {
	for (const [name, press] of Object.entries(presses)) {
		const before = { sideBar: false, auxiliaryBar: true };
		await arrange(before);
		await showGraph(window);
		await maximize(true);
		await shows('the maximized panel', { ...before, maximized: true });
		await settled();
		await press();
		await shows(`focus mode by ${name}`, inFocus);
		await settled();
		await press();
		await shows(`the layout to come back by ${name}`, { ...before, panel: true, editor: false, maximized: true });
		await settled();
		await maximize(false);
	}
});

check('a slow computer gets the time it needs', async () => {
	await openFile();
	const before = { sideBar: true, auxiliaryBar: true };
	await arrange(before);
	const graph = await showGraph(window);
	await settled();
	// Every change of size takes the page most of a second, as on a busy computer.
	await graph.evaluate(() => {
		const slow = () => { for (const end = performance.now() + 800; performance.now() < end;); };
		addEventListener('resize', slow, { capture: true });
		addEventListener('quick', () => removeEventListener('resize', slow, { capture: true }), { once: true });
	});
	for (const press of [presses['status bar'], presses.keybinding]) {
		await press();
		await shows('focus mode', inFocus);
		await settled();
		await press();
		await shows('the layout to come back', { ...before, panel: true, editor: true, maximized: false });
		await settled();
	}
	await graph.evaluate(() => dispatchEvent(new Event('quick')));
});

check('leaving never moves the keyboard from the Terminal into a file', async () => {
	await openFile();
	for (const [name, press] of Object.entries(presses)) {
		for (const during of ['graph', 'terminal']) {
			await arrange({ sideBar: true, auxiliaryBar: true });
			await showGraph(window);
			// On a slow computer the graph can still be on its way to getting the keyboard, and would take it back.
			await settled();
			await clickTerminal();
			await settled();
			await press();
			await shows('focus mode', inFocus);
			await graphHasFocus();
			await settled();
			if (during === 'terminal') {
				await clickTerminal();
			}
			await settled();
			await press();
			await shows('the layout to come back', { sideBar: true, auxiliaryBar: true, editor: true, maximized: false });
			await settled();
			// Only the keybinding knows that it began in the Terminal. The button leaves the keyboard in the graph then.
			if (name === 'keybinding' || during === 'terminal') assert(await typing(), `${name}, from the ${during}: the keyboard isn't in the Terminal`);
			else await graphHasFocus();
		}
	}

	// From a file to focus mode, then a click in the Terminal, and out again soon after.
	const inFile = () => page.evaluate(() => !!document.activeElement?.closest('.part.editor'));
	for (const during of ['terminal', 'graph']) {
		await page.locator('.part.editor .view-lines').first().click();
		await until('focus in the file', inFile);
		await settled();
		await page.keyboard.press('Control+Alt+G');
		await shows('focus mode', inFocus);
		await graphHasFocus();
		await settled();
		if (during === 'terminal') {
			await clickTerminal();
		}
		await page.keyboard.press('Control+Alt+G');
		await shows('the layout to come back', { sideBar: true, auxiliaryBar: true, editor: true, maximized: false });
		await settled();
		assert(await (during === 'terminal' ? typing() : inFile()), `from a file, then the ${during}: the keyboard isn't back`);
	}
	equal(await page.locator('.tab.dirty').count(), 0, 'changed files');
});

check('opening a commit from focus mode shows the diff, and the next press returns to the graph', async () => {
	await openFile();
	for (const press of Object.values(presses)) {
		await arrange({ sideBar: true, auxiliaryBar: false });
		await showGraph(window);
		await settled();
		await press();
		await shows('focus mode', inFocus);
		await (await window.graph()).locator(`.row[data-id="${commits.get('F2')}"]`).click();
		await shows('the diff above the graph', { editor: true, panel: true, sideBar: false });
		// Until the diff has loaded, VS Code can still shrink the panel to show it.
		await page.locator('.multiDiffEntry').first().waitFor();
		await settled();
		await press();
		await shows('focus mode again', inFocus);
		await graphHasFocus();
		await settled();
		await press();
		await shows('the side bar from before', { sideBar: true, auxiliaryBar: false, editor: true, maximized: false });
		equal((await tabs()).length, 2, 'both tabs are still there');
		await page.locator('.tab', { hasText: 'Validate email' }).click();
		await page.keyboard.press('Control+F4');
	}
});

check('saying no to the offer leaves the layout alone, and the command still works later', async () => {
	// Closing the graph isn't an answer.
	await showGraph(plain.window);
	await set('panel', false, plain.window);
	const offer = (await showGraph(plain.window)).locator('#offer');
	await offer.getByRole('button', { name: 'Not now' }).click();
	equal(await offer.isVisible(), false, 'the offer, after a no');
	const home = plain.window.page.locator('.part.panel .composite-bar .action-label', { hasText: 'Terminal' });
	assert(await home.count(), 'the Terminal must stay where it was');
	// Focus mode covers the Terminal then, so it has to come back afterwards.
	await plain.window.focusTerminal();
	await until('focus in the Terminal', () => typing(plain.window));
	await plain.window.page.keyboard.press('Control+Alt+G');
	await shows('focus mode', inFocus, plain.window);
	await graphHasFocus(plain.window);
	await plain.window.page.keyboard.press('Control+Alt+G');
	await shows('the layout to come back', { panel: true, editor: true, maximized: false }, plain.window);
	await until('focus in the Terminal again', () => typing(plain.window));
	await plain.window.command('Intertwine: Put the Terminal Beside the Graph');
	await until('the Terminal to move', async () => await home.count() === 0);
});

await runUi();
