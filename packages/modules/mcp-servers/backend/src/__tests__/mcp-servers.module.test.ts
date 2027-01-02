import { LicenseState, Logger } from '@n8n/backend-common';
import { McpServerUsageProviderProxy } from '@n8n/backend-services';
import { ProtectedResourceRegistry } from '@n8n/backend-services/auth';
import { GlobalConfig } from '@n8n/config';
import { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { McpServersSettingsController } from '../controllers/mcp-servers-settings.controller';
import { McpServersModule } from '../mcp-servers.module';
import { McpServerAdapters } from '../ports/mcp-server-adapters';
import { NodeToolPort } from '../ports/node-tool.port';
import { OAuthClientNamePort } from '../ports/oauth-client-name.port';
import { RefreshTokenPort } from '../ports/refresh-token.port';
import { SkillPort } from '../ports/skill.port';
import { TextDraftPort } from '../ports/text-draft.port';
import { WorkflowToolPort } from '../ports/workflow-tool.port';
import { McpServerProtectedResource } from '../services/mcp-server-protected-resource.service';
import { McpServerRequestMetricsService } from '../services/mcp-server-request-metrics.service';
import { McpServerRequestsSummaryTask } from '../services/mcp-server-requests-summary.task';
import { McpServerUsageProviderService } from '../services/mcp-server-usage-provider.service';
import { McpServerSnapshotTask } from '../services/mcp-server-snapshot.task';
import { McpServersSettingsService } from '../services/mcp-servers-settings.service';
import { mockMcpServerPorts } from './test-utils/ports';

// The REST routes have their integration tests in the CLI. Their imports only slow this test.
vi.mock('../controllers/mcp-servers.controller', () => ({}));
vi.mock('../controllers/mcp-servers-list.controller', () => ({}));
vi.mock('../controllers/mcp-server-tools.controller', () => ({}));
vi.mock('../controllers/mcp-server-share.controller', () => ({}));
vi.mock('../controllers/mcp-server-runtime.controller', () => ({}));
vi.mock('../controllers/mcp-server-access.controller', () => ({}));
vi.mock('../controllers/mcp-server-tool-calls.controller', () => ({}));

describe('McpServersModule', () => {
	it('registers the module entrypoint', () => {
		expect(Container.get(ModuleMetadata).get('mcp-servers')?.class).toBe(McpServersModule);
	});

	it('takes the adapters from the CLI, initializes settings, and refreshes on license cert change', async () => {
		const ports = mockMcpServerPorts();
		Container.set(McpServerAdapters, { resolve: () => ports });
		Container.set(McpServerProtectedResource, mock<McpServerProtectedResource>());
		const settingsService = mock<McpServersSettingsService>();
		settingsService.isEnabled.mockReturnValue(true);
		Container.set(McpServersSettingsService, settingsService);
		const settingsController = mock<McpServersSettingsController>();
		settingsController.refreshModuleSettings.mockResolvedValue(undefined);
		Container.set(McpServersSettingsController, settingsController);
		const unsubscribe = vi.fn();
		const licenseState = mock<LicenseState>();
		licenseState.onCertRefresh.mockReturnValue(unsubscribe);
		Container.set(LicenseState, licenseState);
		const registry = mock<ProtectedResourceRegistry>();
		Container.set(ProtectedResourceRegistry, registry);
		const metrics = mock<McpServerRequestMetricsService>();
		Container.set(McpServerRequestMetricsService, metrics);
		const usageProvider = mock<McpServerUsageProviderService>();
		Container.set(McpServerUsageProviderService, usageProvider);
		const usageProxy = mock<McpServerUsageProviderProxy>();
		Container.set(McpServerUsageProviderProxy, usageProxy);

		const module = new McpServersModule();
		await module.init();

		expect(metrics.start).toHaveBeenCalledTimes(1);
		expect(usageProxy.registerProvider).toHaveBeenCalledWith(usageProvider);
		expect(Container.get(WorkflowToolPort)).toBe(ports.workflows);
		expect(Container.get(NodeToolPort)).toBe(ports.nodes);
		expect(Container.get(TextDraftPort)).toBe(ports.textDrafts);
		expect(Container.get(OAuthClientNamePort)).toBe(ports.clients);
		expect(Container.get(RefreshTokenPort)).toBe(ports.refreshTokens);
		expect(Container.get(SkillPort)).toBe(ports.skills);
		expect(settingsService.init).toHaveBeenCalledTimes(1);
		expect(registry.registerResolver).toHaveBeenCalledWith(
			Container.get(McpServerProtectedResource),
		);
		expect(await module.settings()).toEqual({ enabled: true });

		const [onCertRefresh] = licenseState.onCertRefresh.mock.calls[0];
		onCertRefresh('cert');
		await vi.waitFor(() =>
			expect(settingsController.refreshModuleSettings).toHaveBeenCalledTimes(1),
		);
		expect(settingsService.keepEnabledIfInUse).toHaveBeenCalledTimes(1);
		expect(settingsService.keepEnabledIfInUse.mock.invocationCallOrder[0]).toBeLessThan(
			settingsController.refreshModuleSettings.mock.invocationCallOrder[0],
		);

		await module.shutdown();
		expect(unsubscribe).toHaveBeenCalledTimes(1);
		expect(metrics.stop).toHaveBeenCalledTimes(1);
	});

	it('still refreshes module settings when the keep-on step fails on a license cert change', async () => {
		Container.set(McpServerAdapters, { resolve: () => mockMcpServerPorts() });
		Container.set(McpServerProtectedResource, mock<McpServerProtectedResource>());
		Container.set(ProtectedResourceRegistry, mock<ProtectedResourceRegistry>());
		Container.set(McpServerRequestMetricsService, mock<McpServerRequestMetricsService>());
		Container.set(McpServerUsageProviderService, mock<McpServerUsageProviderService>());
		const settingsService = mock<McpServersSettingsService>();
		const error = new Error('db down');
		settingsService.keepEnabledIfInUse.mockRejectedValue(error);
		Container.set(McpServersSettingsService, settingsService);
		const settingsController = mock<McpServersSettingsController>();
		settingsController.refreshModuleSettings.mockResolvedValue(undefined);
		Container.set(McpServersSettingsController, settingsController);
		const licenseState = mock<LicenseState>();
		licenseState.onCertRefresh.mockReturnValue(vi.fn());
		Container.set(LicenseState, licenseState);
		const logger = mock<Logger>();
		Container.set(Logger, logger);

		const module = new McpServersModule();
		await module.init();
		const [onCertRefresh] = licenseState.onCertRefresh.mock.calls[0];
		onCertRefresh('cert');

		await vi.waitFor(() =>
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to apply the license change to custom MCP servers',
				{ error },
			),
		);
		expect(settingsController.refreshModuleSettings).toHaveBeenCalledTimes(1);

		await module.shutdown();
	});

	it('registers snapshot and requests summary tasks only when diagnostics are enabled', async () => {
		const module = new McpServersModule();

		Container.set(GlobalConfig, mock<GlobalConfig>({ diagnostics: { enabled: true } }));
		await expect(module.systemTasks()).resolves.toEqual([
			McpServerSnapshotTask,
			McpServerRequestsSummaryTask,
		]);

		Container.set(GlobalConfig, mock<GlobalConfig>({ diagnostics: { enabled: false } }));
		await expect(module.systemTasks()).resolves.toEqual([]);
	});
});
