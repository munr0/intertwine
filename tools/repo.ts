// Builds throwaway Git repos. Whole histories go through one `git fast-import`,
// because on Windows a process per commit would make random testing too slow.

import { execFile, execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Git } from '../src/core/git.ts';
import { findDirs, readGraph, type GraphOptions } from '../src/core/graph.ts';
import { patience } from '../src/core/match.ts';
import type { Graph } from '../src/protocol.ts';

// Checks also run on busy computers, and only the ones in a window are about speed.
patience.milliseconds = 20_000;

const tempRoot = join(realpathSync.native(tmpdir()), 'intertwine');

let owner = String(process.pid);

/** For `drive`, whose folders and window have to outlive the command that made them. */
export function keepTemp(): void {
	owner = 'keep';
}

/** The name says which process it belongs to, so that it can be cleaned up if that process is killed. */
export function tempDir(prefix: string): string {
	mkdirSync(tempRoot, { recursive: true });
	return mkdtempSync(join(tempRoot, `${prefix}-${owner}-`));
}

/** Folders from processes that are gone. */
export function abandonedTemp(): string[] {
	if (!existsSync(tempRoot)) return [];
	return readdirSync(tempRoot).filter(name => {
		const pid = /-(\d+)-[^-]+$/.exec(name)?.[1];
		return pid && !alive(Number(pid));
	}).map(name => join(tempRoot, name));
}

export function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** Deletes a folder made by `tempDir`. Refuses anything else. */
export function removeTemp(dir: string): void {
	if (!dir.startsWith(tempRoot)) throw new Error(`Not a temp folder: ${dir}`);
	try {
		// Links go first, so that nothing behind them can be touched.
		for (const entry of readdirSync(dir, { withFileTypes: true })) if (entry.isSymbolicLink()) unlinkSync(join(dir, entry.name));
		rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	} catch {
		// Windows can hold a handle for a moment after a process exits. It is only temp space.
	}
}

/** An environment that ignores the machine's own Git config, so repos behave the same everywhere. */
export function gitEnv(): NodeJS.ProcessEnv {
	const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_')));
	mkdirSync(tempRoot, { recursive: true });
	const config = join(tempRoot, 'gitconfig');
	if (!existsSync(config)) {
		writeFileSync(config, [
			'[user]', 'name = Ada Park', 'email = ada@example.com',
			'[init]', 'defaultBranch = main',
			'[core]', 'autocrlf = false', 'editor = true',
			'[advice]', 'detachedHead = false',
			'[protocol "file"]', 'allow = always', '',
		].join('\n'));
	}
	return { ...env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
}

const env = gitEnv();

export function git(cwd: string, ...args: string[]): string {
	return execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 }).trimEnd();
}

/** The same, without blocking, so many repos can be checked at once. */
export async function gitAsync(cwd: string, ...args: string[]): Promise<string> {
	return (await promisify(execFile)('git', args, { cwd, env, maxBuffer: 1 << 28, windowsHide: true })).stdout.trimEnd();
}

export interface CommitOptions {
	parents?: string[];
	message?: string;
	author?: string;
	files?: Record<string, string>;
}

const START = Date.UTC(2026, 0, 5, 9) / 1000;
/** A moment three days after the first commit, in milliseconds. For pages that say how long ago something was. */
export const NOW = (START + 75 * 3600) * 1000;

export class RepoBuilder {
	private readonly marks = new Map<string, number>();
	private readonly trees = new Map<string, Record<string, string>>();
	private readonly out: string[] = [];
	private readonly refs: string[] = [];
	private date = START;
	private head = 'main';

	/** Adds a commit called `name`, so later calls can refer to it. */
	commit(name: string, options: CommitOptions = {}): this {
		const { parents = [], message = name, author = 'Ada Park', files = { [`${name.replace(/\W/g, '-')}.txt`]: `${name}\n` } } = options;
		const mark = this.marks.size + 1;
		const date = this.date += 3600;
		const who = `${author} <${author.split(' ')[0].toLowerCase()}@example.com> ${date} +0000`;
		// Merges take both sides, as a clean `git merge` would. Other commits inherit their parent's files.
		const tree = Object.assign(Object.create(parents.length === 1 ? this.trees.get(parents[0])! : null), ...parents.length > 1 ? parents.toReversed().map(parent => flat(this.trees.get(parent)!)) : [], files) as Record<string, string>;
		this.trees.set(name, tree);
		const from = parents.map((parent, i) => `${i ? 'merge' : 'from'} :${this.mark(parent)}\n`).join('');
		this.marks.set(name, mark);
		this.out.push(
			`commit refs/build/tmp\nmark :${mark}\nauthor ${who}\ncommitter ${who}\n${data(message)}${from}`,
			...Object.entries(parents.length > 1 ? flat(tree) : files).map(([path, content]) => `M 100644 inline ${path}\n${data(content)}`),
			// Each commit starts from its own parents, never from the last commit written.
			`reset refs/build/tmp\n\n`,
		);
		return this;
	}

	/** Adds a run of commits named `<prefix>1`, `<prefix>2`, ... on top of `parent`. */
	chain(prefix: string, count: number, parent?: string, options: (i: number) => CommitOptions = () => ({})): this {
		for (let i = 1; i <= count; i++) {
			const from = i > 1 ? `${prefix}${i - 1}` : parent;
			this.commit(`${prefix}${i}`, { parents: from ? [from] : [], ...options(i) });
		}
		return this;
	}

	/** Points a ref at a commit: `main`, or `origin/main` for a remote one. */
	branch(name: string, commit: string, remote = name.startsWith('origin/')): this {
		this.refs.push(`reset refs/${remote ? 'remotes' : 'heads'}/${name}\nfrom :${this.mark(commit)}\n\n`);
		return this;
	}

	/** The branch that is checked out. */
	on(branch: string): this {
		this.head = branch;
		return this;
	}

	private mark(name: string): number {
		const mark = this.marks.get(name);
		if (!mark) throw new Error(`No commit called ${name}`);
		return mark;
	}

	/** Writes the repo and returns the hash of every named commit. */
	build(dir: string, options: { checkout?: boolean; remote?: string } = {}): Map<string, string> {
		// What `git init` would make, without starting a process.
		const files = join(dir, '.git');
		for (const folder of ['objects', 'refs']) mkdirSync(join(files, folder), { recursive: true });
		writeFileSync(join(files, 'HEAD'), `ref: refs/heads/${this.head}\n`);
		writeFileSync(join(files, 'config'), '[core]\n\trepositoryformatversion = 0\n\tfilemode = false\n\tbare = false\n\tlogallrefupdates = true\n');
		const marks = join(files, 'build-marks');
		execFileSync('git', ['fast-import', '--quiet', '--force', `--export-marks=${marks}`], {
			cwd: dir, env, input: [...this.out, ...this.refs, 'reset refs/build/tmp\nfrom 0000000000000000000000000000000000000000\n\n'].join(''),
		});
		const hashOf = new Map(readFileSync(marks, 'utf8').trim().split('\n').map(line => {
			const [mark, hash] = line.split(' ');
			return [Number(mark.slice(1)), hash];
		}));
		if (this.refs.some(ref => ref.startsWith('reset refs/remotes/origin/main\n'))) {
			writeFileSync(join(files, 'refs', 'remotes', 'origin', 'HEAD'), 'ref: refs/remotes/origin/main\n');
		}
		if (options.remote) {
			git(tempRoot, 'init', '-q', '--bare', '-b', 'main', options.remote);
			git(dir, 'remote', 'add', 'origin', options.remote);
			git(dir, 'push', '-q', 'origin', 'refs/remotes/origin/*:refs/heads/*', '^refs/remotes/origin/HEAD');
			const names = this.refs.map(ref => /^reset refs\/(?:heads|remotes)\/(.*)\n/.exec(ref)![1]);
			appendFileSync(join(files, 'config'), names
				.filter(name => names.includes(`origin/${name}`))
				.map(name => `[branch "${name}"]\n\tremote = origin\n\tmerge = refs/heads/${name}\n`).join(''));
		}
		if (options.checkout !== false) git(dir, 'reset', '-q', '--hard');
		return new Map([...this.marks].map(([name, mark]) => [name, hashOf.get(mark)!]));
	}
}

/** Trees inherit from their parent's, so that long histories stay cheap. */
function flat(tree: Record<string, string>): Record<string, string> {
	const all: Record<string, string> = {};
	for (const path in tree) all[path] = tree[path];
	return all;
}

function data(text: string): string {
	return `data ${Buffer.byteLength(text)}\n${text}\n`;
}

/** Adds a commit to a branch of a bare repo, as if a teammate had pushed it. */
export function pushFromTeammate(remote: string, branch: string, message: string): string {
	const who = `Sam Ortiz <sam@example.com> ${Math.floor(Date.now() / 1000)} +0000`;
	execFileSync('git', ['fast-import', '--quiet', '--force'], {
		cwd: remote, env,
		input: `commit refs/heads/${branch}\nauthor ${who}\ncommitter ${who}\n${data(message)}from refs/heads/${branch}^0\n`
			+ `M 100644 inline ${message.replace(/\W+/g, '-')}.txt\n${data(`${message}\n`)}\n`,
	});
	return git(remote, 'rev-parse', branch);
}

/** The graph of a folder, as the extension would read it. `undefined` without a repo, or without commits. */
export async function maybeGraph(dir: string, options?: GraphOptions): Promise<Graph | undefined> {
	const repo = new Git(dir);
	const dirs = await findDirs(repo);
	return dirs && readGraph(repo, dirs, options);
}

export async function graphOf(dir: string, options?: GraphOptions): Promise<Graph> {
	const graph = await maybeGraph(dir, options);
	if (!graph) throw new Error(`no graph in ${dir}`);
	return graph;
}

/** Runs a script with Node, and collects what it prints. */
export function runNode(cwd: string, ...args: string[]): Promise<{ code: number | null; output: string }> {
	return new Promise(done => {
		const child = spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
		let output = '';
		for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => output += String(chunk));
		child.on('close', code => done({ code, output }));
	});
}
