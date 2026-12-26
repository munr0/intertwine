import * as vscode from 'vscode';
import type { Git } from '../core/git.ts';
import type { Repository } from './git-api.ts';

const STASH = 'Stash & Switch';

/** Checks out a branch through VS Code's Git extension, so the Source Control view and status bar stay in step. */
export async function switchBranch(source: Repository, git: Git, branch: string): Promise<void> {
	try {
		await source.checkout(branch);
		return;
	} catch (error) {
		const output = `${(error as { stderr?: string }).stderr ?? ''}${(error as Error).message}`;
		if (!/would be overwritten|commit your changes or stash/i.test(output)) throw new Error(reason(output), { cause: error });
		const choice = await vscode.window.showWarningMessage(
			`Your uncommitted changes would be overwritten by switching to “${branch}”.`,
			{ modal: true, detail: `${STASH} puts them aside first. Bring them back at any time with: git stash pop` },
			STASH,
		);
		if (choice !== STASH) return;
		const from = await git.maybe(['symbolic-ref', '-q', '--short', 'HEAD']) ?? await git.text(['rev-parse', '--short', 'HEAD']);
		// New files are only stashed when they are what is in the way.
		await git.text(['stash', 'push', ...output.includes('untracked') ? ['--include-untracked'] : [], '-m', `From ${from}, before switching to ${branch}`]);
	}
	try {
		await source.checkout(branch);
	} catch (error) {
		await git.text(['stash', 'pop']);
		throw error;
	}
	void vscode.window.showInformationMessage('Your changes are stashed. To bring them back, run: git stash pop');
}

/** Git's own words, without its prefixes. */
function reason(output: string): string {
	return /^(?:fatal|error): (.*)$/m.exec(output)?.[1] ?? output.trim();
}
