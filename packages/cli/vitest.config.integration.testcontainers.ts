import { mergeConfig } from 'vite';
import { baseConfig, integrationProjects } from './vitest.config.base';

const integrationTcConfig = mergeConfig(baseConfig, {
	test: {
		projects: integrationProjects,
		testTimeout: 30_000,
		// Same as the SQLite integration config: module loading in `beforeAll` can
		// run past Vitest's 10s hook default on a busy runner and skip the whole file.
		hookTimeout: 30_000,
	},
});

export default {
	...integrationTcConfig,
	test: {
		...integrationTcConfig.test,
		globalSetup: ['./test/setup-testcontainers.ts'],
	},
};
