// What the checks in a real window share.

import { join } from 'node:path';
import type { Frame } from 'playwright';
import { run } from './check.ts';
import { removeTemp } from './repo.ts';
import { buildScenario, type Scenario, type ScenarioName } from './scenarios.ts';
import { project, until, Window, type LaunchOptions } from './vscode.ts';

export interface Ui extends Scenario { window: Window; graph: Frame }

const opened: { window: Window; scenario: Scenario; name: string }[] = [];

/** Opens a scenario in a real window, with the graph showing. */
export async function openUi(name: ScenarioName, options: Partial<LaunchOptions> & { prepare?: (scenario: Scenario) => void; show?: boolean } = {}): Promise<Ui> {
	const { prepare, show = true, ...launch } = options;
	const scenario = buildScenario(name);
	prepare?.(scenario);
	const window = await Window.launch({ open: scenario.dir, size: { width: 1400, height: 900 }, ...launch });
	opened.push({ window, scenario, name: `${name}-${opened.length + 1}` });
	return { ...scenario, window, graph: show ? await showGraph(window) : undefined! };
}

export async function showGraph(window: Window): Promise<Frame> {
	await window.command('Intertwine: Focus on Graph View');
	const graph = await window.graph();
	await until('the graph or a message', () => graph.locator('.row, #empty:visible').count());
	return graph;
}

export function subjects(graph: Frame): Promise<string[]> {
	return graph.locator('.row .subject').allInnerTexts();
}

/** Runs the checks, saves a screenshot of every window when one fails, and closes them all at the end. */
export async function runUi(): Promise<never> {
	return run(
		async () => {
			await Promise.all(opened.map(async ({ window, scenario }) => {
				await window.close();
				removeTemp(scenario.root);
			}));
		},
		async check => {
			for (const { window, name } of opened) {
				const file = join(project, '.tmp', 'failures', `${check.replace(/\W+/g, '-').slice(0, 60)}-${name}.png`);
				await window.screenshot(file).catch(() => undefined);
				console.log(`    see ${file}`);
				await window.command('Notifications: Show Notifications').catch(() => undefined);
				const messages = await window.page.locator('.notifications-center .notification-list-item-message').allInnerTexts();
				// Back to how it was, for the checks that follow.
				await window.command('Notifications: Hide Notifications').catch(() => undefined);
				if (messages.length) console.log(`    notifications: ${messages.join(' | ')}`);
			}
		},
	);
}
