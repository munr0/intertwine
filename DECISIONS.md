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
