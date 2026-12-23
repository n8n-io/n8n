import baseConfig from './vitest.config';

export default {
	...baseConfig,
	test: {
		...baseConfig.test,
		include: ['test/chaos/**/*.chaos.ts'],
		testTimeout: 600_000,
		hookTimeout: 600_000,
		maxConcurrency: 16,
		retry: 0,
		globalSetup: ['./test/chaos/global-setup.ts'],
	},
};
