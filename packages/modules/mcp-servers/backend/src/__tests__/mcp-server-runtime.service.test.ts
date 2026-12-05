import { InMemoryTransport, type JSONRPCResponse } from '@modelcontextprotocol/server';
import type { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import type { ResourceAdmission } from '@n8n/inbound-auth';
import type { SecurityContext } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type { McpServer } from '../database/entities/mcp-server.entity';
import type { McpServerToolCallRepository } from '../database/repositories/mcp-server-tool-call.repository';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import type { WorkflowToolDescription } from '../ports/workflow-tool.port';
import type { McpServerProtectedResource } from '../services/mcp-server-protected-resource.service';
import type { McpServerRunCap } from '../services/mcp-server-run-cap.service';
import {
	McpServerRuntimeService,
	parseInitializeParams,
	type McpServerCaller,
} from '../services/mcp-server-runtime.service';
import { mockMcpServerPorts } from './test-utils/ports';

const SERVER_ID = '0190a8d6-4a2e-7000-8000-000000000001';
const TOOL_ID = '0190a8d6-4a2e-7000-8000-0000000000a1';

const CALLER: McpServerCaller = {
	userId: 'user-1',
	email: 'maya@example.com',
	firstName: 'Maya',
	lastName: 'Lind',
	clientId: 'claude-code-client',
};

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
	const toolCalls = mock<McpServerToolCallRepository>();
	const runCap = mock<McpServerRunCap>();
	const events = mock<EventService>();
	const logger = mock<Logger>();
	const ports = mockMcpServerPorts();

	runCap.tryAcquire.mockReturnValue(vi.fn());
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
	);
	return { service, tools, toolCalls, runCap, events, ports };
}

async function sendCallTool(
	service: McpServerRuntimeService,
	server: McpServer,
	caller: McpServerCaller,
	toolName: string,
	args: Record<string, unknown> = {},
): Promise<JSONRPCResponse> {
	const mcp = await service.createServer(server, caller);
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await mcp.connect(serverTransport);

	const responsePromise = new Promise<JSONRPCResponse>((resolve, reject) => {
		clientTransport.onmessage = (message) => {
			if ('id' in message && message.id === 1) {
				resolve(message as JSONRPCResponse);
			}
		};
		clientTransport.onerror = reject;
	});

	await clientTransport.start();
	await clientTransport.send({
		jsonrpc: '2.0',
		id: 1,
		method: 'tools/call',
		params: { name: toolName, arguments: args },
	});

	try {
		return await responsePromise;
	} finally {
		await mcp.close();
		await clientTransport.close();
	}
}

async function callViaServer(
	service: McpServerRuntimeService,
	server: McpServer,
	caller: McpServerCaller,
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

describe('McpServerRuntimeService caller', () => {
	it('extracts user identity and client id from the security context', () => {
		const { service } = setup();
		const context = mock<SecurityContext>({
			subject: {
				id: 'user-1',
				email: 'maya@example.com',
				firstName: 'Maya',
				lastName: 'Lind',
			},
			clientId: 'claude-code-client',
		});

		expect(service.callerOf(context)).toEqual(CALLER);
	});

	it('passes the resolved caller to the workflow tool port', async () => {
		const { service, tools, toolCalls, events, ports } = setup();
		const server = makeServer();
		const tool = makeTool({ toolName: 'who_called', targetId: 'workflow-1' });
		tools.findByName.mockResolvedValue(tool);
		ports.clients.getName.mockResolvedValue('Claude Code');
		ports.workflows.run.mockResolvedValue({
			executionId: 'exec-1',
			finished: Promise.resolve(),
			status: 'success',
			output: [{ ok: true }],
		});

		await sendCallTool(service, server, CALLER, tool.toolName, { note: 'hello' });

		expect(ports.workflows.run).toHaveBeenCalledWith(
			server.projectId,
			tool.targetId,
			{ note: 'hello' },
			{
				waitMs: 50_000,
				caller: {
					user: {
						id: 'user-1',
						email: 'maya@example.com',
						firstName: 'Maya',
						lastName: 'Lind',
					},
					client: {
						id: 'claude-code-client',
						name: 'Claude Code',
					},
				},
			},
		);
		expect(toolCalls.insert).toHaveBeenCalledWith(
			expect.objectContaining({
				serverId: server.id,
				userId: 'user-1',
				oauthClientId: 'claude-code-client',
				clientName: 'Claude Code',
				status: 'success',
				executionId: 'exec-1',
			}),
		);
		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({
				serverId: server.id,
				userId: 'user-1',
				toolId: tool.id,
				clientName: 'Claude Code',
				toolKind: 'workflow',
				status: 'success',
			}),
		);
	});

	it('continues with a null client name when the OAuth client name lookup fails', async () => {
		const { service, tools, toolCalls, events, ports } = setup();
		const server = makeServer();
		const tool = makeTool({ toolName: 'who_called', targetId: 'workflow-1' });
		tools.findByName.mockResolvedValue(tool);
		ports.clients.getName.mockRejectedValue(new Error('lookup failed'));
		ports.workflows.run.mockResolvedValue({
			executionId: 'exec-1',
			finished: Promise.resolve(),
			status: 'success',
			output: [{ ok: true }],
		});

		await sendCallTool(service, server, CALLER, tool.toolName);

		expect(ports.workflows.run).toHaveBeenCalledWith(
			server.projectId,
			tool.targetId,
			{},
			expect.objectContaining({
				caller: expect.objectContaining({
					client: { id: 'claude-code-client', name: null },
				}),
			}),
		);
		expect(toolCalls.insert).toHaveBeenCalledWith(
			expect.objectContaining({
				clientName: 'Unknown client',
				status: 'success',
			}),
		);
		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({ clientName: 'unknown', status: 'success' }),
		);
	});

	it('excludes OAuth client name lookup time from durationMs', async () => {
		const { service, tools, toolCalls, events, ports } = setup();
		const server = makeServer();
		const tool = makeTool({ toolName: 'who_called', targetId: 'workflow-1' });
		tools.findByName.mockResolvedValue(tool);
		let now = 1_000;
		const dateNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
		ports.clients.getName.mockImplementation(async () => {
			now += 500;
			return 'Claude Code';
		});
		ports.workflows.run.mockImplementation(async () => {
			now += 120;
			return {
				executionId: 'exec-1',
				finished: Promise.resolve(),
				status: 'success',
				output: [{ ok: true }],
			};
		});

		try {
			await sendCallTool(service, server, CALLER, tool.toolName);
		} finally {
			dateNowSpy.mockRestore();
		}

		expect(toolCalls.insert).toHaveBeenCalledWith(
			expect.objectContaining({
				startedAt: new Date(1_500),
				durationMs: 120,
			}),
		);
		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({ durationMs: 120 }),
		);
	});
});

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
