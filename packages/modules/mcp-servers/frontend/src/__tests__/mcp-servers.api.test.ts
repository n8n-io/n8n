import type { IRestApiContext } from '@n8n/rest-api-client';

import {
	addWorkflowTools,
	draftWorkflowTool,
	getMcpServerPublicShare,
	getMcpServerShare,
} from '../mcp-servers.api';

const makeRestApiRequest = vi.hoisted(() => vi.fn());
vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal()),
	makeRestApiRequest,
}));

const context: IRestApiContext = { baseUrl: '/rest', pushRef: '' };

describe('share page requests', () => {
	it.each([
		[getMcpServerShare, '/mcp-servers/share/..%2F..%2Fsome-route'],
		[getMcpServerPublicShare, '/mcp-servers/share/..%2F..%2Fsome-route/public'],
	])('keeps the slug in one path segment', async (request, path) => {
		await request(context, '../../some-route');

		expect(makeRestApiRequest).toHaveBeenCalledWith(context, 'GET', path);
	});
});

describe('workflow tool add and draft requests', () => {
	it('sends custom tool fields when adding one workflow', async () => {
		await addWorkflowTools(context, 'proj-1', 'srv-1', ['wf-1'], {
			toolName: 'get_numbers',
			description: 'Returns numbers.',
			draftSource: 'ai',
		});

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'POST',
			'/projects/proj-1/mcp-servers/srv-1/tools',
			{
				workflowIds: ['wf-1'],
				toolName: 'get_numbers',
				description: 'Returns numbers.',
				draftSource: 'ai',
			},
		);
	});

	it('posts to /tool-draft to preview a workflow draft before add', async () => {
		await draftWorkflowTool(context, 'proj-1', 'srv-1', {
			workflowId: 'wf-1',
			field: 'description',
			current: { toolName: 'get_numbers', description: '' },
		});

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'POST',
			'/projects/proj-1/mcp-servers/srv-1/tool-draft',
			{
				workflowId: 'wf-1',
				field: 'description',
				current: { toolName: 'get_numbers', description: '' },
			},
		);
	});
});
