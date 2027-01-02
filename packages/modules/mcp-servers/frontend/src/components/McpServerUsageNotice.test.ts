import { createComponentRenderer } from '@n8n/frontend-test-utils';

import McpServerUsageNotice from './McpServerUsageNotice.vue';

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal()),
	useRouter: () => ({
		resolve: ({ params }: { params: { projectId: string; serverId: string } }) => ({
			href: `/projects/${params.projectId}/mcp-servers/${params.serverId}`,
		}),
	}),
}));

const renderComponent = createComponentRenderer(McpServerUsageNotice);

const server = (index: number) => ({
	id: `server-${index}`,
	name: `Server ${index}`,
	projectId: 'project-1',
});

function render(
	kind: 'workflow' | 'agent' | 'skill',
	servers: Array<ReturnType<typeof server>>,
	hiddenCount = 0,
) {
	return renderComponent({ props: { kind, servers, hiddenCount } });
}

describe('McpServerUsageNotice', () => {
	it('names the only server in the sentence, with a link to it', () => {
		const { getByTestId, queryByTestId } = render('agent', [server(1)]);

		expect(getByTestId('mcp-server-usage-notice')).toHaveTextContent(
			'AI clients will no longer be able to call this agent from the MCP server Server 1.',
		);
		expect(getByTestId('mcp-server-usage-server').closest('a')).toHaveAttribute(
			'href',
			'/projects/project-1/mcp-servers/server-1',
		);
		expect(queryByTestId('mcp-server-usage-hidden')).not.toBeInTheDocument();
	});

	it('lists the servers when more than one server uses the workflow', () => {
		const { getByTestId, getAllByTestId, queryByTestId } = render('workflow', [
			server(1),
			server(2),
		]);

		expect(getByTestId('mcp-server-usage-notice')).toHaveTextContent(
			'AI clients will no longer be able to call this workflow from 2 MCP servers:',
		);
		expect(
			getAllByTestId('mcp-server-usage-server').map((item) => item.textContent?.trim()),
		).toEqual(['Server 1', 'Server 2']);
		expect(queryByTestId('mcp-server-usage-more')).not.toBeInTheDocument();
	});

	it('shows 5 names, then "and N more", then the servers that the person cannot see', () => {
		const { getAllByTestId, getByTestId } = render('skill', [1, 2, 3, 4, 5, 6, 7].map(server), 2);

		expect(getByTestId('mcp-server-usage-notice')).toHaveTextContent(
			'AI clients will no longer be able to use this skill from 9 MCP servers:',
		);
		expect(getAllByTestId('mcp-server-usage-server')).toHaveLength(5);
		expect(getByTestId('mcp-server-usage-more')).toHaveTextContent('and 2 more');
		expect(getByTestId('mcp-server-usage-hidden')).toHaveTextContent('+2 not accessible to you');
	});

	it('counts the servers that the person cannot see when it can name none', () => {
		const { getByTestId, queryByTestId } = render('workflow', [], 1);

		expect(getByTestId('mcp-server-usage-notice')).toHaveTextContent(
			'AI clients will no longer be able to call this workflow from 1 MCP server:',
		);
		expect(queryByTestId('mcp-server-usage-server')).not.toBeInTheDocument();
		expect(getByTestId('mcp-server-usage-hidden')).toHaveTextContent('+1 not accessible to you');
	});
});
