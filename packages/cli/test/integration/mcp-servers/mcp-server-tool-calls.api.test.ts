import { CUSTOM_MCP_SERVERS_FLAG, CUSTOM_MCP_SERVERS_FLAG_VARIANT } from '@n8n/api-types';
import { PostHogClient } from '@n8n/backend-services';
import { createTeamProject, linkUserToProject } from '@n8n/backend-test-utils';
import {
	clearMcpServerTables,
	createMcpServerTool,
	createMcpServerToolCall,
} from '@n8n/backend-module-mcp-servers/testing';
import { GLOBAL_MEMBER_ROLE, type Project, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import type { AssignableProjectRole } from '@n8n/permissions';
import { DataSource } from '@n8n/typeorm';

import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';

import { createMember, createOwner, createUser } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';

const testServer = utils.setupTestServer({
	endpointGroups: ['mcp-servers'],
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'mcp-servers'],
});

const CLAUDE_CODE = 'claude-code-client';
const CURSOR = 'cursor-client';

const ROLES: AssignableProjectRole[] = [
	'project:admin',
	'project:editor',
	'project:viewer',
	'project:chatUser',
];

let owner: User;
let outsider: User;
let maya: User;
let tom: User;
let project: Project;
const roleUsers = {} as Record<AssignableProjectRole, User>;
let ownerAgent: SuperAgentTest;
let server: { id: string; slug: string; draftVersionId: string };

const agentFor = (role: AssignableProjectRole) => testServer.authAgentFor(roleUsers[role]);
const serverPath = (serverId = server.id, projectId = project.id) =>
	`/projects/${projectId}/mcp-servers/${serverId}`;

function setFlag(on: boolean) {
	vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
		async (flag) =>
			on && flag === CUSTOM_MCP_SERVERS_FLAG ? CUSTOM_MCP_SERVERS_FLAG_VARIANT : undefined,
	);
}

async function createServer(slug: string, projectId = project.id) {
	const response = await ownerAgent
		.post(`/projects/${projectId}/mcp-servers`)
		.send({ name: 'Support desk', slug })
		.expect(200);
	return response.body.data as typeof server;
}

beforeAll(async () => {
	owner = await createOwner();
	outsider = await createMember();
	maya = await createUser({
		role: GLOBAL_MEMBER_ROLE,
		firstName: 'Maya',
		lastName: 'Fischer',
		email: 'maya@acme.com',
	});
	tom = await createUser({
		role: GLOBAL_MEMBER_ROLE,
		firstName: 'Tom',
		lastName: 'Becker',
		email: 'tom@acme.com',
	});
	project = await createTeamProject('Support', owner);
	for (const role of ROLES) {
		roleUsers[role] = await createMember();
		await linkUserToProject(roleUsers[role], project, role);
	}
	await linkUserToProject(maya, project, 'project:viewer');
	await linkUserToProject(tom, project, 'project:viewer');
	ownerAgent = testServer.authAgentFor(owner);

	const clients = Container.get(DataSource).getRepository(OAuthClient);
	for (const [id, name] of [
		[CLAUDE_CODE, 'Claude Code'],
		[CURSOR, 'Cursor'],
	]) {
		await clients.save({
			id,
			name,
			redirectUris: ['https://example.com/callback'],
			grantTypes: ['authorization_code'],
			tokenEndpointAuthMethod: 'none',
		});
	}
});

beforeEach(async () => {
	await clearMcpServerTables();
	setFlag(true);
	server = await createServer('support-desk');
});

describe('GET /projects/:projectId/mcp-servers/:serverId/tool-calls', () => {
	it('lists tool calls newest first with resolved callers, execution info, and filter options', async () => {
		const tool = await createMcpServerTool({
			serverId: server.id,
			toolName: 'create_ticket',
			targetId: 'wf-2',
		});
		await createMcpServerToolCall({
			serverId: server.id,
			toolId: tool.id,
			toolName: 'create_ticket',
			toolKind: 'workflow',
			targetId: 'wf-2',
			userId: maya.id,
			oauthClientId: CLAUDE_CODE,
			clientName: 'Claude Code',
			status: 'success',
			durationMs: 180,
			executionId: 'exec-10',
			startedAt: new Date('2026-11-24T10:00:00.000Z'),
		});
		await createMcpServerToolCall({
			serverId: server.id,
			toolId: null,
			toolName: 'deleted_tool',
			toolKind: 'workflow',
			targetId: 'wf-old',
			userId: tom.id,
			oauthClientId: CURSOR,
			clientName: 'Cursor',
			status: 'error',
			durationMs: 45,
			executionId: null,
			errorMessage: 'The workflow of this tool no longer exists.',
			startedAt: new Date('2026-11-25T12:00:00.000Z'),
		});
		await createMcpServerTool({
			serverId: server.id,
			toolName: 'uncalled_tool',
			targetId: 'wf-3',
		});

		const response = await agentFor('project:viewer').get(`${serverPath()}/tool-calls`).expect(200);

		expect(response.body.data).toEqual({
			total: 2,
			items: [
				{
					id: expect.any(Number),
					versionNumber: null,
					isPreview: false,
					toolId: null,
					toolName: 'deleted_tool',
					toolKind: 'workflow',
					targetId: 'wf-old',
					caller: {
						userId: tom.id,
						firstName: 'Tom',
						lastName: 'Becker',
						email: 'tom@acme.com',
					},
					clientName: 'Cursor',
					status: 'error',
					durationMs: 45,
					executionId: null,
					errorMessage: 'The workflow of this tool no longer exists.',
					appEvent: null,
					startedAt: '2026-11-25T12:00:00.000Z',
				},
				{
					id: expect.any(Number),
					versionNumber: null,
					isPreview: false,
					toolId: tool.id,
					toolName: 'create_ticket',
					toolKind: 'workflow',
					targetId: 'wf-2',
					caller: {
						userId: maya.id,
						firstName: 'Maya',
						lastName: 'Fischer',
						email: 'maya@acme.com',
					},
					clientName: 'Claude Code',
					status: 'success',
					durationMs: 180,
					executionId: 'exec-10',
					errorMessage: null,
					appEvent: null,
					startedAt: '2026-11-24T10:00:00.000Z',
				},
			],
			filters: {
				tools: ['create_ticket', 'deleted_tool', 'uncalled_tool'],
				callers: [
					{ userId: maya.id, firstName: 'Maya', lastName: 'Fischer', email: 'maya@acme.com' },
					{ userId: tom.id, firstName: 'Tom', lastName: 'Becker', email: 'tom@acme.com' },
				],
			},
		});
	});

	it('keeps the version of each call and filters by URL before counting and paging', async () => {
		const call = {
			serverId: server.id,
			toolName: 'create_ticket',
			clientName: 'Claude Code',
			status: 'success',
			durationMs: 100,
			startedAt: new Date('2026-11-24T10:00:00.000Z'),
		} as const;
		await createMcpServerToolCall(call);
		await ownerAgent
			.post(`${serverPath()}/publish`)
			.send({ draftVersionId: server.draftVersionId, versionName: 'First version' })
			.expect(200);
		await createMcpServerToolCall({ ...call, versionId: server.draftVersionId });

		const saved = await ownerAgent.patch(serverPath()).send({ name: 'Help desk' }).expect(200);
		const versionId: string = saved.body.data.draftVersionId;
		await createMcpServerToolCall({
			...call,
			versionId,
			isPreview: true,
			status: 'error',
			errorMessage: 'The workflow failed.',
		});
		await ownerAgent
			.post(`${serverPath()}/publish`)
			.send({ draftVersionId: versionId, versionName: 'Second version' })
			.expect(200);
		await createMcpServerToolCall({ ...call, versionId });

		const path = `${serverPath()}/tool-calls`;
		const all = await ownerAgent.get(path).expect(200);
		expect(all.body.data).toMatchObject({
			total: 4,
			items: [
				{ isPreview: false, versionNumber: 2 },
				{ isPreview: true, versionNumber: null },
				{ isPreview: false, versionNumber: 1 },
				{ isPreview: false, versionNumber: null },
			],
		});

		const published = await ownerAgent
			.get(path)
			.query({ target: 'published', sortBy: 'status', sortDirection: 'asc', limit: 1, offset: 1 })
			.expect(200);
		expect(published.body.data).toMatchObject({
			total: 3,
			items: [{ isPreview: false, versionNumber: 1 }],
		});

		const preview = await ownerAgent.get(path).query({ target: 'preview' }).expect(200);
		expect(preview.body.data).toMatchObject({
			total: 1,
			items: [{ isPreview: true, versionNumber: null, errorMessage: 'The workflow failed.' }],
		});
	});

	it('filters by toolName, userId, status, and date range', async () => {
		await createMcpServerToolCall({
			serverId: server.id,
			toolName: 'get_pipeline',
			userId: maya.id,
			clientName: 'Claude Code',
			status: 'success',
			durationMs: 100,
			startedAt: new Date('2026-11-20T09:00:00.000Z'),
		});
		await createMcpServerToolCall({
			serverId: server.id,
			toolName: 'create_ticket',
			userId: maya.id,
			clientName: 'Claude Code',
			status: 'error',
			durationMs: 250,
			errorMessage: 'Failed',
			startedAt: new Date('2026-11-22T09:00:00.000Z'),
		});
		await createMcpServerToolCall({
			serverId: server.id,
			toolName: 'get_pipeline',
			userId: tom.id,
			clientName: 'Cursor',
			status: 'error',
			durationMs: 400,
			errorMessage: 'Busy',
			startedAt: new Date('2026-11-24T09:00:00.000Z'),
		});

		const byTool = await ownerAgent
			.get(`${serverPath()}/tool-calls`)
			.query({ toolName: 'get_pipeline' })
			.expect(200);
		expect(byTool.body.data.total).toBe(2);
		expect(byTool.body.data.items.map((item: { toolName: string }) => item.toolName)).toEqual([
			'get_pipeline',
			'get_pipeline',
		]);

		const byUser = await ownerAgent
			.get(`${serverPath()}/tool-calls`)
			.query({ userId: tom.id })
			.expect(200);
		expect(byUser.body.data.total).toBe(1);
		expect(byUser.body.data.items[0].caller.userId).toBe(tom.id);

		const byStatus = await ownerAgent
			.get(`${serverPath()}/tool-calls`)
			.query({ status: 'error' })
			.expect(200);
		expect(byStatus.body.data.total).toBe(2);

		const byDateRange = await ownerAgent
			.get(`${serverPath()}/tool-calls`)
			.query({
				startedAfter: '2026-11-21T00:00:00.000Z',
				startedBefore: '2026-11-23T00:00:00.000Z',
			})
			.expect(200);
		expect(byDateRange.body.data.total).toBe(1);
		expect(byDateRange.body.data.items[0].toolName).toBe('create_ticket');
	});

	it('sorts by startedAt, durationMs, toolName, and status, and paginates results', async () => {
		await createMcpServerToolCall({
			serverId: server.id,
			toolName: 'zeta_tool',
			userId: maya.id,
			clientName: 'Claude Code',
			status: 'success',
			durationMs: 300,
			startedAt: new Date('2026-11-24T10:00:00.000Z'),
		});
		await createMcpServerToolCall({
			serverId: server.id,
			toolName: 'alpha_tool',
			userId: maya.id,
			clientName: 'Claude Code',
			status: 'error',
			durationMs: 50,
			startedAt: new Date('2026-11-24T11:00:00.000Z'),
		});
		await createMcpServerToolCall({
			serverId: server.id,
			toolName: 'mid_tool',
			userId: maya.id,
			clientName: 'Claude Code',
			status: 'success',
			durationMs: 150,
			startedAt: new Date('2026-11-24T12:00:00.000Z'),
		});

		const byDurationDesc = await ownerAgent
			.get(`${serverPath()}/tool-calls`)
			.query({ sortBy: 'durationMs', sortDirection: 'desc' })
			.expect(200);
		expect(
			byDurationDesc.body.data.items.map((item: { durationMs: number }) => item.durationMs),
		).toEqual([300, 150, 50]);

		const byToolAsc = await ownerAgent
			.get(`${serverPath()}/tool-calls`)
			.query({ sortBy: 'toolName', sortDirection: 'asc' })
			.expect(200);
		expect(byToolAsc.body.data.items.map((item: { toolName: string }) => item.toolName)).toEqual([
			'alpha_tool',
			'mid_tool',
			'zeta_tool',
		]);

		const page2 = await ownerAgent
			.get(`${serverPath()}/tool-calls`)
			.query({ sortBy: 'startedAt', sortDirection: 'desc', limit: 2, offset: 2 })
			.expect(200);
		expect(page2.body.data.total).toBe(3);
		expect(page2.body.data.items.map((item: { toolName: string }) => item.toolName)).toEqual([
			'zeta_tool',
		]);
	});

	it('pages through calls with the same sort value without a repeat or a gap', async () => {
		for (const toolName of ['tool_a', 'tool_b', 'tool_c']) {
			await createMcpServerToolCall({
				serverId: server.id,
				toolName,
				clientName: 'Claude Code',
				status: 'success',
				durationMs: 100,
				startedAt: new Date('2026-11-24T10:00:00.000Z'),
			});
		}

		const seen: string[] = [];
		for (const offset of [0, 1, 2]) {
			const page = await ownerAgent
				.get(`${serverPath()}/tool-calls`)
				.query({ sortBy: 'durationMs', sortDirection: 'asc', limit: 1, offset })
				.expect(200);
			expect(page.body.data.total).toBe(3);
			seen.push(...page.body.data.items.map((item: { toolName: string }) => item.toolName));
		}

		expect(seen.toSorted()).toEqual(['tool_a', 'tool_b', 'tool_c']);
	});

	it('sorts by status, and keeps calls exactly on a date bound', async () => {
		const bounds = { after: '2026-11-20T09:00:00.000Z', before: '2026-11-22T09:00:00.000Z' };
		for (const [toolName, status, startedAt] of [
			['on_start', 'success', bounds.after],
			['inside', 'unfinished', '2026-11-21T09:00:00.000Z'],
			['on_end', 'error', bounds.before],
			['outside', 'success', '2026-11-22T09:00:00.001Z'],
		] as const) {
			await createMcpServerToolCall({
				serverId: server.id,
				toolName,
				clientName: 'Claude Code',
				status,
				durationMs: 100,
				startedAt: new Date(startedAt),
			});
		}

		const response = await ownerAgent
			.get(`${serverPath()}/tool-calls`)
			.query({
				startedAfter: bounds.after,
				startedBefore: bounds.before,
				sortBy: 'status',
				sortDirection: 'asc',
			})
			.expect(200);

		expect(response.body.data.total).toBe(3);
		// Errors first, then unfinished runs, then successes, as the sort labels say.
		expect(
			response.body.data.items.map((item: { toolName: string; status: string }) => item.status),
		).toEqual(['error', 'unfinished', 'success']);

		const succeededFirst = await ownerAgent
			.get(`${serverPath()}/tool-calls`)
			.query({
				startedAfter: bounds.after,
				startedBefore: bounds.before,
				sortBy: 'status',
				sortDirection: 'desc',
			})
			.expect(200);
		expect(succeededFirst.body.data.items.map((item: { status: string }) => item.status)).toEqual([
			'success',
			'unfinished',
			'error',
		]);

		// A page that starts inside one status group and ends in the next.
		const acrossGroups = await ownerAgent
			.get(`${serverPath()}/tool-calls`)
			.query({
				startedAfter: bounds.after,
				startedBefore: bounds.before,
				sortBy: 'status',
				sortDirection: 'asc',
				limit: 2,
				offset: 1,
			})
			.expect(200);
		expect(acrossGroups.body.data.items.map((item: { status: string }) => item.status)).toEqual([
			'unfinished',
			'success',
		]);

		const oneStatus = await ownerAgent
			.get(`${serverPath()}/tool-calls`)
			.query({ status: 'success', sortBy: 'status', sortDirection: 'asc' })
			.expect(200);
		expect(oneStatus.body.data.items.map((item: { toolName: string }) => item.toolName)).toEqual([
			'on_start',
			'outside',
		]);
	});

	it('answers an offset past the end with no items and the full total', async () => {
		await createMcpServerToolCall({
			serverId: server.id,
			toolName: 'get_pipeline',
			clientName: 'Claude Code',
			status: 'success',
			durationMs: 100,
		});

		const response = await ownerAgent
			.get(`${serverPath()}/tool-calls`)
			.query({ offset: 50 })
			.expect(200);

		expect(response.body.data).toEqual(expect.objectContaining({ items: [], total: 1 }));

		const atCap = await ownerAgent
			.get(`${serverPath()}/tool-calls`)
			.query({ offset: 10_000 })
			.expect(200);
		expect(atCap.body.data.items).toEqual([]);
	});

	it('isolates tool calls to the requested server and project', async () => {
		const other = await createServer('other-desk');
		await createMcpServerToolCall({
			serverId: other.id,
			toolName: 'other_tool',
			userId: maya.id,
			clientName: 'Claude Code',
			status: 'success',
			durationMs: 90,
		});

		const response = await ownerAgent.get(`${serverPath()}/tool-calls`).expect(200);

		expect(response.body.data).toEqual({
			items: [],
			total: 0,
			filters: { tools: [], callers: [] },
		});

		const otherProject = await createTeamProject('Billing', owner);
		const elsewhere = await createServer('billing-desk', otherProject.id);
		await ownerAgent.get(`${serverPath(elsewhere.id)}/tool-calls`).expect(404);
	});

	it.each([
		['project:admin', 200],
		['project:editor', 200],
		['project:viewer', 200],
		['project:chatUser', 403],
	] as const)('answers %s with %i', async (role, status) => {
		await agentFor(role).get(`${serverPath()}/tool-calls`).expect(status);
	});

	it('refuses a person outside the project', async () => {
		await testServer.authAgentFor(outsider).get(`${serverPath()}/tool-calls`).expect(403);
	});

	it('answers 404 for an unknown, non-UUID, or deleted server, and when the flag is off', async () => {
		await ownerAgent
			.get(`${serverPath('0195b6e0-0000-7000-8000-000000000000')}/tool-calls`)
			.expect(404);
		await ownerAgent.get(`${serverPath('not-a-uuid')}/tool-calls`).expect(404);

		const deleted = await createServer('old-desk');
		await ownerAgent.delete(serverPath(deleted.id)).expect(200);
		await ownerAgent.get(`${serverPath(deleted.id)}/tool-calls`).expect(404);

		setFlag(false);
		await ownerAgent.get(`${serverPath()}/tool-calls`).expect(404);
	});

	it('rejects invalid query parameters with 400', async () => {
		await ownerAgent.get(`${serverPath()}/tool-calls`).query({ target: 'unknown' }).expect(400);
		await ownerAgent.get(`${serverPath()}/tool-calls`).query({ status: 'running' }).expect(400);
		await ownerAgent.get(`${serverPath()}/tool-calls`).query({ limit: 500 }).expect(400);
		await ownerAgent.get(`${serverPath()}/tool-calls`).query({ offset: 10_001 }).expect(400);
		await ownerAgent.get(`${serverPath()}/tool-calls`).query({ userId: 'bad' }).expect(400);
	});
});
