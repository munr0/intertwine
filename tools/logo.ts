// Makes media/logo.png, for the Marketplace and the Extensions list, from logo.svg: node tools/logo.ts

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openBrowser } from './page.ts';
import { project } from './vscode.ts';

const browser = await openBrowser();
const page = await browser.newPage({ viewport: { width: 256, height: 256 } });
await page.setContent(`<style>body { margin: 0 }</style>${readFileSync(join(project, 'media', 'logo.svg'), 'utf8')}`);
await page.screenshot({ path: join(project, 'media', 'logo.png'), omitBackground: true });
await browser.close();
