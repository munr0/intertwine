import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import * as vscode from 'vscode';
import type { FromWebview, ToWebview } from '../protocol.ts';
import { pageHtml } from './html.ts';

/** The webview in the panel. Holds the last message, so a page that is opened again has something to show at once. */
export class GraphView implements vscode.WebviewViewProvider, vscode.Disposable {
	static readonly id = 'intertwine.graph';

	private readonly dist: vscode.Uri;
	private readonly messages = new vscode.EventEmitter<FromWebview>();
	private readonly visibility = new vscode.EventEmitter<boolean>();
	private readonly registration: vscode.Disposable;
	private view?: vscode.WebviewView;
	private last?: ToWebview;
	/** Whether the keyboard is in the graph, and when that last changed. */
	private inFocus = false;
	focusChanged = 0;

	private pings = 0;

	readonly onMessage = this.messages.event;
	readonly onVisible = this.visibility.event;

	constructor(extensionUri: vscode.Uri) {
		this.dist = vscode.Uri.joinPath(extensionUri, 'dist');
		this.registration = vscode.window.registerWebviewViewProvider(GraphView.id, this);
	}

	get visible(): boolean {
		return this.view?.visible ?? false;
	}

	get focused(): boolean {
		return this.inFocus;
	}

	resolveWebviewView(view: vscode.WebviewView): void {
		this.view = view;
		const { webview } = view;
		webview.options = { enableScripts: true, localResourceRoots: [this.dist] };
		const subscriptions = [
			webview.onDidReceiveMessage((message: FromWebview) => {
				if (message.type === 'focus') {
					this.inFocus = message.here;
					this.focusChanged = Date.now();
				}
				if (message.type === 'ready' && this.last) void webview.postMessage(this.last);
				this.messages.fire(message);
			}),
			view.onDidChangeVisibility(() => {
				// A page that is hidden is gone, and can't say that it lost the keyboard.
				if (!view.visible) this.inFocus = false;
				this.visibility.fire(view.visible);
			}),
			view.onDidDispose(() => {
				this.view = undefined;
				this.inFocus = false;
				for (const subscription of subscriptions) subscription.dispose();
				this.visibility.fire(false);
			}),
		];
		const file = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.dist, name)).toString();
		webview.html = pageHtml({ script: file('webview.js'), style: file('webview.css'), csp: webview.cspSource, nonce: randomUUID() });
		this.visibility.fire(view.visible);
	}

	focus(): Thenable<unknown> {
		return vscode.commands.executeCommand(`${GraphView.id}.focus`);
	}

	/**
	 * Focuses the graph until it has kept the focus for half a second. A new page can miss it while it loads, and
	 * whatever else has just opened, such as a diff or a Terminal, can take it a moment later. `loaded` says when
	 * that is done, if it can be known.
	 */
	async keepFocus(loaded = () => true): Promise<void> {
		await this.focus();
		for (let tries = 0, kept = 0; tries < 8 && (kept < 2 || !loaded()); tries++) {
			await sleep(250);
			if (this.focused) {
				kept++;
			} else {
				kept = 0;
				await this.focus();
			}
		}
	}

	/** Waits for the page to answer, so for everything that it had to say before. On a slow computer that takes longer. */
	answer(): Promise<void> {
		const id = ++this.pings;
		return new Promise(resolve => {
			const done = () => {
				for (const subscription of subscriptions) subscription.dispose();
				resolve();
			};
			const subscriptions = [
				this.onMessage(message => message.type === 'pong' && message.id === id && done()),
				// Then there is nobody left to answer.
				this.onVisible(visible => !visible && done()),
			];
			this.tell({ type: 'ping', id });
		});
	}

	post(message: ToWebview): void {
		this.last = message;
		void this.view?.webview.postMessage(message);
	}

	/** For a message that only makes sense now, so it isn't kept. */
	tell(message: ToWebview): void {
		void this.view?.webview.postMessage(message);
	}

	dispose(): void {
		this.registration.dispose();
		this.messages.dispose();
		this.visibility.dispose();
	}
}
