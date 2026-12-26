import { spawn } from 'node:child_process';

/** User config that could change what Git prints. Turned off for every command. */
const overrides = [
	'core.quotePath=false',
	'i18n.logOutputEncoding=UTF-8',
	'log.showSignature=false',
	'log.showRoot=true',
	'color.ui=false',
	'diff.noprefix=false',
	'diff.mnemonicPrefix=false',
	'diff.orderFile=',
].flatMap(value => ['-c', value]);

/** Set by hooks and by some shells. They would point Git at a different repo, or change its output. */
const unwanted = /^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX|OBJECT_DIRECTORY|NAMESPACE|EXTERNAL_DIFF|DIFF_OPTS|TRACE.*|CONFIG_PARAMETERS)$/i;

const environment = {
	...Object.fromEntries(Object.entries(process.env).filter(([name]) => !unwanted.test(name))),
	// Reading must never take a lock that the user's own command needs.
	GIT_OPTIONAL_LOCKS: '0',
	LC_ALL: 'C',
};

export class GitError extends Error {
	readonly stderr: string;
	readonly code: number | null;

	constructor(args: string[], code: number | null, stderr: string) {
		super(stderr.trim() || `git ${args[0]} exited with ${code}`);
		this.stderr = stderr;
		this.code = code;
	}
}

export interface GitOptions {
	/** Sent to stdin. Only for commands that read it: closing an unread stdin can race Git's exit. */
	input?: string | Buffer;
	signal?: AbortSignal;
	env?: NodeJS.ProcessEnv;
}

export class Git {
	readonly cwd: string;
	private readonly path: string;

	constructor(cwd: string, path = 'git') {
		this.cwd = cwd;
		this.path = path;
	}

	/** Runs Git and returns what it printed. */
	async raw(args: string[], { input, signal, env }: GitOptions = {}): Promise<Buffer> {
		return new Promise((resolve, reject) => {
			const child = spawn(this.path, [...overrides, ...args], {
				cwd: this.cwd,
				env: { ...environment, ...env },
				stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
				windowsHide: true,
				signal,
			});
			const out: Buffer[] = [];
			const err: Buffer[] = [];
			child.stdout!.on('data', (chunk: Buffer) => out.push(chunk));
			child.stderr!.on('data', (chunk: Buffer) => err.push(chunk));
			child.on('error', reject);
			child.on('close', code => {
				if (code === 0) resolve(Buffer.concat(out));
				else reject(new GitError(args, code, Buffer.concat(err).toString()));
			});
			if (input !== undefined) {
				// Git may exit before it has read everything. The exit code tells the story.
				child.stdin!.on('error', () => undefined);
				child.stdin!.end(input);
			}
		});
	}

	async text(args: string[], options?: GitOptions): Promise<string> {
		return (await this.raw(args, options)).toString().trimEnd();
	}

	async lines(args: string[], options?: GitOptions): Promise<string[]> {
		const text = await this.text(args, options);
		return text ? text.split('\n') : [];
	}

	/** Like `text`, but `undefined` when Git says no, as `symbolic-ref -q` and `rev-parse -q` do. */
	async maybe(args: string[], options?: GitOptions): Promise<string | undefined> {
		try {
			return await this.text(args, options);
		} catch (error) {
			if (error instanceof GitError) return undefined;
			throw error;
		}
	}
}
