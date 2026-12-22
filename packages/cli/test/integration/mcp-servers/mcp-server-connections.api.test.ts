import { CUSTOM_MCP_SERVERS_FLAG, CUSTOM_MCP_SERVERS_FLAG_VARIANT } from '@n8n/api-types';
import { EventService, PostHogClient, UrlService } from '@n8n/backend-services';
import { createTeamProject, linkUserToProject, testDb } from '@n8n/backend-test-utils';
import { RefreshTokenPort } from '@n8n/backend-module-mcp-servers';
import {
	clearMcpServerTables,
	createMcpServerConnection,
	findMcpServerBlocks,
	findMcpServerConnections,
} from '@n8n/backend-module-mcp-servers/testing';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import type { AssignableProjectRole } from '@n8n/permissions';
import { DataSource } from '@n8n/typeorm';
import type { MockInstance } from 'vitest';
import { randomUUID } from 'node:crypto';

import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { RefreshToken } from '@/modules/oauth-server/database/entities/oauth-refresh-token.entity';

import { createMember, createOwner, createUser } from '../shared/db/users';
import { GLOBAL_MEMBER_ROLE } from '@n8n/db';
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
let emit: MockInstance<EventService['emit']>;
let server: { id: string; slug: string };

const agentFor = (role: AssignableProjectRole) => testServer.authAgentFor(roleUsers[role]);
const serverPath = (serverId = server.id, projectId = project.id) =>
	`/projects/${projectId}/mcp-servers/${serverId}`;
const resourceUrl = (slug: string) =>
	`${Container.get(UrlService).getInstanceBaseUrl()}/mcp-servers/${slug}`;

function setFlag(on: boolean) {
	vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
		async (flag) =>
			on && flag === CUSTOM_MCP_SERVERS_FLAG ? CUSTOM_MCP_SERVERS_FLAG_VARIANT : undefined,
	);
}

async function createServer(slug: string) {
	const response = await ownerAgent
		.post(`/projects/${project.id}/mcp-servers`)
		.send({ name: 'Support desk', slug })
		.expect(200);
	const created = response.body.data as { id: string; slug: string; draftVersionId: string };
	// People connect only to a published server.
	await ownerAgent
		.post(`/projects/${project.id}/mcp-servers/${created.id}/publish`)
		.send({ draftVersionId: created.draftVersionId, versionName: 'First version' })
		.expect(200);
	return created;
}

async function addConnection(
	user: User,
	oauthClientId: string,
	clientName: string,
	firstUsedAt: Date,
	lastUsedAt: Date,
	serverId = server.id,
) {
	await createMcpServerConnection({
		serverId,
		userId: user.id,
		oauthClientId,
		clientName,
		firstUsedAt,
		lastUsedAt,
	});
}

async function addRefreshToken(
	user: User,
	resource: string,
	token: string,
	clientId = CLAUDE_CODE,
) {
	await Container.get(DataSource)
		.getRepository(RefreshToken)
		.insert({
			token,
			clientId,
			userId: user.id,
			expiresAt: Math.floor(Date.now() / 1000) + 3600,
			scope: [],
			resource,
			familyId: randomUUID(),
		});
}

async function refreshTokens() {
	const rows = await Container.get(DataSource).getRepository(RefreshToken).find();
	return rows.map((row) => row.token).sort();
}

async function blockRows() {
	return await findMcpServerBlocks();
}

async function connectionRows() {
	return await findMcpServerConnections();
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
	await testDb.truncate(['RefreshToken']);
	setFlag(true);
	server = await createServer('support-desk');
	emit = vi.spyOn(Container.get(EventService), 'emit');
});

afterEach(() => {
	emit.mockRestore();
});

describe('GET /projects/:projectId/mcp-servers/:serverId/connections', () => {
	it('lists each person and client with the first and the last use, and the blocks', async () => {
		await addConnection(
			maya,
			CLAUDE_CODE,
			'Claude Code',
			new Date('2026-11-07T10:00:00.000Z'),
			new Date('2026-11-24T10:00:00.000Z'),
		);
		await addConnection(
			tom,
			CURSOR,
			'Cursor',
			new Date('2026-11-09T10:00:00.000Z'),
			new Date('2026-11-25T08:00:00.000Z'),
		);
		await ownerAgent.post(`${serverPath()}/blocks`).send({ userId: tom.id }).expect(200);

		const response = await agentFor('project:viewer')
			.get(`${serverPath()}/connections`)
			.expect(200);

		expect(response.body.data).toEqual({
			previewAccess: 'editors',
			// The last use first.
			connections: [
				{
					userId: tom.id,
					firstName: 'Tom',
					lastName: 'Becker',
					email: 'tom@acme.com',
					target: 'published',
					oauthClientId: CURSOR,
					clientName: 'Cursor',
					firstUsedAt: '2026-11-09T10:00:00.000Z',
					lastUsedAt: '2026-11-25T08:00:00.000Z',
				},
				{
					userId: maya.id,
					firstName: 'Maya',
					lastName: 'Fischer',
					email: 'maya@acme.com',
					target: 'published',
					oauthClientId: CLAUDE_CODE,
					clientName: 'Claude Code',
					firstUsedAt: '2026-11-07T10:00:00.000Z',
					lastUsedAt: '2026-11-24T10:00:00.000Z',
				},
			],
			blocks: [
				{
					userId: tom.id,
					firstName: 'Tom',
					lastName: 'Becker',
					email: 'tom@acme.com',
					blockedById: owner.id,
					blockedAt: expect.any(String),
				},
			],
		});
	});

	it('counts the active people per server on the list endpoints and excludes blocked people', async () => {
		const other = await createServer('other-desk');
		await addConnection(maya, CLAUDE_CODE, 'Claude Code', new Date(), new Date());
		await addConnection(maya, CURSOR, 'Cursor', new Date(), new Date());
		await addConnection(tom, CURSOR, 'Cursor', new Date(), new Date());
		// Tom stays active on `other`: the block on `server` must not lower the count of `other`.
		await createMcpServerConnection({
			serverId: other.id,
			userId: tom.id,
			oauthClientId: CURSOR,
			clientName: 'Cursor',
			target: 'preview',
		});
		await ownerAgent.post(`${serverPath()}/blocks`).send({ userId: tom.id }).expect(200);

		const projectList = await ownerAgent.get(`/projects/${project.id}/mcp-servers`).expect(200);
		const overviewList = await ownerAgent.get('/mcp-servers').expect(200);

		// Maya has two clients on `server`, and she counts once.
		for (const response of [projectList, overviewList]) {
			const counts = new Map<string, number>(
				response.body.data.map((row: { id: string; connectionCount: number }) => [
					row.id,
					row.connectionCount,
				]),
			);
			expect(counts.get(server.id)).toBe(1);
			expect(counts.get(other.id)).toBe(1);
		}
	});

	it('lists only the connections of this server', async () => {
		const other = await createServer('other-desk');
		await addConnection(maya, CLAUDE_CODE, 'Claude Code', new Date(), new Date(), other.id);

		const response = await ownerAgent.get(`${serverPath()}/connections`).expect(200);

		expect(response.body.data).toEqual({ previewAccess: 'editors', connections: [], blocks: [] });
	});

	it.each([
		['project:admin', 200],
		['project:editor', 200],
		['project:viewer', 200],
		['project:chatUser', 403],
	] as const)('answers %s with %i', async (role, status) => {
		await agentFor(role).get(`${serverPath()}/connections`).expect(status);
	});

	it('refuses a person outside the project', async () => {
		await testServer.authAgentFor(outsider).get(`${serverPath()}/connections`).expect(403);
	});

	it('answers 404 for an unknown server and when the flag is off', async () => {
		await ownerAgent
			.get(`${serverPath('0195b6e0-0000-7000-8000-000000000000')}/connections`)
			.expect(404);

		setFlag(false);
		await ownerAgent.get(`${serverPath()}/connections`).expect(404);
	});
});

describe('PATCH /projects/:projectId/mcp-servers/:serverId/settings', () => {
	it.each([
		['project:admin', 200],
		['project:editor', 200],
		['project:viewer', 403],
		['project:chatUser', 403],
	] as const)('answers %s with %i', async (role, status) => {
		await agentFor(role)
			.patch(`${serverPath()}/settings`)
			.send({ previewAccess: 'members' })
			.expect(status);
	});

	it('keeps only editors on the test URL without changing production connections', async () => {
		const settings = `${serverPath()}/settings`;
		await ownerAgent.patch(settings).send({ previewAccess: 'members' }).expect(200);
		const client = { serverId: server.id, oauthClientId: CURSOR, clientName: 'Cursor' };
		for (const user of [maya, tom, roleUsers['project:editor'], owner]) {
			await createMcpServerConnection({ ...client, userId: user.id, target: 'preview' });
		}
		await createMcpServerConnection({ ...client, userId: maya.id, target: 'published' });

		await ownerAgent.patch(settings).send({ previewAccess: 'editors' }).expect(200);

		const { body } = await ownerAgent.get(`${serverPath()}/connections`).expect(200);
		expect(body.data.connections).toHaveLength(3);
		expect(body.data.connections).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ userId: owner.id, target: 'preview' }),
				expect.objectContaining({ userId: roleUsers['project:editor'].id, target: 'preview' }),
				expect.objectContaining({ userId: maya.id, target: 'published' }),
			]),
		);
		const list = await ownerAgent.get(`/projects/${project.id}/mcp-servers`).expect(200);
		expect(list.body.data).toMatchObject([{ id: server.id, connectionCount: 3 }]);
	});

	it('rejects an unknown access mode', async () => {
		await ownerAgent.patch(`${serverPath()}/settings`).send({ previewAccess: 'all' }).expect(400);
	});
});

describe('Changing the draft URL', () => {
	it.each(['revert', 'restore'])('ends only test connections and tokens on %s', async (action) => {
		const original = await ownerAgent.get(serverPath()).expect(200);
		const saved = await ownerAgent.patch(serverPath()).send({ slug: 'new-draft' }).expect(200);
		const client = {
			serverId: server.id,
			userId: owner.id,
			oauthClientId: CURSOR,
			clientName: 'Cursor',
		};
		await createMcpServerConnection({ ...client, target: 'preview' });
		await createMcpServerConnection({ ...client, target: 'published' });
		await addRefreshToken(owner, resourceUrl(server.slug), 'production');
		await addRefreshToken(owner, `${resourceUrl('new-draft')}/preview`, 'draft');
		await addRefreshToken(owner, `${resourceUrl(server.slug)}/preview`, 'old-preview');

		if (action === 'revert') {
			await ownerAgent.post(`${serverPath()}/revert`).expect(200);
		} else {
			await ownerAgent
				.post(`${serverPath()}/versions/${original.body.data.draftVersionId}/restore`)
				.send({ draftVersionId: saved.body.data.draftVersionId })
				.expect(200);
		}

		expect(await connectionRows()).toMatchObject([{ ...client, target: 'published' }]);
		expect(await refreshTokens()).toEqual(['production']);
	});
});

describe('POST /projects/:projectId/mcp-servers/:serverId/blocks', () => {
	it('keeps refresh tokens while offline until the builder blocks the person or deletes the server', async () => {
		await addRefreshToken(tom, resourceUrl(server.slug), 'tom-this-server');
		await addRefreshToken(maya, resourceUrl(server.slug), 'maya-this-server');
		await ownerAgent.patch(serverPath()).send({ slug: 'new-draft' }).expect(200);
		await addRefreshToken(tom, `${resourceUrl('new-draft')}/preview`, 'tom-preview');
		await addRefreshToken(maya, `${resourceUrl('new-draft')}/preview`, 'maya-preview');
		await ownerAgent.post(`${serverPath()}/unpublish`).expect(200);
		expect(await refreshTokens()).toEqual([
			'maya-preview',
			'maya-this-server',
			'tom-preview',
			'tom-this-server',
		]);

		await ownerAgent.post(`${serverPath()}/blocks`).send({ userId: tom.id }).expect(200);
		expect(await refreshTokens()).toEqual(['maya-preview', 'maya-this-server']);
		await ownerAgent.delete(serverPath()).expect(200);
		expect(await refreshTokens()).toEqual([]);
	});

	it('blocks the person, deletes their refresh tokens for this server, and sends the event', async () => {
		const other = await createServer('other-desk');
		await addRefreshToken(tom, resourceUrl(server.slug), 'tom-this-server');
		await addRefreshToken(tom, resourceUrl(server.slug), 'tom-cursor-this-server', CURSOR);
		await addRefreshToken(tom, resourceUrl(other.slug), 'tom-other-server');
		await addRefreshToken(maya, resourceUrl(server.slug), 'maya-this-server');

		const response = await agentFor('project:editor')
			.post(`${serverPath()}/blocks`)
			.send({ userId: tom.id })
			.expect(200);

		expect(response.body.data).toMatchObject({
			userId: tom.id,
			firstName: 'Tom',
			blockedById: roleUsers['project:editor'].id,
		});
		expect(await blockRows()).toEqual([
			expect.objectContaining({ serverId: server.id, userId: tom.id }),
		]);
		expect(await refreshTokens()).toEqual(['maya-this-server', 'tom-other-server']);
		expect(emit).toHaveBeenCalledWith('mcp-server-person-blocked', {
			serverId: server.id,
			userId: roleUsers['project:editor'].id,
			blockedUserId: tom.id,
			source: 'ui',
		});
	});

	it('keeps one block and sends one event when the person is already blocked', async () => {
		await ownerAgent.post(`${serverPath()}/blocks`).send({ userId: tom.id }).expect(200);
		await ownerAgent.post(`${serverPath()}/blocks`).send({ userId: tom.id }).expect(200);

		expect(await blockRows()).toHaveLength(1);
		const blockEvents = emit.mock.calls.filter(([name]) => name === 'mcp-server-person-blocked');
		expect(blockEvents).toHaveLength(1);
	});

	it('answers 404 for an unknown person', async () => {
		await ownerAgent
			.post(`${serverPath()}/blocks`)
			.send({ userId: '0195b6e0-0000-7000-8000-000000000000' })
			.expect(404);
	});

	it.each([
		['project:admin', 200],
		['project:editor', 200],
		['project:viewer', 403],
		['project:chatUser', 403],
	] as const)('answers %s with %i', async (role, status) => {
		await agentFor(role).post(`${serverPath()}/blocks`).send({ userId: tom.id }).expect(status);
	});
});

describe('DELETE /projects/:projectId/mcp-servers/:serverId/blocks/:userId', () => {
	it('restores access: deletes the block, keeps the connections, and sends the event', async () => {
		await addConnection(tom, CURSOR, 'Cursor', new Date(), new Date());
		await ownerAgent.post(`${serverPath()}/blocks`).send({ userId: tom.id }).expect(200);

		await agentFor('project:admin').delete(`${serverPath()}/blocks/${tom.id}`).expect(200);

		expect(await blockRows()).toEqual([]);
		expect(await connectionRows()).toHaveLength(1);
		expect(emit).toHaveBeenCalledWith('mcp-server-access-restored', {
			serverId: server.id,
			userId: roleUsers['project:admin'].id,
			restoredUserId: tom.id,
			source: 'ui',
		});
	});

	it('answers 404 when the person is not blocked', async () => {
		await ownerAgent.delete(`${serverPath()}/blocks/${tom.id}`).expect(404);
	});

	it('deletes a refresh token that a refresh wrote during the block, so the person signs in again', async () => {
		await ownerAgent.post(`${serverPath()}/blocks`).send({ userId: tom.id }).expect(200);
		await addRefreshToken(tom, resourceUrl(server.slug), 'tom-during-block');
		await addRefreshToken(tom, resourceUrl(server.slug), 'tom-cursor-during-block', CURSOR);
		await addRefreshToken(maya, resourceUrl(server.slug), 'maya-this-server');

		await ownerAgent.delete(`${serverPath()}/blocks/${tom.id}`).expect(200);

		expect(await refreshTokens()).toEqual(['maya-this-server']);
	});

	it.each([
		['project:admin', 200],
		['project:editor', 200],
		['project:viewer', 403],
		['project:chatUser', 403],
	] as const)('answers %s with %i', async (role, status) => {
		await ownerAgent.post(`${serverPath()}/blocks`).send({ userId: tom.id }).expect(200);

		await agentFor(role).delete(`${serverPath()}/blocks/${tom.id}`).expect(status);
	});
});

describe('DELETE /projects/:projectId/mcp-servers/:serverId/connections/:userId', () => {
	it('removes a blocked person: deletes their connections and the block, with no event', async () => {
		await addConnection(tom, CURSOR, 'Cursor', new Date(), new Date());
		await addConnection(tom, CLAUDE_CODE, 'Claude Code', new Date(), new Date());
		await addConnection(maya, CLAUDE_CODE, 'Claude Code', new Date(), new Date());
		await ownerAgent.post(`${serverPath()}/blocks`).send({ userId: tom.id }).expect(200);
		emit.mockClear();

		await agentFor('project:editor').delete(`${serverPath()}/connections/${tom.id}`).expect(200);

		expect(await blockRows()).toEqual([]);
		expect(await connectionRows()).toEqual([expect.objectContaining({ userId: maya.id })]);
		expect(emit.mock.calls.filter(([name]) => name !== 'internal-api-invoked')).toEqual([]);
	});

	it('deletes a refresh token that a refresh wrote during the block, so the person signs in again', async () => {
		await ownerAgent.post(`${serverPath()}/blocks`).send({ userId: tom.id }).expect(200);
		await addRefreshToken(tom, resourceUrl(server.slug), 'tom-during-block');
		await addRefreshToken(tom, resourceUrl(server.slug), 'tom-cursor-during-block', CURSOR);
		await addRefreshToken(maya, resourceUrl(server.slug), 'maya-this-server');

		await ownerAgent.delete(`${serverPath()}/connections/${tom.id}`).expect(200);

		expect(await refreshTokens()).toEqual(['maya-this-server']);
	});

	it('refuses to remove a person who is not blocked', async () => {
		await addConnection(maya, CLAUDE_CODE, 'Claude Code', new Date(), new Date());

		await ownerAgent.delete(`${serverPath()}/connections/${maya.id}`).expect(400);

		expect(await connectionRows()).toHaveLength(1);
	});

	it.each([
		['project:admin', 200],
		['project:editor', 200],
		['project:viewer', 403],
		['project:chatUser', 403],
	] as const)('answers %s with %i', async (role, status) => {
		await ownerAgent.post(`${serverPath()}/blocks`).send({ userId: tom.id }).expect(200);

		await agentFor(role).delete(`${serverPath()}/connections/${tom.id}`).expect(status);
	});
});

describe('DELETE /projects/:projectId/mcp-servers/:serverId', () => {
	it('deletes the refresh tokens of the server at once', async () => {
		const other = await createServer('other-desk');
		await addRefreshToken(tom, resourceUrl(server.slug), 'tom-this-server');
		await addRefreshToken(tom, resourceUrl(server.slug), 'tom-cursor-this-server', CURSOR);
		await addRefreshToken(maya, resourceUrl(server.slug), 'maya-this-server');
		await addRefreshToken(maya, resourceUrl(other.slug), 'maya-other-server');

		await ownerAgent.delete(serverPath()).expect(200);

		expect(await refreshTokens()).toEqual(['maya-other-server']);
	});
});

describe('a failed refresh token delete', () => {
	const eventsNamed = (name: string) => emit.mock.calls.filter(([event]) => event === name);
	const failTokenDelete = (method: 'deleteForPerson' | 'deleteForResource') =>
		vi.spyOn(Container.get(RefreshTokenPort), method).mockRejectedValueOnce(new Error('db down'));

	it('still sends the block event once, and a retry sends no second one', async () => {
		failTokenDelete('deleteForPerson');

		await ownerAgent.post(`${serverPath()}/blocks`).send({ userId: tom.id }).expect(500);
		await ownerAgent.post(`${serverPath()}/blocks`).send({ userId: tom.id }).expect(200);

		expect(eventsNamed('mcp-server-person-blocked')).toHaveLength(1);
	});

	it('keeps the block, so a retry of the restore works and sends one event', async () => {
		await ownerAgent.post(`${serverPath()}/blocks`).send({ userId: tom.id }).expect(200);
		failTokenDelete('deleteForPerson');

		await ownerAgent.delete(`${serverPath()}/blocks/${tom.id}`).expect(500);
		expect(await blockRows()).toHaveLength(1);
		await ownerAgent.delete(`${serverPath()}/blocks/${tom.id}`).expect(200);

		expect(await blockRows()).toHaveLength(0);
		expect(eventsNamed('mcp-server-access-restored')).toHaveLength(1);
	});

	it('keeps the server, so a retry of the delete works and sends one event', async () => {
		failTokenDelete('deleteForResource');

		await ownerAgent.delete(serverPath()).expect(500);
		await ownerAgent.get(serverPath()).expect(200);
		await ownerAgent.delete(serverPath()).expect(200);

		expect(eventsNamed('mcp-server-deleted')).toHaveLength(1);
	});
});

describe('the guards of the access routes', () => {
	// Each route as [method, path suffix, body], for one server id.
	const routes = (userId: string) =>
		[
			['get', '/connections', undefined],
			['patch', '/settings', { previewAccess: 'members' }],
			['post', '/blocks', { userId }],
			['delete', `/blocks/${userId}`, undefined],
			['delete', `/connections/${userId}`, undefined],
		] as const;

	async function call(
		method: 'get' | 'patch' | 'post' | 'delete',
		path: string,
		body: object | undefined,
	): Promise<number> {
		const request = ownerAgent[method](path);
		const response = body ? await request.send(body) : await request;
		return response.statusCode;
	}

	async function expectAllNotFound(serverId: string, userId = tom.id) {
		for (const [method, suffix, body] of routes(userId)) {
			expect(await call(method, `${serverPath(serverId)}${suffix}`, body)).toBe(404);
		}
	}

	it('answers 404 on the write routes when the flag is off, with no row change', async () => {
		await ownerAgent.post(`${serverPath()}/blocks`).send({ userId: tom.id }).expect(200);
		setFlag(false);

		await ownerAgent
			.patch(`${serverPath()}/settings`)
			.send({ previewAccess: 'members' })
			.expect(404);
		await ownerAgent.post(`${serverPath()}/blocks`).send({ userId: maya.id }).expect(404);
		await ownerAgent.delete(`${serverPath()}/blocks/${tom.id}`).expect(404);
		await ownerAgent.delete(`${serverPath()}/connections/${tom.id}`).expect(404);

		expect(await blockRows()).toEqual([
			expect.objectContaining({ serverId: server.id, userId: tom.id }),
		]);
	});

	it('answers 404 for a server id that is not a UUID', async () => {
		await expectAllNotFound('not-a-uuid');

		expect(await blockRows()).toEqual([]);
	});

	it('answers 404 for a user id that is not a UUID', async () => {
		await ownerAgent.delete(`${serverPath()}/blocks/not-a-uuid`).expect(404);
		await ownerAgent.delete(`${serverPath()}/connections/not-a-uuid`).expect(404);
	});

	it('answers 404 for a server of another project, with no row change', async () => {
		const billing = await createTeamProject('Billing', owner);
		const elsewhere = (
			await ownerAgent
				.post(`/projects/${billing.id}/mcp-servers`)
				.send({ name: 'Billing desk', slug: 'billing-desk' })
				.expect(200)
		).body.data as { id: string; slug: string };
		await addConnection(tom, CURSOR, 'Cursor', new Date(), new Date(), elsewhere.id);
		await addRefreshToken(tom, resourceUrl(elsewhere.slug), 'tom-billing-desk');

		await expectAllNotFound(elsewhere.id);

		expect(await blockRows()).toEqual([]);
		expect(await connectionRows()).toHaveLength(1);
		expect(await refreshTokens()).toEqual(['tom-billing-desk']);
	});

	it('keeps the test connections of a server of another project when access goes back to editors', async () => {
		const billing = await createTeamProject('Billing', owner);
		const elsewhere = (
			await ownerAgent
				.post(`/projects/${billing.id}/mcp-servers`)
				.send({ name: 'Billing desk', slug: 'billing-desk' })
				.expect(200)
		).body.data as { id: string };
		await createMcpServerConnection({
			serverId: elsewhere.id,
			userId: tom.id,
			oauthClientId: CURSOR,
			clientName: 'Cursor',
			target: 'preview',
		});

		await ownerAgent
			.patch(`${serverPath(elsewhere.id)}/settings`)
			.send({ previewAccess: 'editors' })
			.expect(404);

		expect(await connectionRows()).toEqual([
			expect.objectContaining({ serverId: elsewhere.id, userId: tom.id, target: 'preview' }),
		]);
	});

	it('answers 404 for a deleted server, with no row change', async () => {
		const deleted = await createServer('old-desk');
		await ownerAgent.delete(serverPath(deleted.id)).expect(200);
		await addRefreshToken(tom, resourceUrl(server.slug), 'tom-support-desk');

		await expectAllNotFound(deleted.id);

		expect(await blockRows()).toEqual([]);
		expect(await refreshTokens()).toEqual(['tom-support-desk']);
	});
});
