# Intertwine

This file is the single source of truth. Part 1 is what to build. Part 2 is how to build it.

It is the best plan so far, written before the work. Use judgment: when you learn something that makes part of it wrong, improve it (section 11, "When you discover something"). Keep this file true at all times, so it always describes what is actually being built.

# Part 1: What we want

## 1. Summary

A VS Code extension that shows a live, animated commit graph of only the branches entangled with yours, shaded by sync state. It sits beside a Git terminal: you type commands, and the graph reacts as you go.

- **Problem:** existing graphs show every branch, or only yours. Neither answers "whose work is tangled up with mine right now, and what state is it in?"
- **Scope:** plain Git only. No new version control system, and no replacement for the terminal. The graph is read-mostly; the terminal is where work happens.
- **What is new here**, and must therefore be excellent:
  1. the entanglement rule for choosing branches
  2. sync state drawn on every commit, not as ref badges
  3. animation that keeps each commit's identity, including through a rebase

## 2. Which branches are shown

Always trunk, the selected branch and its remote copy, plus every local or remote branch that shares at least one non-trunk commit with either of the last two. Everything else is hidden. Nothing is shown just because it exists.

- **Trunk:** the `intertwine.trunk` setting, else `origin/HEAD`, else `main`, else `master`. For the last two, prefer the `origin/` ref over the local branch.
- **Selected branch:** the checked-out branch.
- **Its remote copy:** the remote branch that it follows, if that has the same name, else the one with its name, from `origin` first. It is shown even when the two have nothing in common any more, as after a rebase: until you push, that is what others have.
- **Related branch:** any ref that has a merge-base with the selected branch, or with its remote copy, that is *not* an ancestor of trunk. Check all merge-bases, not just one. This one rule covers:
  - someone branched off your work earlier
  - someone branched off your work later
  - you rebased onto someone's unmerged work: you see what you share, plus what they have added since
  - you rebased, and others are still on what you had pushed
- **Mid-rebase, or during a bisect:** the branch it is about stays shown, although HEAD is detached. So do the branches entangled with it. Its commits are still yours, and they are what the rewritten ones slide from.
- **Trunk is its first-parent line.** Side branches already merged into trunk are finished work, so they are hidden like any other branch, unless a shown branch grew from one. A short stub marks merge commits whose other side is hidden.
- Branches only. No tags or stashes.

## 3. How a commit looks

| State | Meaning | Style |
| --- | --- | --- |
| Local + pushed | reachable from a local branch and a remote ref | solid, opaque |
| Local only | not on any remote yet | dashed |
| Remote only | not on any local branch | faint, translucent |

- HEAD counts as local, so commits made on a detached HEAD read as local only.
- Each row also carries branch colour, author and commit subject.
- Colours come from VS Code theme variables, and work in dark, light and high-contrast themes.

## 4. Lines and layout

- Trunk is pinned to lane 0 and the selected branch to lane 1.
- Children are always above their parents. The selected branch comes first; anything else sits just above the first commit that needs it. Dates play no part, so a push to one branch never reorders the rows of another.
- A line never passes through a commit it does not belong to. A merge line visibly ends at the commit that was merged, even when trunk has newer commits.
- Lanes are reassigned only for branches that changed, so unrelated commits stay still.
- Show 10 trunk commits below the oldest trunk commit that a shown branch touches (`intertwine.trunkContext`), counted along trunk's first parents. That is the oldest related merge-base, or an older fork point if trunk was merged into a branch since: its line has to end somewhere.
- Collapse long stretches of trunk that nothing shown touches into one expandable row. Do the same for your own commits that are merged into trunk already, and say that they are.
- Fold old copies of your commits on your remote branch into one row, with its name. A copy is the same change, or an older version of a commit that you have since rewritten. What a teammate added or changed there is never folded, and a copy that a shown branch grew from keeps its row. One commit on a branch 300 behind must not show 300 trunk rows.
- If a limit cuts off history, say so in the graph. Never drop a connection silently.
- Long branch names are shortened, and never push the commit subject out of view.

## 5. The window

The graph is there while you use Git, and out of the way when you don't. No open editor tab is ever closed or moved.

- The graph is a webview view with its **own tab in the side bar** (`viewsContainers.activitybar`), and an icon that can't be mistaken for Source Control's. The Terminal stays where it is.
- **A quick look:** the icon shows and hides the graph, and nothing else moves.
- **Running a Git command** in the terminal in use shows the graph if it is hidden, and leaves the keyboard in the terminal (`intertwine.openOnGitCommand`, on by default). Commands in other terminals don't count: they may be a tool's. The graph never closes by itself.
- **Toggle Focus Mode** fills the window: the graph on the left, the Terminal over everything else with the keyboard in it, and no secondary side bar. Running it again goes back to the layout from before, even after the window was reloaded. If a commit was opened in between, it returns to focus mode first. It never moves the keyboard from the Terminal into a file.
- Triggers: a keybinding (`Ctrl+Alt+G`, `Cmd+Alt+G` on macOS), a status bar button, and the command palette. The keybinding brings back exactly what was there. The other two can't know that, so they go back to the Explorer, unless the graph was open already, and leave the secondary side bar alone. They close the panel if no terminal has been used since it was last known to be closed; otherwise the Terminal stays.

## 6. Branch switcher

A dropdown at the top left of the graph lists local branches, most recently committed first.

- Picking a branch checks it out through VS Code's Git extension API (`repository.checkout`), so the Source Control view and status bar stay in sync. The graph then redraws from the new HEAD.
- `git switch` in the terminal updates the dropdown too.
- A plain `<select>` styled with theme variables.
- Picking always checks out. There is no preview.

## 7. Interaction

- Clicking a commit opens its changes in VS Code's built-in multi-file diff. As in VS Code's own lists, Enter does too, and Space does so without leaving the graph.
- The commit whose changes are in view is marked in the graph.
- A right click, or `Ctrl+C` on the focused row, copies a commit's hash.
- Hovering shows hash, author, date and full message. If there isn't room for all of it, only the message is cut, and it can be scrolled. The details go away after a click and never get stuck over other rows.
- Everything works from the keyboard.

## 8. Live updates

The graph updates within 1 second of a Git command finishing in the terminal.

1. **Primary:** terminal shell integration (`onDidEndTerminalShellExecution`), after any command starting with `git`.
2. **Backup:** the Git extension's repository state-change event, plus file watchers on `HEAD`, `refs/**` and `packed-refs`. These catch the Source Control view, aliases, other tools, and shells without integration.
3. **Background:** a quiet `git fetch --all --prune` when the graph opens and every few minutes while it is visible. On by default, with settings to turn it off and to change the interval (default 5 minutes). It never prompts for credentials.

## 9. Animation

| Command | What changes | Animation |
| --- | --- | --- |
| commit | a new hash appears | the commit grows in at the top of its lane |
| push | same hash, now on a remote | dashed becomes solid, with no movement |
| fetch | new remote-only commits | faint commits grow off the shared commit |
| rebase, amend | rewritten commits get new hashes | matched commits slide to their new positions |
| rebase, amend of pushed work | the old commits stay on the remote | your new versions come out of the old copies, which fade and fold; undoing it goes back the same way |
| force-push | nothing has the old copies any more | they fade out, and yours become solid |
| reset, drop, squash | commits disappear | unmatched commits fade out |

- Rows, dots and lines move together. Text that goes is gone before text that comes appears.
- A change that arrives mid-animation continues smoothly from where things are.
- With reduced motion turned on, changes apply instantly.

**Rebase matching.** Before each redraw, pair unmatched old commits with unmatched new ones:

1. **Patch ID** (`git patch-id --stable`): same diff, same ID, whatever the parent.
2. **Fallback:** author + author date + subject. This covers commits whose diff changed while resolving conflicts, and commits with no diff.
3. **Author + author date:** for an amend that changed both the diff and the message.

Matched pairs slide. Everything else fades.

## 10. Edge cases

| Situation | Handling |
| --- | --- |
| Uncommitted changes block a switch | offer **Stash & Switch** or **Cancel**; on Cancel the dropdown returns to the real branch |
| Branch checked out in another worktree | greyed out in the switcher, with the worktree path |
| Detached HEAD | switcher shows `detached @ <short hash>`; graph draws from HEAD |
| Mid-rebase, `git am`, merge, cherry-pick, revert or bisect | switcher disabled, and a note says which; graph still updates live |
| No trunk found | show the selected branch and its remote copy only, with a note naming the setting |
| Selected branch has no non-trunk commits | show trunk and the branch tip only |
| Fetch fails (offline, sign-in) | keep the last state; show a quiet stale indicator |
| Very large repo | cap trunk history and walk only related refs |
| Several repos open | follow the active terminal's repo, else the first repo |
| The terminal is in a repo or worktree that VS Code hasn't opened | say so beside the switcher; one click opens and shows it |
| The open folder is inside a repo that VS Code hasn't opened | say so, with a button to open it |
| A new branch without commits (`git switch --orphan`) | a short message that names the branch |
| No repo, or no commits yet | a short, plain message instead of a graph |
| Unusual Git config, such as `log.showSignature` | the graph is unchanged |

# Part 2: How to build it

## 11. Ground rules

- Work locally in `munr0/intertwine`, on a new branch called `rebuild`, created from `main`. `main` holds only the licence.
- Ignore the branch `claude/modest-carson-xktxpb`. It is an abandoned attempt. Don't read, copy, compare with, build on, change or delete it.
- The folder may still be on that branch, with uncommitted edits. Before the first commit:
  1. Set the edits aside with `git stash push -m "abandoned attempt"`. Leave `SPEC.md` where it is, and never apply the stash.
  2. Run `git switch -c rebuild main`.
  3. Delete the old `node_modules`, `dist` and `out` folders.
- Every requirement in Part 1 ships, or is reported as not done.
- Settle choices yourself and log them in `DECISIONS.md`, one line each. Ask only before something that cannot be undone, or that changes a fixed point below.
- Tidy, fast, simple code. Few dependencies.
- Never push this repo, except the branch `rebuild`, which its owner allowed on 26 December 2026. No pull request yet. Generated test repos may push, but only to remotes that are local folders. Do not merge to `main` or publish to the Marketplace.

### When you discover something

Sections 2 to 10 and all of Part 2 can change when evidence says so: something doesn't work in VS Code, a better way turns up, two rules conflict, or the result feels wrong in use. Then:

1. Try it, so the reason is something you saw and not a guess.
2. Pick what best serves section 1.
3. Update this file in the same commit, and log what changed and why in `DECISIONS.md`.

Small additions that clearly serve section 1 are welcome. New features are not: list them in the final report.

"Harder than expected" is not a discovery. Don't use this to drop a requirement or weaken a check. If something truly can't be done, build the closest thing that can, and report it.

**Fixed points:** section 1, the "never push, merge or publish" rule, leaving the old branch and the user's own VS Code alone, and proving work with `verify`.

## 12. Architecture

- `src/core/`: all Git logic and layout, as a plain Node module with no VS Code imports. Also runs as a CLI that prints the graph as JSON.
- `src/extension/`: the view, refresh triggers, fetch, focus mode and branch switching.
- `src/webview/`: drawn with d3's keyed `join` (enter, update, exit). Lines and dots are SVG; the text of each row is HTML, which gives ellipses, keyboard focus and screen reader support.
- `src/protocol.ts`: types shared by all three.
- `tools/`: test repo generator, `drive` and `verify`.

| Step | Git query |
| --- | --- |
| Find trunk | `git symbolic-ref refs/remotes/origin/HEAD` |
| List candidates | `git for-each-ref refs/heads refs/remotes` |
| Related test | `git merge-base --all <ref> HEAD`, then `git merge-base --is-ancestor <base> <trunk>`: any failure means related |
| Local-only set | `git rev-list --branches HEAD --not --remotes` |
| Remote-only set | `git rev-list --remotes --not --branches HEAD` |
| Commit list | `git log --topo-order`, NUL-separated, with the full message, over HEAD and related refs, not trunk; then `git rev-list --first-parent` for trunk |
| Worktrees | `git worktree list --porcelain` |
| Rebase matching | `git patch-id --stable`, fed from `git log -p` for unmatched commits only |

These define the correct answer. Faster equivalents are welcome in `src/core/`; the checks in `verify` use the plain versions.

Known traps:

- User config can change `git log` and diff output. Turn off signatures, colour, external diffs and custom prefixes explicitly.
- Find the Git directory with `git rev-parse`. In a worktree, `.git` is a file.
- Don't open stdin for Git commands that don't read it. Closing it can race Git's exit and crash the extension host.
- Extensions can't read what is open around the editor. A keybinding can pass it in, using `args` with `when` clauses on `sideBarVisible`, `activeViewlet`, `auxiliaryBarVisible`, `panelVisible`, `activePanel` and `panelMaximized`. That takes one keybinding for each way the window can look, so `tools/keybindings.ts` writes them. The other triggers need a sensible default.
- VS Code only has a toggle for maximizing the panel. `workbench.action.focusActiveEditorGroup` always un-maximizes it, but only while an editor is open.

## 13. Tools

Build these before the extension. They are the reason this attempt can run without a person.

### Skills

Do this first. Read these from `microsoft/vscode` on GitHub, at one commit that you note in `DECISIONS.md`. They were written for VS Code's own code, so take the ideas and skip what doesn't apply.

| Skill | Use it for |
| --- | --- |
| `extensions/copilot/.agents/skills/launch` | driving an extension in a real window; the main model for `drive` |
| `.agents/skills/launch` | Windows details: `scripts/launch.ps1`, cleanup, waiting for the window. The skill itself builds VS Code from source, so don't follow it whole |
| `.github/skills/ux-theming` | theme colours and high contrast |
| `.github/skills/accessibility` | keyboard and screen reader support |
| `.github/skills/memory-leak-audit` | cleaning up listeners and watchers |
| `extensions/copilot/assets/prompts/skills/record-video` | the final recording |

- Install Playwright's own skill with `npx @playwright/cli install --skills`.
- Write a short project skill, `.claude/skills/drive/SKILL.md`, that says how to launch, drive and debug *this* extension. Update it whenever you learn something, so a new session or the critic starts with everything you know.
- Look for other skills when you get stuck, from official sources only. Read a skill and its scripts before using them. Anything in them that conflicts with this file loses.

### `npm run drive`

Opens a throwaway VS Code on a generated test repo, so you can use the extension like a person would: click, type in the terminal, take screenshots.

- Launch with its own `--user-data-dir` and `--extensions-dir`, plus `--extensionDevelopmentPath`, `--disable-workspace-trust` and `--remote-debugging-port`. Connect with Playwright over CDP.
- Use a pinned VS Code downloaded by `@vscode/test-electron` into `.vscode-test`, not the installed one. The installed one updates itself and is in use.
- Never attach to, close or change the user's own VS Code. It may be open the whole time. Stop only processes you started, by process ID, never by name.
- The main target is Windows with PowerShell. Tools must be Node scripts, not Bash.
- The user may cover or minimize the window while working. Send input through CDP only, and launch with `--disable-backgrounding-occluded-windows` and `--disable-renderer-backgrounding` so animations keep running. If a minimized window still pauses them, say so and don't loosen the motion checks.

This approach has been tried on Linux with VSCodium and works. Windows is untested, so prove it there first (commit 4). What it took:

- Wait for the workbench window to exist before connecting.
- Set `"window.dialogStyle": "custom"`, or dialogs are native and can't be clicked.
- Unset `ELECTRON_RUN_AS_NODE` when launching from a VS Code terminal.
- The graph is in a nested iframe. Find the frame by its content.
- In the command palette, pick the exact command by name. The top match can be a different one.
- On Linux without a display, use `xvfb-run`.

### `npm run verify`

One command. Exits non-zero on any failure.

1. **Logic:** random repos compared with the plain queries in section 12. Include merges of older commits (not only branch tips), stale remotes, worktrees, detached HEAD and unusual Git config.
2. **Picture:** every rule in section 4, checked on the drawn output.
3. **Motion:** sample positions during each animation in section 9. The right commits move, and unrelated ones stay still.
4. **Real VS Code:** every command, button, dropdown and edge case in Part 1, through the actual UI.
5. **Screenshots:** about 10 fixed scenarios, at narrow, normal and maximized sizes, in dark and light themes, compared with saved references.

Never delete, skip or loosen a check to make it pass. If a check is wrong, fix it in its own commit and say why. Look at every new or changed reference screenshot before saving it.

## 14. Commits

One commit per row, in this order unless you find a better one. Each leaves `verify` passing with all the checks that exist so far. Bug fixes get their own commits.

| # | Commit | Contents |
| --- | --- | --- |
| 1 | Add spec | this file |
| 2 | Scaffold with `yo code` | generator output only, untouched, plus the lockfile |
| 3 | Set up project | metadata, folders; remove the sample command's leftovers once `drive` no longer needs them |
| 4 | Add skills, test repos and `drive` | proven by running the scaffold's Hello World command in a real window |
| 5 | Add core and CLI | sections 2 and 3, with logic checks |
| 6 | Add layout | section 4, with picture checks |
| 7 | Add static graph view | own tab in the side bar, shading, hover, click-to-diff, screenshots |
| 8 | Add branch switcher | section 6 and its edge cases |
| 9 | Add focus mode | section 5 |
| 10 | Add live refresh | terminal, state and file triggers; several repos |
| 11 | Add background fetch | with the stale indicator |
| 12 | Add animation | everything in section 9 except matching |
| 13 | Add rebase matching | patch ID, then fallback |
| 14 | Prove the checks | see section 15 |
| 15 | Add CI | workflow that runs `verify` on Windows with a PowerShell terminal, and on Linux; written but not run, since nothing is pushed |
| 16 | Fix critic findings | one commit per finding |
| 17 | Write README and changelog | user-facing, with a screenshot and a short recording |

The scaffold command, which runs without prompts:

```bash
npx --yes --package yo --package generator-code -- yo code . --quick --extensionType=ts --extensionId=intertwine --extensionDisplayName=Intertwine --bundler=esbuild --pkgManager=npm --skipOpen
```

Publisher is `munr0`. The generator sets `engines.vscode` to the newest release; lower it to the oldest version that has every API used.

## 15. The loop

For every commit from 5 to 13:

1. Build it.
2. Use it through `drive`. Try to break it.
3. Look at the screenshots. Ask whether you would be happy using this every day.
4. Fix what is wrong, and add a permanent check for every bug found.
5. Run `verify`, then commit.

**Prove the checks (commit 14).** Plant at least 10 different bugs, one at a time, across logic, layout, motion and UI. `verify` must catch every one. Improve the checks that miss, and remove the planted bugs.

**Critic (commit 16).** Give a fresh agent only Part 1, the screenshots and `drive`. Its job is to find where the extension breaks Part 1 or feels bad to use. Fix what it finds, then repeat with a new agent until one finds nothing serious, up to 5 rounds.

## 16. Done

All of these are true:

- `verify` passes locally on Windows, with a PowerShell terminal.
- The CI workflow is committed, and reported as not yet run.
- `COVERAGE.md` lists every requirement in Part 1 with its status and the check that proves it.
- The last critic found nothing serious, or its open findings are listed.
- `npx vsce package` produces a working `.vsix`, tested in a clean VS Code profile.

Then stop and report: what works, what doesn't, the choices worth a second look, the screenshots, and a recording of a commit, a push and a rebase.
