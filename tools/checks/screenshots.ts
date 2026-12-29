// Fixed scenarios in a narrow and a normal size, some also maximized, in dark and light themes, compared with the saved pictures in tools/screenshots.
//
// After a change that is meant to look different: UPDATE=1 node tools/checks/screenshots.ts, then look at every
// new or changed picture before committing it. Failures leave the new picture and the difference in .tmp/screenshots.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import type { Graph } from '../../src/protocol.ts';
import { assert, check, run } from '../check.ts';
import { GraphPage, openBrowser, type Theme } from '../page.ts';
import { graphOf, removeTemp } from '../repo.ts';
import { buildScenario, type ScenarioName } from '../scenarios.ts';
import { project } from '../vscode.ts';

const update = !!process.env.UPDATE;
// Fonts differ between systems, so each has its own pictures.
const saved = join(project, 'tools', 'screenshots', process.platform);
const output = join(project, '.tmp', 'screenshots');

const sizes = { narrow: [300, 260], normal: [760, 300], maximized: [1500, 820] } as const;
type Act = (page: GraphPage, graph: Graph) => Promise<unknown>;

const shots: Record<string, { scenario: ScenarioName; act?: Act; themes?: Theme[]; maximized?: true }> = {
	team: { scenario: 'team', themes: ['dark', 'light', 'hc-dark', 'hc-light'], maximized: true },
	behind: { scenario: 'behind' },
	merges: { scenario: 'merges' },
	stacked: { scenario: 'stacked' },
	crowd: { scenario: 'crowd', maximized: true },
	pulls: { scenario: 'pulls' },
	continued: { scenario: 'continued' },
	rebased: { scenario: 'rebased' },
	fresh: { scenario: 'fresh' },
	detached: { scenario: 'detached' },
	alone: { scenario: 'alone' },
	stale: { scenario: 'team', act: (page, graph) => page.send({ type: 'graph', graph, answered: Infinity, repo: 'web', stale: { since: Date.UTC(2026, 0, 6, 14, 32), reason: 'Offline' } }) },
	unfolded: { scenario: 'team', act: page => page.page.locator('.row.fold').click() },
	details: { scenario: 'team', themes: ['dark', 'light', 'hc-dark', 'hc-light'], act: async (page, graph) => {
		await page.page.locator('.row', { hasText: 'Validate email' }).hover();
		await page.page.locator('#details').waitFor();
		const hash = graph.commits.find(commit => commit.subject === 'Validate email')!.hash;
		await page.send({ type: 'counted', hash, size: { files: 3, added: 24, deleted: 7 } });
	} },
};

const browser = await openBrowser();
const graphs = new Map<ScenarioName, Graph>();
for (const name of new Set(Object.values(shots).map(shot => shot.scenario))) {
	const scenario = buildScenario(name);
	graphs.set(name, await graphOf(scenario.dir));
	removeTemp(scenario.root);
}
rmSync(output, { recursive: true, force: true });

for (const [name, { scenario, act, themes = ['dark', 'light'] as Theme[], maximized }] of Object.entries(shots)) {
	check(name, async () => {
		const graph = graphs.get(scenario)!;
		const wrong: string[] = [];
		await Promise.all(themes.flatMap(theme => Object.entries(sizes).filter(([size]) => maximized || size !== 'maximized').map(async ([size, [width, height]]) => {
			const page = await GraphPage.open(browser, { theme, width, height });
			await page.show(graph);
			await act?.(page, graph);
			await page.still();
			const file = `${name}-${size}-${theme}.png`;
			const image = await page.page.screenshot({ animations: 'allow', caret: 'hide' });
			await page.close();
			const problem = compare(file, image);
			if (problem) wrong.push(`${file}: ${problem}`);
		})));
		assert(!wrong.length, wrong.sort().join('\n    '));
	});
}

function compare(file: string, image: Buffer): string | undefined {
	const reference = join(saved, file);
	const save = (folder: string, name: string, data: Buffer) => {
		mkdirSync(dirname(join(folder, name)), { recursive: true });
		writeFileSync(join(folder, name), data);
	};
	const now = PNG.sync.read(image);
	let problem = `no saved picture for ${process.platform}`;
	if (existsSync(reference)) {
		const before = PNG.sync.read(readFileSync(reference));
		if (before.width === now.width && before.height === now.height) {
			const difference = new PNG({ width: now.width, height: now.height });
			const changed = pixelmatch(before.data, now.data, difference.data, now.width, now.height, { threshold: 0.1 });
			if (!changed) return undefined;
			problem = `${changed} pixels differ`;
			save(output, file.replace('.png', '-difference.png'), PNG.sync.write(difference));
		} else {
			problem = 'the size differs';
		}
	}
	save(update ? saved : output, file, image);
	if (update) console.log(`        saved ${file} (${problem})`);
	return update ? undefined : problem;
}

await run(() => browser.close());
