import { GlobalConfig } from '@n8n/config';
import type { ModuleInterface, SystemTaskClass } from '@n8n/decorators';
import { BackendModule, OnShutdown } from '@n8n/decorators';
import { Container } from '@n8n/di';

/**
 * Custom MCP servers: a builder puts workflows of a project on a server, and people of the
 * project connect AI clients to it. The module is on by default. The PostHog flag
 * `155_custom_mcp_servers` decides who sees it, and `N8N_DISABLED_MODULES=mcp-servers` turns it off.
 */
@BackendModule({ name: 'mcp-servers', instanceTypes: ['main'] })
export class McpServersModule implements ModuleInterface {
	private unsubscribeLicenseRefresh?: () => void;

	async init() {
		const { McpServerAdapters } = await import('./ports/mcp-server-adapters.js');
		const { WorkflowToolPort } = await import('./ports/workflow-tool.port.js');
		const { AgentToolPort } = await import('./ports/agent-tool.port.js');
		const { NodeToolPort } = await import('./ports/node-tool.port.js');
		const { TextDraftPort } = await import('./ports/text-draft.port.js');
		const { OAuthClientNamePort } = await import('./ports/oauth-client-name.port.js');
		const { OAuthClientUsagePort } = await import('./ports/oauth-client-usage.port.js');
		const { RefreshTokenPort } = await import('./ports/refresh-token.port.js');
		const { SkillPort } = await import('./ports/skill.port.js');
		const { EventTriggerPort } = await import('./ports/event-trigger.port.js');
		const adapters = Container.get(McpServerAdapters).resolve();
		Container.set(WorkflowToolPort, adapters.workflows);
		Container.set(AgentToolPort, adapters.agents);
		Container.set(NodeToolPort, adapters.nodes);
		Container.set(TextDraftPort, adapters.textDrafts);
		Container.set(OAuthClientNamePort, adapters.clients);
		Container.set(OAuthClientUsagePort, adapters.clientUsage);
		Container.set(RefreshTokenPort, adapters.refreshTokens);
		Container.set(SkillPort, adapters.skills);
		Container.set(EventTriggerPort, adapters.eventTriggers);
		await import('./controllers/mcp-servers.controller.js');
		await import('./controllers/mcp-servers-list.controller.js');
		const { McpServersSettingsController } = await import(
			'./controllers/mcp-servers-settings.controller.js'
		);
		await import('./controllers/mcp-server-tools.controller.js');
		await import('./controllers/mcp-server-share.controller.js');
		await import('./controllers/mcp-server-access.controller.js');
		await import('./controllers/mcp-server-tool-calls.controller.js');
		await import('./controllers/mcp-server-events.controller.js');
		// The import registers the execution lifecycle hook that sends the built-in events.
		await import('./services/mcp-server-builtin-events.service.js');
		await import('./controllers/mcp-server-runtime.controller.js');
		const { McpServersSettingsService } = await import(
			'./services/mcp-servers-settings.service.js'
		);
		await Container.get(McpServersSettingsService).init();
		const { LicenseState, Logger } = await import('@n8n/backend-common');
		this.unsubscribeLicenseRefresh?.();
		// A plan change can flip the default of the switch, so servers in use stay on first.
		this.unsubscribeLicenseRefresh = Container.get(LicenseState).onCertRefresh(() => {
			void (async () => {
				try {
					await Container.get(McpServersSettingsService).keepEnabledIfInUse();
				} finally {
					// Refresh also on failure, so the editor matches the default the switch fell back to.
					await Container.get(McpServersSettingsController).refreshModuleSettings();
				}
			})().catch((error: unknown) =>
				Container.get(Logger).warn('Failed to apply the license change to custom MCP servers', {
					error,
				}),
			);
		});
		const { ProtectedResourceRegistry } = await import('@n8n/backend-services/auth');
		const { McpServerProtectedResource } = await import(
			'./services/mcp-server-protected-resource.service.js'
		);
		Container.get(ProtectedResourceRegistry).registerResolver(
			Container.get(McpServerProtectedResource),
		);
		const { McpServerRequestMetricsService } = await import(
			'./services/mcp-server-request-metrics.service.js'
		);
		Container.get(McpServerRequestMetricsService).start(adapters.oauthFlowSteps);
	}

	async systemTasks(): Promise<SystemTaskClass[]> {
		if (!Container.get(GlobalConfig).diagnostics.enabled) {
			return [];
		}
		const [{ McpServerSnapshotTask }, { McpServerRequestsSummaryTask }] = await Promise.all([
			import('./services/mcp-server-snapshot.task.js'),
			import('./services/mcp-server-requests-summary.task.js'),
		]);
		return [McpServerSnapshotTask, McpServerRequestsSummaryTask];
	}

	@OnShutdown()
	async shutdown() {
		this.unsubscribeLicenseRefresh?.();
		this.unsubscribeLicenseRefresh = undefined;
		const { McpServerRequestMetricsService } = await import(
			'./services/mcp-server-request-metrics.service.js'
		);
		Container.get(McpServerRequestMetricsService).stop();
	}

	/**
	 * Settings exposed to the frontend under `/rest/module-settings`.
	 * Shape: `{ 'mcp-servers': { enabled: boolean } }`.
	 */
	async settings() {
		const { McpServersSettingsService } = await import(
			'./services/mcp-servers-settings.service.js'
		);
		return {
			enabled: Container.get(McpServersSettingsService).isEnabled(),
		};
	}

	async entities() {
		const { McpServer } = await import('./database/entities/mcp-server.entity.js');
		const { McpServerReservedSlug } = await import(
			'./database/entities/mcp-server-reserved-slug.entity.js'
		);
		const { McpServerTool } = await import('./database/entities/mcp-server-tool.entity.js');
		const { McpServerToolCall } = await import(
			'./database/entities/mcp-server-tool-call.entity.js'
		);
		const { McpServerConnection } = await import(
			'./database/entities/mcp-server-connection.entity.js'
		);
		const { McpServerBlock } = await import('./database/entities/mcp-server-block.entity.js');
		const { McpServerEventType } = await import(
			'./database/entities/mcp-server-event-type.entity.js'
		);
		const { McpServerEvent } = await import('./database/entities/mcp-server-event.entity.js');
		return [
			McpServer,
			McpServerReservedSlug,
			McpServerTool,
			McpServerToolCall,
			McpServerConnection,
			McpServerBlock,
			McpServerEventType,
			McpServerEvent,
		];
	}

	/**
	 * What nodes get from this module through `additionalData['mcp-servers']`: the provider
	 * that the "Send MCP Event" node sends events with.
	 */
	async context() {
		const { McpServerEventsProvider } = await import(
			'./services/mcp-server-events-provider.service.js'
		);
		return { mcpEventsProvider: Container.get(McpServerEventsProvider) };
	}
}
