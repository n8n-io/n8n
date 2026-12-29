import { sharedWorkerProjects } from '@n8n/vitest-config/node';
import { mergeConfig } from 'vite';

import { baseConfig } from './vitest.config.base';

// An external Postgres server gives all files the same database.
const sharedDatabase = process.env.DB_TYPE === 'postgresdb';

export default mergeConfig(baseConfig, {
	test: {
		projects: sharedWorkerProjects({
			include: ['test/migration/**/*.test.ts'],
			// It changes the table prefix before the migrations load.
			isolated: ['test/migration/1789717191125-add-thread-id-to-agent-checkpoints.test.ts'],
		}),
		// Migration suites do heavy DB work; some files previously set a 20s timeout.
		// Apply it suite-wide for both tests and hooks.
		testTimeout: 20_000,
		hookTimeout: 20_000,
		fileParallelism: !sharedDatabase,
		globalSetup: sharedDatabase ? [] : ['./test/setup-migration-snapshots.ts'],
	},
});
