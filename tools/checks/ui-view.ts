// The graph view in a real window: where it is, what it shows, and opening a commit.

import { setTimeout as sleep } from 'node:timers/promises';
import { assert, check, equal } from '../check.ts';
import { git } from '../repo.ts';
import { openUi, runUi, steady, subjects } from '../ui.ts';
import { until } from '../vscode.ts';

const [team, empty] = await Promise.all([openUi('team'), openUi('empty')]);
const { window: { page }, graph, commits, window } = team;

const inGraph = async () => await window.graphFocused() && await graph.evaluate(() => !!document.activeElement?.closest('.row'));
/** While a diff from the last check is still opening, it can take the focus back. So this asks again, as a person would. */
const focusGraph = () => until('keyboard focus in the graph', async () => {
	await window.command('Intertwine: Focus on Graph View');
	await sleep(500);
	return inGraph();
});

check('the graph is a view in the bottom panel', async () => {
	const panel = page.locator('.part.panel');
	assert(await panel.locator('.composite-bar .action-label', { hasText: 'Intertwine' }).count(), 'no Intertwine tab in the panel');
	const [frame, box] = [await (await graph.frameElement()).boundingBox(), await panel.boundingBox()];
	assert(frame!.y >= box!.y && frame!.height > 100, 'the graph is not inside the panel');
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
	// Once it has loaded, the diff takes the keyboard, and that closes a menu.
	await page.locator('.multiDiffEntry').first().waitFor();
	await steady('the diff to load', () => page.evaluate(() => [document.title, document.activeElement?.className]));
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
