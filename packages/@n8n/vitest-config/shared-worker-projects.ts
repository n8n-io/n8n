import * as fs from 'node:fs';
import { join } from 'node:path';
import type { TestProjectInlineConfiguration } from 'vitest/config';

// `@types/node` of this workspace does not have it yet.
const { globSync } = fs as unknown as {
	globSync: (patterns: string[], options: { cwd: string; exclude: string[] }) => string[];
};

/**
 * An npm package that loads while fake timers are active can keep them. Each later test
 * file in the same worker then waits for a clock that does not move.
 */
const NEEDS_OWN_WORKER = /useFakeTimers\(/;

type Options = {
	include: string[];
	exclude?: string[];
	/** Files that change or need the state of an npm package. */
	isolated?: string[];
	cwd?: string;
};

/**
 * The two projects of a suite with `sharedWorkers`: most files share workers, and the
 * files that would leave a bad worker behind get their own.
 */
export function sharedWorkerProjects({
	include,
	exclude = [],
	isolated = [],
	cwd = process.cwd(),
}: Options): TestProjectInlineConfiguration[] {
	const skip = ['**/node_modules/**', '**/dist/**', ...exclude];
	const own = globSync(include, { cwd, exclude: skip })
		.map((file) => file.replaceAll('\\', '/'))
		.filter(
			(file) =>
				isolated.includes(file) || NEEDS_OWN_WORKER.test(fs.readFileSync(join(cwd, file), 'utf8')),
		);

	return [
		{ test: { name: 'shared', include, exclude: [...skip, ...own], isolate: false } },
		{ test: { name: 'isolated', include: own.length ? own : ['no-test-file'], isolate: true } },
	];
}
