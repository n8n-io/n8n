import path from 'node:path';
import { mergeConfig } from 'vite';

import { baseConfig } from '../../../vitest.config.base';

/**
 * TRUST-1526 spike. Runs the load measurement of the packaged AI Gym on one main. No other
 * vitest config includes this folder. Run it from packages/cli:
 *
 *   pnpm test --config test/scratch/trust-1526/vitest.config.ts --silent=false
 */
export default mergeConfig(baseConfig, {
	root: path.resolve(__dirname, '../../..'),
	test: {
		include: ['test/scratch/trust-1526/*.measure.ts'],
		testTimeout: 15 * 60_000,
		hookTimeout: 60_000,
		// Lets the script collect garbage before it reads the memory.
		execArgv: ['--expose-gc'],
	},
});
