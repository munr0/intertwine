import type { Git } from './git.ts';

/** Fetches every remote without ever asking for anything. Does nothing when there are no remotes. */
export async function quietFetch(git: Git, signal?: AbortSignal): Promise<void> {
	if (!await git.text(['remote'], { signal })) return;
	await git.text([
		'fetch', '--all', '--prune', '--quiet', '--no-recurse-submodules', '--no-auto-maintenance',
		// Someone may be about to use FETCH_HEAD from a fetch of their own.
		'--no-write-fetch-head',
	], {
		signal,
		env: {
			GIT_TERMINAL_PROMPT: '0',
			// Empty means no program to ask with, even if one is configured.
			GIT_ASKPASS: '',
			SSH_ASKPASS: '',
			GCM_INTERACTIVE: 'never',
			...await quietSsh(git, signal),
		},
	});
}

async function quietSsh(git: Git, signal?: AbortSignal): Promise<NodeJS.ProcessEnv> {
	const command = process.env.GIT_SSH_COMMAND ?? await git.maybe(['config', 'core.sshCommand'], { signal }) ?? (process.env.GIT_SSH ? undefined : 'ssh');
	if (!command) return {};
	return { GIT_SSH_COMMAND: `${command} ${/plink|putty/i.test(command) ? '-batch' : '-o BatchMode=yes'}` };
}
