import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CUSTOM_MCP_SERVERS_FLAG, CUSTOM_MCP_SERVERS_FLAG_VARIANT } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { WorkflowToolPort } from '@n8n/backend-module-mcp-servers';
import {
	clearMcpServerTables,
	createMcpServer,
	createMcpServerBlock,
	createMcpServerTool,
	findMcpServerToolCalls,
} from '@n8n/backend-module-mcp-servers/testing';
import {
	CacheService,
	EventService,
	PostHogClient,
	UrlService,
	type OAuthDiscoveryClient,
} from '@n8n/backend-services';
import { createTeamProject, linkUserToProject } from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { LocalAuthorizationServer } from '@n8n/inbound-auth';
import type { AssignableProjectRole } from '@n8n/permissions';
import { DataSource } from '@n8n/typeorm';
import type { AddressInfo } from 'node:net';
import { v7 as uuidv7 } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { OAuthTokenService } from '@/modules/oauth-server/oauth-token.service';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createMember } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

const testServer = setupTestServer({
	endpointGroups: ['mcp', 'jwks', 'mcp-servers'],
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'mcp', 'mcp-servers'],
});

const CLIENT_ID = 'app-client';
const PREVIEW_URL = '/mcp-servers/sales-tools/preview';

let project: Project;
let editor: User;
let serverId: string;
let toolId: string;
let otherToolId: string;
let draftVersionId: string;
const base = () => `/projects/${project.id}/mcp-servers/${serverId}`;
const preview = () => `${base()}/apps/preview-call`;
const request = () => ({ draftVersionId, appId: 'report', toolId, arguments: { month: 'May' } });

beforeAll(async () => {
	await Container.get(CacheService).init();
	await Container.get(DataSource)
		.getRepository(OAuthClient)
		.save({
			id: CLIENT_ID,
			name: 'App client',
			redirectUris: ['https://example.com/callback'],
			grantTypes: ['authorization_code'],
			tokenEndpointAuthMethod: 'none',
		});
	// Run discovery once without an external request.
	const offline = mock<OAuthDiscoveryClient>();
	const refused = new Error('Unexpected network request');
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
	project = await createTeamProject('Sales');
	editor = await createMember();
	await linkUserToProject(editor, project, 'project:editor');
});

beforeEach(async () => {
	await clearMcpServerTables();
	vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
		async (flag) =>
			flag === CUSTOM_MCP_SERVERS_FLAG ? CUSTOM_MCP_SERVERS_FLAG_VARIANT : undefined,
	);
	const server = await createMcpServer({
		projectId: project.id,
		name: 'Sales',
		slug: 'sales-tools',
		published: false,
	});
	serverId = server.id;
	const addTool = async (toolName: string, targetId: string, position: number) =>
		(await createMcpServerTool({ serverId, toolName, targetId, position })).key;
	toolId = await addTool('get_report', 'wf-1', 0);
	otherToolId = await addTool('other', 'wf-2', 1);
	const app = {
		id: 'report',
		name: 'Sales report',
		html: '<h1>Sales report</h1>',
		entryToolIds: [toolId],
		appOnlyToolIds: [await addTool('refresh', 'wf-3', 2)],
		sharedToolIds: [],
		samples: {},
	};
	const saved = await testServer
		.authAgentFor(editor)
		.patch(base())
		.send({ draftVersionId: server.draftVersionId, apps: [app] })
		.expect(200);
	draftVersionId = saved.body.data.draftVersionId;
});

it('serves a negotiated app through the Test URL and checks access again on a call', async () => {
	const tokens = Container.get(OAuthTokenService);
	const url = `${Container.get(UrlService).getInstanceBaseUrl()}${PREVIEW_URL}`;
	const pair = tokens.generateTokenPair(editor.id, CLIENT_ID, url, []);
	await tokens.saveTokenPair(
		pair.accessToken,
		pair.refreshToken,
		CLIENT_ID,
		editor.id,
		[],
		pair.audience,
	);
	const { port } = testServer.httpServer.address() as AddressInfo;
	const capabilities = {
		extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
	};
	const client = new Client({ name: 'app-test', version: '1.0.0' }, { capabilities });
	const endpoint = new URL(`http://127.0.0.1:${port}${PREVIEW_URL}`);
	const transport = new StreamableHTTPClientTransport(endpoint, {
		requestInit: { headers: { Authorization: `Bearer ${pair.accessToken}` } },
	});
	await client.connect(transport);
	try {
		const uri = `ui://n8n-mcp/${draftVersionId}/report.html`;
		expect(client.getServerCapabilities()).toMatchObject({
			resources: {},
			extensions: { 'io.modelcontextprotocol/ui': {} },
		});
		expect((await client.listTools()).tools).toMatchObject([
			{ name: 'get_report', _meta: { ui: { resourceUri: uri, visibility: ['model', 'app'] } } },
			{ name: 'other', _meta: { ui: { visibility: ['model'] } } },
			{ name: 'refresh', _meta: { ui: { visibility: ['app'] } } },
		]);
		expect((await client.readResource({ uri })).contents).toMatchObject([
			{
				uri,
				mimeType: 'text/html;profile=mcp-app',
				text: expect.stringContaining('<h1>Sales report</h1>'),
			},
		]);
		vi.spyOn(Container.get(WorkflowToolPort), 'run').mockResolvedValue({
			status: 'success',
			executionId: 'exec-2',
			output: [42],
			finished: Promise.resolve(),
		});
		expect(await client.callTool({ name: 'refresh' })).toMatchObject({
			structuredContent: { data: [42] },
		});
		await createMcpServerBlock({ serverId, userId: editor.id });
		await expect(client.callTool({ name: 'refresh' })).rejects.toMatchObject({ code: 403 });
	} finally {
		await client.close();
	}
});

it('requires removing the app link before deleting the tool it opens', async () => {
	const agent = testServer.authAgentFor(editor);
	await agent.delete(`${base()}/tools/${toolId}`).query({ draftVersionId }).expect(400);
	const detail = await agent.get(base()).expect(200);
	expect(detail.body.data.apps[0].entryToolIds).toEqual([toolId]);
	const review = await agent.get(`${base()}/changeset`).expect(200);
	expect(review.body.data.appChanges).toEqual([
		{
			id: 'report',
			name: 'Sales report',
			change: 'added',
			after: { entry: ['get_report'], shared: [], appOnly: ['refresh'] },
		},
	]);
});

describe('MCP app preview', () => {
	it('serves only the static, isolated preview host to server readers', async () => {
		const path = `${base()}/apps/sandbox`;
		await testServer.authlessAgent.get(path).expect(401);
		const response = await testServer.authAgentFor(editor).get(path).expect(200);
		expect(response.headers['content-security-policy']).toContain('sandbox allow-scripts;');
		expect(response.text).toContain('ui/notifications/sandbox-proxy-ready');
		expect(response.text).not.toContain('Sales report');
	});

	it('requires a session and an enabled server feature', async () => {
		await testServer.authlessAgent.post(preview()).send(request()).expect(401);
		vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockResolvedValue(undefined);
		await testServer.authAgentFor(editor).post(preview()).send(request()).expect(404);
	});

	it('refuses a blocked editor', async () => {
		await createMcpServerBlock({ serverId, userId: editor.id });
		await testServer.authAgentFor(editor).post(preview()).send(request()).expect(403);
	});

	it.each(['project:viewer', 'project:chatUser'] as const)('refuses %s', async (role) => {
		const member = await createMember();
		await linkUserToProject(member, project, role);
		await testServer.authAgentFor(member).post(preview()).send(request()).expect(403);
	});

	it.each([
		['mcpServer:connect', 'mcpServer:update'],
		['mcpServer:update', 'workflow:execute'],
		['mcpServer:connect', 'workflow:execute'],
	] as const)('refuses a role with only %s and %s', async (first, second) => {
		const role = await createCustomRoleWithScopeSlugs([first, second]);
		const member = await createMember();
		await linkUserToProject(member, project, role.slug as AssignableProjectRole);
		await testServer.authAgentFor(member).post(preview()).send(request()).expect(403);
	});

	it('refuses a stale draft and tools outside the selected app or project', async () => {
		const agent = testServer.authAgentFor(editor);
		await agent
			.post(preview())
			.send({ ...request(), draftVersionId: uuidv7() })
			.expect(409);
		await agent
			.post(preview())
			.send({ ...request(), toolId: otherToolId })
			.expect(404);
		await agent
			.post(preview())
			.send({ ...request(), appId: 'unlisted' })
			.expect(404);
		const other = await createTeamProject('Other');
		await linkUserToProject(editor, other, 'project:editor');
		await agent
			.post(`/projects/${other.id}/mcp-servers/${serverId}/apps/preview-call`)
			.send(request())
			.expect(404);
		expect(await findMcpServerToolCalls(serverId)).toEqual([]);
	});

	it('runs the saved draft as the editor and records a preview call', async () => {
		const run = vi.spyOn(Container.get(WorkflowToolPort), 'run').mockResolvedValue({
			status: 'success',
			executionId: 'exec-1',
			output: [{ count: 2 }],
			finished: Promise.resolve(),
		});
		const result = await testServer
			.authAgentFor(editor)
			.post(preview())
			.send(request())
			.expect(200);
		expect(result.body.data).toEqual({
			content: [{ type: 'text', text: '[{"count":2}]' }],
			structuredContent: { data: [{ count: 2 }] },
		});
		expect(run).toHaveBeenCalledWith(
			project.id,
			'wf-1',
			{ month: 'May' },
			expect.objectContaining({ draft: { userId: editor.id } }),
		);
		expect(await findMcpServerToolCalls(serverId)).toMatchObject([
			{ userId: editor.id, versionId: draftVersionId, isPreview: true, toolName: 'get_report' },
		]);
	});
});
