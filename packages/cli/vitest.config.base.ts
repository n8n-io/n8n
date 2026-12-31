import { sharedWorkerProjects } from '@n8n/vitest-config/node';
import { createVitestConfigWithDecorators } from '@n8n/vitest-config/node-decorators';
import { tscDecoratorTransform } from '@n8n/vitest-config/tsc-decorator-transform';
import path from 'node:path';
import { mergeConfig } from 'vite';
import { configDefaults } from 'vitest/config';

import { mcpToolConformance } from './vitest.mcp-tool-conformance';
import { workspaceDistExternals } from './vitest.workspace-externals';

/**
 * Note on alias order/specificity: Vite matches a string alias only when the
 * import equals it or starts with `alias + '/'`, so `@` matches `@/...` but not
 * `@n8n/...` or `@test/...`. The entries are therefore non-overlapping.
 */
const alias = {
	'@n8n/backend-module-data-table/testing': path.resolve(
		__dirname,
		'../modules/data-table/backend/src/testing.ts',
	),
	'@n8n/backend-module-data-table/module': path.resolve(
		__dirname,
		'../modules/data-table/backend/src/data-table.module.ts',
	),
	'@n8n/backend-module-data-table': path.resolve(
		__dirname,
		'../modules/data-table/backend/src/index.ts',
	),
	'@test-integration': path.resolve(__dirname, 'test/integration/shared'),
	'@test': path.resolve(__dirname, 'test/shared'),
	'@n8n/backend-module-insights/testing': path.resolve(
		__dirname,
		'../modules/insights/backend/src/testing.ts',
	),
	'@n8n/backend-module-insights/module': path.resolve(
		__dirname,
		'../modules/insights/backend/src/insights.module.ts',
	),
	'@n8n/backend-module-insights/config': path.resolve(
		__dirname,
		'../modules/insights/backend/src/insights.config.ts',
	),
	'@n8n/backend-module-insights': path.resolve(
		__dirname,
		'../modules/insights/backend/src/index.ts',
	),
	'@n8n/backend-module-execution-ledger/testing': path.resolve(
		__dirname,
		'../modules/execution-ledger/backend/src/testing.ts',
	),
	'@n8n/backend-module-execution-ledger/module': path.resolve(
		__dirname,
		'../modules/execution-ledger/backend/src/execution-ledger.module.ts',
	),
	'@n8n/backend-module-execution-limits/module': path.resolve(
		__dirname,
		'../modules/execution-limits/backend/src/execution-limits.module.ts',
	),
	'@n8n/backend-module-execution-limits': path.resolve(
		__dirname,
		'../modules/execution-limits/backend/src/index.ts',
	),
	'@n8n/backend-module-workflow-builder/module': path.resolve(
		__dirname,
		'../modules/workflow-builder/backend/src/workflow-builder.module.ts',
	),
	'@n8n/backend-module-workflow-builder': path.resolve(
		__dirname,
		'../modules/workflow-builder/backend/src/index.ts',
	),
	'@n8n/backend-module-mcp-servers/testing': path.resolve(
		__dirname,
		'../modules/mcp-servers/backend/src/testing/index.ts',
	),
	'@n8n/backend-module-mcp-servers/module': path.resolve(
		__dirname,
		'../modules/mcp-servers/backend/src/mcp-servers.module.ts',
	),
	'@n8n/backend-module-mcp-servers': path.resolve(
		__dirname,
		'../modules/mcp-servers/backend/src/index.ts',
	),
	'@n8n/backend-module-apps/hosting': path.resolve(
		__dirname,
		'../modules/apps/backend/src/serving/apps-hosting.service.ts',
	),
	'@n8n/backend-module-apps/module': path.resolve(
		__dirname,
		'../modules/apps/backend/src/apps.module.ts',
	),
	'@n8n/backend-module-apps': path.resolve(__dirname, '../modules/apps/backend/src/index.ts'),
	'@n8n/mcp-apps/server': path.resolve(__dirname, '../@n8n/mcp-apps/src/server/index.ts'),
	'@n8n/telemetry': path.resolve(__dirname, '../@n8n/telemetry/src'),
	'@': path.resolve(__dirname, 'src'),
};

/**
 * Shared base for every cli test suite (unit, integration, migration). The
 * variant configs (`vitest.config.*.ts`) merge their own `include`/pool tweaks
 * on top of this.
 */
export const baseConfig = mergeConfig(
	createVitestConfigWithDecorators({}, { sharedWorkers: true }),
	{
		// `workspaceDistExternals` must run before `tscDecoratorTransform`: once a
		// workspace package is externalized to its built dist, the decorator transform
		// never sees its entity and config source files.
		plugins: [
			workspaceDistExternals(),
			tscDecoratorTransform({
				filePredicate: (fileName) => /\.(entity|config)\.ts$/.test(fileName),
			}),
			mcpToolConformance(),
		],
		resolve: { alias },
		test: {
			pool: 'forks',
			// The CJS entry points and setup files must share the version and key provider.
			server: {
				deps: {
					external: [
						/\/backend-common\/dist\/n8n-version\.js$/,
						/\/core\/dist\/encryption\/encryption-key-proxy\.js$/,
					],
				},
			},
			globalSetup: ['./test/global-setup.ts'],
			setupFiles: [
				'./test/setup-test-folder.ts',
				'./test/setup-roles.ts',
				'./test/setup-mocks.ts',
				'./test/setup-encryption-key.ts',
				'./test/extend-expect.ts',
			],
			// Vitest's default exclude does not cover dist; compiled test files left in
			// dist would otherwise be collected and fail as CJS.
			exclude: [...configDefaults.exclude, '**/dist/**'],
			coverage: {
				exclude: ['src/databases/migrations/**', ...(configDefaults.coverage.exclude ?? [])],
			},
		},
	},
);

/** The SQLite and the Postgres integration suites run the same files. */
export const integrationProjects = sharedWorkerProjects({
	include: ['test/integration/**/*.test.ts', 'src/**/*.integration.test.ts'],
	isolated: [
		// These start `DataDeduplicationService`, a singleton without a way to stop it.
		'test/integration/commands/execute-batch.execution-limits.cmd.test.ts',
		'test/integration/deduplication/deduplication-helper.test.ts',
		// It starts the error reporter, which adds listeners for process errors.
		'test/integration/mcp-servers/mcp-server-observability.test.ts',
	],
});
