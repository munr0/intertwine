// Several repos, no repo, a repo made while the window is open, and a linked worktree.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, equal } from '../check.ts';
import { git, RepoBuilder } from '../repo.ts';
import { openUi, runUi, subjects } from '../ui.ts';
import { until } from '../vscode.ts';

const small = (name: string) => {
	const builder = new RepoBuilder().commit('A1', { message: `First in ${name}` }).branch('main', 'A1');
	return builder;
};

const [several, folder, linked] = await Promise.all([
	openUi('folder', {
		terminal: true,
		prepare: scenario => {
			for (const name of ['one', 'two']) small(name).build(join(scenario.root, name));
			const file = join(scenario.root, 'both.code-workspace');
			writeFileSync(file, JSON.stringify({ folders: [{ path: 'one' }, { path: 'two' }] }));
			scenario.dir = file;
		},
	}),
	openUi('folder', { terminal: true, prepare: scenario => { scenario.dir = join(scenario.root, 'plain'); mkdirSync(scenario.dir); } }),
	openUi('team', {
		prepare: scenario => {
			const dir = join(scenario.root, 'linked');
			git(scenario.dir, 'worktree', 'add', '-q', dir, 'login-wide');
			scenario.dir = dir;
		},
	}),
]);

check('with several repos open, it follows the active terminal, else the first', async () => {
	const { window, root, graph } = several;
	const shows = (name: string) => until(`the graph of ${name}`, async () =>
		(await subjects(graph)).includes(`First in ${name}`) && await graph.locator('#repo').innerText() === name);
	await shows('one');
	await window.newTerminal(join(root, 'two'));
	await shows('two');
	await window.type(`cd "${join(root, 'one')}"`);
	await shows('one');
	await window.type(`cd "${join(root, 'two')}"`);
	await shows('two');
	await window.type('git commit --allow-empty -m "Second in two"');
	await until('the commit', async () => (await subjects(graph)).includes('Second in two'));
});

check('no repo gives a short message, and a new repo is picked up', async () => {
	const { window, graph } = folder;
	const message = graph.locator('#empty');
	equal(await message.innerText(), 'Open a folder with a Git repo to see its graph.', 'message');
	equal(await graph.locator('header').isVisible(), false, 'no dropdown without a repo');
	await window.type('git init -q');
	await until('the message for a new repo', async () => (await message.innerText()).startsWith('No commits yet'));
	await window.type('git commit -q --allow-empty -m "The very first"');
	await until('the first commit', async () => (await subjects(graph)).includes('The very first'));
	equal(await graph.locator('#repo').isVisible(), false, 'no repo name when there is only one');
});

check('a linked worktree works, and shows changes made in the main one', async () => {
	const { graph, root } = linked;
	const select = graph.locator('#branch');
	equal(await select.inputValue(), 'login-wide', 'branch');
	git(join(root, 'linked'), 'commit', '-q', '--allow-empty', '-m', 'In the worktree');
	await until('a commit in the worktree', async () => (await subjects(graph)).includes('In the worktree'));
	git(join(root, 'project'), 'switch', '-q', '-c', 'side', 'login-wide');
	git(join(root, 'project'), 'commit', '-q', '--allow-empty', '-m', 'In the main folder');
	await until('a commit in the main folder', async () => (await subjects(graph)).includes('In the main folder'));
	await until('side to be greyed out', async () => (await select.locator('option:disabled').allInnerTexts()).some(text => text.startsWith('side ')));
});

await runUi();
