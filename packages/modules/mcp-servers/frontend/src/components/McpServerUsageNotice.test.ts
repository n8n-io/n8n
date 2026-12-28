import type { McpServerUsage } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';

import McpServerUsageNotice from './McpServerUsageNotice.vue';

const renderComponent = createComponentRenderer(McpServerUsageNotice);

const server = (index: number) => ({
	id: `server-${index}`,
	name: `Server ${index}`,
	projectId: 'project-1',
});

function render(kind: 'workflow' | 'agent' | 'skill', usage: McpServerUsage) {
	return renderComponent({ props: { kind, usage } });
}

describe('McpServerUsageNotice', () => {
	it('names the only server in the sentence, with no list', () => {
		const { getByTestId, queryByTestId } = render('agent', {
			servers: [{ id: 'server-1', name: 'Sales tools', projectId: 'project-1' }],
			hiddenCount: 0,
		});

		expect(getByTestId('mcp-server-usage-notice')).toHaveTextContent(
			'AI clients will no longer be able to call this agent from the MCP server "Sales tools".',
		);
		expect(queryByTestId('mcp-server-usage-server')).not.toBeInTheDocument();
	});

	it('lists the servers when more than one server uses the workflow', () => {
		const { getByTestId, getAllByTestId, queryByTestId } = render('workflow', {
			servers: [server(1), server(2)],
			hiddenCount: 0,
		});

		expect(getByTestId('mcp-server-usage-notice')).toHaveTextContent(
			'AI clients will no longer be able to call this workflow from 2 MCP servers:',
		);
		expect(
			getAllByTestId('mcp-server-usage-server').map((item) => item.textContent?.trim()),
		).toEqual(['Server 1', 'Server 2']);
		expect(queryByTestId('mcp-server-usage-more')).not.toBeInTheDocument();
	});

	it('shows 5 names, then "and N more" for the rest and the servers that the person cannot see', () => {
		const { getAllByTestId, getByTestId } = render('workflow', {
			servers: [1, 2, 3, 4, 5, 6, 7].map(server),
			hiddenCount: 1,
		});

		expect(getByTestId('mcp-server-usage-notice')).toHaveTextContent('from 8 MCP servers:');
		expect(getAllByTestId('mcp-server-usage-server')).toHaveLength(5);
		expect(getByTestId('mcp-server-usage-more')).toHaveTextContent('and 3 more');
	});

	it('counts the servers that the person cannot see when it can name none', () => {
		const { getByTestId, queryByTestId } = render('skill', { servers: [], hiddenCount: 2 });

		expect(getByTestId('mcp-server-usage-notice')).toHaveTextContent(
			'AI clients will no longer be able to use this skill from 2 MCP servers:',
		);
		expect(queryByTestId('mcp-server-usage-server')).not.toBeInTheDocument();
		expect(getByTestId('mcp-server-usage-more')).toHaveTextContent('2 that you cannot see');
	});
});
