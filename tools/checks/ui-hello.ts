import { check, run } from '../check.ts';
import { removeTemp } from '../repo.ts';
import { buildScenario } from '../scenarios.ts';
import { Window } from '../vscode.ts';

const scenario = buildScenario('team');
const window = await Window.launch({ open: scenario.dir });

check('a command from the extension runs in a real window', async () => {
	await window.command('Hello World');
	await window.page.getByText('Hello World from Intertwine!').first().waitFor();
});

check('commands typed in the terminal run', async () => {
	await window.type('git status');
	await window.page.locator('.xterm-rows').getByText("ahead of 'origin/login' by 2").waitFor();
});

await run(async () => {
	await window.close();
	removeTemp(scenario.root);
});
