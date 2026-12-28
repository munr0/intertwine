# Intertwine

A Visual Studio Code extension that draws a live, animated commit graph of only the branches tangled up with yours, right beside your Git terminal.

Most graphs show every branch in the repo, or only your own. Neither answers the question that matters before you push, merge or rebase: *whose work is entangled with mine right now, and what state is it in?* Intertwine shows trunk, your branch, and any branch that shares unmerged commits with it. Everything else stays hidden.

<img src="media/demo.gif" width="1000" alt="A shortcut opens the graph and the terminal over the code. The graph reacts to a switch to another branch, a commit, a push, a teammate's new commit, and a rebase that leaves the teammate on the old commits. The shortcut then brings the code back">

You type Git commands as usual, and the graph reacts within a second. What teammates push shows up by itself. After a rebase, each commit slides to its new place, so you can see what became of it – and, until you push again, who is still on the old version.

## Reading the graph

Every commit shows where it is, not only the branch labels:

| Looks | Means |
|-|-|
| Solid | On a local branch and a remote one |
| Dashed | Local only – not pushed yet |
| Faint | Remote only – someone else's, or not pulled yet |

- Trunk is the grey line on the left, your branch is the blue one beside it.
- Long stretches of trunk that nobody's branch touches fold into one row. Click it to unfold.
- A short stub on a trunk commit means it merged a branch that has nothing to do with yours.
- Hover a commit for its details, or click it to see its changes in the multi-file diff. Right-click it, or press <kbd>Ctrl</kbd>+<kbd>C</kbd>, to copy its hash.

A branch is related if it shares at least one commit with yours, or with what you have pushed, that isn't on trunk yet. That covers people who branched off your work, and people whose unmerged work you rebased onto.

After you rebase or amend pushed work, the old commits stay on your `origin/` branch until you push again. They fold into one faint row, but anything a teammate has added there gets a row of its own – look for one before you force-push.

## Usage

### Open the graph

Click the Intertwine icon in the side bar, or just run a Git command in the terminal: `git status` is enough. The keyboard stays in the terminal. Click the icon again to hide the graph.

Only the terminal you're using counts, so an AI agent running Git in another one won't switch your side bar.

### Focus mode

<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>G</kbd> (<kbd>Cmd</kbd>+<kbd>Alt</kbd>+<kbd>G</kbd> on macOS) fills the window with the graph and your terminal. Press it again to go back to what you had. Your editor tabs are never touched.

<img src="media/focus-mode.png" width="1000" alt="Focus mode: the graph on the left, the terminal over the rest of the window">

The **Graph** button in the status bar and **Intertwine: Toggle Focus Mode** in the command palette do the same, but VS Code doesn't tell them what was open. They bring back the Explorer, and close the terminal again only if you weren't using one. The shortcut gets it exactly right.

### Switch branches

Pick a branch in the dropdown at the top left to check it out, or use `git switch` in the terminal – both stay in sync. If you `cd` to a worktree that VS Code hasn't opened, a link beside the dropdown shows it. If uncommitted changes are in the way, **Stash & Switch** puts them aside; `git stash pop` brings them back.

### From the keyboard

<kbd>↑</kbd> and <kbd>↓</kbd> move between commits, <kbd>Enter</kbd> opens one or toggles a fold, and <kbd>Space</kbd> opens one but keeps you in the graph. In the branch dropdown, the arrow keys only browse. <kbd>Enter</kbd> checks the branch out.

## Settings

- `intertwine.trunk` – the branch that others are merged into, such as `main` or `origin/develop` (default: the default branch of `origin`, then `main`, then `master`)
- `intertwine.trunkContext` – how many trunk commits to show below the oldest one your branches touch (default: 10)
- `intertwine.openOnGitCommand` – show the graph when you run a Git command in the terminal (default: on)
- `intertwine.autoFetch` – fetch in the background while the graph is visible (default: on)
- `intertwine.fetchInterval` – minutes between background fetches (default: 5)

Background fetches never ask for a password. If a remote needs one, the fetch fails quietly and a small note says so.

## Development

```sh
npm ci
npm run build
npm run drive -- start team   # try it in a throwaway VS Code, on a generated repo
npm run verify                # every check, about three minutes
npm run prove                 # plant bugs, to check the checks
```

`verify` downloads its own copies of VS Code and Chromium into `.vscode-test`, and never touches yours. [SPEC.md](SPEC.md) says what this is meant to be, and [DECISIONS.md](DECISIONS.md) why it is the way it is.
