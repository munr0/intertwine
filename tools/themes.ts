// Saves the theme colours that a real VS Code gives a webview, for the headless page that `verify` draws.
// Run it after using a new colour in style.css, or after changing the pinned version: node tools/themes.ts

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeTemp } from './repo.ts';
import { buildScenario } from './scenarios.ts';
import { project, until, Window } from './vscode.ts';

const themes = {
	dark: ['Default Dark Modern', 'vscode-dark'],
	light: ['Default Light Modern', 'vscode-light'],
	'hc-dark': ['Default High Contrast', 'vscode-high-contrast'],
	'hc-light': ['Default High Contrast Light', 'vscode-high-contrast-light'],
};

const used = [...new Set(readFileSync(join(project, 'src', 'webview', 'style.css'), 'utf8').match(/--vscode-[\w-]+/g))].sort();
const scenario = buildScenario('team');
const window = await Window.launch({ open: scenario.dir });
try {
	await window.command('Intertwine: Focus on Graph View');
	const graph = await window.graph();
	for (const [file, [theme, name]] of Object.entries(themes)) {
		await window.settings({ 'workbench.colorTheme': theme });
		await until(theme, () => graph.evaluate(name => document.body.classList.contains(name), name));
		const result = await graph.evaluate(names => ({
			body: document.body.className,
			variables: Object.fromEntries(names.map(name => [name, document.documentElement.style.getPropertyValue(name)]).filter(([, value]) => value)),
		}), used);
		writeFileSync(join(project, 'tools', 'themes', `${file}.json`), `${JSON.stringify(result, null, '\t')}\n`);
		console.log(file, result.body, Object.keys(result.variables).length, 'of', used.length);
	}
} finally {
	await window.close();
	removeTemp(scenario.root);
}
process.exit();
