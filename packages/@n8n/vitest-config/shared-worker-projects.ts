import * as fs from 'node:fs';
import { join } from 'node:path';
import type { TestProjectInlineConfiguration } from 'vitest/config';

// `@types/node` of this workspace does not have it yet.
const { globSync } = fs as unknown as {
	globSync: (patterns: string[], options: { cwd: string; exclude: string[] }) => string[];
};

/**
 * A file with one of these gets its own worker:
 * - `useFakeTimers()`: an npm package that loads while fake timers are active can keep them.
 *   Each later file in the same worker then waits for a clock that does not move.
 * - `SomeClass.prototype.method = ...`: a class of an npm package stays loaded with the fake
 *   method. `vi.spyOn(SomeClass.prototype, 'method')` is safe, because Vitest restores it.
 */
const NEEDS_OWN_WORKER = /useFakeTimers\(|\.prototype\.\w+\s*=[^=]/;

type Options = {
	include: string[];
	exclude?: string[];
	/** Files that need their own worker, because they change state that they cannot put back. */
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
		{
			test: {
				name: 'shared',
				include,
				exclude: [...skip, ...own],
				isolate: false,
				// Read by `setup/shared-worker.ts`.
				provide: { sharedWorker: true },
			},
		},
		{ test: { name: 'isolated', include: own.length ? own : ['no-test-file'], isolate: true } },
	];
}
