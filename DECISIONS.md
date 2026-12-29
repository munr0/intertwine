# Decisions

One line each: what was chosen, and why.

## Setup

- Old work: `main` was already checked out and clean, with the abandoned edits already in `stash@{0}`, so nothing new was stashed and the stash is left alone.
- VS Code skills read at `microsoft/vscode@387417e4b756eff59b34f371f1cb90b3b6ba76e1`.
- Tools are `.ts` files run directly by Node, which strips types itself, so there is no test build step. Needs Node 24 or newer.
- The package is `"type": "module"` for the tools; the extension is still bundled to CommonJS (`dist/extension.cjs`) because VS Code 1.93 cannot load ES modules.
- `engines.vscode` is `^1.93.0`, the first version with stable terminal shell integration, and `@types/vscode` is pinned to it, so using a newer API fails the type check.
- Dropped the generator's Mocha setup. `verify` is the only test entry point, and most of it needs a real window or a browser.
- `.gitattributes` forces LF, because `core.autocrlf` on Windows would otherwise make files differ between machines.

## Tools

- Only one window can be in front, and in the others a new webview never hears that it has the focus. The harness turns on focus emulation for the graph's page too, so `verify` also passes while someone is using the computer.
- `drive` keeps one window open between commands, so a person or an agent can use it step by step.
- Launches also pass `--shared-data-dir`, which the VS Code skill showed is needed for full isolation from the user's own VS Code.
- `verify` runs its parts in separate processes, side by side, to keep the whole run short. Windows are limited to 4 at once, so motion timing isn't starved.
- Headless Chromium is kept in `.vscode-test/browsers`. The first `playwright install` used the shared folder, and its clean-up removed an old Firefox and WebKit that no installed Playwright used any more.
- `@playwright/cli` is run through `npx` and isn't a dependency. Its skill is saved in `.claude/skills/playwright-cli`.

## Core

- History that a limit cuts off becomes a `gap` entry in the commit list, and every missing parent points at one, so no line can stop without saying so.
- Trunk context is counted from the oldest trunk commit that is touched, not strictly the merge-base. After merging trunk into a branch, the merge-base is newer than the fork point, and the fork line would have been cut off. Changed in SPEC section 4.
- The branch being rebased stays shown during a rebase, because HEAD is detached then and your own commits would vanish until the end. Changed in SPEC section 2.
- A trunk setting that matches no branch counts as "no trunk found" and is reported, instead of silently using another branch.
- Logic checks compare 100 random repos with a direct reading of the definitions, and a fifth of them also with the plain Git queries. Windows starts only about 50 processes a second, so using the plain queries for all would take minutes.

## Layout

- Layout is a pure function in `src/core/`, but runs in the webview, so unfolding is instant and lane memory lives with what is on screen.
- Rows aren't in date order. Each commit is placed just above the first commit that needs it, starting from HEAD. The first version kept a queue of ready commits, as Git does, and deleting one branch could then move another; random checks caught it. Added to SPEC section 4.
- "Trunk" in lane 0 is its first-parent line. Side branches already merged into trunk fold away with it, so repos that use merge commits don't fill the graph with finished work.
- A stretch of 3 or more untouched trunk rows folds. The fold is named after its oldest commit, so it stays the same row as trunk grows.
- A merge line runs down its parent's lane if that is free above it, else down a lane of its own. Lines to the same commit share one lane.

## Graph view

- Trunk shows only its first-parent line. With every merged pull request drawn, the `pulls` scenario was mostly other people's finished work, which is what section 2 sets out to avoid. Merge commits get a stub where the other side is hidden. Changed in SPEC section 2. It also made reading trunk simpler.
- Row text is HTML over the SVG, not SVG text, for ellipses, real focus and `role="tree"`. Changed in SPEC section 12.
- The webview is rebuilt when hidden (`retainContextWhenHidden` is off, as VS Code advises). Lanes and open folds are kept with `setState`.
- Branch labels name the branches at a commit, and no more. A remote branch that is level with its local one is left to the hover details, because the commit's own style already says it is pushed.
- Under 480 px wide, authors become initials and `origin/` becomes `…/`, so the subject keeps its room.
- The details card always lets the pointer through to the rows below. If a message is too long to fit, the wheel reads on in it.
- Screenshots are taken of the real page in headless Chromium, with theme colours captured from a real VS Code. They are exact and take seconds. The `ui-*` checks cover the real window.

## Oldest version

- All `ui-*` and `timed-*` checks were run on VS Code 1.93.1 too, by setting `VSCODE_VERSION`. The view and focus mode checks run on it in every `verify`. It needed one fix: there, a Terminal that comes into view with the panel takes the focus from the graph a moment later.

## Branch switcher

- On Windows, arrow keys on a closed `<select>` pick each value they pass, which would check out every branch on the way. Here they only browse: Enter picks, Escape goes back. `showPicker()` would be simpler, but browsers block it in cross-origin iframes, and webviews are those.
- The dialog appears only when Git refuses the switch. Changes that aren't in the way come along, as with `git switch`.
- **Stash & Switch** stashes new files only when a new file is what blocks the switch.
- Switches run one at a time, and a newer pick replaces any that are waiting. VS Code's `checkout` promise settles about a second after Git is done, and overlapping ones can report success on the wrong branch. Seen only with several windows running at once.
- Each graph says which switch it answers, so one read just before a pick can't put the dropdown back.
- The Git API returns new repository objects on every call, so repos are compared by folder.

## Focus mode

- After Space on a commit, the graph asks for the focus until it has kept it for half a second and the diff's files have loaded, because VS Code gives them the focus once more.
- Known limit: for the second or so that the first diff takes to load, VS Code shrinks the panel again to show it. Going back to focus mode before that takes another press.
- The panel is also closed again on leaving, if it was closed before, since going back to what was there should mean that.
- Opening a commit from focus mode shrinks the panel, because VS Code always shows an opened editor. The next press goes back to focus mode instead of leaving, and leaving still restores the layout from before that.

## Live refresh

- While a rebase, or anything else that moves commits one at a time, runs in the terminal, refreshes from file watchers wait for it, for up to 10 seconds. Otherwise each step would show, and what became of each commit would be lost. At first they waited for any `git` command, but then a late end-of-command event from the shell held up the backup too, and one merge took over a second.
- Watcher events are gathered until files have been quiet for 250 ms. The end of a `git` command in the terminal refreshes at once. Measured from Git finishing to the graph showing it: about 0.4 s.
- A read stops after asking for HEAD, the refs and what is in progress if all of that is as it was: commits never change, so neither would the graph. VS Code's Git extension reports a change after every `git status`, so most refreshes are of this kind.
- What is on screen, the repo it came from and the repo offered beside it are replaced together, once a read is complete.
- When the active terminal isn't in any open repo, the graph stays on the repo it was showing, rather than jumping to the first.
- With more than one repo open, its name is shown beside the dropdown. Otherwise nothing would say which one the graph has followed the terminal to.
- Checks that measure time in a real window (`timed-*`) run after all the others, two at a time.

## Background fetch

- Runs `git fetch --all --prune` with every way of prompting turned off: the terminal, askpass programs, Git Credential Manager, and SSH (`BatchMode`). A remote that needs a sign-in just fails, and the note appears.
- Uses `--no-write-fetch-head`, so it can't replace a `FETCH_HEAD` that someone is about to merge.
- Waits while a `git` command is running in a terminal, so the two don't fight over locks.
- Opening the graph fetches, unless a fetch ended in the last 5 seconds: focus mode and tab changes reopen it often.
- After a failure, a `git fetch`, `pull` or `push` that works in the terminal triggers another try at once.

## Animation

- Everything that moves is a set of numbers heading for a target, and one clock steps them all along the same curve. Lines are drawn from where their two dots are in that frame, so rows, dots and lines can't come apart. A change half way through takes the current numbers as its start.
- A line is known by its child commit, not by both ends. After a rebase it is still the same line, and its lower end slides from the old parent to the new one.
- New commits grow from the nearest commit below them that was already there. For a plain commit that is the top of its own lane; for a fetch, it is the commit they branch off.
- 420 ms, easing in and out. It eases only out when it interrupts another, so things already moving don't stop first.
- A minimized window goes on updating, and shows the right graph when it comes back. Tried by hand.
- When scrolled down, the commits in view stay put while rows come and go above. Not in the spec, but "unrelated commits stay still" should hold for someone reading further down too.
- Motion is checked with the page's clock stopped and stepped by hand, so the numbers are exact on any machine. `timed-motion` then confirms, in real time in a real window, that the same animations play.

## Rebase matching

- Only commits that aren't on trunk are matched. Trunk isn't rewritten, and with every switch other parts of it come into view.
- Patch IDs get half a second. If a diff is too big for that, or Git has already cleaned up the old commits, only the fallback is used.
- An amend that changes both the diff and the message has no match, by the rules in SPEC section 9, so it faded at first. Decided with the owner: author and date alone match it now, as a last resort.
- An early version set `diff.orderFile` to nothing, to undo user config. That makes `git log -p` fail, and the fallback hid it until a check for a reworded commit. `git patch-id --stable` doesn't depend on file order, so it isn't needed.

## Proving the checks

- `npm run prove` plants 51 bugs, one at a time, each in its own copy of the project, and runs the parts of `verify` that ought to notice. It is kept, so the checks can be proven again later. All are caught. `documents`, a part of `verify`, fails when one no longer fits the source.
- The first round missed one and caught two only by luck, so three checks were made stronger, and a later round showed two more that proved nothing (they looked too early, or at a row that never moved). The first three: matching now has to tell apart two commits with the same subject, a rebase is also tried with half a second between its steps, and the usual delay after a command has to be short enough that only the end of the command can explain it.

## CI and package

- The workflow runs all of `verify` on Windows and Linux. The screenshot part fails the first time on each new system, by design: fonts differ, so someone has to look at the new pictures and save them. They are uploaded for that.
- `ui-package` is part of `verify`: it packages the extension in a copy of the project, installs the `.vsix` in a clean profile, and uses it there.

## Critics

Round 1 found two serious problems, both in the details card, and six smaller ones. All eight are fixed.

- **Details blocked the rows below** when they were too long to fit, and often were, beside a terminal. The card never takes the pointer now, and is much more compact. The wheel, or Shift+Down, reads on in one that still doesn't fit.
- **Details vanished when the arrow keys scrolled the list.** They follow the row now.
- **Long branch names looked the same.** They get up to 45% of the width, and give way in the middle, so both ends can be read. In narrow views they are still cut at the end.
- **Mid-rebase, other branches entangled with yours lost their labels.** They are found from the branch being rebased as well as from HEAD. Changed in SPEC section 2.
- **"Not now" opened the details** of the row that came up under the pointer. Only a pointer that moves opens them now.
- **Remote-only commits were too dim in high contrast**, so they are stronger there.
- **Initials could be an emoji.** Only letters count now.
- The critic's window ignored `drive size`. The size only holds while something is connected, so `drive` sets it again with every command.

Round 2 found one serious problem and five smaller ones, and no case where the graph, once settled, was false. All six are fixed.

- **Keyboard details vanished on scrolling** when a row slid out from under a resting pointer. Pointer leaving no longer closes details that the keyboard opened.
- **Reopening the graph didn't fetch** if it had fetched in the last few minutes. It does now, unless a fetch ended in the last 5 seconds.
- **A long note wrapped and moved the whole list.** Notes are short now, and stay on one line.
- **Your own merged commits were folded as "on origin/main"**, as if someone else had made them, and in the same fold as trunk's. They get their own fold, "already merged into origin/main". Changed in SPEC section 4.
- **A detached HEAD hid the name of the branch it sits on** behind "+1". Both show now.
- **Enter always moved to the diff**, so reading several commits by keyboard meant going back each time. Space opens one and stays. Changed in SPEC section 7.

Round 3 compared about 100 steps, and 44 rounds of random operations, with plain Git, and found nothing false. It found one serious problem, two borderline ones and five smaller ones.

- **Focus mode forgot what to bring back when the window was reloaded.** It is stored with the workspace now. Changed in SPEC section 5.
- **A terminal in a worktree or repo that VS Code hasn't opened** left the old graph up without a word. A link beside the dropdown says where the terminal is, and opens that repo. It isn't opened by itself, because that also adds it to the Source Control view.
- **Opening a folder inside a repo** claimed there was no repo. VS Code finds it but asks first, in a view that focus mode hides. The message says so now, with a button.
- **Repos with the same folder name** looked the same. The folder above is added to the name, and the tooltip has the whole path.
- **A branch without commits** (`git switch --orphan`) looked like an empty repo. The message names the branch.
- **Leaving focus mode left the Terminal tab covered** by the graph, for people who keep them in separate tabs. It comes back now. VS Code doesn't say which tab was open, so this assumes it was the Terminal, if there is one.
- **Right-clicking showed Cut, Copy and Paste**, which do nothing here. The menu is gone.
- Not changed: **your own `origin/` branch disappears after you rebase all of it**, with anything a teammate has pushed there since. It follows from the rule in section 2, and showing it would put two copies of every commit on screen instead of sliding the old ones to their new place. Worth a second look.
- Not changed: in focus mode, running **Focus on Graph View** from the palette while the graph already has the focus puts it in the Terminal. VS Code does this when the palette closes over a maximized panel, and none of this extension's code runs.

Round 4 made about 265 comparisons with plain Git, and found nothing false. It found two serious problems, both in focus mode, and six smaller things.

- **The status bar button didn't bring back the secondary side bar**, and could open one that had been closed. It measures what was open now, instead of assuming.
- **Leaving focus mode moved the keyboard from the Terminal into the open file**, so the next Git command was typed into it. The keyboard stays in the Terminal now, and never goes to a file unless it came from there.
- **A panel that was maximized already** wasn't left so, and lost its side bars. Both are right now.
- **Details of a commit with a long message hid the author, date and hash.** Those stay in view now, and only the message scrolls.
- **Switching branches put old text over new for a moment.** Old text is gone before new text appears. Dots still grow and shrink all the way, so nothing moves apart.
- **A negative `intertwine.trunkContext`** cut the graph in two. It counts as 0 now.
- Not changed: leaving focus mode shows **the Terminal tab, or the graph if there is no terminal, even if the panel showed Problems before**. VS Code has no way to ask.
- Not changed: **a branch stacked on yours disappears once you rebase yours**, because the two share no commit any more. Section 2 says so, but it is the moment when that branch needs attention. Worth a second look, together with your own `origin/` branch.

Round 5, the last, compared the graph with plain Git after nearly every step and 140 random operations, and found nothing false. It found one problem it called serious, though borderline, and several small ones.

- **Leaving focus mode within a second of clicking in the Terminal** still put the keyboard in the file it came from. The keybinding now says where the keyboard is, instead of that being worked out from when the graph lost it. A button can't say, so it never goes to a file at all.
- **A stopped `git am` was called a rebase.** It has its own name now.
- **The focused row lost its focus when trunk moved**, because its element is moved among the others. It gets it back.
- **The hint in long details named a key that goes to the Terminal** while the keyboard is there. It only names the key when the keyboard opened the details.
- **In a low panel, details showed none of the message's body.** A small gap replaces the empty line after the subject, which leaves room for some.
- Tried and put back: cutting long names in the middle in narrow views too. In 395 pixels that hides whose branch it is, which says more than how the name ends.
- Not changed, because VS Code doesn't tell extensions: focus mode can't bring back a panel tab other than the Terminal, or the focus in the Explorer or the search box.
- Not changed, as taste: "rebasing" is said twice in the header; nothing says that a bisect is running; for about 0.1 s of a rebase, text that slides can cross text that fades; and a row that gets the focus by Tab shows its details only after the first arrow key.
- Rounds 3, 4 and 5 all asked why a rebase hides **your own `origin/` branch and the branches stacked on yours**. It is what section 2 says, so it is a choice for whoever owns the spec, and the first one worth a second look.

## Decided with the owner

After the critics' last question, why a rebase hides your own `origin/` branch and whatever is stacked on it:

- **Your branch's remote copy is always shown**, whatever they still have in common, and so are the branches that share its commits. One rule, instead of working out after a reload why the two differ.
- A branch that follows some other branch, such as one made from `origin/develop`, doesn't count that as its remote copy. The names have to match.
- **Old copies fold into one row.** Two are enough, since they repeat what is on screen already. A copy is recognised by patch ID, or by author and date if your version is the newer one. If theirs is newer and differs, someone changed your commit, and that has to be seen.
- The remote copy has the colour of your branch, and the lane next to it, also when another branch is on the same commit.
- **A rebased commit splits**: the row that was there goes on as your new version, and a twin of it stays behind as the old copy. Both are there from the first frame, in the same place.
- Known limit: commits that were never pushed leave nothing behind, so a branch stacked on those still disappears when you rebase.
- The mark on the open commit is found by the name of the diff's tab, which also works after a reload.
- `git switch` refuses to work during a bisect, so the dropdown is off then too.
- `ui-view` only checks the copying itself in CI, because it replaces what is on the clipboard.

## From the first runs on CI

- **On Linux, the focus mode shortcut did nothing while the keyboard was in the Terminal**: the shell got the key. VS Code only holds back commands on its own list, so the manifest adds ours to the default of `terminal.integrated.commandsToSkipShell`. On Windows, the terminal ignores `Ctrl+Alt` with a letter, so nothing here could show it. Known limit: someone who has set that list themselves has to add `intertwine.toggleFocusMode` to it.
- `verify` downloads both versions of VS Code before it starts any window. Two parts that downloaded the same one at once broke each other.
- `ui-focus` clicked in the Terminal while the window was still changing, and the keyboard could go elsewhere a moment later. It now lets the window settle first, as a person would. For the same reason, `ui-view` lets a diff load before it opens a menu: a diff that takes the keyboard closes it.

## Performance

Measured on Windows with a made-up repo of 100,000 commits and 3,000 remote branches, without Git's commit-graph file, as after a fresh clone.

- **`git for-each-ref --contains` was the only slow part: 4.7 of 5 seconds, on every update.** It walks the history once for each branch. Now one `rev-list` finds everything that isn't on trunk, for all branches together, and the rest is worked out from that. First read: 0.6 s. After a commit: 0.14 s, because only branches that have moved are walked again until trunk moves.
- Where your branch leaves trunk is remembered too. That matters when it is thousands of commits behind.
- What is remembered must never change the answer: `logic-cases` compares each read with a fresh one, through commits, a rebase, and trunk moving both ways.
- Fine as they were: layout takes about 1 ms and the page keeps 60 frames a second with 500 rows in 100 lanes. After a reload, the graph shows about half a second after VS Code starts the extension, and a large part of that is waiting for its Git extension. Left alone, it runs nothing between fetches, and saving files only makes it check whether any branch has moved.

## The graph gets its own tab

The owner found that the graph "steals the terminal tab": the old offer put the Terminal under a tab called Intertwine, and without it the two hid each other. The only button started focus mode, which is too much for a quick look. It replaces measuring the graph to work out what is open, and offering to move the Terminal. Five places were tried in real windows:

- **Its own tab in the side bar** was chosen. It shows about 20 commits instead of 8, leaves the Terminal alone at its full width, and needs nothing undocumented. The cost: the graph and the Explorer take turns, unless you drag one of them elsewhere.
- Not chosen: inside the Terminal's tab (needs the undocumented `vscode.moveViews`, and makes the terminal narrow), in Source Control (cramped, right above VS Code's own Graph), in the secondary side bar (often taken by chat).
- **Git commands show the graph, but it never hides by itself.** What was there before can't be known then, so there would be nothing sure to go back to. Only the terminal in use counts, so an AI agent at work in another one doesn't switch your side bar.
- **Focus mode keeps the keyboard in the Terminal.** Before, the graph got it, but the terminal is where you type.
- **There are 72 keybindings for one shortcut**, one for each way the window can look, because only `when` clauses know that. `tools/keybindings.ts` writes them, and `documents` checks that they are up to date. Known limit: a side bar tab of another extension can't be named there, so the Explorer comes back instead.
- The old way of working out what is open, by measuring the graph, is gone: in the side bar its size says nothing about the panel. So the status bar button and the palette no longer bring back everything. They go back to the Explorer and leave the secondary side bar as it is.
- **The status bar button closes the panel again if no terminal was in use.** At first it always left the Terminal open, and it looked as if focus mode had forgotten. What it goes by: there was no terminal at all, or leaving closed the panel and no terminal has been picked or typed in since. Known limits: a terminal that was running but hidden stays open, and one that was only looked at gets closed, as does Problems or Output if no terminal was in use.
- Known limit: with no editor open, and after using VS Code's own maximize button, the status bar button can turn the panel the wrong way. A second press puts it right.
- The view's container has a new ID. With the old one, a Terminal that had been moved beside the graph would have come along to the side bar. Now it goes back to its own tab by itself, tried by upgrading a profile in both versions of VS Code.
- The icon is four commits with crossing lines. The first try, with small filled dots, looked like a close button.
- Checks that went with what was removed: the offer (`ui-focus`, and its pictures in `screenshots`), the button in the view's title, and the status bar button bringing back the side bars exactly. `timed-live` now commits through VS Code's own command instead of the Source Control view, which would hide the graph. Going back to the graph afterwards proved nothing, because showing it always reads it afresh.
- The oldest VS Code now also stays maximized over a reload, so `ui-focus` no longer makes an exception for it.
- `ui-view` opened the commit menu before a new diff had taken the keyboard, which closes the menu. It waited for half a second of quiet, and on CI the diff can take longer. It now waits for the diff to have the keyboard.
- `logic-cases` and `picture-page` each failed once because Git needed more than the half second that patch IDs get, on a busy computer. The checks that read a repo themselves now allow 20 seconds, since they aren't about speed. The extension, and so every check in a window, keeps the half second.
- **A switch at just the wrong moment greyed out your own branch**, as if it were in another worktree: HEAD and the branches are two reads, and only one saw the switch. CI on Windows caught it once. A branch's worktree is now compared with this folder, not with HEAD.

## Trimmed with the owner

The owner was happy with the tool, and asked what was over-built. What the sections above say about focus mode, Space, Shift+Down and `autoFetch` is history now.

- **Focus mode is gone, with its shortcut and the Graph button.** Nearly all of it was for bringing back what was open, which VS Code only tells to `when` clauses: 72 keybindings, and a button that had to guess. A Git command in the terminal already shows the graph, and one click on the Explorer goes back. VS Code has its own button to maximize the panel.
- **Space and Shift+arrows in the graph are gone.** Space had to win the keyboard back from the diff for up to two seconds. Shift+arrows only helped with very long messages. Known limit: without a mouse, the end of such a message can't be read in the graph.
- **One setting for background fetches:** `fetchInterval`, where 0 is off.
- **In a fork, trunk is the original's `main`,** if your local `main` follows it. The owner's clone of Typst showed 120 commits as theirs, because `origin` was a fork last synced months before, while `git status` said there was no difference. Only a branch of the same name counts, so a `main` that follows `origin/develop` changes nothing.
- **The details say how long ago and how much,** as VS Code's own commit hover does. That hover can't be used itself: VS Code only shows it on its own lists. Not taken over: pictures of people, which need the network, and buttons, because the card lets clicks through to the rows below.
- Changes are counted when a commit is hovered, not when the graph is read, since that would compare hundreds of commits each time. In a clone that left files out, nothing is counted if that takes a download.
- The headless page has a fixed date, so that "2 days ago" stays true in the checks and the saved pictures.
- Checks that went with what was removed: `ui-focus`, `ui-oldest-focus`, two about keybindings in `documents`, and the parts about Space and Shift+Down.
- **A new icon, picked by the owner:** a branch that passes behind a straight one. In the old one, the crossing lines ran into each other. The Marketplace gets the same mark on near-black, white with a blue branch, as yours is in the graph. A blue tile with a gradient and an amber branch was too busy. `node tools/logo.ts` makes its PNG.
