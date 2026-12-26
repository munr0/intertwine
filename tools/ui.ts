// What the checks in a real window share.

import { join } from 'node:path';
import type { Frame } from 'playwright';
import { run } from './check.ts';
import { removeTemp } from './repo.ts';
import { buildScenario, type Scenario, type ScenarioName } from './scenarios.ts';
import { PINNED, project, until, Window, type LaunchOptions } from './vscode.ts';

export interface Ui extends Scenario { window: Window; graph: Frame }

const opened: { window: Window; scenario: Scenario; name: string }[] = [];

/** Opens a scenario in a real window, with the graph showing, and a terminal beside it if asked. */
export async function openUi(name: ScenarioName, options: Partial<LaunchOptions> & { prepare?: (scenario: Scenario) => void; show?: boolean; terminal?: boolean } = {}): Promise<Ui> {
	const { prepare, show = true, terminal = false, ...launch } = options;
	const scenario = buildScenario(name);
	prepare?.(scenario);
	const window = await Window.launch({ open: scenario.dir, size: { width: 1400, height: 900 }, ...launch });
	opened.push({ window, scenario, name: `${name}-${opened.length + 1}` });
	if (!show) return { ...scenario, window, graph: undefined! };
	await showGraph(window);
	// Beside the graph, because a terminal in another panel tab would hide it.
	if (terminal) {
		await (await window.graph()).getByRole('button', { name: 'Move Terminal' }).click();
		const home = window.page.locator('.part.panel .composite-bar .action-label', { hasText: 'Terminal' });
		await until('the Terminal to move', async () => !await home.count());
		// It usually opens a terminal by itself. Asking for one too soon would make a second.
		await window.page.locator('.terminal-wrapper.active').first().waitFor({ timeout: 3000 }).catch(() => undefined);
		await window.focusTerminal();
	}
	// The page can be made anew when views move, so look for it again.
	return { ...scenario, window, graph: await showGraph(window) };
}

export async function showGraph(window: Window): Promise<Frame> {
	await window.command('Intertwine: Focus on Graph View');
	const graph = await window.graph();
	await until('the graph or a message', () => graph.locator('.row, #empty:visible').count());
	return graph;
}

/** Waits until what `look` sees has stayed the same for half a second. */
export async function steady(what: string, look: () => Promise<unknown>): Promise<void> {
	const see = async () => JSON.stringify(await look());
	let last = await see();
	let since = Date.now();
	await until(what, async () => {
		const now = await see();
		if (now !== last) since = Date.now();
		last = now;
		return Date.now() - since > 500;
	});
}

export function subjects(graph: Frame): Promise<string[]> {
	return graph.locator('.row:not(.leaving) .subject').allInnerTexts();
}

export function showsSubject(graph: Frame, subject: string, timeout?: number): Promise<boolean> {
	return until(`"${subject}" in the graph`, async () => (await subjects(graph)).includes(subject), timeout);
}

/** Runs the checks, saves a screenshot of every window when one fails, and closes them all at the end. */
export async function runUi(cleanup?: () => void): Promise<never> {
	return run(
		async () => {
			await Promise.all(opened.map(async ({ window, scenario }) => {
				await window.close();
				removeTemp(scenario.root);
			}));
			cleanup?.();
		},
		async check => {
			for (const { window, name } of opened) {
				const file = join(project, '.tmp', 'failures', `${check.replace(/\W+/g, '-').slice(0, 60)}-${name}-${process.env.VSCODE_VERSION ?? PINNED}.png`);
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
