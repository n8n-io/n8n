import { InstanceSettingsLoaderConfig } from '@n8n/config';
import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule, OnShutdown } from '@n8n/decorators';
import { Container } from '@n8n/di';

/**
 * Handles instance-level MCP access.
 * Runs MCP server and exposes endpoints for MCP clients to connect to.
 * Requires MCP access to be enabled in settings and a valid API key, a
 * token-exchange JWT, or an OAuth2 access token from any trusted source that
 * accepts the `instance-mcp` surface.
 */
@BackendModule({ name: 'mcp', instanceTypes: ['main'] })
export class McpModule implements ModuleInterface {
	async init() {
		await import('./mcp.controller.js');
		const { McpSettingsController } = await import('./mcp.settings.controller.js');
		const { License } = await import('@/license.js');
		Container.get(License).onCertRefresh(() => {
			void Container.get(McpSettingsController).refreshMcpModuleSettings();
		});

		// Register the instance MCP server as a protected resource of the shared
		// OAuth server, so its tokens are minted and verified with the right
		// audiences and its discovery metadata is served.
		const { ProtectedResourceRegistry } = await import('@n8n/backend-services/auth');
		const { McpProtectedResource } = await import('./mcp-protected-resource.js');
		Container.get(ProtectedResourceRegistry).register(Container.get(McpProtectedResource));
	}

	/**
	 * Settings exposed to the frontend under `/rest/module-settings`.
	 *
	 * The response shape will be
	 * `{ mcp: { mcpAccessEnabled, mcpManagedByEnv, serverUrl, autoExposeNewWorkflows, preferencesEnabled, gatewayCreditsAvailable, gatewayCreditsAccess, gatewayCreditsDailyLimitUsd, gatewayCreditsAllowedRedirectUris } }`.
	 */
	async settings() {
		const { McpSettingsService } = await import('./mcp.settings.service.js');
		const { McpProtectedResource } = await import('./mcp-protected-resource.js');
		const mcpSettingsService = Container.get(McpSettingsService);
		const { AiGatewayService } = await import('@/services/ai-gateway.service.js');
		const [
			mcpAccessEnabled,
			autoExposeNewWorkflows,
			preferencesEnabled,
			gatewayCreditsAccess,
			gatewayCreditsDailyLimitUsd,
			gatewayCreditsAllowedRedirectUris,
		] = await Promise.all([
			mcpSettingsService.getEnabled(),
			mcpSettingsService.getAutoExposeNewWorkflows(),
			mcpSettingsService.getPreferencesEnabled(),
			mcpSettingsService.getGatewayCreditsAccess(),
			mcpSettingsService.getGatewayCreditsDailyLimitUsd(),
			mcpSettingsService.getGatewayCreditsAllowedRedirectUris(),
		]);
		const { mcpManagedByEnv } = Container.get(InstanceSettingsLoaderConfig);
		// Canonical resource URL, so the UI shows the URL clients must actually
		// use when a dedicated MCP base URL is configured.
		const serverUrl = Container.get(McpProtectedResource).getResourceUrl();
		return {
			mcpAccessEnabled,
			mcpManagedByEnv,
			serverUrl,
			autoExposeNewWorkflows,
			preferencesEnabled,
			gatewayCreditsAvailable: Container.get(AiGatewayService).isEnabled(),
			gatewayCreditsAccess,
			gatewayCreditsDailyLimitUsd,
			gatewayCreditsAllowedRedirectUris,
		};
	}

	@OnShutdown()
	async shutdown() {}
}
