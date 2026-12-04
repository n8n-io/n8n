import type { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import type { ResourceAdmission } from '@n8n/inbound-auth';
import { mock } from 'vitest-mock-extended';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type { McpServer } from '../database/entities/mcp-server.entity';
import type { McpServerToolCallRepository } from '../database/repositories/mcp-server-tool-call.repository';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import type { McpServerProtectedResource } from '../services/mcp-server-protected-resource.service';
import type { McpServerRunCap } from '../services/mcp-server-run-cap.service';
import {
	McpServerRuntimeService,
	parseInitializeParams,
} from '../services/mcp-server-runtime.service';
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
			trigger: 'executeWorkflowTrigger',
			output: { count: 42 },
			finished: Promise.resolve(),
		});

		await callViaServer(service, server, { userId: 'creator-1', clientId: 'c1' }, 'run_report');

		expect(events.emit).toHaveBeenCalledWith('mcp-server-tool-called', {
			serverId: SERVER_ID,
			userId: 'creator-1',
			toolId: TOOL_ID,
			clientName: 'Claude Code',
			isCreator: true,
			toolKind: 'workflow',
			workflowTrigger: 'executeWorkflowTrigger',
			status: 'success',
			durationMs: expect.any(Number),
			resultBytes: expect.any(Number),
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
