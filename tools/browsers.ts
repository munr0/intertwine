// Import this before Playwright, which reads these once, when it loads.
// Keeps browsers in this project: installing into the shared folder can delete ones that other projects use.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const folder = join(import.meta.dirname, '..', '.vscode-test', 'browsers');
process.env.PLAYWRIGHT_BROWSERS_PATH = folder;
process.env.PLAYWRIGHT_SKIP_BROWSER_GC = '1';

export function installBrowser(): void {
	if (existsSync(folder) && readdirSync(folder).some(name => name.startsWith('chromium_headless_shell'))) return;
	const cli = join(import.meta.dirname, '..', 'node_modules', 'playwright', 'cli.js');
	const { status } = spawnSync(process.execPath, [cli, 'install', 'chromium-headless-shell'], { stdio: 'inherit' });
	if (status) throw new Error('Could not install the headless browser');
}
