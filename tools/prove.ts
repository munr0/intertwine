// `npm run prove`: shows that `verify` catches real mistakes. Plants one bug at a time in a copy of the
// project, never in the project itself, and runs the parts of `verify` that ought to notice.
// Pass some words to try only the bugs whose names contain them.

import { spawn } from 'node:child_process';
import { cpSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bugs, type Bug } from './bugs.ts';
import { removeTemp, tempDir } from './repo.ts';
import { project } from './vscode.ts';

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
