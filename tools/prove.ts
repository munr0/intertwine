// `npm run prove`: shows that `verify` catches real mistakes. Plants one bug at a time in a copy of the
// project, never in the project itself, and runs the parts of `verify` that ought to notice.
// Pass some words to try only the bugs whose names contain them.

import { spawn } from 'node:child_process';
import { cpSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeTemp, tempDir } from './repo.ts';
import { project } from './vscode.ts';

interface Bug { name: string; file: string; from: string; to: string; parts: string[] }

const bugs: Bug[] = [
	// Logic
	{ name: 'logic: only one of your oldest commits is used to find related branches', file: 'src/core/graph.ts', from: 'containing(git, bottoms(own), signal)', to: 'containing(git, bottoms(own).slice(0, 1), signal)', parts: ['logic'] },
	{ name: 'logic: a detached HEAD does not count as local', file: 'src/core/graph.ts', from: "'--not', '--branches', 'HEAD']", to: "'--not', '--branches']", parts: ['logic'] },
	{ name: 'logic: the local main wins over origin/main', file: 'src/core/graph.ts', from: "'refs/remotes/origin/main', 'refs/heads/main',", to: "'refs/heads/main', 'refs/remotes/origin/main',", parts: ['logic-cases', 'logic'] },
	{ name: 'logic: one trunk commit too few below the fork', file: 'src/core/graph.ts', from: 'spine.length = Math.min(spine.length, depth + context + 1);', to: 'spine.length = Math.min(spine.length, depth + context);', parts: ['logic'] },
	{ name: 'logic: rewritten commits are matched by subject alone', file: 'src/core/match.ts', from: 'JSON.stringify([commit.author, commit.email, commit.date, commit.subject])', to: 'commit.subject', parts: ['logic-cases', 'motion'] },
	{ name: 'logic: the patch ID half of the matching never works', file: 'src/core/match.ts', from: "'--stable'", to: "'--stabel'", parts: ['logic-cases'] },
	{ name: 'logic: SSH may prompt during a background fetch', file: 'src/core/fetch.ts', from: '-o BatchMode=yes', to: '', parts: ['logic-cases'] },
	// Layout and picture
	{ name: 'layout: a merge line runs through newer trunk commits', file: 'src/core/layout.ts', from: 'target.nodes[0].id === parent', to: 'target', parts: ['picture-layout'] },
	{ name: 'layout: a fold hides commits that a branch touches', file: 'src/core/layout.ts', from: 'if (!commit.trunk) for (const parent of commit.parents) keep.add(parent);', to: ';', parts: ['picture-layout'] },
	{ name: 'layout: lanes are given out afresh every time', file: 'src/core/layout.ts', from: 'const last = before(strip);', to: 'const last = undefined as number | undefined;', parts: ['picture-layout'] },
	{ name: 'layout: rows are ordered by date', file: 'src/core/graph.ts', from: 'for (const tip of [...tips, ...byHash.keys()])', to: 'for (const tip of [...byHash.keys()].reverse())', parts: ['picture-layout', 'screenshots'] },
	{ name: 'picture: long branch names push the subject out of view', file: 'src/webview/style.css', from: '\tmax-width: 45%;\n', to: '\tflex-shrink: 0;\n', parts: ['picture-page'] },
	{ name: 'picture: unpushed commits look pushed', file: 'src/webview/scene.ts', from: 'local: { solid: 0, faint: 0 }', to: 'local: { solid: 1, faint: 0 }', parts: ['picture-page'] },
	{ name: 'picture: your own merged commits look like trunk\'s', file: 'src/core/layout.ts', from: 'const merged = !own(run[0]);', to: 'const merged = false;', parts: ['picture-page'] },
	{ name: 'picture: a colour is fixed instead of the theme\'s', file: 'src/webview/style.css', from: '\tcolor: var(--vscode-foreground);\n', to: '\tcolor: #ddd;\n', parts: ['picture-page'] },
	// Motion
	{ name: 'motion: text jumps ahead of the dots', file: 'src/webview/scene.ts', from: '`translateY(${item.at.now.y - ROW / 2}px)`', to: '`translateY(${this.result!.rows.indexOf(item.row) * ROW}px)`', parts: ['motion'] },
	{ name: 'motion: an interrupted animation starts over', file: 'src/webview/motion.ts', from: 'this.from = { ...this.now };', to: 'this.from = { ...this.to };', parts: ['motion'] },
	{ name: 'motion: rebased commits fade instead of sliding', file: 'src/webview/scene.ts', from: 'this.keys.set(to, key);', to: '', parts: ['motion'] },
	{ name: 'motion: commits that are gone vanish at once', file: 'src/webview/scene.ts', from: '		this.clock.start(progress => {', to: '		for (const [key, { leaving }] of this.items) if (leaving) this.items.delete(key);\n		this.join();\n		this.clock.start(progress => {', parts: ['motion'] },
	{ name: 'motion: reduced motion is ignored', file: 'src/webview/motion.ts', from: "document.body.classList.contains('vscode-reduce-motion')", to: 'false', parts: ['motion'] },
	// The window
	{ name: 'ui: the details stay open after a click', file: 'src/webview/main.ts', from: '	activate(row, stay = false) {\n		details.hide();', to: '	activate(row, stay = false) {', parts: ['picture-page', 'ui-view'] },
	{ name: 'ui: arrow keys in the dropdown check out branches', file: 'src/webview/switcher.ts', from: 'if (!this.byKey) this.commit();', to: 'this.commit();', parts: ['picture-page'] },
	{ name: 'ui: Cancel stashes anyway', file: 'src/extension/switch.ts', from: 'if (choice !== STASH) return;', to: '', parts: ['ui-switcher'] },
	{ name: 'ui: leaving focus mode forgets the secondary side bar', file: 'src/extension/focus.ts', from: "if (auxiliaryBar) await run('workbench.action.focusAuxiliaryBar');", to: '', parts: ['ui-focus'] },
	{ name: 'ui: the graph does not notice Git commands in the terminal', file: 'src/extension/triggers.ts', from: 'if (!isGit(execution.commandLine.value)) return;', to: 'return;', parts: ['timed-live'] },
	{ name: 'ui: the graph only notices Git commands in the terminal', file: 'src/extension/triggers.ts', from: 'const soon = () => this.soon();', to: 'const soon = () => undefined;', parts: ['timed-live', 'ui-repos'] },
	{ name: 'ui: every step of a rebase is shown', file: 'src/extension/triggers.ts', from: 'this.busy && this.dirs && isMidway(this.dirs.dir)', to: 'false', parts: ['timed-motion', 'timed-live'] },
	{ name: 'ui: it stays on the first repo', file: 'src/extension/controller.ts', from: '	private moved(): void {', to: '	private moved(): void {\n		return;', parts: ['ui-repos'] },
	{ name: 'ui: fetching goes on while the graph is hidden', file: 'src/extension/controller.ts', from: 'else this.fetcher.follow(undefined);', to: '', parts: ['ui-fetch'] },
	{ name: 'ui: Space leaves the graph', file: 'src/webview/main.ts', from: 'hash: row.commit.hash, stay }', to: 'hash: row.commit.hash, stay: false }', parts: ['ui-view'] },
	{ name: 'ui: a failed fetch is not mentioned', file: 'src/extension/controller.ts', from: 'stale: this.fetcher.stale', to: 'stale: undefined', parts: ['ui-fetch'] },
];

function run(cwd: string, ...args: string[]): Promise<{ code: number | null; output: string }> {
	return new Promise(done => {
		const child = spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
		let output = '';
		child.stdout.on('data', chunk => output += String(chunk));
		child.stderr.on('data', chunk => output += String(chunk));
		child.on('close', code => done({ code, output }));
	});
}

/** Says which check caught the bug, or `undefined`. */
async function plant(bug: Bug): Promise<string | undefined> {
	const copy = tempDir('planted');
	for (const name of ['src', 'tools', 'package.json', 'tsconfig.json', 'esbuild.mjs']) cpSync(join(project, name), join(copy, name), { recursive: true });
	for (const name of ['node_modules', '.vscode-test']) symlinkSync(join(project, name), join(copy, name), 'junction');
	try {
		const file = join(copy, bug.file);
		const source = readFileSync(file, 'utf8');
		if (source.split(bug.from).length !== 2) throw new Error(`"${bug.name}" no longer fits the source`);
		writeFileSync(file, source.replace(bug.from, () => bug.to));
		const built = await run(copy, 'esbuild.mjs');
		if (built.code) throw new Error(`"${bug.name}" does not build:\n${built.output}`);
		for (const part of bug.parts) {
			const { code, output } = await run(copy, join('tools', 'checks', `${part}.ts`));
			const [, check, reason] = / {2}FAIL {2}(.*)\n\s*(.*)/.exec(output) ?? [, 'it did not start', output.trim().split('\n').at(-1)];
			if (code) return `${part}: ${check}\n          ${reason}`;
		}
		return undefined;
	} finally {
		removeTemp(copy);
	}
}

const words = process.argv.slice(2);
const queue = bugs.filter(bug => !words.length || words.some(word => bug.name.includes(word)));
const total = queue.length;
let missed = 0;
await Promise.all([1, 2, 3].map(async () => {
	for (let bug = queue.shift(); bug; bug = queue.shift()) {
		const by = await plant(bug);
		if (!by) missed++;
		console.log(`${by ? 'caught' : 'MISSED'}  ${bug.name}${by ? `\n          by ${by}` : ''}`);
	}
}));
console.log(`${total - missed} of ${total} planted bugs were caught`);
process.exit(missed ? 1 : 0);
