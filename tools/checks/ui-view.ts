// The graph view in a real window: where it is, what it shows, and opening a commit.

import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { assert, check, equal } from '../check.ts';
import { git } from '../repo.ts';
import { diffLoaded, keyboardIn, openUi, runUi, showGraph, sideBarIcon, steady, subjects } from '../ui.ts';
import { until } from '../vscode.ts';

const [team, empty] = await Promise.all([openUi('team'), openUi('empty')]);
const { window: { page }, commits, window } = team;
let { graph } = team;

const inGraph = async () => await window.graphFocused() && await graph.evaluate(() => !!document.activeElement?.closest('.row'));
/** While a diff from the last check is still opening, it can take the focus back. So this asks again, as a person would. */
const focusGraph = () => until('keyboard focus in the graph', async () => {
	await window.command('Intertwine: Focus on Graph View');
	await sleep(500);
	return inGraph();
});

check('the graph has its own tab in the side bar, whose icon shows and hides it', async () => {
	const icon = sideBarIcon(page, 'Intertwine');
	const [frame, box] = [await (await graph.frameElement()).boundingBox(), await page.locator('.part.sidebar').boundingBox()];
	assert(frame!.x >= box!.x - 1 && frame!.x + frame!.width <= box!.x + box!.width + 1 && frame!.height > box!.height * 0.8, 'the graph does not fill the side bar');
	const image = await icon.evaluate(element => getComputedStyle(element).maskImage || getComputedStyle(element).webkitMaskImage);
	assert(image.includes('icon.svg'), `the icon is not our own: ${image}`);
	await icon.click();
	await until('the graph to be hidden', async () => !await page.locator('.part.sidebar').isVisible());
	await icon.click();
	graph = await showGraph(window);
});

check('it shows the entangled branches, and not the unrelated one', async () => {
	const labels = await graph.locator('.row:not(.leaving) .branch').allInnerTexts();
	equal(labels, ['login', 'login-wide', 'origin/login', 'origin/sam/login-tests', 'origin/main'], 'branches');
	assert(!(await subjects(graph)).some(subject => subject.startsWith('Rewrite guide')), 'unrelated work is shown');
});

check('clicking a commit opens its changes in the multi-file diff', async () => {
	await graph.locator(`.row[data-id="${commits.get('F2')}"]`).click();
	const tab = page.locator('.tab', { hasText: 'Validate email' });
	await tab.waitFor();
	assert((await tab.innerText()).includes(commits.get('F2')!.slice(0, 7)), 'the tab has no hash');
	await page.locator('.multiDiffEntry, .monaco-component .file-path', { hasText: 'F2.txt' }).first().waitFor();
	await graph.locator('#details').waitFor({ state: 'hidden' });
});

check('the arrow keys and Enter work as soon as the view has focus', async () => {
	await focusGraph();
	await page.keyboard.press('Home');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Enter');
	await page.locator('.tab', { hasText: 'Remember me checkbox' }).waitFor();
});

check('Space opens a commit and leaves the keyboard in the graph', async () => {
	await focusGraph();
	await page.keyboard.press('Home');
	await page.keyboard.press(' ');
	await page.locator('.tab', { hasText: 'Show sign-in errors' }).waitFor();
	// The diff takes the keyboard when it opens, and can do so again when its files have loaded.
	await page.locator('.multiDiffEntry', { hasText: 'F4.txt' }).first().waitFor();
	await until('the keyboard to be back in the graph', inGraph);
	await sleep(1000);
	assert(await inGraph(), 'the diff took the keyboard');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press(' ');
	await page.locator('.tab', { hasText: 'Remember me checkbox' }).waitFor();
});

check('hovering shows the details in a real window', async () => {
	// Opening a commit moves focus to the editor, a moment later. That hides the details, as it should.
	await page.locator('.tab').first().click();
	await until('focus in the editor', () => graph.evaluate(() => !document.hasFocus()));
	await graph.locator(`.row[data-id="${commits.get('F4')}"]`).hover();
	await until('the details', async () => (await graph.locator('#details').innerText()).includes(commits.get('F4')!));
	await window.leaveGraph();
	await graph.locator('#details').waitFor({ state: 'hidden' });
});

check('the commit in the editor is marked in the graph, and its menu copies the hash', async () => {
	const marked = () => graph.locator('.row.opened').evaluateAll(rows => rows.map(row => row.getAttribute('data-id')));
	await graph.locator(`.row[data-id="${commits.get('F3')}"]`).click();
	await until('F3 to be marked', async () => JSON.stringify(await marked()) === JSON.stringify([commits.get('F3')]));
	await diffLoaded(page);
	await graph.locator(`.row[data-id="${commits.get('F2')}"]`).click({ button: 'right' });
	const item = page.locator('.context-view .action-label', { hasText: 'Copy Commit Hash' });
	await until('the menu, with only that', async () => JSON.stringify(await page.locator('.context-view .action-label:visible').allInnerTexts()) === '["Copy Commit Hash"]');
	if (process.env.CI) {
		// Only there, because this replaces whatever the person at this computer has on the clipboard.
		// A menu ignores a button that is let go just after it opens.
		await item.click({ delay: 200 });
		await page.locator('.statusbar-item', { hasText: `Copied ${commits.get('F2')!.slice(0, 7)}` }).waitFor();
	} else {
		await page.keyboard.press('Escape');
	}
	await item.waitFor({ state: 'hidden' });
	await window.command('View: Close Editor');
	await until('F3 not to be marked', async () => !(await marked()).includes(commits.get('F3')!));
});

check('a Git command in the terminal in use shows the graph, and leaves the keyboard there', async () => {
	const shown = () => page.locator('.part.activitybar .action-item.checked .action-label[aria-label^="Intertwine"]').count();
	const explorer = () => sideBarIcon(page, 'Explorer').click();
	/** Then gives the graph the time to show up anyway. */
	const type = async (command: string) => {
		await window.type(command);
		await sleep(1500);
	};
	await explorer();
	await type('echo git');
	assert(!await shown(), 'something that is not a Git command showed the graph');
	await window.type('git status -sb');
	await until('the graph', shown);
	await sleep(1500);
	assert(await keyboardIn(page, '.terminal-wrapper'), 'the keyboard left the terminal');

	// One that starts in a terminal nobody is looking at may be a tool's.
	const [go, log] = ['go.txt', 'done.txt'].map(name => join(team.root, name));
	await explorer();
	await window.type(process.platform === 'win32' ? `while (!(Test-Path "${go}")) { Start-Sleep -Milliseconds 100 }` : `until [ -e "${go}" ]; do sleep 0.1; done`);
	await window.type(`git status > "${log}"`);
	const first = await page.locator('.terminal-wrapper.active').elementHandle();
	await window.command('Terminal: Create New Terminal');
	await until('the new terminal', () => first!.evaluate(element => !element.classList.contains('active')));
	await steady('the new terminal to be the one in use', () => page.evaluate(() => [document.activeElement?.className, document.querySelectorAll('.terminal-wrapper').length]));
	assert(!existsSync(log), 'the other command did not wait');
	writeFileSync(go, '');
	await until('the other command', () => existsSync(log));
	await sleep(1500);
	assert(!await shown(), 'a Git command in another terminal showed the graph');

	await window.settings({ 'intertwine.openOnGitCommand': false });
	await type('git status -sb');
	assert(!await shown(), 'it was shown although the setting is off');
	await window.settings({});
	graph = await showGraph(window);
});

check('a setting takes effect at once', async () => {
	const before = await graph.locator('.row:not(.leaving)').count();
	git(team.dir, 'config', 'log.showSignature', 'true');
	await window.settings({ 'intertwine.trunkContext': 2 });
	await until(`${before - 8} rows`, async () => {
		const rows = await graph.locator('.row:not(.leaving)').count();
		return rows === before - 8 || Promise.reject(new Error(`${rows} rows`));
	});
	await window.settings({ 'intertwine.trunk': 'nope' });
	await until('the note', async () => (await graph.locator('#note').innerText()).includes('nope'));
	equal(await graph.locator('.row:not(.leaving) .branch').allInnerTexts(), ['login', 'origin/login'], 'only your branch and its remote copy');
	await window.settings({});
	await until('all trunk rows', async () => await graph.locator('.row:not(.leaving)').count() === before);
});

check('a repo with no commits gets a short message', async () => {
	equal(await empty.graph.locator('#empty').innerText(), 'No commits yet. The graph starts with your first one.', 'message');
});

await runUi();
