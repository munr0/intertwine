// Several repos, no repo, a repo made while the window is open, and a linked worktree.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, equal } from '../check.ts';
import { git, RepoBuilder } from '../repo.ts';
import { openUi, runUi, subjects, type Ui } from '../ui.ts';
import { until } from '../vscode.ts';

const small = (name: string) => {
	const builder = new RepoBuilder().commit('A1', { message: `First in ${name}` }).branch('main', 'A1');
	return builder;
};

const [several, folder, linked, moving, inside] = await Promise.all([
	openUi('folder', {
		terminal: true,
		prepare: scenario => {
			for (const name of ['client', 'server']) small(name).build(join(scenario.root, name, 'app'));
			const file = join(scenario.root, 'both.code-workspace');
			writeFileSync(file, JSON.stringify({ folders: [{ path: 'client/app' }, { path: 'server/app' }] }));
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
	openUi('team', { terminal: true }),
	openUi('team', {
		prepare: scenario => {
			scenario.dir = join(scenario.dir, 'packages', 'app');
			mkdirSync(scenario.dir, { recursive: true });
		},
	}),
]);

async function opens({ window, graph }: Ui, branch: string): Promise<void> {
	// The oldest VS Code asks which one first.
	const ask = window.page.locator('.quick-input-widget:visible .monaco-list-row');
	await until(`the graph of ${branch}`, async () => {
		if (await ask.count()) await window.page.keyboard.press('Enter');
		return await graph.locator('#branch').inputValue() === branch;
	});
}

check('with several repos open, it follows the active terminal, else the first', async () => {
	const { window, root, graph } = several;
	const shows = (name: string) => until(`the graph of ${name}`, async () =>
		(await subjects(graph)).includes(`First in ${name}`) && await graph.locator('#repo').innerText() === `${name}/app`);
	await shows('client');
	await window.newTerminal(join('server', 'app'));
	await shows('server');
	await window.type(`cd "${join(root, 'client', 'app')}"`);
	await shows('client');
	await window.type(`cd "${join(root, 'server', 'app')}"`);
	await shows('server');
	await window.type('git commit --allow-empty -m "Second in server"');
	await until('the commit', async () => (await subjects(graph)).includes('Second in server'));
});

check('a terminal in a worktree that is not open says so, and one click shows it', async () => {
	const { window, graph, root } = moving;
	const elsewhere = graph.locator('#elsewhere');
	equal(await elsewhere.isVisible(), false, 'the offer, before');
	await window.type('git worktree add -q ../wt2 -b wt2 origin/main');
	await window.type('cd ../wt2');
	await until('the offer', async () => await elsewhere.innerText() === 'Terminal is in wt2 – show it');
	equal(await graph.locator('#branch').inputValue(), 'login', 'the graph, until it is asked to change');
	await elsewhere.click();
	await opens(moving, 'wt2');
	equal([await graph.locator('#repo').innerText(), await elsewhere.isVisible()], ['wt2', false], 'the name, and no more offer');
	await window.type('git commit --allow-empty -m "In wt2"');
	await until('the commit', async () => (await subjects(graph)).includes('In wt2'));
	await window.type(`cd "${join(root, 'project')}"`);
	await until('the first folder again', async () => await graph.locator('#repo').innerText() === 'project');
});

check('a folder inside a repo says that the repo is not open, and one click opens it', async () => {
	const { graph } = inside;
	await until('the reason', async () => /^VS Code hasn't opened the Git repo that this folder is in: .*\/project$/.test(await graph.locator('#reason').innerText()));
	await graph.locator('#open').click();
	await opens(inside, 'login');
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
	await window.type('git switch -q --orphan fresh');
	await until('the message for a branch with no commits', async () => (await message.innerText()).startsWith('No commits on fresh yet.'));
	await window.type('git switch -q -');
	await until('the graph again', () => graph.locator('.row').count());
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
