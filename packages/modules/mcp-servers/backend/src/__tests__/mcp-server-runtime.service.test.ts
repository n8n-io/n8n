import { createMcpHandler } from '@modelcontextprotocol/server';
import type { Logger } from '@n8n/backend-common';
import type {
	CacheService,
	EventService,
	InstanceWriteAccessService,
	ProjectScopeService,
} from '@n8n/backend-services';
import type { User } from '@n8n/db';
import {
	SYSTEM_TRUSTED_SOURCE_ID,
	type ProtectedResource,
	type ResourceAdmission,
} from '@n8n/inbound-auth';
import type { Principal, SecurityContext } from '@n8n/permissions';
import { setImmediate } from 'node:timers/promises';
import { mock } from 'vitest-mock-extended';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type {
	McpServerRecord,
	McpServerRepository,
} from '../database/repositories/mcp-server.repository';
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
		apps: null,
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
	const ports = mockMcpServerPorts();
	const servers = mock<McpServerRepository>();
	const projectScope = mock<ProjectScopeService>();

	instanceWriteAccess.isReadOnly.mockReturnValue(false);
	runCap.tryAcquire.mockReturnValue(vi.fn());
	resources.forServer.mockReturnValue(mock<ProtectedResource>());
	ports.clients.getName.mockResolvedValue('Claude Code');
	tools.listByVersionAndKind.mockResolvedValue([]);

	const cache = mock<CacheService>();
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
		servers,
		projectScope,
		cache,
	);
	return {
		cache,
		service,
		tools,
		toolCalls,
		runCap,
		events,
		ports,
		instanceWriteAccess,
		servers,
		projectScope,
		resources,
	};
}

async function callViaServer(
	service: McpServerRuntimeService,
	server: McpServerRecord,
	caller: { userId: string; clientId?: string },
	toolName: string,
	args: Record<string, unknown> = {},
	target: 'published' | 'preview' = 'published',
) {
	const mcp = await service.createServer({ server, target }, caller);
	return await requestViaServer(mcp, 'tools/call', { name: toolName, arguments: args });
}

async function requestViaServer(
	mcp: Awaited<ReturnType<McpServerRuntimeService['createServer']>>,
	method: string,
	params: Record<string, unknown>,
	envelope?: Record<string, unknown>,
) {
	const handlers = (
		mcp as unknown as {
			_requestHandlers: Map<string, (req: unknown, extra: unknown) => Promise<unknown>>;
		}
	)._requestHandlers;
	return await handlers.get(method)!(
		{ method, params },
		{ mcpReq: { envelope, requestState: () => undefined } },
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

const app = {
	id: 'sales',
	name: 'Sales',
	html: '<h1>Sales</h1>',
	entryToolIds: [TOOL_ID],
	sharedToolIds: [],
	appOnlyToolIds: ['refresh'],
	samples: {},
};

describe('McpServerRuntimeService apps', () => {
	const capabilities = {
		extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
	};

	it('serves only the app of the requested version, without external domains', async () => {
		const { service } = setup();
		const mcp = await service.createServer(
			{ server: makeServer({ apps: [app] }), target: 'published' },
			{ userId: 'creator-1' },
		);
		const uri = `ui://n8n-mcp/${PUBLISHED_VERSION_ID}/sales.html`;
		const resource = {
			uri,
			mimeType: 'text/html;profile=mcp-app',
			_meta: {
				ui: {
					csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] },
				},
			},
		};
		expect(await requestViaServer(mcp, 'resources/list', {})).toEqual({
			resources: [{ ...resource, name: 'Sales' }],
		});
		await expect(
			requestViaServer(mcp, 'resources/read', { uri: 'ui://n8n-mcp/other/sales.html' }),
		).rejects.toThrow('Resource not found');
		expect(await requestViaServer(mcp, 'resources/read', { uri })).toEqual({
			contents: [{ ...resource, text: expect.stringContaining('<h1>Sales</h1>') }],
		});
	});

	it('lists app-only tools only for supported hosts and marks file tools as model-only', async () => {
		const { service, tools, ports } = setup();
		tools.listByVersion.mockResolvedValue([
			makeTool({ kind: 'agent' }),
			makeTool({ key: 'refresh', toolName: 'refresh', kind: 'agent' }),
		]);
		ports.files.isAvailable.mockReturnValue(true);
		ports.files.list.mockResolvedValue([mock()]);
		const mcp = await service.createServer(
			{ server: makeServer({ apps: [app] }), target: 'published' },
			{ userId: 'creator-1' },
		);
		const entry = {
			name: 'run_report',
			_meta: { ui: { resourceUri: expect.stringMatching(/^ui:\/\//) } },
		};
		const files = [
			{ name: 'list_resources', _meta: { ui: { visibility: ['model'] } } },
			{ name: 'read_resource', _meta: { ui: { visibility: ['model'] } } },
		];
		expect(await requestViaServer(mcp, 'tools/list', {})).toMatchObject({
			tools: [entry, ...files],
		});
		const envelope = { 'io.modelcontextprotocol/clientCapabilities': capabilities };
		expect(await requestViaServer(mcp, 'tools/list', {}, envelope)).toMatchObject({
			tools: [entry, { name: 'refresh', _meta: { ui: { visibility: ['app'] } } }, ...files],
		});
	});

	it('stores legacy support for that client before sending the initialize result', async () => {
		const { service, cache, tools } = setup();
		const values = new Map<string, unknown>();
		cache.set.mockImplementation(async (key, value) => {
			await setImmediate();
			values.set(key, value);
		});
		cache.get.mockImplementation(async (key) => values.get(key));
		tools.listByVersion.mockResolvedValue([
			makeTool({ kind: 'agent', key: 'refresh', toolName: 'refresh' }),
		]);
		const served = { server: makeServer({ apps: [app] }), target: 'preview' as const };
		const caller = { userId: 'editor-1', clientId: 'client-1' };
		const handler = createMcpHandler(async () => await service.createServer(served, caller), {
			legacy: 'stateless',
		});
		const response = await handler.fetch(
			new Request('http://localhost/mcp-servers/sales-tools/preview', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Accept: 'application/json, text/event-stream',
				},
				body: JSON.stringify({
					jsonrpc: '2.0',
					id: 1,
					method: 'initialize',
					params: {
						capabilities,
						protocolVersion: '2025-11-25',
						clientInfo: { name: 'app-test', version: '1' },
					},
				}),
			}),
		);
		expect(await response.text()).toContain('"protocolVersion":"2025-11-25"');
		expect([...values.values()]).toEqual([true]);
		await handler.close();
		const mcp = await service.createServer(served, caller);
		expect(await requestViaServer(mcp, 'tools/list', {})).toMatchObject({
			tools: [{ name: 'refresh' }],
		});
		const partial = { 'io.modelcontextprotocol/clientInfo': { name: 'app-test', version: '1' } };
		expect(await requestViaServer(mcp, 'tools/list', {}, partial)).toMatchObject({
			tools: [{ name: 'refresh' }],
		});
		const other = await service.createServer(served, { ...caller, clientId: 'client-2' });
		expect(await requestViaServer(other, 'tools/list', {})).toEqual({ tools: [] });
		const envelope = { 'io.modelcontextprotocol/clientCapabilities': {} };
		expect(await requestViaServer(mcp, 'tools/list', {}, envelope)).toEqual({ tools: [] });
	});

	it('keeps a legacy app callable after the discovery hint expires', async () => {
		const { service, cache, tools, ports } = setup();
		cache.get.mockResolvedValue(undefined);
		const tool = makeTool({ key: 'refresh', toolName: 'refresh' });
		tools.findByName.mockResolvedValue(tool);
		tools.listByVersion.mockResolvedValue([tool]);
		ports.workflows.run.mockResolvedValue({
			status: 'success',
			executionId: 'exec-1',
			output: [42],
			finished: Promise.resolve(),
		});
		const mcp = await service.createServer(
			{ server: makeServer({ apps: [app] }), target: 'published' },
			{ userId: 'creator-1', clientId: 'client-1' },
		);
		expect(await requestViaServer(mcp, 'tools/list', {})).toEqual({ tools: [] });
		const params = { name: 'refresh' };
		expect(await requestViaServer(mcp, 'tools/call', params)).toMatchObject({
			structuredContent: { data: [42] },
		});
		const envelope = { 'io.modelcontextprotocol/clientCapabilities': {} };
		await expect(requestViaServer(mcp, 'tools/call', params, envelope)).rejects.toThrow(
			'Unknown tool: refresh',
		);
		expect(ports.workflows.run).toHaveBeenCalledOnce();
	});

	it('returns null for a successful node call without output', async () => {
		const { service, tools, ports } = setup();
		const node = {
			name: 'Post',
			nodeType: 'n8n-nodes-base.slackTool',
			nodeTypeVersion: 2.3,
			nodeParameters: {},
		};
		const tool = makeTool({ kind: 'node', targetId: null });
		tool.toolData = { node };
		tools.findByName.mockResolvedValue(tool);
		ports.nodes.run.mockResolvedValue({
			status: 'success',
			output: undefined,
			finished: Promise.resolve(),
		});
		const result = await callViaServer(
			service,
			makeServer({ apps: [app] }),
			{ userId: 'creator-1' },
			'run_report',
		);
		expect(result).toEqual({
			content: [{ type: 'text', text: 'null' }],
			structuredContent: { data: null },
		});
	});

	it('returns the output as data and keeps the same text for other clients', async () => {
		const { service, tools, ports } = setup();
		tools.findByName.mockResolvedValue(makeTool({ id: 'row-1' }));
		ports.workflows.run.mockResolvedValue({
			status: 'success',
			executionId: 'exec-1',
			output: [{ count: 42 }],
			finished: Promise.resolve(),
		});

		const result = await callViaServer(
			service,
			makeServer({ apps: [app] }),
			{ userId: 'creator-1' },
			'run_report',
		);

		expect(result).toEqual({
			content: [{ type: 'text', text: '[{"count":42}]' }],
			structuredContent: { data: [{ count: 42 }] },
		});
	});
});

describe('MCP app preview', () => {
	const user = mock<User>({ id: 'editor-1' });
	const dto = {
		draftVersionId: PUBLISHED_VERSION_ID,
		appId: 'sales',
		toolId: TOOL_ID,
		arguments: {},
	};

	it.each([
		[false, true],
		[true, false],
	])('refuses a preview with connect %s and execute %s', async (connect, execute) => {
		const { service, resources, servers, projectScope } = setup();
		servers.findInProject.mockResolvedValue(makeServer({ apps: [app] }));
		resources.canConnect.mockResolvedValue(connect);
		projectScope.hasScopes.mockResolvedValue(execute);
		await expect(service.previewAppCall(user, 'project-1', SERVER_ID, dto)).rejects.toThrow(
			'Cannot preview',
		);
	});

	it('does not grant a preview the tools of another app on the server', async () => {
		const { service, resources, servers, projectScope, tools, ports } = setup();
		const other = { ...app, id: 'other', entryToolIds: ['other'], appOnlyToolIds: [] };
		servers.findInProject.mockResolvedValue(makeServer({ apps: [app, other] }));
		resources.canConnect.mockResolvedValue(true);
		projectScope.hasScopes.mockResolvedValue(true);
		tools.findInVersion.mockResolvedValue(makeTool());
		ports.workflows.run.mockResolvedValue({ status: 'busy' });

		await expect(
			service.previewAppCall(user, 'project-1', SERVER_ID, { ...dto, appId: 'other' }),
		).rejects.toThrow('Tool not found');
		expect(ports.workflows.run).not.toHaveBeenCalled();
	});

	it('does not send unexpected run errors to the preview', async () => {
		const { service, resources, servers, projectScope, tools, ports } = setup();
		servers.findInProject.mockResolvedValue(makeServer({ apps: [app] }));
		resources.canConnect.mockResolvedValue(true);
		projectScope.hasScopes.mockResolvedValue(true);
		tools.findInVersion.mockResolvedValue(makeTool());
		ports.workflows.run.mockRejectedValue(new Error('Internal details'));

		expect(await service.previewAppCall(user, 'project-1', SERVER_ID, dto)).toEqual({
			isError: true,
			content: [{ type: 'text', text: 'The tool call failed. Check the server logs for details.' }],
		});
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
			{ server: makeServer(), target: 'published' },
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
