import type { IRestApiContext } from '@n8n/rest-api-client';

import {
	addWorkflowTools,
	checkMcpServerSlug,
	draftTool,
	draftWorkflowTool,
	getMcpServerChangeset,
	getMcpServerPublicShare,
	getMcpServerShare,
	getMcpServersSettings,
	getMcpServerUsage,
	getToolDetail,
	listMcpServerToolCalls,
	publishMcpServer,
	revertMcpServer,
	trackMcpServerPublicShareClick,
	updateMcpServersSettings,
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

describe('getMcpServerUsage', () => {
	it('asks which servers use one workflow, agent, or skill', async () => {
		await getMcpServerUsage(context, 'skill', 'skill-1');

		expect(makeRestApiRequest).toHaveBeenCalledWith(context, 'GET', '/mcp-servers/used-by', {
			kind: 'skill',
			targetId: 'skill-1',
		});
	});
});

describe('checkMcpServerSlug', () => {
	it('uses the create-scoped endpoint without a server ID and the update-scoped endpoint with one', async () => {
		await checkMcpServerSlug(context, 'project-1', 'sales-tools');
		expect(makeRestApiRequest).toHaveBeenLastCalledWith(
			context,
			'GET',
			'/projects/project-1/mcp-servers/slug-available',
			{ slug: 'sales-tools' },
		);

		await checkMcpServerSlug(context, 'project-1', 'sales-tools', 'server-1');
		expect(makeRestApiRequest).toHaveBeenLastCalledWith(
			context,
			'GET',
			'/projects/project-1/mcp-servers/server-1/slug-available',
			{ slug: 'sales-tools' },
		);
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

describe('tool detail request', () => {
	it('requests GET /projects/:projectId/mcp-servers/:serverId/tools/:toolId', async () => {
		await getToolDetail(context, 'project-1', 'server-1', 'tool-1');

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'GET',
			'/projects/project-1/mcp-servers/server-1/tools/tool-1',
		);
	});
});

describe('tool draft request', () => {
	it('sends persist: false when requesting a modal preview draft', async () => {
		await draftTool(context, 'project-1', 'server-1', 'tool-1', 'toolName', { persist: false });

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'POST',
			'/projects/project-1/mcp-servers/server-1/tools/tool-1/draft',
			{ field: 'toolName', persist: false },
		);
	});
});

describe('settings requests', () => {
	it('reads and updates /mcp-servers/settings', async () => {
		await getMcpServersSettings(context);
		expect(makeRestApiRequest).toHaveBeenCalledWith(context, 'GET', '/mcp-servers/settings');

		await updateMcpServersSettings(context, { enabled: false });
		expect(makeRestApiRequest).toHaveBeenCalledWith(context, 'PUT', '/mcp-servers/settings', {
			enabled: false,
		});
	});
	it('posts signed-out share page clicks to the public click endpoint', async () => {
		await trackMcpServerPublicShareClick(context, 'sales-tools', {
			client: 'cursor',
			method: 'deep_link',
		});

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'POST',
			'/mcp-servers/share/sales-tools/public/click',
			{ client: 'cursor', method: 'deep_link' },
		);
	});
});

describe('tool call log request', () => {
	it('sends only defined filter, sort, and pagination parameters', async () => {
		await listMcpServerToolCalls(context, 'project-1', 'server-1', {
			toolName: 'get_pipeline',
			status: 'error',
			target: 'preview',
			sortBy: 'durationMs',
			sortDirection: 'asc',
			limit: 25,
			offset: 0,
		});

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'GET',
			'/projects/project-1/mcp-servers/server-1/tool-calls',
			{
				toolName: 'get_pipeline',
				status: 'error',
				target: 'preview',
				sortBy: 'durationMs',
				sortDirection: 'asc',
				limit: 25,
				offset: 0,
			},
		);
	});
});

describe('publish requests', () => {
	it('loads the changeset of the draft', async () => {
		await getMcpServerChangeset(context, 'proj-1', 'srv-1');

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'GET',
			'/projects/proj-1/mcp-servers/srv-1/changeset',
		);
	});

	it('reverts only the draft version that the builder confirmed', async () => {
		await revertMcpServer(context, 'proj-1', 'srv-1', 'draft-1');

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'POST',
			'/projects/proj-1/mcp-servers/srv-1/revert?draftVersionId=draft-1',
		);
	});

	it('publishes the draft version that the dialog showed', async () => {
		const body = {
			draftVersionId: '0198a7a4-0000-7000-8000-00000000d1af',
			versionName: 'Add a',
			description: 'Added: a',
		};

		await publishMcpServer(context, 'proj-1', 'srv-1', body);

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'POST',
			'/projects/proj-1/mcp-servers/srv-1/publish',
			body,
		);
	});
});
