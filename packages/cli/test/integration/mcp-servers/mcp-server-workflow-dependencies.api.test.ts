import { CUSTOM_MCP_SERVERS_FLAG, CUSTOM_MCP_SERVERS_FLAG_VARIANT } from '@n8n/api-types';
import type { ResolvedDependenciesResult } from '@n8n/api-types';
import {
	clearMcpServerTables,
	createMcpServer,
	createMcpServerTool,
} from '@n8n/backend-module-mcp-servers/testing';
import { PostHogClient } from '@n8n/backend-services';
import { createTeamProject, createWorkflow, linkUserToProject } from '@n8n/backend-test-utils';
import type { Project, User, WorkflowEntity } from '@n8n/db';
import { Container } from '@n8n/di';

import { createMember, createOwnerWithApiKey } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';

const testServer = utils.setupTestServer({
	endpointGroups: ['workflowDependencies', 'mcp-servers', 'publicApi'],
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'mcp-servers'],
});

let owner: User;
let editor: User;
let marketing: Project;
let sales: Project;
let workflow: WorkflowEntity;
let ownerAgent: SuperAgentTest;

function setFlag(on: boolean) {
	vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
		async (flag) =>
			on && flag === CUSTOM_MCP_SERVERS_FLAG ? CUSTOM_MCP_SERVERS_FLAG_VARIANT : undefined,
	);
}

/** A server with one workflow tool for `workflowId` in its draft and, if published, its published version. */
async function serverUsing(
	project: Project,
	name: string,
	workflowId: string,
	options: { published?: boolean; deletedAt?: Date } = {},
) {
	const server = await createMcpServer({
		projectId: project.id,
		name,
		slug: name.toLowerCase().replaceAll(' ', '-'),
		published: options.published ?? true,
		deletedAt: options.deletedAt ?? null,
	});
	const tool = await createMcpServerTool({
		serverId: server.id,
		kind: 'workflow',
		targetId: workflowId,
		toolName: 'get_numbers',
	});
	return { server, tool };
}

async function serverDependencies(agent: SuperAgentTest) {
	const response = await agent
		.post('/workflow-dependencies/details')
		.send({ resourceIds: [workflow.id], resourceType: 'workflow' })
		.expect(200);
	const result = (response.body.data as Record<string, ResolvedDependenciesResult>)[workflow.id];
	return {
		servers: (result?.dependencies ?? [])
			.filter((dependency) => dependency.type === 'mcpServerUsage')
			.map(({ name, projectId, versions, moved }) => ({
				name,
				projectId,
				versions,
				...(moved ? { moved } : {}),
			}))
			.sort((a, b) => a.name.localeCompare(b.name)),
		inaccessibleCount: result?.inaccessibleCount ?? 0,
		inaccessibleAffectedCount: result?.inaccessibleAffectedCount ?? 0,
		hiddenServers: result?.inaccessibleCountByType?.mcpServerUsage ?? 0,
	};
}

beforeAll(async () => {
	owner = await createOwnerWithApiKey();
	editor = await createMember();
	marketing = await createTeamProject('Marketing', owner);
	sales = await createTeamProject('Sales', owner);
	await linkUserToProject(editor, marketing, 'project:editor');
	workflow = await createWorkflow({ name: 'Campaign numbers' }, marketing);
	ownerAgent = testServer.authAgentFor(owner);
});

beforeEach(async () => {
	await clearMcpServerTables();
	setFlag(true);
	await serverUsing(marketing, 'Campaigns', workflow.id);
	await serverUsing(marketing, 'Drafts', workflow.id, { published: false });
	await serverUsing(sales, 'Sales tools', workflow.id);
	await serverUsing(sales, 'Sales drafts', workflow.id, { published: false });
	await serverUsing(marketing, 'Gone', workflow.id, { deletedAt: new Date() });
});

describe('custom MCP servers in the workflow dependencies', () => {
	it('lists every server that uses the workflow, for a global scope', async () => {
		await expect(serverDependencies(ownerAgent)).resolves.toEqual({
			servers: [
				{ name: 'Campaigns', projectId: marketing.id, versions: ['draft', 'published'] },
				{ name: 'Drafts', projectId: marketing.id, versions: ['draft'] },
				// The workflow belongs to Marketing, so the Sales servers can no longer run it.
				{ name: 'Sales drafts', projectId: sales.id, versions: ['draft'], moved: true },
				{ name: 'Sales tools', projectId: sales.id, versions: ['draft', 'published'], moved: true },
			],
			inaccessibleCount: 0,
			inaccessibleAffectedCount: 0,
			hiddenServers: 0,
		});
	});

	it('names the servers of readable projects, and counts no server of another project as affected by an unpublish', async () => {
		await expect(serverDependencies(testServer.authAgentFor(editor))).resolves.toEqual({
			servers: [
				{ name: 'Campaigns', projectId: marketing.id, versions: ['draft', 'published'] },
				{ name: 'Drafts', projectId: marketing.id, versions: ['draft'] },
			],
			inaccessibleCount: 2,
			inaccessibleAffectedCount: 0,
			// Both hidden servers are in Sales, so they can no longer run the Marketing workflow.
			hiddenServers: 0,
		});
	});

	it('counts the servers that use the workflow', async () => {
		const response = await ownerAgent
			.post('/workflow-dependencies/counts')
			.send({ resourceIds: [workflow.id], resourceType: 'workflow' })
			.expect(200);

		expect(response.body.data[workflow.id].mcpServerUsage).toBe(4);
	});

	it('lists a server whose published version keeps the tool after its draft drops it', async () => {
		const { server, tool } = await serverUsing(marketing, 'Published only', workflow.id);
		await ownerAgent
			.delete(`/projects/${marketing.id}/mcp-servers/${server.id}/tools/${tool.key}`)
			.expect(200);

		const { servers } = await serverDependencies(ownerAgent);

		expect(servers).toContainEqual({
			name: 'Published only',
			projectId: marketing.id,
			versions: ['published'],
		});
	});

	it('leaves the servers out of the public API, which has no API key scope for them yet', async () => {
		const response = await testServer
			.publicApiAgentFor(owner)
			.get(`/workflows/${workflow.id}/dependencies`)
			.expect(200);

		expect(response.body).toEqual({ data: [], nextCursor: null, inaccessibleCount: 0 });
	});

	it('lists no server while custom MCP servers are off', async () => {
		setFlag(false);

		await expect(serverDependencies(ownerAgent)).resolves.toEqual({
			servers: [],
			inaccessibleCount: 0,
			inaccessibleAffectedCount: 0,
			hiddenServers: 0,
		});
	});
});
