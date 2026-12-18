import baseConfig from './vitest.config';

export default {
	...baseConfig,
	test: {
		...baseConfig.test,
		include: ['src/**/*.integration.test.ts'],
		// The clear test with a locked table holds one connection, and the clear needs two more.
		env: { N8N_LOG_LEVEL: 'silent', DB_TYPE: 'postgresdb', DB_POSTGRESDB_POOL_SIZE: '4' },
		testTimeout: 30_000,
		hookTimeout: 30_000,
		globalSetup: ['./test/setup-postgres.ts'],
	},
};
