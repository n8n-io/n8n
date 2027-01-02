import type { McpObservability } from '@n8n/backend-services/observability';
import type { Logger } from '@n8n/backend-common';
import type {
	EventService,
	InstanceWriteAccessService,
	ProjectScopeService,
} from '@n8n/backend-services';
import {
	SYSTEM_TRUSTED_SOURCE_ID,
	type ProtectedResource,
	type ResourceAdmission,
} from '@n8n/inbound-auth';
import type { Principal, SecurityContext } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type { McpServerRecord } from '../database/repositories/mcp-server.repository';
import type { McpServerToolCallRepository } from '../database/repositories/mcp-server-tool-call.repository';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import type { McpServerProtectedResource } from '../services/mcp-server-protected-resource.service';
import type { McpServerRunCap } from '../services/mcp-server-run-cap.service';
import {
	McpServerRuntimeService,
	parseInitializeParams,
	PREVIEW_READ_ONLY_MESSAGE,
} from '../services/mcp-server-runtime.service';
import type { WorkflowToolDescription } from '../ports/workflow-tool.port';
import { mockMcpServerPorts } from './test-utils/ports';

const SERVER_ID = '0190a8d6-4a2e-7000-8000-000000000001';
const TOOL_ID = '0190a8d6-4a2e-7000-8000-0000000000a1';

const PUBLISHED_VERSION_ID = '0198a7a4-0000-7000-8000-0000000000b1';

function makeServer(overrides: Partial<McpServerRecord> = {}): McpServerRecord {
	return mock<McpServerRecord>({
		id: SERVER_ID,
		versionId: PUBLISHED_VERSION_ID,
		versionNumber: 3,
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
		key: TOOL_ID,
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
	const instanceWriteAccess = mock<InstanceWriteAccessService>();
	const projectScope = mock<ProjectScopeService>();
	const ports = mockMcpServerPorts();

	instanceWriteAccess.isReadOnly.mockReturnValue(false);
	runCap.tryAcquire.mockReturnValue(vi.fn());
	resources.forServer.mockReturnValue(mock<ProtectedResource>());
	ports.clients.getName.mockResolvedValue('Claude Code');
	tools.listByVersionAndKind.mockResolvedValue([]);
	projectScope.hasScopes.mockResolvedValue(true);
	const observability = mock<McpObservability>();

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
		ports.files,
		instanceWriteAccess,
		projectScope,
		observability,
	);
	return {
		service,
		tools,
		toolCalls,
		runCap,
		events,
		ports,
		instanceWriteAccess,
		projectScope,
		observability,
	};
}

function makeCaller(userId: string, clientId?: string, subject = mock<Principal>({ id: userId })) {
	return { userId, subject, clientId };
}

async function callViaServer(
	service: McpServerRuntimeService,
	server: McpServerRecord,
	caller: { userId: string; subject?: Principal; clientId?: string },
	toolName: string,
	args: Record<string, unknown> = {},
	target: 'published' | 'preview' = 'published',
) {
	const resolvedCaller = makeCaller(caller.userId, caller.clientId, caller.subject);
	const mcp = await service.createServer({ server, target }, resolvedCaller);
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

		await service.trackInitialize(server, makeCaller('creator-1', 'client-1'), {
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: {
				protocolVersion: '2025-06-18',
				capabilities: { roots: { listChanged: true } },
			},
		});

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-client-initialized', {
			serverId: SERVER_ID,
			userId: 'creator-1',
			clientName: 'Claude Code',
			protocolVersion: '2025-06-18',
			capabilities: ['roots'],
			extensions: [],
		});
	});

	it('refuses a Test URL call on a protected instance without a run', async () => {
		const { service, tools, ports, instanceWriteAccess } = setup();
		instanceWriteAccess.isReadOnly.mockReturnValue(true);
		tools.findByName.mockResolvedValue(makeTool());

		const result = await callViaServer(
			service,
			makeServer(),
			{ userId: 'creator-1', clientId: 'c1' },
			'run_report',
			{},
			'preview',
		);

		expect(result).toEqual({
			isError: true,
			content: [{ type: 'text', text: PREVIEW_READ_ONLY_MESSAGE }],
		});
		expect(ports.workflows.run).not.toHaveBeenCalled();
	});

	it('runs a Production URL call on a protected instance', async () => {
		const { service, tools, ports, instanceWriteAccess } = setup();
		instanceWriteAccess.isReadOnly.mockReturnValue(true);
		tools.findByName.mockResolvedValue(makeTool());
		ports.workflows.run.mockResolvedValue({
			status: 'success',
			executionId: 'exec-1',
			trigger: 'executeWorkflow',
			output: [{ count: 42 }],
			finished: Promise.resolve(),
		});

		await callViaServer(service, makeServer(), { userId: 'creator-1' }, 'run_report');

		expect(ports.workflows.run).toHaveBeenCalledOnce();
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
			versionNumber: 3,
			isPreview: false,
		});
		const payload = events.emit.mock.calls[0][1] as Record<string, unknown>;
		expect(payload.errorReason).toBeUndefined();
		expect(payload.refusalReason).toBeUndefined();
		expect(payload.resultBytes).toBeGreaterThan(0);
	});

	it('looks up the called tool in the served version of the server', async () => {
		const { service, tools } = setup();
		tools.findByName.mockResolvedValue(null);

		await callViaServer(
			service,
			makeServer(),
			{ userId: 'creator-1', clientId: 'c1' },
			'run_report',
		).catch(() => undefined);

		expect(tools.findByName).toHaveBeenCalledWith(PUBLISHED_VERSION_ID, 'run_report');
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
		const { service, tools, events, ports, observability } = setup();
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

		expect(observability.recordAgentStopped).toHaveBeenCalledExactlyOnceWith(SERVER_ID);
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
			{ server: makeServer(), target: 'published' },
			makeCaller('creator-1', 'c1'),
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

		service.recordClientUse(
			{ server: makeServer(), target: 'published' },
			request('Bearer the-token'),
			contextOf(),
		);

		expect(ports.clientUsage.recordUse).toHaveBeenCalledWith({
			userId: 'user-1',
			clientId: 'client-1',
			accessToken: 'the-token',
		});
	});

	it('skips a token from an external trusted source', () => {
		const { service, ports } = setup();

		service.recordClientUse(
			{ server: makeServer(), target: 'published' },
			request('Bearer the-token'),
			contextOf({ subjectClaim: { sourceId: 'external', issuer: 'idp', subject: 'user-1' } }),
		);

		expect(ports.clientUsage.recordUse).not.toHaveBeenCalled();
	});

	it('skips a caller without an OAuth client', () => {
		const { service, ports } = setup();

		service.recordClientUse(
			{ server: makeServer(), target: 'published' },
			request('Bearer the-token'),
			contextOf({ clientId: undefined }),
		);

		expect(ports.clientUsage.recordUse).not.toHaveBeenCalled();
	});

	it('skips a request without a bearer token', () => {
		const { service, ports } = setup();

		service.recordClientUse({ server: makeServer(), target: 'published' }, request(), contextOf());

		expect(ports.clientUsage.recordUse).not.toHaveBeenCalled();
	});
});

describe('McpServerRuntimeService workflow execution permissions', () => {
	it('carries the security context subject on callerOf', () => {
		const { service } = setup();
		const subject = mock<Principal>({ id: 'user-1' });

		const caller = service.callerOf({
			subject,
			authMethod: 'oauth-access-token',
			clientId: 'client-1',
		});

		expect(caller).toEqual({ userId: 'user-1', subject, clientId: 'client-1' });
	});

	it('refuses a workflow tool call before running when caller lacks workflow:execute in the server project', async () => {
		const { service, tools, toolCalls, runCap, events, ports, projectScope } = setup();
		const server = makeServer({ projectId: 'project-1' });
		const subject = mock<Principal>({ id: 'viewer-1' });
		const tool = makeTool({
			toolData: { inputs: { count: { mode: 'fixed', value: 1 } } },
		});
		tools.findByName.mockResolvedValue(tool);
		projectScope.hasScopes.mockResolvedValue(false);

		const result = await callViaServer(
			service,
			server,
			{ userId: 'viewer-1', subject, clientId: 'c1' },
			'run_report',
		);

		expect(projectScope.hasScopes).toHaveBeenCalledWith(subject, 'project-1', ['workflow:execute']);
		expect(ports.workflows.describe).not.toHaveBeenCalled();
		expect(runCap.tryAcquire).not.toHaveBeenCalled();
		expect(ports.workflows.run).not.toHaveBeenCalled();
		expect(result).toEqual({
			isError: true,
			content: [
				{
					type: 'text',
					text: 'You do not have permission to execute workflows in this project. Ask a project admin for workflow execute permission.',
				},
			],
		});
		expect(toolCalls.insert).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: 'viewer-1',
				status: 'error',
				executionId: null,
				errorMessage: expect.stringContaining('permission to execute workflows'),
			}),
		);
		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({
				userId: 'viewer-1',
				toolId: TOOL_ID,
				toolKind: 'workflow',
				status: 'error',
				errorReason: 'refused',
				refusalReason: 'not_authorized',
			}),
		);
	});

	it('allows an agent tool call when caller lacks workflow:execute', async () => {
		const { service, tools, ports, projectScope } = setup();
		tools.findByName.mockResolvedValue(
			makeTool({ kind: 'agent', targetId: 'agent-1', toolName: 'ask_agent' }),
		);
		projectScope.hasScopes.mockResolvedValue(false);
		ports.agents.run.mockResolvedValue({
			status: 'success',
			text: 'Done',
			sessionId: 'sess-1',
			finished: Promise.resolve(),
		});

		const result = await callViaServer(
			service,
			makeServer(),
			{ userId: 'viewer-1', clientId: 'c1' },
			'ask_agent',
			{ message: 'Hi' },
		);

		expect(projectScope.hasScopes).not.toHaveBeenCalled();
		expect(ports.agents.run).toHaveBeenCalledOnce();
		expect(result).not.toHaveProperty('isError', true);
	});
});
