// Section 4, and how rows look and behave, on the real page in a headless browser.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, check, equal, run } from '../check.ts';
import { GraphPage, openBrowser } from '../page.ts';
import { graphOfHistory, random, randomHistory } from '../random.ts';
import { graphOf, removeTemp } from '../repo.ts';
import { checkPicture } from '../rules.ts';
import { buildScenario, scenarios, type Scenario, type ScenarioName } from '../scenarios.ts';
import { project, until } from '../vscode.ts';

const browser = await openBrowser();
const built = new Map<ScenarioName, Scenario>();

async function load(name: ScenarioName, options?: Parameters<typeof graphOf>[1]) {
	const scenario = built.get(name) ?? buildScenario(name);
	built.set(name, scenario);
	return { graph: await graphOf(scenario.dir, options), hash: (commit: string) => scenario.commits.get(commit)! };
}

/** Opens a page that shows a scenario. */
async function open(name: ScenarioName, options?: Parameters<typeof GraphPage.open>[1]) {
	const { graph, hash } = await load(name);
	const graphPage = await GraphPage.open(browser, options);
	await graphPage.show(graph);
	const { page } = graphPage;
	return { graph, hash, graphPage, page, row: (commit: string) => page.locator(`.row[data-id="${hash(commit)}"]`) };
}

check('every colour comes from the theme', () => {
	const css = readFileSync(join(project, 'src', 'webview', 'style.css'), 'utf8').replace(/\/\*.*?\*\//gs, '');
	const own = css.split('\n').filter(line => /:[^;]*(#[\da-f]{3,8}\b|\b(rgb|hsl|hwb|lab|lch|oklab|oklch)a?\(|\b(white|black|gr[ae]y|red|green|blue|orange|yellow|purple)\b)/i.test(line.replace(/var\(--[\w-]+/g, '')));
	equal(own, [], 'colours of its own');
});

const seeds = Number(process.env.SEEDS ?? 120);
const firstSeed = Number(process.env.SEED ?? 1);

check(`${seeds} random graphs, as drawn, follow every rule`, async () => {
	await Promise.all([0, 1, 2, 3].map(async worker => {
		// Wide enough that lanes are never squeezed.
		const page = await GraphPage.open(browser, { width: 1600 });
		for (let seed = firstSeed + worker; seed < firstSeed + seeds; seed += 4) {
			const graph = graphOfHistory(randomHistory(random(seed)), seed % 3 ? 10 : 2);
			await page.show({ ...graph, root: `repo ${seed}` });
			const picture = await page.picture();
			try {
				checkPicture(graph, picture);
			} catch (error) {
				throw new Error(`SEED=${seed} SEEDS=1: ${(error as Error).message}`, { cause: error });
			}
		}
		await page.close();
	}));
});

check('every scenario, as drawn, follows every rule', async () => {
	const page = await GraphPage.open(browser, { width: 1600 });
	for (const name of Object.keys(scenarios) as ScenarioName[]) {
		if (name === 'empty' || name === 'folder') continue;
		const { graph } = await load(name);
		await page.show(graph);
		try {
			checkPicture(graph, await page.picture());
		} catch (error) {
			throw new Error(`${name}: ${(error as Error).message}`, { cause: error });
		}
	}
	await page.close();
});

check('one commit 300 behind does not show 300 rows, and the fold opens and closes', async () => {
	const { graph, hash, graphPage, page } = await open('behind');
	const rows = page.locator('.row');
	// Your commit, trunk's tip, the fold, the fork and 10 below it, and the row that says history goes on.
	equal(await rows.count(), 1 + 1 + 1 + 1 + 10 + 1, 'rows');
	const fold = page.locator('.row.fold');
	equal(await fold.innerText(), '299 commits on origin/main', 'fold');
	await fold.click();
	await graphPage.still();
	equal(await rows.count(), 15 + 299, 'rows when open');
	equal(await fold.getAttribute('aria-expanded'), 'true', 'aria-expanded');
	checkPicture(graph, await graphPage.picture(), new Set([`fold:${hash('T31')}`]));
	await fold.focus();
	await page.keyboard.press('ArrowLeft');
	await graphPage.still();
	equal(await rows.count(), 15, 'rows when closed again');
	assert((await rows.last().innerText()).includes('Older history is not shown'), 'the last row must say that history goes on');
	await page.close();
});

check('history that a limit cut off is said in the graph', async () => {
	const { graph } = await load('behind', { limit: 40 });
	const page = await GraphPage.open(browser);
	await page.show(graph);
	equal(await page.page.locator('.row.fold').innerText(), '299 commits on origin/main', 'the fold counts commits that were not loaded');
	await page.page.locator('.row.fold').click();
	const texts = await page.page.locator('.row.gap').allInnerTexts();
	assert(/^\d+ more commits are not shown$/.test(texts[0]), `the gap says "${texts[0]}"`);
	await page.close();
});

check('sync state is drawn on every commit and line', async () => {
	const { graph, hash } = await load('team');
	const faint: Record<string, number> = {};
	for (const theme of ['dark', 'light', 'hc-dark', 'hc-light'] as const) {
		const page = await GraphPage.open(browser, { theme });
		await page.show(graph);
		const style = async (commit: string) => page.page.evaluate(hash => {
			const face = getComputedStyle(document.querySelector(`#dots > [data-id="${hash}"] .face`)!);
			const line = getComputedStyle(document.querySelector(`#edges > [data-from="${hash}"]`)!);
			return { dashed: face.strokeDasharray !== 'none', filled: face.fillOpacity === '1', opacity: Number(face.opacity), lineDashed: line.strokeDasharray !== 'none', lineOpacity: Number(line.opacity) };
		}, hash(commit));
		equal(await style('F2'), { dashed: false, filled: true, opacity: 1, lineDashed: false, lineOpacity: 1 }, `${theme}: local and pushed`);
		equal(await style('F4'), { dashed: true, filled: false, opacity: 1, lineDashed: true, lineOpacity: 1 }, `${theme}: local only`);
		const remote = await style('S2');
		equal([remote.dashed, remote.filled, remote.lineDashed], [false, true, false], `${theme}: remote only`);
		assert(remote.opacity > 0.2 && remote.opacity < 0.7 && remote.lineOpacity === remote.opacity, `${theme}: remote only must be translucent, not ${remote.opacity}`);
		faint[theme] = remote.opacity;
		await page.close();
	}
	assert(faint['hc-dark'] > faint.dark && faint['hc-light'] > faint.light, 'high contrast themes need it stronger');
});

check('each row has its branch colour, author and subject', async () => {
	const { graph, page } = await open('team');
	const rows = await page.locator('.row').evaluateAll(rows => rows.map(row => {
		const dot = document.querySelector<SVGGElement>(`#dots > [data-id="${row.getAttribute('data-id')!}"]`)!;
		return {
			id: row.getAttribute('data-id')!, subject: row.querySelector('.subject')!.textContent, author: row.querySelector('.author')?.textContent,
			colour: getComputedStyle(dot.querySelector('.face')!).stroke,
		};
	}));
	for (const commit of graph.commits.filter(commit => !commit.gap)) {
		const row = rows.find(row => row.id === commit.hash);
		if (row) equal([row.subject, row.author], [commit.subject, commit.author], 'text');
	}
	const colourAt = (name: string) => rows.find(row => row.id === graph.branches.find(branch => branch.name === name)!.hash)!.colour;
	const colours = ['origin/main', 'login', 'login-wide', 'origin/sam/login-tests'].map(colourAt);
	equal(new Set(colours).size, 4, `four branches need four colours, not ${colours.join(' ')}`);
	await page.close();
});

check('long branch names are shortened and never push the subject out of view', async () => {
	const { graph } = await load('crowd');
	for (const width of [280, 420, 760, 1500]) {
		const page = await GraphPage.open(browser, { width });
		await page.show(graph);
		const bad = await page.page.locator('.row').evaluateAll((rows, width) => rows.flatMap(row => {
			const subject = row.querySelector('.subject')!.getBoundingClientRect();
			const visible = Math.min(subject.right, width) - subject.left;
			return visible >= width * 0.25 ? [] : [`${row.textContent}: ${Math.round(visible)} px`];
		}), width);
		equal(bad, [], `subjects with too little room at ${width} px`);
		const cut = await page.page.locator('.branch').evaluateAll(labels => labels.some(label => { const start = getComputedStyle(label).display === 'flex' ? label.querySelector('.start')! : label; return start.scrollWidth > start.clientWidth && getComputedStyle(start).textOverflow === 'ellipsis'; }));
		// At 1500 px they all fit.
		equal(cut, width < 1500, `whether a long name was shortened at ${width} px`);
		const shownStart = await page.page.locator('.branch.long').first().evaluate(label => label.getBoundingClientRect().left <= label.firstElementChild!.getBoundingClientRect().left && label.firstElementChild!.getBoundingClientRect().width > 20);
		assert(shownStart, `the start of a long name is gone at ${width} px`);
		if (width >= 690) {
			// What can be read of each name: as much of its start as fits, and its end.
			const read = await page.page.locator('.branch').evaluateAll(labels => labels.map(label => {
				const [start, end] = [label.querySelector('.start'), label.querySelector('.end')];
				return start ? `${start.textContent.slice(0, Math.floor(start.textContent.length * start.clientWidth / start.scrollWidth) - 1)}…${end!.textContent}` : label.textContent;
			}));
			equal(read.filter((name, i) => read.indexOf(name) !== i), [], `different branches that look the same at ${width} px`);
		}
		assert(await page.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `the page scrolls sideways at ${width} px`);
		await page.close();
	}
});

check('hovering shows the details, and they never stay behind', async () => {
	const { graph, hash, graphPage, page, row } = await open('team', { height: 600 });
	const card = page.locator('#details');
	await row('F2').hover();
	await card.waitFor();
	const text = await card.innerText();
	for (const part of [hash('F2').slice(0, 7), 'Ada Park', '2 days ago (6 January 2026', 'never sees one it would only reject', 'origin/login']) {
		assert(text.replace(/\s+/g, ' ').includes(part), `the details lack "${part}": ${text}`);
	}
	const asked = async () => (await graphPage.posted()).flatMap(message => message.type === 'count' ? message.hash : []);
	await until('the question how much it changed', async () => (await asked()).includes(hash('F2')));
	await graphPage.send({ type: 'counted', hash: hash('F3'), size: { files: 9, added: 9, deleted: 9 } });
	assert(!(await card.innerText()).includes('9 files changed'), 'it shows the size of another commit');
	await graphPage.send({ type: 'counted', hash: hash('F2'), size: { files: 1, added: 12, deleted: 0 } });
	assert((await card.innerText()).includes('\n1 file changed, 12 insertions(+)\n'), `the details lack the size: ${await card.innerText()}`);
	// Only the card gets narrower: a window that changes size closes it.
	equal(await card.evaluate(card => {
		const parts = [...card.querySelectorAll('.hash, .added')];
		const split = Array.from({ length: 24 }, (_, i) => 200 + i * 5).filter(width => {
			card.style.maxWidth = `${width}px`;
			return parts.length !== 2 || parts.some(part => part.getClientRects().length !== 1 && new Set([...part.getClientRects()].map(({ top }) => top)).size !== 1);
		});
		card.style.maxWidth = '';
		return split;
	}), [], 'widths at which the hash, or a number and what it counts, are split over two lines');

	await row('F3').hover();
	await page.waitForFunction(hash => document.getElementById('details')!.dataset.hash === hash, hash('F3'));
	assert((await card.innerText()).includes('9 files changed, 9 insertions(+), 9 deletions(-)'), 'a size that is known already must show at once');
	const [cardBox, rowBox] = [await card.boundingBox(), await row('F3').boundingBox()];
	assert(cardBox!.y >= rowBox!.y + rowBox!.height - 1 || cardBox!.y + cardBox!.height <= rowBox!.y + 1, 'the details cover their own row');

	await graphPage.send({ type: 'counted', hash: hash('F3') });
	assert(await card.locator('.size').isHidden(), 'a size that can not be known must leave no empty line');

	await row('F3').click();
	await card.waitFor({ state: 'hidden' });
	await page.waitForTimeout(500);
	assert(await card.isHidden(), 'the details came back after a click');
	equal((await graphPage.posted()).at(-1), { type: 'open', hash: hash('F3') }, 'clicking opens the commit');

	const hides: Record<string, () => Promise<unknown>> = {
		'leaving the row': () => page.mouse.move(400, 595),
		scrolling: () => page.mouse.wheel(0, 100),
		Escape: async () => { await page.keyboard.press('Escape'); },
		'a new graph': () => graphPage.show({ ...graph }),
	};
	await page.setViewportSize({ width: 760, height: 300 });
	for (const [name, act] of Object.entries(hides)) {
		await page.mouse.move(400, 295);
		await page.locator('#scroll').evaluate(element => { element.scrollTop = 0; });
		await row('F4').focus();
		await row('F2').hover();
		await card.waitFor();
		await act();
		await page.waitForTimeout(150);
		assert(await card.isHidden(), `the details stayed after ${name}`);
	}
	await page.close();
});

check('the details show code as code, and never as HTML', async () => {
	const { graph, hash } = await load('team');
	const message = 'Bump `krilla` and <b>hayro</b> (#9022)\n\nSo is `<i>this</i>`, but not a lone `.';
	const graphPage = await GraphPage.open(browser);
	await graphPage.show({ ...graph, commits: graph.commits.map(commit => commit.hash === hash('F2') ? { ...commit, message } : commit) });
	await graphPage.page.locator(`.row[data-id="${hash('F2')}"]`).hover();
	const text = graphPage.page.locator('#details .message');
	await text.waitFor();
	equal(await text.locator('code').allInnerTexts(), ['krilla', '<i>this</i>'], 'code');
	equal(await text.locator('.paragraph').allTextContents(), ['Bump krilla and <b>hayro</b> (#9022)', 'So is <i>this</i>, but not a lone `.'], 'text');
	await graphPage.close();
});

check('rows that move under a pointer that is still do not open details', async () => {
	const { graph, hash, graphPage, page } = await open('team');
	await page.locator(`.row[data-id="${hash('F2')}"]`).hover();
	await page.locator('#details').waitFor();
	// A branch above it goes away, so everything below that moves up.
	await graphPage.show({ ...graph, commits: graph.commits.filter(commit => commit.hash !== hash('P1')), branches: graph.branches.filter(branch => branch.name !== 'login-wide') });
	await page.waitForTimeout(600);
	assert(await page.locator('#details').isHidden(), 'an update opened the details of whatever came up under the pointer');
	const { x, y } = (await page.locator('.row:not(.leaving)').nth(1).boundingBox())!;
	await page.mouse.move(x + 200, y + 10);
	await page.locator('#details').waitFor();
	await page.close();
});

check('a very long message can be read to its end, and never blocks the rows below', async () => {
	const { graph, hash } = await load('team');
	const long = { ...graph, commits: graph.commits.map(commit => commit.hash === hash('F3') ? { ...commit, message: `${'A line of text\n'.repeat(80)}the end` } : commit) };
	// The size of the graph beside a terminal, in a panel that hasn't been made any bigger.
	const graphPage = await GraphPage.open(browser, { width: 395, height: 190 });
	const { page } = graphPage;
	await graphPage.show(long);
	const row = (name: string) => page.locator(`.row[data-id="${hash(name)}"]`);
	const card = page.locator('#details');
	const shows = (name: string) => page.waitForFunction(hash => { const card = document.getElementById('details')!; return !card.hidden && card.dataset.hash === hash; }, hash(name));
	const middle = async (name: string) => { const box = (await row(name).boundingBox())!; return [box.x + 150, box.y + box.height / 2] as const; };
	const atEnd = () => card.evaluate(card => [card.querySelector('.message')!, card].every(part => part.scrollTop + part.clientHeight >= part.scrollHeight - 1));

	await page.mouse.move(...await middle('F3'));
	await shows('F3');
	const box = (await card.boundingBox())!;
	assert(box.y >= 0 && box.y + box.height <= 190, 'the details go past the edge of the view');
	const top = await page.locator('#scroll').evaluate(element => element.scrollTop);
	await page.mouse.wheel(0, 5000);
	await until('the end of the message', atEnd);
	equal(await page.locator('#scroll').evaluate(element => element.scrollTop), top, 'the wheel reads the message before it moves the graph');

	// Straight down, over the card: the rows there work as if it weren't there.
	await page.mouse.move(...await middle('P1'), { steps: 4 });
	await shows('P1');
	await page.mouse.move(...await middle('F2'), { steps: 4 });
	await page.mouse.down();
	await page.mouse.up();
	equal((await graphPage.posted()).at(-1), { type: 'open', hash: hash('F2') }, 'a click below the card');
	assert(await card.isHidden(), 'the details stayed after a click');
	await page.close();
});

check('ordinary details fit in the side bar, and beside a terminal in a panel', async () => {
	await Promise.all([[300, 720], [395, 190]].map(async ([width, height]) => {
		const { page } = await open('team', { width, height });
		const cut: string[] = [];
		for (const row of await page.locator('.row:not(.fold, .gap)').all()) {
			await row.scrollIntoViewIfNeeded();
			await row.hover();
			await page.locator('#details').waitFor();
			if (await page.locator('#details.long').count()) cut.push(await row.locator('.subject').innerText());
			const hidden = await page.locator('#details .facts').evaluateAll(facts => facts.filter(fact => {
				const [box, card] = [fact.getBoundingClientRect(), fact.parentElement!.getBoundingClientRect()];
				return box.top < Math.max(card.top, 0) || box.bottom > Math.min(card.bottom, innerHeight);
			}).map(fact => fact.textContent));
			equal(hidden, [], `facts out of view, for ${await row.locator('.subject').innerText()}`);
			await page.keyboard.press('Escape');
		}
		// A subject, a blank line and two more lines are already a lot for a card in 190 pixels. Only the message gives way.
		equal(cut.filter(subject => height > 190 || subject !== 'Validate email'), [], 'commits whose details were cut off');
		await page.close();
	}));
});

check('everything works from the keyboard', async () => {
	const { graph, hash, graphPage, page } = await open('team', { height: 240 });
	const focused = () => page.evaluate(() => document.activeElement?.getAttribute('data-id'));
	// The pointer rests on the graph, as it does on most desks, so rows also slide out from under it.
	await page.mouse.move(300, 150);
	await page.waitForTimeout(500);
	await page.keyboard.press('Tab');
	for (let i = 0; i < 5 && await focused() !== hash('F4'); i++) await page.keyboard.press('Tab');
	equal(await focused(), hash('F4'), 'Tab reaches the first row');
	await page.keyboard.press('ArrowDown');
	equal(await focused(), hash('F3'), 'down');
	await page.locator('#details').waitFor();
	assert((await page.locator('#details').innerText()).includes(hash('F3').slice(0, 7)), 'focus shows the details');
	// All the way down and up again, which scrolls the list.
	for (const key of ['ArrowDown', 'ArrowUp']) {
		for (let last = ''; last !== await focused();) {
			last = (await focused())!;
			if (!/^(fold|gap):/.test(last)) {
				await until(`the details of ${last.slice(0, 9)}, after ${key}`, () => page.evaluate(hash => {
					const [card, row] = [document.getElementById('details')!, document.activeElement!.getBoundingClientRect()];
					const box = card.getBoundingClientRect();
					return !card.hidden && card.dataset.hash === hash && box.top >= 0 && box.bottom <= innerHeight && (box.top >= row.bottom - 1 || box.bottom <= row.top + 1);
				}, last), 3000);
			}
			await page.keyboard.press(key);
		}
	}
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Escape');
	assert(await page.locator('#details').isHidden(), 'Escape hides them');
	await page.keyboard.press('Enter');
	equal((await graphPage.posted()).at(-1), { type: 'open', hash: hash('F3') }, 'Enter opens the commit');
	await page.keyboard.press('End');
	assert((await focused())?.startsWith('gap:'), 'End goes to the last row');
	assert(await page.evaluate(() => { const box = document.activeElement!.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; }), 'the focused row must be in view');
	await page.keyboard.press('Home');
	equal(await focused(), hash('F4'), 'Home');
	while (!(await focused())?.startsWith('fold:')) await page.keyboard.press('ArrowDown');
	const rows = await page.locator('.row').count();
	await page.keyboard.press('Enter');
	assert(await page.locator('.row').count() > rows, 'Enter opens a fold');
	const outline = await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle);
	equal(outline, 'solid', 'focus is visible');

	// Trunk gets a new commit, which moves the row in the list. The row keeps the focus.
	const [tip, above] = [graph.trunk!.hash, 'f'.repeat(40)];
	const moved = structuredClone(graph);
	const at = moved.commits.findIndex(commit => commit.hash === tip);
	moved.commits.splice(at, 0, { ...moved.commits[at], hash: above, parents: [tip], subject: 'New on trunk' });
	moved.trunk!.hash = above;
	moved.branches.find(branch => branch.name === moved.trunk!.name)!.hash = above;
	await page.keyboard.press('Home');
	for (let last = ''; last !== await focused(); await page.keyboard.press('ArrowDown')) {
		last = (await focused())!;
		await graphPage.send({ type: 'graph', graph: moved, answered: Infinity });
		equal([await page.locator('.row:not(.leaving)', { hasText: 'New on trunk' }).count(), await page.locator(`.row[data-id="${last}"]:focus`).count()], [1, 1], `new trunk row, and focus on ${last}`);
		await graphPage.send({ type: 'graph', graph, answered: Infinity });
	}
	await graphPage.still();
	// The focused commit goes away: focus moves to what took its place, not to nowhere.
	await page.keyboard.press('Home');
	await graphPage.show({ ...graph, head: { ...graph.head, hash: hash('F3') }, branches: graph.branches.map(branch => branch.name === 'login' ? { ...branch, hash: hash('F3') } : branch), commits: graph.commits.filter(commit => commit.hash !== hash('F4')) });
	equal(await focused(), graph.commits.filter(commit => commit.hash !== hash('F4'))[0].hash, 'focus after its commit went away');
	await page.close();
});

check('the dropdown lists branches in order, and the arrow keys only browse', async () => {
	const { graph, graphPage, page } = await open('team');
	const select = page.locator('#branch');
	equal(await select.locator('option').allInnerTexts(), ['login-wide', 'login', 'main'], 'branches, most recently committed first');
	equal(await select.inputValue(), 'login', 'the checked-out branch');
	const switches = async () => (await graphPage.posted()).flatMap(message => message.type === 'switch' ? message.branch : []);
	await select.focus();
	await page.keyboard.press('ArrowDown');
	equal(await switches(), [], 'an arrow key must not check anything out');
	equal(await select.inputValue(), 'main', 'the arrow key browses');
	await page.keyboard.press('Escape');
	equal(await select.inputValue(), 'login', 'Escape goes back');
	await page.keyboard.press('ArrowUp');
	await page.keyboard.press('Enter');
	equal(await switches(), ['login-wide'], 'Enter checks it out');
	await graphPage.show(graph);
	equal(await select.inputValue(), 'login', 'the real branch, when the switch did not happen');
	await select.selectOption('main');
	equal((await switches()).at(-1), 'main', 'picking from the list checks it out');
	await select.selectOption('login');
	equal((await switches()).at(-1), 'login', 'changing your mind before the switch is done');
	await graphPage.show({ ...graph, head: { ...graph.head, branch: 'main' } }, 1);
	equal(await select.inputValue(), 'login', 'a graph from before the last pick must not undo it');
	await graphPage.show(graph);

	await graphPage.show({ ...graph, locals: [{ name: 'login' }, { name: 'main', worktree: 'C:/other' }] });
	equal(await select.locator('option:disabled').allInnerTexts(), ['main (in C:/other)'], 'a branch in another worktree');
	const { branch, ...head } = graph.head;
	await graphPage.show({ ...graph, head });
	equal([branch, await select.locator('option').first().innerText(), await select.inputValue()], ['login', `detached @ ${head.hash.slice(0, 7)}`, ''], 'detached');
	for (const operation of ['rebase', 'am', 'merge', 'cherry-pick', 'revert', 'bisect'] as const) {
		await graphPage.show({ ...graph, operation });
		assert(await select.isDisabled(), `the dropdown must be off during a ${operation}`);
		assert((await page.locator('#note').innerText()).toLowerCase().includes(operation), 'and say why');
	}
	await page.close();
});

check('a note above the list never moves it', async () => {
	const { graph } = await load('team');
	for (const width of [300, 395, 760]) {
		const page = await GraphPage.open(browser, { width });
		await page.show(graph);
		const top = () => page.page.locator('#scroll').evaluate(list => list.getBoundingClientRect().top);
		const before = await top();
		for (const operation of ['rebase', 'cherry-pick'] as const) {
			await page.show({ ...graph, operation });
			equal(await top(), before, `the top of the list at ${width} px, during a ${operation}`);
			assert(await page.page.locator('#note').evaluate(note => note.scrollWidth <= note.clientWidth), `the note is cut off at ${width} px`);
		}
		await page.send({ type: 'graph', graph, elsewhere: 'C:/work/a-worktree-with-a-long-name' });
		equal(await top(), before, `the top of the list at ${width} px, with the terminal elsewhere`);
		await page.close();
	}
});

check('commits of yours that are merged already are not called trunk, and a detached HEAD says where it is', async () => {
	const { graphPage, page } = await open('continued');
	equal(await page.locator('.row.fold').allInnerTexts(), ['4 commits already merged into origin/main', '4 commits on origin/main'], 'folds');
	const team = await load('team');
	const { branch: _, ...head } = team.graph.head;
	await graphPage.show({ ...team.graph, head });
	equal(await page.locator('.row.head .branch').allTextContents(), ['HEAD', 'login'], 'labels at a detached HEAD');
	await page.close();
});

check('after a rebase, old copies are one row, and what others did is not folded', async () => {
	const { graph, hash, page, graphPage, row } = await open('rebased');
	equal([graph.counterpart?.name, graph.commits.filter(commit => commit.copy).length], ['origin/login', 4], 'the remote copy, and the copies on it');
	equal(await row('U1').locator('.branch').innerText(), 'origin/login', 'the teammate\'s commit is on top, with the name');
	// Sam's branch grew from the third, so that has a row of its own, and one alone is not worth a fold.
	for (const name of ['F3', 'F4']) equal(await row(name).count(), 1, `${name}, on its own`);
	const fold = page.locator('.row.fold', { hasText: 'copies' });
	equal(await fold.innerText(), '2 old copies of your commits', 'the others');
	const colour = (commit: string) => page.locator(`#dots > [data-id="${hash(commit)}"] .face`).evaluate(face => getComputedStyle(face).stroke);
	equal(await colour('F3'), await colour('G3'), 'your remote copy has your colour, also where Sam\'s branch is on it');
	// Also when another branch is on the same commit, and comes first.
	await graphPage.show({ ...graph, branches: [{ name: 'backup', hash: hash('U1'), remote: false }, ...graph.branches] });
	equal(await colour('F3'), await colour('G3'), 'and beside a backup');
	const alone = structuredClone(graph);
	alone.branches = alone.branches.filter(branch => !branch.name.includes('sam'));
	alone.commits = alone.commits.filter(commit => commit.hash !== hash('S1'));
	await graphPage.show(alone);
	equal(await fold.innerText(), '4 old copies of your commits', 'without that branch');
	await fold.click();
	await graphPage.still();
	await row('F2').hover();
	await page.locator('#details').waitFor();
	const own = graph.commits.find(commit => commit.hash === hash('F2'))!.copy!;
	equal(own, hash('G2'), 'its new version');
	assert((await page.locator('#details').innerText()).includes(`A copy of your ${own.slice(0, 7)}`), 'the details must say what it is a copy of');
	await page.close();
});

check('the commit whose changes are open is marked, and its hash can be copied', async () => {
	const { graph, hash, page, graphPage, row } = await open('team');
	const marked = () => page.locator('.row.opened').evaluateAll(rows => rows.map(row => [row.getAttribute('data-id'), row.getAttribute('aria-current')]));
	await graphPage.send({ type: 'opened', hash: hash('F2') });
	equal(await marked(), [[hash('F2'), 'true']], 'the marked row');
	const background = (name: string) => row(name).evaluate(row => getComputedStyle(row).backgroundColor);
	assert(await background('F2') !== await background('F3'), 'it must look different');
	await graphPage.show({ ...graph, commits: graph.commits.map(commit => commit.hash === hash('F2') ? { ...commit, sync: 'local' } : commit) });
	equal(await marked(), [[hash('F2'), 'true']], 'after its row was drawn anew');
	await graphPage.send({ type: 'opened' });
	equal(await marked(), [], 'once it is closed');
	await page.keyboard.press('Home');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Control+c');
	equal((await graphPage.posted()).at(-1), { type: 'copy', hash: hash('F3') }, 'Ctrl+C');
	equal(JSON.parse((await row('F3').getAttribute('data-vscode-context'))!), { webviewSection: 'commit', hash: hash('F3') }, 'what the menu gets');
	equal(await page.locator('.row.fold').getAttribute('data-vscode-context'), null, 'a fold has no hash');
	await page.close();
});

check('a merge has a stub only when its other side is hidden', async () => {
	const stubs = async (name: ScenarioName) => {
		const { graph } = await load(name);
		const page = await GraphPage.open(browser);
		await page.show(graph);
		const drawn = await page.page.locator('.stub').evaluateAll(stubs => stubs.filter(stub => getComputedStyle(stub).display !== 'none' && Number(getComputedStyle(stub).opacity) > 0).map(stub => stub.closest('[data-id]')!.getAttribute('data-id')!));
		await page.close();
		return { drawn, graph };
	};
	const { drawn, graph } = await stubs('pulls');
	assert(drawn.length > 3, `${drawn.length} stubs`);
	const subjects = drawn.map(id => graph.commits.find(commit => commit.hash === id)!.subject);
	equal(subjects.filter(subject => !subject.startsWith('Merge pull request')), [], 'stubs on commits that are not merges');
	equal((await stubs('continued')).drawn, [], 'stubs where both sides are shown');
});

check('odd text is shown as it is', async () => {
	const { graph, graphPage, page } = await open('alone');
	const subjects = await page.locator('.subject').allInnerTexts();
	assert(subjects.includes('<b>Not bold</b> & "quoted"'), 'HTML in a subject must not be read as HTML');
	assert(subjects.includes('(no message)'), 'an empty message needs a stand-in');
	equal(await page.locator('.author').evaluateAll(authors => authors.map(author => author.getAttribute('data-initials'))), ['AP', 'ZÅ', 'AP', 'AP'], 'initials');
	assert((await page.locator('#note').innerText()).includes('intertwine.trunk'), 'the note must name the setting');
	assert(await page.locator('#note').evaluate(note => note.scrollWidth <= note.clientWidth), 'the note must fit');
	await graphPage.show({ ...graph, badTrunk: 'nope' });
	const note = await page.locator('#note').innerText();
	assert(note.includes('nope') && note.includes('intertwine.trunk'), 'the note must name the missing branch and the setting');
	await graphPage.send({ type: 'empty', text: 'No commits yet.' });
	equal(await page.locator('#intertwine').innerText(), 'No commits yet.', 'a plain message instead of a graph');
	await page.close();
});

check('lanes keep their colours and places when another branch changes', async () => {
	const { graph, hash, graphPage, page } = await open('team');
	const look = () => page.locator('#dots > g').evaluateAll(groups => Object.fromEntries(groups.map(group => [group.getAttribute('data-id'), [getComputedStyle(group.querySelector('.face')!).stroke, /translate\((\S+)/.exec(group.getAttribute('transform')!)![1]]])));
	const before = await look();
	await graphPage.show({ ...graph, branches: graph.branches.filter(branch => branch.name !== 'login-wide'), commits: graph.commits.filter(commit => commit.hash !== hash('P1')) });
	const { [hash('P1')]: _, ...rest } = before;
	equal(await look(), rest, 'colour and lane of every other commit');
	await page.close();
});

await run(async () => {
	await browser.close();
	built.forEach(scenario => removeTemp(scenario.root));
});
