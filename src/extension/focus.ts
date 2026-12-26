import * as vscode from 'vscode';
import type { FromWebview } from '../protocol.ts';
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
/** Set once the offer to move the Terminal has been answered. */
const answered = 'terminalOfferAnswered';

/** What to bring back when leaving focus mode. */
interface Closed {
	sideBar: boolean;
	auxiliaryBar: boolean;
	/** The panel was closed, so close it again. */
	panel: boolean;
	/** The panel showed the Terminal instead of the graph. */
	terminal: boolean;
	/** The most of the window's height that the graph has had since. */
	tallest: number;
}
const remembered = 'focusMode';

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
	/** `globalState` for the offer, `workspaceState` for what to bring back, so both outlive the window. */
	private readonly context: vscode.ExtensionContext;
	private readonly subscriptions: vscode.Disposable[];
	/** What to bring back when leaving. `undefined` when not in focus mode. */
	private closed?: Closed;
	/** How much of the window's height the graph has. */
	private height = 0;
	private busy: Promise<unknown> = Promise.resolve();

	constructor(view: GraphView, context: vscode.ExtensionContext) {
		this.view = view;
		this.context = context;
		this.closed = context.workspaceState.get<Closed>(remembered);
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
			view.onMessage(message => void this.hear(message)),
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
		return !!this.closed && this.view.visible && this.height > this.closed.tallest * 0.85;
	}

	private async enter({ sideBar = true, auxiliaryBar = false, panel = true }: Around, maximized: boolean): Promise<void> {
		// Coming back after opening a commit: still bring back what was closed the first time.
		const { closed } = this;
		const { visible } = this.view;
		await this.remember({
			sideBar: sideBar || !!closed?.sideBar,
			auxiliaryBar: auxiliaryBar || !!closed?.auxiliaryBar,
			panel: closed ? closed.panel : !panel,
			// VS Code doesn't say which tab of the panel was open, but it is nearly always this one.
			terminal: closed ? closed.terminal : panel && !visible && !!vscode.window.activeTerminal,
			tallest: 0,
		});
		await run('workbench.action.closeSidebar');
		await run('workbench.action.closeAuxiliaryBar');
		await run(`${GraphView.id}.focus`);
		if (!maximized) await run('workbench.action.toggleMaximizedPanel');
		if (panel && visible) return;
		// In older versions, the Terminal takes the focus a moment later if it comes into view with the panel, or has just left it.
		await new Promise(resolve => setTimeout(resolve, 250));
		await run(`${GraphView.id}.focus`);
	}

	private async leave(): Promise<void> {
		const { sideBar, auxiliaryBar, panel, terminal } = this.closed!;
		await this.remember(undefined);
		await run('workbench.action.toggleMaximizedPanel');
		// Focusing a side bar opens it, and does nothing worse if it is open already.
		if (auxiliaryBar) await run('workbench.action.focusAuxiliaryBar');
		if (sideBar) await run('workbench.action.focusSideBar');
		if (panel) await run('workbench.action.closePanel');
		await run(terminal ? 'workbench.action.terminal.focus' : 'workbench.action.focusActiveEditorGroup');
	}

	private async remember(closed: Closed | undefined): Promise<void> {
		this.closed = closed;
		await this.context.workspaceState.update(remembered, closed);
	}

	private async hear(message: FromWebview): Promise<void> {
		if (message.type === 'size') {
			this.height = message.share;
			if (this.closed && message.share > this.closed.tallest) await this.remember({ ...this.closed, tallest: message.share });
		} else if (message.type === 'ready' && !this.context.globalState.get(answered)) {
			// In the graph, not as a notification: those can go straight to the bell menu, unseen.
			this.view.tell({ type: 'offer' });
		} else if (message.type === 'terminal') {
			await this.context.globalState.update(answered, true);
			if (message.move) await moveTerminal();
		}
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
