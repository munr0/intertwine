// `npm run drive`: use the extension in a real, throwaway VS Code window, one command at a time.
// The window stays open between commands. See .claude/skills/drive/SKILL.md.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { keepTemp, pushFromTeammate, removeTemp } from './repo.ts';
import { buildScenario, scenarios, type Scenario, type ScenarioName } from './scenarios.ts';
import { letGo, project, start, stop, sweep, Window, type Session } from './vscode.ts';

interface State { size?: [width: number, height: number]; session: Session; scenario?: Omit<Scenario, 'commits'>; open: string }

const [verb = 'start', ...args] = process.argv.slice(2);
const name = process.env.DRIVE_SESSION ?? 'default';
const stateFile = join(project, '.tmp', `drive-${name}.json`);

const usage = `npm run drive -- <command>
  start [scenario|folder] [settings JSON]   open a window (scenarios: ${Object.keys(scenarios).join(', ')})
  type <command>          type a command in the terminal and press Enter
  command <title>         run a command by its exact name in the command palette
  key <keys>              press a key, such as Control+Backquote
  click <selector>        click in the workbench; add --graph to click inside the graph
  hover <selector>        same, for hovering
  select <branch>         pick a branch in the graph's dropdown
  leave                   move the pointer out of the graph
  teammate <branch> <message>  add a commit to a branch of the remote, as if someone had pushed it
  text                    print the graph's text
  eval <expression>       evaluate JavaScript in the graph
  shot <file.png>         take a screenshot of the window
  size <width> <height>   draw the window at another size, from now on
  info                    print the folders in use
  stop                    close the window and delete its folders
Set DRIVE_SESSION=<name> to drive several windows at once.`;

function read(): State {
	if (!existsSync(stateFile)) throw new Error('No window is open. Run: npm run drive -- start');
	return JSON.parse(readFileSync(stateFile, 'utf8')) as State;
}

async function withWindow(run: (window: Window) => Promise<unknown>): Promise<void> {
	const { session, size } = read();
	const window = await Window.attach(session);
	// The size only holds while something is connected, so every command sets it again.
	if (size) await window.resize(...size);
	try {
		const result = await run(window);
		if (result !== undefined) console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
	} finally {
		await window.detach();
	}
}

const inGraph = args.includes('--graph');
const selector = args.filter(arg => arg !== '--graph').join(' ');
const target = async (window: Window) => (inGraph ? await window.graph() : window.page).locator(selector).first();

const verbs: Record<string, () => Promise<void> | void> = {
	async start() {
		if (existsSync(stateFile)) throw new Error('A window is already open. Run: npm run drive -- stop');
		sweep();
		keepTemp();
		const [what = 'team', settings = '{}'] = args;
		const scenario = what in scenarios ? buildScenario(what as ScenarioName) : undefined;
		const open = scenario?.dir ?? resolve(what);
		const session = await start({ open, settings: JSON.parse(settings) as Record<string, unknown> });
		letGo(session);
		mkdirSync(join(project, '.tmp'), { recursive: true });
		writeFileSync(stateFile, JSON.stringify({ session, scenario, open }));
		await withWindow(window => window.page.title());
		console.log(`Opened ${open}`);
	},
	type: () => withWindow(window => window.type(args.join(' '))),
	command: () => withWindow(window => window.command(args.join(' '))),
	key: () => withWindow(window => window.page.keyboard.press(args[0])),
	click: () => withWindow(async window => (await target(window)).click()),
	hover: () => withWindow(async window => (await target(window)).hover()),
	select: () => withWindow(async window => { await (await window.graph()).locator('select').selectOption(args[0]); }),
	leave: () => withWindow(window => window.leaveGraph()),
	teammate() {
		const remote = read().scenario?.remote;
		if (!remote) throw new Error('This repo has no remote');
		const [branch, ...message] = args;
		console.log(pushFromTeammate(remote, branch, message.join(' ')));
	},
	text: () => withWindow(async window => (await window.graph()).locator('body').innerText()),
	eval: () => withWindow(async window => (await window.graph()).evaluate(args.join(' '))),
	shot: () => withWindow(window => window.screenshot(resolve(args[0]))),
	size() {
		writeFileSync(stateFile, JSON.stringify({ ...read(), size: [Number(args[0]), Number(args[1])] }));
	},
	info: () => console.log(JSON.stringify(read(), null, 2)),
	stop() {
		const { session, scenario } = read();
		stop(session);
		rmSync(stateFile);
		removeTemp(session.profile);
		if (scenario) removeTemp(scenario.root);
	},
};

if (!(verb in verbs)) {
	console.log(usage);
	process.exit(1);
}
await verbs[verb]();
process.exit(0);
