// The graph view in a real window: where it is, what it shows, and opening a commit.

import { assert, check, equal } from '../check.ts';
import { git } from '../repo.ts';
import { openUi, runUi, subjects } from '../ui.ts';
import { until } from '../vscode.ts';

const [team, empty] = await Promise.all([openUi('team'), openUi('empty')]);
const { window: { page }, graph, commits, window } = team;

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
	// While the diff from the last check is still opening, it can take the focus back. So ask again, as a person would.
	await until('keyboard focus in the graph', async () => {
		await window.command('Intertwine: Focus on Graph View');
		await new Promise(resolve => setTimeout(resolve, 500));
		return graph.evaluate(() => document.hasFocus() && !!document.activeElement?.closest('.row'));
	});
	await page.keyboard.press('Home');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Enter');
	await page.locator('.tab', { hasText: 'Remember me checkbox' }).waitFor();
});

check('Space opens a commit and leaves the keyboard in the graph', async () => {
	const inGraph = () => graph.evaluate(() => document.hasFocus() && !!document.activeElement?.closest('.row'));
	await until('keyboard focus in the graph', async () => {
		await window.command('Intertwine: Focus on Graph View');
		await new Promise(resolve => setTimeout(resolve, 500));
		return inGraph();
	});
	await page.keyboard.press('Home');
	await page.keyboard.press(' ');
	await page.locator('.tab', { hasText: 'Show sign-in errors' }).waitFor();
	// The diff would have taken the focus by now.
	await new Promise(resolve => setTimeout(resolve, 1000));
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
	equal(await graph.locator('.row:not(.leaving) .branch').allInnerTexts(), ['login'], 'only the selected branch');
	await window.settings({});
	await until('all trunk rows', async () => await graph.locator('.row:not(.leaving)').count() === before);
});

check('a repo with no commits gets a short message', async () => {
	equal(await empty.graph.locator('#empty').innerText(), 'No commits yet. The graph starts with your first one.', 'message');
});

await runUi();
