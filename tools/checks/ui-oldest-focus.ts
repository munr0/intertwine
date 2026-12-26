// The checks of the focus mode, on the oldest VS Code that package.json says is supported.

import { OLDEST } from '../vscode.ts';

process.env.VSCODE_VERSION = OLDEST;
await import('./ui-focus.ts');
