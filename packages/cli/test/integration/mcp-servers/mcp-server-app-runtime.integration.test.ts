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
import { DataSource } from '@n8n/typeorm';
import type { AddressInfo } from 'node:net';
import { mock } from 'vitest-mock-extended';

import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { OAuthTokenService } from '@/modules/oauth-server/oauth-token.service';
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
let draftVersionId: string;
const base = () => `/projects/${project.id}/mcp-servers/${serverId}`;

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
});

beforeEach(async () => {
	await clearMcpServerTables();
	editor = await createMember();
	await linkUserToProject(editor, project, 'project:editor');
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
	await addTool('other', 'wf-2', 1);
	const app = {
		id: 'report',
		name: 'Sales report',
		html: '<h1>Sales report</h1>',
		entryToolIds: [toolId],
		appOnlyToolIds: [await addTool('refresh', 'wf-3', 2)],
		sharedToolIds: [],
		samples: { get_report: { data: [{ count: 2 }] } },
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
		expect(client.getServerCapabilities()).toMatchObject({
			resources: {},
			extensions: { 'io.modelcontextprotocol/ui': {} },
		});
		const uri = expect.stringMatching(/^ui:\/\/n8n-mcp\/[0-9a-f]{16}\/report\.html$/);
		const { tools } = await client.listTools();
		expect(tools).toMatchObject([
			{ name: 'get_report', _meta: { ui: { resourceUri: uri, visibility: ['model', 'app'] } } },
			{ name: 'other', _meta: { ui: { visibility: ['model'] } } },
			{ name: 'refresh', _meta: { ui: { visibility: ['app'] } } },
		]);
		const [resource] = (await client.listResources()).resources;
		expect(resource.uri).toBe(tools[0]._meta?.['ui/resourceUri']);
		expect((await client.readResource({ uri: resource.uri })).contents).toMatchObject([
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

it('requires sample data for the tool that opens a changed app', async () => {
	const agent = testServer.authAgentFor(editor);
	const detail = await agent.get(base()).expect(200);
	const [app] = detail.body.data.apps;
	const response = await agent
		.patch(base())
		.send({ draftVersionId, apps: [{ ...app, samples: {} }] })
		.expect(400);
	expect(response.body.message).toContain('get_report');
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

	it('requires an enabled server feature', async () => {
		vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockResolvedValue(undefined);
		await testServer.authAgentFor(editor).get(`${base()}/apps/sandbox`).expect(404);
	});
});
