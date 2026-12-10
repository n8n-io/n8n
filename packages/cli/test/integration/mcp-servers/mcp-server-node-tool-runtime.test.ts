import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Logger } from '@n8n/backend-common';
import {
	CacheService,
	EventService,
	PostHogClient,
	UrlService,
	type OAuthDiscoveryClient,
} from '@n8n/backend-services';
import { createTeamProject, linkUserToProject } from '@n8n/backend-test-utils';
import { NodeToolPort } from '@n8n/backend-module-mcp-servers';
import {
	clearMcpServerTables,
	createMcpServer,
	createMcpServerTool,
	findMcpServerToolCalls,
} from '@n8n/backend-module-mcp-servers/testing';
import type { McpServerNodeTool } from '@n8n/api-types';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { LocalAuthorizationServer } from '@n8n/inbound-auth';
import { DataSource } from '@n8n/typeorm';
import {
	NodeConnectionTypes,
	NodeOperationError,
	type IExecuteFunctions,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';
import type { AddressInfo } from 'node:net';
import { v7 as uuidv7 } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { OAuthTokenService } from '@/modules/oauth-server/oauth-token.service';
import { createMember } from '@test-integration/db/users';
import { initNodeTypes, setupTestServer } from '@test-integration/utils';
import { mcpEndpoints } from '@test-integration/endpoint-groups/mcp';
import { jwksEndpoints } from '@test-integration/endpoint-groups/jwks';
import { mcpServersEndpoints } from '@test-integration/endpoint-groups/mcp-servers';

class GreetTool implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Greet',
		name: 'greet',
		group: ['transform'],
		version: 1,
		description: 'Greets a person',
		defaults: { name: 'Greet' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [{ name: 'greetApi', required: false }],
		properties: [{ displayName: 'Name', name: 'name', type: 'string', default: '' }],
	};

	async execute(this: IExecuteFunctions) {
		return [[{ json: { greeting: `Hello, ${this.getNodeParameter('name', 0) as string}!` } }]];
	}
}

class GreetingServiceTool implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Greeting Service',
		name: 'greetingService',
		group: ['transform'],
		version: 1,
		description: 'Calls the greeting service',
		defaults: { name: 'Greeting Service' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		properties: [],
	};

	async execute(this: IExecuteFunctions): Promise<never> {
		throw new NodeOperationError(this.getNode(), 'The greeting service is down');
	}
}

const testServer = setupTestServer({
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'mcp', 'mcp-servers'],
	endpointGroups: [mcpEndpoints, jwksEndpoints, mcpServersEndpoints],
});

const CLIENT_ID = 'node-tool-client';

const GREET: McpServerNodeTool = {
	name: 'Greet a person',
	nodeType: 'n8n-nodes-base.greet',
	nodeTypeVersion: 1,
	nodeParameters: { name: "={{ $fromAI('name', 'The name of the person', 'string') }}" },
};

let member: User;
let project: Project;
let serverSlug: string;
let serverId: string;

const runtimeUrl = (slug: string) => {
	const { port } = testServer.httpServer.address() as AddressInfo;
	return new URL(`http://127.0.0.1:${port}/mcp-servers/${slug}`);
};

const resourceUrl = (slug: string) =>
	`${Container.get(UrlService).getInstanceBaseUrl()}/mcp-servers/${slug}`;

async function connect(user: User) {
	const tokens = Container.get(OAuthTokenService);
	const pair = tokens.generateTokenPair(user.id, CLIENT_ID, resourceUrl(serverSlug), []);
	await tokens.saveTokenPair(
		pair.accessToken,
		pair.refreshToken,
		CLIENT_ID,
		user.id,
		[],
		pair.audience,
	);
	const client = new Client({ name: 'node-tool-runtime-test', version: '1.0.0' });
	await client.connect(
		new StreamableHTTPClientTransport(runtimeUrl(serverSlug), {
			requestInit: { headers: { Authorization: `Bearer ${pair.accessToken}` } },
		}),
	);
	return client;
}

async function addNodeTool(toolName: string, node: McpServerNodeTool, position: number) {
	await createMcpServerTool({
		id: uuidv7(),
		serverId,
		kind: 'node',
		targetId: null,
		toolName,
		description: `Description of ${toolName}`,
		draftSource: 'defaults',
		toolData: { node },
		position,
	});
}

beforeAll(async () => {
	await initNodeTypes({
		'n8n-nodes-base.greet': { type: new GreetTool(), sourcePath: '' },
		'n8n-nodes-base.greetingService': { type: new GreetingServiceTool(), sourcePath: '' },
	});
	await Container.get(CacheService).init();
	member = await createMember();
	await Container.get(DataSource)
		.getRepository(OAuthClient)
		.save({
			id: CLIENT_ID,
			name: 'Claude Code',
			redirectUris: ['https://example.com/callback'],
			grantTypes: ['authorization_code'],
			tokenEndpointAuthMethod: 'none',
		});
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
	project = await createTeamProject('Support');
	await linkUserToProject(member, project, 'project:editor');
	vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockResolvedValue('test');
	serverSlug = `support-tools-${uuidv7().slice(-8)}`;
	serverId = (
		await createMcpServer({
			id: uuidv7(),
			projectId: project.id,
			name: 'Support tools',
			slug: serverSlug,
			description: '',
		})
	).id;
	await addNodeTool('greet_a_person', GREET, 0);
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('Custom MCP server runtime with a node tool', () => {
	it('lists the node tool with an input for each parameter that the model defines', async () => {
		const client = await connect(member);

		const { tools } = await client.listTools();

		expect(tools).toEqual([
			expect.objectContaining({
				name: 'greet_a_person',
				description: 'Description of greet_a_person',
				inputSchema: expect.objectContaining({
					type: 'object',
					properties: { name: { type: 'string', description: 'The name of the person' } },
					required: ['name'],
				}),
			}),
		]);
		await client.close();
	});

	it('runs the node with the input of the client and returns its items', async () => {
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const client = await connect(member);

		const result = await client.callTool({ name: 'greet_a_person', arguments: { name: 'Ada' } });

		expect(result).toEqual({
			content: [{ type: 'text', text: JSON.stringify([{ greeting: 'Hello, Ada!' }]) }],
		});
		expect(emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({ serverId, toolKind: 'node', status: 'success' }),
		);
		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({
				toolName: 'greet_a_person',
				toolKind: 'node',
				targetId: null,
				userId: member.id,
				clientName: 'Claude Code',
				status: 'success',
				executionId: null,
				errorMessage: null,
			}),
		]);
		await client.close();
	});

	it('refuses a call without a declared input, and gives the node only the declared inputs', async () => {
		await addNodeTool(
			'echo_input',
			{ ...GREET, nodeParameters: { name: "={{ $fromAI('name') + ($json.extra ?? '') }}" } },
			1,
		);
		const client = await connect(member);

		await expect(client.callTool({ name: 'greet_a_person', arguments: {} })).rejects.toThrow(
			/name/,
		);
		const result = await client.callTool({
			name: 'echo_input',
			arguments: { name: 'Ada', extra: ' and Mallory' },
		});

		expect(result).toEqual({
			content: [{ type: 'text', text: JSON.stringify([{ greeting: 'Hello, Ada!' }]) }],
		});
		await client.close();
	});

	it('gives the caller the error text of a node that fails', async () => {
		await addNodeTool(
			'call_greeting_service',
			{
				name: 'Call the greeting service',
				nodeType: 'n8n-nodes-base.greetingService',
				nodeTypeVersion: 1,
				nodeParameters: {},
			},
			1,
		);
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const client = await connect(member);

		const result = await client.callTool({ name: 'call_greeting_service', arguments: {} });

		expect(result).toEqual({
			isError: true,
			content: [{ type: 'text', text: 'Error: The greeting service is down' }],
		});
		expect(emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({ serverId, toolKind: 'node', status: 'error' }),
		);
		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({
				toolName: 'call_greeting_service',
				toolKind: 'node',
				status: 'error',
				executionId: null,
				errorMessage: 'Error: The greeting service is down',
			}),
		]);
		await client.close();
	});

	it('logs a node run that outlives the wait as unfinished', async () => {
		await addNodeTool(
			'call_greeting_service',
			{
				name: 'Call the greeting service',
				nodeType: 'n8n-nodes-base.greetingService',
				nodeTypeVersion: 1,
				nodeParameters: {},
			},
			1,
		);
		vi.spyOn(Container.get(NodeToolPort), 'run').mockResolvedValue({
			status: 'running',
			finished: Promise.resolve(),
		});
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const client = await connect(member);

		const result = await client.callTool({ name: 'call_greeting_service', arguments: {} });

		expect(result.isError).toBe(true);
		expect(emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({
				serverId,
				toolKind: 'node',
				status: 'unfinished',
				errorReason: 'still_running',
			}),
		);
		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({
				toolName: 'call_greeting_service',
				toolKind: 'node',
				targetId: null,
				status: 'unfinished',
				executionId: null,
			}),
		]);
		await client.close();
	});

	it('keeps a broken node tool in the list, and gives the reason on a call', async () => {
		await addNodeTool('removed_node', { ...GREET, nodeType: 'n8n-nodes-base.removed' }, 1);
		await addNodeTool(
			'lost_credential',
			{ ...GREET, credentials: { greetApi: { id: 'gone-credential', name: 'Gone' } } },
			2,
		);
		const client = await connect(member);

		const { tools } = await client.listTools();
		const removed = await client.callTool({ name: 'removed_node', arguments: { name: 'Ada' } });
		const lost = await client.callTool({ name: 'lost_credential', arguments: { name: 'Ada' } });

		expect(tools.map(({ name }) => name)).toEqual([
			'greet_a_person',
			'removed_node',
			'lost_credential',
		]);
		expect(removed).toEqual({
			isError: true,
			content: [
				{
					type: 'text',
					text: 'The node of this tool cannot run as a tool. Ask a builder of the server to fix it.',
				},
			],
		});
		expect(lost).toEqual({
			isError: true,
			content: [
				{
					type: 'text',
					text: 'The credential of this tool is not available. Ask a builder of the server to fix it.',
				},
			],
		});
		expect(await findMcpServerToolCalls(serverId)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					toolName: 'removed_node',
					toolKind: 'node',
					status: 'error',
					errorMessage:
						'The node of this tool cannot run as a tool. Ask a builder of the server to fix it.',
				}),
				expect.objectContaining({
					toolName: 'lost_credential',
					toolKind: 'node',
					status: 'error',
					errorMessage:
						'The credential of this tool is not available. Ask a builder of the server to fix it.',
				}),
			]),
		);
		await client.close();
	});
});
