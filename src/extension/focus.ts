import * as vscode from 'vscode';
import { onDidShowChanges } from './diff.ts';
import type { GraphView } from './view.ts';

/**
 * How the window looked before a toggle: for each part, the command that brings it back. VS Code tells only `when`
 * clauses what is open, so the keybindings pass it in. See `tools/keybindings.ts`.
 */
export interface Around {
	sideBar?: string;
	auxiliaryBar?: string;
	panel?: string;
	maximized?: boolean;
}

const run = (command: string) => vscode.commands.executeCommand(command);
const showTerminal = () => run('workbench.action.terminal.focus');
/** This always brings the editors back from behind a maximized panel, but only if there are any. */
const showEditors = () => run('workbench.action.focusActiveEditorGroup');
const hasEditors = () => vscode.window.tabGroups.all.some(group => group.tabs.length);

const TOGGLE = 'intertwine.toggleFocusMode';
/** Not `focusMode`, which held something else before the graph had its own tab. */
const remembered = 'before';
/** What to go back to if nothing says what was there. */
const usual = 'workbench.view.explorer';
const CLOSE_PANEL = 'workbench.action.closePanel';

/** Fills the window with the graph and the terminal, and goes back. Never touches editor tabs. */
export class FocusMode implements vscode.Disposable {
	private readonly view: GraphView;
	/** `workspaceState` holds what to bring back, so that it outlives the window. */
	private readonly state: vscode.Memento;
	private readonly subscriptions: vscode.Disposable[];
	/** What to bring back when leaving. `undefined` when not in focus mode. */
	private before?: Around;
	/** Something has opened since, and VS Code makes the panel smaller to show it. */
	private covered = false;
	/** Leaving closed the panel, and no terminal has been used since. */
	private panelClosed = false;
	private busy: Promise<unknown> = Promise.resolve();

	constructor(view: GraphView, state: vscode.Memento) {
		this.view = view;
		this.state = state;
		this.before = state.get<Around>(remembered);
		const button = vscode.window.createStatusBarItem('intertwine.focus', vscode.StatusBarAlignment.Left, -1);
		button.name = 'Intertwine: Toggle Focus Mode';
		button.text = '$(git-merge) Graph';
		button.tooltip = `Toggle Focus Mode: only the graph and the terminal\n${process.platform === 'darwin' ? 'Cmd' : 'Ctrl'}+Alt+G also brings back exactly what was open`;
		button.command = TOGGLE;
		button.show();
		const cover = () => { this.covered = true; };
		const used = () => { this.panelClosed = false; };
		this.subscriptions = [
			button,
			vscode.commands.registerCommand(TOGGLE, (around?: Around) => this.toggle(around)),
			vscode.window.tabGroups.onDidChangeTabs(({ opened }) => opened.length && cover()),
			// Not a change of tabs if it was open already.
			onDidShowChanges(cover),
			vscode.window.onDidChangeActiveTerminal(used),
			// Others can be a tool's, at work on its own.
			vscode.window.onDidStartTerminalShellExecution(({ terminal }) => terminal === vscode.window.activeTerminal && used()),
		];
	}

	/** One at a time, so a double press can't leave things half way. */
	private toggle(given?: Around): Promise<unknown> {
		return this.busy = this.busy.catch(() => undefined).then(() => {
			const around = given ?? this.guess();
			const full = this.view.visible && (around.maximized ?? !this.covered);
			return full && this.before ? this.leave(this.before) : this.enter(around);
		});
	}

	/** For a button, which isn't told what is open. If no terminal was in use, the panel was most likely closed. */
	private guess(): Around {
		return { sideBar: usual, panel: this.panelClosed || !vscode.window.terminals.length ? CLOSE_PANEL : undefined };
	}

	private async enter(around: Around): Promise<void> {
		const { visible } = this.view;
		// Coming back after opening a commit: still go back to what was there the first time.
		// If the graph was up already, whatever it is in was too.
		const before = visible && this.before || { ...around, sideBar: visible ? undefined : around.sideBar };
		// Stored before anything changes, in case the window closes or reloads right after.
		await this.remember(before);
		// Before the graph, which can have been moved there. Left alone if nothing would open it again.
		if (around.auxiliaryBar) await run('workbench.action.closeAuxiliaryBar');
		await this.view.reveal();
		await showTerminal();
		if (!around.maximized) {
			// A panel that was closed can come back maximized. There is only a toggle, so start from what is known.
			if (hasEditors()) await showEditors();
			await run('workbench.action.toggleMaximizedPanel');
			await showTerminal();
		}
		this.covered = false;
	}

	private async leave(before: Around): Promise<void> {
		await this.remember(undefined);
		// The panel can be smaller already, and the toggle would do the opposite then.
		if (!before.maximized) await (hasEditors() ? showEditors() : run('workbench.action.toggleMaximizedPanel'));
		for (const command of [before.sideBar, before.auxiliaryBar, before.panel]) if (command) await run(command);
		this.panelClosed = before.panel === CLOSE_PANEL;
		// The next thing typed may be a Git command, so never move the keyboard from a terminal into a file.
		await (before.panel ? showEditors() : showTerminal());
	}

	private async remember(before: Around | undefined): Promise<void> {
		this.before = before;
		await this.state.update(remembered, before);
	}

	dispose(): void {
		for (const subscription of this.subscriptions) subscription.dispose();
	}
}
