// Mistakes to plant for `npm run prove`, and the parts of `verify` that ought to notice each one.

export interface Bug { name: string; file: string; from: string; to: string; parts: string[] }

export const bugs: Bug[] = [
	// Logic
	{ name: 'logic: only one of your oldest commits is used to find related branches', file: 'src/core/graph.ts', from: 'containing(git, bottoms(own), signal)', to: 'containing(git, bottoms(own).slice(0, 1), signal)', parts: ['logic'] },
	{ name: 'logic: a detached HEAD does not count as local', file: 'src/core/graph.ts', from: "'--not', '--branches', 'HEAD']", to: "'--not', '--branches']", parts: ['logic'] },
	{ name: 'logic: the local main wins over origin/main', file: 'src/core/graph.ts', from: "'refs/remotes/origin/main', 'refs/heads/main',", to: "'refs/heads/main', 'refs/remotes/origin/main',", parts: ['logic-cases', 'logic'] },
	{ name: 'logic: one trunk commit too few below the fork', file: 'src/core/graph.ts', from: 'spine.length = Math.min(spine.length, depth + context + 1);', to: 'spine.length = Math.min(spine.length, depth + context);', parts: ['logic'] },
	{ name: 'logic: rewritten commits are matched by subject alone', file: 'src/core/match.ts', from: 'JSON.stringify([commit.author, commit.email, commit.date, commit.subject])', to: 'commit.subject', parts: ['logic-cases', 'motion'] },
	{ name: 'logic: the patch ID half of the matching never works', file: 'src/core/match.ts', from: "'--stable'", to: "'--stabel'", parts: ['logic-cases'] },
	{ name: 'logic: SSH may prompt during a background fetch', file: 'src/core/fetch.ts', from: '-o BatchMode=yes', to: '', parts: ['logic-cases'] },
	{ name: 'logic: a push is not noticed, because the graph looks unchanged', file: 'src/core/graph.ts', from: 'JSON.stringify([position, refLines,', to: 'JSON.stringify([position,', parts: ['logic-cases'] },
	// Layout and picture
	{ name: 'layout: a merge line runs through newer trunk commits', file: 'src/core/layout.ts', from: 'target.nodes[0].id === parent', to: 'target', parts: ['picture-layout'] },
	{ name: 'layout: a fold hides commits that a branch touches', file: 'src/core/layout.ts', from: 'if (!passes(commit, parent)) keep.add(parent);', to: ';', parts: ['picture-layout'] },
	{ name: 'layout: lanes are given out afresh every time', file: 'src/core/layout.ts', from: 'const last = before(strip);', to: 'const last = undefined as number | undefined;', parts: ['picture-layout'] },
	{ name: 'layout: rows are ordered by date', file: 'src/core/graph.ts', from: 'for (const tip of [...tips, ...byHash.keys()])', to: 'for (const tip of [...byHash.keys()].reverse())', parts: ['picture-layout', 'screenshots'] },
	{ name: 'picture: long branch names push the subject out of view', file: 'src/webview/style.css', from: '\tmax-width: 45%;\n', to: '\tflex-shrink: 0;\n', parts: ['picture-page'] },
	{ name: 'picture: unpushed commits look pushed', file: 'src/webview/scene.ts', from: 'local: { solid: 0, faint: 0 }', to: 'local: { solid: 1, faint: 0 }', parts: ['picture-page'] },
	{ name: 'picture: your own merged commits look like trunk\'s', file: 'src/core/layout.ts', from: "commit.copy ? 'copies' : spine.has(commit.hash) ? 'trunk' : 'merged'", to: "commit.copy ? 'copies' : 'trunk'", parts: ['picture-page'] },
	{ name: 'picture: a colour is fixed instead of the theme\'s', file: 'src/webview/style.css', from: '\tcolor: var(--vscode-foreground);\n', to: '\tcolor: #ddd;\n', parts: ['picture-page'] },
	{ name: 'logic: the remote copy of your branch is hidden once nothing is shared', file: 'src/core/graph.ts', from: ' || ref === counterpart;', to: ';', parts: ['logic-cases'] },
	{ name: 'logic: a teammate changing your commit looks like an old copy', file: 'src/core/graph.ts', from: 'if (same || copy.committed <= own.committed)', to: 'if (own)', parts: ['logic-cases'] },
	{ name: 'layout: an old copy that another branch grew from is folded away', file: 'src/core/layout.ts', from: 'remote.has(commit.hash) && isCopy(parent)', to: 'isCopy(parent)', parts: ['picture-layout', 'picture-page'] },
	{ name: 'picture: the open commit is not marked after an update', file: 'src/webview/scene.ts', from: '			.call(rows => this.showOpened(rows));', to: ';', parts: ['picture-page'] },
	// Motion
	{ name: 'motion: old copies vanish when pushed work is rebased', file: 'src/webview/scene.ts', from: 'if (stays.has(from)) twins', to: 'if (key === from) twins', parts: ['motion'] },
	{ name: 'motion: text jumps ahead of the dots', file: 'src/webview/scene.ts', from: '`translateY(${item.at.now.y - ROW / 2}px)`', to: '`translateY(${this.result!.rows.indexOf(item.row) * ROW}px)`', parts: ['motion'] },
	{ name: 'motion: an interrupted animation starts over', file: 'src/webview/motion.ts', from: 'this.from = { ...this.now };', to: 'this.from = { ...this.to };', parts: ['motion'] },
	{ name: 'motion: rebased commits fade instead of sliding', file: 'src/webview/scene.ts', from: 'this.keys.set(to, key);', to: '', parts: ['motion'] },
	{ name: 'motion: commits that are gone vanish at once', file: 'src/webview/scene.ts', from: '		this.clock.start(progress => {', to: '		for (const [key, { leaving }] of this.items) if (leaving) this.items.delete(key);\n		this.join();\n		this.clock.start(progress => {', parts: ['motion'] },
	{ name: 'motion: reduced motion is ignored', file: 'src/webview/motion.ts', from: "document.body.classList.contains('vscode-reduce-motion')", to: 'false', parts: ['motion'] },
	// The window
	{ name: 'ui: the details stay open after a click', file: 'src/webview/main.ts', from: '	activate(row, stay = false) {\n		details.hide();', to: '	activate(row, stay = false) {', parts: ['picture-page', 'ui-view'] },
	{ name: 'ui: the focused row loses its focus when trunk moves', file: 'src/webview/scene.ts', from: 'focused.focus({ preventScroll: true });', to: '', parts: ['picture-page'] },
	{ name: 'ui: arrow keys in the dropdown check out branches', file: 'src/webview/switcher.ts', from: 'if (!this.byKey) this.commit();', to: 'this.commit();', parts: ['picture-page'] },
	{ name: 'ui: Cancel stashes anyway', file: 'src/extension/switch.ts', from: 'if (choice !== STASH) return;', to: '', parts: ['ui-switcher'] },
	{ name: 'ui: leaving focus mode forgets the secondary side bar', file: 'src/extension/focus.ts', from: "if (auxiliaryBar) await this.open('workbench.action.toggleAuxiliaryBar');", to: '', parts: ['ui-focus'] },
	{ name: 'ui: the status bar button assumes which side bars are open', file: 'src/extension/focus.ts', from: 'return known ?? await until(', to: "return known ?? command.endsWith('Sidebar'); void until(", parts: ['ui-focus'] },
	{ name: 'ui: leaving focus mode puts the keyboard in a file', file: 'src/extension/focus.ts', from: 'await run(typing === false && now === false && !maximized ?', to: 'await run(typing !== null ?', parts: ['ui-focus'] },
	{ name: 'motion: old text can be read through new text', file: 'src/webview/scene.ts', from: 'Math.max(0, item.at.now.shown * 2 - 1)', to: 'item.at.now.shown', parts: ['motion'] },
	{ name: 'picture: a long message hides the author and the hash', file: 'src/webview/style.css', from: '	flex: 0 1 auto;\n	min-height: 1.4em;', to: '	flex: none;', parts: ['picture-page'] },
	{ name: 'ui: focus mode is forgotten when the window reloads', file: 'src/extension/focus.ts', from: 'this.closed = context.workspaceState.get<Closed>(remembered);', to: '', parts: ['ui-focus'] },
	{ name: 'ui: a worktree that is not open is not mentioned', file: 'src/extension/controller.ts', from: 'here.root !== repo.dirs.root ? here.root', to: 'false ? here.root', parts: ['ui-repos'] },
	{ name: 'ui: the graph does not notice Git commands in the terminal', file: 'src/extension/triggers.ts', from: 'if (!isGit(execution.commandLine.value)) return;', to: 'return;', parts: ['timed-live'] },
	{ name: 'ui: the graph only notices Git commands in the terminal', file: 'src/extension/triggers.ts', from: 'const soon = () => this.soon();', to: 'const soon = () => undefined;', parts: ['timed-live', 'ui-repos'] },
	{ name: 'ui: every step of a rebase is shown', file: 'src/extension/triggers.ts', from: 'this.busy && this.dirs && isMidway(this.dirs.dir)', to: 'false', parts: ['timed-motion', 'timed-live'] },
	{ name: 'ui: it stays on the first repo', file: 'src/extension/controller.ts', from: '	private moved(): void {', to: '	private moved(): void {\n		return;', parts: ['ui-repos'] },
	{ name: 'ui: fetching goes on while the graph is hidden', file: 'src/extension/controller.ts', from: 'this.fetcher.follow(undefined);', to: '', parts: ['ui-fetch'] },
	{ name: 'ui: Space leaves the graph', file: 'src/webview/main.ts', from: 'hash: row.commit.hash, stay }', to: 'hash: row.commit.hash, stay: false }', parts: ['ui-view'] },
	{ name: 'ui: a failed fetch is not mentioned', file: 'src/extension/controller.ts', from: 'stale: this.fetcher.staleOf(repo.git)', to: 'stale: undefined', parts: ['ui-fetch'] },
];
