import { CUSTOM_MCP_SERVERS_FLAG, CUSTOM_MCP_SERVERS_FLAG_VARIANT } from '@n8n/api-types';
import type { McpServerUsage } from '@n8n/api-types';
import {
	clearMcpServerTables,
	createMcpServer,
	createMcpServerTool,
} from '@n8n/backend-module-mcp-servers/testing';
import { PostHogClient } from '@n8n/backend-services';
import { createTeamProject, createWorkflow, linkUserToProject } from '@n8n/backend-test-utils';
import type { Project, User, WorkflowEntity } from '@n8n/db';
import { Container } from '@n8n/di';
import type { AssignableProjectRole } from '@n8n/permissions';

import { createMember, createOwner } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';

const testServer = utils.setupTestServer({
	endpointGroups: ['mcp-servers'],
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'mcp-servers'],
});

let owner: User;
let outsider: User;
const marketingUsers = {} as Record<AssignableProjectRole, User>;
let marketing: Project;
let sales: Project;
let workflow: WorkflowEntity;
let otherWorkflow: WorkflowEntity;
let ownerAgent: SuperAgentTest;

function setFlag(on: boolean) {
	vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
		async (flag) =>
			on && flag === CUSTOM_MCP_SERVERS_FLAG ? CUSTOM_MCP_SERVERS_FLAG_VARIANT : undefined,
	);
}

async function usedBy(agent: SuperAgentTest, kind: string, targetId: string) {
	const response = await agent.get('/mcp-servers/used-by').query({ kind, targetId }).expect(200);
	const usage = response.body.data as McpServerUsage;
	// The answer has only the readable servers: nothing about the servers of other projects.
	expect(Object.keys(usage)).toEqual(['servers']);
	return usage.servers.map((server) => server.name).sort();
}

/** A published server whose draft and published version have one tool for `targetId`. */
async function serverUsing(
	project: Project,
	name: string,
	targetId: string,
	options: { kind?: 'workflow' | 'agent' | 'skill'; published?: boolean; deletedAt?: Date } = {},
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
		kind: options.kind ?? 'workflow',
		targetId,
		toolName: 'get_numbers',
	});
	return { server, tool };
}

beforeAll(async () => {
	owner = await createOwner();
	outsider = await createMember();
	marketing = await createTeamProject('Marketing', owner);
	sales = await createTeamProject('Sales', owner);
	for (const role of [
		'project:admin',
		'project:editor',
		'project:viewer',
		'project:chatUser',
	] as const) {
		marketingUsers[role] = await createMember();
		await linkUserToProject(marketingUsers[role], marketing, role);
	}
	workflow = await createWorkflow({ name: 'Campaign numbers' }, marketing);
	otherWorkflow = await createWorkflow({ name: 'Other numbers' }, marketing);
	ownerAgent = testServer.authAgentFor(owner);
});

beforeEach(async () => {
	await clearMcpServerTables();
	setFlag(true);
});

describe('GET /mcp-servers/used-by', () => {
	beforeEach(async () => {
		await serverUsing(marketing, 'Campaigns', workflow.id);
		await serverUsing(marketing, 'Drafts', workflow.id, { published: false });
		await serverUsing(sales, 'Sales tools', workflow.id);
		await serverUsing(marketing, 'Gone', workflow.id, { deletedAt: new Date() });
		await serverUsing(marketing, 'Other', otherWorkflow.id);
		await serverUsing(marketing, 'Agent with the same id', workflow.id, { kind: 'agent' });

		// The tool leaves the draft, but the published version still serves it.
		const published = await serverUsing(marketing, 'Published only', workflow.id);
		await ownerAgent
			.delete(
				`/projects/${marketing.id}/mcp-servers/${published.server.id}/tools/${published.tool.key}`,
			)
			.expect(200);
	});

	it('names every server whose draft or published version uses the workflow, for a global scope', async () => {
		await expect(usedBy(ownerAgent, 'workflow', workflow.id)).resolves.toEqual([
			'Campaigns',
			'Drafts',
			'Published only',
			'Sales tools',
		]);
	});

	it.each(['project:admin', 'project:editor', 'project:viewer'] as const)(
		'names only the servers of the project for the role %s',
		async (role) => {
			const agent = testServer.authAgentFor(marketingUsers[role]);

			await expect(usedBy(agent, 'workflow', workflow.id)).resolves.toEqual([
				'Campaigns',
				'Drafts',
				'Published only',
			]);
		},
	);

	it.each(['agent', 'skill'] as const)(
		'names only the servers of readable projects for a %s',
		async (kind) => {
			await serverUsing(marketing, `Marketing ${kind}s`, 'target-1', { kind });
			await serverUsing(sales, `Sales ${kind}s`, 'target-1', { kind });
			const agent = testServer.authAgentFor(marketingUsers['project:viewer']);

			await expect(usedBy(agent, kind, 'target-1')).resolves.toEqual([`Marketing ${kind}s`]);
		},
	);

	it.each([
		['a chat user of the project', () => marketingUsers['project:chatUser']],
		['a member of no project', () => outsider],
	])('names nothing for %s, who cannot read the servers of any project', async (_case, user) => {
		const agent = testServer.authAgentFor(user());

		await expect(usedBy(agent, 'workflow', workflow.id)).resolves.toEqual([]);
	});

	it('matches the kind of the tool', async () => {
		await expect(usedBy(ownerAgent, 'agent', workflow.id)).resolves.toEqual([
			'Agent with the same id',
		]);
	});

	it('refuses a kind that a person cannot archive or delete', async () => {
		await ownerAgent
			.get('/mcp-servers/used-by')
			.query({ kind: 'node', targetId: workflow.id })
			.expect(400);
	});

	it('answers 404 when custom MCP servers are off', async () => {
		setFlag(false);

		await ownerAgent
			.get('/mcp-servers/used-by')
			.query({ kind: 'workflow', targetId: workflow.id })
			.expect(404);
	});
});
