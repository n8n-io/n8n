import { CUSTOM_MCP_SERVERS_FLAG, CUSTOM_MCP_SERVERS_FLAG_VARIANT } from '@n8n/api-types';
import {
	clearMcpServerTables,
	createMcpServerBlock,
	createMcpServerConnection,
	createMcpServerTool,
	findMcpServerBlocks,
	findMcpServerConnections,
} from '@n8n/backend-module-mcp-servers/testing';
import { EventService, PostHogClient } from '@n8n/backend-services';
import { createTeamProject, getPersonalProject, linkUserToProject } from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import type { AssignableProjectRole } from '@n8n/permissions';
import { DataSource } from '@n8n/typeorm';
import type { MockInstance } from 'vitest';

import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';

import { createCustomRoleWithScopeSlugs } from '../shared/db/roles';
import { createAdmin, createMember, createOwner } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';

const testServer = utils.setupTestServer({
	endpointGroups: ['mcp-servers'],
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'mcp-servers'],
});

let owner: User;
let admin: User;
let outsider: User;
let teamProject: Project;
const roleUsers = {} as Record<AssignableProjectRole, User>;
let ownerAgent: SuperAgentTest;
let outsiderAgent: SuperAgentTest;
let emit: MockInstance<EventService['emit']>;

const ROLES: AssignableProjectRole[] = [
	'project:admin',
	'project:editor',
	'project:viewer',
	'project:chatUser',
];

const agentFor = (role: AssignableProjectRole) => testServer.authAgentFor(roleUsers[role]);
const serversPath = (projectId = teamProject.id) => `/projects/${projectId}/mcp-servers`;

function setFlag(on: boolean) {
	vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
		async (flag) =>
			on && flag === CUSTOM_MCP_SERVERS_FLAG ? CUSTOM_MCP_SERVERS_FLAG_VARIANT : undefined,
	);
}

async function createServer(
	body: { name: string; slug: string; description?: string },
	projectId = teamProject.id,
) {
	const response = await ownerAgent.post(serversPath(projectId)).send(body).expect(200);
	return response.body.data as {
		id: string;
		slug: string;
		updatedAt: string;
		draftVersionId: string;
	};
}

beforeAll(async () => {
	owner = await createOwner();
	admin = await createAdmin();
	outsider = await createMember();
	teamProject = await createTeamProject('Marketing', owner);
	for (const role of ROLES) {
		roleUsers[role] = await createMember();
		await linkUserToProject(roleUsers[role], teamProject, role);
	}
	ownerAgent = testServer.authAgentFor(owner);
	outsiderAgent = testServer.authAgentFor(outsider);
});

beforeEach(async () => {
	await clearMcpServerTables();
	setFlag(true);
	emit = vi.spyOn(Container.get(EventService), 'emit');
});

afterEach(() => {
	emit.mockRestore();
});

describe('POST /projects/:projectId/mcp-servers', () => {
	const body = {
		name: 'Sales tools',
		slug: 'sales-tools',
		description: 'Pipeline numbers for the sales team.',
	};

	it('creates a server in the project and sends the event "created"', async () => {
		const response = await agentFor('project:admin').post(serversPath()).send(body).expect(200);

		expect(response.body.data).toMatchObject({
			projectId: teamProject.id,
			project: { name: 'Marketing', type: 'team' },
			name: 'Sales tools',
			slug: 'sales-tools',
			description: 'Pipeline numbers for the sales team.',
		});
		expect(emit).toHaveBeenCalledWith('mcp-server-created', {
			serverId: response.body.data.id,
			projectId: teamProject.id,
			userId: roleUsers['project:admin'].id,
			source: 'ui',
		});
	});

	it.each([
		['project:admin', 200],
		['project:editor', 200],
		['project:viewer', 403],
		['project:chatUser', 403],
	] as const)('answers %s with %i', async (role, status) => {
		await agentFor(role).post(serversPath()).send(body).expect(status);
	});

	it('refuses a person outside the project', async () => {
		await outsiderAgent.post(serversPath()).send(body).expect(403);
	});

	it('answers 404 for a project that does not exist, and sends no event', async () => {
		await ownerAgent.post(serversPath('non-existing-id')).send(body).expect(404);

		expect(emit).not.toHaveBeenCalledWith('mcp-server-created', expect.anything());
	});

	it('creates a server in the personal project of its owner', async () => {
		const personal = await getPersonalProject(outsider);

		const response = await outsiderAgent.post(serversPath(personal.id)).send(body).expect(200);

		expect(response.body.data.project.type).toBe('personal');
	});

	it.each(['Sales Tools', 'sales--tools', 'sales-', 'a'.repeat(65)])(
		'refuses the slug %j',
		async (slug) => {
			await ownerAgent
				.post(serversPath())
				.send({ ...body, slug })
				.expect(400);
		},
	);

	it('refuses a slug that another server uses, also a deleted server', async () => {
		const other = await createTeamProject();
		const server = await createServer(body, other.id);
		const taken = await ownerAgent.post(serversPath()).send(body).expect(409);
		expect(taken.body.message).toBe('Another MCP server uses this URL. Choose another URL.');

		await ownerAgent.delete(`${serversPath(other.id)}/${server.id}`).expect(200);

		const reserved = await ownerAgent.post(serversPath()).send(body).expect(409);
		expect(reserved.body.message).toBe('This URL is reserved. Choose another URL.');
	});
});

describe('GET /projects/:projectId/mcp-servers/slug-available', () => {
	const check = async (slug: string, agent = ownerAgent) =>
		await agent.get(`${serversPath()}/slug-available`).query({ slug });

	it('tells if a slug is free, taken, or reserved by a deleted server', async () => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });
		await createServer({ name: 'Support desk', slug: 'support-desk' });
		await ownerAgent.delete(`${serversPath()}/${server.id}`).expect(200);

		expect((await check('campaign-bot')).body.data).toEqual({ available: true, reason: null });
		expect((await check('support-desk')).body.data).toEqual({
			available: false,
			reason: 'taken',
		});
		expect((await check('sales-tools')).body.data).toEqual({
			available: false,
			reason: 'reserved',
		});
	});

	it.each([
		['project:admin', 200],
		['project:editor', 200],
		['project:viewer', 403],
		['project:chatUser', 403],
	] as const)('answers %s with %i', async (role, status) => {
		expect((await check('free', agentFor(role))).status).toBe(status);
	});

	it('refuses an invalid slug', async () => {
		expect((await check('Not A Slug')).status).toBe(400);
	});

	it('lets a custom role with update (and no create) check slugs on the server route', async () => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });
		const role = await createCustomRoleWithScopeSlugs(['mcpServer:update']);
		const updateOnly = await createMember();
		await linkUserToProject(updateOnly, teamProject, role.slug as AssignableProjectRole);
		const updateOnlyAgent = testServer.authAgentFor(updateOnly);

		await updateOnlyAgent
			.get(`${serversPath()}/slug-available`)
			.query({ slug: 'free-slug' })
			.expect(403);
		const response = await updateOnlyAgent
			.get(`${serversPath()}/${server.id}/slug-available`)
			.query({ slug: 'free-slug' })
			.expect(200);
		expect(response.body.data).toEqual({ available: true, reason: null });
	});
});

describe('GET /projects/:projectId/mcp-servers', () => {
	it('lists the servers of the project, newest change first, without deleted servers', async () => {
		const first = await createServer({ name: 'Sales tools', slug: 'sales-tools' });
		const second = await createServer({ name: 'Support desk', slug: 'support-desk' });
		const deleted = await createServer({ name: 'Campaign bot', slug: 'campaign-bot' });
		await ownerAgent.delete(`${serversPath()}/${deleted.id}`).expect(200);
		await createServer({ name: 'Elsewhere', slug: 'elsewhere' }, (await createTeamProject()).id);
		await ownerAgent
			.patch(`${serversPath()}/${first.id}`)
			.send({ description: 'Updated' })
			.expect(200);

		const response = await agentFor('project:viewer').get(serversPath()).expect(200);

		expect(response.body.data.map((server: { id: string }) => server.id)).toEqual([
			first.id,
			second.id,
		]);
	});

	it('returns each server with its tool count and zero connectionCount when unshared', async () => {
		const first = await createServer({ name: 'Sales tools', slug: 'sales-tools' });
		const empty = await createServer({ name: 'Empty server', slug: 'empty-server' });
		await createMcpServerTool({
			serverId: first.id,
			kind: 'workflow',
			targetId: 'wf-1',
			toolName: 'get_numbers',
			position: 1,
		});
		await createMcpServerTool({
			serverId: first.id,
			kind: 'node',
			targetId: null,
			toolName: 'search_slack',
			position: 0,
		});

		const response = await ownerAgent.get(serversPath()).expect(200);
		const byId = new Map<string, { toolCount: number; connectionCount: number }>(
			response.body.data.map((row: { id: string; toolCount: number; connectionCount: number }) => [
				row.id,
				row,
			]),
		);

		expect(byId.get(first.id)).toMatchObject({ toolCount: 2, connectionCount: 0 });
		expect(byId.get(first.id)).not.toHaveProperty('tools');
		expect(byId.get(empty.id)).toMatchObject({ toolCount: 0, connectionCount: 0 });
	});

	it.each([
		['project:admin', 200],
		['project:editor', 200],
		['project:viewer', 200],
		['project:chatUser', 403],
	] as const)('answers %s with %i', async (role, status) => {
		await agentFor(role).get(serversPath()).expect(status);
	});

	it('refuses a person outside the project', async () => {
		await outsiderAgent.get(serversPath()).expect(403);
	});

	it('answers 404 for a project that does not exist', async () => {
		await ownerAgent.get(serversPath('non-existing-id')).expect(404);
	});
});

describe('GET /mcp-servers', () => {
	it('lists the servers of each project in which the person can list servers', async () => {
		const own = await createServer({ name: 'Sales tools', slug: 'sales-tools' });
		const other = await createTeamProject('Other');
		const hidden = await createServer({ name: 'Hidden', slug: 'hidden' }, other.id);
		const viewer = roleUsers['project:viewer'];
		const personal = await getPersonalProject(viewer);
		const mine = await testServer
			.authAgentFor(viewer)
			.post(serversPath(personal.id))
			.send({ name: 'Mine', slug: 'mine' })
			.expect(200);

		const ids = async (agent: SuperAgentTest) =>
			((await agent.get('/mcp-servers').expect(200)).body.data as Array<{ id: string }>)
				.map((server) => server.id)
				.sort();

		expect(await ids(testServer.authAgentFor(viewer))).toEqual([own.id, mine.body.data.id].sort());
		expect(await ids(agentFor('project:admin'))).toEqual([own.id]);
		expect(await ids(agentFor('project:editor'))).toEqual([own.id]);
		expect(await ids(agentFor('project:chatUser'))).toEqual([]);
		expect(await ids(testServer.authAgentFor(admin))).toEqual(
			[own.id, hidden.id, mine.body.data.id].sort(),
		);
	});
});

describe('a custom project role with List and without Read', () => {
	it('lists the servers without their tool count and connection count', async () => {
		const role = await createCustomRoleWithScopeSlugs(['mcpServer:list']);
		const listOnly = await createMember();
		await linkUserToProject(listOnly, teamProject, role.slug as AssignableProjectRole);
		const listOnlyAgent = testServer.authAgentFor(listOnly);
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });
		await createMcpServerTool({
			serverId: server.id,
			kind: 'workflow',
			targetId: 'wf-1',
			toolName: 'get_numbers',
		});

		const projectList = await listOnlyAgent.get(serversPath()).expect(200);
		const overviewList = await listOnlyAgent.get('/mcp-servers').expect(200);

		for (const response of [projectList, overviewList]) {
			expect(response.body.data).toEqual([
				expect.objectContaining({ id: server.id, toolCount: null, connectionCount: null }),
			]);
		}
		await listOnlyAgent.get(`${serversPath()}/${server.id}`).expect(403);

		// A built-in role with Read still gets both fields.
		const viewerList = await agentFor('project:viewer').get(serversPath()).expect(200);
		expect(viewerList.body.data).toEqual([
			expect.objectContaining({
				id: server.id,
				toolCount: 1,
				connectionCount: 0,
			}),
		]);
	});
});

describe('GET /projects/:projectId/mcp-servers/:serverId', () => {
	it('returns the server to a person with the read scope', async () => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });

		const response = await agentFor('project:viewer')
			.get(`${serversPath()}/${server.id}`)
			.expect(200);

		expect(response.body.data).toMatchObject({ id: server.id, slug: 'sales-tools' });
	});

	it.each([
		['project:admin', 200],
		['project:editor', 200],
		['project:viewer', 200],
		['project:chatUser', 403],
	] as const)('answers %s with %i', async (role, status) => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });

		await agentFor(role).get(`${serversPath()}/${server.id}`).expect(status);
	});

	it('answers 404 for a deleted server, a server of another project, and an unknown id', async () => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });
		const other = await createTeamProject();
		const elsewhere = await createServer({ name: 'Elsewhere', slug: 'elsewhere' }, other.id);
		await ownerAgent.delete(`${serversPath()}/${server.id}`).expect(200);

		await ownerAgent.get(`${serversPath()}/${server.id}`).expect(404);
		await ownerAgent.get(`${serversPath()}/${elsewhere.id}`).expect(404);
		await ownerAgent.get(`${serversPath()}/not-a-uuid`).expect(404);
	});
});

describe('PATCH /projects/:projectId/mcp-servers/:serverId', () => {
	it('changes the name and the description, and keeps the slug', async () => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });

		const response = await agentFor('project:editor')
			.patch(`${serversPath()}/${server.id}`)
			.send({ name: 'Revenue tools', description: 'For the revenue team.' })
			.expect(200);

		expect(response.body.data).toMatchObject({
			name: 'Revenue tools',
			description: 'For the revenue team.',
			slug: 'sales-tools',
		});
	});

	it('refuses an empty change, expectedSlug without slug, and an invalid slug', async () => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });
		const path = `${serversPath()}/${server.id}`;

		await ownerAgent.patch(path).send({}).expect(400);
		await ownerAgent.patch(path).send({ name: 'X', expectedSlug: 'sales-tools' }).expect(400);
		await ownerAgent.patch(path).send({ slug: 'Not A Slug' }).expect(400);
		await ownerAgent
			.patch(path)
			.send({ slug: 'revenue-tools', expectedSlug: 'Not A Slug' })
			.expect(400);
	});

	it('moves the URL at the publish: keeps the old slug reserved, deletes active connections, keeps blocks, and emits the URL changed event', async () => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });
		const editor = agentFor('project:editor');
		const publish = async (draftVersionId: string) =>
			await editor
				.post(`${serversPath()}/${server.id}/publish`)
				.send({ draftVersionId, versionName: 'Version' })
				.expect(200);
		await publish(server.draftVersionId);
		const ds = Container.get(DataSource);
		await ds.getRepository(OAuthClient).upsert(
			{
				id: 'client-1',
				name: 'Claude Code',
				redirectUris: ['http://127.0.0.1/cb'],
				grantTypes: ['authorization_code'],
			},
			['id'],
		);
		await createMcpServerConnection({
			serverId: server.id,
			userId: roleUsers['project:viewer'].id,
			oauthClientId: 'client-1',
			clientName: 'Claude Code',
		});
		await createMcpServerConnection({
			serverId: server.id,
			userId: roleUsers['project:editor'].id,
			oauthClientId: 'client-1',
			clientName: 'Claude Code',
		});
		await createMcpServerConnection({
			serverId: server.id,
			userId: roleUsers['project:admin'].id,
			oauthClientId: 'client-1',
			clientName: 'Claude Code',
		});
		const preview = {
			serverId: server.id,
			userId: roleUsers['project:admin'].id,
			oauthClientId: 'client-1',
			clientName: 'Claude Code',
			target: 'preview' as const,
		};
		await createMcpServerConnection(preview);
		await createMcpServerBlock({
			serverId: server.id,
			userId: roleUsers['project:viewer'].id,
			blockedById: owner.id,
		});

		const response = await editor
			.patch(`${serversPath()}/${server.id}`)
			.send({ name: 'Revenue tools', slug: 'revenue-tools', expectedSlug: 'sales-tools' })
			.expect(200);

		expect(response.body.data).toMatchObject({
			name: 'Revenue tools',
			slug: 'revenue-tools',
		});
		// Only the test URL moves when the draft changes.
		const remaining = await findMcpServerConnections(server.id);
		expect(remaining.map(({ target }) => target)).toEqual(['published', 'published', 'published']);
		expect(emit).not.toHaveBeenCalledWith('mcp-server-url-changed', expect.anything());

		// The admin reconnects at the new test URL before publish.
		await createMcpServerConnection(preview);
		await publish(response.body.data.draftVersionId);
		// Old slug stays reserved so no other server can take it.
		expect(
			(await ownerAgent.get(`${serversPath()}/slug-available`).query({ slug: 'sales-tools' })).body
				.data,
		).toEqual({ available: false, reason: 'reserved' });
		await ownerAgent.post(serversPath()).send({ name: 'Other', slug: 'sales-tools' }).expect(409);
		// The connections of the server URL were cleared, while blocks and the Test URL row stayed.
		expect(await findMcpServerConnections(server.id)).toEqual([
			expect.objectContaining({ userId: roleUsers['project:admin'].id, target: 'preview' }),
		]);
		expect(await findMcpServerBlocks(server.id)).toHaveLength(1);
		// The connection of the blocked viewer was not active, so it does not count. The Test URL row
		// does not count either.
		expect(emit).toHaveBeenCalledWith('mcp-server-url-changed', {
			serverId: server.id,
			userId: roleUsers['project:editor'].id,
			source: 'ui',
			connectionCount: 2,
		});
	});

	it('lets a server take back a slug that it reserved, and keeps it reserved for other servers', async () => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });
		const other = await createServer({ name: 'Support desk', slug: 'support-desk' });
		const path = `${serversPath()}/${server.id}`;
		await ownerAgent.patch(path).send({ slug: 'revenue-tools' }).expect(200);

		// Only the server that moved away sees its old slug as free.
		expect(
			(await ownerAgent.get(`${path}/slug-available`).query({ slug: 'sales-tools' })).body.data,
		).toEqual({ available: true, reason: null });
		expect(
			(
				await ownerAgent
					.get(`${serversPath()}/${other.id}/slug-available`)
					.query({ slug: 'sales-tools' })
			).body.data,
		).toEqual({ available: false, reason: 'reserved' });
		await ownerAgent
			.patch(`${serversPath()}/${other.id}`)
			.send({ slug: 'sales-tools' })
			.expect(409);
		emit.mockClear();

		const response = await ownerAgent
			.patch(path)
			.send({ slug: 'sales-tools', expectedSlug: 'revenue-tools' })
			.expect(200);

		expect(response.body.data).toMatchObject({ slug: 'sales-tools' });
		// The server was never published, so no URL went live and no connection ended.
		expect(emit).not.toHaveBeenCalledWith('mcp-server-url-changed', expect.anything());
		// The slug that it left is reserved now, and the slug that it took back is in use.
		expect(
			(await ownerAgent.get(`${serversPath()}/slug-available`).query({ slug: 'revenue-tools' }))
				.body.data,
		).toEqual({ available: false, reason: 'reserved' });
		expect(
			(await ownerAgent.get(`${serversPath()}/slug-available`).query({ slug: 'sales-tools' })).body
				.data,
		).toEqual({ available: false, reason: 'taken' });
	});

	it('answers 404 for a server slug check of a server in another project', async () => {
		const other = await createTeamProject();
		const elsewhere = await createServer({ name: 'Elsewhere', slug: 'elsewhere' }, other.id);

		await agentFor('project:admin')
			.get(`${serversPath()}/${elsewhere.id}/slug-available`)
			.query({ slug: 'free-slug' })
			.expect(404);
	});

	it('refuses a slug taken by another server or reserved by a deleted server, without altering the server', async () => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });
		await createServer({ name: 'Support desk', slug: 'support-desk' });
		const deleted = await createServer({ name: 'Old bot', slug: 'old-bot' });
		await ownerAgent.delete(`${serversPath()}/${deleted.id}`).expect(200);

		await ownerAgent
			.patch(`${serversPath()}/${server.id}`)
			.send({ slug: 'support-desk' })
			.expect(409);
		await ownerAgent.patch(`${serversPath()}/${server.id}`).send({ slug: 'old-bot' }).expect(409);

		expect((await ownerAgent.get(`${serversPath()}/${server.id}`).expect(200)).body.data.slug).toBe(
			'sales-tools',
		);
		expect(emit).not.toHaveBeenCalledWith('mcp-server-url-changed', expect.anything());
	});

	it('rejects a stale expectedSlug with 409 so a stale page cannot move off a newer URL', async () => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });
		const path = `${serversPath()}/${server.id}`;

		// Builder A moves sales-tools -> revenue-tools.
		await agentFor('project:admin')
			.patch(path)
			.send({ slug: 'revenue-tools', expectedSlug: 'sales-tools' })
			.expect(200);
		emit.mockClear();

		// Builder B still saw sales-tools and tries to move to support-tools or revenue-tools.
		await agentFor('project:editor')
			.patch(path)
			.send({ slug: 'support-tools', expectedSlug: 'sales-tools' })
			.expect(409);
		await agentFor('project:editor')
			.patch(path)
			.send({ slug: 'revenue-tools', expectedSlug: 'sales-tools' })
			.expect(409);

		expect((await ownerAgent.get(path).expect(200)).body.data.slug).toBe('revenue-tools');
		expect(
			(await ownerAgent.get(`${serversPath()}/slug-available`).query({ slug: 'revenue-tools' }))
				.body.data,
		).toEqual({ available: false, reason: 'taken' });
		expect(
			(await ownerAgent.get(`${serversPath()}/slug-available`).query({ slug: 'support-tools' }))
				.body.data,
		).toEqual({ available: true, reason: null });
		expect(emit).not.toHaveBeenCalledWith('mcp-server-url-changed', expect.anything());
	});

	it('does not reserve the slug or emit an event when the sent slug matches the current slug', async () => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });

		const response = await ownerAgent
			.patch(`${serversPath()}/${server.id}`)
			.send({ name: 'Revenue tools', slug: 'sales-tools' })
			.expect(200);

		expect(response.body.data).toMatchObject({ name: 'Revenue tools', slug: 'sales-tools' });
		expect(emit).not.toHaveBeenCalledWith('mcp-server-url-changed', expect.anything());
		expect(
			(await ownerAgent.get(`${serversPath()}/slug-available`).query({ slug: 'sales-tools' })).body
				.data,
		).toEqual({ available: false, reason: 'taken' });
	});

	it.each([
		['project:admin', 200],
		['project:editor', 200],
		['project:viewer', 403],
		['project:chatUser', 403],
	] as const)('answers %s with %i', async (role, status) => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });

		await agentFor(role).patch(`${serversPath()}/${server.id}`).send({ name: 'X' }).expect(status);
	});

	it('answers 404 for a deleted server', async () => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });
		await ownerAgent.delete(`${serversPath()}/${server.id}`).expect(200);

		await ownerAgent.patch(`${serversPath()}/${server.id}`).send({ name: 'X' }).expect(404);
		await ownerAgent.patch(`${serversPath()}/${server.id}`).send({ slug: 'moved' }).expect(404);

		expect(
			(await ownerAgent.get(`${serversPath()}/slug-available`).query({ slug: 'moved' })).body.data,
		).toEqual({ available: true, reason: null });
		expect(emit).not.toHaveBeenCalledWith('mcp-server-url-changed', expect.anything());
	});

	it('answers 404 for a server of another project and an id that is not a UUID', async () => {
		const other = await createTeamProject();
		const elsewhere = await createServer({ name: 'Elsewhere', slug: 'elsewhere' }, other.id);
		const projectAdmin = agentFor('project:admin');

		await projectAdmin.patch(`${serversPath()}/${elsewhere.id}`).send({ name: 'X' }).expect(404);
		await projectAdmin.patch(`${serversPath()}/not-a-uuid`).send({ name: 'X' }).expect(404);
		// The URL change is a separate code path, so it gets the same checks.
		await projectAdmin
			.patch(`${serversPath()}/${elsewhere.id}`)
			.send({ slug: 'moved' })
			.expect(404);
		await projectAdmin.patch(`${serversPath()}/not-a-uuid`).send({ slug: 'moved' }).expect(404);

		const response = await ownerAgent.get(`${serversPath(other.id)}/${elsewhere.id}`).expect(200);
		expect(response.body.data).toMatchObject({ name: 'Elsewhere', slug: 'elsewhere' });
		expect(
			(await ownerAgent.get(`${serversPath()}/slug-available`).query({ slug: 'moved' })).body.data,
		).toEqual({ available: true, reason: null });
		expect(emit).not.toHaveBeenCalledWith('mcp-server-url-changed', expect.anything());
	});
});

describe('DELETE /projects/:projectId/mcp-servers/:serverId', () => {
	it('hides the server, keeps its slug, and sends the event "deleted"', async () => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });

		await agentFor('project:admin').delete(`${serversPath()}/${server.id}`).expect(200);

		expect((await ownerAgent.get(serversPath()).expect(200)).body.data).toEqual([]);
		await ownerAgent.delete(`${serversPath()}/${server.id}`).expect(404);
		expect(emit).toHaveBeenCalledWith('mcp-server-deleted', {
			serverId: server.id,
			projectId: teamProject.id,
			userId: roleUsers['project:admin'].id,
			serverAgeSeconds: expect.any(Number),
			toolCount: 0,
			source: 'ui',
		});
	});

	it.each([
		['project:admin', 200],
		['project:editor', 200],
		['project:viewer', 403],
		['project:chatUser', 403],
	] as const)('answers %s with %i', async (role, status) => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });

		await agentFor(role).delete(`${serversPath()}/${server.id}`).expect(status);
	});

	it('answers 404 for a server of another project and an id that is not a UUID', async () => {
		const other = await createTeamProject();
		const elsewhere = await createServer({ name: 'Elsewhere', slug: 'elsewhere' }, other.id);
		const projectAdmin = agentFor('project:admin');

		await projectAdmin.delete(`${serversPath()}/${elsewhere.id}`).expect(404);
		await projectAdmin.delete(`${serversPath()}/not-a-uuid`).expect(404);

		await ownerAgent.get(`${serversPath(other.id)}/${elsewhere.id}`).expect(200);
		expect(emit).not.toHaveBeenCalledWith('mcp-server-deleted', expect.anything());
	});
});

describe('with the flag off', () => {
	it('answers 404 on every route', async () => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });
		setFlag(false);
		const path = `${serversPath()}/${server.id}`;

		await ownerAgent.get('/mcp-servers').expect(404);
		await ownerAgent.get(serversPath()).expect(404);
		await ownerAgent.post(serversPath()).send({ name: 'X', slug: 'x' }).expect(404);
		await ownerAgent.get(`${serversPath()}/slug-available`).query({ slug: 'x' }).expect(404);
		await ownerAgent.get(`${path}/slug-available`).query({ slug: 'x' }).expect(404);
		await ownerAgent.get(path).expect(404);
		await ownerAgent.patch(path).send({ name: 'X' }).expect(404);
		await ownerAgent.delete(path).expect(404);
	});

	it('changes nothing and sends no event', async () => {
		const server = await createServer({ name: 'Sales tools', slug: 'sales-tools' });
		emit.mockClear();
		setFlag(false);
		const path = `${serversPath()}/${server.id}`;

		await ownerAgent.post(serversPath()).send({ name: 'X', slug: 'x' }).expect(404);
		await ownerAgent.patch(path).send({ name: 'X' }).expect(404);
		await ownerAgent.delete(path).expect(404);
		setFlag(true);

		const slug = await ownerAgent.get(`${serversPath()}/slug-available`).query({ slug: 'x' });
		expect(slug.body.data).toEqual({ available: true, reason: null });
		expect((await ownerAgent.get(path).expect(200)).body.data.name).toBe('Sales tools');
		expect(emit).not.toHaveBeenCalledWith('mcp-server-created', expect.anything());
		expect(emit).not.toHaveBeenCalledWith('mcp-server-deleted', expect.anything());
	});

	// The scope check and the body check run before the flag gate.
	it('answers a person without the scope with 403 and an invalid slug with 400', async () => {
		setFlag(false);

		await agentFor('project:viewer').post(serversPath()).send({ name: 'X', slug: 'x' }).expect(403);
		await ownerAgent.post(serversPath()).send({ name: 'X', slug: 'Not A Slug' }).expect(400);
	});
});
