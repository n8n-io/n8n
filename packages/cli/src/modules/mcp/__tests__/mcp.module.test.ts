import { mockInstance } from '@n8n/backend-test-utils';
import { InstanceSettingsLoaderConfig } from '@n8n/config';
import { ProtectedResourceRegistry } from '@n8n/backend-services/auth';

import { License } from '@/license';
import { AiGatewayService } from '@/services/ai-gateway.service';

import { McpProtectedResource } from '../mcp-protected-resource';
import { McpModule } from '../mcp.module';
import { McpSettingsController } from '../mcp.settings.controller';
import { McpSettingsService } from '../mcp.settings.service';

vi.mock('../mcp.controller', () => ({}));

describe('McpModule', () => {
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

	it('does not expose the Gateway credits allowlist in the settings that every user can read', async () => {
		const settingsService = mockInstance(McpSettingsService);
		settingsService.getGatewayCreditsAllowedRedirectUris.mockResolvedValue([
			'https://nod.example.com/callback',
		]);
		mockInstance(InstanceSettingsLoaderConfig);
		mockInstance(AiGatewayService).isEnabled.mockReturnValue(true);
		mockInstance(McpProtectedResource).getResourceUrl.mockReturnValue(
			'http://localhost:5678/mcp-server/http',
		);

		const settings = await new McpModule().settings();

		expect(settings).not.toHaveProperty('gatewayCreditsAllowedRedirectUris');
		expect(settingsService.getGatewayCreditsAllowedRedirectUris).not.toHaveBeenCalled();
	});
});
