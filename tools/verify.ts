// `npm run verify`: every check there is. Exits non-zero if any fails.
// Pass names to run only some parts while working: npm run verify -- logic picture

import { readdirSync } from 'node:fs';
import { availableParallelism, freemem } from 'node:os';
import { join } from 'node:path';
import { installBrowser } from './browsers.ts';
import { runNode } from './repo.ts';
import { executable, OLDEST, PINNED, project, sweep } from './vscode.ts';

/** `args` are for Node. */
interface Part { name: string; args: string[]; kind?: 'window' | 'timed' }

const npm = (script: string): Part => ({ name: script, args: ['--run', script] });

async function runPart({ name, args }: Part): Promise<boolean> {
	const start = performance.now();
	const { code, output } = await runNode(project, ...args);
	// Printed in one go, so parts that run side by side don't mix.
	console.log(`${code ? 'FAIL' : 'pass'}  ${name} (${((performance.now() - start) / 1000).toFixed(1)} s)\n${output.trimEnd()}\n`);
	return code === 0;
}

/** Runs parts side by side, but only so many at once, so timing checks aren't starved. */
async function runAll(parts: Part[], limit: number): Promise<string[]> {
	const queue = [...parts];
	const failed: string[] = [];
	await Promise.all(Array.from({ length: Math.min(limit, parts.length) }, async () => {
		for (let part = queue.shift(); part; part = queue.shift()) {
			if (!await runPart(part)) failed.push(part.name);
		}
	}));
	return failed;
}

const start = performance.now();
installBrowser();
sweep();
const only = process.argv.slice(2);
const parts = readdirSync(join(project, 'tools', 'checks')).sort().map((file): Part => ({
	name: file.replace('.ts', ''),
	args: [join(project, 'tools', 'checks', file)],
	kind: file.startsWith('ui-') ? 'window' : file.startsWith('timed-') ? 'timed' : undefined,
})).filter(({ name }) => !only.length || only.some(text => name.includes(text)));

const cores = availableParallelism();
let failed = await runAll([npm('check-types'), npm('lint'), npm('build')], 3);
if (!failed.length) {
	// Up front, because two parts that download the same version at once get in each other's way.
	if (parts.some(part => part.kind)) await Promise.all([PINNED, OLDEST].map(version => executable(version)));
	// Windows start alongside the rest, but few at once: each needs about 1.5 GB and two cores to feel like normal use.
	const windows = Math.max(1, Math.min(4, Math.floor(cores / 4), Math.floor(freemem() / 3e9)));
	failed = (await Promise.all([
		runAll(parts.filter(part => !part.kind), Math.max(2, Math.floor(cores / 4))),
		runAll(parts.filter(part => part.kind === 'window'), windows),
	])).flat();
	// These measure time in a real window, so nothing else may be competing with them.
	failed.push(...await runAll(parts.filter(part => part.kind === 'timed'), Math.min(2, windows)));
}

console.log(failed.length ? `verify FAILED: ${failed.join(', ')}` : 'verify passed', `(${((performance.now() - start) / 1000).toFixed(0)} s)`);
process.exit(failed.length ? 1 : 0);
