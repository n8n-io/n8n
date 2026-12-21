import { nanoid } from 'nanoid';

import { test, expect } from '../../../fixtures/base';

test.use({ capability: { env: { N8N_ENABLED_MODULES: 'agents', TEST_ISOLATION: 'mcp-agents' } } });

test.describe(
	'Instance MCP agents',
	{ annotation: [{ type: 'owner', description: 'Context' }] },
	() => {
		test('should list and read a new agent only in an accessible project', async ({ api }) => {
			await api.setMcpAccess(true);
			const { id: projectId } = await api.projects.getMyPersonalProject();
			const name = `MCP agent ${nanoid(8)}`;
			const { id: agentId } = await api.agents.create(projectId, name);
			const query = { projectId };
			const params = { agentId };
			const { apiKey } = await api.rotateMcpApiKey();
			const agents = await api.mcp.callInternalMcpTool(apiKey, 'list_agents', { query });
			expect(agents).toMatchObject({
				data: expect.arrayContaining([expect.objectContaining({ id: agentId, name, projectId })]),
			});
			const agent = await api.mcp.callInternalMcpTool(apiKey, 'get_agent', { params });
			expect(agent).toMatchObject({ id: agentId, name, projectId, activeVersionId: null });

			await api.signin('member');
			const { apiKey: memberKey } = await api.rotateMcpApiKey();
			const hidden = await api.mcp.callInternalMcpTool(memberKey, 'list_agents', { query });
			expect(hidden).toMatchObject({ data: [] });
			await expect(api.mcp.callInternalMcpTool(memberKey, 'get_agent', { params })).rejects.toThrow(
				'Forbidden',
			);
		});
	},
);
