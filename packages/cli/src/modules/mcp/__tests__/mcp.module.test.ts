import { ModuleRegistry } from '@n8n/backend-common';
import { ModuleMetadata } from '@n8n/decorators';
import { mockInstance } from '@n8n/backend-test-utils';
import { ProtectedResourceRegistry } from '@n8n/backend-services/auth';
import { mock } from 'vitest-mock-extended';

import { License } from '@/license';

import { McpProtectedResource } from '../mcp-protected-resource';
import { McpModule } from '../mcp.module';
import { McpSettingsController } from '../mcp.settings.controller';

const collectorModuleLoaded = vi.hoisted(() => vi.fn());

vi.mock('../prometheus-mcp-post-save-metrics.service', () => {
	collectorModuleLoaded();
	return {
		PrometheusMcpPostSaveMetricsService: class PrometheusMcpPostSaveMetricsService {},
	};
});

vi.mock('../mcp.controller', () => ({}));

describe('McpModule', () => {
	beforeEach(() => {
		collectorModuleLoaded.mockClear();
	});

	it('refreshes the MCP settings when the license certificate changes', async () => {
		const license = mockInstance(License);
		const settingsController = mockInstance(McpSettingsController);
		mockInstance(ProtectedResourceRegistry);
		mockInstance(McpProtectedResource);

		await new McpModule().init();
		const [onCertRefresh] = license.onCertRefresh.mock.calls[0];
		onCertRefresh('cert');

		expect(settingsController.refreshMcpModuleSettings).toHaveBeenCalledTimes(1);
	});

	it('loads the metrics collector only when Prometheus requests it', async () => {
		expect(collectorModuleLoaded).not.toHaveBeenCalled();

		const [collector] = await new McpModule().prometheusMetrics();

		expect(collectorModuleLoaded).toHaveBeenCalledOnce();
		expect(collector.name).toBe('PrometheusMcpPostSaveMetricsService');
	});

	it('does not load the metrics collector when MCP is inactive', async () => {
		const metadata = new ModuleMetadata();
		metadata.register('mcp', { class: McpModule, instanceTypes: ['main'] });
		const registry = new ModuleRegistry(metadata, mock(), mock(), mock(), mock());

		await registry.initModules('worker');

		await expect(registry.getPrometheusMetricsCollectors()).resolves.toEqual([]);
		expect(collectorModuleLoaded).not.toHaveBeenCalled();
	});
});
