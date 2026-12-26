// The packaged .vsix, installed in a clean VS Code profile, with nothing loaded from this project's source.

import { resolveCliArgsFromVSCodeExecutablePath } from '@vscode/test-electron';
import { spawnSync } from 'node:child_process';
import { cpSync, readdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { assert, check, equal } from '../check.ts';
import { removeTemp, tempDir } from '../repo.ts';
import { openUi, runUi, subjects, type Ui } from '../ui.ts';
import { executable, project, until } from '../vscode.ts';

const copy = tempDir('package');
const profile = tempDir('clean');
let ui: Ui;

function run(command: string, args: string[], cwd = copy): string {
	// Windows starts a .cmd file only through a shell, which needs everything quoted.
	const { status, stdout, stderr } = command.endsWith('.cmd')
		? spawnSync([command, ...args].map(part => `"${part}"`).join(' '), { cwd, encoding: 'utf8', shell: true })
		: spawnSync(command, args, { cwd, encoding: 'utf8' });
	assert(status === 0, `${command} ${args.join(' ')} failed:\n${stdout}${stderr}`);
	return stdout;
}

check('vsce makes a package with only what is needed', () => {
	// In a copy, because packaging builds again, and other checks are using the build in this folder.
	for (const name of readdirSync(project)) {
		if (!/^(\.git|\.tmp|\.vscode-test|node_modules|dist)$/.test(name)) cpSync(join(project, name), join(copy, name), { recursive: true });
	}
	symlinkSync(join(project, 'node_modules'), join(copy, 'node_modules'), 'junction');
	const vsce = join(project, 'node_modules', '@vscode', 'vsce', 'vsce');
	run(process.execPath, [vsce, 'package', '--no-dependencies', '--out', 'intertwine.vsix']);
	const files = run(process.execPath, [vsce, 'ls', '--no-dependencies']).trim().split(/\r?\n/).filter(line => !line.includes(' ')).sort();
	const wanted = ['CHANGELOG.md', 'LICENSE', 'README.md', 'dist/extension.cjs', 'dist/webview.css', 'dist/webview.js', 'package.json'];
	equal(files.filter(file => !file.startsWith('media/')), wanted, 'files in the package');
});

check('it installs in a clean profile, and the graph works', async () => {
	const [cli, ...args] = resolveCliArgsFromVSCodeExecutablePath(await executable());
	const own = args.filter(arg => !/^--(extensions|user-data)-dir/.test(arg));
	const folders = [`--extensions-dir=${join(profile, 'extensions')}`, `--user-data-dir=${join(profile, 'user-data')}`];
	run(cli, [...own, ...folders, '--install-extension', join(copy, 'intertwine.vsix')]);
	assert(run(cli, [...own, ...folders, '--list-extensions']).includes('munr0.intertwine'), 'it is not installed');

	ui = await openUi('rebase', { extension: null, profile, terminal: true });
	const { graph, window } = ui;
	assert((await subjects(graph)).includes('Highlight matches'), 'the graph is not there');
	await window.type('git commit --allow-empty -m "From the package"');
	await until('the new commit', async () => (await subjects(graph)).includes('From the package'));
	await window.type('git rebase origin/main');
	await until('the rebase', async () => (await subjects(graph)).indexOf('Add rate limiter') === 4);
	await window.command('Intertwine: Toggle Focus Mode');
	await until('focus mode', () => window.page.evaluate(() => !document.querySelector('.part.editor')!.getBoundingClientRect().height));
});

await runUi(() => {
	unlinkSync(join(copy, 'node_modules'));
	removeTemp(copy);
});
