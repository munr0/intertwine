import * as vscode from 'vscode';
import { GraphView } from './view.ts';

/** What is on screen before a toggle. VS Code only tells `when` clauses, so keybindings and menus pass it in. */
export interface Around {
	sideBar?: boolean;
	auxiliaryBar?: boolean;
	panel?: boolean;
	maximized?: boolean;
}

const run = (command: string, ...args: unknown[]) => vscode.commands.executeCommand(command, ...args);

const TOGGLE = 'intertwine.toggleFocusMode';
const container = 'intertwine';
const MOVE = 'Move Terminal';
const offered = 'offeredTerminal';

/** The same command under other names, because a menu can't pass arguments, only choose a command. */
const variants: Record<string, Around> = {
	neither: { sideBar: false, auxiliaryBar: false, maximized: false },
	sideBar: { sideBar: true, auxiliaryBar: false, maximized: false },
	auxiliaryBar: { sideBar: false, auxiliaryBar: true, maximized: false },
	both: { sideBar: true, auxiliaryBar: true, maximized: false },
	maximized: { maximized: true },
};

/** Turns VS Code into graph and terminal, and back. Never touches editor tabs. */
export class FocusMode implements vscode.Disposable {
	private readonly view: GraphView;
	private readonly memory: vscode.Memento;
	private readonly subscriptions: vscode.Disposable[];
	/** What to bring back when leaving. `undefined` when not in focus mode. */
	private closed?: Required<Omit<Around, 'maximized'>>;
	/** How much of the window's height the graph has, and the most it had since focus mode began. */
	private height = 0;
	private tallest = 0;
	private busy: Promise<unknown> = Promise.resolve();

	constructor(view: GraphView, memory: vscode.Memento) {
		this.view = view;
		this.memory = memory;
		const button = vscode.window.createStatusBarItem('intertwine.focus', vscode.StatusBarAlignment.Left, -1);
		button.name = 'Intertwine: Toggle Focus Mode';
		button.text = '$(git-merge) Graph';
		button.tooltip = 'Toggle Focus Mode: only the graph and the terminal';
		button.command = TOGGLE;
		button.show();
		this.subscriptions = [
			button,
			vscode.commands.registerCommand(TOGGLE, (around?: Around) => this.toggle(around)),
			...Object.entries(variants).map(([name, around]) => vscode.commands.registerCommand(`${TOGGLE}.${name}`, () => this.toggle(around))),
			vscode.commands.registerCommand('intertwine.moveTerminal', () => moveTerminal()),
			view.onVisible(visible => visible && void this.offerTerminal()),
			view.onMessage(message => {
				if (message.type !== 'size') return;
				this.height = message.share;
				this.tallest = Math.max(this.tallest, message.share);
			}),
		];
	}

	/** One at a time, so a double press can't leave things half way. */
	private toggle(around: Around = {}): Promise<unknown> {
		return this.busy = this.busy.catch(() => undefined).then(() => {
			const maximized = around.maximized ?? this.seemsMaximized();
			return this.closed && maximized && this.view.visible ? this.leave() : this.enter(around, maximized);
		});
	}

	/** For the status bar button, which knows nothing of what is around it. Opening an editor shrinks the panel again. */
	private seemsMaximized(): boolean {
		return !!this.closed && this.view.visible && this.height > this.tallest * 0.85;
	}

	private async enter({ sideBar = true, auxiliaryBar = false, panel = true }: Around, maximized: boolean): Promise<void> {
		// Coming back after opening a commit: still bring back what was closed the first time.
		const { closed } = this;
		this.closed = {
			sideBar: sideBar || !!closed?.sideBar,
			auxiliaryBar: auxiliaryBar || !!closed?.auxiliaryBar,
			panel: closed ? closed.panel : !panel,
		};
		this.tallest = 0;
		await run('workbench.action.closeSidebar');
		await run('workbench.action.closeAuxiliaryBar');
		await run(`${GraphView.id}.focus`);
		if (!maximized) await run('workbench.action.toggleMaximizedPanel');
	}

	private async leave(): Promise<void> {
		const { sideBar, auxiliaryBar, panel } = this.closed!;
		this.closed = undefined;
		await run('workbench.action.toggleMaximizedPanel');
		// Focusing a side bar opens it, and does nothing worse if it is open already.
		if (auxiliaryBar) await run('workbench.action.focusAuxiliaryBar');
		if (sideBar) await run('workbench.action.focusSideBar');
		if (panel) await run('workbench.action.closePanel');
		await run('workbench.action.focusActiveEditorGroup');
	}

	/** Once, the first time the graph is seen. The layout is only changed after a yes. */
	private async offerTerminal(): Promise<void> {
		if (this.memory.get(offered)) return;
		await this.memory.update(offered, true);
		const choice = await vscode.window.showInformationMessage('Put the Terminal beside the graph, so you can see it react as you type?', MOVE, 'Not Now');
		if (choice === MOVE) await moveTerminal();
	}

	dispose(): void {
		for (const subscription of this.subscriptions) subscription.dispose();
	}
}

async function moveTerminal(): Promise<void> {
	try {
		// Not documented, so be ready for it to go away.
		await run('vscode.moveViews', { viewIds: ['terminal'], destinationId: `workbench.view.extension.${container}` });
		await run(`${GraphView.id}.focus`);
		await run('terminal.focus');
	} catch {
		const how = 'View: Move View';
		const choice = await vscode.window.showInformationMessage(`VS Code did not move the Terminal. You can do it yourself: run “${how}”, then choose Terminal, then Intertwine.`, how);
		if (choice) await run('workbench.action.moveView');
	}
}
