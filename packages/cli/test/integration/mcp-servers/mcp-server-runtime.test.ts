import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { CUSTOM_MCP_SERVERS_FLAG, CUSTOM_MCP_SERVERS_FLAG_VARIANT } from '@n8n/api-types';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Logger } from '@n8n/backend-common';
import {
	CacheService,
	EventService,
	PostHogClient,
	UrlService,
	type OAuthDiscoveryClient,
} from '@n8n/backend-services';
import {
	createActiveWorkflow,
	createTeamProject,
	linkUserToProject,
	testDb,
} from '@n8n/backend-test-utils';
import {
	AgentToolPort,
	McpServersConfig,
	OAuthClientNamePort,
	RefreshTokenPort,
	WorkflowToolPort,
	type WorkflowToolRunResult,
} from '@n8n/backend-module-mcp-servers';
import {
	clearMcpServerTables,
	createMcpServer,
	createMcpServerBlock,
	createMcpServerTool,
	findMcpServerConnection,
	findMcpServerConnections,
	findMcpServerToolCalls,
	findMcpServerTools,
	mcpServerRequestMetrics,
	mcpServerToolCallRepository,
	softDeleteMcpServer,
	updateMcpServerConnectionLastUsedAt,
} from '@n8n/backend-module-mcp-servers/testing';
import { User, type Project } from '@n8n/db';
import { ProtectedResourceRegistry } from '@n8n/backend-services/auth';
import { Container } from '@n8n/di';
import { LocalAuthorizationServer } from '@n8n/inbound-auth';
import { DataSource } from '@n8n/typeorm';
import type { INode, IRun } from 'n8n-workflow';
import type { AddressInfo } from 'node:net';
import { v7 as uuidv7 } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { ActiveExecutions } from '@/active-executions';
import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import { WorkflowRunner } from '@/workflow-runner';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { McpProtectedResource } from '@/modules/mcp/mcp-protected-resource';
import { AccessToken } from '@/modules/oauth-server/database/entities/oauth-access-token.entity';
import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { RefreshToken } from '@/modules/oauth-server/database/entities/oauth-refresh-token.entity';
import { UserConsentRepository } from '@/modules/oauth-server/database/repositories/oauth-user-consent.repository';
import { OAuthTokenService } from '@/modules/oauth-server/oauth-token.service';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createMember } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

/**
 * A real MCP client (the official SDK, streamable HTTP) connects to the runtime endpoint of a
 * custom server with a real token of the n8n sign-in. Only the workflow run is a spy, so that a
 * run can stay in flight for the busy case.
 */
const testServer = setupTestServer({
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'mcp', 'mcp-servers'],
	endpointGroups: ['mcp', 'jwks', 'mcp-servers'],
});

const CLIENT_ID = 'claude-code-client';
const SECOND_CLIENT_ID = 'cursor-client';

const TRIGGER: INode = {
	id: 'trigger',
	name: 'Start',
	type: 'n8n-nodes-base.executeWorkflowTrigger',
	typeVersion: 1.1,
	position: [0, 0],
	parameters: {
		inputSource: 'workflowInputs',
		workflowInputs: { values: [{ name: 'owner_email', type: 'string' }] },
	},
};

let member: User;
let viewer: User;
let outsider: User;
let project: Project;
let serverSlug: string;
let serverId: string;

const runtimeUrl = (slug: string) => {
	const { port } = testServer.httpServer.address() as AddressInfo;
	return new URL(`http://127.0.0.1:${port}/mcp-servers/${slug}`);
};

/** The resource URL of a server, which is also the token audience. */
const resourceUrl = (slug: string) =>
	`${Container.get(UrlService).getInstanceBaseUrl()}/mcp-servers/${slug}`;

/** An access token as the n8n sign-in issues it, for one resource. */
async function tokenFor(user: User, resource: string, clientId = CLIENT_ID) {
	const tokens = Container.get(OAuthTokenService);
	const pair = tokens.generateTokenPair(user.id, clientId, resource, []);
	await tokens.saveTokenPair(
		pair.accessToken,
		pair.refreshToken,
		clientId,
		user.id,
		[],
		pair.audience,
	);
	return pair.accessToken;
}

async function connect(token: string, slug = serverSlug, scheme = 'Bearer') {
	const client = new Client({ name: 'runtime-test', version: '1.0.0' });
	const transport = new StreamableHTTPClientTransport(runtimeUrl(slug), {
		requestInit: { headers: { Authorization: `${scheme} ${token}` } },
	});
	await client.connect(transport);
	return client;
}

async function createServer(slug: string, description: string) {
	return await createMcpServer({
		id: uuidv7(),
		projectId: project.id,
		name: 'Sales tools',
		slug,
		description,
	});
}

async function addTool(serverId: string, toolName: string, targetId: string, position: number) {
	await createMcpServerTool({
		id: uuidv7(),
		serverId,
		kind: 'workflow',
		targetId,
		toolName,
		description: `Description of ${toolName}`,
		draftSource: 'defaults',
		toolData: null,
		position,
	});
}

/** The runtime reads the flag for the instance, and the builder API for the user. */
function setFlag(on: boolean) {
	const postHog = Container.get(PostHogClient);
	vi.mocked(postHog.getFeatureFlagForInstance).mockResolvedValue(on ? 'test' : undefined);
	vi.mocked(postHog.getFeatureFlags).mockResolvedValue(
		on ? { [CUSTOM_MCP_SERVERS_FLAG]: CUSTOM_MCP_SERVERS_FLAG_VARIANT } : {},
	);
}

const post = (slug: string, token?: string) => {
	const request = testServer.restlessAgent
		.post(`/mcp-servers/${slug}`)
		.set('Accept', 'application/json, text/event-stream')
		.send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
	return token ? request.set('Authorization', `Bearer ${token}`) : request;
};

beforeAll(async () => {
	await Container.get(CacheService).init();
	member = await createMember();
	viewer = await createMember();
	outsider = await createMember();
	for (const [id, name] of [
		[CLIENT_ID, 'Claude Code'],
		[SECOND_CLIENT_ID, 'Cursor'],
	]) {
		await Container.get(DataSource)
			.getRepository(OAuthClient)
			.save({
				id,
				name,
				redirectUris: ['https://example.com/callback'],
				grantTypes: ['authorization_code'],
				tokenEndpointAuthMethod: 'none',
			});
	}

	// The module seeded the system source at init. Discovery normally runs as a system task: run
	// it once here, reading the local authorization server in process, never over HTTP.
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
	project = await createTeamProject('Sales');
	await linkUserToProject(member, project, 'project:editor');
	await linkUserToProject(viewer, project, 'project:viewer');
	setFlag(true);

	serverSlug = `sales-tools-${uuidv7().slice(-8)}`;
	const server = await createServer(serverSlug, 'Pipeline numbers for the sales team.');
	serverId = server.id;
	const workflow = await createActiveWorkflow(
		{ name: 'Pipeline summary', nodes: [TRIGGER], connections: {} },
		project,
	);
	await addTool(server.id, 'get_pipeline_summary', workflow.id, 0);
	await addTool(server.id, 'deleted_tool', uuidv7(), 1);
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('Custom MCP server runtime with a real MCP client', () => {
	it('gives the server description as the instructions on initialize', async () => {
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug)));

		expect(client.getInstructions()).toBe('Pipeline numbers for the sales team.');
		expect(client.getServerVersion()?.name).toBe('Sales tools');
		await client.close();
	});

	it('lists each tool with its name, description, and input schema, also a broken tool', async () => {
		const client = await connect(await tokenFor(viewer, resourceUrl(serverSlug)));

		const { tools } = await client.listTools();

		expect(tools).toEqual([
			expect.objectContaining({
				name: 'get_pipeline_summary',
				description: 'Description of get_pipeline_summary',
				inputSchema: expect.objectContaining({
					type: 'object',
					// Every input is optional, as the trigger has no "required" flag.
					properties: { owner_email: { description: 'owner_email', type: ['string', 'null'] } },
				}),
			}),
			expect.objectContaining({ name: 'deleted_tool' }),
		]);
		await client.close();
	});

	it('runs the tool through its port and returns the output as JSON text', async () => {
		const port = Container.get(WorkflowToolPort);
		const run = vi.spyOn(port, 'run').mockResolvedValue({
			status: 'success',
			executionId: '1',
			finished: Promise.resolve(),
			trigger: 'executeWorkflow',
			output: [{ stage: 'Proposal', deals: 4 }],
		});
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug)));

		const result = await client.callTool({
			name: 'get_pipeline_summary',
			arguments: { owner_email: 'maya@example.com' },
		});

		expect(result).toEqual({
			content: [{ type: 'text', text: '[{"stage":"Proposal","deals":4}]' }],
		});
		expect(run).toHaveBeenCalledWith(
			project.id,
			expect.any(String),
			{ owner_email: 'maya@example.com' },
			expect.objectContaining({ waitMs: expect.any(Number) }),
		);
		expect(emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({
				userId: member.id,
				clientName: 'Claude Code',
				toolKind: 'workflow',
				workflowTrigger: 'executeWorkflow',
				status: 'success',
			}),
		);
		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({
				serverId,
				toolName: 'get_pipeline_summary',
				toolKind: 'workflow',
				userId: member.id,
				oauthClientId: CLIENT_ID,
				clientName: 'Claude Code',
				status: 'success',
				executionId: '1',
				errorMessage: null,
			}),
		]);
		await client.close();
	});

	it('refuses a workflow tool call for a viewer without workflow:execute', async () => {
		const run = vi.spyOn(Container.get(WorkflowToolPort), 'run');
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const client = await connect(await tokenFor(viewer, resourceUrl(serverSlug)));

		const result = await client.callTool({
			name: 'get_pipeline_summary',
			arguments: { owner_email: 'maya@example.com' },
		});

		expect(run).not.toHaveBeenCalled();
		expect(result).toEqual({
			isError: true,
			content: [
				{
					type: 'text',
					text: 'You do not have permission to execute workflows in this project. Ask a project admin for workflow execute permission.',
				},
			],
		});
		expect(emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({
				userId: viewer.id,
				toolKind: 'workflow',
				status: 'error',
				errorReason: 'refused',
				refusalReason: 'not_authorized',
			}),
		);
		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({
				serverId,
				toolName: 'get_pipeline_summary',
				toolKind: 'workflow',
				userId: viewer.id,
				status: 'error',
				executionId: null,
				errorMessage: expect.stringContaining('permission to execute workflows'),
			}),
		]);
		await client.close();
	});

	it('allows a workflow tool call for a custom project role with mcpServer:connect and workflow:execute', async () => {
		const customRole = await createCustomRoleWithScopeSlugs(
			['mcpServer:connect', 'workflow:execute'],
			{ roleType: 'project' },
		);
		const executor = await createMember();
		await linkUserToProject(executor, project, customRole.slug);
		const run = vi.spyOn(Container.get(WorkflowToolPort), 'run').mockResolvedValue({
			status: 'success',
			executionId: '2',
			finished: Promise.resolve(),
			trigger: 'executeWorkflow',
			output: [{ ok: true }],
		});
		const client = await connect(await tokenFor(executor, resourceUrl(serverSlug)));

		const result = await client.callTool({
			name: 'get_pipeline_summary',
			arguments: { owner_email: 'maya@example.com' },
		});

		expect(run).toHaveBeenCalledOnce();
		expect(result).toEqual({
			content: [{ type: 'text', text: '[{"ok":true}]' }],
		});
		await client.close();
	});

	it('returns a general error result for a failed run, without the error text', async () => {
		vi.spyOn(Container.get(WorkflowToolPort), 'run').mockResolvedValue({
			status: 'error',
			executionId: '1',
			finished: Promise.resolve(),
			error: {
				message: 'connect ECONNREFUSED crm.internal:5432',
				nodeType: 'n8n-nodes-base.postgres',
			},
		});
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug)));

		const result = await client.callTool({ name: 'get_pipeline_summary', arguments: {} });

		expect(result).toEqual({
			isError: true,
			content: [
				{
					type: 'text',
					text: 'The workflow of this tool failed. A builder of the server can see the details in its executions.',
				},
			],
		});
		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({
				toolName: 'get_pipeline_summary',
				userId: member.id,
				status: 'error',
				executionId: '1',
				// Must store the safe generic error, never internal host/table details.
				errorMessage:
					'The workflow of this tool failed. A builder of the server can see the details in its executions.',
			}),
		]);
		await client.close();
	});

	it('returns the text of a Stop and Error node', async () => {
		vi.spyOn(Container.get(WorkflowToolPort), 'run').mockResolvedValue({
			status: 'error',
			executionId: '1',
			finished: Promise.resolve(),
			error: { message: 'The campaign ID is unknown', nodeType: 'n8n-nodes-base.stopAndError' },
		});
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug)));

		const result = await client.callTool({ name: 'get_pipeline_summary', arguments: {} });

		expect(result).toEqual({
			isError: true,
			content: [{ type: 'text', text: 'The campaign ID is unknown' }],
		});
		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({
				toolName: 'get_pipeline_summary',
				status: 'error',
				executionId: '1',
				errorMessage: 'The campaign ID is unknown',
			}),
		]);
		await client.close();
	});

	it('records a failed call when the run throws', async () => {
		vi.spyOn(Container.get(WorkflowToolPort), 'run').mockRejectedValue(new Error('Lost the DB'));
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug)));

		await expect(
			client.callTool({ name: 'get_pipeline_summary', arguments: {} }),
		).rejects.toThrow();

		expect(emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({ userId: member.id, status: 'error' }),
		);
		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({
				toolName: 'get_pipeline_summary',
				status: 'error',
				executionId: null,
				errorMessage: 'The tool call failed. Check the server logs for details.',
			}),
		]);
		await client.close();
	});

	it('answers the tool call and sends the event when the log write fails', async () => {
		vi.spyOn(Container.get(WorkflowToolPort), 'run').mockResolvedValue({
			status: 'success',
			executionId: '1',
			finished: Promise.resolve(),
			output: [{ stage: 'Proposal', deals: 4 }],
		});
		vi.spyOn(mcpServerToolCallRepository(), 'insert').mockRejectedValue(new Error('db down'));
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug)));

		const result = await client.callTool({ name: 'get_pipeline_summary', arguments: {} });

		expect(result).toEqual({
			content: [{ type: 'text', text: '[{"stage":"Proposal","deals":4}]' }],
		});
		expect(emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({ userId: member.id, status: 'success' }),
		);
		expect(await findMcpServerToolCalls(serverId)).toEqual([]);
		await client.close();
	});

	it('returns an error result with the reason for a broken tool', async () => {
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug)));

		const result = await client.callTool({ name: 'deleted_tool', arguments: {} });

		expect(result).toEqual({
			isError: true,
			content: [{ type: 'text', text: expect.stringContaining('no longer exists') }],
		});
		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({
				toolName: 'deleted_tool',
				toolKind: 'workflow',
				status: 'error',
				executionId: null,
				errorMessage: expect.stringContaining('no longer exists'),
			}),
		]);
		await client.close();
	});

	it('reports a moved workflow when its tool is called', async () => {
		const otherProject = await createTeamProject('Marketing');
		const movedWorkflow = await createActiveWorkflow(
			{ name: 'Moved summary', nodes: [TRIGGER], connections: {} },
			otherProject,
		);
		await addTool(serverId, 'moved_tool', movedWorkflow.id, 2);
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug)));

		const result = await client.callTool({ name: 'moved_tool', arguments: {} });

		expect(result).toEqual({
			isError: true,
			content: [{ type: 'text', text: expect.stringContaining('moved to another project') }],
		});
		await client.close();
	});

	it('says that the server is busy when the cap of runs in flight is full', async () => {
		const config = Container.get(McpServersConfig);
		const cap = config.maxConcurrentRuns;
		config.maxConcurrentRuns = 1;
		onTestFinished(() => {
			config.maxConcurrentRuns = cap;
		});
		let finish = () => {};
		const inFlight: WorkflowToolRunResult = {
			status: 'running',
			executionId: '1',
			finished: new Promise<void>((resolve) => (finish = resolve)),
		};
		vi.spyOn(Container.get(WorkflowToolPort), 'run').mockResolvedValue(inFlight);
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug)));

		const first = await client.callTool({ name: 'get_pipeline_summary', arguments: {} });
		const second = await client.callTool({ name: 'get_pipeline_summary', arguments: {} });
		finish();
		await inFlight.finished;
		const third = await client.callTool({ name: 'get_pipeline_summary', arguments: {} });

		expect(first.content).toEqual([
			{ type: 'text', text: expect.stringContaining('still running') },
		]);
		expect(second).toEqual({
			isError: true,
			content: [{ type: 'text', text: 'The server is busy. Try again in a moment.' }],
		});
		expect(third.content).toEqual([
			{ type: 'text', text: expect.stringContaining('still running') },
		]);
		// Newest first: the run that outlived the wait is unfinished, the refused one is an error.
		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({ status: 'unfinished', executionId: '1' }),
			expect.objectContaining({
				status: 'error',
				executionId: null,
				errorMessage: 'The server is busy. Try again in a moment.',
			}),
			expect.objectContaining({
				status: 'unfinished',
				executionId: '1',
				errorMessage: expect.stringContaining('still running'),
			}),
		]);
		finish();
		await client.close();
	});

	it('lists each tool once, with the published text, after a builder edits a tool', async () => {
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug)));
		await client.listTools();
		const [tool] = await findMcpServerTools(serverId);

		await testServer
			.authAgentFor(member)
			.patch(`/projects/${project.id}/mcp-servers/${serverId}/tools/${tool.key}`)
			.send({ description: 'Pipeline totals by stage.' })
			.expect(200);

		// The edit copies every tool row into a new draft. The client keeps the published version,
		// with each tool once, until the next publish.
		const { tools } = await client.listTools();
		expect(tools.map(({ name, description }) => ({ name, description }))).toEqual([
			{ name: 'get_pipeline_summary', description: 'Description of get_pipeline_summary' },
			{ name: 'deleted_tool', description: 'Description of deleted_tool' },
		]);
		await client.close();
	});

	it('logs the call on the tool row of the version that ran when the tool is removed mid-run', async () => {
		const [tool] = await findMcpServerTools(serverId);
		vi.spyOn(Container.get(WorkflowToolPort), 'run').mockImplementation(async () => {
			await testServer
				.authAgentFor(member)
				.delete(`/projects/${project.id}/mcp-servers/${serverId}/tools/${tool.id}`)
				.expect(200);
			return {
				status: 'success',
				executionId: 'exec-mid-run',
				finished: Promise.resolve(),
				output: [{ ok: true }],
			};
		});
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug)));

		await client.callTool({ name: 'get_pipeline_summary', arguments: {} });

		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({
				serverId,
				// The removal writes a new version. The version that ran keeps its tool row.
				toolId: tool.id,
				versionId: tool.versionId,
				toolName: 'get_pipeline_summary',
				userId: member.id,
				oauthClientId: CLIENT_ID,
				status: 'success',
				executionId: 'exec-mid-run',
			}),
		]);
		await client.close();
	});

	it('preserves toolId and userId when the OAuth client is removed mid-run', async () => {
		const [tool] = await findMcpServerTools(serverId);
		const tempClientId = `temp-client-${uuidv7().slice(-8)}`;
		const oauthClientRepo = Container.get(DataSource).getRepository(OAuthClient);
		await oauthClientRepo.save({
			id: tempClientId,
			name: 'Temporary client',
			redirectUris: ['https://example.com/callback'],
			grantTypes: ['authorization_code'],
			tokenEndpointAuthMethod: 'none',
		});
		vi.spyOn(Container.get(WorkflowToolPort), 'run').mockImplementation(async () => {
			await oauthClientRepo.delete({ id: tempClientId });
			return {
				status: 'success',
				executionId: 'exec-client-deleted',
				finished: Promise.resolve(),
				output: [{ ok: true }],
			};
		});
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug), tempClientId));

		await client.callTool({ name: 'get_pipeline_summary', arguments: {} });

		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({
				serverId,
				toolId: tool.id,
				toolName: 'get_pipeline_summary',
				userId: member.id,
				oauthClientId: null,
				clientName: 'Unknown client',
				status: 'success',
				executionId: 'exec-client-deleted',
			}),
		]);
		await client.close();
	});

	it('preserves toolId and userId when both the tool and OAuth client are removed mid-run', async () => {
		const [tool] = await findMcpServerTools(serverId);
		const tempClientId = `temp-client-${uuidv7().slice(-8)}`;
		const oauthClientRepo = Container.get(DataSource).getRepository(OAuthClient);
		await oauthClientRepo.save({
			id: tempClientId,
			name: 'Temporary client',
			redirectUris: ['https://example.com/callback'],
			grantTypes: ['authorization_code'],
			tokenEndpointAuthMethod: 'none',
		});
		vi.spyOn(Container.get(WorkflowToolPort), 'run').mockImplementation(async () => {
			await testServer
				.authAgentFor(member)
				.delete(`/projects/${project.id}/mcp-servers/${serverId}/tools/${tool.id}`)
				.expect(200);
			await oauthClientRepo.delete({ id: tempClientId });
			return {
				status: 'success',
				executionId: 'exec-tool-and-client-deleted',
				finished: Promise.resolve(),
				output: [{ ok: true }],
			};
		});
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug), tempClientId));

		await client.callTool({ name: 'get_pipeline_summary', arguments: {} });

		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({
				serverId,
				toolId: tool.id,
				versionId: tool.versionId,
				toolName: 'get_pipeline_summary',
				userId: member.id,
				oauthClientId: null,
				status: 'success',
				executionId: 'exec-tool-and-client-deleted',
			}),
		]);
		await client.close();
	});

	it('preserves toolId and oauthClientId when the user is removed mid-run', async () => {
		const [tool] = await findMcpServerTools(serverId);
		const tempUser = await createMember();
		await linkUserToProject(tempUser, project, 'project:editor');
		vi.spyOn(Container.get(WorkflowToolPort), 'run').mockImplementation(async () => {
			await Container.get(DataSource).getRepository(User).delete({ id: tempUser.id });
			return {
				status: 'success',
				executionId: 'exec-user-deleted',
				finished: Promise.resolve(),
				output: [{ ok: true }],
			};
		});
		const client = await connect(await tokenFor(tempUser, resourceUrl(serverSlug)));

		await client.callTool({ name: 'get_pipeline_summary', arguments: {} });

		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({
				serverId,
				toolId: tool.id,
				toolName: 'get_pipeline_summary',
				userId: null,
				oauthClientId: CLIENT_ID,
				status: 'success',
				executionId: 'exec-user-deleted',
			}),
		]);
		await client.close();
	});

	it('answers an unknown tool with a JSON-RPC error', async () => {
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug)));

		await expect(client.callTool({ name: 'no_such_tool', arguments: {} })).rejects.toThrow(
			/Unknown tool: no_such_tool/,
		);
		expect(await findMcpServerToolCalls(serverId)).toEqual([]);
		await client.close();
	});
});

describe('Custom MCP server runtime with an agent tool', () => {
	const AGENT_ID = 'agent-copywriter';

	beforeEach(async () => {
		await createMcpServerTool({
			id: uuidv7(),
			serverId,
			kind: 'agent',
			targetId: AGENT_ID,
			toolName: 'write_copy',
			description: 'Writes on-brand copy.',
			draftSource: 'defaults',
			toolData: null,
			position: 2,
		});
	});

	it('lists the agent tool with a required message and an optional sessionId', async () => {
		const client = await connect(await tokenFor(viewer, resourceUrl(serverSlug)));

		const { tools } = await client.listTools();

		expect(tools).toContainEqual(
			expect.objectContaining({
				name: 'write_copy',
				description: 'Writes on-brand copy.',
				inputSchema: {
					type: 'object',
					properties: {
						message: { type: 'string', description: 'The message to the agent.' },
						sessionId: { type: 'string', description: expect.stringContaining('Omit it') },
					},
					required: ['message'],
				},
			}),
		);
		await client.close();
	});

	it('sends the message to the agent and returns its answer with the sessionId', async () => {
		const run = vi.spyOn(Container.get(AgentToolPort), 'run').mockResolvedValue({
			status: 'success',
			text: 'Here is your post.',
			sessionId: 'session-1',
			finished: Promise.resolve(),
		});
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const client = await connect(await tokenFor(viewer, resourceUrl(serverSlug)));

		const result = await client.callTool({
			name: 'write_copy',
			arguments: { message: 'Write a launch post.' },
		});

		expect(result).toEqual({
			content: [
				{
					type: 'text',
					text: JSON.stringify({ response: 'Here is your post.', sessionId: 'session-1' }),
				},
			],
		});
		expect(run).toHaveBeenCalledWith(
			project.id,
			AGENT_ID,
			{ message: 'Write a launch post.', sessionId: undefined },
			{ serverId, userId: viewer.id },
			expect.objectContaining({ waitMs: expect.any(Number), maxRunMs: 300_000 }),
		);
		expect(emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({ userId: viewer.id, toolKind: 'agent', status: 'success' }),
		);
		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({
				toolName: 'write_copy',
				toolKind: 'agent',
				targetId: AGENT_ID,
				userId: viewer.id,
				status: 'success',
				executionId: null,
				errorMessage: null,
			}),
		]);
		await client.close();
	});

	it('continues the session that the client sends', async () => {
		const run = vi.spyOn(Container.get(AgentToolPort), 'run').mockResolvedValue({
			status: 'success',
			text: 'Shorter now.',
			sessionId: 'session-1',
			finished: Promise.resolve(),
		});
		const client = await connect(await tokenFor(viewer, resourceUrl(serverSlug)));

		const result = await client.callTool({
			name: 'write_copy',
			arguments: { message: 'Make it shorter.', sessionId: ' session-1 ' },
		});

		expect(run).toHaveBeenCalledWith(
			project.id,
			AGENT_ID,
			{ message: 'Make it shorter.', sessionId: 'session-1' },
			expect.anything(),
			expect.anything(),
		);
		expect(result.content).toEqual([
			{
				type: 'text',
				text: JSON.stringify({ response: 'Shorter now.', sessionId: 'session-1' }),
			},
		]);
		await client.close();
	});

	it('tells the client when its sessionId was not found and a new session started', async () => {
		vi.spyOn(Container.get(AgentToolPort), 'run').mockResolvedValue({
			status: 'success',
			text: 'Hello.',
			sessionId: 'session-2',
			finished: Promise.resolve(),
		});
		const client = await connect(await tokenFor(viewer, resourceUrl(serverSlug)));

		const result = await client.callTool({
			name: 'write_copy',
			arguments: { message: 'Hi', sessionId: 'unknown' },
		});

		const [content] = result.content as { text: string }[];
		expect(JSON.parse(content.text)).toEqual({
			response: 'Hello.',
			sessionId: 'session-2',
			sessionNote: expect.stringContaining('started a new conversation'),
		});
		await client.close();
	});

	it('refuses a call without a message and does not run the agent', async () => {
		const run = vi.spyOn(Container.get(AgentToolPort), 'run');
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug)));

		await expect(client.callTool({ name: 'write_copy', arguments: {} })).rejects.toThrow(
			/Send a "message"/,
		);
		expect(run).not.toHaveBeenCalled();
		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({
				toolName: 'write_copy',
				toolKind: 'agent',
				status: 'error',
				errorMessage: expect.stringContaining('Send a "message"'),
			}),
		]);
		await client.close();
	});

	it.each([
		['not_published', 'is not published'],
		['not_found', 'no longer exists'],
		['moved', 'moved to another project'],
		['agents_disabled', 'Agents are turned off'],
	] as const)('returns the reason %s as an error result', async (reason, text) => {
		vi.spyOn(Container.get(AgentToolPort), 'run').mockResolvedValue({ status: 'refused', reason });
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug)));

		const result = await client.callTool({ name: 'write_copy', arguments: { message: 'Hi' } });

		expect(result).toEqual({
			isError: true,
			content: [{ type: 'text', text: expect.stringContaining(text) }],
		});
		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({
				toolKind: 'agent',
				status: 'error',
				executionId: null,
				errorMessage: expect.stringContaining(text),
			}),
		]);
		await client.close();
	});

	it('returns a general error result for a failed run without a safe message', async () => {
		vi.spyOn(Container.get(AgentToolPort), 'run').mockResolvedValue({
			status: 'error',
			message: null,
			sessionId: 'session-1',
			finished: Promise.resolve(),
		});
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug)));

		const result = await client.callTool({ name: 'write_copy', arguments: { message: 'Hi' } });

		expect(result).toEqual({
			isError: true,
			content: [
				{
					type: 'text',
					text: 'The agent of this tool failed. A builder of the server can see the details in the sessions of the agent.',
				},
			],
		});
		expect(await findMcpServerToolCalls(serverId)).toEqual([
			expect.objectContaining({
				toolName: 'write_copy',
				toolKind: 'agent',
				status: 'error',
				executionId: null,
				errorMessage:
					'The agent of this tool failed. A builder of the server can see the details in the sessions of the agent.',
			}),
		]);
		await client.close();
	});

	it('keeps the run cap slot of a long run until it finishes', async () => {
		const config = Container.get(McpServersConfig);
		const cap = config.maxConcurrentRuns;
		config.maxConcurrentRuns = 1;
		onTestFinished(() => {
			config.maxConcurrentRuns = cap;
		});
		let finish = () => {};
		const finished = new Promise<void>((resolve) => (finish = resolve));
		vi.spyOn(Container.get(AgentToolPort), 'run').mockResolvedValue({
			status: 'running',
			sessionId: 'session-1',
			finished,
		});
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug)));

		const first = await client.callTool({ name: 'write_copy', arguments: { message: 'Hi' } });
		const second = await client.callTool({ name: 'write_copy', arguments: { message: 'Hi' } });
		finish();
		await finished;
		const third = await client.callTool({ name: 'write_copy', arguments: { message: 'Hi' } });

		expect(first.content).toEqual([
			{ type: 'text', text: expect.stringMatching(/still working.*"session-1"/) },
		]);
		expect(second.content).toEqual([
			{ type: 'text', text: 'The server is busy. Try again in a moment.' },
		]);
		expect(third.content).toEqual([
			{ type: 'text', text: expect.stringContaining('still working') },
		]);
		expect((await findMcpServerToolCalls(serverId)).map((call) => call.status)).toEqual([
			'unfinished',
			'error',
			'unfinished',
		]);
		await client.close();
	});
});

describe('Custom MCP server runtime with input settings', () => {
	/** A server whose tool has a description for `owner_email`, and needs it in each call. */
	async function createServerWithInputSettings() {
		const slug = `owner-tools-${uuidv7().slice(-8)}`;
		const server = await createServer(slug, '');
		const workflow = await createActiveWorkflow(
			{ name: 'Pipeline by owner', nodes: [TRIGGER], connections: {} },
			project,
		);
		await createMcpServerTool({
			id: uuidv7(),
			serverId: server.id,
			kind: 'workflow',
			targetId: workflow.id,
			toolName: 'get_owner_pipeline',
			description: 'The pipeline of one deal owner.',
			draftSource: 'edited',
			toolData: {
				inputs: { owner_email: { description: 'The email of the deal owner.', required: true } },
			},
			position: 0,
		});
		return slug;
	}

	it('lists the description of each input and the required inputs', async () => {
		const slug = await createServerWithInputSettings();
		const client = await connect(await tokenFor(member, resourceUrl(slug)), slug);

		const { tools } = await client.listTools();

		expect(tools).toEqual([
			expect.objectContaining({
				name: 'get_owner_pipeline',
				inputSchema: expect.objectContaining({
					type: 'object',
					properties: {
						owner_email: { description: 'The email of the deal owner.', type: 'string' },
					},
					required: ['owner_email'],
				}),
			}),
		]);
		await client.close();
	});

	it.each([
		['without the input', {}],
		['with a null value', { owner_email: null }],
	])(
		'returns an error result for a call %s, and does not run the workflow',
		async (_case, args) => {
			const run = vi.spyOn(Container.get(WorkflowToolPort), 'run');
			const emit = vi.spyOn(Container.get(EventService), 'emit');
			const slug = await createServerWithInputSettings();
			const client = await connect(await tokenFor(member, resourceUrl(slug)), slug);

			const result = await client.callTool({ name: 'get_owner_pipeline', arguments: args });

			expect(result).toEqual({
				isError: true,
				content: [
					{
						type: 'text',
						text: 'The required input "owner_email" is missing. Send a value for it.',
					},
				],
			});
			expect(run).not.toHaveBeenCalled();
			expect(emit).toHaveBeenCalledWith(
				'mcp-server-tool-called',
				expect.objectContaining({ userId: member.id, status: 'error' }),
			);
			expect(await findMcpServerToolCalls()).toEqual([
				expect.objectContaining({
					toolName: 'get_owner_pipeline',
					status: 'error',
					executionId: null,
					errorMessage: 'The required input "owner_email" is missing. Send a value for it.',
				}),
			]);
			await client.close();
		},
	);

	it('runs the workflow when the call sends every required input', async () => {
		const run = vi.spyOn(Container.get(WorkflowToolPort), 'run').mockResolvedValue({
			status: 'success',
			executionId: '1',
			finished: Promise.resolve(),
			output: [{ deals: 2 }],
		});
		const slug = await createServerWithInputSettings();
		const client = await connect(await tokenFor(member, resourceUrl(slug)), slug);

		const result = await client.callTool({
			name: 'get_owner_pipeline',
			arguments: { owner_email: 'maya@example.com' },
		});

		expect(result).toEqual({ content: [{ type: 'text', text: '[{"deals":2}]' }] });
		expect(run).toHaveBeenCalledTimes(1);
		await client.close();
	});

	async function createServerWithFixedInputs({ ownerEmailRequired = true } = {}) {
		const slug = `fixed-tools-${uuidv7().slice(-8)}`;
		const server = await createServer(slug, '');
		const multiInputTrigger: INode = {
			...TRIGGER,
			parameters: {
				inputSource: 'workflowInputs',
				workflowInputs: {
					values: [
						{ name: 'owner_email', type: 'string' },
						{ name: 'region', type: 'string' },
						{ name: 'days', type: 'number' },
					],
				},
			},
		};
		const workflow = await createActiveWorkflow(
			{ name: 'Regional pipeline', nodes: [multiInputTrigger], connections: {} },
			project,
		);
		await createMcpServerTool({
			id: uuidv7(),
			serverId: server.id,
			kind: 'workflow',
			targetId: workflow.id,
			toolName: 'get_regional_pipeline',
			description: 'The pipeline of one deal owner.',
			draftSource: 'edited',
			toolData: {
				inputs: {
					owner_email: {
						mode: 'ai',
						description: 'The email of the deal owner.',
						required: ownerEmailRequired,
					},
					region: { mode: 'fixed', value: 'eu' },
					days: { mode: 'fixed', value: 30 },
				},
			},
			position: 0,
		});
		return { slug, workflowId: workflow.id };
	}

	it('omits fixed inputs from tools/list inputSchema while keeping AI inputs', async () => {
		const { slug } = await createServerWithFixedInputs();
		const client = await connect(await tokenFor(member, resourceUrl(slug)), slug);

		const { tools } = await client.listTools();

		expect(tools).toEqual([
			expect.objectContaining({
				name: 'get_regional_pipeline',
				inputSchema: expect.objectContaining({
					type: 'object',
					properties: {
						owner_email: { description: 'The email of the deal owner.', type: 'string' },
					},
					required: ['owner_email'],
				}),
			}),
		]);
		await client.close();
	});

	it('injects fixed inputs at call time and overrides client-supplied values for fixed inputs', async () => {
		const run = vi.spyOn(Container.get(WorkflowToolPort), 'run').mockResolvedValue({
			status: 'success',
			executionId: '1',
			finished: Promise.resolve(),
			output: [{ deals: 5 }],
		});
		const { slug, workflowId } = await createServerWithFixedInputs();
		const client = await connect(await tokenFor(member, resourceUrl(slug)), slug);

		// Client omits `days` and tries to override `region`.
		const result = await client.callTool({
			name: 'get_regional_pipeline',
			arguments: { owner_email: 'maya@example.com', region: 'us' },
		});

		expect(result).toEqual({ content: [{ type: 'text', text: '[{"deals":5}]' }] });
		expect(run).toHaveBeenCalledWith(
			project.id,
			workflowId,
			{ owner_email: 'maya@example.com', region: 'eu', days: 30 },
			expect.objectContaining({ waitMs: expect.any(Number) }),
		);
		await client.close();
	});

	it.each([
		{ args: {}, expected: { region: 'eu', days: 30 } },
		{
			args: { owner_email: 'maya@example.com' },
			expected: { owner_email: 'maya@example.com', region: 'eu', days: 30 },
		},
		{ args: { region: 'us' }, expected: { region: 'eu', days: 30 } },
	])(
		'injects fixed inputs when no AI input is required, for the arguments $args',
		async ({ args, expected }) => {
			const run = vi.spyOn(Container.get(WorkflowToolPort), 'run').mockResolvedValue({
				status: 'success',
				executionId: '1',
				finished: Promise.resolve(),
				output: [{ deals: 5 }],
			});
			const { slug, workflowId } = await createServerWithFixedInputs({
				ownerEmailRequired: false,
			});
			const client = await connect(await tokenFor(member, resourceUrl(slug)), slug);

			const result = await client.callTool({ name: 'get_regional_pipeline', arguments: args });

			expect(result).toEqual({ content: [{ type: 'text', text: '[{"deals":5}]' }] });
			expect(run).toHaveBeenCalledWith(
				project.id,
				workflowId,
				expected,
				expect.objectContaining({ waitMs: expect.any(Number) }),
			);
			await client.close();
		},
	);

	it('returns an error and skips execution when a fixed value no longer matches the trigger type', async () => {
		const run = vi.spyOn(Container.get(WorkflowToolPort), 'run');
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const slug = `stale-fixed-${uuidv7().slice(-8)}`;
		const server = await createServer(slug, '');
		const republishedTrigger: INode = {
			...TRIGGER,
			parameters: {
				inputSource: 'workflowInputs',
				workflowInputs: {
					values: [
						{ name: 'owner_email', type: 'string' },
						// Trigger input type changed from `number` to `string` after saving a fixed number.
						{ name: 'days', type: 'string' },
					],
				},
			},
		};
		const workflow = await createActiveWorkflow(
			{ name: 'Republished pipeline', nodes: [republishedTrigger], connections: {} },
			project,
		);
		await createMcpServerTool({
			id: uuidv7(),
			serverId: server.id,
			kind: 'workflow',
			targetId: workflow.id,
			toolName: 'get_republished_pipeline',
			description: 'Pipeline after trigger input type change.',
			draftSource: 'edited',
			toolData: {
				inputs: {
					owner_email: { mode: 'ai', description: 'Owner email.', required: true },
					days: { mode: 'fixed', value: 30 },
				},
			},
			position: 0,
		});
		const client = await connect(await tokenFor(member, resourceUrl(slug)), slug);

		const result = await client.callTool({
			name: 'get_republished_pipeline',
			arguments: { owner_email: 'maya@example.com' },
		});

		expect(result).toEqual({
			isError: true,
			content: [
				{
					type: 'text',
					text: 'The fixed value for input "days" no longer matches the workflow trigger. Ask a builder of the server to update the tool.',
				},
			],
		});
		expect(run).not.toHaveBeenCalled();
		expect(emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({ userId: member.id, status: 'error' }),
		);
		await client.close();
	});
});

describe('Custom MCP server runtime access', () => {
	it('returns 404 while unpublished and restores access with the same token and blocks', async () => {
		const agent = testServer.authAgentFor(member);
		const slug = 'offline-server';
		const server = await createMcpServer({
			projectId: project.id,
			name: 'Offline',
			slug,
			published: false,
		});
		const path = `/projects/${project.id}/mcp-servers/${server.id}`;
		await post(slug).expect(404);
		await agent
			.post(`${path}/publish`)
			.send({ draftVersionId: server.draftVersionId, versionName: 'First' })
			.expect(200);
		const token = await tokenFor(member, resourceUrl(slug));
		const client = await connect(token, slug);
		await client.close();
		await createMcpServerBlock({ serverId: server.id, userId: viewer.id, blockedById: member.id });

		const offline = await agent.post(`${path}/unpublish`).expect(200);
		await post(slug, token).expect(404);
		expect(await findMcpServerConnections(server.id)).toHaveLength(1);
		await agent
			.post(`${path}/publish`)
			.send({ draftVersionId: offline.body.data.draftVersionId, versionName: 'Second' })
			.expect(200);
		const again = await connect(token, slug);
		expect(again.getServerVersion()?.name).toBe('Offline');
		await again.close();
		await post(slug, await tokenFor(viewer, resourceUrl(slug))).expect(403);
	});

	it('refuses a person outside the project with 403 and insufficient_scope', async () => {
		const token = await tokenFor(outsider, resourceUrl(serverSlug));

		await expect(connect(token)).rejects.toThrow();
		const response = await post(serverSlug, token);

		expect(response.statusCode).toBe(403);
		expect(response.headers['www-authenticate']).toMatch(/error="insufficient_scope"/);
	});

	it('answers a request without a token with 401 and the resource metadata URL', async () => {
		const response = await post(serverSlug);

		expect(response.statusCode).toBe(401);
		expect(response.headers['www-authenticate']).toContain(
			`/.well-known/oauth-protected-resource/mcp-servers/${serverSlug}`,
		);
	});

	it('accepts the auth scheme in any case', async () => {
		const token = await tokenFor(member, resourceUrl(serverSlug));

		const client = await connect(token, serverSlug, 'bearer');

		expect((await client.listTools()).tools).toHaveLength(2);
		await client.close();
	});

	it('answers a malformed Authorization header with 401 and invalid_token', async () => {
		const response = await testServer.restlessAgent
			.post(`/mcp-servers/${serverSlug}`)
			.set('Authorization', 'Basic dXNlcjpwYXNz')
			.send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });

		expect(response.statusCode).toBe(401);
		expect(response.headers['www-authenticate']).toMatch(/error="invalid_token"/);
	});

	it('answers the CORS preflight with the MCP headers', async () => {
		const response = await testServer.restlessAgent
			.options(`/mcp-servers/${serverSlug}`)
			.set('Origin', 'https://client.example.com')
			.set('Access-Control-Request-Method', 'POST')
			.expect(204);

		expect(response.headers['access-control-allow-origin']).toBe('*');
		expect(response.headers['access-control-allow-headers']).toContain('Authorization');
		expect(response.headers['access-control-allow-headers']).toContain('Mcp-Method');
	});

	it('serves the resource metadata with the server URL as the resource', async () => {
		const response = await testServer.restlessAgent
			.get(`/.well-known/oauth-protected-resource/mcp-servers/${serverSlug}`)
			.expect(200);

		expect(response.body.resource).toBe(resourceUrl(serverSlug));
		expect(response.body.authorization_servers).toEqual([
			Container.get(UrlService).getInstanceBaseUrl(),
		]);
	});

	it('refuses a token for another server with 401', async () => {
		const other = `other-tools-${uuidv7().slice(-8)}`;
		await createServer(other, '');
		const token = await tokenFor(member, resourceUrl(other));

		const response = await post(serverSlug, token);

		expect(response.statusCode).toBe(401);
		expect(response.headers['www-authenticate']).toMatch(/error="invalid_token"/);
	});

	it('revokes the refresh tokens of an old server when a new server takes its slug', async () => {
		const slug = `reused-tools-${uuidv7().slice(-8)}`;
		await tokenFor(member, resourceUrl(slug));
		const refreshTokens = async () =>
			await Container.get(DataSource)
				.getRepository(RefreshToken)
				.countBy({ resource: resourceUrl(slug) });
		expect(await refreshTokens()).toBe(1);

		await testServer
			.authAgentFor(member)
			.post(`/projects/${project.id}/mcp-servers`)
			.send({ name: 'Reused tools', slug })
			.expect(200);

		expect(await refreshTokens()).toBe(0);
	});

	it('refuses a token for the instance MCP with 401', async () => {
		const token = await tokenFor(member, Container.get(McpProtectedResource).getResourceUrl());

		const response = await post(serverSlug, token);

		expect(response.statusCode).toBe(401);
	});

	it('answers 404 for an unknown server, a deleted server, and the flag off', async () => {
		const token = await tokenFor(member, resourceUrl(serverSlug));
		expect((await post('no-such-server', token)).statusCode).toBe(404);

		setFlag(false);
		expect((await post(serverSlug, token)).statusCode).toBe(404);

		setFlag(true);
		await softDeleteMcpServer({ slug: serverSlug });
		expect((await post(serverSlug, token)).statusCode).toBe(404);
	});

	it('answers GET and DELETE with 405', async () => {
		await testServer.restlessAgent.get(`/mcp-servers/${serverSlug}`).expect(405);
		await testServer.restlessAgent.delete(`/mcp-servers/${serverSlug}`).expect(405);
	});

	it('answers GET with 404 for an unknown server', async () => {
		await testServer.restlessAgent.get('/mcp-servers/no-such-server').expect(404);
	});
});

describe('Custom MCP server connections', () => {
	it('writes a connection row with the client name on the first request and sends "connected"', async () => {
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const client = await connect(await tokenFor(member, resourceUrl(serverSlug)));
		await client.listTools();
		await client.close();

		expect(await findMcpServerConnections()).toEqual([
			expect.objectContaining({
				serverId,
				userId: member.id,
				oauthClientId: CLIENT_ID,
				clientName: 'Claude Code',
			}),
		]);
		const connected = emit.mock.calls.filter(([name]) => name === 'mcp-server-connected');
		expect(connected).toEqual([
			[
				'mcp-server-connected',
				{
					serverId,
					userId: member.id,
					clientName: 'Claude Code',
					isCreator: false,
					target: 'published',
				},
			],
		]);
	});

	it('updates the last use at most one time each minute', async () => {
		const token = await tokenFor(member, resourceUrl(serverSlug));
		await post(serverSlug, token).expect(200);
		const key = { serverId, userId: member.id, oauthClientId: CLIENT_ID };

		const tenSecondsAgo = new Date(Date.now() - 10_000);
		await updateMcpServerConnectionLastUsedAt(key, tenSecondsAgo);
		await post(serverSlug, token).expect(200);
		expect((await findMcpServerConnection(key))?.lastUsedAt).toEqual(tenSecondsAgo);

		const twoMinutesAgo = new Date(Date.now() - 120_000);
		await updateMcpServerConnectionLastUsedAt(key, twoMinutesAgo);
		await post(serverSlug, token).expect(200);
		const updated = await findMcpServerConnection(key);
		if (!updated) throw new Error('Connection row not found');
		const { firstUsedAt, lastUsedAt } = updated;
		expect(lastUsedAt.getTime()).toBeGreaterThan(Date.now() - 10_000);
		expect(firstUsedAt.getTime()).toBeLessThan(lastUsedAt.getTime() + 1);
	});

	it('answers the request when the connection write fails', async () => {
		// The client name lookup runs inside the recorder, on the first use.
		vi.spyOn(Container.get(OAuthClientNamePort), 'getName').mockRejectedValue(new Error('db down'));
		const token = await tokenFor(member, resourceUrl(serverSlug));

		await post(serverSlug, token).expect(200);
		const client = await connect(token);
		await expect(client.listTools()).resolves.toBeDefined();
		await client.close();

		expect(await findMcpServerConnections()).toEqual([]);
	});

	it('writes no connection row for a refused request', async () => {
		await post(serverSlug, await tokenFor(outsider, resourceUrl(serverSlug))).expect(403);

		expect(await findMcpServerConnections()).toEqual([]);
	});

	it('sets Last used of the client grant for a served request, and not for a refused one', async () => {
		const consents = Container.get(UserConsentRepository);
		await consents.saveGrant(
			{ userId: member.id, clientId: CLIENT_ID, isPublicApi: false },
			[],
			{},
		);
		await consents.saveGrant(
			{ userId: outsider.id, clientId: CLIENT_ID, isPublicApi: false },
			[],
			{},
		);
		const lastUsedAt = async (user: User) =>
			(await consents.findOneBy({ userId: user.id, clientId: CLIENT_ID }))?.lastUsedAt ?? null;
		const recordLastUsed = vi.spyOn(consents, 'recordLastUsed');

		await post(serverSlug, await tokenFor(outsider, resourceUrl(serverSlug))).expect(403);
		await post(serverSlug, await tokenFor(member, resourceUrl(serverSlug))).expect(200);

		await vi.waitFor(async () => {
			expect(await lastUsedAt(member)).toBeInstanceOf(Date);
		});
		// The write is fire-and-forget, so check the calls and not only the stored value.
		expect(recordLastUsed.mock.calls.map(([use]) => use.userId)).toEqual([member.id]);
		expect(await lastUsedAt(outsider)).toBeNull();
	});
});

describe('Custom MCP server block', () => {
	const blockPath = () => `/projects/${project.id}/mcp-servers/${serverId}/blocks`;

	it('refuses every client of a blocked person at once, and lets them in again after restore', async () => {
		const token = await tokenFor(viewer, resourceUrl(serverSlug));
		const secondToken = await tokenFor(viewer, resourceUrl(serverSlug), SECOND_CLIENT_ID);
		const client = await connect(token);
		const secondClient = await connect(secondToken);

		await testServer.authAgentFor(member).post(blockPath()).send({ userId: viewer.id }).expect(200);

		await expect(client.listTools()).rejects.toThrow();
		await expect(secondClient.listTools()).rejects.toThrow();
		for (const accessToken of [token, secondToken]) {
			const refused = await post(serverSlug, accessToken);
			expect(refused.statusCode).toBe(403);
			expect(refused.headers['www-authenticate']).toMatch(/error="insufficient_scope"/);
		}
		// The block deleted the refresh token, so the client cannot get a new access token.
		expect(
			await Container.get(DataSource).getRepository(RefreshToken).findBy({ userId: viewer.id }),
		).toEqual([]);

		await testServer.authAgentFor(member).delete(`${blockPath()}/${viewer.id}`).expect(200);
		// An access token from before the block works again until it ends, at most one hour later.
		expect((await post(serverSlug, token)).statusCode).toBe(200);
		const again = await connect(await tokenFor(viewer, resourceUrl(serverSlug)));
		await expect(again.listTools()).resolves.toBeDefined();
		await again.close();
	});

	it('gives the reason "blocked" on the consent page', async () => {
		await createMcpServerBlock({
			serverId,
			userId: viewer.id,
			blockedById: member.id,
			blockedAt: new Date(),
		});
		const resource = await Container.get(ProtectedResourceRegistry).getByResourceUrl(
			resourceUrl(serverSlug),
		);
		if (!resource) throw new Error('The server has no protected resource');

		expect(await resource.authorize(viewer)).toBe(false);
		expect(await resource.describeRefusal?.(viewer)).toEqual({
			reason: 'blocked',
			projectName: 'Sales',
		});
		expect(await resource.authorize(member)).toBe(true);
	});
});

describe('Custom MCP server runtime with other workflow triggers', () => {
	it('lists input schemas and calls tools backed by Webhook, Form Trigger, Chat Trigger, and Schedule Trigger', async () => {
		const slug = `other-triggers-${uuidv7().slice(-8)}`;
		const server = await createServer(slug, 'Multi-trigger tools.');

		const webhookWf = await createActiveWorkflow(
			{
				name: 'Webhook workflow',
				nodes: [
					{
						id: 'wh',
						name: 'Webhook',
						type: 'n8n-nodes-base.webhook',
						typeVersion: 2,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
			},
			project,
		);
		const formWf = await createActiveWorkflow(
			{
				name: 'Form workflow',
				nodes: [
					{
						id: 'form',
						name: 'On form submission',
						type: 'n8n-nodes-base.formTrigger',
						typeVersion: 2.5,
						position: [0, 0],
						parameters: {
							formFields: {
								values: [{ fieldLabel: 'Topic', fieldName: 'topic', fieldType: 'text' }],
							},
						},
					},
				],
				connections: {},
			},
			project,
		);
		const chatWf = await createActiveWorkflow(
			{
				name: 'Chat workflow',
				nodes: [
					{
						id: 'chat',
						name: 'Chat Trigger',
						type: '@n8n/n8n-nodes-langchain.chatTrigger',
						typeVersion: 1.4,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
			},
			project,
		);
		const scheduleWf = await createActiveWorkflow(
			{
				name: 'Schedule workflow',
				nodes: [
					{
						id: 'sched',
						name: 'Schedule Trigger',
						type: 'n8n-nodes-base.scheduleTrigger',
						typeVersion: 1.3,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
			},
			project,
		);

		await createMcpServerTool({
			id: uuidv7(),
			serverId: server.id,
			kind: 'workflow',
			targetId: webhookWf.id,
			toolName: 'run_webhook',
			description: 'Runs webhook workflow.',
			draftSource: 'defaults',
			toolData: { inputs: { headers: { mode: 'fixed', value: { 'x-source': 'mcp' } } } },
			position: 0,
		});
		await addTool(server.id, 'submit_form', formWf.id, 1);
		await addTool(server.id, 'ask_chat', chatWf.id, 2);
		await addTool(server.id, 'run_schedule', scheduleWf.id, 3);

		const run = vi.spyOn(Container.get(WorkflowToolPort), 'run').mockResolvedValue({
			status: 'success',
			executionId: 'exec-1',
			finished: Promise.resolve(),
			output: [{ ok: true }],
		});

		const client = await connect(await tokenFor(member, resourceUrl(slug)), slug);
		const { tools } = await client.listTools();

		expect(tools).toEqual([
			expect.objectContaining({
				name: 'run_webhook',
				inputSchema: expect.objectContaining({
					type: 'object',
					// `headers` is fixed so omitted from client schema.
					properties: {
						body: expect.objectContaining({ description: 'Request body data' }),
						query: expect.objectContaining({ description: 'Query string parameters' }),
					},
				}),
			}),
			expect.objectContaining({
				name: 'submit_form',
				inputSchema: expect.objectContaining({
					type: 'object',
					properties: { topic: expect.objectContaining({ type: ['string', 'null'] }) },
				}),
			}),
			expect.objectContaining({
				name: 'ask_chat',
				inputSchema: expect.objectContaining({
					type: 'object',
					properties: {
						chatInput: expect.objectContaining({ type: 'string' }),
						sessionId: expect.objectContaining({ type: ['string', 'null'] }),
					},
					required: ['chatInput'],
				}),
			}),
			expect.objectContaining({
				name: 'run_schedule',
				inputSchema: { type: 'object', properties: {}, additionalProperties: false },
			}),
		]);

		const expectedResult = {
			content: [{ type: 'text', text: '[{"ok":true}]' }],
		};

		const webhookResult = await client.callTool({
			name: 'run_webhook',
			arguments: { body: { id: 1 } },
		});
		expect(webhookResult).toEqual(expectedResult);
		expect(run).toHaveBeenCalledWith(
			project.id,
			webhookWf.id,
			{ body: { id: 1 }, headers: { 'x-source': 'mcp' } },
			expect.objectContaining({ waitMs: expect.any(Number) }),
		);

		const formResult = await client.callTool({
			name: 'submit_form',
			arguments: { topic: 'Release notes' },
		});
		expect(formResult).toEqual(expectedResult);
		expect(run).toHaveBeenCalledWith(
			project.id,
			formWf.id,
			{ topic: 'Release notes' },
			expect.objectContaining({ waitMs: expect.any(Number) }),
		);

		const chatResult = await client.callTool({
			name: 'ask_chat',
			arguments: { chatInput: 'Summarize Q4', sessionId: 'sess-1' },
		});
		expect(chatResult).toEqual(expectedResult);
		expect(run).toHaveBeenCalledWith(
			project.id,
			chatWf.id,
			{ chatInput: 'Summarize Q4', sessionId: 'sess-1' },
			expect.objectContaining({ waitMs: expect.any(Number) }),
		);

		const scheduleResult = await client.callTool({ name: 'run_schedule', arguments: {} });
		expect(scheduleResult).toEqual(expectedResult);
		expect(run).toHaveBeenCalledWith(
			project.id,
			scheduleWf.id,
			{},
			expect.objectContaining({ waitMs: expect.any(Number) }),
		);

		await client.close();
	});

	it('runs a Webhook workflow through CallableWorkflowRunner and returns the Respond to Webhook body', async () => {
		const slug = `webhook-respond-${uuidv7().slice(-8)}`;
		const server = await createServer(slug, 'Webhook response test.');

		const respondWf = await createActiveWorkflow(
			{
				name: 'Custom webhook response',
				nodes: [
					{
						id: 'wh',
						name: 'Webhook',
						type: 'n8n-nodes-base.webhook',
						typeVersion: 2,
						position: [0, 0],
						parameters: { responseMode: 'responseNode' },
					},
					{
						id: 'respond',
						name: 'Respond to Webhook',
						type: 'n8n-nodes-base.respondToWebhook',
						typeVersion: 1.5,
						position: [200, 0],
						parameters: {
							respondWith: 'json',
							responseBody: '{"status":"ok"}',
						},
					},
				],
				connections: {
					Webhook: { main: [[{ node: 'Respond to Webhook', type: 'main', index: 0 }]] },
				},
			},
			project,
		);
		await addTool(server.id, 'echo_webhook', respondWf.id, 0);

		const activeExecutions = Container.get(ActiveExecutions);
		vi.spyOn(activeExecutions, 'has').mockImplementation((id) => id === 'exec-webhook-1');
		vi.spyOn(activeExecutions, 'getPostExecutePromise').mockResolvedValue(
			mock<IRun>({
				status: 'success',
				data: {
					resultData: {
						runData: {
							'Respond to Webhook': [{ data: { main: [[{ json: { raw: 'ignored' } }]] } }],
						},
						lastNodeExecuted: 'Respond to Webhook',
					},
				},
			}),
		);
		const workflowRun = vi
			.spyOn(Container.get(WorkflowRunner), 'run')
			.mockImplementationOnce(
				async (data, _loadStaticData, _realtime, _existing, responsePromise) => {
					const body = data.pinData?.Webhook?.[0]?.json?.body;
					responsePromise?.resolve({
						body: { echoed: body, status: 'ok' },
						headers: {},
						statusCode: 200,
					});
					return 'exec-webhook-1';
				},
			);

		const client = await connect(await tokenFor(member, resourceUrl(slug)), slug);
		const result = await client.callTool({
			name: 'echo_webhook',
			arguments: { body: [{ item: 'a' }] },
		});

		expect(workflowRun).toHaveBeenCalledTimes(1);
		expect(result).toEqual({
			content: [{ type: 'text', text: '[{"echoed":[{"item":"a"}],"status":"ok"}]' }],
		});

		await client.close();
	});
});

/** Saves a change to the draft and publishes it, as a builder does. Answers the publish response. */
async function saveAndPublish(change: Record<string, unknown>) {
	const agent = testServer.authAgentFor(member);
	const saved = await agent
		.patch(`/projects/${project.id}/mcp-servers/${serverId}`)
		.send(change)
		.expect(200);
	return await agent
		.post(`/projects/${project.id}/mcp-servers/${serverId}/publish`)
		.send({ draftVersionId: saved.body.data.draftVersionId, versionName: 'New URL' });
}

async function changeUrl(change: Record<string, unknown>) {
	const response = await saveAndPublish(change);
	expect(response.statusCode).toBe(200);
}

describe('Custom MCP server URL change', () => {
	// The workflow of `deleted_tool` is gone, which blocks a publish. These tests publish.
	beforeEach(async () => {
		const deleted = (await findMcpServerTools(serverId)).find((t) => t.toolName === 'deleted_tool');
		await testServer
			.authAgentFor(member)
			.delete(`/projects/${project.id}/mcp-servers/${serverId}/tools/${deleted?.key}`)
			.expect(200);
	});

	it('answers 404 on the old URL, refuses the old token on the new URL, revokes refresh tokens, and keeps blocks', async () => {
		const oldSlug = serverSlug;
		const newSlug = `renamed-${uuidv7().slice(-8)}`;
		const oldToken = await tokenFor(member, resourceUrl(oldSlug));
		await post(oldSlug, oldToken).expect(200);
		// Block the viewer before the URL change.
		await testServer
			.authAgentFor(member)
			.post(`/projects/${project.id}/mcp-servers/${serverId}/blocks`)
			.send({ userId: viewer.id })
			.expect(200);

		const ds = Container.get(DataSource);
		expect(await ds.getRepository(RefreshToken).countBy({ resource: resourceUrl(oldSlug) })).toBe(
			1,
		);
		expect(await findMcpServerConnections(serverId)).toHaveLength(1);

		// A URL change in the draft waits for the publish: the old URL keeps working.
		await testServer
			.authAgentFor(member)
			.patch(`/projects/${project.id}/mcp-servers/${serverId}`)
			.send({ slug: newSlug })
			.expect(200);
		await post(oldSlug, oldToken).expect(200);
		expect(await findMcpServerConnections(serverId)).toHaveLength(1);

		await changeUrl({ slug: newSlug });

		// Old URL answers 404 on runtime and discovery endpoints.
		expect((await post(oldSlug, oldToken)).statusCode).toBe(404);
		await testServer.restlessAgent.get(`/mcp-servers/${oldSlug}`).expect(404);
		await testServer.restlessAgent
			.get(`/.well-known/oauth-protected-resource/mcp-servers/${oldSlug}`)
			.expect(404);

		// Access token for the old URL is refused on the new URL.
		expect((await post(newSlug, oldToken)).statusCode).toBe(401);

		// Refresh tokens, access tokens, and connection rows for the old URL are gone.
		expect(await ds.getRepository(RefreshToken).countBy({ resource: resourceUrl(oldSlug) })).toBe(
			0,
		);
		expect(await ds.getRepository(AccessToken).countBy({ resource: resourceUrl(oldSlug) })).toBe(0);
		expect(await findMcpServerConnections(serverId)).toHaveLength(0);

		// A fresh token for the new URL works for an unblocked member.
		const newToken = await tokenFor(member, resourceUrl(newSlug));
		const client = await connect(newToken, newSlug);
		await expect(client.listTools()).resolves.toBeDefined();
		await client.close();

		// A blocked person stays blocked on the new URL.
		const viewerNewToken = await tokenFor(viewer, resourceUrl(newSlug));
		expect((await post(newSlug, viewerNewToken)).statusCode).toBe(403);
	});

	it('does not revive an old access token when a server takes back an earlier URL', async () => {
		const originalSlug = serverSlug;
		const temporarySlug = `renamed-${uuidv7().slice(-8)}`;
		const otherSlug = `other-${uuidv7().slice(-8)}`;
		await createServer(otherSlug, '');

		const oldToken = await tokenFor(member, resourceUrl(originalSlug));
		const otherToken = await tokenFor(member, resourceUrl(otherSlug));
		await post(originalSlug, oldToken).expect(200);
		await post(otherSlug, otherToken).expect(200);

		// Move away from the original URL, then immediately take it back.
		await changeUrl({ slug: temporarySlug, expectedSlug: originalSlug });
		await changeUrl({ slug: originalSlug, expectedSlug: temporarySlug });

		// The pre-change access token stays revoked even though the URL and server ID match again.
		const refused = await post(originalSlug, oldToken);
		expect(refused.statusCode).toBe(401);
		expect(refused.headers['www-authenticate']).toMatch(
			/error="invalid_token", error_description="revoked"/,
		);

		// Another server's access token is unaffected.
		await post(otherSlug, otherToken).expect(200);

		// A fresh token minted after the take-back works immediately.
		const freshToken = await tokenFor(member, resourceUrl(originalSlug));
		await post(originalSlug, freshToken).expect(200);
	});

	it('does not recreate a connection row when an already-admitted request records use after a URL change', async () => {
		const oldSlug = serverSlug;
		const newSlug = `renamed-${uuidv7().slice(-8)}`;
		const oldToken = await tokenFor(member, resourceUrl(oldSlug));
		const emit = vi.spyOn(Container.get(EventService), 'emit');

		let lookupStarted!: () => void;
		const waitingForLookup = new Promise<void>((resolve) => (lookupStarted = resolve));
		let finishLookup!: (name: string) => void;
		vi.spyOn(Container.get(OAuthClientNamePort), 'getName').mockImplementation(async () => {
			lookupStarted();
			return await new Promise<string>((resolve) => (finishLookup = resolve));
		});

		// Calling `.then()` starts the supertest request immediately so it runs concurrently.
		const inFlight = post(oldSlug, oldToken).then((response) => response);
		await waitingForLookup;

		await changeUrl({ slug: newSlug });

		finishLookup('Claude Code');
		expect((await inFlight).statusCode).toBe(200);

		expect(await findMcpServerConnections(serverId)).toEqual([]);
		expect(emit).not.toHaveBeenCalledWith('mcp-server-connected', expect.anything());
	});

	it.each([
		['old URL', 1],
		['new URL', 2],
	] as const)(
		'rolls back the publish of a URL change when revoking %s tokens fails, and succeeds cleanly on retry',
		async (_label, failingCall) => {
			const oldSlug = serverSlug;
			const newSlug = `renamed-${uuidv7().slice(-8)}`;
			await tokenFor(member, resourceUrl(oldSlug));
			await tokenFor(member, resourceUrl(newSlug));
			const ds = Container.get(DataSource);
			const emit = vi.spyOn(Container.get(EventService), 'emit');
			const refreshTokens = Container.get(RefreshTokenPort);
			const realDelete = refreshTokens.deleteForResource.bind(refreshTokens);
			let calls = 0;
			const spy = vi
				.spyOn(refreshTokens, 'deleteForResource')
				.mockImplementation(async (resource, ctx) => {
					// The draft save also deletes the Test URL tokens. Count only the server URL deletes of the publish.
					if (resource.endsWith('/preview')) return await realDelete(resource, ctx);
					calls += 1;
					if (calls === failingCall) {
						throw new Error('transient token store failure');
					}
					return await realDelete(resource, ctx);
				});

			// The save keeps the new URL in the draft. The publish fails and rolls back.
			expect((await saveAndPublish({ slug: newSlug })).statusCode).toBe(500);

			// Both the URL move and token revocations rolled back; no event went out.
			await testServer.restlessAgent
				.get(`/.well-known/oauth-protected-resource/mcp-servers/${oldSlug}`)
				.expect(200);
			expect(await ds.getRepository(RefreshToken).countBy({ resource: resourceUrl(oldSlug) })).toBe(
				1,
			);
			expect(await ds.getRepository(RefreshToken).countBy({ resource: resourceUrl(newSlug) })).toBe(
				1,
			);
			expect(await ds.getRepository(AccessToken).countBy({ resource: resourceUrl(oldSlug) })).toBe(
				1,
			);
			expect(await ds.getRepository(AccessToken).countBy({ resource: resourceUrl(newSlug) })).toBe(
				1,
			);
			expect(emit).not.toHaveBeenCalledWith('mcp-server-url-changed', expect.anything());

			spy.mockRestore();

			// Retrying the publish commits atomically and revokes both old and new URL tokens.
			await changeUrl({ slug: newSlug });
			await testServer.restlessAgent
				.get(`/.well-known/oauth-protected-resource/mcp-servers/${newSlug}`)
				.expect(200);
			expect(await ds.getRepository(RefreshToken).countBy({ resource: resourceUrl(oldSlug) })).toBe(
				0,
			);
			expect(await ds.getRepository(RefreshToken).countBy({ resource: resourceUrl(newSlug) })).toBe(
				0,
			);
			expect(await ds.getRepository(AccessToken).countBy({ resource: resourceUrl(oldSlug) })).toBe(
				0,
			);
			expect(await ds.getRepository(AccessToken).countBy({ resource: resourceUrl(newSlug) })).toBe(
				0,
			);

			// A later name-only update passing the current slug keeps live tokens on the current URL.
			await tokenFor(member, resourceUrl(newSlug));
			await changeUrl({ name: 'Renamed Again', slug: newSlug });
			expect(await ds.getRepository(RefreshToken).countBy({ resource: resourceUrl(newSlug) })).toBe(
				1,
			);
			expect(await ds.getRepository(AccessToken).countBy({ resource: resourceUrl(newSlug) })).toBe(
				1,
			);
		},
	);
});

describe('Custom MCP server request metrics', () => {
	const recorded = () => vi.spyOn(mcpServerRequestMetrics(), 'recordRequest');

	it('counts initialize and tools/list as ok, and tracks the client once', async () => {
		const recordRequest = recorded();
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const token = await tokenFor(member, resourceUrl(serverSlug));

		const client = await connect(token);
		await client.listTools();
		await client.close();

		expect(recordRequest).toHaveBeenCalledWith(
			expect.objectContaining({ method: 'initialize', outcome: 'ok', serverId }),
		);
		expect(recordRequest).toHaveBeenCalledWith(
			expect.objectContaining({ method: 'tools/list', outcome: 'ok', serverId }),
		);
		const initialized = emit.mock.calls.filter(
			([name]) => name === 'mcp-server-client-initialized',
		);
		expect(initialized).toHaveLength(1);
		expect(initialized[0][1]).toMatchObject({
			serverId,
			userId: member.id,
			clientName: 'runtime-test',
			capabilities: expect.any(Array),
		});
	});

	it('keeps a request without a token apart from other refused tokens', async () => {
		const recordRequest = recorded();

		await post(serverSlug);

		expect(recordRequest).toHaveBeenCalledWith(
			expect.objectContaining({ method: 'tools/list', outcome: 'no_credential', serverId }),
		);
	});

	it('counts a token for another server as audience_mismatch', async () => {
		const recordRequest = recorded();
		const other = `other-tools-${uuidv7().slice(-8)}`;
		await createServer(other, '');
		const token = await tokenFor(member, resourceUrl(other));

		await post(serverSlug, token);

		expect(recordRequest).toHaveBeenCalledWith(
			expect.objectContaining({ outcome: 'audience_mismatch', serverId }),
		);
	});

	it('counts a person outside the project as forbidden', async () => {
		const recordRequest = recorded();
		const token = await tokenFor(outsider, resourceUrl(serverSlug));

		await post(serverSlug, token);

		expect(recordRequest).toHaveBeenCalledWith(
			expect.objectContaining({ outcome: 'forbidden', serverId }),
		);
	});

	it('counts an unknown server as not_found and the flag off as disabled', async () => {
		const recordRequest = recorded();
		const token = await tokenFor(member, resourceUrl(serverSlug));

		await post('no-such-server', token);
		setFlag(false);
		await post(serverSlug, token);
		setFlag(true);

		expect(recordRequest).toHaveBeenCalledWith(
			expect.objectContaining({ outcome: 'not_found', serverId: undefined }),
		);
		expect(recordRequest).toHaveBeenCalledWith(
			expect.objectContaining({ outcome: 'disabled', serverId: undefined }),
		);
	});

	it('counts a call to a tool that the server does not have as unknown_tool', async () => {
		const recordRequest = recorded();
		const token = await tokenFor(member, resourceUrl(serverSlug));
		const client = await connect(token);

		await expect(client.callTool({ name: 'no_such_tool', arguments: {} })).rejects.toThrow();
		await client.close();

		expect(recordRequest).toHaveBeenCalledWith(
			expect.objectContaining({
				method: 'tools/call',
				outcome: 'unknown_tool',
				serverId,
				rpcCode: -32602,
			}),
		);
	});

	it('counts a method that the server does not serve as rpc_error with its JSON-RPC code', async () => {
		const recordRequest = recorded();
		const token = await tokenFor(member, resourceUrl(serverSlug));

		const response = await testServer.restlessAgent
			.post(`/mcp-servers/${serverSlug}`)
			.set('Accept', 'application/json, text/event-stream')
			.set('Authorization', `Bearer ${token}`)
			.send({ jsonrpc: '2.0', id: 1, method: 'prompts/list', params: {} });

		expect(response.status).toBe(200);
		expect(recordRequest).toHaveBeenCalledWith(
			expect.objectContaining({
				method: 'prompts/list',
				outcome: 'rpc_error',
				serverId,
				rpcCode: -32601,
			}),
		);
	});

	it('records no JSON-RPC code for a request that succeeds', async () => {
		const recordRequest = recorded();
		const token = await tokenFor(member, resourceUrl(serverSlug));

		await post(serverSlug, token);

		expect(recordRequest).toHaveBeenCalledWith(
			expect.objectContaining({ method: 'tools/list', outcome: 'ok', rpcCode: undefined }),
		);
	});
});
