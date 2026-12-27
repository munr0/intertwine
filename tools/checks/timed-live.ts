// Live updates in a real window: within a second of a Git command finishing, however it was run.

import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, check, equal } from '../check.ts';
import { git, pushFromTeammate } from '../repo.ts';
import { openUi, runUi, showsSubject, sideBarIcon, subjects, type Ui } from '../ui.ts';
import { until } from '../vscode.ts';

const windows = process.platform === 'win32';
const [team, conflict] = await Promise.all([openUi('team', { terminal: true }), openUi('conflict', { terminal: true })]);

/** Writes the time, in milliseconds, to a file. Added after a command, it says when that was done. */
const stamp = (file: string) => windows ? `; [IO.File]::WriteAllText('${file}', [DateTimeOffset]::Now.ToUnixTimeMilliseconds())` : `; date +%s%3N > '${file}'`;

/** Runs a command in the terminal, and returns how long after it was done the graph showed the result. */
async function delay({ window, graph, root }: Ui, command: string, shown: string): Promise<number> {
	const file = join(root, 'done.txt');
	rmSync(file, { force: true });
	await window.type(command + stamp(file));
	// Asked every 50 ms, so the answer is at most that much too long.
	const at = await until(`the graph to show: ${shown}`, () => graph.evaluate<number>(`(${shown}) && Date.now()`));
	return at - Number(await until('the command to finish', () => readFileSync(file, 'utf8').trim()));
}

const row = (subject: string) => `[...document.querySelectorAll('.row:not(.leaving)')].find(row => row.querySelector('.subject').textContent === ${JSON.stringify(subject)})`;

check('the graph follows every Git command within a second', async () => {
	const { dir, remote, commits } = team;
	const steps: [name: string, command: string, shown: string, before?: () => void][] = [
		['commit', 'git commit --allow-empty -m "Typed here"', `${row('Typed here')}?.classList.contains('local')`],
		['push', 'git push -q origin login', `${row('Typed here')}.classList.contains('both')`],
		['fetch', 'git fetch -q', `${row('From Sam')}?.classList.contains('remote')`, () => pushFromTeammate(remote!, 'login', 'From Sam')],
		['merge', 'git merge -q', `${row('From Sam')}?.classList.contains('both')`],
		['amend', 'git commit -q --amend --allow-empty -m "Said better"', `!!${row('Said better')}`],
		['reset', 'git reset -q --hard HEAD~3', `!${row('Said better')} && !${row('Typed here')}?.classList.contains('head')`],
		['rebase', 'git rebase -q origin/main', `${row('Add login form')}.dataset.id !== '${commits.get('F1')}'`],
		['switch', 'git switch -q main', `document.getElementById('branch').value === 'main'`],
		['switch back', 'git switch -q login', `document.getElementById('branch').value === 'login'`],
		['new branch', 'git switch -q -c idea', `document.getElementById('branch').value === 'idea'`],
		['detach', 'git switch -q --detach', `document.getElementById('branch').selectedOptions[0].text.startsWith('detached @ ')`],
	];
	const times: string[] = [];
	const slow: string[] = [];
	for (const [name, command, shown, before] of steps) {
		before?.();
		const time = await delay(team, command, shown);
		times.push(`${name} ${time} ms`);
		if (time > 1000) slow.push(`${name} took ${time} ms`);
	}
	console.log(`        ${times.join(', ')}`);
	equal(slow, [], 'updates that took more than a second');
	// Noticing the end of a command is quicker than the backup, which first waits for files to be quiet.
	const usual = times.map(text => Number(/(-?\d+) ms/.exec(text)![1])).sort((a, b) => a - b)[Math.floor(times.length / 2)];
	assert(usual < 600, `updates usually took ${usual} ms, so the end of a command isn't what triggered them`);
	equal(await team.graph.locator('#branch').evaluate((select: HTMLSelectElement) => select.selectedOptions[0].text), `detached @ ${git(dir, 'rev-parse', 'HEAD').slice(0, 7)}`, 'detached');
});

check('commands that do not start with git, and other programs, are noticed too', async () => {
	const { dir, graph, window } = team;
	await window.type(windows ? 'function save { git commit -q --allow-empty -m $args[0] }' : 'save() { git commit -q --allow-empty -m "$1"; }');
	await window.type('save "By an alias"');
	await showsSubject(graph, 'By an alias');
	git(dir, 'commit', '-q', '--allow-empty', '-m', 'By another program');
	await showsSubject(graph, 'By another program');
	git(dir, 'pack-refs', '--all');
	git(dir, 'branch', '-f', 'login', 'HEAD');
	git(dir, 'switch', '-q', 'login');
	await until('the branch', async () => await graph.locator('#branch').inputValue() === 'login');
});

check('a commit made through VS Code itself shows up', async () => {
	const { dir, graph, window, window: { page } } = team;
	writeFileSync(join(dir, 'new.txt'), 'new\n');
	git(dir, 'add', 'new.txt');
	// By the command, because the Source Control view would hide the graph, and showing that again always reads it afresh.
	await window.settings({ 'git.useEditorAsCommitInput': false });
	await until('VS Code to see the new file', async () => (await sideBarIcon(page, 'Source Control').getAttribute('aria-label'))!.includes('pending'));
	await window.command('Git: Commit Staged');
	const input = page.locator('.quick-input-widget:visible .quick-input-box input').first();
	await until('the question for a message', async () => /message/i.test(await input.getAttribute('placeholder') ?? ''));
	await input.fill('From VS Code');
	await page.keyboard.press('Enter');
	await showsSubject(graph, 'From VS Code');
});

check('a rebase that stops: the dropdown is off, the graph stays live, and your commits stay in view', async () => {
	const { dir, graph, window } = conflict;
	const select = graph.locator('#branch');
	await window.type('git switch -q corners');
	await until('corners', async () => await select.inputValue() === 'corners');
	await window.type('git rebase green');
	await until('the dropdown to be off', () => select.isDisabled());
	await until('the dropdown to say so', () => select.evaluate((element: HTMLSelectElement) => element.selectedOptions[0].text === 'corners (rebasing)'));
	assert((await subjects(graph)).includes('Round corners'), 'the commits being rebased must stay in view');
	writeFileSync(join(dir, 'style.txt'), 'teal\n');
	await window.type('git add style.txt');
	await window.type('git rebase --continue');
	await until('the dropdown to be on again', () => select.isEnabled());
	equal(await select.inputValue(), 'corners', 'the branch, afterwards');
	const rows = await subjects(graph);
	equal([rows.filter(subject => subject === 'Round corners').length, rows.filter(subject => subject === 'Blue buttons').length], [1, 1], 'each commit once');

	for (const [operation, start] of [['merge', 'git merge main2'], ['cherry-pick', 'git cherry-pick main2'], ['revert', 'git revert --no-edit HEAD~2']]) {
		git(dir, 'branch', '-f', 'main2', 'blue');
		await window.type(start);
		await until(`the dropdown to be off during a ${operation}`, () => select.isDisabled());
		assert((await graph.locator('#note').innerText()).toLowerCase().includes(operation), `the note must name the ${operation}`);
		await window.type(`git ${operation} --abort`);
		await until('the dropdown to be on again', () => select.isEnabled());
	}
});

await runUi();
