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
	focused = false;
	focusChanged = 0;

	readonly onMessage = this.messages.event;
	readonly onVisible = this.visibility.event;

	constructor(extensionUri: vscode.Uri) {
		this.dist = vscode.Uri.joinPath(extensionUri, 'dist');
		this.registration = vscode.window.registerWebviewViewProvider(GraphView.id, this);
	}

	get visible(): boolean {
		return this.view?.visible ?? false;
	}

	resolveWebviewView(view: vscode.WebviewView): void {
		this.view = view;
		const { webview } = view;
		webview.options = { enableScripts: true, localResourceRoots: [this.dist] };
		const subscriptions = [
			webview.onDidReceiveMessage((message: FromWebview) => {
				if (message.type === 'focus') {
					this.focused = message.here;
					this.focusChanged = Date.now();
				}
				if (message.type === 'ready' && this.last) void webview.postMessage(this.last);
				this.messages.fire(message);
			}),
			view.onDidChangeVisibility(() => this.visibility.fire(view.visible)),
			view.onDidDispose(() => {
				this.view = undefined;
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
		if (!this.visible) this.focused = false;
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
