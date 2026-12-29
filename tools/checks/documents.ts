// The manifest and the planted bugs against what is really there.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bugs } from '../bugs.ts';
import { assert, check, equal, run } from '../check.ts';
import { project } from '../vscode.ts';

const read = (...path: string[]) => readFileSync(join(project, ...path), 'utf8');
const manifest = JSON.parse(read('package.json')) as { contributes: {
	configuration: { properties: Record<string, { default: unknown }> };
} };

check('the settings have the defaults that SPEC.md gives', () => {
	const defaults = Object.fromEntries(Object.entries(manifest.contributes.configuration.properties).map(([name, setting]) => [name, setting.default]));
	equal(defaults, { 'intertwine.trunk': '', 'intertwine.trunkContext': 10, 'intertwine.openOnGitCommand': true, 'intertwine.fetchInterval': 5 }, 'defaults');
});

check('every planted bug still fits the source', () => {
	// Otherwise nobody would know until the next `npm run prove`.
	equal(bugs.filter(bug => read(bug.file).split(bug.from).length !== 2).map(bug => bug.name), [], 'bugs that no longer fit');
	assert(bugs.length >= 10, 'too few bugs');
});

await run();
