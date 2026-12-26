// Random repos, from a seed, so any failure can be replayed.

import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAsync, RepoBuilder } from './repo.ts';

export type Random = (below: number) => number;

/** mulberry32: small, fast and the same everywhere. */
export function random(seed: number): Random {
	return below => {
		seed = seed + 0x6D2B79F5 | 0;
		let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
		t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
		return Math.floor(((t ^ t >>> 14) >>> 0) / 4294967296 * below);
	};
}

const strangeConfig = `
[log]
	showSignature = true
	decorate = full
	date = relative
	follow = true
	abbrevCommit = true
[format]
	pretty = oneline
[color]
	ui = always
[core]
	abbrev = 5
	quotePath = true
[diff]
	noprefix = true
	mnemonicPrefix = true
	external = does-not-exist
[i18n]
	logOutputEncoding = ISO-8859-1
`;

const messages = ['Fix it', 'Ünïcode – ✓', 'Subject\n\nBody line one\nBody line two', '  odd   spacing ', 'Two\nline subject', ''];

/** Branches that fork from anywhere, merges of older commits, remotes ahead, behind or gone. */
export async function randomRepo(dir: string, seed: number): Promise<{ head: string; notes: string[] }> {
	const pick = random(seed);
	const chance = (percent: number) => pick(100) < percent;
	const builder = new RepoBuilder();
	const names: string[] = [];
	const lines = new Map([['main', '']]);
	const notes: string[] = [];
	const count = 4 + pick(pick(4) ? 30 : 90);
	for (let i = 0; i < count; i++) {
		const all = [...lines.keys()];
		let line = chance(45) ? 'main' : all[pick(all.length)];
		if (i > 1 && lines.size < 9 && chance(18)) {
			line = `b${lines.size}`;
			// Now and then a history of its own.
			lines.set(line, chance(4) ? '' : names[pick(names.length)]);
		}
		const tip = lines.get(line);
		const parents = tip ? [tip] : [];
		if (tip && chance(18)) {
			// Any commit, not only a branch tip.
			const other = names[pick(names.length)];
			if (other !== tip) parents.push(other);
		}
		const name = `c${i}`;
		builder.commit(name, { parents, message: `${messages[pick(messages.length)]}`, author: chance(20) ? 'Zoë Åström' : 'Sam Ortiz' });
		names.push(name);
		lines.set(line, name);
	}
	const branches = ['zz'];
	builder.branch('zz', names[pick(names.length)]);
	for (const [line, tip] of lines) {
		if (!tip) continue;
		const anywhere = () => chance(60) ? tip : names[pick(names.length)];
		if (line === 'main' ? chance(85) : chance(70)) {
			builder.branch(line, tip);
			branches.push(line);
		}
		if (line === 'main' ? chance(75) : chance(55)) builder.branch(`origin/${line}`, anywhere());
		if (chance(10)) builder.branch(`fork/${line}`, anywhere(), true);
	}
	let head = branches[pick(branches.length)];
	builder.head = head;
	const hashes = builder.build(dir, { checkout: false });
	if (chance(15)) {
		head = hashes.get(names[pick(names.length)])!;
		notes.push('detached');
		writeFileSync(join(dir, '.git', 'HEAD'), `${head}\n`);
	}
	if (chance(15)) {
		const free = branches.find(branch => branch !== head);
		if (free) {
			notes.push('worktree');
			await gitAsync(dir, 'worktree', 'add', '-q', join(dir, '..', `worktree-${seed}`), free);
		}
	}
	if (chance(40)) {
		notes.push('strange config');
		appendFileSync(join(dir, '.git', 'config'), strangeConfig);
	}
	return { head, notes };
}
