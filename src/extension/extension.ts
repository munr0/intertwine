import type * as vscode from 'vscode';
import { Controller } from './controller.ts';
import { FocusMode } from './focus.ts';
import { getGitApi } from './git-api.ts';
import { GraphView } from './view.ts';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	const view = new GraphView(context.extensionUri);
	context.subscriptions.push(view, new FocusMode(view, context.workspaceState));
	const api = await getGitApi();
	if (api) context.subscriptions.push(new Controller(api, view));
	else view.post({ type: 'empty', text: 'Turn on Git in VS Code (the setting git.enabled) to see the graph.' });
}
