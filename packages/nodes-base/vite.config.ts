import { resolve } from 'path';
import { mergeConfig } from 'vite';
import { sharedWorkerProjects } from '@n8n/vitest-config/node';
import { createVitestConfigWithDecorators } from '@n8n/vitest-config/node-decorators';

// Avoid tests failing because of difference between local and GitHub actions timezone.
// Set before workers are forked so they inherit it.
process.env.TZ = 'UTC';

// During worker thread shutdown, V8 can collect isolated-vm handles after the native
// environment is gone. Run only the suites that load isolated-vm in separate processes.
const mergeSqlTests = [
	'nodes/Merge/test/v3/combineBtSql.test.ts',
	'nodes/Merge/test/v3/operations.test.ts',
];

export default mergeConfig(
	createVitestConfigWithDecorators(
		{
			// `vitest doctor` measured threads 18% faster than forks for this suite.
			pool: 'threads',
			projects: [
				...sharedWorkerProjects({
					cwd: __dirname,
					include: ['**/*.{test,spec}.ts'],
					exclude: ['**/*.integration.test.ts', ...mergeSqlTests],
					// These need state of an npm package that other files change.
					isolated: [
						'nodes/Google/Gmail/test/v2/GmailV2.node.test.ts',
						'nodes/Schedule/test/GenericFunctions.timezone.test.ts',
					],
				}),
				{ test: { name: 'merge-sql', include: mergeSqlTests, pool: 'forks' } },
			],
			globalSetup: ['./test/globalSetup.ts'],
			setupFiles: ['./test/setup.ts'],
			exclude: ['**/node_modules/**', '**/dist/**', '**/*.integration.test.ts'],
		},
		// Share one workflow module with n8n-core instead of loading both builds in every worker.
		{ pinCjs: ['n8n-workflow'], sharedWorkers: true },
	),
	{
		resolve: {
			alias: {
				'@credentials': resolve(__dirname, 'credentials'),
				'@test': resolve(__dirname, 'test'),
				'@utils': resolve(__dirname, 'utils'),
				'@nodes-testing': resolve(__dirname, '../core/nodes-testing'),
			},
		},
		oxc: {
			// OXC's TS transform ignores tsconfig's `emitDecoratorMetadata` — enable it
			// explicitly so decorator metadata (`design:type` via `Reflect.getMetadata`)
			// is emitted for the handful of DI-decorated modules under test.
			decorator: {
				legacy: true,
				emitDecoratorMetadata: true,
			},
		},
	},
);
