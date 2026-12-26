// The parts of VS Code's built-in Git extension that are used here.
// The full version: https://github.com/microsoft/vscode/blob/main/extensions/git/src/api/git.d.ts

import * as vscode from 'vscode';

export interface Repository {
	readonly rootUri: vscode.Uri;
	readonly state: { readonly onDidChange: vscode.Event<void> };
	checkout(treeish: string): Promise<void>;
}

export interface GitApi {
	readonly state: 'uninitialized' | 'initialized';
	readonly onDidChangeState: vscode.Event<'uninitialized' | 'initialized'>;
	readonly git: { readonly path: string };
	readonly repositories: Repository[];
	readonly onDidOpenRepository: vscode.Event<Repository>;
	readonly onDidCloseRepository: vscode.Event<Repository>;
	/** `null` when VS Code would rather ask first. */
	openRepository(root: vscode.Uri): Promise<Repository | null>;
	toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
}

interface GitExtension {
	readonly enabled: boolean;
	getAPI(version: 1): GitApi;
}

/** `undefined` when Git, or the Git extension, is turned off or missing. */
export async function getGitApi(): Promise<GitApi | undefined> {
	const extension = vscode.extensions.getExtension<GitExtension>('vscode.git');
	if (!extension) return undefined;
	const git = await extension.activate();
	return git.enabled ? git.getAPI(1) : undefined;
}
