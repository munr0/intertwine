import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import * as vscode from 'vscode';
import type { FromWebview, ToWebview } from '../protocol.ts';
import { pageHtml } from './html.ts';

/** The webview in the side bar. Holds the last message, so a page that is opened again has something to show at once. */
export class GraphView implements vscode.WebviewViewProvider, vscode.Disposable {
	static readonly id = 'intertwine.graph';

	private readonly dist: vscode.Uri;
	private readonly messages = new vscode.EventEmitter<FromWebview>();
	private readonly visibility = new vscode.EventEmitter<boolean>();
	private readonly registration: vscode.Disposable;
	private view?: vscode.WebviewView;
	private last?: ToWebview;
	/** Whether the keyboard is in the graph. */
	private focused = false;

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
				if (message.type === 'focus') this.focused = message.here;
				if (message.type === 'ready' && this.last) void webview.postMessage(this.last);
				this.messages.fire(message);
			}),
			view.onDidChangeVisibility(() => {
				// A page that is hidden is gone, and can't say that it lost the keyboard.
				if (!view.visible) this.focused = false;
				this.visibility.fire(view.visible);
			}),
			view.onDidDispose(() => {
				this.view = undefined;
				this.focused = false;
				for (const subscription of subscriptions) subscription.dispose();
				this.visibility.fire(false);
			}),
		];
		const file = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.dist, name)).toString();
		webview.html = pageHtml({ script: file('webview.js'), style: file('webview.css'), csp: webview.cspSource, nonce: randomUUID() });
		this.visibility.fire(view.visible);
	}

	/** Also works before the graph has ever been open, when there is no view yet to ask. */
	private open(preserveFocus: boolean): Thenable<unknown> {
		return vscode.commands.executeCommand(`${GraphView.id}.focus`, { preserveFocus });
	}

	/** Shows the graph, and leaves the keyboard where it is. */
	reveal(): Thenable<unknown> {
		return this.open(true);
	}

	/**
	 * Focuses the graph until it has kept the focus for half a second. A diff that has just opened can take it a moment
	 * later, and once more when its files have loaded. `loaded` says when they have.
	 */
	async keepFocus(loaded: () => boolean): Promise<void> {
		await this.open(false);
		for (let tries = 0, kept = 0; tries < 8 && (kept < 2 || !loaded()); tries++) {
			await sleep(250);
			if (this.focused) {
				kept++;
			} else {
				kept = 0;
				await this.open(false);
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
