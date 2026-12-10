import type { McpServerConnector, McpToolPermissions } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { BadRequestError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type { McpServer } from '../database/entities/mcp-server.entity';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import type { McpServerRepository } from '../database/repositories/mcp-server.repository';
import type { ConnectorTool } from '../ports/connector-tool.port';
import { McpServerToolsService } from '../services/mcp-server-tools.service';
import { CONNECTOR_INSTRUCTIONS_MAX_LENGTH } from '../utils/mcp-server-connector';
import { mockMcpServerPorts } from './test-utils/ports';

const PROJECT_ID = 'project-1';
const SERVER_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a01';
const TOOL_ID = '0193f6a0-0000-7000-8000-000000000001';
const ACTOR = { userId: 'user-1', source: 'ui' } as const;
const USER = mock<User>({ id: 'user-1' });

function notion(): McpServerConnector {
	return {
		name: 'notion',
		url: 'https://mcp.notion.com/mcp',
		transport: 'streamableHttp',
		authentication: 'notionMcpOAuth2Api',
		credential: 'cred-1',
		metadata: { nodeTypeName: '@n8n/mcp-registry.notion' },
		toolPermissions: { categories: { read: 'always_allow', write: 'blocked' } },
	};
}

const SEARCH: ConnectorTool = {
	name: 'notion-search',
	description: 'Search the workspace.',
	inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
	annotations: { readOnlyHint: true },
	category: 'read',
};
const CREATE_PAGES: ConnectorTool = {
	name: 'notion-create-pages',
	description: 'Create pages.',
	inputSchema: { type: 'object' },
	annotations: { readOnlyHint: false },
	category: 'write',
};
const MOVE_PAGES: ConnectorTool = { ...CREATE_PAGES, name: 'notion-move-pages' };
const INSTRUCTIONS = 'Search before you create a page.';

function toolRow(overrides: Partial<McpServerTool> = {}): McpServerTool {
	return Object.assign(mock<McpServerTool>(), {
		id: TOOL_ID,
		serverId: SERVER_ID,
		kind: 'connector',
		targetId: null,
		toolName: 'notion',
		description: '',
		draftSource: 'defaults',
		toolData: { connector: notion(), tools: [SEARCH, CREATE_PAGES] },
		position: 0,
		createdAt: new Date(),
		updatedAt: new Date(),
		...overrides,
	});
}

function setup(existing: McpServerTool[] = []) {
	const servers = mock<McpServerRepository>();
	const tools = mock<McpServerToolRepository>();
	const ports = mockMcpServerPorts();
	const events = mock<EventService>();
	servers.findInProject.mockResolvedValue(mock<McpServer>({ id: SERVER_ID }));
	tools.listByServer.mockResolvedValue(existing);
	tools.findInServer.mockImplementation(
		async (_serverId, toolId) => existing.find((tool) => tool.id === toolId) ?? null,
	);
	tools.addConnector.mockImplementation(async (serverId, toolData) =>
		toolRow({ serverId, toolName: toolData.connector.name, toolData }),
	);
	tools.updateInServer.mockImplementation(async (serverId, toolId, changes) =>
		toolRow({ serverId, id: toolId, ...changes }),
	);
	ports.connectors.check.mockResolvedValue({ ok: true });
	ports.connectors.unavailableReason.mockResolvedValue(null);
	ports.connectors.credentialName.mockResolvedValue(null);
	ports.connectors.discover.mockResolvedValue({
		status: 'connected',
		tools: [SEARCH, CREATE_PAGES],
		instructions: INSTRUCTIONS,
	});
	const service = new McpServerToolsService(
		servers,
		tools,
		ports.workflows,
		ports.textDrafts,
		events,
		mock<Logger>(),
		ports.agents,
		ports.nodes,
		ports.skills,
		ports.connectors,
	);
	return { service, tools, connectors: ports.connectors, events };
}

describe('McpServerToolsService.addConnectorTool', () => {
	it('connects to the MCP server and saves the connector with its tools and instructions', async () => {
		const { service, tools, connectors, events } = setup();

		const response = await service.addConnectorTool(USER, PROJECT_ID, SERVER_ID, notion(), ACTOR);

		const { name: _name, toolPermissions: _permissions, ...connection } = notion();
		expect(connectors.discover).toHaveBeenCalledWith(USER, PROJECT_ID, connection);
		expect(tools.addConnector).toHaveBeenCalledWith(SERVER_ID, {
			connector: notion(),
			tools: [SEARCH, CREATE_PAGES],
			instructions: INSTRUCTIONS,
		});
		expect(response).toMatchObject({
			kind: 'connector',
			toolName: 'notion',
			connector: notion(),
			connectorTools: [
				{ name: 'notion-search', description: 'Search the workspace.', category: 'read' },
				{ name: 'notion-create-pages', description: 'Create pages.', category: 'write' },
			],
			connectorInstructions: INSTRUCTIONS,
			brokenReason: null,
		});
		expect(response.connectorTools?.[0]).not.toHaveProperty('inputSchema');
		expect(events.emit).toHaveBeenCalledWith('mcp-server-tool-added', {
			...ACTOR,
			serverId: SERVER_ID,
			toolId: TOOL_ID,
			toolKind: 'connector',
			draftSource: 'defaults',
		});
	});

	it('keeps the first part of long instructions', async () => {
		const { service, tools, connectors } = setup();
		connectors.discover.mockResolvedValue({
			status: 'connected',
			tools: [SEARCH],
			instructions: `  ${'a'.repeat(CONNECTOR_INSTRUCTIONS_MAX_LENGTH + 10)}`,
		});

		await service.addConnectorTool(USER, PROJECT_ID, SERVER_ID, notion(), ACTOR);

		expect(tools.addConnector).toHaveBeenCalledWith(
			SERVER_ID,
			expect.objectContaining({ instructions: 'a'.repeat(CONNECTOR_INSTRUCTIONS_MAX_LENGTH) }),
		);
	});

	it('saves nothing when n8n cannot connect, for example without a usable credential', async () => {
		const { service, tools, connectors } = setup();
		connectors.discover.mockResolvedValue({
			status: 'disconnected',
			message: 'The credential is missing, or you cannot use it.',
		});

		const adding = service.addConnectorTool(USER, PROJECT_ID, SERVER_ID, notion(), ACTOR);

		await expect(adding).rejects.toThrow(BadRequestError);
		await expect(adding).rejects.toThrow(
			'Could not connect to the MCP server: The credential is missing, or you cannot use it.',
		);
		expect(tools.addConnector).not.toHaveBeenCalled();
	});
});

describe('McpServerToolsService.discoverConnector', () => {
	it('lists the tools without their input schemas, with the instructions', async () => {
		const { service } = setup();
		const { name: _name, toolPermissions: _permissions, ...connection } = notion();

		const discovery = await service.discoverConnector(USER, PROJECT_ID, SERVER_ID, connection);

		expect(discovery).toEqual({
			status: 'connected',
			tools: [
				{ name: 'notion-search', description: 'Search the workspace.', category: 'read' },
				{ name: 'notion-create-pages', description: 'Create pages.', category: 'write' },
			],
			instructions: INSTRUCTIONS,
		});
	});
});

describe('McpServerToolsService.updateConnectorTool', () => {
	function withoutName({ name: _name, ...rest }: McpServerConnector) {
		return rest;
	}

	const allowCreatePages: McpToolPermissions = {
		categories: { read: 'always_allow', write: 'blocked' },
		tools: { 'notion-create-pages': 'always_allow' },
	};

	it('saves new tool permissions with the tools that the MCP server has now', async () => {
		const { service, tools, connectors, events } = setup([toolRow()]);
		connectors.discover.mockResolvedValue({
			status: 'connected',
			tools: [SEARCH, CREATE_PAGES, MOVE_PAGES],
		});

		await service.updateConnectorTool(
			USER,
			PROJECT_ID,
			SERVER_ID,
			TOOL_ID,
			{ ...withoutName(notion()), toolPermissions: allowCreatePages },
			ACTOR,
		);

		expect(tools.updateInServer).toHaveBeenCalledWith(SERVER_ID, TOOL_ID, {
			toolData: {
				connector: { ...notion(), toolPermissions: allowCreatePages },
				tools: [SEARCH, CREATE_PAGES, MOVE_PAGES],
			},
		});
		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-updated',
			expect.objectContaining({ toolKind: 'connector', fields: ['tool_permissions'] }),
		);
	});

	it('keeps the saved tools when the MCP server does not answer, so a builder can still block a tool', async () => {
		const { service, tools, connectors } = setup([
			toolRow({
				toolData: {
					connector: notion(),
					tools: [SEARCH, CREATE_PAGES],
					instructions: INSTRUCTIONS,
				},
			}),
		]);
		connectors.discover.mockResolvedValue({ status: 'disconnected', message: 'timeout' });
		const blockAll: McpToolPermissions = { categories: { read: 'blocked', write: 'blocked' } };

		await service.updateConnectorTool(
			USER,
			PROJECT_ID,
			SERVER_ID,
			TOOL_ID,
			{ ...withoutName(notion()), toolPermissions: blockAll },
			ACTOR,
		);

		expect(tools.updateInServer).toHaveBeenCalledWith(SERVER_ID, TOOL_ID, {
			toolData: {
				connector: { ...notion(), toolPermissions: blockAll },
				tools: [SEARCH, CREATE_PAGES],
				instructions: INSTRUCTIONS,
			},
		});
	});

	it('saves a new credential with the tools of the new connection, and keeps the name', async () => {
		const { service, tools, connectors, events } = setup([toolRow()]);
		const update = { ...withoutName(notion()), credential: 'cred-2' };

		await service.updateConnectorTool(USER, PROJECT_ID, SERVER_ID, TOOL_ID, update, ACTOR);

		const { toolPermissions: _permissions, ...connection } = update;
		expect(connectors.discover).toHaveBeenCalledWith(USER, PROJECT_ID, connection);
		expect(tools.updateInServer).toHaveBeenCalledWith(SERVER_ID, TOOL_ID, {
			toolData: {
				connector: { ...update, name: 'notion' },
				tools: [SEARCH, CREATE_PAGES],
				instructions: INSTRUCTIONS,
			},
		});
		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-updated',
			expect.objectContaining({ fields: ['connection'] }),
		);
	});

	it('saves nothing when a new connection does not connect', async () => {
		const { service, tools, connectors } = setup([toolRow()]);
		connectors.discover.mockResolvedValue({
			status: 'disconnected',
			message: 'The credential is missing, or you cannot use it.',
		});

		await expect(
			service.updateConnectorTool(
				USER,
				PROJECT_ID,
				SERVER_ID,
				TOOL_ID,
				{ ...withoutName(notion()), credential: 'cred-of-someone-else' },
				ACTOR,
			),
		).rejects.toThrow(BadRequestError);
		expect(tools.updateInServer).not.toHaveBeenCalled();
	});

	it('refuses a tool that is not a connector', async () => {
		const { service, tools } = setup([
			toolRow({ kind: 'workflow', targetId: 'wf-1', toolName: 'run_report', toolData: null }),
		]);

		await expect(
			service.updateConnectorTool(
				USER,
				PROJECT_ID,
				SERVER_ID,
				TOOL_ID,
				withoutName(notion()),
				ACTOR,
			),
		).rejects.toThrow(BadRequestError);
		expect(tools.updateInServer).not.toHaveBeenCalled();
	});
});

describe('McpServerToolsService with a connector', () => {
	it('refuses a rename, because the tool names come from the MCP server', async () => {
		const { service, tools } = setup([toolRow()]);

		await expect(
			service.updateTool(PROJECT_ID, SERVER_ID, TOOL_ID, { toolName: 'docs' }, ACTOR),
		).rejects.toThrow(BadRequestError);
		expect(tools.updateInServer).not.toHaveBeenCalled();
	});

	it('names the credential that the connector runs as', async () => {
		const { service, connectors } = setup([toolRow()]);
		connectors.credentialName.mockResolvedValue('Notion account');

		const [response] = await service.listTools(PROJECT_ID, SERVER_ID);

		expect(connectors.credentialName).toHaveBeenCalledWith(PROJECT_ID, notion());
		expect(response).toMatchObject({ connectorCredentialName: 'Notion account' });
	});

	it('marks the connector broken when the project can no longer use its credential', async () => {
		const { service, connectors } = setup([toolRow()]);
		connectors.unavailableReason.mockResolvedValue('credential_unavailable');

		const [response] = await service.listTools(PROJECT_ID, SERVER_ID);

		expect(response).toMatchObject({ kind: 'connector', brokenReason: 'credential_unavailable' });
	});
});
