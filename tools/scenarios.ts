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

function finish(builder: RepoBuilder, root: string): Omit<Scenario, 'root'> {
	const dir = join(root, 'project');
	const remote = join(root, 'project-remote.git');
	return { dir, remote, commits: builder.build(dir, { remote }) };
}

const trunkMessages = [
	'Set up project', 'Add router', 'Add health check', 'Cache config', 'Fix flaky date test', 'Bump dependencies',
	'Log request IDs', 'Add rate limiter', 'Split user model', 'Speed up cold start', 'Fix typo in docs', 'Add metrics endpoint',
	'Retry failed jobs', 'Drop old migration', 'Tidy error pages',
];

function trunk(count: number, files: Record<string, string>[] = []): RepoBuilder {
	return new RepoBuilder().chain('T', count, undefined, i => ({
		message: trunkMessages[(i - 1) % trunkMessages.length], author: people[i % people.length], files: files[i - 1],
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
	return builder.on('login');
}

export const scenarios = {
	team: root => finish(team(), root),

	/** A clean feature branch at the tip of trunk, where every rebase step is easy to follow. */
	rebase: root => {
		const builder = trunk(8)
			.chain('F', 3, 'T5', i => ({ message: ['Add search box', 'Rank results', 'Highlight matches'][i - 1] }))
			.branch('origin/main', 'T8').branch('main', 'T8').branch('search', 'F3').branch('origin/search', 'F1');
		return finish(builder.on('search'), root);
	},

	/** For the recording in the README: two small features, each with a teammate's branch on it, in what looks like a real project. */
	demo: root => {
		const form = (...lines: string[]) => ({ 'src/login.ts': ['export function login(form: LoginForm) {', '\tconst { email, password } = form;', ...lines, '\treturn post("/login", { email, password });', '}', ''].join('\n') });
		const code = (name: string, value = '{}') => ({ [`src/${name}.ts`]: `export const ${name} = ${value};\n` });
		const router = [
			'import { config } from "./config";', 'import { health } from "./health";', '',
			'type Handler = (request: Request) => Promise<Response>;', '', 'const routes = new Map<string, Handler>();', '',
			'export function route(path: string, handler: Handler) {', '\troutes.set(config.base + path, handler);', '}', '',
			'export async function handle(request: Request) {', '\tconst handler = routes.get(new URL(request.url).pathname);', '\treturn handler ? handler(request) : new Response("Not found", { status: 404 });', '}', '',
			'route("/health", health);', '',
		].join('\n');
		const builder = trunk(11, [{ 'package.json': '{ "name": "shop" }\n' }, { 'src/router.ts': router }, code('health', 'async () => new Response("OK")'), code('config', '{ base: "/api" }'), code('dates'), { 'package-lock.json': '{}\n' }, code('log'), code('limits'), code('user'), code('start'), { 'README.md': '# Shop\n' }])
			.commit('Q1', { parents: ['T10'], message: 'Add search box', files: code('search') })
			.commit('Q2', { parents: ['Q1'], message: 'Rank results', files: code('ranking') })
			.commit('P1', { parents: ['Q1'], message: 'Cache results', author: 'Priya Nair', files: code('cache') })
			.commit('F1', { parents: ['T9'], message: 'Add login form', files: form() })
			.commit('F2', { parents: ['F1'], message: 'Validate email\n\nChecks the address before the form is sent, so the server\nnever sees one it would only reject.', files: form('\tif (!email.includes("@")) {', '\t\treturn fail("That is not an email address");', '\t}') })
			.commit('F3', { parents: ['F2'], message: 'Remember me checkbox', files: { 'src/remember.ts': 'export const remember = (days = 30) => days * 86_400;\n' } })
			.commit('S1', { parents: ['F2'], message: 'Test login form', author: 'Sam Ortiz', files: { 'src/login.test.ts': 'test("login", () => {});\n' } })
			.branch('origin/main', 'T11').branch('main', 'T11').branch('login', 'F3').branch('origin/login', 'F2').branch('origin/sam/login-tests', 'S1')
			.branch('search', 'Q2').branch('origin/search', 'Q2').branch('origin/priya/search-cache', 'P1');
		return finish(builder.on('search'), root);
	},

	/** One commit, on a trunk that has moved on by 300. */
	behind: root => {
		const builder = trunk(330).commit('F1', { parents: ['T30'], message: 'Fix the login redirect' })
			.branch('origin/main', 'T330').branch('main', 'T30').branch('fix/redirect', 'F1');
		return finish(builder.on('fix/redirect'), root);
	},

	/** Trunk merged into your branch, twice, and a side branch merged in. Trunk has newer commits than the ones merged. */
	merges: root => {
		const builder = trunk(16)
			.chain('F', 2, 'T5', i => ({ message: `Add export, part ${i}` }))
			.commit('M1', { parents: ['F2', 'T8'], message: "Merge branch 'main' into export" })
			.commit('F3', { parents: ['M1'], message: 'Export as CSV' })
			.chain('S', 2, 'F2', i => ({ message: `Quote cells, part ${i}`, author: 'Priya Nair' }))
			.commit('M2', { parents: ['F3', 'S2'], message: "Merge branch 'quoting' into export" })
			.commit('M3', { parents: ['M2', 'T12'], message: "Merge branch 'main' into export" })
			.commit('F4', { parents: ['M3'], message: 'Test the exporter' })
			.branch('origin/main', 'T16').branch('main', 'T12').branch('export', 'F4').branch('origin/export', 'M2');
		return finish(builder.on('export'), root);
	},

	/** You rebased onto Priya's unmerged work. You see what you share, plus what she has added since. */
	stacked: root => {
		const builder = trunk(14)
			.chain('P', 3, 'T10', i => ({ message: ['Add job queue', 'Store jobs', 'Run jobs in order'][i - 1], author: 'Priya Nair' }))
			.chain('Q', 2, 'P3', i => ({ message: ['Retry with backoff', 'Name the workers'][i - 1], author: 'Priya Nair' }))
			.chain('F', 2, 'P3', i => ({ message: ['Show queue length', 'Pause the queue'][i - 1] }))
			.branch('origin/main', 'T14').branch('origin/priya/queue', 'Q2').branch('queue-ui', 'F2');
		return finish(builder.on('queue-ui'), root);
	},

	/** Many people on top of your work, some with very long branch names. */
	crowd: root => {
		const builder = trunk(12).chain('F', 6, 'T8', i => ({ message: `Move billing to the new API, step ${i} of 6` }));
		for (let i = 1; i <= 9; i++) {
			builder.chain(`R${i}-`, 1 + i % 3, `F${1 + i % 5}`, j => ({ message: `Follow-up ${i}.${j}: adjust invoices for the new billing API`, author: people[i % 4] }))
				.branch(`origin/${people[i % 4].split(' ')[0].toLowerCase()}/billing-api-follow-up-number-${i}-with-a-long-name`, `R${i}-${1 + i % 3}`);
		}
		builder.branch('origin/main', 'T12').branch('move-billing-to-the-new-api-and-remove-the-old-one', 'F6').branch('origin/move-billing-to-the-new-api-and-remove-the-old-one', 'F3');
		return finish(builder.on('move-billing-to-the-new-api-and-remove-the-old-one'), root);
	},

	/** Trunk full of merged pull requests, which should fold away. */
	pulls: root => {
		const builder = trunk(3);
		let tip = 'T3';
		for (let i = 1; i <= 14; i++) {
			builder.chain(`W${i}-`, 1 + i % 4, i > 2 ? `M${i - 2}` : 'T3', j => ({ message: `Work ${i}.${j}`, author: people[i % 4] }))
				.commit(`M${i}`, { parents: [tip, `W${i}-${1 + i % 4}`], message: `Merge pull request #${100 + i} from ${people[i % 4].split(' ')[0].toLowerCase()}/work-${i}`, author: people[i % 4] });
			tip = `M${i}`;
		}
		builder.chain('F', 2, 'M10', i => ({ message: ['Add dark mode', 'Fix contrast'][i - 1] }))
			.branch('origin/main', 'M14').branch('dark-mode', 'F2').branch('origin/dark-mode', 'F1');
		return finish(builder.on('dark-mode'), root);
	},

	/** You rebased `login` after pushing it, and a teammate has pushed to it since. Another branch is still on the old commits. */
	rebased: root => {
		const messages = ['Add login form', 'Validate email', 'Remember me checkbox', 'Show sign-in errors inline'];
		const version = (i: number) => ({ message: messages[i - 1], files: { [`F${i}.txt`]: `F${i}\n` } });
		const builder = trunk(16).chain('F', 4, 'T12', version)
			.commit('S1', { parents: ['F3'], message: 'Test login form', author: 'Sam Ortiz' })
			.commit('U1', { parents: ['F4'], message: 'Fix crash on empty password', author: 'Priya Nair' })
			.chain('G', 4, 'T16', version)
			.branch('origin/main', 'T16').branch('main', 'T12').branch('login', 'G4').branch('origin/login', 'U1').branch('origin/sam/login-tests', 'S1');
		return finish(builder.on('login'), root);
	},

	/** Your branch was merged into trunk, and you went on with it. */
	continued: root => {
		const builder = trunk(8)
			.chain('F', 5, 'T4', i => ({ message: `Import contacts, part ${i}` }))
			.commit('M1', { parents: ['T8', 'F5'], message: "Merge branch 'contacts'" })
			.commit('T9', { parents: ['M1'], message: 'Release notes' })
			.chain('G', 2, 'F5', i => ({ message: `Export contacts, part ${i}` }))
			.branch('origin/main', 'T9').branch('contacts', 'G2').branch('origin/contacts', 'G1');
		return finish(builder.on('contacts'), root);
	},

	/** Nothing of your own yet: trunk and the tip only. */
	fresh: root => {
		const builder = trunk(20).branch('origin/main', 'T20').branch('main', 'T20').branch('ideas', 'T14').branch('origin/lee/docs', 'T9');
		return finish(builder.on('ideas'), root);
	},

	detached: root => {
		const scenario = finish(team().commit('D1', { parents: ['F4'], message: 'Try something on a detached HEAD' }), root);
		git(scenario.dir, 'checkout', '-q', '--detach', scenario.commits.get('D1')!);
		return scenario;
	},

	/** Branches that touch the same file, so changes to it can block a switch, a merge and a rebase. */
	conflict: root => {
		const builder = trunk(4)
			.commit('A1', { parents: ['T4'], message: 'Blue buttons', files: { 'style.txt': 'blue\n' } })
			.commit('B1', { parents: ['T4'], message: 'Green buttons', files: { 'style.txt': 'green\n', 'notes.txt': 'green\n' } })
			.commit('C1', { parents: ['A1'], message: 'Round corners' })
			.branch('origin/main', 'T4').branch('main', 'T4').branch('blue', 'A1').branch('green', 'B1').branch('corners', 'C1');
		return finish(builder.on('blue'), root);
	},

	/** No remote, no main, and commits with awkward text. */
	alone: root => {
		const builder = new RepoBuilder()
			.commit('A1', { message: 'First' })
			.commit('A2', { parents: ['A1'], message: '' })
			.commit('A3', { parents: ['A2'], message: '<b>Not bold</b> & "quoted"', author: 'Zoë Åström 🌿' })
			.commit('A4', { parents: ['A3'], message: `A subject that goes on and on, ${'well past the edge of any window, '.repeat(6)}and then stops` })
			.branch('trial', 'A4');
		builder.on('trial');
		const dir = join(root, 'project');
		return { dir, commits: builder.build(dir) };
	},

	/** A folder with no repo in it. */
	folder: root => ({ dir: root, commits: new Map() }),

	/** A repo with no commits. */
	empty: root => {
		const dir = join(root, 'project');
		return { dir, commits: new RepoBuilder().build(dir, { checkout: false }) };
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
