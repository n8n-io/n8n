import type { InlineConfig } from 'vitest/node';

// Turbo runs two packages at once in CI. Dedicated jobs set VITEST_MAX_WORKERS
// to use all CPUs. Vitest gives that variable priority over this default.
export const forkPoolOptions = (): InlineConfig => {
	if (process.env.CI !== 'true') return {};
	// Vitest accepts a percentage for `maxWorkers` (half of availableParallelism).
	return { pool: 'forks', maxWorkers: '50%' };
};
