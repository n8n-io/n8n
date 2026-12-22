import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CUSTOM_MCP_SERVERS_FLAG, CUSTOM_MCP_SERVERS_FLAG_VARIANT } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import {
	CacheService,
	EventService,
	PostHogClient,
	UrlService,
	type OAuthDiscoveryClient,
} from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	testDb,
} from '@n8n/backend-test-utils';
import { ProtectedResourceRegistry } from '@n8n/backend-services/auth';
import { AgentToolPort, OAuthClientNamePort } from '@n8n/backend-module-mcp-servers';
import {
	clearMcpServerTables,
	createMcpServer,
	createMcpServerBlock,
	createMcpServerTool,
	findMcpServerConnection,
	findMcpServerToolCalls,
} from '@n8n/backend-module-mcp-servers/testing';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { LocalAuthorizationServer } from '@n8n/inbound-auth';
import type { AssignableProjectRole } from '@n8n/permissions';
import { DataSource } from '@n8n/typeorm';
import type { INode, IRun } from 'n8n-workflow';
import type { AddressInfo } from 'node:net';
import { v7 as uuidv7 } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { ActiveExecutions } from '@/active-executions';
import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { OAuthTokenService } from '@/modules/oauth-server/oauth-token.service';
import { WorkflowRunner } from '@/workflow-runner';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createMember, createUser } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

/**
 * The test URL (`/mcp-servers/<slug>/preview`) serves the draft of a server. A real MCP client (the
 * official SDK, streamable HTTP) connects with a real token of the n8n sign-in. Only the start of a
 * workflow run and the agent run are spies.
 */
const testServer = setupTestServer({
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'mcp', 'mcp-servers'],
	endpointGroups: ['mcp', 'jwks', 'mcp-servers'],
});

const CLIENT_ID = 'claude-code-client';

/** A draft trigger with one input. The workflow has no published version. */
const DRAFT_TRIGGER: INode = {
	id: 'trigger',
	name: 'Start',
	type: 'n8n-nodes-base.executeWorkflowTrigger',
	typeVersion: 1.1,
	position: [0, 0],
	parameters: {
		inputSource: 'workflowInputs',
		workflowInputs: { values: [{ name: 'campaign', type: 'string' }] },
	},
};

let editor: User;
let viewer: User;
/** A project member who can connect and run workflows, but cannot edit the server. */
let runner: User;
let runnerRole: string;
let project: Project;
let slug: string;
let serverId: string;
let draftWorkflowId: string;

const baseUrl = () => Container.get(UrlService).getInstanceBaseUrl();
/** The resource URL, which is also the token audience. */
const productionUrl = (serverSlug = slug) => `${baseUrl()}/mcp-servers/${serverSlug}`;
const testUrl = (serverSlug = slug) => `${productionUrl(serverSlug)}/preview`;

/** The URL that the client sends requests to: the test server, with the path of `resource`. */
function requestUrl(resource: string) {
	const { port } = testServer.httpServer.address() as AddressInfo;
	return new URL(`http://127.0.0.1:${port}${new URL(resource).pathname}`);
}

async function tokenFor(user: User, resource: string) {
	const tokens = Container.get(OAuthTokenService);
	const pair = tokens.generateTokenPair(user.id, CLIENT_ID, resource, []);
	await tokens.saveTokenPair(
		pair.accessToken,
		pair.refreshToken,
		CLIENT_ID,
		user.id,
		[],
		pair.audience,
	);
	return pair.accessToken;
}

async function connect(user: User, resource = testUrl()) {
	const client = new Client({ name: 'preview-test', version: '1.0.0' });
	const transport = new StreamableHTTPClientTransport(requestUrl(resource), {
		requestInit: { headers: { Authorization: `Bearer ${await tokenFor(user, resource)}` } },
	});
	await client.connect(transport);
	return client;
}

/** A `tools/list` request with the token of `tokenResource`, sent to `resource`. */
async function listToolsRequest(resource: string, token: string) {
	return await testServer.restlessAgent
		.post(new URL(resource).pathname)
		.set('Accept', 'application/json, text/event-stream')
		.set('Authorization', `Bearer ${token}`)
		.send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
}

function setFlag(on: boolean) {
	const postHog = Container.get(PostHogClient);
	vi.mocked(postHog.getFeatureFlagForInstance).mockResolvedValue(on ? 'test' : undefined);
	vi.mocked(postHog.getFeatureFlags).mockResolvedValue(
		on ? { [CUSTOM_MCP_SERVERS_FLAG]: CUSTOM_MCP_SERVERS_FLAG_VARIANT } : {},
	);
}

beforeAll(async () => {
	await Container.get(CacheService).init();
	editor = await createMember();
	viewer = await createMember();
	runner = await createMember();
	runnerRole = (await createCustomRoleWithScopeSlugs(['mcpServer:connect', 'workflow:execute']))
		.slug;
	await Container.get(DataSource)
		.getRepository(OAuthClient)
		.save({
			id: CLIENT_ID,
			name: 'Claude Code',
			redirectUris: ['https://example.com/callback'],
			grantTypes: ['authorization_code'],
			tokenEndpointAuthMethod: 'none',
		});

	// Discovery normally runs as a system task: run it once here, in process, never over HTTP.
	const offline = mock<OAuthDiscoveryClient>();
	const refused = new Error('discovery must not go over HTTP');
	offline.fetchOpenIdConfiguration.mockRejectedValue(refused);
	offline.fetchOAuth2ServerMetadata.mockRejectedValue(refused);
	offline.fetchJwks.mockRejectedValue(refused);
	await new TrustedSourceDiscoveryService(
		Container.get(Logger),
		Container.get(TrustedSourceDbStore),
		offline,
		Container.get(LocalAuthorizationServer),
		Container.get(EventService),
	).refresh('n8n-internal');
	await Container.get(CacheService).reset();
});

beforeEach(async () => {
	await clearMcpServerTables();
	await testDb.truncate(['WorkflowEntity', 'SharedWorkflow', 'RefreshToken', 'UserConsent']);
	project = await createTeamProject('Marketing');
	await linkUserToProject(editor, project, 'project:editor');
	await linkUserToProject(viewer, project, 'project:viewer');
	await linkUserToProject(runner, project, runnerRole as AssignableProjectRole);
	setFlag(true);

	// A server that was never published: only the test URL serves it.
	slug = `marketing-tools-${uuidv7().slice(-8)}`;
	const server = await createMcpServer({
		projectId: project.id,
		name: 'Marketing tools',
		slug,
		description: 'Campaign helpers.',
		published: false,
	});
	serverId = server.id;
	const workflow = await createWorkflow(
		{ name: 'Draft campaign', nodes: [DRAFT_TRIGGER], connections: {} },
		project,
	);
	draftWorkflowId = workflow.id;
	await createMcpServerTool({
		serverId,
		kind: 'workflow',
		targetId: workflow.id,
		toolName: 'plan_campaign',
		description: 'Plans a campaign.',
		position: 0,
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('Test URL of a custom MCP server', () => {
	it('serves the draft at the test URL while the production URL answers 404 before the first publish', async () => {
		const token = await tokenFor(editor, productionUrl());
		const production = await listToolsRequest(productionUrl(), token);
		expect(production.statusCode).toBe(404);

		const client = await connect(editor);
		const { tools } = await client.listTools();

		expect(client.getInstructions()).toBe('Campaign helpers.');
		// The input schema comes from the draft trigger of a workflow that is not published.
		expect(tools).toEqual([
			expect.objectContaining({
				name: 'plan_campaign',
				inputSchema: expect.objectContaining({
					properties: { campaign: { description: 'campaign', type: ['string', 'null'] } },
				}),
			}),
		]);
		await client.close();
	});

	it('runs a workflow that is not published as a manual run of the person, and logs a preview call', async () => {
		const activeExecutions = Container.get(ActiveExecutions);
		vi.spyOn(activeExecutions, 'has').mockImplementation((id) => id === 'exec-preview-1');
		const finishedRun = {
			status: 'success',
			data: {
				resultData: {
					runData: { Start: [{ data: { main: [[{ json: { planned: true } }]] } }] },
					lastNodeExecuted: 'Start',
				},
			},
		} as unknown as IRun;
		vi.spyOn(activeExecutions, 'getPostExecutePromise').mockResolvedValue(finishedRun);
		const workflowRun = vi
			.spyOn(Container.get(WorkflowRunner), 'run')
			.mockResolvedValue('exec-preview-1');
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const client = await connect(editor);

		const result = await client.callTool({
			name: 'plan_campaign',
			arguments: { campaign: 'Launch' },
		});

		expect(result).toEqual({ content: [{ type: 'text', text: '[{"planned":true}]' }] });
		const [runData] = workflowRun.mock.calls[0];
		expect(runData).toMatchObject({
			executionMode: 'manual',
			userId: editor.id,
			projectId: project.id,
			workflowData: expect.objectContaining({ id: draftWorkflowId }),
		});
		const connection = await findMcpServerConnection({
			serverId,
			userId: editor.id,
			oauthClientId: CLIENT_ID,
			target: 'preview',
		});
		expect(connection).toEqual(expect.objectContaining({ target: 'preview' }));
		const [call] = await findMcpServerToolCalls(serverId);
		expect(call).toEqual(
			expect.objectContaining({ toolName: 'plan_campaign', isPreview: true, status: 'success' }),
		);
		expect(call.versionId).toEqual(expect.any(String));
		expect(emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({ isPreview: true, versionNumber: null, status: 'success' }),
		);
		expect(emit).toHaveBeenCalledWith(
			'mcp-server-connected',
			expect.objectContaining({ serverId, userId: editor.id, target: 'preview' }),
		);
		await client.close();
	});

	it('calls the draft of an agent tool', async () => {
		const agentId = uuidv7();
		await createMcpServerTool({
			serverId,
			kind: 'agent',
			targetId: agentId,
			toolName: 'write_copy',
			position: 1,
		});
		const run = vi.spyOn(Container.get(AgentToolPort), 'run').mockResolvedValue({
			status: 'success',
			text: 'Draft copy.',
			sessionId: 'session-1',
			finished: Promise.resolve(),
		});
		const client = await connect(editor);

		const result = await client.callTool({ name: 'write_copy', arguments: { message: 'Hi' } });

		expect(result).toEqual({
			content: [{ type: 'text', text: '{"response":"Draft copy.","sessionId":"session-1"}' }],
		});
		expect(run).toHaveBeenCalledWith(
			project.id,
			agentId,
			{ message: 'Hi', sessionId: undefined },
			{ serverId, userId: editor.id },
			expect.objectContaining({ draft: true }),
		);
		await client.close();
	});

	it('refuses a person without the update scope with 403', async () => {
		const response = await listToolsRequest(testUrl(), await tokenFor(viewer, testUrl()));

		expect(response.statusCode).toBe(403);
		expect(response.headers['www-authenticate']).toMatch(/insufficient_scope/);
	});

	it('explains whether a member needs connect permission or access to the test URL', async () => {
		const role = await createCustomRoleWithScopeSlugs(['mcpServer:read']);
		const reader = await createMember();
		await linkUserToProject(reader, project, role.slug as AssignableProjectRole);
		const resource = await Container.get(ProtectedResourceRegistry).getByResourceUrl(testUrl());
		if (!resource) throw new Error('The server has no test URL');

		expect(await resource.describeRefusal?.(viewer)).toMatchObject({ reason: 'no_preview_access' });
		expect(await resource.describeRefusal?.(reader)).toMatchObject({ reason: 'no_connect_scope' });
	});

	it('refuses a global update grant without the connect scope and without a project role', async () => {
		const manageRole = await createCustomRoleWithScopeSlugs(['mcpServer:update'], {
			roleType: 'global',
		});
		const manager = await createUser({ role: manageRole });

		const response = await listToolsRequest(testUrl(), await tokenFor(manager, testUrl()));

		expect(response.statusCode).toBe(403);
	});

	it('refuses a blocked editor on the test URL', async () => {
		await createMcpServerBlock({ serverId, userId: editor.id });

		const response = await listToolsRequest(testUrl(), await tokenFor(editor, testUrl()));

		expect(response.statusCode).toBe(403);
	});

	it('refuses a viewer who cannot run workflows when project members can use the test URL', async () => {
		const path = `/projects/${project.id}/mcp-servers/${serverId}`;
		await testServer
			.authAgentFor(editor)
			.patch(`${path}/settings`)
			.send({ previewAccess: 'members' })
			.expect(200);
		const resource = await Container.get(ProtectedResourceRegistry).getByResourceUrl(testUrl());
		if (!resource) throw new Error('The server has no test URL');

		const response = await listToolsRequest(testUrl(), await tokenFor(viewer, testUrl()));

		expect(response.statusCode).toBe(403);
		expect(await resource.describeRefusal?.(viewer)).toMatchObject({ reason: 'no_preview_access' });
	});

	it('applies changes to test URL access to a connected member without a publish', async () => {
		const path = `/projects/${project.id}/mcp-servers/${serverId}`;
		const agent = testServer.authAgentFor(editor);
		const before = await agent.get(path).expect(200);
		await agent.patch(`${path}/settings`).send({ previewAccess: 'members' }).expect(200);

		const client = await connect(runner);
		expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['plan_campaign']);
		await agent.patch(`${path}/settings`).send({ previewAccess: 'editors' }).expect(200);
		await expect(client.listTools()).rejects.toMatchObject({ code: 403 });
		await client.close();
		const after = await agent.get(path).expect(200);
		expect(after.body.data.draftVersionId).toBe(before.body.data.draftVersionId);
	});

	it('does not add a member when access changes during the first test request', async () => {
		const path = `/projects/${project.id}/mcp-servers/${serverId}`;
		const agent = testServer.authAgentFor(editor);
		await agent.patch(`${path}/settings`).send({ previewAccess: 'members' }).expect(200);
		// The client name lookup runs after admission and before the first connection write.
		vi.spyOn(Container.get(OAuthClientNamePort), 'getName').mockImplementationOnce(async () => {
			await agent.patch(`${path}/settings`).send({ previewAccess: 'editors' }).expect(200);
			return 'Claude Code';
		});

		const response = await listToolsRequest(testUrl(), await tokenFor(runner, testUrl()));

		expect(response.statusCode).toBe(200);
		const { body } = await agent.get(`${path}/connections`).expect(200);
		expect(body.data).toMatchObject({ previewAccess: 'editors', connections: [] });
	});

	it('shows both connections for the same client and blocks both URLs at once', async () => {
		const published = await createMcpServer({
			projectId: project.id,
			name: 'Published tools',
			slug: `published-${uuidv7().slice(-8)}`,
		});
		const path = `/projects/${project.id}/mcp-servers/${published.id}`;
		const agent = testServer.authAgentFor(editor);
		await agent.patch(`${path}/settings`).send({ previewAccess: 'members' }).expect(200);
		const production = await connect(runner, productionUrl(published.slug));
		const preview = await connect(runner, testUrl(published.slug));
		await production.listTools();
		await preview.listTools();

		const { body } = await agent.get(`${path}/connections`).expect(200);
		expect(body.data.previewAccess).toBe('members');
		expect(body.data.connections).toHaveLength(2);
		expect(body.data.connections).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ userId: runner.id, target: 'preview' }),
				expect.objectContaining({ userId: runner.id, target: 'published' }),
			]),
		);

		await agent.post(`${path}/blocks`).send({ userId: runner.id }).expect(200);
		await expect(preview.listTools()).rejects.toMatchObject({ code: 403 });
		await expect(production.listTools()).rejects.toMatchObject({ code: 403 });
		await preview.close();
		await production.close();
	});

	it('refuses a token of one URL on the other URL', async () => {
		const published = await createMcpServer({
			projectId: project.id,
			name: 'Published tools',
			slug: `published-${uuidv7().slice(-8)}`,
		});

		const productionToken = await tokenFor(editor, productionUrl(published.slug));
		const testToken = await tokenFor(editor, testUrl(published.slug));

		expect(
			(await listToolsRequest(productionUrl(published.slug), productionToken)).statusCode,
		).toBe(200);
		expect((await listToolsRequest(testUrl(published.slug), testToken)).statusCode).toBe(200);
		expect((await listToolsRequest(testUrl(published.slug), productionToken)).statusCode).toBe(401);
		expect((await listToolsRequest(productionUrl(published.slug), testToken)).statusCode).toBe(401);
	});

	it('moves the test URL at once after a URL change in the draft', async () => {
		const server = await testServer
			.authAgentFor(editor)
			.get(`/projects/${project.id}/mcp-servers/${serverId}`)
			.expect(200);
		const newSlug = `campaigns-${uuidv7().slice(-8)}`;

		await testServer
			.authAgentFor(editor)
			.patch(`/projects/${project.id}/mcp-servers/${serverId}`)
			.send({ slug: newSlug, draftVersionId: server.body.data.draftVersionId })
			.expect(200);

		const old = await listToolsRequest(testUrl(), await tokenFor(editor, testUrl()));
		expect(old.statusCode).toBe(404);
		const client = await connect(editor, testUrl(newSlug));
		expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['plan_campaign']);
		await client.close();
	});

	it('serves the resource metadata of the test URL with the test URL as the resource', async () => {
		const response = await testServer.restlessAgent
			.get(`/.well-known/oauth-protected-resource/mcp-servers/${slug}/preview`)
			.expect(200);

		expect(response.body.resource).toBe(testUrl());
	});

	it('returns the publish state and the published slug in the server read', async () => {
		const response = await testServer
			.authAgentFor(editor)
			.get(`/projects/${project.id}/mcp-servers/${serverId}`)
			.expect(200);

		expect(response.body.data).toMatchObject({
			slug,
			publishedSlug: null,
			publishState: {
				status: 'unpublished',
				hasPendingChanges: true,
				publishedVersionNumber: null,
			},
		});
	});
});
