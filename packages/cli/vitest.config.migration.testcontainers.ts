import { sharedWorkerProjects } from '@n8n/vitest-config/node';
import { mergeConfig } from 'vite';

import { baseConfig } from './vitest.config.base';

const isPostgres = process.env.DB_TYPE === 'postgresdb';

const migrationTcConfig = mergeConfig(baseConfig, {
	test: {
		projects: sharedWorkerProjects({
			include: ['test/migration/**/*.test.ts'],
			// It changes the table prefix before the migrations load.
			isolated: ['test/migration/1789717191125-add-thread-id-to-agent-checkpoints.test.ts'],
		}),
		testTimeout: 30_000,
		hookTimeout: 30_000,
		// Without the Postgres setup file, all files share one database.
		fileParallelism: isPostgres,
		setupFiles: isPostgres ? ['./test/setup-migration-database.ts'] : [],
	},
});

export default {
	...migrationTcConfig,
	test: {
		...migrationTcConfig.test,
		globalSetup: [
			'./test/setup-testcontainers.ts',
			...(isPostgres ? ['./test/setup-migration-snapshots.ts'] : []),
		],
	},
};
