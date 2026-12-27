# Coverage

Every requirement in Part 1 of [SPEC.md](SPEC.md), its status, and the check that proves it. `npm run verify` runs them all, and one of its parts (`documents`) fails if a check named here doesn't exist. `npm run prove` shows that they catch real mistakes.

Nothing is "not done". Where something is done but only partly proven, the status says so, and [the last section](#not-proven) says why.

## 1. Summary

| Requirement | Status | Proof |
|-|-|-|
| A live graph of only the entangled branches | Done | `ui-view` "it shows the entangled branches, and not the unrelated one", `timed-live` "the graph follows every Git command within a second" |
| Works beside a Git terminal | Done | `ui-focus` "the first time, it offers to put the Terminal beside the graph, and changes nothing until then" |
| Plain Git only, and the graph changes nothing by itself | Done | The only Git commands that write are `checkout` and `stash` after a pick, and the background fetch: `ui-switcher` "Cancel leaves everything as it was", `ui-fetch` "opening the graph fetches, and leaves FETCH_HEAD alone" |

## 2. Which branches are shown

| Requirement | Status | Proof |
|-|-|-|
| Trunk, the selected branch, and every branch sharing a commit that isn't on trunk; nothing else | Done | `logic` "random repos match the plain queries" (100 random repos against the definitions, a fifth also against the plain Git queries) |
| Trunk: the setting, else `origin/HEAD`, else `main`, else `master`, `origin/` first | Done | `logic-cases` "trunk setting wins, then origin/HEAD, then main, then master" |
| The selected branch is the checked-out one | Done | `logic` "random repos match the plain queries", `ui-switcher` "picking a branch checks it out, and the rest of VS Code follows" |
| Your branch's remote copy, always, and the branches on it | Done | `logic-cases` "the remote copy of your branch is always shown, and no other", `logic` "random repos match the plain queries" |
| What is remembered between reads never changes the graph | Done | `logic-cases` "what is remembered between reads never changes the graph" |
| Every merge-base counts, not just one | Done | `logic` "random repos match the plain queries" |
| Someone branched off earlier, later, or you rebased onto their work | Done | `ui-view` "it shows the entangled branches, and not the unrelated one", `logic-cases` "the remote copy of your branch is always shown, and no other" |
| Mid-rebase or mid-bisect, the branch it is about and those entangled with it stay | Done | `logic-cases` "operations in progress are recognised", `timed-live` "a rebase that stops: the dropdown is off, the graph stays live, and your commits stay in view" |
| Trunk is its first-parent line; merged side branches are hidden | Done | `logic` "random repos match the plain queries", `screenshots` (`pulls`) |
| A stub marks merges whose other side is hidden | Done | `picture-page` "a merge has a stub only when its other side is hidden" |
| No tags or stashes | Done | `logic-cases` "tags and stashes are never shown" |

## 3. How a commit looks

| Requirement | Status | Proof |
|-|-|-|
| Local and pushed solid, local only dashed, remote only faint | Done | `picture-page` "sync state is drawn on every commit and line" (in 4 themes), `logic` "random repos match the plain queries" |
| Commits on a detached HEAD are local | Done | `logic` "random repos match the plain queries" (some are detached) |
| Branch colour, author and subject on each row | Done | `picture-page` "each row has its branch colour, author and subject" |
| Colours come from the theme; dark, light and high contrast | Done | `picture-page` "every colour comes from the theme", `picture-page` "sync state is drawn on every commit and line", `screenshots` (`team` and `details` in 4 themes) |

## 4. Lines and layout

| Requirement | Status | Proof |
|-|-|-|
| Trunk in lane 0, the selected branch in lane 1 | Done | `picture-layout` "random graphs follow every rule" (2,000 graphs), `picture-page` "random graphs, as drawn, follow every rule" (120 graphs, measured from the page) |
| Children above parents; the selected branch first; no dates | Done | `picture-layout` "random graphs follow every rule", `picture-layout` "a change to one branch leaves the others in their lanes" |
| A line never passes through another commit, and a merge line ends at what was merged | Done | `picture-layout` "random graphs follow every rule", `picture-page` "random graphs, as drawn, follow every rule" |
| Unrelated commits stay still | Done | `picture-layout` "a change to one branch leaves the others in their lanes", `motion` "a push to one branch does not move the others sideways" |
| 10 trunk commits below the oldest touched one (`intertwine.trunkContext`) | Done | `logic` "random repos match the plain queries", `documents` "the settings have the defaults that Part 1 gives", `ui-view` "a setting takes effect at once" |
| Long untouched trunk folds into one expandable row | Done | `picture-page` "one commit 300 behind does not show 300 rows, and the fold opens and closes", `picture-layout` "unfolding shows the commits, and still follows every rule" |
| Your own merged commits fold too, and say so | Done | `picture-page` "commits of yours that are merged already are not called trunk, and a detached HEAD says where it is" |
| Old copies on your remote branch fold into one row; what others did there never does | Done | `picture-page` "after a rebase, old copies are one row, and what others did is not folded", `logic-cases` "older copies of your commits on the remote are recognised, and changes by others are not", `picture-layout` "random graphs follow every rule" |
| A limit that cuts history says so and drops no connection | Done | `logic-cases` "limits say what they left out and never drop a connection", `logic-cases` "a shallow clone says its history is cut", `picture-page` "history that a limit cut off is said in the graph" |
| Long names are shortened and never push the subject out | Done | `picture-page` "long branch names are shortened and never push the subject out of view" |

## 5. The window

| Requirement | Status | Proof |
|-|-|-|
| A webview view in the bottom panel, beside the Terminal | Done | `ui-view` "the graph is a view in the bottom panel" |
| Focus mode focuses the graph, hides both side bars, maximizes; again reverses each step; tabs are untouched | Done | `ui-focus` "the keybinding opens focus mode and brings back exactly what was there" |
| It still does after the window was reloaded | Done | `ui-focus` "focus mode outlives a reload of the window" |
| It works out what was open whatever started it, and leaves a maximized panel so | Done | `ui-focus` "the command palette, the view button and the status bar button do the same", `ui-focus` "a panel that was maximized already is left so, and the side bars come back" |
| It never moves the keyboard from the Terminal into a file | Done | `ui-focus` "leaving never moves the keyboard from the Terminal into a file" |
| `Ctrl+Alt+G` | Done | `ui-focus` "the keybinding opens focus mode and brings back exactly what was there" |
| Focus mode also works on a slow computer | Done | `ui-focus` "a slow computer gets the time it needs" |
| The shortcut works from the Terminal | Done; on Linux only CI can tell | `documents` "every shortcut also works from the Terminal", `ui-focus` "leaving never moves the keyboard from the Terminal into a file" |
| `Cmd+Alt+G` on macOS | Done, never pressed on a Mac | `documents` "every keybinding has its macOS form" |
| Status bar button, title bar button, command palette | Done | `ui-focus` "the command palette, the view button and the status bar button do the same" |
| Offers once to move the Terminal, and never moves anything without a yes | Done | `ui-focus` "the first time, it offers to put the Terminal beside the graph, and changes nothing until then", `ui-focus` "the offer is made only once", `ui-focus` "saying no to the offer leaves the layout alone, and the command still works later" |

## 6. Branch switcher

| Requirement | Status | Proof |
|-|-|-|
| At the top left, local branches, most recent first | Done | `ui-switcher` "the dropdown is at the top left of the graph", `picture-page` "the dropdown lists branches in order, and the arrow keys only browse" |
| Picking checks out through VS Code's Git extension, and everything stays in sync | Done | `ui-switcher` "picking a branch checks it out, and the rest of VS Code follows", `ui-switcher` "changing your mind while a switch is still running ends on the last pick" |
| `git switch` in the terminal updates it | Done | `timed-live` "the graph follows every Git command within a second" |
| A plain `<select>` in theme colours, with no preview | Done | `ui-switcher` "the dropdown is at the top left of the graph", `picture-page` "every colour comes from the theme" |

## 7. Interaction

| Requirement | Status | Proof |
|-|-|-|
| Clicking opens the multi-file diff | Done | `ui-view` "clicking a commit opens its changes in the multi-file diff" |
| Enter does too, and Space does without leaving the graph | Done | `ui-view` "the arrow keys and Enter work as soon as the view has focus", `ui-view` "Space opens a commit and leaves the keyboard in the graph" |
| Hovering shows hash, author, date and full message; only a long message is cut | Done | `picture-page` "ordinary details fit beside a terminal in a panel of the usual size", `picture-page` "hovering shows the details, and they never stay behind", `ui-view` "hovering shows the details in a real window" |
| The commit whose changes are in view is marked, and a hash can be copied | Done; the copying itself only runs in CI, to leave your clipboard alone | `ui-view` "the commit in the editor is marked in the graph, and its menu copies the hash", `picture-page` "the commit whose changes are open is marked, and its hash can be copied" |
| Details go away after a click and never get stuck | Done | `picture-page` "hovering shows the details, and they never stay behind", `picture-page` "a very long message can be read to its end, and never blocks the rows below", `picture-page` "rows that move under a pointer that is still do not open details" |
| Everything works from the keyboard | Done | `picture-page` "everything works from the keyboard", `ui-view` "the arrow keys and Enter work as soon as the view has focus" |

## 8. Live updates

| Requirement | Status | Proof |
|-|-|-|
| Within 1 second of a Git command finishing | Done | `timed-live` "the graph follows every Git command within a second" (11 commands, each measured) |
| Shell integration first | Done | `timed-live` "the graph follows every Git command within a second" (fast enough that only it can explain it) |
| Backup: repository events and file watchers | Done | `timed-live` "commands that do not start with git, and other programs, are noticed too", `timed-live` "a commit from the Source Control view shows up" |
| Background fetch on opening and every few minutes while visible | Done | `ui-fetch` "opening the graph fetches, and leaves FETCH_HEAD alone", `ui-fetch` "opening the graph again fetches again", `ui-fetch` "it fetches again on a timer, and forgets branches that were deleted" |
| On by default, 5 minutes, with settings for both | Done | `documents` "the settings have the defaults that Part 1 gives", `ui-fetch` "nothing is fetched while the graph is hidden, or when turned off" |
| Never prompts for credentials | Done over HTTP; SSH only by its options | `ui-fetch` "a remote that wants a password is never asked for one", `logic-cases` "a background fetch never lets SSH, or any helper, ask for something" |

## 9. Animation

| Requirement | Status | Proof |
|-|-|-|
| Commit grows in at the top of its lane | Done | `motion` "commit: the new one grows in at the top of its lane", `timed-motion` "commit, push and fetch are animated in a real window" |
| Push: dashed becomes solid, with no movement | Done | `motion` "push: dashed becomes solid, and nothing moves", `timed-motion` "commit, push and fetch are animated in a real window" |
| Fetch: faint commits grow off the shared one | Done | `motion` "fetch: faint commits grow off the shared commit", `timed-motion` "commit, push and fetch are animated in a real window" |
| Rebase and amend: matched commits slide | Done | `motion` "rebase: every commit slides to its new place, and its line follows", `motion` "amend: the commit stays where it is and changes its text", `timed-motion` "a rebase slides every commit to its new place in a real window", `timed-motion` "a slow rebase is one movement too, not a show of its steps" |
| Pushed work that is rebased splits, folds, and is cleared by a push; undoing it joins | Done | `motion` "rebase of pushed work: it splits, the old copies fold away, and a push clears them", `motion` "undoing a rebase slides the commits back" |
| Reset, drop and squash: unmatched commits fade | Done | `motion` "reset: the commits that are gone fade out where they were", `motion` "drop and reorder: the dropped commit fades, and the rest slide", `motion` "squash: one commit is left, and the others fade into nothing" |
| Old text never lies over new text | Done | `motion` "switching to another branch never puts old text over new" |
| Rows, dots and lines move together | Done | `motion` "rebase: every commit slides to its new place, and its line follows" (every frame) |
| A change mid-animation goes on smoothly | Done | `motion` "a change in the middle of another goes on from where things are" |
| Reduced motion applies changes at once | Done | `motion` "with reduced motion, changes apply at once" |
| Matching by patch ID, then by author, date and subject, then by author and date | Done | `logic-cases` "older copies of your commits on the remote are recognised, and changes by others are not", `logic-cases` "rewritten commits are matched by patch, then by author, date and subject" |

## 10. Edge cases

| Requirement | Status | Proof |
|-|-|-|
| Changes in the way: **Stash & Switch** or **Cancel** | Done | `ui-switcher` "Cancel leaves everything as it was", `ui-switcher` "Stash & Switch puts the changes aside and switches", `ui-switcher` "a new file that is in the way is stashed too" |
| A branch in another worktree is greyed out, with its path | Done | `ui-switcher` "a branch in another worktree is greyed out, with its path" |
| Detached HEAD shows `detached @ <short hash>` | Done | `timed-live` "the graph follows every Git command within a second", `picture-page` "the dropdown lists branches in order, and the arrow keys only browse" |
| Mid-rebase, `git am`, merge, cherry-pick, revert or bisect: dropdown off, graph live | Done | `logic-cases` "operations in progress are recognised", `timed-live` "a rebase that stops: the dropdown is off, the graph stays live, and your commits stay in view" (all but `git am` and bisect) |
| No trunk: only the selected branch and its remote copy, and a note naming the setting | Done | `logic-cases` "no trunk: only the selected branch", `picture-page` "odd text is shown as it is" |
| No commits of its own: trunk and the tip | Done | `logic-cases` "a branch with no commits of its own shows trunk and its tip" |
| A failed fetch keeps the graph, with a quiet note | Done | `ui-fetch` "a failed fetch keeps the graph and shows a quiet note, until one works" |
| A very large repo | Done | `logic-cases` "3,000 unrelated branches do not slow it down", `logic-cases` "limits say what they left out and never drop a connection" |
| Several repos: the active terminal's, else the first | Done | `ui-repos` "with several repos open, it follows the active terminal, else the first" |
| The terminal is in a repo or worktree that isn't open: one click shows it | Done | `ui-repos` "a terminal in a worktree that is not open says so, and one click shows it" |
| The folder is inside a repo that isn't open: a button opens it | Done | `ui-repos` "a folder inside a repo says that the repo is not open, and one click opens it" |
| No repo, no commits, or a branch without any: a short message | Done | `ui-repos` "no repo gives a short message, and a new repo is picked up", `ui-view` "a repo with no commits gets a short message" |
| Unusual Git config changes nothing | Done | `logic` "random repos match the plain queries" (40% have it), `ui-view` "a setting takes effect at once" |

## Beyond Part 1

| What | Proof |
|-|-|
| The package installs and works in a clean profile | `ui-package` "vsce makes a package with only what is needed", `ui-package` "it installs in a clean profile, and the graph works" |
| The oldest supported VS Code, 1.93.1 | `ui-oldest-view` and `ui-oldest-focus` repeat the `ui-view` and `ui-focus` checks there |

## Not proven

- **Linux and macOS.** Everything here ran on Windows, with PowerShell. The CI workflow covers Windows and Linux, but has never run, because nothing is pushed.
- **SSH that asks for a passphrase or a new host key.** The checks show that Git is told never to ask (`BatchMode=yes`), and that an HTTP remote that wants a password is never asked for one. No real SSH server was tried.
- **`vscode.moveViews` failing.** It is undocumented, so there is a fallback: a message that explains **View: Move View** and offers to run it. It worked in both versions tried, so the fallback has only been read, not seen.
