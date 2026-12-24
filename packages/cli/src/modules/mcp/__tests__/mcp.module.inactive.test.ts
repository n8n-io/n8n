import { ModuleRegistry } from '@n8n/backend-common';
import { ModuleMetadata } from '@n8n/decorators';
import { mock } from 'vitest-mock-extended';

import { McpModule } from '../mcp.module';

// Keep this test in its own file, so that no earlier test has imported the
// collector and the module cache cannot hide an import.
const collectorModuleLoaded = vi.hoisted(() => vi.fn());

vi.mock('../prometheus-mcp-post-save-metrics.service', () => {
	collectorModuleLoaded();
	return {
		PrometheusMcpPostSaveMetricsService: class PrometheusMcpPostSaveMetricsService {},
	};
});

describe('McpModule when inactive', () => {
	it('does not load the metrics collector', async () => {
		const metadata = new ModuleMetadata();
		metadata.register('mcp', { class: McpModule, instanceTypes: ['main'] });
		const registry = new ModuleRegistry(metadata, mock(), mock(), mock(), mock());

		await registry.initModules('worker');

		await expect(registry.getPrometheusMetricsCollectors()).resolves.toEqual([]);
		expect(collectorModuleLoaded).not.toHaveBeenCalled();
	});
});
