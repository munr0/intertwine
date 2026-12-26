// Draws the webview's real page in a headless browser, with the colours of a real VS Code theme.
// Much faster than a window, and time can be stopped, so motion can be measured exactly.

import './browsers.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { Git } from '../src/core/git.ts';
import { findDirs, readGraph, type GraphOptions } from '../src/core/graph.ts';
import { pageHtml } from '../src/extension/html.ts';
import type { FromWebview, Graph, ToWebview } from '../src/protocol.ts';
import type { Picture } from './rules.ts';
import { project } from './vscode.ts';

export interface Sample {
	dots: Record<string, { x: number; y: number; scale: number; gap: number; fill: number; opacity: number }>;
	rows: Record<string, { y: number; opacity: number }>;
	lines: { from: string; to: string; opacity: number; gap: number; start: { x: number; y: number }; end: { x: number; y: number } }[];
	moving: boolean;
}

export type Theme = 'dark' | 'light' | 'hc-dark' | 'hc-light';

export async function openBrowser(): Promise<Browser> {
	return chromium.launch({ args: ['--font-render-hinting=none', '--disable-lcd-text', '--force-color-profile=srgb'] });
}

const read = (...path: string[]) => readFileSync(join(project, ...path), 'utf8');

export class GraphPage {
	readonly page: Page;
	private readonly frozen: boolean;

	private constructor(page: Page, frozen: boolean) {
		this.page = page;
		this.frozen = frozen;
	}

	static async open(browser: Browser, options: { theme?: Theme; width?: number; height?: number; reducedMotion?: boolean; frozen?: boolean } = {}): Promise<GraphPage> {
		const { theme = 'dark', width = 760, height = 400, reducedMotion = false, frozen = false } = options;
		const page = await browser.newPage({ viewport: { width, height }, locale: 'en-GB', timezoneId: 'UTC', reducedMotion: reducedMotion ? 'reduce' : 'no-preference' });
		page.on('pageerror', error => { throw error; });
		if (frozen) await page.clock.install({ time: 0 });
		const { body, variables } = JSON.parse(read('tools', 'themes', `${theme}.json`)) as { body: string; variables: Record<string, string> };
		const files: Record<string, [string, string]> = {
			'/': ['text/html', pageHtml({ script: '/webview.js', style: '/webview.css', csp: "'self'", nonce: 'n' })],
			'/webview.js': ['text/javascript', read('dist', 'webview.js')],
			'/webview.css': ['text/css', read('dist', 'webview.css')],
		};
		await page.route('http://intertwine.test/**', async route => {
			const file = files[new URL(route.request().url()).pathname];
			await (file ? route.fulfill({ contentType: file[0], body: file[1] }) : route.abort());
		});
		await page.addInitScript(({ body, variables }) => {
			const posted: unknown[] = [];
			let state: unknown;
			Object.assign(window, {
				posted,
				acquireVsCodeApi: () => ({ postMessage: (message: unknown) => posted.push(message), getState: () => state, setState: (next: unknown) => { state = next; } }),
			});
			document.addEventListener('DOMContentLoaded', () => {
				document.body.className = body;
				for (const [name, value] of Object.entries(variables)) document.documentElement.style.setProperty(name, value);
				document.body.style.background = 'var(--vscode-panel-background)';
			});
		}, { body, variables });
		await page.goto('http://intertwine.test/');
		// Installing the clock lets it run on. This stops it, and from here only `runFor` moves it.
		if (frozen) await page.clock.pauseAt(60_000);
		return new GraphPage(page, frozen);
	}

	async send(message: ToWebview): Promise<void> {
		await this.page.evaluate(message => { window.dispatchEvent(new MessageEvent('message', { data: message })); }, message);
	}

	async show(graph: Graph, answered = Infinity): Promise<void> {
		await this.send({ type: 'graph', graph, answered });
		await this.still();
	}

	/** Waits for any animation to finish. */
	async still(): Promise<void> {
		if (this.frozen) await this.page.clock.runFor(1000);
		else await this.page.waitForFunction(() => !document.querySelector('.moving'));
	}

	/** What the page has sent to the extension. */
	async posted(): Promise<FromWebview[]> {
		return this.page.evaluate(() => (window as unknown as { posted: FromWebview[] }).posted);
	}

	/** Where everything is right now, even half way through an animation. */
	async sample(): Promise<Sample> {
		return this.page.evaluate(() => {
			const number = (text: string | null | undefined, fallback: number) => text === null || text === undefined || text === '' ? fallback : Number(text);
			const dots = [...document.querySelectorAll<SVGGElement>('#dots > g')].map(group => {
				const [, x, y, scale] = /translate\((\S+) (\S+)\) scale\((\S+)\)/.exec(group.getAttribute('transform')!)!.map(Number);
				const face = group.querySelector<SVGPathElement>('.face')!;
				const gap = Number(face.getAttribute('stroke-dasharray')?.split(' ')[1] ?? 0);
				return [group.dataset.id!, { x, y, scale, gap, fill: number(face.getAttribute('fill-opacity'), 1), opacity: number(face.style.opacity, 1) }] as const;
			});
			const rows = [...document.querySelectorAll<HTMLElement>('.row')].map(row =>
				[row.dataset.id!, { y: Number(/translateY\((\S+)px\)/.exec(row.style.transform)![1]) + 12, opacity: number(row.style.opacity, 1) }] as const);
			const lines = [...document.querySelectorAll<SVGPathElement>('#edges > path')].map(path => {
				const numbers = path.getAttribute('d')!.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number);
				return {
					from: path.dataset.from!, to: path.dataset.to!, opacity: number(path.style.opacity, 1), gap: Number(path.getAttribute('stroke-dasharray')?.split(' ')[1] ?? 0),
					start: { x: numbers[0], y: numbers[1] }, end: { x: numbers.at(-2)!, y: numbers.at(-1)! },
				};
			});
			return { dots: Object.fromEntries(dots), rows: Object.fromEntries(rows), lines, moving: !!document.querySelector('.moving') };
		});
	}

	/** Reads back what was drawn, from the drawn elements only. */
	async picture(): Promise<Picture> {
		return this.page.evaluate(() => {
			const canvas = document.getElementById('canvas')!.getBoundingClientRect();
			const dots = [...document.querySelectorAll<SVGGElement>('#dots > g')].map(group => {
				const box = group.querySelector('.face')!.getBoundingClientRect();
				return { id: group.dataset.id!, x: box.x + box.width / 2 - canvas.x, y: box.y + box.height / 2 - canvas.y };
			});
			const lines = [...document.querySelectorAll<SVGPathElement>('#edges > path')].map(path => {
				const length = path.getTotalLength();
				const steps = Math.max(2, Math.ceil(length));
				const points = Array.from({ length: steps + 1 }, (_, i) => {
					const { x, y } = path.getPointAtLength(length * i / steps);
					return { x, y };
				});
				return { from: path.dataset.from!, to: path.dataset.to!, points };
			});
			const lanes = [...new Set(dots.map(dot => Math.round(dot.x * 100) / 100))].sort((a, b) => a - b);
			const steps = lanes.slice(1).map((x, i) => x - lanes[i]);
			return { dots, lines, laneWidth: steps.length ? Math.min(...steps) : 16, left: 14, radius: 4.5 };
		});
	}

	async close(): Promise<void> {
		await this.page.close();
	}
}

export async function graphOf(dir: string, options?: GraphOptions): Promise<Graph | undefined> {
	const git = new Git(dir);
	const dirs = await findDirs(git);
	return dirs && readGraph(git, dirs, options);
}
