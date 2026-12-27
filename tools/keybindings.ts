// Writes the keybindings into package.json: node tools/keybindings.ts
//
// An extension can't ask VS Code what is open. Only the `when` clause of a keybinding knows, so there is one for each
// way the window can look, and it passes on the commands that bring that back. Where several fit, the last one counts,
// so each list goes from the general to the particular.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Around } from '../src/extension/focus.ts';
import { project } from './vscode.ts';

type Case = [when: string, around: Around];

const sideBar: Case[] = [
	['!sideBarVisible', { sideBar: 'workbench.action.closeSidebar' }],
	// Also for the tabs of other extensions, which can't all be named here.
	['sideBarVisible', { sideBar: 'workbench.view.explorer' }],
	...['search', 'scm', 'debug', 'extensions'].map((name): Case => [`sideBarVisible && activeViewlet == 'workbench.view.${name}'`, { sideBar: `workbench.view.${name}` }]),
];
const auxiliaryBar: Case[] = [
	['!auxiliaryBarVisible', { auxiliaryBar: 'workbench.action.closeAuxiliaryBar' }],
	['auxiliaryBarVisible', { auxiliaryBar: 'workbench.action.focusAuxiliaryBar' }],
];
const panel: Case[] = [
	['!panelVisible', { panel: 'workbench.action.closePanel', maximized: false }],
	['panelVisible && !panelMaximized', { maximized: false }],
	...Object.entries({ markers: 'markers.view', output: 'output', repl: 'repl.view' }).map(([name, view]): Case =>
		[`panelVisible && !panelMaximized && activePanel == 'workbench.panel.${name}'`, { panel: `workbench.panel.${view}.focus`, maximized: false }]),
	['panelVisible && panelMaximized', { maximized: true }],
];

export const keybindings = sideBar.flatMap(side => auxiliaryBar.flatMap(auxiliary => panel.map(bottom => ({
	command: 'intertwine.toggleFocusMode',
	key: 'ctrl+alt+g',
	mac: 'cmd+alt+g',
	args: { ...side[1], ...auxiliary[1], ...bottom[1] },
	when: [side, auxiliary, bottom].map(([when]) => when).join(' && '),
}))));

if (import.meta.main) {
	const file = join(project, 'package.json');
	const manifest = JSON.parse(readFileSync(file, 'utf8')) as { contributes: { keybindings: unknown } };
	manifest.contributes.keybindings = keybindings;
	writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
}
