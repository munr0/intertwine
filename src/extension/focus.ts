import { setTimeout as sleep } from 'node:timers/promises';
import * as vscode from 'vscode';
import type { FromWebview } from '../protocol.ts';
import type { GraphView } from './view.ts';

/**
 * What is on screen before a toggle. VS Code only tells `when` clauses, so keybindings and menus pass it in.
 * What they leave out is worked out from how the graph changes size.
 */
export interface Around {
	sideBar?: boolean;
	auxiliaryBar?: boolean;
	panel?: boolean;
	maximized?: boolean;
	/** The keyboard is in the Terminal. */
	typing?: boolean;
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
	/** It was maximized already, so leave it so. */
	maximized: boolean;
	/** The panel showed the Terminal instead of the graph. */
	terminal: boolean;
	/** The keyboard was in the Terminal. `undefined` when that isn't known. */
	typing?: boolean;
	/** The most of the window's height that the graph has had since. */
	tallest: number;
}
const remembered = 'focusMode';

/** Milliseconds to wait for the graph before going on without it. */
const LONGEST = 3000;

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
	/** The latest from the graph. */
	private size = { width: 0, height: 0, share: 0 };
	private resized = 0;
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
			vscode.commands.registerCommand('intertwine.moveTerminal', () => moveTerminal(view)),
			view.onMessage(message => void this.hear(message)),
		];
	}

	/** One at a time, so a double press can't leave things half way. */
	private toggle(around: Around = {}): Promise<unknown> {
		return this.busy = this.busy.catch(() => undefined).then(async () => {
			// Then what is known about the size has to be up to date.
			if (around.maximized === undefined && this.view.visible) await this.hears(() => false, 0);
			const maximized = around.maximized ?? this.seemsMaximized();
			return this.closed && maximized && this.view.visible ? this.leave(around.typing) : this.enter(around, maximized);
		});
	}

	/** For the status bar button, which knows nothing of what is around it. Opening an editor shrinks the panel again. */
	private seemsMaximized(): boolean {
		return !!this.closed && this.view.visible && this.isTall(this.closed.tallest);
	}

	private isTall(tallest: number): boolean {
		return this.size.share > tallest * 0.85;
	}

	private async enter(around: Around, maximized: boolean): Promise<void> {
		const { panel = true } = around;
		// Coming back after opening a commit: still bring back what was closed the first time.
		const { closed } = this;
		const { visible } = this.view;
		if (around.sideBar === undefined || around.auxiliaryBar === undefined) {
			// The graph has to be there to be measured.
			if (!visible) this.size.width = 0;
			await this.view.focus();
			await until(() => this.size.width > 0, LONGEST);
		}
		const sideBar = await this.close('workbench.action.closeSidebar', around.sideBar);
		const auxiliaryBar = await this.close('workbench.action.closeAuxiliaryBar', around.auxiliaryBar);
		await this.view.focus();
		// Stored before the panel grows, in case the window closes or reloads right after.
		await this.remember({
			// VS Code doesn't say which tab of the panel was open, but it is nearly always the Terminal.
			...closed ?? { panel: !panel, maximized, terminal: panel && !visible && !!vscode.window.activeTerminal, typing: around.typing },
			sideBar: sideBar || !!closed?.sideBar,
			auxiliaryBar: auxiliaryBar || !!closed?.auxiliaryBar,
			tallest: 0,
		});
		if (!maximized && !await this.maximize(around.maximized !== undefined) && !closed) this.closed!.maximized = true;
		await this.remember({ ...this.closed!, tallest: this.size.share });
		if (panel && visible) return;
		await this.view.keepFocus();
	}

	/** `now` says whether the keyboard is in the Terminal, if that is known. */
	private async leave(now: boolean | undefined): Promise<void> {
		const { sideBar, auxiliaryBar, panel, maximized, terminal, typing, tallest } = this.closed!;
		// A click on a button moves the focus just before this, so what counts is where it was before the click.
		const clicked = now === undefined && Date.now() - this.view.focusChanged < 400;
		const inGraph = now === undefined ? this.view.focused !== clicked : !now;
		await this.remember(undefined);
		if (!maximized) await this.unmaximize(tallest);
		if (auxiliaryBar) await this.open('workbench.action.toggleAuxiliaryBar');
		if (sideBar) await this.open('workbench.action.toggleSidebarVisibility');
		if (panel) {
			await run('workbench.action.closePanel');
			await run('workbench.action.focusActiveEditorGroup');
		} else if (terminal || inGraph && typing) {
			await run('workbench.action.terminal.focus');
		} else if (inGraph) {
			// Never into a file unless that is where it came from: the next thing typed may be a Git command.
			await (typing === false && now === false && !maximized ? run('workbench.action.focusActiveEditorGroup') : this.view.focus());
		} else if (vscode.window.activeTerminal) {
			// It was in the Terminal beside the graph. A click on the button has taken it from there.
			await run('workbench.action.terminal.focus');
			// Unless they aren't side by side after all, and this has covered the graph.
			if (await until(() => !this.view.visible, 100)) await this.view.focus();
		}
	}

	/** Closes a side bar, and says whether it was open: the graph gets wider then. */
	private async close(command: string, known: boolean | undefined): Promise<boolean> {
		const { width } = this.size;
		await run(command);
		return known ?? await this.hears(() => this.size.width > width + 2, 300);
	}

	/** Opens a side bar by its toggle, which leaves the focus alone. If it was open by now, that closes it, so do it again. */
	private async open(toggle: string): Promise<void> {
		const { width } = this.size;
		await run(toggle);
		await this.hears(() => Math.abs(this.size.width - width) > 2, 300);
		if (this.size.width > width + 2) await run(toggle);
	}

	/** In older versions, just opening the command palette can do this already, and then the toggle does the opposite. */
	private async unmaximize(tallest: number): Promise<void> {
		await run('workbench.action.toggleMaximizedPanel');
		await this.hears(() => !this.isTall(tallest), 500);
		// That may have been from before the toggle, with another change still on its way.
		await this.settled();
		if (this.isTall(tallest)) await run('workbench.action.toggleMaximizedPanel');
	}

	/**
	 * Waits for the graph to report a change, and says whether it did. It has at least `shortest` milliseconds, and always
	 * the time that it takes to answer twice: on a slow computer, a change of size can take a second to come through.
	 */
	private async hears(change: () => boolean, shortest: number): Promise<boolean> {
		let answered = false;
		void this.view.answer().then(() => this.view.answer()).then(() => { answered = true; });
		const start = Date.now();
		await until(() => change() || answered && Date.now() - start > shortest, LONGEST);
		return change();
	}

	private settled(): Promise<boolean> {
		return until(() => Date.now() - this.resized > 100, 500);
	}

	/** Maximizes the panel, and says whether it wasn't before. If it was, the toggle makes it smaller. */
	private async maximize(sure: boolean): Promise<boolean> {
		const { height } = this.size;
		await run('workbench.action.toggleMaximizedPanel');
		await this.hears(() => Math.abs(this.size.height - height) > 2, 500);
		await this.settled();
		if (sure || this.size.height >= height) return true;
		await run('workbench.action.toggleMaximizedPanel');
		return false;
	}

	private async remember(closed: Closed | undefined): Promise<void> {
		this.closed = closed;
		await this.context.workspaceState.update(remembered, closed);
	}

	private async hear(message: FromWebview): Promise<void> {
		if (message.type === 'size') {
			this.size = message;
			this.resized = Date.now();
			if (this.closed && message.share > this.closed.tallest) await this.remember({ ...this.closed, tallest: message.share });
		} else if (message.type === 'ready' && !this.context.globalState.get(answered)) {
			// In the graph, not as a notification: those can go straight to the bell menu, unseen.
			this.view.tell({ type: 'offer' });
		} else if (message.type === 'terminal') {
			await this.context.globalState.update(answered, true);
			if (message.move) await moveTerminal(this.view);
		}
	}

	dispose(): void {
		for (const subscription of this.subscriptions) subscription.dispose();
	}
}

/** Waits for something the graph will report, and says whether it did in time. */
async function until(done: () => boolean, longest: number): Promise<boolean> {
	for (const start = Date.now(); !done(); await sleep(15)) if (Date.now() - start > longest) return false;
	return true;
}

async function moveTerminal(view: GraphView): Promise<void> {
	try {
		// Not documented, so be ready for it to go away.
		await run('vscode.moveViews', { viewIds: ['terminal'], destinationId: `workbench.view.extension.${container}` });
		await view.focus();
		await run('terminal.focus');
	} catch {
		const how = 'View: Move View';
		const choice = await vscode.window.showInformationMessage(`VS Code did not move the Terminal. You can do it yourself: run “${how}”, then choose Terminal, then Intertwine.`, how);
		if (choice) await run('workbench.action.moveView');
	}
}
