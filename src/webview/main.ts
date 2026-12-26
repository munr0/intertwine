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
	activate(row) {
		details.hide();
		if (row.fold) {
			if (!open.delete(row.id)) open.add(row.id);
			draw();
		} else if (row.commit && !row.commit.gap) {
			vscode.postMessage({ type: 'open', hash: row.commit.hash });
		}
	},
	point: (row, element, how) => row.commit && !row.commit.gap ? details.show(row.commit, graph!, element, how) : details.hide(),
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

window.addEventListener('message', ({ data }: MessageEvent<ToWebview>) => {
	if (data.type === 'offer') {
		byId('offer').hidden = false;
		return;
	}
	graph = data.type === 'graph' ? data.graph : undefined;
	for (const element of [byId('scroll'), document.querySelector('header')!]) element.hidden = !graph;
	byId('empty').hidden = !!graph;
	if (data.type === 'empty') byId('empty').textContent = data.text;
	if (graph) {
		switcher.update(graph, data.type === 'graph' ? data.answered : 0);
		showStale(data.type === 'graph' ? data.stale : undefined);
		byId('repo').textContent = data.type === 'graph' && data.repo || '';
		byId('note').textContent = graph.operation ? `Finish or abort the ${graph.operation} to switch branches.` : graph.trunk ? '' : noTrunk(graph);
	}
	draw(data.type === 'graph' ? data.moves : []);
});

function noTrunk({ badTrunk }: Graph): string {
	return badTrunk
		? `No branch is called “${badTrunk}”, so only your branch is shown. Check the setting intertwine.trunk.`
		: 'No main branch found, so only your branch is shown. Name it in the setting intertwine.trunk.';
}

new ResizeObserver(() => vscode.postMessage({ type: 'size', share: window.innerHeight / window.outerHeight })).observe(document.documentElement);
vscode.postMessage({ type: 'ready' });
