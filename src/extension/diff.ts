import { join } from 'node:path';
import * as vscode from 'vscode';
import { readChanges } from '../core/changes.ts';
import type { Git } from '../core/git.ts';
import type { Commit } from '../protocol.ts';
import type { GitApi } from './git-api.ts';

const shown = new vscode.EventEmitter<void>();
/** A diff has come up, in a new tab or in one that was there already. */
export const onDidShowChanges = shown.event;

/** Its tab begins with this. */
export const titleOf = (commit: Commit) => `${commit.hash.slice(0, 7)} ${commit.subject}`;

/** Opens a commit in VS Code's multi-file diff. Its files load after that. The answer tells whether they have. */
export async function openChanges(api: GitApi, git: Git, root: string, commit: Commit): Promise<() => boolean> {
	const { parent, changes } = await readChanges(git, commit.hash);
	const title = titleOf(commit);
	if (!changes.length) {
		void vscode.window.showInformationMessage(`${title}: this commit changes no files.`);
		return () => true;
	}
	const uri = (path: string) => vscode.Uri.file(join(root, path));
	const resources = changes.map(({ before, after }) => [
		uri(after ?? before!),
		before && parent ? api.toGitUri(uri(before), parent) : undefined,
		after ? api.toGitUri(uri(after), commit.hash) : undefined,
	]);
	await vscode.commands.executeCommand('vscode.changes', title, resources);
	shown.fire();
	const files = new Set(resources.flat().map(String));
	return () => vscode.window.visibleTextEditors.some(({ document }) => files.has(document.uri.toString()));
}
