<h1><img src="media/logo.png" height="24"> Intertwine</h1>

A Visual Studio Code extension that draws a live Git graph of just the branches tangled up with yours, right beside your terminal.

Most graphs show every branch in the repo, or only your own. Neither answers the question that matters before you push, merge or rebase: *whose work is tangled up with mine, and what state is it in?* Intertwine shows trunk, your branch, and any branch that shares unmerged commits with it. Everything else stays hidden.

<img src="media/demo.gif" width="1000" alt="A Git command in the terminal opens the graph beside the code. The graph reacts to a switch to another branch, a commit, a push, a teammate's new commit, and a rebase that leaves the teammate on the old commits. A click brings the files back">

> Intertwine is written and maintained by AI agents. I decide what it does and how it should feel; they write the code and the tests that keep it honest.

## Features

- See which commits are pushed, local only, or only on the remote
- Run Git commands as usual – the graph opens by itself, and reacts within a second
- Watch each commit slide to its new place in a rebase
- Spot who is still on your old commits before you force-push
- Switch branches from a dropdown, with **Stash & Switch** when changes are in the way

Fetches quietly in the background, follows your terminal between repos, folds long stretches of history, and works in light, dark and high-contrast themes.

## Usage

### Open the graph

Run any Git command in the terminal (`git status` is enough), or click the Intertwine icon in the side bar. Your keyboard stays in the terminal. Click the icon again to hide the graph.

Only the terminal you're using counts, so an AI agent running Git in another one won't switch your side bar.

### Read the graph

Trunk is the grey line on the left, and your branch is the blue one beside it. Each commit shows where it is:

| Looks | Means |
|-|-|
| Solid | On a local branch and a remote one |
| Dashed | Local only – not pushed yet |
| Faint | Remote only – someone else's, or not pulled yet |

Rows like **11 commits on origin/main** are folded history; click one to open it. A short stub on a trunk commit means it merged a branch that has nothing to do with yours.

### Rebase pushed work

After a rebase or an amend, your old commits stay on the remote until you push again. Copies that nobody has built on fold into one faint row. If a teammate's branch still grows from one, like Sam's here, both stay in view – look for that before you force-push.

<img src="media/rebased.png" width="370" alt="After a rebase, your commits are dashed at the top, and a teammate's faint branch still grows from the old copies below">

### Look at a commit

Hover it for the details, or click it to see its changes. Right-click it, or press <kbd>Ctrl</kbd>+<kbd>C</kbd> (<kbd>Cmd</kbd>+<kbd>C</kbd> on macOS), to copy its hash. <kbd>↑</kbd>, <kbd>↓</kbd> and <kbd>Enter</kbd> work too.

### Switch branches

Pick a branch in the dropdown at the top, or use `git switch` in the terminal – both stay in sync. If uncommitted changes are in the way, **Stash & Switch** puts them aside, and `git stash pop` brings them back.

## Settings

- `intertwine.trunk` – the branch that others are merged into, such as `main` or `origin/develop` (default: found for you, also in a fork)
- `intertwine.trunkContext` – how many trunk commits to show below the oldest one your branches touch (default: 10)
- `intertwine.openOnGitCommand` – show the graph when you run a Git command in the terminal (default: on)
- `intertwine.fetchInterval` – minutes between background fetches while the graph is visible, or 0 for none (default: 5)

Background fetches never ask for a password. If a remote needs one, a small note says the fetch failed.

## Development

```sh
npm ci
npm run build
npm run drive -- start team   # try it in a throwaway VS Code, on a generated repo
npm run verify                # every check, about three minutes
```

[SPEC.md](SPEC.md) says what it should do, and [DECISIONS.md](DECISIONS.md) why it is the way it is.
