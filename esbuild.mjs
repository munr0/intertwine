import * as esbuild from 'esbuild';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

/** @type {import('esbuild').BuildOptions} */
const shared = {
	bundle: true,
	minify: production,
	sourcemap: !production,
	outdir: 'dist',
	logLevel: 'info',
};

const contexts = await Promise.all([
	esbuild.context({
		...shared,
		entryPoints: ['src/extension/extension.ts'],
		platform: 'node',
		format: 'cjs',
		target: 'node20',
		outExtension: { '.js': '.cjs' },
		external: ['vscode'],
	}),
	esbuild.context({
		...shared,
		entryPoints: { webview: 'src/webview/main.ts' },
		platform: 'browser',
		format: 'iife',
		target: 'chrome128',
	}),
]);

if (watch) {
	await Promise.all(contexts.map(context => context.watch()));
} else {
	await Promise.all(contexts.map(context => context.rebuild()));
	await Promise.all(contexts.map(context => context.dispose()));
}
