import type { McpServerToolResponse } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { fireEvent, screen } from '@testing-library/vue';

import McpServerToolsPreview from './McpServerToolsPreview.vue';

const renderComponent = createComponentRenderer(McpServerToolsPreview);

const tools = [
	{ kind: 'workflow', toolName: 'get_campaign_numbers' },
	{
		kind: 'connector',
		toolName: 'notion',
		connector: {
			name: 'notion',
			url: 'https://mcp.notion.com/mcp',
			transport: 'streamableHttp',
			authentication: 'none',
			toolPermissions: { categories: { read: 'always_allow', write: 'blocked' } },
		},
		connectorTools: [
			{ name: 'notion-search', description: '', category: 'read' },
			{ name: 'notion-create-pages', description: '', category: 'write' },
		],
	},
] as McpServerToolResponse[];

describe('McpServerToolsPreview', () => {
	it('shows the count, and on click the names that AI clients get, by group', async () => {
		const { getByTestId } = renderComponent({ props: { tools } });

		expect(getByTestId('mcp-server-tool-count')).toHaveTextContent('2 tools for AI clients');
		await fireEvent.click(getByTestId('mcp-server-tool-count'));

		const preview = await screen.findByTestId('mcp-server-tool-preview');
		expect(screen.getByTestId('mcp-server-tool-preview-tools')).toHaveTextContent(
			/^Tools of this server\s*get_campaign_numbers$/,
		);
		expect(screen.getByTestId('mcp-server-tool-preview-notion')).toHaveTextContent(
			/^notion\s*notion_search$/,
		);
		expect(preview).not.toHaveTextContent('notion_create_pages');
	});
});
