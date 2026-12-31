import { sharedWorkerProjects } from '@n8n/vitest-config/node';
import path from 'node:path';
import { mergeConfig } from 'vite';

import { baseConfig } from './vitest.config.base';

// The global setup loads the database driver and drops test databases on teardown.
// Only integration and migration suites need it. Unit workers set their own network policy.
const unitConfig = { ...baseConfig, test: { ...baseConfig.test, globalSetup: [] } };

export default mergeConfig(unitConfig, {
	resolve: {
		alias: {
			// Keep the shared mocks, but do not load the database fixtures in unit tests.
			'@n8n/backend-test-utils': path.resolve(__dirname, '../@n8n/backend-test-utils/src/unit.ts'),
		},
	},
	test: {
		setupFiles: ['./test/setup-unit-network.ts'],
		projects: sharedWorkerProjects({
			include: ['src/**/*.{test,spec}.ts', 'test/unit/**/*.{test,spec}.ts'],
			exclude: ['**/*.integration.test.ts'],
			// It needs real TLS sockets, and `nock` can replace them in a shared worker.
			isolated: [
				'src/modules/engine-v2/control-plane/__tests__/engine-control-plane-server.test.ts',
				// It boots a full command, which adds process listeners and starts singletons.
				'src/commands/__tests__/execute-batch.test.ts',
			],
		}),
	},
});
