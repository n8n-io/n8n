import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
	CacheService,
	EventService,
	PostHogClient,
	TelemetryProxy,
	UrlService,
	type TelemetryTracker,
} from '@n8n/backend-services';
import {
	InternalMetrics,
	MCP_TRACER_NAME,
	McpRequestTrace,
} from '@n8n/backend-services/observability';
import { ProjectRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { context, propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import {
	InMemorySpanExporter,
	SimpleSpanProcessor,
	type ReadableSpan,
} from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import type { AddressInfo } from 'node:net';
import { mock } from 'vitest-mock-extended';

import { McpServerApiKeyService } from '@/modules/mcp/mcp-api-key.service';
import { USER_CALLED_MCP_TOOL_EVENT } from '@/modules/mcp/mcp.constants';
import { McpSettingsService } from '@/modules/mcp/mcp.settings.service';
import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { OAuthTokenService } from '@/modules/oauth-server/oauth-token.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { createDataTable } from '@test-integration/db/data-tables';
import { createMember } from '@test-integration/db/users';
import { createMetricsRecorder } from '@test-integration/mcp-metrics';
import { setupTestServer } from '@test-integration/utils';

/**
 * Real MCP requests go to the instance MCP server. The names and attributes must be the same as in
 * `mcp-server-observability.test.ts`, which covers the custom MCP servers and the way to Sentry.
 */
const testServer = setupTestServer({
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'mcp', 'data-table'],
	endpointGroups: ['mcp', 'jwks'],
});

const CLIENT_ID = 'claude-code-client';
const WORKING_TOOL = 'search_workflows';
const FAILING_TOOL = 'get_workflow_details';

const exporter = new InMemorySpanExporter();
const telemetry = mock<TelemetryTracker>();
const metrics = createMetricsRecorder();
let member: User;
let apiKey: string;

async function callTool(name: string, args: Record<string, unknown>, bearer = apiKey) {
	const { port } = testServer.httpServer.address() as AddressInfo;
	const client = new Client({ name: 'observability-test', version: '1.0.0' });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp-server/http`), {
			requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
		}),
	);
	try {
		return await client.callTool({ name, arguments: args });
	} finally {
		await client.close();
	}
}

/** The root span ends after the response, so the client can be faster than the span. */
async function toolCallTrace() {
	const isToolCall = (span: ReadableSpan) =>
		!span.parentSpanContext && span.attributes['mcp.method.name'] === 'tools/call';
	const root = await vi.waitFor(() => {
		const found = exporter.getFinishedSpans().find(isToolCall);
		if (!found) throw new Error('The root span of the tool call has not ended');
		return found;
	});
	const children = exporter
		.getFinishedSpans()
		.filter((span) => span.parentSpanContext?.spanId === root.spanContext().spanId);
	return { root, children };
}

beforeAll(async () => {
	await Container.get(CacheService).init();
	vi.mocked(Container.get(PostHogClient).getFeatureFlags).mockResolvedValue({});
	await Container.get(McpSettingsService).setEnabled(true);
	member = await createMember();
	apiKey = (await Container.get(McpServerApiKeyService).createMcpServerApiKey(member)).apiKey;
});

beforeEach(() => {
	exporter.reset();
	metrics.reset();
	telemetry.track.mockReset();
	Container.get(TelemetryProxy).registerProvider(telemetry);
	new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }).register();
	Container.get(InternalMetrics).setSink(metrics.sink);
});

afterEach(() => {
	vi.restoreAllMocks();
	trace.disable();
	context.disable();
	propagation.disable();
	Container.get(InternalMetrics).setSink(undefined);
});

describe('Instance MCP server spans, metrics and telemetry', () => {
	afterEach(() => {
		expect(metrics.outsideSpec()).toEqual([]);
		expect(metrics.text()).not.toContain(WORKING_TOOL);
		expect(metrics.text()).not.toContain(FAILING_TOOL);
		expect(metrics.text()).not.toContain(apiKey);
	});

	it('records the requests, the result size and the client of a connection', async () => {
		await callTool(WORKING_TOOL, { query: 'pipeline' });
		await toolCallTrace();

		const version = expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/);
		for (const method of ['initialize', 'tools/call']) {
			expect(metrics.named('mcp.request.duration')).toContainEqual({
				name: 'mcp.request.duration',
				value: expect.any(Number),
				unit: 'millisecond',
				attributes: {
					'n8n.mcp.server.type': 'instance',
					'mcp.method.name': method,
					'n8n.mcp.outcome': 'ok',
					'mcp.protocol.version': version,
				},
			});
		}
		const [size] = metrics.named('mcp.tool.result_size');
		expect(size).toMatchObject({
			unit: 'byte',
			attributes: { 'n8n.mcp.server.type': 'instance', 'n8n.mcp.tool.kind': 'built_in' },
		});
		expect(size.value).toBeGreaterThan(0);
		expect(metrics.named('mcp.client.initialized')).toEqual([
			{
				name: 'mcp.client.initialized',
				attributes: {
					'n8n.mcp.server.type': 'instance',
					'n8n.mcp.client.name': 'unknown',
					'n8n.mcp.client.version': '1.0',
					'mcp.protocol.version': version,
					'n8n.mcp.client.capabilities': 'none',
					'n8n.mcp.client.extensions': 'none',
				},
			},
		]);
	});

	it('records a client that connects with server/discover', async () => {
		const version = '2026-07-28';
		const { port } = testServer.httpServer.address() as AddressInfo;
		const response = await fetch(`http://127.0.0.1:${port}/mcp-server/http`, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${apiKey}`,
				Accept: 'application/json, text/event-stream',
				'Content-Type': 'application/json',
				'MCP-Protocol-Version': version,
				'Mcp-Method': 'server/discover',
			},
			body: JSON.stringify({
				jsonrpc: '2.0',
				id: 1,
				method: 'server/discover',
				params: {
					_meta: {
						'io.modelcontextprotocol/protocolVersion': version,
						'io.modelcontextprotocol/clientInfo': { name: 'discover-test', version: '2.3.4' },
						'io.modelcontextprotocol/clientCapabilities': {
							sampling: {},
							extensions: { 'io.modelcontextprotocol/ui': {} },
						},
					},
				},
			}),
		});
		expect(response.status).toBe(200);
		await response.text();

		await vi.waitFor(() =>
			expect(metrics.named('mcp.client.initialized')).toEqual([
				{
					name: 'mcp.client.initialized',
					attributes: {
						'n8n.mcp.server.type': 'instance',
						'n8n.mcp.client.name': 'unknown',
						'n8n.mcp.client.version': '2.3',
						'mcp.protocol.version': version,
						'n8n.mcp.client.capabilities': 'extensions,sampling',
						'n8n.mcp.client.extensions': 'io.modelcontextprotocol/ui',
					},
				},
			]),
		);
		await vi.waitFor(() =>
			expect(metrics.named('mcp.request.duration').map(({ attributes }) => attributes)).toEqual([
				{
					'n8n.mcp.server.type': 'instance',
					'mcp.method.name': 'server/discover',
					'n8n.mcp.outcome': 'ok',
					'mcp.protocol.version': version,
				},
			]),
		);
	});

	it('does not count a client whose handshake fails', async () => {
		await testServer.restlessAgent
			.post('/mcp-server/http')
			.set('Accept', 'application/json, text/event-stream')
			.set('Authorization', `Bearer ${apiKey}`)
			.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });

		await vi.waitFor(() => expect(metrics.named('mcp.request.duration')).toHaveLength(1));
		expect(metrics.named('mcp.client.initialized')).toEqual([]);
	});

	it('records the sign-in steps of this server only, also while the telemetry is off', () => {
		vi.spyOn(Container.get(TelemetryProxy), 'isEnabled').mockReturnValue(false);
		const baseUrl = Container.get(UrlService).getInstanceBaseUrl();
		const events = Container.get(EventService);

		events.emit('oauth-flow-step', {
			step: 'register',
			outcome: 'ok',
			resourceUrl: `${baseUrl}/mcp-server/http`,
		});
		events.emit('oauth-flow-step', {
			step: 'register',
			outcome: 'ok',
			resourceUrl: `${baseUrl}/mcp-servers/sales-tools`,
		});

		expect(metrics.named('mcp.oauth.steps')).toEqual([
			{
				name: 'mcp.oauth.steps',
				attributes: {
					'n8n.mcp.server.type': 'instance',
					'n8n.mcp.signin.step': 'register',
					'n8n.mcp.outcome': 'ok',
				},
			},
		]);
	});

	const toolEvents = () =>
		telemetry.track.mock.calls.filter(([name]) => name === USER_CALLED_MCP_TOOL_EVENT);

	it('records a call that works as a root span, a tool span, one metric and one event', async () => {
		await callTool(WORKING_TOOL, { query: 'pipeline' });

		const { root, children } = await toolCallTrace();
		const shared = {
			'n8n.mcp.client.name': 'unknown',
			'n8n.mcp.server.type': 'instance',
			'n8n.mcp.server.preview': false,
			'n8n.mcp.tool.kind': 'built_in',
			'n8n.mcp.tool.status': 'success',
		};
		expect(root).toMatchObject({
			name: `tools/call ${WORKING_TOOL}`,
			kind: SpanKind.SERVER,
			instrumentationScope: { name: MCP_TRACER_NAME },
			status: { code: SpanStatusCode.UNSET },
		});
		expect(root.attributes).toEqual({
			...shared,
			'http.request.method': 'POST',
			'mcp.method.name': 'tools/call',
			'gen_ai.tool.name': WORKING_TOOL,
			'http.response.status_code': 200,
			'n8n.mcp.outcome': 'ok',
		});
		expect(children).toHaveLength(1);
		expect(children[0].name).toBe(`execute_tool ${WORKING_TOOL}`);
		expect(children[0].attributes).toEqual({
			...shared,
			'gen_ai.operation.name': 'execute_tool',
			'gen_ai.tool.name': WORKING_TOOL,
			'gen_ai.tool.call.arguments': expect.stringContaining('pipeline'),
			'gen_ai.tool.call.result': expect.stringContaining('content'),
		});
		expect(metrics.distributions('mcp.tool.duration')).toEqual([
			[
				'mcp.tool.duration',
				expect.any(Number),
				{ unit: 'millisecond', attributes: shared, spanContext: children[0].spanContext() },
			],
		]);
		const [, durationMs] = metrics.distributions('mcp.tool.duration')[0];
		expect(toolEvents()).toEqual([
			[
				USER_CALLED_MCP_TOOL_EVENT,
				expect.objectContaining({
					tool_name: WORKING_TOOL,
					duration_ms: durationMs,
					error_reason: undefined,
				}),
			],
		]);
	});

	it('records the duration and the error reason of a call that fails', async () => {
		const result = await callTool(FAILING_TOOL, { workflowId: 'no-such-workflow' });

		expect(result.isError).toBe(true);
		const { root, children } = await toolCallTrace();
		const failure = {
			'n8n.mcp.server.type': 'instance',
			'n8n.mcp.tool.status': 'error',
			'n8n.mcp.tool.error_reason': 'refused',
			'n8n.mcp.tool.refusal_reason': 'no_permission',
		};
		expect(root.attributes).toMatchObject({ ...failure, 'n8n.mcp.outcome': 'ok' });
		expect(children).toHaveLength(1);
		expect(children[0].status).toEqual({ code: SpanStatusCode.ERROR });
		expect(children[0].attributes).toMatchObject({ ...failure, 'error.type': 'refused' });
		expect(metrics.distributions('mcp.tool.duration')).toEqual([
			[
				'mcp.tool.duration',
				expect.any(Number),
				expect.objectContaining({ attributes: expect.objectContaining(failure) }),
			],
		]);
		expect(toolEvents()).toEqual([
			[
				USER_CALLED_MCP_TOOL_EVENT,
				expect.objectContaining({
					tool_name: FAILING_TOOL,
					duration_ms: expect.any(Number),
					error_reason: 'refused',
					refusal_reason: 'not_authorized',
				}),
			],
		]);
	});

	it.each(['get_workflow_version', 'archive_workflow'])(
		'records the reason of an error result that %s returns',
		async (toolName) => {
			await callTool(toolName, { workflowId: 'no-such-workflow', versionId: 'no-such-version' });

			const failure = {
				'n8n.mcp.tool.error_reason': 'refused',
				'n8n.mcp.tool.refusal_reason': 'no_permission',
			};
			const { children } = await toolCallTrace();
			expect(children[0].attributes).toMatchObject(failure);
			expect(metrics.sink.distribution).toHaveBeenCalledWith(
				'mcp.tool.duration',
				expect.any(Number),
				expect.objectContaining({ attributes: expect.objectContaining(failure) }),
			);
			expect(toolEvents()).toEqual([
				[
					USER_CALLED_MCP_TOOL_EVENT,
					expect.objectContaining({ error_reason: 'refused', refusal_reason: 'not_authorized' }),
				],
			]);
		},
	);

	it.each(['signs in', 'runs a tool'])(
		'keeps the root span open when the client disconnects while it %s',
		async (moment) => {
			let resume = () => {};
			const paused = new Promise<void>((resolve) => {
				resume = resolve;
			});
			const reached = vi.fn();
			const pauseAt = async (current: string) => {
				if (current !== moment) return;
				reached();
				await paused;
			};
			const keys = Container.get(McpServerApiKeyService);
			const verifyApiKey = keys.verifyApiKey.bind(keys);
			vi.spyOn(keys, 'verifyApiKey').mockImplementation(async (key) => {
				await pauseAt('signs in');
				return await verifyApiKey(key);
			});
			vi.spyOn(Container.get(WorkflowFinderService), 'findWorkflowForUser').mockImplementation(
				async () => {
					await pauseAt('runs a tool');
					throw new Error('Lost the DB');
				},
			);
			const requestEnd = vi.spyOn(McpRequestTrace.prototype, 'end');

			const abort = new AbortController();
			const { port } = testServer.httpServer.address() as AddressInfo;
			const request = fetch(`http://127.0.0.1:${port}/mcp-server/http`, {
				method: 'POST',
				signal: abort.signal,
				headers: {
					Authorization: `Bearer ${apiKey}`,
					Accept: 'application/json, text/event-stream',
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({
					jsonrpc: '2.0',
					id: 1,
					method: 'tools/call',
					params: { name: FAILING_TOOL, arguments: { workflowId: 'some-workflow' } },
				}),
			}).catch(() => undefined);
			await vi.waitFor(() => expect(reached).toHaveBeenCalled());
			abort.abort();
			await request;
			await vi.waitFor(() => expect(requestEnd).toHaveBeenCalled());
			expect(exporter.getFinishedSpans()).toEqual([]);
			resume();

			await vi.waitFor(() =>
				expect(exporter.getFinishedSpans().map(({ name }) => name)).toEqual([
					`execute_tool ${FAILING_TOOL}`,
					`tools/call ${FAILING_TOOL}`,
				]),
			);
			const [, root] = exporter.getFinishedSpans();
			expect(root.attributes).toMatchObject({
				'n8n.mcp.outcome': 'client_disconnected',
				'n8n.mcp.tool.error_reason': 'unexpected',
				'error.type': 'tool_error',
			});
		},
	);

	it.each([
		{ method: 'post', enabled: false, httpStatus: 404, outcome: 'disabled' },
		{ method: 'get', enabled: true, httpStatus: 405, outcome: 'bad_request' },
		{ method: 'head', enabled: true, httpStatus: 401, outcome: 'no_credential' },
	] as const)(
		'records $method with status $httpStatus as $outcome, and not as an error',
		async ({ method, enabled, httpStatus, outcome }) => {
			const settings = Container.get(McpSettingsService);
			await settings.setEnabled(enabled);
			onTestFinished(async () => await settings.setEnabled(true));

			await testServer.restlessAgent[method]('/mcp-server/http').set(
				'Authorization',
				`Bearer ${apiKey}`,
			);

			const [root] = await vi.waitFor(() => {
				const spans = exporter.getFinishedSpans();
				expect(spans).toHaveLength(1);
				return spans;
			});
			expect(root.status.code).toBe(SpanStatusCode.UNSET);
			expect(root.attributes).toMatchObject({
				'http.response.status_code': httpStatus,
				'n8n.mcp.outcome': outcome,
			});
		},
	);

	it('records a call with invalid input, without the values of named secrets', async () => {
		const secret = 'kept-private-1';

		await callTool(FAILING_TOOL, { workflowId: 1, apiKey: secret });

		const { children } = await toolCallTrace();
		expect(children).toHaveLength(1);
		expect(children[0].attributes).toMatchObject({
			'n8n.mcp.tool.error_reason': 'invalid_input',
			'gen_ai.tool.call.arguments': expect.stringContaining('workflowId'),
		});
		expect(JSON.stringify(children[0].attributes)).not.toContain(secret);
		expect(metrics.distributions('mcp.tool.duration')).toHaveLength(1);
	});

	it('names the AI client by its OAuth registration', async () => {
		await Container.get(DataSource)
			.getRepository(OAuthClient)
			.save({
				id: CLIENT_ID,
				name: 'Claude Code',
				redirectUris: ['https://example.com/callback'],
				grantTypes: ['authorization_code'],
				tokenEndpointAuthMethod: 'none',
			});
		const tokens = Container.get(OAuthTokenService);
		const resource = `${Container.get(UrlService).getInstanceBaseUrl()}/mcp-server/http`;
		const scopes = ['workflow:read'];
		const pair = tokens.generateTokenPair(member.id, CLIENT_ID, resource, scopes);
		await tokens.saveTokenPair(
			pair.accessToken,
			pair.refreshToken,
			CLIENT_ID,
			member.id,
			scopes,
			pair.audience,
		);

		await callTool(WORKING_TOOL, {}, pair.accessToken);

		const { children } = await toolCallTrace();
		expect(children[0].attributes['n8n.mcp.client.name']).toBe('Claude Code');
	});

	it('records a call to an unknown tool as a failed root span, with no tool span and no metric', async () => {
		await callTool('no_such_tool', {}).catch(() => undefined);

		const { root, children } = await toolCallTrace();
		expect(root.status.code).toBe(SpanStatusCode.ERROR);
		expect(root.attributes).toMatchObject({
			'n8n.mcp.outcome': 'unknown_tool',
			'rpc.status_code': '-32602',
		});
		expect(children).toEqual([]);
		expect(metrics.distributions('mcp.tool.duration')).toEqual([]);
	});

	it.each([
		{ token: 'no token', headers: {}, outcome: 'no_credential' },
		{
			token: 'a wrong token',
			headers: { Authorization: 'Bearer wrong-token' },
			outcome: 'rejected_credential',
		},
	])('records a request with $token as a root span only, and not as an error', async (request) => {
		await testServer.restlessAgent
			.post('/mcp-server/http')
			.set(request.headers)
			.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: WORKING_TOOL } });

		const { root, children } = await toolCallTrace();
		expect(root.status.code).toBe(SpanStatusCode.UNSET);
		expect(root.attributes).toMatchObject({
			'http.response.status_code': 401,
			'n8n.mcp.outcome': request.outcome,
		});
		expect(metrics.named('mcp.request.duration').map(({ attributes }) => attributes)).toEqual([
			expect.objectContaining({ 'n8n.mcp.outcome': request.outcome }),
		]);
		expect(children).toEqual([]);
	});

	it('records the Data Table operations of a tool below its span, without row data', async () => {
		const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			member.id,
		);
		const table = await createDataTable(project, {
			name: 'Customers',
			columns: [{ name: 'email', type: 'string' }],
		});
		const rows = [{ email: 'maya@example.com' }, { email: 'noah@example.com' }];

		await callTool('add_data_table_rows', { dataTableId: table.id, projectId: project.id, rows });

		const { children } = await toolCallTrace();
		const steps = exporter
			.getFinishedSpans()
			.filter((span) => span.parentSpanContext?.spanId === children[0].spanContext().spanId);
		expect(steps.map(({ name, attributes }) => ({ name, attributes }))).toContainEqual({
			name: 'data_table insert_rows',
			attributes: {
				'n8n.data_table.operation': 'insert_rows',
				'n8n.data_table.id': table.id,
				'n8n.data_table.row_count': 2,
			},
		});
		expect(JSON.stringify(steps.map(({ attributes }) => attributes))).not.toContain('example.com');
	});
});
