import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Alias } from 'vite';
import { coverageConfigDefaults, defineConfig } from 'vitest/config';
import type { InlineConfig } from 'vitest/node';

import { changedFileCoverage } from './changed-file-coverage.js';
import { coverageExcludes } from './coverage-excludes.js';
import { profilingConfig } from './profiling.js';
import { testReporters } from './reporters.js';
import { retryConfig } from './retry.js';
import { shardConfig } from './shard.js';
import { forkPoolOptions } from './worker-pool.js';

export { forkPoolOptions };
export { sharedWorkerProjects } from './shared-worker-projects.js';
export { profilingReporters } from './profiling.js';

/**
 * Pin dual-build (ESM+CJS) deps to their CJS entry so a single class identity is shared
 * across test/source (which ESM-import the dep) and externalized workspace dist (which
 * `require()`s the CJS build) — otherwise cross-boundary `instanceof` checks fail. Vite's
 * externalizer always prefers a dep's `import` export condition, so the two sides land on
 * different files; rewriting the bare specifier to a concrete CJS path is the only way to
 * unify them. Resolved from the consuming package (cwd) so it tracks the catalog version.
 * The exact-match regex leaves subpaths (e.g. `zod/v4`) on their normal resolution. Deps
 * not resolvable from the package are skipped (harmless — they can't be imported there).
 */
export const cjsPinAliases = (deps: string[], from: string = process.cwd()): Alias[] => {
	const req = createRequire(join(from, 'noop.js'));
	return deps.flatMap((dep) => {
		try {
			return [{ find: new RegExp(`^${dep}$`), replacement: req.resolve(dep) }];
		} catch {
			return [];
		}
	});
};

/**
 * Shared test options without the outer defineConfig wrapper.
 * Use this when you need to spread the config into workspace projects.
 */
export const createBaseInlineConfig = (options: InlineConfig = {}): InlineConfig => ({
	...profilingConfig(),
	silent: true,
	globals: true,
	// Restore `vi.spyOn` spies to their original implementation before each test, so
	// spies set up once don't leak across tests. Packages may override via `options`.
	restoreMocks: true,
	environment: 'node',
	// Tests near the 5 s vitest default fail on a busy CI runner, and master runs do
	// not retry. Keep in sync with `frontend.ts`.
	testTimeout: 10_000,
	sequence: { shuffle: { files: true } },
	// Inline so vitest maps the `vitest` import inside it to the running instance.
	// Externalized, pnpm can link it to a second vitest copy, which breaks snapshot state.
	server: { deps: { inline: ['vitest-mock-extended'] } },
	...forkPoolOptions(),
	...retryConfig(),
	...shardConfig(),
	outputFile: { junit: './junit.xml' },
	...(process.env.COVERAGE_ENABLED === 'true'
		? {
				coverage: {
					enabled: true,
					provider: 'v8',
					reporter: process.env.CI === 'true' ? 'lcov' : 'text-summary',
					include: ['src/**/*.ts'],
					exclude: [...coverageConfigDefaults.exclude, ...coverageExcludes],
					// With a CHANGED_FILES signal (PR runs), measure only the changed files.
					...changedFileCoverage(),
				},
			}
		: {}),
	...options,
	reporters: testReporters(options.reporters),
});

export type NodeConfigExtras = {
	pinCjs?: string[];
	/**
	 * Run many test files in one worker and keep the built packages loaded. Each file still gets
	 * new source modules. See `setup/shared-worker.ts` for what this resets and what can leak.
	 * Set `projects` to `sharedWorkerProjects()` with it.
	 */
	sharedWorkers?: boolean;
};

const setupFile = (name: string) => fileURLToPath(new URL(`./setup/${name}.js`, import.meta.url));

export const createVitestConfig = (
	options: InlineConfig = {},
	{ pinCjs = [], sharedWorkers = false }: NodeConfigExtras = {},
) => {
	const alias = cjsPinAliases(pinCjs);
	if (sharedWorkers) alias.push({ find: /^nock$/, replacement: setupFile('nock') });

	return defineConfig({
		test: createBaseInlineConfig(
			sharedWorkers
				? {
						...options,
						// First, so that it runs before a setup file adds state.
						setupFiles: [setupFile('shared-worker'), ...[options.setupFiles ?? []].flat()],
					}
				: options,
		),
		...(alias.length ? { resolve: { alias } } : {}),
	});
};

export const vitestConfig = createVitestConfig();
