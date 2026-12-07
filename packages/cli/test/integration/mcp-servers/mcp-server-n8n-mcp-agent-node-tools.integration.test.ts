import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CUSTOM_MCP_SERVERS_FLAG, CUSTOM_MCP_SERVERS_FLAG_VARIANT } from '@n8n/api-types';
import { clearMcpServerTables, findMcpServerTools } from '@n8n/backend-module-mcp-servers/testing';
import { PostHogClient } from '@n8n/backend-services';
import {
	createTeamProject,
	linkUserToProject,
	randomCredentialPayload,
	testModules,
} from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import {
	NodeConnectionTypes,
	type IExecuteFunctions,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';
import type { AddressInfo } from 'node:net';
import { v7 as uuidv7 } from 'uuid';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { McpServerApiKeyService } from '@/modules/mcp/mcp-api-key.service';
import { McpSettingsService } from '@/modules/mcp/mcp.settings.service';
import { AgentHistoryRepository } from '@/modules/agents/repositories/agent-history.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';

import { createAgent } from '../shared/db/agents';
import { saveCredential } from '../shared/db/credentials';
import { createMember, createOwner } from '../shared/db/users';
import * as utils from '../shared/utils/';
import { mcpEndpoints } from '@test-integration/endpoint-groups/mcp';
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

beforeAll(async () => {
	await testModules.loadModules(['agents']);
});

const testServer = utils.setupTestServer({
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'mcp', 'mcp-servers'],
	endpointGroups: [mcpEndpoints, mcpServersEndpoints],
});

let owner: User;
let editor: User;
let project: Project;
let editorKey: string;

function greetNode(parameters: Record<string, unknown> = {}) {
	return {
		name: 'Greet a person',
		nodeType: 'n8n-nodes-base.greet',
		nodeTypeVersion: 1,
		nodeParameters: {
			name: "={{ $fromAI('name', 'The name of the person', 'string') }}",
			descriptionType: 'manual',
			toolDescription: 'Greets one person by name.',
			...parameters,
		},
	};
}

async function createPublishedAgent(name: string) {
	const agent = await createAgent({ name, projectId: project.id, integrations: [] });
	const versionId = uuidv7();
	await Container.get(AgentHistoryRepository).saveVersion(
		{
			agentId: agent.id,
			versionId,
			schema: {
				name,
				description: 'Writes on-brand posts.',
				model: '',
				instructions: 'You write posts for the marketing team.',
			} as never,
			tools: {},
			savedBy: 'Test',
		},
		{},
	);
	await Container.get(AgentRepository).update({ id: agent.id }, { activeVersionId: versionId });
	return agent;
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

async function callTool(client: Client, name: string, args: Record<string, unknown>) {
	const result = await client.callTool({ name, arguments: args });
	const text = (result.content as Array<{ type: string; text?: string }>).find(
		(item) => item.type === 'text',
	)?.text;
	return {
		isError: result.isError === true,
		data: text ? (JSON.parse(text) as Record<string, unknown>) : {},
	};
}

beforeAll(async () => {
	await utils.initNodeTypes({
		'n8n-nodes-base.greet': { type: new GreetTool(), sourcePath: '' },
	});
	vi.mocked(Container.get(PostHogClient).getFeatureFlags).mockResolvedValue({});
	await Container.get(McpSettingsService).setEnabled(true);

	owner = await createOwner();
	editor = await createMember();
	project = await createTeamProject('Marketing', owner);
	await linkUserToProject(editor, project, 'project:editor');
	editorKey = (await Container.get(McpServerApiKeyService).createMcpServerApiKey(editor)).apiKey;
});

beforeEach(async () => {
	await clearMcpServerTables();
	// The MCP handshake asks the node catalog to rebuild the node registry. The
	// node loader of initNodeTypes is a mock that cannot rebuild, and a rebuild
	// would drop the test node.
	const loadNodesAndCredentials = Container.get(LoadNodesAndCredentials);
	vi.spyOn(loadNodesAndCredentials, 'postProcessLoaders').mockResolvedValue();
	vi.spyOn(loadNodesAndCredentials, 'collectTypes').mockResolvedValue({
		nodes: [],
		credentials: [],
	});
	vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
		async (flag) =>
			flag === CUSTOM_MCP_SERVERS_FLAG ? CUSTOM_MCP_SERVERS_FLAG_VARIANT : undefined,
	);
});

afterAll(async () => {
	await Container.get(McpSettingsService).setEnabled(false);
});

describe('n8n MCP tools for agent and node tools of custom MCP servers', () => {
	it('adds a published agent once and refuses a duplicate or an unpublished agent', async () => {
		const published = await createPublishedAgent('Copywriter');
		const draft = await createAgent({
			name: 'Draft agent',
			projectId: project.id,
			integrations: [],
		});

		await withMcpClient(editorKey, async (client) => {
			const created = await callTool(client, 'create_custom_mcp_server', {
				projectId: project.id,
				name: 'Marketing tools',
			});
			const serverId = (created.data.server as { id: string }).id;
			const server = { projectId: project.id, serverId };

			const added = await callTool(client, 'add_custom_mcp_server_agent_tool', {
				...server,
				agentId: published.id,
			});
			expect(added.isError).toBe(false);
			expect(added.data.tool).toMatchObject({
				kind: 'agent',
				targetId: published.id,
				toolName: 'copywriter',
				brokenReason: null,
			});

			const duplicate = await callTool(client, 'add_custom_mcp_server_agent_tool', {
				...server,
				agentId: published.id,
			});
			expect(duplicate.isError).toBe(true);
			expect(duplicate.data.error).toBe(
				`The server already has the agent "${published.id}" as a tool.`,
			);

			const unpublished = await callTool(client, 'add_custom_mcp_server_agent_tool', {
				...server,
				agentId: draft.id,
			});
			expect(unpublished.isError).toBe(true);
			expect(unpublished.data.error).toBe(
				`The agent "${draft.id}" cannot be a tool: not_published.`,
			);

			const allowedDraft = await callTool(client, 'add_custom_mcp_server_agent_tool', {
				...server,
				agentId: draft.id,
				allowDraft: true,
			});
			expect(allowedDraft.isError).toBe(false);
			expect(allowedDraft.data.tool).toMatchObject({ brokenReason: 'not_published' });

			expect(await findMcpServerTools(serverId)).toHaveLength(2);
		});
	});

	it('adds and updates a node tool and refuses a credential from another project', async () => {
		const ownersCredential = await saveCredential(randomCredentialPayload({ type: 'greetApi' }), {
			user: owner,
			role: 'credential:owner',
		});

		await withMcpClient(editorKey, async (client) => {
			const created = await callTool(client, 'create_custom_mcp_server', {
				projectId: project.id,
				name: 'Support tools',
			});
			const serverId = (created.data.server as { id: string }).id;
			const server = { projectId: project.id, serverId };

			const added = await callTool(client, 'add_custom_mcp_server_node_tool', {
				...server,
				node: greetNode(),
			});
			expect(added.isError).toBe(false);
			const tool = added.data.tool as { id: string };
			expect(added.data.tool).toMatchObject({
				kind: 'node',
				toolName: 'greet_a_person',
				description: 'Greets one person by name.',
				nodeName: 'Greet a person',
				nodeType: 'n8n-nodes-base.greet',
			});

			const updated = await callTool(client, 'update_custom_mcp_server_tool', {
				...server,
				toolId: tool.id,
				node: greetNode({ toolDescription: 'Greets a customer by name.' }),
			});
			expect(updated.isError).toBe(false);
			expect(updated.data.tool).toMatchObject({
				id: tool.id,
				description: 'Greets a customer by name.',
			});

			const refused = await callTool(client, 'add_custom_mcp_server_node_tool', {
				...server,
				node: {
					...greetNode(),
					name: 'Greet with a credential',
					credentials: { greetApi: { id: ownersCredential.id, name: ownersCredential.name } },
				},
			});
			expect(refused.isError).toBe(true);
			expect(refused.data.error).toBe(
				`Credential "${ownersCredential.id}" is missing or inaccessible.`,
			);

			const stored = await findMcpServerTools(serverId);
			expect(stored).toHaveLength(1);
			expect(stored[0].toolData).toMatchObject({
				node: { nodeParameters: { toolDescription: 'Greets a customer by name.' } },
			});
		});
	});
});
