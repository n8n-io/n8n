import type { TestUserConfig } from 'vitest/node';

/**
 * Runs one shard of the suite when `VITEST_SHARD` is set, for example `1/4`.
 *
 * CI sets the variable instead of passing `--shard` through turbo. Turbo hashes
 * the arguments after `--` into every task of the run, so `--shard` made the test
 * step build every dependency again.
 *
 * Vitest types `shard` as a CLI option only, but it reads the option from the
 * config too. A shard can have no test files, so an empty run is not an error.
 */
export const shardConfig = (
	env: NodeJS.ProcessEnv = process.env,
): Pick<TestUserConfig, 'shard' | 'passWithNoTests'> => {
	const shard = env.VITEST_SHARD;
	return shard ? { shard, passWithNoTests: true } : {};
};
