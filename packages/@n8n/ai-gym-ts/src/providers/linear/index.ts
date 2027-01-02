import type { ProviderDefinition } from '../../core/provider';

/** Linear: the GraphQL API of the Linear node and the Linear MCP server. */
export const linearProvider: ProviderDefinition = {
	id: 'linear',
	title: 'Linear',
	version: 1,
	services: [
		{
			slug: 'linear',
			hosts: ['mcp.linear.app', 'api.linear.app'],
			auth: { header: 'authorization', prefix: 'Bearer ' },
		},
	],
	storeNamespaces: ['linear'],
	n8n: {
		nodeTypes: {
			'n8n-nodes-base.linear': 'linear',
			'n8n-nodes-base.linearTool': 'linear',
		},
		credentialTypes: {
			linearApi: { service: 'linear' },
			linearOAuth2Api: { service: 'linear' },
		},
		mcpServers: { 'https://mcp.linear.app/mcp': 'linear' },
	},
	async load() {
		// Loaded on the first use, so a Gym that serves no Linear call never loads the code.
		const { linear } = await import('./service.js');
		return { linear };
	},
};
