// The checks of the graph view, on the oldest VS Code that package.json says is supported.

import { OLDEST } from '../vscode.ts';

process.env.VSCODE_VERSION = OLDEST;
await import('./ui-view.ts');
