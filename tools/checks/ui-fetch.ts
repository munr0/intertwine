// Background fetch in a real window: at the start, on a timer, only while visible, and quiet when it fails.

import { existsSync, renameSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { assert, check, equal } from '../check.ts';
import { git, pushFromTeammate } from '../repo.ts';
import { openUi, runUi, showGraph, showsSubject, subjects, type Ui } from '../ui.ts';
import { until, type Window } from '../vscode.ts';

/** Three seconds, in minutes. */
const often = { 'intertwine.fetchInterval': 0.05 };

// Answers every request with "sign in", like a private repo would.
let asked = 0;
const server = createServer((_, response) => {
	asked++;
	response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="private"' }).end();
});
await new Promise<void>(done => server.listen(0, '127.0.0.1', done));

const [opened, timed, locked] = await Promise.all([
	openUi('team', { prepare: ({ remote }) => pushFromTeammate(remote!, 'login', 'Pushed before opening') }),
	openUi('team', { settings: often }),
	openUi('team', { prepare: ({ dir }) => git(dir, 'remote', 'set-url', 'origin', `http://127.0.0.1:${(server.address() as AddressInfo).port}/private.git`) }),
]);

async function hideGraph(window: Window): Promise<void> {
	await window.command('View: Toggle Primary Side Bar Visibility');
	await until('the side bar to close', async () => !await window.page.locator('.part.sidebar').isVisible());
}
const stale = ({ graph }: Ui) => graph.locator('#stale').innerText();
const remoteTip = ({ dir }: Ui) => git(dir, 'rev-parse', 'refs/remotes/origin/login');

check('opening the graph fetches, and leaves FETCH_HEAD alone', async () => {
	await showsSubject(opened.graph, 'Pushed before opening');
	assert(await opened.graph.locator('.row.remote', { hasText: 'Pushed before opening' }).count(), 'it is on the remote only');
	assert(!existsSync(join(opened.dir, '.git', 'FETCH_HEAD')), 'FETCH_HEAD was written');
	equal(await stale(opened), '', 'stale indicator');
});

check('opening the graph again fetches again', async () => {
	const { window } = opened;
	await hideGraph(window);
	pushFromTeammate(opened.remote!, 'login', 'Pushed while closed');
	await sleep(5000);
	opened.graph = await showGraph(window);
	await showsSubject(opened.graph, 'Pushed while closed', 5000);
});

check('it fetches again on a timer, and forgets branches that were deleted', async () => {
	pushFromTeammate(timed.remote!, 'login', 'Pushed later');
	git(timed.remote!, 'update-ref', '-d', 'refs/heads/sam/login-tests');
	await showsSubject(timed.graph, 'Pushed later');
	await until('the deleted branch to go', async () => !(await subjects(timed.graph)).includes('Test empty password'));
});

check('a failed fetch keeps the graph and shows a quiet note, until one works', async () => {
	const before = await subjects(timed.graph);
	renameSync(timed.remote!, `${timed.remote!}-away`);
	await until('the note', async () => (await stale(timed)).startsWith('⚠ Fetch failed, last worked at '));
	equal(await subjects(timed.graph), before, 'the graph');
	equal(await timed.window.page.locator('.notifications-toasts', { hasText: /fetch/i }).count(), 0, 'no pop-up');
	assert((await timed.graph.locator('#stale').getAttribute('title'))!.includes('Remote branches may be out of date'), 'the note must explain itself');
	renameSync(`${timed.remote!}-away`, timed.remote!);
	await until('the note to go', async () => await stale(timed) === '');
});

check('nothing is fetched while the graph is hidden, or when turned off', async () => {
	const { window } = timed;
	await hideGraph(window);
	// A fetch that had started already may still finish.
	await sleep(1500);
	const before = remoteTip(timed);
	pushFromTeammate(timed.remote!, 'login', 'Pushed while hidden');
	await sleep(7000);
	equal(remoteTip(timed), before, 'the remote branch, after two intervals');
	timed.graph = await showGraph(window);
	await showsSubject(timed.graph, 'Pushed while hidden');

	// What a failed fetch said goes too, since nothing would ever take it back.
	renameSync(timed.remote!, `${timed.remote!}-away`);
	await until('the note', async () => await stale(timed) !== '');
	await window.settings({ 'intertwine.fetchInterval': 0 });
	await until('the note to go', async () => await stale(timed) === '');
	renameSync(`${timed.remote!}-away`, timed.remote!);
	await sleep(1500);
	const off = remoteTip(timed);
	pushFromTeammate(timed.remote!, 'login', 'Pushed while off');
	await sleep(7000);
	equal(remoteTip(timed), off, 'the remote branch, when turned off');
	await window.settings(often);
	await showsSubject(timed.graph, 'Pushed while off');
});

check('a remote that wants a password is never asked for one', async () => {
	await until('the note', async () => await stale(locked) === '⚠ Fetch failed');
	assert(asked > 0, 'the server was never tried');
	const { page } = locked.window;
	equal([await page.locator('.quick-input-widget:visible').count(), await page.locator('.monaco-dialog-box').count()], [0, 0], 'prompts');
	assert((await subjects(locked.graph)).includes('Show sign-in errors inline'), 'the graph must still be there');
});

await runUi();
