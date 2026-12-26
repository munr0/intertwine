// Prints the graph of a repo as JSON: node src/core/cli.ts [folder] [--trunk=name] [--context=10] [--limit=500]

import { parseArgs } from 'node:util';
import { Git } from './git.ts';
import { findDirs, readGraph } from './graph.ts';

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: { trunk: { type: 'string' }, context: { type: 'string' }, limit: { type: 'string' } },
});
const git = new Git(positionals[0] ?? process.cwd());
const dirs = await findDirs(git);
const graph = dirs && await readGraph(git, dirs, {
	trunk: values.trunk,
	trunkContext: values.context ? Number(values.context) : undefined,
	limit: values.limit ? Number(values.limit) : undefined,
});
if (!graph) {
	console.error(dirs ? 'No commits yet.' : 'Not a Git repo.');
	process.exit(1);
}
console.log(JSON.stringify(graph, null, 2));
