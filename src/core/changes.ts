import type { Git } from './git.ts';

export interface Change {
	/** `undefined` for an added file. */
	before?: string;
	/** `undefined` for a deleted file. */
	after?: string;
}

/** The files a commit changed, relative to the top folder. A merge is compared with its first parent. */
export async function readChanges(git: Git, hash: string): Promise<{ parent?: string; changes: Change[] }> {
	const parent = await git.maybe(['rev-parse', '-q', '--verify', `${hash}^1`]);
	const output = await git.text(['diff-tree', '-r', '-z', '-M', '--no-commit-id', '--name-status', '--root', ...parent ? [parent, hash] : [hash]]);
	const parts = output.split('\0').filter(part => part);
	const changes: Change[] = [];
	while (parts.length) {
		const status = parts.shift()!;
		const path = parts.shift()!;
		if (status.startsWith('R') || status.startsWith('C')) changes.push({ before: path, after: parts.shift() });
		else changes.push({ before: status === 'A' ? undefined : path, after: status === 'D' ? undefined : path });
	}
	return { parent, changes };
}
