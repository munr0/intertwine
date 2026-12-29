# Decisions

What was chosen, and why, for everything that still applies. What was tried and removed is in the Git history.

## Project

- `engines.vscode` is `^1.93.0`, the first version with stable terminal shell integration, and `@types/vscode` is pinned to it, so using a newer API fails the type check.
- The package is `"type": "module"`, but the extension is bundled to CommonJS (`dist/extension.cjs`), because VS Code 1.93 can't load ES modules.
- Tools are `.ts` files that Node runs directly, so there is no build step for them. Needs Node 24 or newer.
- `.gitattributes` forces LF, because `core.autocrlf` on Windows would otherwise make files differ between computers.

## Which commits are shown

- **Trunk is its first-parent line.** With every merged pull request drawn, the graph was mostly other people's finished work. Merge commits get a stub where the other side is hidden.
- **In a fork, trunk is the original's `main`,** if your local `main` follows it. `origin` is only your own copy then, and often out of date. Only a branch of the same name counts, so a `main` that follows `origin/develop` changes nothing.
- A trunk setting that matches no branch counts as "no trunk found" and is reported, instead of silently using another branch.
- Trunk context is counted from the oldest trunk commit that is touched, not strictly the merge-base. After merging trunk into a branch, the merge-base is newer than the fork point, and the fork line would be cut off.
- The branch being rebased stays shown during a rebase, with those entangled with it. HEAD is detached then, and your own commits would vanish until the end.
- **Your branch's remote copy is always shown**, whatever the two still have in common, and so are the branches that share its commits. A branch that follows one with another name, such as one made from `origin/develop`, doesn't count that as its remote copy.
- **Old copies fold into one row**, since they repeat what is on screen already. A copy is recognised by patch ID, or by author and date if your version is the newer one. If theirs is newer and differs, someone changed your commit, and that has to be seen.
- Known limit: commits that were never pushed leave nothing behind, so a branch stacked on those disappears when you rebase.
- History that a limit cuts off becomes a `gap` in the commit list, and every missing parent points at one, so no line can stop without saying so.
- A branch's worktree is compared with this folder, not with HEAD. HEAD and the branches are two reads, and a switch between them greyed out your own branch.

## Layout

- Layout is a pure function in `src/core/`, but runs in the webview, so unfolding is instant and lane memory lives with what is on screen.
- Rows aren't in date order. Each commit goes just above the first commit that needs it, starting from HEAD. A queue of ready commits, as Git uses, let the deletion of one branch move another.
- Three or more untouched trunk rows fold. The fold is named after its oldest commit, so it stays the same row as trunk grows.
- A merge line runs down its parent's lane if that is free above it, else down a lane of its own. Lines to the same commit share one lane.
- The remote copy has the colour of your branch, and the lane next to it.

## The view

- **The graph has its own tab in the side bar.** It shows about 20 commits there, and leaves the Terminal alone. Inside the Terminal's tab it needed an undocumented command and made the terminal narrow, Source Control is cramped, and the secondary side bar is often taken by chat.
- **Git commands show the graph, but it never hides by itself.** What was there before can't be known, so there would be nothing sure to go back to. Only the terminal in use counts, so an AI agent at work in another one doesn't switch your side bar.
- **There is no shortcut or status bar button.** Both existed, to fill the window with the graph and the terminal and to go back. VS Code only tells `when` clauses what is open, so that took 72 keybindings and a button that had to guess.
- The webview is rebuilt when hidden, as VS Code advises. Lanes and open folds are kept with `setState`.
- Row text is HTML over the SVG, for ellipses, real focus and `role="tree"`.
- Branch labels name the branches at a commit, and no more. A remote branch that is level with its local one is left to the details, because the commit's own style already says it is pushed.
- Under 480 px wide, authors become initials and `origin/` becomes `…/`, so the subject keeps its room. Long names are cut in the middle, so both ends can be read, but at the end in narrow views, where whose branch it is says more.
- When scrolled down, the commits in view stay put while rows come and go above.
- The mark on the open commit is found by the name of the diff's tab, which also works after a reload.
- The icon is a branch that passes behind a straight one. The Marketplace gets the same mark on near-black, with the branch in blue, as yours is in the graph. `node tools/logo.ts` makes its PNG.

## The details

- The card lets the pointer through to the rows below. If a message is too long to fit, only the message is cut, and the wheel reads on in it. Known limit: without a mouse, the end of such a message can't be read in the graph.
- Only a pointer that moves opens it, not a row that slides under one that is still. What the keyboard opened follows its row, and a resting pointer doesn't close it.
- It follows the layout of VS Code's own commit hover, which only shows on VS Code's own lists. Pictures of people and links to GitHub are left out, since they need the network, and so are buttons, since they would block the rows below. Names and hashes aren't blue, because they can't be clicked.
- Changes are counted when a commit is hovered. Counting them for the whole graph would compare hundreds of commits each time. In a clone that left files out, nothing is counted if that takes a download.

## Branch switcher

- On Windows, arrow keys on a closed `<select>` pick each value they pass, which would check out every branch on the way. Here they only browse: Enter picks, Escape goes back.
- The dialog appears only when Git refuses the switch. Changes that aren't in the way come along, as with `git switch`. **Stash & Switch** stashes new files only when a new file is what blocks it.
- Switches run one at a time, and a newer pick replaces any that are waiting. VS Code's `checkout` settles about a second after Git is done, and overlapping ones can report success on the wrong branch.
- Each graph says which switch it answers, so one read just before a pick can't put the dropdown back.
- `git switch` refuses to work during a bisect, so the dropdown is off then too.
- The Git API returns new repository objects on every call, so repos are compared by folder.

## Live refresh

- The end of a `git` command in the terminal refreshes at once: about 0.4 s from Git finishing to the graph showing it. Watcher events wait until files have been quiet for 250 ms.
- While something that moves commits one at a time runs in the terminal, the graph waits for it, for up to 10 seconds. Otherwise each step would show, and what became of each commit would be lost. That is decided when a graph is about to be shown, because a read can have started for any reason, such as a background fetch that ended.
- A read stops after asking for HEAD, the refs and what is in progress if all of that is as it was: commits never change, so neither would the graph.
- What is on screen, the repo it came from and the repo offered beside it are replaced together, once a read is complete.
- When the terminal isn't in any open repo, the graph stays on the repo it was showing. If it is in one that VS Code hasn't opened, a link says so. It isn't opened by itself, because that also adds it to Source Control.

## Background fetch

- Every way of prompting is off: the terminal, askpass programs, Git Credential Manager, and SSH (`BatchMode`). A remote that needs a sign-in just fails, and a note appears.
- `--no-write-fetch-head`, so it can't replace a `FETCH_HEAD` that someone is about to merge. It waits while a `git` command is running in a terminal, so the two don't fight over locks.
- Opening the graph fetches, unless a fetch ended in the last 5 seconds: changing side bar tabs reopens it often.
- After a failure, a `git fetch`, `pull` or `push` that works in the terminal triggers another try at once.

## Animation

- Everything that moves is a set of numbers heading for a target, and one clock steps them all along the same curve. Lines are drawn from where their two dots are in that frame, so rows, dots and lines can't come apart. A change half way through starts from the current numbers.
- A line is known by its child commit, not by both ends. After a rebase it is still the same line, and its lower end slides to the new parent.
- New commits grow from the nearest commit below them that was already there.
- **A rebased commit splits**: the row that was there goes on as your new version, and a twin of it stays behind as the old copy. Both are there from the first frame, in the same place.
- Old text is gone before new text appears, so one is never read through the other.
- 420 ms, easing in and out, but only out when it interrupts another, so things already moving don't stop first.

## Rebase matching

- Only commits that aren't on trunk are matched. Trunk isn't rewritten, and with every switch other parts of it come into view.
- Patch IDs get half a second. If a diff is too big for that, or Git has already cleaned up the old commits, only the fallbacks are used.
- Author and date alone match as a last resort, for an amend that changed both the diff and the message.
- Don't set `diff.orderFile` to nothing to undo user config: it makes `git log -p` fail. `git patch-id --stable` doesn't depend on file order anyway.

## Performance

Measured on Windows with a made-up repo of 100,000 commits and 3,000 remote branches, without Git's commit-graph file, as after a fresh clone.

- **`git for-each-ref --contains` took 4.7 of 5 seconds, on every update**, because it walks the history once for each branch. One `rev-list` now finds everything that isn't on trunk, for all branches together. First read: 0.6 s. After a commit: 0.14 s, because only branches that have moved are walked again until trunk moves.
- Where your branch leaves trunk is remembered too. That matters when it is thousands of commits behind.
- What is remembered must never change the answer: `logic-cases` compares each read with a fresh one.

## Checks

- Logic checks compare 100 random repos with a direct reading of the definitions, and a fifth of them also with the plain Git queries. Windows starts only about 50 processes a second, so using those for all would take minutes.
- `picture-*`, `motion` and `screenshots` draw the real page in headless Chromium, with theme colours captured from a real VS Code. The page's clock can be stopped and stepped by hand, so motion is exact on any computer, and its date is fixed, so that "2 days ago" stays true.
- Only one window can be in front, and in the others a webview never hears that it has the focus. The harness turns on focus emulation, so `verify` also passes while someone is using the computer.
- `verify` runs its parts in separate processes, at most 4 windows at once, and those that measure time after all the others.
- Both versions of VS Code are downloaded before any window starts. Two parts that downloaded the same one at once broke each other.
- Checks that read a repo themselves allow patch IDs 20 seconds instead of half of one, since they aren't about speed.
- `ui-view` only copies a hash for real in CI, because that replaces what is on the clipboard.
- Fonts differ between systems, so each has its own saved pictures. On a change of looks, the Linux ones come from a failed CI run, which uploads them. Only two scenarios have a maximized picture, to keep the repo small.
- Headless Chromium is kept in `.vscode-test/browsers`, because `playwright install` cleans up browsers of other projects in the shared folder.

## Never tried

- **macOS.** Everything ran on Windows, with PowerShell, and in CI also on Linux.
- **SSH that asks for a passphrase or a new host key.** The checks show that Git is told never to ask, and that an HTTP remote that wants a password is never asked for one.
- **Screen readers.** The rows have their roles and names, but nobody has listened to them.
