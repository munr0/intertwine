// A tiny check runner. Each file in tools/checks is one part of `verify` and runs in its own process,
// so parts can run side by side.

type Check = [name: string, run: () => Promise<void> | void];

const checks: Check[] = [];

export function check(name: string, run: () => Promise<void> | void): void {
	checks.push([name, run]);
}

export function assert(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

export function equal(actual: unknown, expected: unknown, message: string): void {
	const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
	if (a !== b) throw new Error(`${message}\n    expected ${clip(b)}\n    got      ${clip(a)}`);
}

function clip(text: string | undefined): string {
	return text && text.length > 600 ? `${text.slice(0, 600)}…` : String(text);
}

/** Runs every check in order. All of them run even if one fails. Set CHECK=<text> to run only matching ones while working. */
export async function run(cleanup?: () => Promise<void> | void, onFailure?: (name: string) => Promise<void> | void): Promise<never> {
	const only = process.env.CHECK;
	let failed = 0;
	for (const [name, body] of checks) {
		if (only && !name.includes(only)) continue;
		const start = performance.now();
		try {
			await body();
			console.log(`  ok    ${name} (${Math.round(performance.now() - start)} ms)`);
		} catch (error) {
			failed++;
			console.log(`  FAIL  ${name}\n    ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
			await onFailure?.(name);
		}
	}
	await cleanup?.();
	process.exit(failed ? 1 : 0);
}
