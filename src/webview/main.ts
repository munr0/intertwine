import type { FromWebview, Graph, Stale, ToWebview } from '../protocol.ts';
import { layout, type LaneMemory } from '../core/layout.ts';
import { Details } from './details.ts';
import { byId } from './dom.ts';
import { Scene } from './scene.ts';
import { Switcher } from './switcher.ts';
import './style.css';

interface State {
	/** Which branch the lanes were laid out for. */
	branch?: string;
	memory?: LaneMemory;
	open: string[];
}

declare function acquireVsCodeApi(): { postMessage(message: FromWebview): void; getState(): State | undefined; setState(state: State): void };

const vscode = acquireVsCodeApi();
const saved = vscode.getState();
const open = new Set(saved?.open);
let memory = saved?.memory;
let branch = saved?.branch;
let root: string | undefined;
let graph: Graph | undefined;

const details = new Details(byId('details'), byId('scroll'));
const scene = new Scene(byId('scroll'), {
	activate(row, stay = false) {
		details.hide();
		if (row.fold) {
			if (!open.delete(row.id)) open.add(row.id);
			draw();
		} else if (row.commit && !row.commit.gap) {
			vscode.postMessage({ type: 'open', hash: row.commit.hash, stay });
		}
	},
	point: (row, element, how) => row.commit && !row.commit.gap ? details.show(row.commit, graph!, element, how) : details.hide(),
	copy: hash => vscode.postMessage({ type: 'copy', hash }),
	leave: how => how === 'pointer' ? details.leave() : details.hide(),
	scroll: by => details.scroll(by),
});

const switcher = new Switcher(byId<HTMLSelectElement>('branch'), (name, id) => vscode.postMessage({ type: 'switch', branch: name, id }));

function draw(moves: [string, string][] = []): void {
	if (!graph) return;
	const selected = `${graph.root}\n${graph.head.branch ?? 'HEAD'}`;
	// Another branch gets lane 1 now, so everything is laid out afresh.
	if (selected !== branch) memory = undefined;
	branch = selected;
	// A rewritten commit keeps its lane.
	for (const [from, to] of moves) if (memory && from in memory.lanes) memory.lanes[to] = memory.lanes[from];
	const result = layout(graph, open, memory);
	memory = result.memory;
	details.hide();
	// Another repo has nothing to do with the last one, so there is nothing to follow with the eye.
	scene.update(graph, result, moves, graph.root !== root);
	root = graph.root;
	vscode.setState({ branch, memory, open: [...open] });
}

function showStale(stale: Stale | undefined): void {
	const time = stale?.since && new Date(stale.since).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
	byId('stale').textContent = !stale ? '' : time ? `⚠ Fetch failed, last worked at ${time}` : '⚠ Fetch failed';
	byId('stale').title = stale ? `Remote branches may be out of date.\n${stale.reason}` : '';
}

for (const [id, move] of [['move', true], ['stay', false]] as const) {
	byId(id).addEventListener('click', () => {
		byId('offer').hidden = true;
		vscode.postMessage({ type: 'terminal', move });
	});
}

for (const id of ['elsewhere', 'open']) byId(id).addEventListener('click', () => vscode.postMessage({ type: 'open-repo' }));

window.addEventListener('message', ({ data }: MessageEvent<ToWebview>) => {
	if (data.type === 'offer') {
		byId('offer').hidden = false;
		return;
	}
	if (data.type === 'ping') {
		// The first frame can still be from before a change of size.
		requestAnimationFrame(() => requestAnimationFrame(() => vscode.postMessage({ type: 'pong', id: data.id })));
		return;
	}
	if (data.type === 'opened') {
		scene.markOpened(data.hash);
		return;
	}
	graph = data.type === 'graph' ? data.graph : undefined;
	for (const element of [byId('scroll'), document.querySelector('header')!]) element.hidden = !graph;
	byId('empty').hidden = !!graph;
	if (data.type === 'empty') {
		byId('reason').textContent = data.text;
		byId('open').hidden = !data.open;
		byId('open').title = data.open ?? '';
		return;
	}
	const { graph: { root, operation, trunk }, repo = '', elsewhere } = data;
	switcher.update(data.graph, data.answered);
	showStale(data.stale);
	byId('repo').textContent = repo;
	byId('repo').title = `${root}\nThe graph follows the active terminal.`;
	byId('elsewhere').textContent = elsewhere ? `Terminal is in ${elsewhere.split('/').at(-1)!} – show it` : '';
	byId('elsewhere').title = elsewhere ? `Open ${elsewhere} in VS Code, and show its graph.` : '';
	const [note, more] = operation ? [`${operation === 'am' ? 'git am' : operation[0].toUpperCase() + operation.slice(1)} in progress`, 'Finish or abort it to switch branches.']
		: trunk ? ['', ''] : noTrunk(data.graph);
	byId('note').textContent = note;
	byId('note').title = note && `${note}\n${more}`;
	draw(data.moves);
});

/** Short enough for one line beside the dropdown, with the rest in the tooltip. */
function noTrunk({ badTrunk }: Graph): [note: string, more: string] {
	return [
		badTrunk ? `No “${badTrunk}”: check intertwine.trunk` : 'No trunk: set intertwine.trunk',
		'Only your own branch is shown, because the setting intertwine.trunk names no branch to compare it with.',
	];
}

const tellSize = () => vscode.postMessage({ type: 'size', width: innerWidth, height: innerHeight, share: innerHeight / outerHeight });
window.addEventListener('resize', tellSize);
tellSize();
for (const [event, here] of [['focus', true], ['blur', false]] as const) window.addEventListener(event, () => vscode.postMessage({ type: 'focus', here }));
if (document.hasFocus()) vscode.postMessage({ type: 'focus', here: true });
vscode.postMessage({ type: 'ready' });
