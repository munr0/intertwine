// The branch dropdown in a real window, against real repos.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { assert, check, equal } from '../check.ts';
import { git } from '../repo.ts';
import { openUi, runUi } from '../ui.ts';
import { until } from '../vscode.ts';

const { dir, root, graph, window, window: { page } } = await openUi('conflict', {
	prepare: ({ dir, root }) => git(dir, 'worktree', 'add', '-q', join(root, 'elsewhere'), 'corners'),
});
const select = graph.locator('#branch');
const current = () => git(dir, 'branch', '--show-current');
const showsBranch = (name: string) => until(`the dropdown to show ${name}`, async () => await select.inputValue() === name);
const file = join(dir, 'style.txt');

check('the dropdown is at the top left of the graph', async () => {
	const [box, frame] = [await select.boundingBox(), await (await graph.frameElement()).boundingBox()];
	assert(box!.x - frame!.x < 20 && box!.y - frame!.y < 20, 'not at the top left');
	equal(await select.evaluate(element => element.tagName), 'SELECT', 'a plain select');
	await showsBranch('blue');
});

check('picking a branch checks it out, and the rest of VS Code follows', async () => {
	await select.selectOption('green');
	await until('green to be checked out', () => current() === 'green');
	await until('the graph of green', async () => await graph.locator('.row.head:not(.leaving) .subject').innerText() === 'Green buttons');
	await page.locator('.statusbar-item', { hasText: 'green' }).waitFor();
	await showsBranch('green');
	await select.selectOption('blue');
	await until('the graph of blue', async () => await graph.locator('.row.head:not(.leaving) .subject').innerText() === 'Blue buttons');
	await page.locator('.statusbar-item', { hasText: 'blue' }).waitFor();
});

check('changes that are not in the way come along', async () => {
	writeFileSync(join(dir, 'T1.txt'), 'edited\n');
	await select.selectOption('green');
	await until('green to be checked out', () => current() === 'green');
	equal(readFileSync(join(dir, 'T1.txt'), 'utf8'), 'edited\n', 'the edit');
	git(dir, 'checkout', '-q', '--', 'T1.txt');
	await select.selectOption('blue');
	await until('blue to be checked out', () => current() === 'blue');
});

check('Cancel leaves everything as it was', async () => {
	writeFileSync(file, 'red\n');
	await showsBranch('blue');
	await select.selectOption('green');
	await window.button('Cancel');
	await showsBranch('blue');
	equal([current(), readFileSync(file, 'utf8'), git(dir, 'stash', 'list')], ['blue', 'red\n', ''], 'branch, edit and stashes');
});

check('Stash & Switch puts the changes aside and switches', async () => {
	await select.selectOption('green');
	await window.button('Stash & Switch');
	await until('green to be checked out', () => current() === 'green');
	await showsBranch('green');
	assert(git(dir, 'stash', 'list').includes('From blue, before switching to green'), 'the stash must say where it came from');
	await page.locator('.notifications-toasts', { hasText: 'git stash pop' }).waitFor();
	await select.selectOption('blue');
	await until('blue to be checked out', () => current() === 'blue');
	git(dir, 'stash', 'pop');
	equal(readFileSync(file, 'utf8'), 'red\n', 'the edit, brought back');
	git(dir, 'checkout', '-q', '--', 'style.txt');
});

check('changing your mind while a switch is still running ends on the last pick', async () => {
	for (const picks of [['green', 'blue'], ['green', 'blue', 'green'], ['blue']]) {
		for (const pick of picks) await select.selectOption(pick);
		// Settled: right, and still right two seconds later.
		const right = async () => {
			const shown = [current(), await select.inputValue(), await graph.locator('.row.head:not(.leaving) .branch').innerText()];
			return shown.every(name => name === picks.at(-1));
		};
		await until(`everything to settle on ${picks.at(-1)}`, async () => {
			if (!await right()) return false;
			await sleep(2000);
			return right();
		}, 25_000);
	}
});

check('a new file that is in the way is stashed too', async () => {
	writeFileSync(join(dir, 'notes.txt'), 'mine\n');
	await showsBranch('blue');
	await select.selectOption('green');
	await window.button('Stash & Switch');
	await until('green to be checked out', () => current() === 'green');
	equal(readFileSync(join(dir, 'notes.txt'), 'utf8').trim(), 'green', 'the file of the other branch');
	await showsBranch('green');
	await select.selectOption('blue');
	await until('blue to be checked out', () => current() === 'blue');
	git(dir, 'stash', 'pop');
	assert(existsSync(join(dir, 'notes.txt')), 'the new file must come back');
});

check('a branch in another worktree is greyed out, with its path', async () => {
	const option = select.locator('option:disabled');
	equal(await option.count(), 1, 'greyed out branches');
	assert((await option.innerText()).replaceAll('\\', '/').includes(join(root, 'elsewhere').replaceAll('\\', '/')), await option.innerText());
});

await runUi();
