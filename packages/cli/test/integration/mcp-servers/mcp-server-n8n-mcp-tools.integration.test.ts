import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CUSTOM_MCP_SERVERS_FLAG, CUSTOM_MCP_SERVERS_FLAG_VARIANT } from '@n8n/api-types';
import {
	clearMcpServerTables,
	findMcpServer,
	findMcpServerTools,
} from '@n8n/backend-module-mcp-servers/testing';
import { EventService, PostHogClient } from '@n8n/backend-services';
import {
	createActiveWorkflow,
	createTeamProject,
	createWorkflow,
	linkUserToProject,
} from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import type { INode } from 'n8n-workflow';
import type { AddressInfo } from 'node:net';

import { McpServerApiKeyService } from '@/modules/mcp/mcp-api-key.service';
import { CUSTOM_MCP_SERVER_TOOLS } from '@/modules/mcp/mcp-scopes';
import { McpSettingsService } from '@/modules/mcp/mcp.settings.service';
import { createMember, createOwner } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';
import { mcpEndpoints } from '@test-integration/endpoint-groups/mcp';
import { mcpServersEndpoints } from '@test-integration/endpoint-groups/mcp-servers';

const testServer = setupTestServer({
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'mcp', 'mcp-servers'],
	endpointGroups: [mcpEndpoints, mcpServersEndpoints],
});

const SUB_WORKFLOW_TRIGGER: INode = {
	id: 'trigger',
	name: 'When Executed by Another Workflow',
	type: 'n8n-nodes-base.executeWorkflowTrigger',
	typeVersion: 1.1,
	position: [0, 0],
	parameters: {
		inputSource: 'workflowInputs',
		workflowInputs: { values: [{ name: 'owner_email', type: 'string' }] },
	},
};

let owner: User;
let viewer: User;
let chatUser: User;
let outsider: User;
let teamProject: Project;
let ownerKey: string;
let viewerKey: string;
let chatUserKey: string;
let outsiderKey: string;

function setFlag(on: boolean) {
	vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
		async (flag) =>
			on && flag === CUSTOM_MCP_SERVERS_FLAG ? CUSTOM_MCP_SERVERS_FLAG_VARIANT : undefined,
	);
}

function mcpEndpointUrl(): URL {
	const { port } = testServer.httpServer.address() as AddressInfo;
	return new URL(`http://127.0.0.1:${port}/mcp-server/http`);
}

async function withMcpClient<T>(apiKey: string, run: (client: Client) => Promise<T>): Promise<T> {
	const client = new Client({ name: 'Claude Code', version: '1.0.0' });
	const transport = new StreamableHTTPClientTransport(mcpEndpointUrl(), {
		requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
	});
	await client.connect(transport);
	try {
		return await run(client);
	} finally {
		await client.close();
	}
}

function parseResult(result: Awaited<ReturnType<Client['callTool']>>) {
	const text = (result.content as Array<{ type: string; text?: string }>).find(
		(item) => item.type === 'text',
	)?.text;
	return {
		isError: result.isError === true,
		data: text ? (JSON.parse(text) as Record<string, unknown>) : {},
	};
}

beforeAll(async () => {
	vi.mocked(Container.get(PostHogClient).getFeatureFlags).mockResolvedValue({});
	await Container.get(McpSettingsService).setEnabled(true);

	owner = await createOwner();
	viewer = await createMember();
	outsider = await createMember();
	teamProject = await createTeamProject('Sales', owner);
	await linkUserToProject(viewer, teamProject, 'project:viewer');
	chatUser = await createMember();
	await linkUserToProject(chatUser, teamProject, 'project:chatUser');

	const apiKeys = Container.get(McpServerApiKeyService);
	ownerKey = (await apiKeys.createMcpServerApiKey(owner)).apiKey;
	viewerKey = (await apiKeys.createMcpServerApiKey(viewer)).apiKey;
	chatUserKey = (await apiKeys.createMcpServerApiKey(chatUser)).apiKey;
	outsiderKey = (await apiKeys.createMcpServerApiKey(outsider)).apiKey;
});

beforeEach(async () => {
	await clearMcpServerTables();
	setFlag(true);
});

afterAll(async () => {
	await Container.get(McpSettingsService).setEnabled(false);
});

describe('n8n MCP tools for custom MCP servers', () => {
	it('exposes all custom MCP server tools when the flag is on and hides them when off', async () => {
		const whenOn = await withMcpClient(ownerKey, async (client) => {
			const { tools } = await client.listTools();
			return new Set(tools.map((t) => t.name));
		});
		for (const name of CUSTOM_MCP_SERVER_TOOLS) {
			expect(whenOn).toContain(name);
		}

		setFlag(false);
		const whenOff = await withMcpClient(ownerKey, async (client) => {
			const { tools } = await client.listTools();
			return new Set(tools.map((t) => t.name));
		});
		for (const name of CUSTOM_MCP_SERVER_TOOLS) {
			expect(whenOff).not.toContain(name);
		}
	});

	it('creates a server, discovers workflow candidates, adds and updates a tool, and deletes the server', async () => {
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const publishedWorkflow = await createActiveWorkflow(
			{
				name: 'Pipeline Summary',
				nodes: [SUB_WORKFLOW_TRIGGER],
				connections: {},
				settings: { callerPolicy: 'workflowsFromSameOwner' },
			},
			teamProject,
		);
		const draftWorkflow = await createWorkflow(
			{
				name: 'Draft Pipeline',
				nodes: [SUB_WORKFLOW_TRIGGER],
				connections: {},
			},
			teamProject,
		);

		await withMcpClient(ownerKey, async (client) => {
			// Create
			const created = parseResult(
				await client.callTool({
					name: 'create_custom_mcp_server',
					arguments: {
						projectId: teamProject.id,
						name: 'Sales Tools',
						description: 'Pipeline numbers for the sales team.',
					},
				}),
			);
			expect(created.isError).toBe(false);
			const server = created.data.server as {
				id: string;
				slug: string;
				serverUrl: string;
				editorUrl: string;
			};
			expect(server.slug).toBe('sales-tools');
			expect(server.serverUrl).toContain('/mcp-servers/sales-tools');
			expect(server.editorUrl).toContain(`/projects/${teamProject.id}/mcp-servers/${server.id}`);
			expect(emit).toHaveBeenCalledWith(
				'mcp-server-created',
				expect.objectContaining({ serverId: server.id, projectId: teamProject.id, source: 'mcp' }),
			);

			// List candidates (usable only vs includeUnusable)
			const usableOnly = parseResult(
				await client.callTool({
					name: 'list_custom_mcp_server_tool_candidates',
					arguments: { projectId: teamProject.id, serverId: server.id },
				}),
			);
			expect(usableOnly.isError).toBe(false);
			expect(usableOnly.data.candidates).toEqual([
				expect.objectContaining({ workflowId: publishedWorkflow.id, reason: null }),
			]);
			expect(usableOnly.data.unusableLeftOut).toBeGreaterThanOrEqual(1);

			const withUnusable = parseResult(
				await client.callTool({
					name: 'list_custom_mcp_server_tool_candidates',
					arguments: {
						projectId: teamProject.id,
						serverId: server.id,
						includeUnusable: true,
					},
				}),
			);
			expect(withUnusable.data.candidates).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ workflowId: publishedWorkflow.id, reason: null }),
					expect.objectContaining({ workflowId: draftWorkflow.id, reason: 'not_published' }),
				]),
			);

			// Add workflow tool with custom text & input description
			const added = parseResult(
				await client.callTool({
					name: 'add_custom_mcp_server_workflow_tools',
					arguments: {
						projectId: teamProject.id,
						serverId: server.id,
						workflowIds: [publishedWorkflow.id],
						toolName: 'get_pipeline_summary',
						description: 'Returns open deals for a sales owner.',
						inputDescriptions: { owner_email: 'Sales owner email address' },
					},
				}),
			);
			expect(added.isError).toBe(false);
			const [tool] = added.data.tools as Array<{ id: string; toolName: string }>;
			expect(tool.toolName).toBe('get_pipeline_summary');
			expect(emit).toHaveBeenCalledWith(
				'mcp-server-tool-added',
				expect.objectContaining({ serverId: server.id, toolKind: 'workflow', source: 'mcp' }),
			);

			// Inspect tool details
			const toolDetail = parseResult(
				await client.callTool({
					name: 'get_custom_mcp_server',
					arguments: { projectId: teamProject.id, serverId: server.id, toolId: tool.id },
				}),
			);
			expect(toolDetail.isError).toBe(false);
			expect(toolDetail.data.tool).toMatchObject({
				id: tool.id,
				sourceName: 'Pipeline Summary',
				inputs: [
					{
						name: 'owner_email',
						type: 'string',
						mode: 'ai',
						description: 'Sales owner email address',
						required: false,
					},
				],
			});

			// Update tool text and pin fixed value
			const updatedTool = parseResult(
				await client.callTool({
					name: 'update_custom_mcp_server_tool',
					arguments: {
						projectId: teamProject.id,
						serverId: server.id,
						toolId: tool.id,
						description: 'Updated description for pipeline summary.',
						inputs: { owner_email: { mode: 'fixed', value: 'maya@example.com' } },
					},
				}),
			);
			expect(updatedTool.isError).toBe(false);
			expect(updatedTool.data.tool).toMatchObject({
				description: 'Updated description for pipeline summary.',
			});

			// Update server metadata
			const updatedServer = parseResult(
				await client.callTool({
					name: 'update_custom_mcp_server',
					arguments: {
						projectId: teamProject.id,
						serverId: server.id,
						name: 'RevOps Tools',
					},
				}),
			);
			expect(updatedServer.isError).toBe(false);
			expect(updatedServer.data.server).toMatchObject({ name: 'RevOps Tools' });

			// List servers reflects updated name & tool count
			const listed = parseResult(
				await client.callTool({
					name: 'list_custom_mcp_servers',
					arguments: { projectId: teamProject.id },
				}),
			);
			expect(listed.isError).toBe(false);
			expect(listed.data.servers).toEqual([
				expect.objectContaining({ id: server.id, name: 'RevOps Tools', toolCount: 1 }),
			]);

			// Remove tool
			const removed = parseResult(
				await client.callTool({
					name: 'remove_custom_mcp_server_tool',
					arguments: { projectId: teamProject.id, serverId: server.id, toolId: tool.id },
				}),
			);
			expect(removed.isError).toBe(false);
			expect(await findMcpServerTools(server.id)).toHaveLength(0);

			// Delete server
			const deleted = parseResult(
				await client.callTool({
					name: 'delete_custom_mcp_server',
					arguments: { projectId: teamProject.id, serverId: server.id },
				}),
			);
			expect(deleted.isError).toBe(false);
			expect((await findMcpServer(server.id))?.deletedAt).not.toBeNull();
		});
	});

	it('enforces project RBAC scopes for viewers and outsiders and defaults to personal project', async () => {
		// Owner creates a server in the team project
		const serverId = await withMcpClient(ownerKey, async (client) => {
			const res = parseResult(
				await client.callTool({
					name: 'create_custom_mcp_server',
					arguments: { projectId: teamProject.id, name: 'Team Server' },
				}),
			);
			return (res.data.server as { id: string }).id;
		});

		// Viewer can read, cannot create or delete in the team project
		await withMcpClient(viewerKey, async (client) => {
			const readRes = parseResult(
				await client.callTool({
					name: 'get_custom_mcp_server',
					arguments: { projectId: teamProject.id, serverId },
				}),
			);
			expect(readRes.isError).toBe(false);

			const createRes = parseResult(
				await client.callTool({
					name: 'create_custom_mcp_server',
					arguments: { projectId: teamProject.id, name: 'Viewer Server' },
				}),
			);
			expect(createRes.isError).toBe(true);

			const deleteRes = parseResult(
				await client.callTool({
					name: 'delete_custom_mcp_server',
					arguments: { projectId: teamProject.id, serverId },
				}),
			);
			expect(deleteRes.isError).toBe(true);
		});

		// Outsider cannot read the team server, but can create one in their personal project by omitting projectId
		await withMcpClient(outsiderKey, async (client) => {
			const readTeam = parseResult(
				await client.callTool({
					name: 'get_custom_mcp_server',
					arguments: { projectId: teamProject.id, serverId },
				}),
			);
			expect(readTeam.isError).toBe(true);

			const personal = parseResult(
				await client.callTool({
					name: 'create_custom_mcp_server',
					arguments: { name: 'My Personal Server' },
				}),
			);
			expect(personal.isError).toBe(false);
			expect(personal.data.server).toMatchObject({
				slug: 'my-personal-server',
				projectType: 'personal',
			});
		});
	});

	it('refuses tool changes on a team server to viewers and chat users', async () => {
		const workflow = await createActiveWorkflow(
			{
				name: 'Pipeline Summary',
				nodes: [SUB_WORKFLOW_TRIGGER],
				connections: {},
				settings: { callerPolicy: 'workflowsFromSameOwner' },
			},
			teamProject,
		);
		const { serverId, toolId } = await withMcpClient(ownerKey, async (client) => {
			const created = parseResult(
				await client.callTool({
					name: 'create_custom_mcp_server',
					arguments: { projectId: teamProject.id, name: 'Team Server' },
				}),
			);
			const id = (created.data.server as { id: string }).id;
			const added = parseResult(
				await client.callTool({
					name: 'add_custom_mcp_server_workflow_tools',
					arguments: { projectId: teamProject.id, serverId: id, workflowIds: [workflow.id] },
				}),
			);
			expect(added.isError).toBe(false);
			const [tool] = added.data.tools as Array<{ id: string }>;
			return { serverId: id, toolId: tool.id };
		});
		const server = { projectId: teamProject.id, serverId };
		const calls = [
			{
				name: 'add_custom_mcp_server_workflow_tools',
				arguments: { ...server, workflowIds: [workflow.id] },
			},
			{ name: 'add_custom_mcp_server_agent_tool', arguments: { ...server, agentId: 'agent-1' } },
			{
				name: 'add_custom_mcp_server_node_tool',
				arguments: {
					...server,
					node: {
						name: 'Date Time',
						nodeType: 'n8n-nodes-base.dateTimeTool',
						nodeTypeVersion: 2,
						nodeParameters: {},
					},
				},
			},
			{
				name: 'update_custom_mcp_server_tool',
				arguments: { ...server, toolId, toolName: 'renamed' },
			},
			{ name: 'remove_custom_mcp_server_tool', arguments: { ...server, toolId } },
		];

		for (const apiKey of [viewerKey, chatUserKey]) {
			await withMcpClient(apiKey, async (client) => {
				for (const call of calls) {
					const result = parseResult(await client.callTool(call));
					expect(result.isError, call.name).toBe(true);
					expect(result.data.error, call.name).toContain('You do not have permission');
				}
			});
		}

		const tools = await findMcpServerTools(serverId);
		expect(tools).toHaveLength(1);
		expect(tools[0]).toMatchObject({ id: toolId, toolName: 'pipeline_summary' });
	});

	it('includes custom MCP server scopes in OAuth discovery metadata only when the flag is on', async () => {
		setFlag(true);
		const prWhenOn = await testServer.restlessAgent.get(
			'/.well-known/oauth-protected-resource/mcp-server/http',
		);
		const asWhenOn = await testServer.restlessAgent.get('/.well-known/oauth-authorization-server');
		expect(prWhenOn.statusCode).toBe(200);
		expect(asWhenOn.statusCode).toBe(200);
		expect(prWhenOn.body.scopes_supported).toEqual(
			expect.arrayContaining(['mcpServer:read', 'mcpServer:write']),
		);
		expect(asWhenOn.body.scopes_supported).toEqual(
			expect.arrayContaining(['mcpServer:read', 'mcpServer:write']),
		);

		setFlag(false);
		const prWhenOff = await testServer.restlessAgent.get(
			'/.well-known/oauth-protected-resource/mcp-server/http',
		);
		const asWhenOff = await testServer.restlessAgent.get('/.well-known/oauth-authorization-server');
		expect(prWhenOff.statusCode).toBe(200);
		expect(asWhenOff.statusCode).toBe(200);
		expect(prWhenOff.body.scopes_supported).not.toContain('mcpServer:read');
		expect(prWhenOff.body.scopes_supported).not.toContain('mcpServer:write');
		expect(asWhenOff.body.scopes_supported).not.toContain('mcpServer:read');
		expect(asWhenOff.body.scopes_supported).not.toContain('mcpServer:write');
	});
});
