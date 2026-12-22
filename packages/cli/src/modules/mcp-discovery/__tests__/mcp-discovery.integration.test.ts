// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
import { PostHogClient } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';

import { McpServerApiKeyService } from '@/modules/mcp/mcp-api-key.service';
import { McpSettingsService } from '@/modules/mcp/mcp.settings.service';
import { AiGatewayService } from '@/services/ai-gateway.service';
import { createOwner } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

beforeAll(() => {
	const config = Container.get(GlobalConfig);
	config.deployment.type = 'cloud';
	config.endpoints.mcpBuilderEnabled = true;
});

const server = setupTestServer({
	modules: ['inbound-auth-core', 'oauth-server', 'mcp', 'mcp-discovery'],
	endpointGroups: ['mcp'],
});
mockInstance(AiGatewayService, {
	isAvailable: vi.fn().mockResolvedValue({ available: false }),
});

test('tracks an authenticated, non-Claude MCP handshake until the owner rotates the key', async () => {
	vi.mocked(Container.get(PostHogClient).getFeatureFlags).mockResolvedValue({});
	await Container.get(McpSettingsService).setEnabled(true);
	const owner = await createOwner();
	const agent = server.authAgentFor(owner);
	const keys = Container.get(McpServerApiKeyService);
	const { apiKey } = await keys.createMcpServerApiKey(owner);
	const visit = async () => {
		const response = await agent.post('/me/mcp-discovery/visit-v2').send({ isTrial: true });
		expect(response.status, response.text).toBe(200);
		return response.body.data;
	};
	expect(await visit()).toMatchObject({
		status: 'assigned',
		hasUsedMcp: false,
		hasConnectedClient: false,
		canUsePrompt: false,
	});
	const handshake = await server.restlessAgent
		.post('/mcp-server/http')
		.set('Authorization', `Bearer ${apiKey}`)
		.set('Accept', 'application/json, text/event-stream')
		.send({
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: {
				protocolVersion: '2025-06-18',
				clientInfo: { name: 'Cursor', version: '1.0.0' },
				capabilities: {},
			},
		});
	expect(handshake.status, handshake.text).toBe(200);
	expect(await visit()).toMatchObject({ hasConnectedClient: true, canUsePrompt: true });
	await keys.rotateMcpServerApiKey(owner);
	expect(await visit()).toMatchObject({ hasConnectedClient: false, canUsePrompt: false });
});
// EOF Experiment cleanup
