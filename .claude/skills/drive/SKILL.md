---
name: drive
description: Launch, drive and debug the Intertwine extension in a real, throwaway VS Code window. Use when you need to see the graph, click in it, type Git commands beside it, take screenshots, or work out why a UI check fails.
---

# Drive Intertwine

`npm run drive -- <command>` opens a pinned VS Code (from `.vscode-test`) on a generated test repo and drives it over CDP. It never touches the user's own VS Code. Run `npm run build` first; a running window keeps the old build, so `stop` and `start` after a change.

```powershell
npm run build
npm run drive -- start team
npm run drive -- type "git commit --allow-empty -m Hello"
npm run drive -- shot .tmp/after.png
npm run drive -- stop
```

- `npm run drive -- help` lists every command, and the scenarios.
- Always look at the screenshot. A passing selector doesn't mean it looks right.
- Always `stop` when done. It stops only the window it started, by process ID, and deletes the temporary folders.
- To drive two windows at once, set `DRIVE_SESSION` to a different name for each.

For anything longer than a few steps, write a script with the same building blocks: `Window` in `tools/vscode.ts`, `buildScenario` in `tools/scenarios.ts`, and `git` and `pushFromTeammate` in `tools/repo.ts`. The files in `tools/checks/ui-*.ts` are examples.

## Checks

- `npm run verify` runs everything; `npm run verify -- logic` runs only the parts whose name contains `logic`.
- `picture-*`, `motion` and `screenshots` draw the real page in a headless browser (`tools/page.ts`), which is much faster than a window. `ui-*` use a real VS Code.
- After a change that is meant to look different, run `UPDATE=1 node tools/checks/screenshots.ts`, and look at every changed picture in `tools/screenshots` before committing it.
- After using a new `--vscode-*` colour in `style.css`, run `node tools/themes.ts`.
- `CHECK="some text" node tools/checks/<part>.ts` runs only the matching checks in one part.

- A failed check in a window saves a screenshot to `.tmp/failures` and prints any notifications.
- To find races, run the same part several times at once: `for i in 1 2 3 4 5; do node tools/checks/ui-switcher.ts > .tmp/$i.log & done; wait`. Never wait for a fixed time in a check; use `until`.

## Known traps

- The graph is in a nested iframe with a random name. `Window.graph()` finds it by its content.
- In the command palette, the top match can be a different command. `Window.command()` picks the exact name.
- Dialogs are only clickable because of `"window.dialogStyle": "custom"`.
- The first terminal command waits for a shell integration mark. Typing before that can lose keys.
- CDP hands each mouse move straight to the frame under it. When the pointer leaves the graph for the rest of the window, the graph never hears about it, so hover states look stuck. A real mouse does send the event. Use `Window.leaveGraph()`.
- `locator.focus()` inside the graph doesn't move VS Code's own focus, so keys still go elsewhere. Run "Intertwine: Focus on Graph View", or click, first.
- VS Code 1.151 opens the secondary sidebar by default.
- The graph shares the side bar with the Explorer and Source Control. Showing one of those destroys the graph's page, so look for it again with `showGraph()` afterwards.
- The keybindings in `package.json` are generated. Change `tools/keybindings.ts`, then run it.
- Browsers for headless checks live in `.vscode-test/browsers`, not in the shared Playwright folder: `playwright install` deletes browsers there that belong to other projects.
