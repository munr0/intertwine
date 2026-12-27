// The documents and the manifest against what is really there.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bugs } from '../bugs.ts';
import { assert, check, equal, run } from '../check.ts';
import { keybindings } from '../keybindings.ts';
import { project } from '../vscode.ts';

const read = (...path: string[]) => readFileSync(join(project, ...path), 'utf8');
const manifest = JSON.parse(read('package.json')) as { contributes: {
	keybindings: { command: string; key: string; mac: string }[];
	configurationDefaults: Record<string, string[]>;
	configuration: { properties: Record<string, { default: unknown }> };
} };

check('COVERAGE.md names only checks that exist', () => {
	const there = new Set(readdirSync(join(project, 'tools', 'checks')).flatMap(file =>
		[...read('tools', 'checks', file).matchAll(/^check\((['`])(?:\$\{seeds\} )?(.+?)\1,/gm)].map(([, , name]) => `\`${file.replace('.ts', '')}\` "${name}"`)));
	const named = read('COVERAGE.md').match(/`[\w-]+` "[^"]+"/g)!;
	assert(named.length > 80, `found only ${named.length} checks in COVERAGE.md`);
	equal(named.filter(name => !there.has(name)), [], 'checks that do not exist');
});

check('the settings have the defaults that Part 1 gives', () => {
	const defaults = Object.fromEntries(Object.entries(manifest.contributes.configuration.properties).map(([name, setting]) => [name, setting.default]));
	equal(defaults, { 'intertwine.trunk': '', 'intertwine.trunkContext': 10, 'intertwine.openOnGitCommand': true, 'intertwine.autoFetch': true, 'intertwine.fetchInterval': 5 }, 'defaults');
});

check('the keybindings are the generated ones, each with its macOS form', () => {
	for (const { key, mac } of manifest.contributes.keybindings) equal([key, mac], ['ctrl+alt+g', 'cmd+alt+g'], 'keys');
	equal(manifest.contributes.keybindings, keybindings, 'keybindings (run node tools/keybindings.ts)');
});

check('every shortcut also works from the Terminal', () => {
	// Unless VS Code is told to keep them, the shell gets them. On Windows it never does, so only CI on Linux would notice.
	const kept = manifest.contributes.configurationDefaults['terminal.integrated.commandsToSkipShell'];
	equal([...new Set(manifest.contributes.keybindings.map(({ command }) => command))], kept, 'commands');
});

check('every planted bug still fits the source', () => {
	// Otherwise nobody would know until the next `npm run prove`.
	equal(bugs.filter(bug => read(bug.file).split(bug.from).length !== 2).map(bug => bug.name), [], 'bugs that no longer fit');
	assert(bugs.length >= 10, 'too few bugs');
});

await run();
