import type { McpServerUsage } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';

import McpServerUsageNotice from './McpServerUsageNotice.vue';

const renderComponent = createComponentRenderer(McpServerUsageNotice);

const salesTools = { id: 'server-1', name: 'Sales tools', projectId: 'project-1' };
const support = { id: 'server-2', name: 'Support', projectId: 'project-1' };

function render(kind: 'workflow' | 'agent' | 'skill', usage: McpServerUsage) {
	return renderComponent({ props: { kind, usage } });
}

describe('McpServerUsageNotice', () => {
	it('names the servers that use the workflow', () => {
		const { getByText, getAllByTestId, queryByTestId } = render('workflow', {
			servers: [salesTools, support],
			hiddenCount: 0,
		});

		expect(
			getByText(
				'This workflow is a tool in 2 MCP servers. After you archive it, AI clients cannot call the tool.',
			),
		).toBeVisible();
		expect(getAllByTestId('mcp-server-usage-server').map((item) => item.textContent)).toEqual([
			'Sales tools',
			'Support',
		]);
		expect(queryByTestId('mcp-server-usage-hidden')).not.toBeInTheDocument();
	});

	it('counts the servers that the person cannot see', () => {
		const { getByText, getByTestId } = render('agent', {
			servers: [salesTools],
			hiddenCount: 1,
		});

		expect(
			getByText(
				'This agent is a tool in 2 MCP servers. After you archive it, AI clients cannot call the tool.',
			),
		).toBeVisible();
		expect(getByTestId('mcp-server-usage-hidden')).toHaveTextContent(
			'1 more server that you cannot see',
		);
	});

	it('tells that a delete takes a skill out of one server', () => {
		const { getByText } = render('skill', { servers: [], hiddenCount: 1 });

		expect(
			getByText(
				'1 MCP server serves this skill. After you delete it, AI clients do not get the skill.',
			),
		).toBeVisible();
	});
});
