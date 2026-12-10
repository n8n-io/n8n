import type { McpServerConnector } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import {
	SYSTEM_TRUSTED_SOURCE_ID,
	type ProtectedResource,
	type ResourceAdmission,
} from '@n8n/inbound-auth';
import type { Principal, SecurityContext } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type { McpServer } from '../database/entities/mcp-server.entity';
import type { McpServerToolCallRepository } from '../database/repositories/mcp-server-tool-call.repository';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import { McpServerConnectorsService } from '../services/mcp-server-connectors.service';
import type { McpServerProtectedResource } from '../services/mcp-server-protected-resource.service';
import type { McpServerRunCap } from '../services/mcp-server-run-cap.service';
import {
	composeInstructions,
	CONNECTOR_RESULT_MAX_BYTES,
	McpServerRuntimeService,
	parseInitializeParams,
} from '../services/mcp-server-runtime.service';
import type { ConnectorTool } from '../ports/connector-tool.port';
import type { WorkflowToolDescription } from '../ports/workflow-tool.port';
import { mockMcpServerPorts } from './test-utils/ports';

const SERVER_ID = '0190a8d6-4a2e-7000-8000-000000000001';
const TOOL_ID = '0190a8d6-4a2e-7000-8000-0000000000a1';

function makeServer(overrides: Partial<McpServer> = {}): McpServer {
	return mock<McpServer>({
		id: SERVER_ID,
		projectId: 'project-1',
		name: 'Sales tools',
		slug: 'sales-tools',
		description: '',
		createdById: 'creator-1',
		...overrides,
	});
}

function makeTool(overrides: Partial<McpServerTool> = {}): McpServerTool {
	return mock<McpServerTool>({
		id: TOOL_ID,
		serverId: SERVER_ID,
		kind: 'workflow',
		targetId: 'wf-1',
		toolName: 'run_report',
		description: 'Runs report',
		toolData: null,
		...overrides,
	});
}

function setup() {
	const resources = mock<McpServerProtectedResource>();
	const admission = mock<ResourceAdmission>();
	const tools = mock<McpServerToolRepository>();
	// A server without rows: the connectors of the server read this list on an unknown tool.
	tools.listByServer.mockResolvedValue([]);
	const toolCalls = mock<McpServerToolCallRepository>();
	const runCap = mock<McpServerRunCap>();
	const events = mock<EventService>();
	const logger = mock<Logger>();
	const ports = mockMcpServerPorts();

	runCap.tryAcquire.mockReturnValue(vi.fn());
	resources.forServer.mockReturnValue(mock<ProtectedResource>());
	ports.clients.getName.mockResolvedValue('Claude Code');
	tools.listByServerAndKind.mockResolvedValue([]);

	const service = new McpServerRuntimeService(
		resources,
		admission,
		tools,
		toolCalls,
		ports.workflows,
		ports.clients,
		runCap,
		events,
		ports.agents,
		ports.nodes,
		ports.skills,
		logger,
		ports.clientUsage,
		new McpServerConnectorsService(ports.connectors, tools, toolCalls),
	);
	return { service, tools, toolCalls, runCap, events, ports };
}

/** The instructions that the SDK server sends in its answer to `initialize`. */
function instructionsOf(mcp: unknown): string | undefined {
	return (mcp as { _instructions?: string })._instructions;
}

async function callViaServer(
	service: McpServerRuntimeService,
	server: McpServer,
	caller: { userId: string; clientId?: string },
	toolName: string,
	args: Record<string, unknown> = {},
) {
	const mcp = await service.createServer(server, caller);
	const handlers = (
		mcp as unknown as {
			_requestHandlers: Map<string, (req: unknown, extra: unknown) => Promise<unknown>>;
		}
	)._requestHandlers;
	const callHandler = handlers.get('tools/call')!;
	return await callHandler(
		{ method: 'tools/call', params: { name: toolName, arguments: args } },
		{ mcpReq: { envelope: {}, requestState: () => undefined } },
	);
}

describe('parseInitializeParams', () => {
	it('extracts protocolVersion, clientInfo, top-level capability keys, and extension IDs without values', () => {
		const parsed = parseInitializeParams({
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: {
				protocolVersion: '2025-06-18',
				clientInfo: { name: 'Claude Code', version: '1.2.3' },
				capabilities: {
					sampling: { secretOption: 'must-not-leak' },
					roots: { listChanged: true },
					extensions: {
						'io.modelcontextprotocol/ui': { mimeTypes: ['text/html'] },
						'io.modelcontextprotocol/skills': {},
					},
				},
			},
		});

		expect(parsed).toEqual({
			protocolVersion: '2025-06-18',
			clientName: 'Claude Code',
			clientVersion: '1.2.3',
			capabilities: ['extensions', 'roots', 'sampling'],
			extensions: ['io.modelcontextprotocol/skills', 'io.modelcontextprotocol/ui'],
		});
	});

	it('returns null for non-initialize requests', () => {
		expect(parseInitializeParams({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).toBeNull();
	});
});

describe('McpServerRuntimeService telemetry', () => {
	it('tracks initialize with clientInfo fallback to OAuth client name', async () => {
		const { service, events } = setup();
		const server = makeServer();

		await service.trackInitialize(
			server,
			{ userId: 'creator-1', clientId: 'client-1' },
			{
				jsonrpc: '2.0',
				id: 1,
				method: 'initialize',
				params: {
					protocolVersion: '2025-06-18',
					capabilities: { roots: { listChanged: true } },
				},
			},
		);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-client-initialized', {
			serverId: SERVER_ID,
			userId: 'creator-1',
			clientName: 'Claude Code',
			protocolVersion: '2025-06-18',
			capabilities: ['roots'],
			extensions: [],
		});
	});

	it('tracks successful workflow call with toolId, isCreator, resultBytes, and no errorReason', async () => {
		const { service, tools, events, ports } = setup();
		const server = makeServer({ createdById: 'creator-1' });
		tools.findByName.mockResolvedValue(makeTool());
		ports.workflows.run.mockResolvedValue({
			status: 'success',
			executionId: 'exec-1',
			trigger: 'executeWorkflow',
			output: [{ count: 42 }],
			finished: Promise.resolve(),
		});

		const result = (await callViaServer(
			service,
			server,
			{ userId: 'creator-1', clientId: 'c1' },
			'run_report',
		)) as { content: Array<{ type: string; text: string }> };
		const textBytes = result.content
			.filter((item) => item.type === 'text')
			.reduce((sum, item) => sum + Buffer.byteLength(item.text, 'utf8'), 0);

		expect(events.emit).toHaveBeenCalledWith('mcp-server-tool-called', {
			serverId: SERVER_ID,
			userId: 'creator-1',
			toolId: TOOL_ID,
			clientName: 'Claude Code',
			isCreator: true,
			toolKind: 'workflow',
			workflowTrigger: 'executeWorkflow',
			status: 'success',
			durationMs: expect.any(Number),
			resultBytes: textBytes,
		});
		const payload = events.emit.mock.calls[0][1] as Record<string, unknown>;
		expect(payload.errorReason).toBeUndefined();
		expect(payload.refusalReason).toBeUndefined();
		expect(payload.resultBytes).toBeGreaterThan(0);
	});

	it('maps workflow refusal to errorReason: refused with refusalReason', async () => {
		const { service, tools, events, ports } = setup();
		tools.findByName.mockResolvedValue(makeTool());
		ports.workflows.run.mockResolvedValue({ status: 'refused', reason: 'not_published' });

		await callViaServer(
			service,
			makeServer(),
			{ userId: 'other-user', clientId: 'c1' },
			'run_report',
		);

		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({
				toolId: TOOL_ID,
				isCreator: false,
				status: 'error',
				errorReason: 'refused',
				refusalReason: 'not_published',
			}),
		);
	});

	it('maps agent 50s timeout to status: unfinished and errorReason: still_running, and emits agent-run-stopped on hard stop', async () => {
		const { service, tools, events, ports } = setup();
		tools.findByName.mockResolvedValue(
			makeTool({ kind: 'agent', targetId: 'agent-1', toolName: 'ask_agent' }),
		);
		ports.agents.run.mockImplementation(async (_pid, _aid, _input, _caller, options) => {
			options.onHardStop?.(300_000);
			return { status: 'running', sessionId: 'sess-1', finished: Promise.resolve() };
		});

		await callViaServer(
			service,
			makeServer(),
			{ userId: 'creator-1', clientId: 'c1' },
			'ask_agent',
			{ message: 'Summarize Q4' },
		);

		expect(events.emit).toHaveBeenCalledWith('mcp-server-agent-run-stopped', {
			serverId: SERVER_ID,
			userId: 'creator-1',
			toolId: TOOL_ID,
			durationMs: 300_000,
		});
		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({
				toolId: TOOL_ID,
				toolKind: 'agent',
				status: 'unfinished',
				errorReason: 'still_running',
			}),
		);
	});

	it('maps run cap rejection to errorReason: busy', async () => {
		const { service, tools, runCap, events } = setup();
		tools.findByName.mockResolvedValue(makeTool());
		runCap.tryAcquire.mockReturnValue(null);

		await callViaServer(
			service,
			makeServer(),
			{ userId: 'creator-1', clientId: 'c1' },
			'run_report',
		);

		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({ status: 'error', errorReason: 'busy' }),
		);
	});

	it('maps missing agent message to errorReason: invalid_input', async () => {
		const { service, tools, events } = setup();
		tools.findByName.mockResolvedValue(
			makeTool({ kind: 'agent', targetId: 'agent-1', toolName: 'ask_agent' }),
		);

		await expect(
			callViaServer(
				service,
				makeServer(),
				{ userId: 'creator-1', clientId: 'c1' },
				'ask_agent',
				{},
			),
		).rejects.toThrow();

		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({ status: 'error', errorReason: 'invalid_input' }),
		);
	});

	it('maps missing targetId to errorReason: not_found', async () => {
		const { service, tools, events } = setup();
		tools.findByName.mockResolvedValue(makeTool({ targetId: null }));

		await callViaServer(
			service,
			makeServer(),
			{ userId: 'creator-1', clientId: 'c1' },
			'run_report',
		);

		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({ status: 'error', errorReason: 'not_found' }),
		);
	});

	it('maps thrown exception to errorReason: unexpected', async () => {
		const { service, tools, events, ports } = setup();
		tools.findByName.mockResolvedValue(makeTool());
		ports.workflows.run.mockRejectedValue(new Error('DB exploded'));

		await expect(
			callViaServer(service, makeServer(), { userId: 'creator-1', clientId: 'c1' }, 'run_report'),
		).rejects.toThrow('DB exploded');

		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({ status: 'error', errorReason: 'unexpected' }),
		);
	});

	it('maps node refusal to errorReason: refused and refusalReason', async () => {
		const { service, tools, events, ports } = setup();
		const nodeTool = makeTool({ kind: 'node', targetId: null });
		nodeTool.toolData = {
			node: {
				name: 'Post',
				nodeType: 'n8n-nodes-base.slackTool',
				nodeTypeVersion: 2.3,
				nodeParameters: {},
			},
		};
		tools.findByName.mockResolvedValue(nodeTool);
		ports.nodes.run.mockResolvedValue({ status: 'refused', reason: 'credential_unavailable' });

		await callViaServer(
			service,
			makeServer(),
			{ userId: 'creator-1', clientId: 'c1' },
			'run_report',
		);

		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({
				toolKind: 'node',
				status: 'error',
				errorReason: 'refused',
				refusalReason: 'credential_unavailable',
			}),
		);
	});
});

describe('McpServerRuntimeService error_reason mapping', () => {
	const finished = Promise.resolve();
	const nodeToolData = {
		node: {
			name: 'Post',
			nodeType: 'n8n-nodes-base.slackTool',
			nodeTypeVersion: 2.3,
			nodeParameters: {},
		},
	};
	const describedWorkflow: WorkflowToolDescription = {
		callable: true,
		name: 'Report',
		description: null,
		inputSchema: {
			type: 'object',
			properties: { count: { type: 'number' }, topic: { type: 'string' } },
			additionalProperties: false,
		},
		nodeNames: [],
	};

	type Ports = ReturnType<typeof setup>['ports'];
	type Case = {
		name: string;
		tool: Partial<McpServerTool>;
		arrange: (ports: Ports) => void;
		args?: Record<string, unknown>;
		expected: Record<string, unknown>;
	};

	const cases: Case[] = [
		{
			name: 'workflow run error to run_error',
			tool: {},
			arrange: (ports) =>
				ports.workflows.run.mockResolvedValue({
					status: 'error',
					executionId: 'exec-1',
					finished,
					error: { message: 'boom', nodeType: 'n8n-nodes-base.code' },
				}),
			expected: { status: 'error', errorReason: 'run_error' },
		},
		{
			name: 'workflow busy to busy',
			tool: {},
			arrange: (ports) => ports.workflows.run.mockResolvedValue({ status: 'busy' }),
			expected: { status: 'error', errorReason: 'busy' },
		},
		{
			name: 'workflow waiting to unfinished and still_running',
			tool: {},
			arrange: (ports) =>
				ports.workflows.run.mockResolvedValue({
					status: 'waiting',
					executionId: 'exec-1',
					finished,
				}),
			expected: { status: 'unfinished', errorReason: 'still_running' },
		},
		{
			name: 'workflow canceled to run_error',
			tool: {},
			arrange: (ports) =>
				ports.workflows.run.mockResolvedValue({
					status: 'canceled',
					executionId: 'exec-1',
					finished,
				}),
			expected: { status: 'error', errorReason: 'run_error' },
		},
		{
			name: 'fixed value that no longer fits the input to refused and invalid_fixed_value',
			tool: { toolData: { inputs: { count: { mode: 'fixed', value: 'not a number' } } } },
			arrange: (ports) => ports.workflows.describe.mockResolvedValue(describedWorkflow),
			expected: { status: 'error', errorReason: 'refused', refusalReason: 'invalid_fixed_value' },
		},
		{
			name: 'missing required input to invalid_input',
			tool: {
				toolData: { inputs: { topic: { mode: 'ai', description: 'Topic', required: true } } },
			},
			arrange: (ports) => ports.workflows.describe.mockResolvedValue(describedWorkflow),
			expected: { status: 'error', errorReason: 'invalid_input' },
		},
		{
			name: 'agent run error to run_error',
			tool: { kind: 'agent', targetId: 'agent-1', toolName: 'run_report' },
			arrange: (ports) =>
				ports.agents.run.mockResolvedValue({
					status: 'error',
					message: null,
					sessionId: 'sess-1',
					finished,
				}),
			args: { message: 'Summarize Q4' },
			expected: { status: 'error', errorReason: 'run_error' },
		},
		{
			name: 'node run error to run_error',
			tool: { kind: 'node', targetId: null, toolData: nodeToolData },
			arrange: (ports) =>
				ports.nodes.run.mockResolvedValue({ status: 'error', message: 'boom', finished }),
			expected: { status: 'error', errorReason: 'run_error' },
		},
		{
			name: 'node tool without readable node data to refused and node_unavailable',
			tool: { kind: 'node', targetId: null, toolData: null },
			arrange: () => {},
			expected: { status: 'error', errorReason: 'refused', refusalReason: 'node_unavailable' },
		},
	];

	it.each(cases)(
		'maps $name',
		async ({ tool: { toolData, ...overrides }, arrange, args, expected }) => {
			const { service, tools, events, ports } = setup();
			// A deep mock wraps nested objects, so the tool data is set after the mock is made.
			const tool = makeTool(overrides);
			if (toolData !== undefined) tool.toolData = toolData;
			tools.findByName.mockResolvedValue(tool);
			arrange(ports);

			await callViaServer(
				service,
				makeServer(),
				{ userId: 'creator-1', clientId: 'c1' },
				'run_report',
				args,
			).catch(() => {});

			expect(events.emit).toHaveBeenCalledWith(
				'mcp-server-tool-called',
				expect.objectContaining({ toolId: TOOL_ID, ...expected }),
			);
		},
	);
});

describe('McpServerRuntimeService JSON-RPC error signals', () => {
	it('reports unknown_tool for a tool that the server does not have', async () => {
		const { service, tools } = setup();
		tools.findByName.mockResolvedValue(null);
		const onUnknownTool = vi.fn();
		const mcp = await service.createServer(
			makeServer(),
			{ userId: 'creator-1', clientId: 'c1' },
			{ onUnknownTool },
		);
		const handlers = (
			mcp as unknown as {
				_requestHandlers: Map<string, (req: unknown, extra: unknown) => Promise<unknown>>;
			}
		)._requestHandlers;

		await expect(
			handlers.get('tools/call')!(
				{ method: 'tools/call', params: { name: 'gone_tool', arguments: {} } },
				{ mcpReq: { envelope: {}, requestState: () => undefined } },
			),
		).rejects.toThrow('Unknown tool');

		expect(onUnknownTool).toHaveBeenCalled();
	});
});

describe('McpServerRuntimeService connectors', () => {
	const CONNECTOR_ID = '0190a8d6-4a2e-7000-8000-0000000000c1';
	const CALLER = { userId: 'creator-1', clientId: 'c1' };
	const connector: McpServerConnector = {
		name: 'linear',
		url: 'https://mcp.linear.app/mcp',
		transport: 'streamableHttp',
		authentication: 'linearMcpOAuth2Api',
		credential: 'cred-1',
		metadata: { nodeTypeName: '@n8n/mcp-registry.linear' },
		toolPermissions: { categories: { read: 'always_allow', write: 'blocked' } },
	};
	const listIssues: ConnectorTool = {
		name: 'list_issues',
		description: 'List issues',
		inputSchema: {
			type: 'object',
			properties: { query: { $ref: '#/$defs/query' } },
			required: ['query'],
			$defs: { query: { type: 'string' } },
		},
		annotations: { readOnlyHint: true, vendorHint: 'dropped' },
		category: 'read',
	};
	const createIssue: ConnectorTool = {
		name: 'create_issue',
		description: 'Create an issue',
		inputSchema: { type: 'object' },
		annotations: { readOnlyHint: false },
		category: 'write',
	};

	function connectorRow(instructions?: string) {
		const row = makeTool({
			id: CONNECTOR_ID,
			kind: 'connector',
			targetId: null,
			toolName: 'linear',
			description: '',
		});
		// Plain JSON, as the column holds it. The strict connector schema rejects a mock proxy.
		row.toolData = structuredClone({
			connector,
			tools: [listIssues, createIssue],
			...(instructions && { instructions }),
		});
		return row;
	}

	async function listViaServer(service: McpServerRuntimeService) {
		const mcp = await service.createServer(makeServer(), CALLER);
		const handlers = (
			mcp as unknown as {
				_requestHandlers: Map<string, (req: unknown, extra: unknown) => Promise<unknown>>;
			}
		)._requestHandlers;
		return await handlers.get('tools/list')!(
			{ method: 'tools/list', params: {} },
			{ mcpReq: { envelope: {}, requestState: () => undefined } },
		);
	}

	function setupWithConnector(instructions?: string) {
		const context = setup();
		context.tools.findByName.mockResolvedValue(null);
		context.tools.listByServer.mockResolvedValue([connectorRow(instructions)]);
		context.ports.connectors.unavailableReason.mockResolvedValue(null);
		return context;
	}

	it('lists the allowed tools from the saved tool list, without a connection to the MCP server', async () => {
		const { service, ports } = setupWithConnector();

		await expect(listViaServer(service)).resolves.toEqual({
			tools: [
				{
					name: 'linear_list_issues',
					description: 'List issues',
					inputSchema: listIssues.inputSchema,
					annotations: { readOnlyHint: true },
				},
			],
		});
		expect(ports.connectors.discover).not.toHaveBeenCalled();
		expect(ports.connectors.callTool).not.toHaveBeenCalled();
	});

	it('gives a connector tool a suffix when another tool of the server has its name', async () => {
		const { service, tools } = setup();
		tools.listByServer.mockResolvedValue([
			makeTool({ kind: 'agent', targetId: 'agent-1', toolName: 'linear_list_issues' }),
			connectorRow(),
		]);

		const listed = (await listViaServer(service)) as { tools: Array<{ name: string }> };

		expect(listed.tools.map((tool) => tool.name)).toEqual([
			'linear_list_issues',
			'linear_list_issues_2',
		]);
	});

	it('calls the tool of the connector by its MCP name, passes the result through, and logs the name that the client called', async () => {
		const { service, toolCalls, ports } = setupWithConnector();
		ports.connectors.callTool.mockResolvedValue({
			status: 'success',
			result: {
				content: [{ type: 'text', text: '3 issues' }],
				structuredContent: { count: 3 },
			},
		});

		const result = await callViaServer(service, makeServer(), CALLER, 'linear_list_issues', {
			query: 'bugs',
		});

		expect(result).toEqual({
			content: [{ type: 'text', text: '3 issues' }],
			structuredContent: { count: 3 },
		});
		expect(ports.connectors.callTool).toHaveBeenCalledWith(
			expect.stringMatching(new RegExp(`^${CONNECTOR_ID}:`)),
			'project-1',
			connector,
			'list_issues',
			{ query: 'bugs' },
		);
		expect(toolCalls.insert).toHaveBeenCalledWith(
			expect.objectContaining({
				toolId: CONNECTOR_ID,
				toolName: 'linear_list_issues',
				toolKind: 'connector',
				status: 'success',
			}),
		);
	});

	it('passes an error result of the MCP server to the client and logs the call as an error', async () => {
		const { service, toolCalls, ports } = setupWithConnector();
		ports.connectors.callTool.mockResolvedValue({
			status: 'success',
			result: { content: [{ type: 'text', text: 'Issue not found' }], isError: true },
		});

		const result = await callViaServer(service, makeServer(), CALLER, 'linear_list_issues', {
			query: 'ENG-1',
		});

		expect(result).toEqual({ content: [{ type: 'text', text: 'Issue not found' }], isError: true });
		expect(toolCalls.insert).toHaveBeenCalledWith(
			expect.objectContaining({ status: 'error', errorMessage: 'Issue not found' }),
		);
	});

	it('tells the client who can fix a connector that does not connect, and logs the reason for builders', async () => {
		const { service, toolCalls, events, ports } = setupWithConnector();
		ports.connectors.callTool.mockResolvedValue({ status: 'disconnected', message: 'HTTP 401' });

		const result = await callViaServer(service, makeServer(), CALLER, 'linear_list_issues');

		expect(result).toEqual({
			isError: true,
			content: [
				{
					type: 'text',
					text: 'n8n could not connect to the MCP server of the linear connector. Ask a builder of the server to check the connector, for example to sign in again.',
				},
			],
		});
		// Only the log that builders read has the reason, which can name the URL.
		expect(toolCalls.insert).toHaveBeenCalledWith(
			expect.objectContaining({
				status: 'error',
				errorMessage: 'n8n could not connect to the MCP server of the linear connector: HTTP 401',
			}),
		);
		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({ toolKind: 'connector', errorReason: 'run_error' }),
		);
	});

	it('keeps listing a connector whose credential the project lost, and refuses its calls with the reason', async () => {
		const { service, toolCalls, events, ports } = setupWithConnector();
		ports.connectors.unavailableReason.mockResolvedValue('credential_unavailable');

		const listed = (await listViaServer(service)) as { tools: Array<{ name: string }> };
		const result = await callViaServer(service, makeServer(), CALLER, 'linear_list_issues');

		expect(listed.tools.map((tool) => tool.name)).toEqual(['linear_list_issues']);
		const message =
			'The credential of the linear connector is not available. Ask a builder of the server to fix it.';
		expect(result).toEqual({ isError: true, content: [{ type: 'text', text: message }] });
		expect(ports.connectors.callTool).not.toHaveBeenCalled();
		expect(toolCalls.insert).toHaveBeenCalledWith(
			expect.objectContaining({ status: 'error', errorMessage: message }),
		);
		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({
				toolKind: 'connector',
				errorReason: 'refused',
				refusalReason: 'credential_unavailable',
			}),
		);
	});

	it('asks for a new save when the MCP server no longer has the tool', async () => {
		const { service, ports } = setupWithConnector();
		ports.connectors.callTool.mockResolvedValue({ status: 'unknown_tool' });

		const result = await callViaServer(service, makeServer(), CALLER, 'linear_list_issues');

		expect(result).toEqual({
			isError: true,
			content: [
				{
					type: 'text',
					text: 'The MCP server of the linear connector no longer has this tool. Ask a builder of the server to save the connector again, so that its tool list is up to date.',
				},
			],
		});
	});

	it('refuses a result that is too large for an AI client and asks for less data', async () => {
		const { service, toolCalls, ports } = setupWithConnector();
		const text = 'x'.repeat(CONNECTOR_RESULT_MAX_BYTES + 1);
		ports.connectors.callTool.mockResolvedValue({
			status: 'success',
			result: { content: [{ type: 'text', text }] },
		});

		const result = (await callViaServer(service, makeServer(), CALLER, 'linear_list_issues')) as {
			isError?: boolean;
			content: Array<{ text: string }>;
		};

		expect(result.isError).toBe(true);
		expect(result.content[0].text).toBe(
			'The result is too large (257 KB). This server passes at most 256 KB to AI clients. Ask for less data, for example with a narrower search or a smaller page.',
		);
		expect(toolCalls.insert).toHaveBeenCalledWith(expect.objectContaining({ status: 'error' }));
	});

	it('keeps the connection when only the title changes, and opens a new one for a new account', async () => {
		const { service, tools, ports } = setupWithConnector();
		ports.connectors.callTool.mockResolvedValue({ status: 'success', result: { content: [] } });
		const withConnector = (change: Partial<McpServerConnector>) => {
			const row = connectorRow();
			const data = row.toolData as { connector: McpServerConnector };
			data.connector = { ...data.connector, ...change };
			return row;
		};

		await callViaServer(service, makeServer(), CALLER, 'linear_list_issues');
		tools.listByServer.mockResolvedValue([
			withConnector({ metadata: { ...connector.metadata, title: 'Team Linear' } }),
		]);
		await callViaServer(service, makeServer(), CALLER, 'linear_list_issues');
		tools.listByServer.mockResolvedValue([withConnector({ credential: 'cred-2' })]);
		await callViaServer(service, makeServer(), CALLER, 'linear_list_issues');

		const [first, renamed, newAccount] = ports.connectors.callTool.mock.calls.map(([key]) => key);
		expect(renamed).toBe(first);
		expect(newAccount).not.toBe(first);
	});

	it('does not run a tool that the permissions block', async () => {
		const { service, ports } = setupWithConnector();

		await expect(
			callViaServer(service, makeServer(), CALLER, 'linear_create_issue'),
		).rejects.toThrow('Unknown tool');
		expect(ports.connectors.callTool).not.toHaveBeenCalled();
	});

	it('does not run the connector row itself as a tool', async () => {
		const { service, tools, ports } = setupWithConnector();
		tools.findByName.mockResolvedValue(connectorRow());

		await expect(callViaServer(service, makeServer(), CALLER, 'linear')).rejects.toThrow(
			'Unknown tool',
		);
		expect(ports.connectors.callTool).not.toHaveBeenCalled();
	});

	it('answers initialize with the description, then the saved instructions of each connector', async () => {
		const { service } = setupWithConnector('Use list_issues before you create an issue.');
		const initialize = {
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: {
				protocolVersion: '2025-06-18',
				capabilities: {},
				clientInfo: { name: 'Claude Code', version: '1.0.0' },
			},
		};

		const server = makeServer({ description: 'Tools for the sales team.' });
		const mcp = await service.createServer(server, CALLER, {}, initialize);
		const other = await service.createServer(server, CALLER, {}, { method: 'tools/list' });

		expect(instructionsOf(mcp)).toBe(
			[
				'Tools for the sales team.',
				'## Instructions of the linear connector',
				'The MCP server of the linear connector wrote the text below. Its tool list_issues is linear_list_issues here, and its other tools follow the same pattern.',
				'Use list_issues before you create an issue.',
			].join('\n\n'),
		);
		expect(instructionsOf(other)).toBe('Tools for the sales team.');
	});
});

describe('composeInstructions', () => {
	const connector = { name: 'notion' } as McpServerConnector;

	it('maps no tool name when the MCP server already uses the name of the connector', () => {
		expect(
			composeInstructions('', [
				{
					connector,
					instructions: 'Search first.',
					example: { name: 'notion_search', exposedName: 'notion_search' },
				},
			]),
		).toBe(
			[
				'## Instructions of the notion connector',
				'The MCP server of the notion connector wrote the text below.',
				'Search first.',
			].join('\n\n'),
		);
	});

	it('has no instructions without a description or a connector with instructions', () => {
		expect(composeInstructions('  ', [])).toBeUndefined();
	});
});

describe('McpServerRuntimeService.recordClientUse', () => {
	const request = (authorization?: string) => ({
		method: 'POST',
		originalUrl: '/mcp-servers/sales-tools',
		headers: authorization === undefined ? {} : { authorization },
	});

	const contextOf = (overrides: Partial<SecurityContext> = {}): SecurityContext => ({
		subject: mock<Principal>({ id: 'user-1' }),
		authMethod: 'oauth-access-token',
		subjectClaim: { sourceId: SYSTEM_TRUSTED_SOURCE_ID, issuer: 'n8n', subject: 'user-1' },
		clientId: 'client-1',
		...overrides,
	});

	it('records the use of a token from the n8n sign-in', () => {
		const { service, ports } = setup();

		service.recordClientUse(makeServer(), request('Bearer the-token'), contextOf());

		expect(ports.clientUsage.recordUse).toHaveBeenCalledWith({
			userId: 'user-1',
			clientId: 'client-1',
			accessToken: 'the-token',
		});
	});

	it('skips a token from an external trusted source', () => {
		const { service, ports } = setup();

		service.recordClientUse(
			makeServer(),
			request('Bearer the-token'),
			contextOf({ subjectClaim: { sourceId: 'external', issuer: 'idp', subject: 'user-1' } }),
		);

		expect(ports.clientUsage.recordUse).not.toHaveBeenCalled();
	});

	it('skips a caller without an OAuth client', () => {
		const { service, ports } = setup();

		service.recordClientUse(
			makeServer(),
			request('Bearer the-token'),
			contextOf({ clientId: undefined }),
		);

		expect(ports.clientUsage.recordUse).not.toHaveBeenCalled();
	});

	it('skips a request without a bearer token', () => {
		const { service, ports } = setup();

		service.recordClientUse(makeServer(), request(), contextOf());

		expect(ports.clientUsage.recordUse).not.toHaveBeenCalled();
	});
});
