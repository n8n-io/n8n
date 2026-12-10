import type { McpServerNodeTool, McpServerToolResponse } from '@n8n/api-types';
import {
	createTeamProject,
	linkUserToProject,
	randomCredentialPayload,
} from '@n8n/backend-test-utils';
import {
	clearMcpServerTables,
	createMcpServer,
	createMcpServerTool,
	findMcpServerTools,
} from '@n8n/backend-module-mcp-servers/testing';
import { PostHogClient } from '@n8n/backend-services';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import {
	NodeConnectionTypes,
	type IExecuteFunctions,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';
import { v7 as uuidv7 } from 'uuid';

import { saveCredential } from '../shared/db/credentials';
import { createMember, createOwner } from '../shared/db/users';
import * as utils from '../shared/utils/';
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

const testServer = utils.setupTestServer({
	endpointGroups: [mcpServersEndpoints],
	modules: ['mcp-servers'],
});

let owner: User;
let editor: User;
let viewer: User;
let chatUser: User;
let project: Project;

function node(overrides: Partial<McpServerNodeTool> = {}): McpServerNodeTool {
	return {
		name: 'Greet a person',
		nodeType: 'n8n-nodes-base.greet',
		nodeTypeVersion: 1,
		nodeParameters: {
			name: "={{ $fromAI('name', 'The name of the person', 'string') }}",
			descriptionType: 'manual',
			toolDescription: 'Greets one person by name.',
		},
		...overrides,
	};
}

function enableFlag(on = true) {
	vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
		async (flag) => (on && flag === '155_custom_mcp_servers' ? 'test' : undefined),
	);
}

async function createServer() {
	const id = uuidv7();
	await createMcpServer({
		id,
		projectId: project.id,
		name: 'Team tools',
		slug: `team-tools-${id.slice(-8)}`,
		description: '',
	});
	return id;
}

const base = (serverId: string) => `/projects/${project.id}/mcp-servers/${serverId}`;

beforeAll(async () => {
	await utils.initNodeTypes({
		'n8n-nodes-base.greet': { type: new GreetTool(), sourcePath: '' },
	});
	owner = await createOwner();
	editor = await createMember();
	viewer = await createMember();
	chatUser = await createMember();
});

beforeEach(async () => {
	await clearMcpServerTables();
	project = await createTeamProject('Support', owner);
	await linkUserToProject(editor, project, 'project:editor');
	await linkUserToProject(viewer, project, 'project:viewer');
	await linkUserToProject(chatUser, project, 'project:chatUser');
	enableFlag();
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('POST /projects/:projectId/mcp-servers/:serverId/node-tools', () => {
	it('adds the node with a tool name from the node name and the Tool Description', async () => {
		const serverId = await createServer();
		await createMcpServerTool({
			id: uuidv7(),
			serverId,
			kind: 'workflow',
			targetId: uuidv7(),
			toolName: 'greet_a_person',
			description: '',
			draftSource: 'defaults',
			toolData: null,
			position: 0,
		});

		const response = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/node-tools`)
			.send({ node: node() })
			.expect(200);

		const tool: McpServerToolResponse = response.body.data;
		expect(tool).toMatchObject({
			kind: 'node',
			targetId: null,
			toolName: 'greet_a_person_2',
			nodeName: 'Greet a person',
			description: 'Greets one person by name.',
			position: 1,
			brokenReason: null,
		});
		const [, saved] = await findMcpServerTools(serverId);
		expect(saved.toolData).toEqual({ node: node() });
	});

	it('refuses viewers and chat users, and answers 404 when the flag is off', async () => {
		const serverId = await createServer();

		for (const user of [viewer, chatUser]) {
			await testServer
				.authAgentFor(user)
				.post(`${base(serverId)}/node-tools`)
				.send({ node: node() })
				.expect(403);
		}
		enableFlag(false);
		await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/node-tools`)
			.send({ node: node() })
			.expect(404);
		expect(await findMcpServerTools(serverId)).toEqual([]);
	});

	it('refuses a credential that the builder cannot use', async () => {
		const serverId = await createServer();
		const ownersCredential = await saveCredential(randomCredentialPayload({ type: 'greetApi' }), {
			user: owner,
			role: 'credential:owner',
		});

		const response = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/node-tools`)
			.send({
				node: node({
					credentials: { greetApi: { id: ownersCredential.id, name: ownersCredential.name } },
				}),
			})
			.expect(400);

		expect(response.body.message).toBe(
			`Credential "${ownersCredential.id}" is missing or inaccessible.`,
		);
		expect(await findMcpServerTools(serverId)).toEqual([]);
	});

	it('accepts a credential of the project', async () => {
		const serverId = await createServer();
		const credential = await saveCredential(randomCredentialPayload({ type: 'greetApi' }), {
			project,
			role: 'credential:owner',
		});

		await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/node-tools`)
			.send({
				node: node({ credentials: { greetApi: { id: credential.id, name: credential.name } } }),
			})
			.expect(200);
	});

	it('refuses a node type that cannot be a tool, and an unknown body field', async () => {
		const serverId = await createServer();

		for (const nodeType of [
			'n8n-nodes-base.unknown',
			'@n8n/n8n-nodes-langchain.toolWorkflow',
			'@n8n/n8n-nodes-langchain.mcpClientTool',
		]) {
			await testServer
				.authAgentFor(editor)
				.post(`${base(serverId)}/node-tools`)
				.send({ node: node({ nodeType }) })
				.expect(400);
		}
		await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/node-tools`)
			.send({ node: { ...node(), position: [0, 0] } })
			.expect(400);
	});

	it('refuses an HTTP Request URL with an expression', async () => {
		const serverId = await createServer();

		const response = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/node-tools`)
			.send({
				node: node({
					nodeType: 'n8n-nodes-base.httpRequestTool',
					nodeParameters: { url: "={{ 'https://api.example.com/' + $json.path }}" },
				}),
			})
			.expect(400);

		expect(response.body.message).toBe('The URL of an HTTP Request tool must be a fixed value.');
	});
});

describe('PUT /projects/:projectId/mcp-servers/:serverId/node-tools/:toolId', () => {
	async function addNodeTool(serverId: string) {
		const response = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/node-tools`)
			.send({ node: node() })
			.expect(200);
		const tool: McpServerToolResponse = response.body.data;
		return tool;
	}

	it('keeps the tool name on a parameter change, and renames the tool with the node', async () => {
		const serverId = await createServer();
		const tool = await addNodeTool(serverId);
		const changed = node({
			nodeParameters: { name: 'Ada', descriptionType: 'manual', toolDescription: 'Greets Ada.' },
		});

		const kept = await testServer
			.authAgentFor(editor)
			.put(`${base(serverId)}/node-tools/${tool.id}`)
			.send({ node: changed })
			.expect(200);
		expect(kept.body.data).toMatchObject({
			toolName: 'greet_a_person',
			description: 'Greets Ada.',
		});

		const renamed = await testServer
			.authAgentFor(editor)
			.put(`${base(serverId)}/node-tools/${tool.id}`)
			.send({ node: { ...changed, name: 'Say hello' } })
			.expect(200);
		expect(renamed.body.data.toolName).toBe('say_hello');

		const detail = await testServer
			.authAgentFor(viewer)
			.get(`${base(serverId)}/tools/${tool.id}`)
			.expect(200);
		expect(detail.body.data.node).toEqual({ ...changed, name: 'Say hello' });
	});

	it('refuses viewers and chat users, a text edit through the generic tool route, and answers 404 when the flag is off', async () => {
		const serverId = await createServer();
		const tool = await addNodeTool(serverId);

		for (const user of [viewer, chatUser]) {
			await testServer
				.authAgentFor(user)
				.put(`${base(serverId)}/node-tools/${tool.id}`)
				.send({ node: node() })
				.expect(403);
		}
		await testServer
			.authAgentFor(editor)
			.patch(`${base(serverId)}/tools/${tool.id}`)
			.send({ toolName: 'other_name' })
			.expect(400);
		enableFlag(false);
		await testServer
			.authAgentFor(editor)
			.put(`${base(serverId)}/node-tools/${tool.id}`)
			.send({ node: node() })
			.expect(404);
	});
});
