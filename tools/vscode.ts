// Opens a throwaway VS Code with this extension, and drives it over the Chrome DevTools Protocol.
// It never touches the user's own VS Code: every folder it uses is temporary, and it only stops the
// process it started, by ID.

import './browsers.ts';
import { downloadAndUnzipVSCode } from '@vscode/test-electron';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { abandonedTemp, alive, gitEnv, removeTemp, tempDir } from './repo.ts';

export const PINNED = '1.151.1';
/** The oldest version that `engines` in package.json allows. */
export const OLDEST = '1.93.1';
export const project = resolve(import.meta.dirname, '..');

export interface LaunchOptions {
	/** Folder, or .code-workspace file, to open. */
	open: string;
	settings?: Record<string, unknown>;
	/** `null` doesn't load this project's extension, to test an installed .vsix. */
	extension?: null;
	size?: { width: number; height: number };
	/** Reuse a profile folder made earlier. */
	profile?: string;
}

/** What a later process needs to find a window again. */
export interface Session { pid: number; port: number; profile: string }

const settings = {
	'window.dialogStyle': 'custom',
	'window.titleBarStyle': 'custom',
	'window.commandCenter': false,
	'window.newWindowDimensions': 'default',
	'files.simpleDialog.enable': true,
	'workbench.startupEditor': 'none',
	'workbench.tips.enabled': false,
	'workbench.welcomePage.walkthroughs.openOnInstall': false,
	'workbench.colorTheme': 'Default Dark Modern',
	'window.autoDetectColorScheme': false,
	'update.mode': 'none',
	'extensions.autoCheckUpdates': false,
	'extensions.autoUpdate': false,
	'telemetry.telemetryLevel': 'off',
	'chat.disableAIFeatures': true,
	'git.autofetch': false,
	'git.openRepositoryInParentFolders': 'never',
	'terminal.integrated.enablePersistentSessions': false,
	'terminal.integrated.defaultProfile.windows': 'PowerShell',
	'terminal.integrated.gpuAcceleration': 'off',
};

function writeSettings(profile: string, changes: Record<string, unknown> = {}): void {
	const file = join(profile, 'user-data', 'User', 'settings.json');
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, JSON.stringify({ ...settings, ...changes }, null, 2));
}

async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
	const { port } = server.address() as { port: number };
	await new Promise(done => server.close(done));
	return port;
}

/** Polls until `check` returns something truthy. */
export async function until<T>(what: string, check: () => Promise<T> | T, timeout = 15_000): Promise<NonNullable<T>> {
	const end = Date.now() + timeout;
	let last: unknown;
	do {
		try {
			const value = await check();
			if (value) return value;
			last = value;
		} catch (error) {
			last = error;
		}
		await sleep(50);
	} while (Date.now() < end);
	throw new Error(`Timed out waiting for ${what} (last: ${last instanceof Error ? last.message.split('\n')[0] : JSON.stringify(last)})`);
}

/** The version that the windows of this run have. */
export const usedVersion = () => process.env.VSCODE_VERSION ?? PINNED;

/** The path of VS Code's own program, downloaded the first time. */
export async function executable(version = usedVersion()): Promise<string> {
	return downloadAndUnzipVSCode({ version, cachePath: join(project, '.vscode-test'), reporter: { report: () => undefined, error: console.error } });
}

export async function start(options: LaunchOptions): Promise<Session> {
	const program = await executable();
	const profile = options.profile ?? tempDir('profile');
	writeSettings(profile, options.settings);

	const port = await freePort();
	const args = [
		`--user-data-dir=${join(profile, 'user-data')}`,
		`--extensions-dir=${join(profile, 'extensions')}`,
		`--shared-data-dir=${join(profile, 'shared-data')}`,
		`--remote-debugging-port=${port}`,
		'--disable-workspace-trust',
		'--disable-updates',
		'--skip-welcome',
		'--skip-release-notes',
		'--disable-backgrounding-occluded-windows',
		'--disable-renderer-backgrounding',
		'--password-store=basic',
		...options.extension === null ? [] : [`--extensionDevelopmentPath=${project}`],
		...process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : [],
		options.open,
	];
	// Set when this runs inside a VS Code terminal, where it would make Code.exe start as plain Node or join that window.
	const env = Object.fromEntries(Object.entries({ ...gitEnv(), HISTFILE: '/dev/null' })
		.filter(([name]) => name !== 'ELECTRON_RUN_AS_NODE' && !name.startsWith('VSCODE_')));
	const log = openSync(join(profile, 'code.log'), 'a');
	const child = spawn(program, args, { detached: true, env, stdio: ['ignore', log, log] });
	closeSync(log);
	child.unref();
	const session = { pid: child.pid!, port, profile };
	writeFileSync(join(profile, 'pid'), String(session.pid));
	open.add(session);
	try {
		await until('VS Code to answer on its debugging port', async () => {
			if (!alive(session.pid)) throw new Error('VS Code exited early');
			return (await fetch(`http://127.0.0.1:${port}/json/version`)).ok;
		}, 60_000);
	} catch (error) {
		stop(session);
		throw error;
	}
	return session;
}

/** Windows that this process started, to close when it ends, however it ends. `drive` lets go of its own. */
const open = new Set<Session>();
process.on('exit', () => open.forEach(stop));

export function letGo(session: Session): void {
	open.delete(session);
}

/** Closes windows, and deletes folders, left behind by checks that were killed. */
export function sweep(): void {
	for (const folder of abandonedTemp()) {
		const file = join(folder, 'pid');
		if (existsSync(file)) {
			const pid = Number(readFileSync(file, 'utf8'));
			// The number may belong to another program by now, so make sure it is the window of this very folder.
			if (alive(pid) && commandLine(pid).includes(folder)) stop({ pid, port: 0, profile: folder });
		}
		removeTemp(folder);
	}
}

function commandLine(pid: number): string {
	if (process.platform === 'linux') return readFileSync(`/proc/${pid}/cmdline`, 'utf8');
	const [program, args] = process.platform === 'win32'
		? ['powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`]] as const
		: ['ps', ['-o', 'command=', '-p', String(pid)]] as const;
	return spawnSync(program, args, { encoding: 'utf8' }).stdout;
}

export function stop({ pid }: Session): void {
	if (!alive(pid)) return;
	if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
	else process.kill(-pid, 'SIGKILL');
}

export class Window {
	readonly session: Session;
	readonly page: Page;
	private readonly browser: Browser;
	private readonly focusable = new WeakSet<Frame>();
	private settingsRead = 0;

	private constructor(session: Session, browser: Browser, page: Page) {
		this.session = session;
		this.browser = browser;
		this.page = page;
	}

	static async launch(options: LaunchOptions): Promise<Window> {
		const session = await start(options);
		try {
			const window = await Window.attach(session);
			if (options.size) await window.resize(options.size.width, options.size.height);
			return window;
		} catch (error) {
			stop(session);
			throw error;
		}
	}

	static async attach(session: Session): Promise<Window> {
		return until('the workbench', async () => {
			// A window that opens after connecting isn't always noticed, so connect again until one is there.
			const browser = await chromium.connectOverCDP(`http://127.0.0.1:${session.port}`, { timeout: 8000 });
			for (const page of browser.contexts().flatMap(context => context.pages())) {
				if (!await page.locator('.monaco-workbench .statusbar').count()) continue;
				page.setDefaultTimeout(10_000);
				return new Window(session, browser, page);
			}
			await browser.close();
			return undefined;
		}, 60_000);
	}

	/** Replaces the user settings, on top of the ones every window has. */
	async settings(changes: Record<string, unknown>): Promise<void> {
		// VS Code misses changes that come before it has started to watch the file, which can take a while after
		// launch. A mark in the window's title shows when they have been read.
		const mark = `settings ${++this.settingsRead}`;
		await until('the settings to be read', async () => {
			writeSettings(this.session.profile, { ...changes, 'window.title': `\${rootName} - ${mark}` });
			for (let i = 0; i < 20; i++) {
				if ((await this.page.title()).includes(mark)) return true;
				await sleep(100);
			}
			return false;
		}, 30_000);
	}

	/** Sets the size of the page. Works however the real window is covered or placed. */
	async resize(width: number, height: number): Promise<void> {
		await this.page.setViewportSize({ width, height });
	}

	/** Clicks a button in a dialog or a notification. */
	async button(name: string): Promise<void> {
		await this.page.locator('.monaco-dialog-box, .notifications-toasts').getByRole('button', { name, exact: true }).click();
	}

	/** Runs a command by its exact name in the command palette. The top match can be a different one. */
	async command(title: string): Promise<void> {
		const input = this.page.locator('.quick-input-widget:visible .quick-input-box input').first();
		const row = this.page.locator('.quick-input-list .monaco-list-row').filter({
			has: this.page.locator('.label-name').getByText(title, { exact: true }),
		}).first();
		// Just after launch, the palette can open before the extension's commands are in it.
		await until(`the command "${title}"`, async () => {
			await this.page.keyboard.press('F1');
			// Something else can take the focus, which closes the palette.
			if (await input.fill(`>${title}`, { timeout: 2000 }).then(() => row.click({ timeout: 2000 })).then(() => true, () => false)) return true;
			await this.page.keyboard.press('Escape');
			return false;
		}, 20_000);
	}

	/** Types a command into the terminal that has focus last, opening one if needed. */
	async type(command: string): Promise<void> {
		await this.focusTerminal();
		await this.page.keyboard.type(command);
		await this.page.keyboard.press('Enter');
	}

	/** Opens a terminal in a folder of a multi-root workspace. */
	async newTerminal(folder: string): Promise<void> {
		await this.command('Terminal: Create New Terminal');
		await this.page.locator('.quick-input-list .monaco-list-row', { hasText: basename(folder) }).last().click();
		await this.promptReady();
	}

	/** Shell integration marks each prompt; without it the first keys can arrive before the shell is ready. */
	private async promptReady(): Promise<void> {
		const terminal = this.page.locator('.terminal-wrapper.active').first();
		await until('the shell prompt', () => terminal.locator('.xterm-decoration.terminal-command-decoration').count(), 30_000);
		if (process.platform !== 'win32' || await terminal.getAttribute('data-private')) return;
		// PowerShell adds every line to the user's own history file, and nothing in the environment can stop it.
		// This does, and isn't saved itself: PowerShell leaves out any line that contains the word "password".
		await terminal.evaluate(element => { element.setAttribute('data-private', 'yes'); });
		await terminal.locator('.xterm-helper-textarea').first().focus();
		await this.page.keyboard.type('Set-PSReadLineOption -HistorySaveStyle SaveNothing -PredictionSource None; \'history\' + \' off\' # no password');
		await this.page.keyboard.press('Enter');
		await until('the shell to stop saving history', () => terminal.locator('.xterm-rows > div', { hasText: /^\s*history\soff/ }).count());
	}

	async focusTerminal(): Promise<void> {
		const input = this.page.locator('.terminal-wrapper.active .xterm-helper-textarea');
		if (!await input.count()) {
			// Unlike a new one, this never asks for which folder.
			await this.command('Terminal: Focus Terminal');
			await input.first().waitFor({ state: 'attached' });
		}
		await this.promptReady();
		// A command that ran just before may still be on its way to focus something else, and would get the keys.
		await until('focus to stay in the terminal', async () => {
			await input.first().focus();
			await sleep(100);
			return input.first().evaluate(element => element === document.activeElement);
		});
	}

	/** The graph's own document, two iframes deep. Found by its content, because the frame names are random. */
	async graph(): Promise<Frame> {
		return until('the graph view', async () => {
			for (const frame of this.page.frames()) {
				if (!await frame.locator('#intertwine').count().catch(() => 0)) continue;
				await this.keepFocusable(frame);
				return frame;
			}
			return undefined;
		}, 30_000);
	}

	/**
	 * Only one window can be in front, and in the others a new page never hears that it has the focus. Playwright
	 * pretends that every window is in front, but only for the main page.
	 */
	private async keepFocusable(graph: Frame): Promise<void> {
		// The webview is a page of its own; the graph is a frame inside that.
		const webview = graph.parentFrame()!;
		if (this.focusable.has(webview)) return;
		this.focusable.add(webview);
		const session = await this.page.context().newCDPSession(webview);
		await session.send('Emulation.setFocusEmulationEnabled', { enabled: true });
	}

	/** Whether the keyboard is in the graph, as both VS Code and the graph see it. */
	async graphFocused(): Promise<boolean> {
		return await this.page.evaluate(() => document.activeElement?.tagName === 'IFRAME') && await (await this.graph()).evaluate(() => document.hasFocus());
	}

	/**
	 * Moves the pointer out of the graph. The debugging protocol hands each mouse move straight to the frame
	 * under it, so the graph would never hear that a real pointer had left.
	 */
	async leaveGraph(): Promise<void> {
		// Of the two iframes around the graph, the outer one has its own process, and so its own session.
		const session = await this.page.context().newCDPSession((await this.graph()).parentFrame()!);
		await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: -50, y: -50 });
		await session.detach();
		await this.page.mouse.move(700, 300);
	}

	async screenshot(path: string): Promise<void> {
		mkdirSync(dirname(path), { recursive: true });
		await this.page.screenshot({ path });
	}

	/** Lets go of the window without closing it. */
	async detach(): Promise<void> {
		await this.browser.close();
	}

	async close(): Promise<void> {
		await this.browser.close().catch(() => undefined);
		stop(this.session);
		await until('VS Code to exit', () => !alive(this.session.pid));
		open.delete(this.session);
		removeTemp(this.session.profile);
	}
}
