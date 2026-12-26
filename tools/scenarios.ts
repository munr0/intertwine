// Named test repos, shared by `drive`, the UI checks and the screenshots.

import { join } from 'node:path';
import { git, RepoBuilder, tempDir } from './repo.ts';

export interface Scenario {
	/** The folder to open. */
	dir: string;
	/** Hash of every commit, by the name used below. */
	commits: Map<string, string>;
	/** The bare repo that `origin` points at, if there is one. */
	remote?: string;
	/** The temp folder that holds all of it. */
	root: string;
}

type Build = (root: string) => Omit<Scenario, 'root'>;

const people = ['Ada Park', 'Sam Ortiz', 'Priya Nair', 'Lee Wong'];

function finish(builder: RepoBuilder, root: string, name = 'project'): Omit<Scenario, 'root'> {
	const dir = join(root, name);
	const remote = join(root, `${name}-remote.git`);
	return { dir, remote, commits: builder.build(dir, { remote }) };
}

const trunkMessages = [
	'Set up project', 'Add router', 'Add health check', 'Cache config', 'Fix flaky date test', 'Bump dependencies',
	'Log request IDs', 'Add rate limiter', 'Split user model', 'Speed up cold start', 'Fix typo in docs', 'Add metrics endpoint',
	'Retry failed jobs', 'Drop old migration', 'Tidy error pages',
];

function trunk(count: number, builder = new RepoBuilder()): RepoBuilder {
	return builder.chain('T', count, undefined, i => ({
		message: trunkMessages[(i - 1) % trunkMessages.length], author: people[i % people.length],
	}));
}

/** The everyday case: your branch, a teammate on top of it, one of your own, and unrelated work that must stay hidden. */
function team(): RepoBuilder {
	const builder = trunk(24)
		.commit('F1', { parents: ['T12'], message: 'Add login form' })
		.commit('F2', { parents: ['F1'], message: 'Validate email\n\nChecks the address before the form is sent, so the server\nnever sees one it would only reject.' })
		.commit('S1', { parents: ['F1'], message: 'Test login form', author: 'Sam Ortiz' })
		.commit('S2', { parents: ['S1'], message: 'Test empty password', author: 'Sam Ortiz' })
		.commit('F3', { parents: ['F2'], message: 'Remember me checkbox' })
		.commit('F4', { parents: ['F3'], message: 'Show sign-in errors inline' })
		.commit('P1', { parents: ['F2'], message: 'Try a wider layout' })
		.chain('U', 3, 'T10', i => ({ message: `Rewrite guide, part ${i}`, author: 'Lee Wong' }))
		.branch('origin/main', 'T24').branch('main', 'T12')
		.branch('login', 'F4').branch('origin/login', 'F2')
		.branch('origin/sam/login-tests', 'S2').branch('login-wide', 'P1')
		.branch('origin/lee/docs', 'U3');
	builder.head = 'login';
	return builder;
}

export const scenarios = {
	team: root => finish(team(), root),

	/** A clean feature branch at the tip of trunk, where every rebase step is easy to follow. */
	rebase: root => {
		const builder = trunk(8)
			.chain('F', 3, 'T5', i => ({ message: ['Add search box', 'Rank results', 'Highlight matches'][i - 1] }))
			.branch('origin/main', 'T8').branch('main', 'T8').branch('search', 'F3').branch('origin/search', 'F1');
		builder.head = 'search';
		return finish(builder, root);
	},
} satisfies Record<string, Build>;

export type ScenarioName = keyof typeof scenarios;

export function buildScenario(name: ScenarioName): Scenario {
	const root = tempDir(name);
	return { ...(scenarios[name] as Build)(root), root };
}

if (import.meta.main) {
	const scenario = buildScenario((process.argv[2] ?? 'team') as ScenarioName);
	console.log(scenario.dir);
	console.log(git(scenario.dir, 'log', '--graph', '--oneline', '--all'));
}
