import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CUSTOM_MCP_SERVERS_FLAG_VARIANT, type McpServerFileDto } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { DataTableProxyService, DataTableService } from '@n8n/backend-module-data-table';
import {
	CustomMcpServersGate,
	McpServerFilePort,
	McpServersService,
	McpServerToolsService,
	OAuthClientNamePort,
	TextDraftPort,
	WorkflowToolPort,
	type TextDraftResult,
	type WorkflowToolRunResult,
} from '@n8n/backend-module-mcp-servers';
import {
	beforeMcpServerToolLookup,
	clearMcpServerTables,
	createMcpServer,
	createMcpServerTool,
	findMcpServer,
	findMcpServerTools,
} from '@n8n/backend-module-mcp-servers/testing';
import { OutboundHttp } from '@n8n/backend-network';
import {
	CacheService,
	EventService,
	PostHogClient,
	UrlService,
	type OAuthDiscoveryClient,
} from '@n8n/backend-services';
import {
	InternalMetrics,
	MCP_TRACER_NAME,
	McpObservability,
	McpRequestTrace,
} from '@n8n/backend-services/observability';
import {
	createActiveWorkflow,
	createTeamProject,
	linkUserToProject,
	testDb,
} from '@n8n/backend-test-utils';
import type { SentryConfig, TracingSourcesConfig } from '@n8n/config';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { LocalAuthorizationServer, ResourceAdmission } from '@n8n/inbound-auth';
import { DataSource } from '@n8n/typeorm';
import {
	context,
	metrics as otelMetrics,
	propagation,
	SpanKind,
	SpanStatusCode,
	trace,
} from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
	AlwaysOnSampler,
	InMemorySpanExporter,
	SimpleSpanProcessor,
	type ReadableSpan,
} from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import * as Sentry from '@sentry/node';
import { ErrorReporter } from 'n8n-core';
import type { DataTableFilter, INode } from 'n8n-workflow';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { v7 as uuidv7 } from 'uuid';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { SENTRY_RELEASE } from '@/constants';
import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { OAuthTokenService } from '@/modules/oauth-server/oauth-token.service';
import { SkillsGate } from '@n8n/backend-module-skills';
import { createSkill } from '@n8n/backend-module-skills/testing';
import { InternalSentryTraces } from '@/observability/internal-sentry-traces.service';
import { OtelSdk } from '@/observability/otel-sdk';
import { createDataTable } from '@test-integration/db/data-tables';
import { createMember } from '@test-integration/db/users';
import { createMetricsRecorder } from '@test-integration/mcp-metrics';
import { setupTestServer } from '@test-integration/utils';

// The shared test setup mocks the Sentry SDK. These tests need the real one.
vi.unmock('@sentry/node');

/**
 * Real MCP requests go to the runtime endpoint. The tests read what n8n records about them, first
 * from memory, and then from a local HTTP server that stands in for Sentry.
 */
const testServer = setupTestServer({
	modules: [
		'inbound-auth-core',
		'oauth-jwe',
		'oauth-server',
		'mcp',
		'skills',
		'mcp-servers',
		'data-table',
	],
	endpointGroups: ['mcp', 'jwks', 'mcp-servers'],
});

const CLIENT_ID = 'claude-code-client';
const TOOL_NAME = 'get_pipeline_summary';
const SECRET_INPUT = 'maya@example.com';
const SECRET_OUTPUT = 'Proposal stage';

const TRIGGER: INode = {
	id: 'trigger',
	name: 'Start',
	type: 'n8n-nodes-base.executeWorkflowTrigger',
	typeVersion: 1.1,
	position: [0, 0],
	parameters: {
		inputSource: 'workflowInputs',
		workflowInputs: { values: [{ name: 'owner_email', type: 'string' }] },
	},
};

const SUCCESS: WorkflowToolRunResult = {
	status: 'success',
	executionId: '1',
	finished: Promise.resolve(),
	trigger: 'executeWorkflow',
	output: [{ stage: SECRET_OUTPUT }],
};

let member: User;
let slug: string;
let serverId: string;
let project: Project;
let projectId: string;
let token: string;

/** A token of the member for one URL: `<slug>` or `<slug>/preview`. */
async function tokenFor(serverPath: string) {
	const tokens = Container.get(OAuthTokenService);
	const resource = `${Container.get(UrlService).getInstanceBaseUrl()}/mcp-servers/${serverPath}`;
	const pair = tokens.generateTokenPair(member.id, CLIENT_ID, resource, []);
	await tokens.saveTokenPair(
		pair.accessToken,
		pair.refreshToken,
		CLIENT_ID,
		member.id,
		[],
		pair.audience,
	);
	return pair.accessToken;
}

async function connect(serverPath = slug, bearer = token) {
	const { port } = testServer.httpServer.address() as AddressInfo;
	const client = new Client({ name: 'observability-test', version: '1.0.0' });
	await client.connect(
		new StreamableHTTPClientTransport(
			new URL(`http://127.0.0.1:${port}/mcp-servers/${serverPath}`),
			{
				requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
			},
		),
	);
	return client;
}

async function callTool(
	name = TOOL_NAME,
	args: Record<string, unknown> = { owner_email: SECRET_INPUT },
) {
	const client = await connect();
	try {
		return await client.callTool({ name, arguments: args });
	} finally {
		await client.close();
	}
}

const postWithoutToken = async (serverSlug = slug) =>
	await testServer.restlessAgent
		.post(`/mcp-servers/${serverSlug}`)
		.set('Accept', 'application/json, text/event-stream')
		.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: TOOL_NAME } });

/** `ErrorReporter` does not start Sentry in a test, so `inTest` is false while `start` runs. */
async function outsideTestMode(start: () => Promise<void>) {
	const nodeRequire = createRequire(__filename);
	const environment = nodeRequire(
		path.join(path.dirname(nodeRequire.resolve('@n8n/backend-common')), 'environment.js'),
	) as { inTest: boolean };
	environment.inTest = false;
	try {
		await start();
	} finally {
		environment.inTest = true;
	}
}

const FAILED_RUN: WorkflowToolRunResult = {
	status: 'error',
	executionId: '1',
	finished: Promise.resolve(),
	error: { message: SECRET_OUTPUT, nodeType: 'n8n-nodes-base.postgres' },
};

const mockRun = () => vi.spyOn(Container.get(WorkflowToolPort), 'run');

beforeAll(async () => {
	await Container.get(CacheService).init();
	member = await createMember();
	await Container.get(DataSource)
		.getRepository(OAuthClient)
		.save({
			id: CLIENT_ID,
			name: 'Claude Code',
			redirectUris: ['https://example.com/callback'],
			grantTypes: ['authorization_code'],
			tokenEndpointAuthMethod: 'none',
		});

	const offline = mock<OAuthDiscoveryClient>();
	const refused = new Error('discovery must not go over HTTP');
	offline.fetchOpenIdConfiguration.mockRejectedValue(refused);
	offline.fetchOAuth2ServerMetadata.mockRejectedValue(refused);
	offline.fetchJwks.mockRejectedValue(refused);
	await new TrustedSourceDiscoveryService(
		Container.get(Logger),
		Container.get(TrustedSourceDbStore),
		offline,
		Container.get(LocalAuthorizationServer),
		Container.get(EventService),
	).refresh('n8n-internal');
	await Container.get(CacheService).reset();
});

beforeEach(async () => {
	await clearMcpServerTables();
	await testDb.truncate(['WorkflowEntity', 'SharedWorkflow', 'RefreshToken', 'UserConsent']);
	vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockResolvedValue(
		CUSTOM_MCP_SERVERS_FLAG_VARIANT,
	);

	project = await createTeamProject('Sales');
	projectId = project.id;
	await linkUserToProject(member, project, 'project:editor');
	slug = `sales-tools-${uuidv7().slice(-8)}`;
	const server = await createMcpServer({
		id: uuidv7(),
		projectId: project.id,
		name: 'Sales tools',
		slug,
		description: 'Pipeline numbers.',
	});
	serverId = server.id;
	const workflow = await createActiveWorkflow(
		{ name: 'Pipeline summary', nodes: [TRIGGER], connections: {} },
		project,
	);
	await createMcpServerTool({
		id: uuidv7(),
		serverId,
		kind: 'workflow',
		targetId: workflow.id,
		toolName: TOOL_NAME,
		description: 'Description',
		draftSource: 'defaults',
		toolData: null,
		position: 0,
	});

	token = await tokenFor(slug);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	trace.disable();
	context.disable();
	propagation.disable();
	otelMetrics.disable();
	Container.get(InternalMetrics).setSink(undefined);
});

describe('Custom MCP server spans and metrics, read from memory', () => {
	const exporter = new InMemorySpanExporter();
	const metrics = createMetricsRecorder();

	beforeEach(() => {
		exporter.reset();
		metrics.reset();
		// Also registers a context manager, so that a test can see an active span.
		new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }).register();
		Container.get(InternalMetrics).setSink(metrics.sink);
	});

	// Each test here sends real requests, so together they cover most ways to record a metric.
	afterEach(() => {
		expect(metrics.outsideSpec()).toEqual([]);
		expect(metrics.text()).not.toContain(TOOL_NAME);
		expect(metrics.text()).not.toContain(SECRET_INPUT);
		expect(metrics.text()).not.toContain(SECRET_OUTPUT);
		expect(metrics.text()).not.toContain(token);
	});

	/** The metric comes after the response, so the client can be faster. */
	async function requestMetric(method: string) {
		return await vi.waitFor(() => {
			const found = metrics
				.named('mcp.request.duration')
				.filter(({ attributes }) => attributes['mcp.method.name'] === method);
			expect(found).toHaveLength(1);
			return found[0];
		});
	}

	describe('requests and results', () => {
		it('records the duration of each request and the size of the result', async () => {
			mockRun().mockResolvedValue(SUCCESS);

			await callTool();

			expect(await requestMetric('tools/call')).toEqual({
				name: 'mcp.request.duration',
				value: expect.any(Number),
				unit: 'millisecond',
				attributes: {
					'n8n.mcp.server.type': 'custom',
					'mcp.method.name': 'tools/call',
					'n8n.mcp.outcome': 'ok',
					'mcp.protocol.version': expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
				},
			});
			expect((await requestMetric('initialize')).attributes).toMatchObject({
				'n8n.mcp.outcome': 'ok',
			});
			expect(metrics.named('mcp.tool.result_size')).toEqual([
				{
					name: 'mcp.tool.result_size',
					value: Buffer.byteLength(JSON.stringify([{ stage: SECRET_OUTPUT }])),
					unit: 'byte',
					attributes: { 'n8n.mcp.server.type': 'custom', 'n8n.mcp.tool.kind': 'workflow' },
				},
			]);
		});

		it('records the JSON-RPC error code of a request that fails', async () => {
			await callTool('no_such_tool').catch(() => undefined);

			expect((await requestMetric('tools/call')).attributes).toMatchObject({
				'n8n.mcp.outcome': 'unknown_tool',
				'rpc.status_code': '-32602',
			});
		});

		it('records a refused request', async () => {
			await postWithoutToken();

			expect((await requestMetric('tools/call')).attributes).toEqual({
				'n8n.mcp.server.type': 'custom',
				'mcp.method.name': 'tools/call',
				'n8n.mcp.outcome': 'no_credential',
			});
		});
	});

	describe('connections', () => {
		it('records a client that connects, by its registered name', async () => {
			const client = await connect();
			await client.close();

			await vi.waitFor(() =>
				expect(metrics.named('mcp.client.initialized')).toEqual([
					{
						name: 'mcp.client.initialized',
						attributes: {
							'n8n.mcp.server.type': 'custom',
							'n8n.mcp.client.name': 'Claude Code',
							'n8n.mcp.client.version': '1.0',
							'mcp.protocol.version': expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
							'n8n.mcp.client.capabilities': 'none',
							'n8n.mcp.client.extensions': 'none',
						},
					},
				]),
			);
		});

		it('records a client that connects with server/discover', async () => {
			const version = '2026-07-28';
			const { port } = testServer.httpServer.address() as AddressInfo;
			const response = await fetch(`http://127.0.0.1:${port}/mcp-servers/${slug}`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${token}`,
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
							'n8n.mcp.server.type': 'custom',
							'n8n.mcp.client.name': 'Claude Code',
							'n8n.mcp.client.version': '2.3',
							'mcp.protocol.version': version,
							'n8n.mcp.client.capabilities': 'extensions,sampling',
							'n8n.mcp.client.extensions': 'io.modelcontextprotocol/ui',
						},
					},
				]),
			);
			expect((await requestMetric('server/discover')).attributes).toMatchObject({
				'n8n.mcp.outcome': 'ok',
				'mcp.protocol.version': version,
			});
		});

		it('leaves the lookup of the client name out of the request duration', async () => {
			const names = Container.get(OAuthClientNamePort);
			let resume = () => {};
			const paused = new Promise<void>((resolve) => {
				resume = resolve;
			});
			// The first lookup is for the connection row, before the response.
			const lookup = vi
				.spyOn(names, 'getName')
				.mockResolvedValueOnce('Claude Code')
				.mockImplementation(async () => {
					await paused;
					return 'Claude Code';
				});

			await testServer.restlessAgent
				.post(`/mcp-servers/${slug}`)
				.set('Accept', 'application/json, text/event-stream')
				.set('Authorization', `Bearer ${token}`)
				.send({
					jsonrpc: '2.0',
					id: 1,
					method: 'initialize',
					params: {
						protocolVersion: '2025-06-18',
						capabilities: {},
						clientInfo: { name: 'observability-test', version: '1.0.0' },
					},
				})
				.expect(200);
			await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));

			try {
				await requestMetric('initialize');
				expect(metrics.named('mcp.client.initialized')).toEqual([]);
			} finally {
				resume();
			}
			await vi.waitFor(() => expect(metrics.named('mcp.client.initialized')).toHaveLength(1));
		});

		it('records the sign-in steps of a custom MCP server', () => {
			const resourceUrl = `${Container.get(UrlService).getInstanceBaseUrl()}/mcp-servers/${slug}`;
			const events = Container.get(EventService);

			events.emit('oauth-flow-step', { step: 'token', outcome: 'ok', resourceUrl });
			events.emit('oauth-flow-step', { step: 'token', outcome: 'error', resourceUrl });

			expect(metrics.named('mcp.oauth.steps').map(({ attributes }) => attributes)).toEqual(
				['ok', 'error'].map((outcome) => ({
					'n8n.mcp.server.type': 'custom',
					'n8n.mcp.signin.step': 'token',
					'n8n.mcp.outcome': outcome,
				})),
			);
		});
	});

	describe('building', () => {
		const actor = () => ({ userId: member.id, source: 'ui' as const });

		async function draftTool(options?: { draftVersionId: string }) {
			const [tool] = await findMcpServerTools(serverId);
			return await Container.get(McpServerToolsService).draftTool(
				member,
				projectId,
				serverId,
				tool.key,
				actor(),
				'description',
				options,
			);
		}

		it.each<{ outcome: string; draft: () => Promise<TextDraftResult> }>([
			{
				outcome: 'drafted',
				draft: async () => ({
					status: 'drafted',
					text: JSON.stringify({ description: 'Shows the pipeline.' }),
				}),
			},
			{ outcome: 'invalid_answer', draft: async () => ({ status: 'drafted', text: 'no JSON' }) },
			{ outcome: 'no_credits', draft: async () => ({ status: 'no_credits' }) },
			{ outcome: 'not_available', draft: async () => ({ status: 'not_available' }) },
			{
				outcome: 'model_failed',
				draft: async () => {
					throw new Error(SECRET_OUTPUT);
				},
			},
		])('records an AI draft with the outcome $outcome', async ({ outcome, draft }) => {
			const port = Container.get(TextDraftPort);
			vi.spyOn(port, 'isAvailable').mockResolvedValue(true);
			vi.spyOn(port, 'draft').mockImplementation(draft);

			await draftTool().catch(() => undefined);

			expect(metrics.named('mcp.draft.duration')).toEqual([
				{
					name: 'mcp.draft.duration',
					value: expect.any(Number),
					unit: 'millisecond',
					attributes: {
						'n8n.mcp.server.type': 'custom',
						'n8n.mcp.outcome': outcome,
						'n8n.mcp.draft.field': 'description',
						'n8n.mcp.draft.stage': 'tool',
					},
				},
			]);
			// A draft without credits must not become a failed builder action either.
			expect(metrics.named('mcp.builder.action')).toEqual([]);
		});

		it('records an AI draft that n8n could not save', async () => {
			const port = Container.get(TextDraftPort);
			vi.spyOn(port, 'isAvailable').mockResolvedValue(true);
			vi.spyOn(port, 'draft').mockResolvedValue({
				status: 'drafted',
				text: JSON.stringify({ description: 'Shows the pipeline.' }),
			});

			await expect(draftTool({ draftVersionId: uuidv7() })).rejects.toThrow();

			expect(metrics.named('mcp.draft.duration').map(({ attributes }) => attributes)).toEqual([
				expect.objectContaining({ 'n8n.mcp.outcome': 'save_failed' }),
			]);
		});

		const builderAction = (action: string, errorReason?: string) => ({
			name: 'mcp.builder.action',
			attributes: {
				'n8n.mcp.server.type': 'custom',
				'n8n.mcp.builder.action': action,
				'n8n.mcp.builder.result': errorReason ? 'error' : 'success',
				'n8n.mcp.builder.source': 'ui',
				...(errorReason && { 'n8n.mcp.builder.error_reason': errorReason }),
			},
		});

		it('records a publish that works, and then one that fails', async () => {
			const servers = Container.get(McpServersService);
			const emit = vi.spyOn(Container.get(EventService), 'emit');
			await servers.update(projectId, serverId, { description: 'New numbers.' }, actor());
			metrics.reset();
			const server = await findMcpServer(serverId);
			const publish = async (draftVersionId: string) =>
				await servers.publish(
					projectId,
					serverId,
					{ draftVersionId, versionName: 'Numbers' },
					actor(),
				);

			await publish(server!.draftVersionId);
			await expect(publish(uuidv7())).rejects.toThrow();

			expect(metrics.named('mcp.builder.action')).toEqual([
				builderAction('publish_server'),
				builderAction('publish_server', 'conflict'),
			]);
			expect(emit).toHaveBeenCalledWith(
				'mcp-server-builder-action-failed',
				expect.objectContaining({ action: 'publish_server', errorReason: 'conflict', serverId }),
			);
		});

		it('records an unpublish that works, and then one that fails', async () => {
			const servers = Container.get(McpServersService);
			const emit = vi.spyOn(Container.get(EventService), 'emit');

			await servers.unpublish(projectId, serverId, actor());
			await expect(servers.unpublish(projectId, uuidv7(), actor())).rejects.toThrow();

			expect(metrics.named('mcp.builder.action')).toEqual([
				builderAction('unpublish_server'),
				builderAction('unpublish_server', 'not_found'),
			]);
			expect(emit).toHaveBeenCalledWith(
				'mcp-server-builder-action-failed',
				expect.objectContaining({ action: 'unpublish_server', errorReason: 'not_found' }),
			);
		});
	});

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

	it('records a call that works as a root span, a tool span and one metric', async () => {
		mockRun().mockResolvedValue(SUCCESS);

		await callTool();

		const { root, children } = await toolCallTrace();
		expect(root).toMatchObject({
			name: `tools/call ${TOOL_NAME}`,
			kind: SpanKind.SERVER,
			instrumentationScope: { name: MCP_TRACER_NAME },
			status: { code: SpanStatusCode.UNSET },
		});
		expect(root.attributes).toEqual({
			'http.request.method': 'POST',
			'mcp.method.name': 'tools/call',
			'gen_ai.tool.name': TOOL_NAME,
			'http.response.status_code': 200,
			'n8n.mcp.outcome': 'ok',
			'n8n.mcp.client.name': 'Claude Code',
			'n8n.mcp.server.type': 'custom',
			'n8n.mcp.server.id': serverId,
			'n8n.mcp.server.name': 'Sales tools',
			'n8n.mcp.server.preview': false,
			'n8n.mcp.tool.kind': 'workflow',
			'n8n.mcp.tool.status': 'success',
		});
		expect(children).toHaveLength(1);
		expect(children[0]).toMatchObject({
			name: `execute_tool ${TOOL_NAME}`,
			status: { code: SpanStatusCode.UNSET },
		});
		expect(children[0].spanContext().traceId).toBe(root.spanContext().traceId);
		const shared = {
			'n8n.mcp.client.name': 'Claude Code',
			'n8n.mcp.server.type': 'custom',
			'n8n.mcp.server.id': serverId,
			'n8n.mcp.server.preview': false,
			'n8n.mcp.tool.kind': 'workflow',
			'n8n.mcp.tool.status': 'success',
		};
		expect(children[0].attributes).toEqual({
			...shared,
			'gen_ai.operation.name': 'execute_tool',
			'gen_ai.tool.name': TOOL_NAME,
			'n8n.execution.id': '1',
			'gen_ai.tool.call.arguments': JSON.stringify({ owner_email: SECRET_INPUT }),
			'gen_ai.tool.call.result': JSON.stringify({
				content: [{ type: 'text', text: JSON.stringify([{ stage: SECRET_OUTPUT }]) }],
			}),
		});
		expect(metrics.distributions('mcp.tool.duration')).toEqual([
			[
				'mcp.tool.duration',
				expect.any(Number),
				{ unit: 'millisecond', attributes: shared, spanContext: children[0].spanContext() },
			],
		]);
	});

	it('marks the root span, the tool span and the metric of a call on the test URL as a preview', async () => {
		mockRun().mockResolvedValue(SUCCESS);
		const previewPath = `${slug}/preview`;
		const client = await connect(previewPath, await tokenFor(previewPath));

		await client.callTool({ name: TOOL_NAME, arguments: {} });
		await client.close();

		const { root, children } = await toolCallTrace();
		const preview = { 'n8n.mcp.server.preview': true };
		expect(root.attributes).toMatchObject(preview);
		expect(children).toHaveLength(1);
		expect(children[0].attributes).toMatchObject(preview);
		expect(metrics.distributions('mcp.tool.duration')).toEqual([
			[
				'mcp.tool.duration',
				expect.any(Number),
				expect.objectContaining({ attributes: expect.objectContaining(preview) }),
			],
		]);
	});

	// The server offers no change notifications yet, so the SDK ends the stream after the first event.
	it('records a notification stream with its own method', async () => {
		const version = '2026-07-28';
		const { port } = testServer.httpServer.address() as AddressInfo;
		const response = await fetch(`http://127.0.0.1:${port}/mcp-servers/${slug}`, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: 'application/json, text/event-stream',
				'Content-Type': 'application/json',
				'MCP-Protocol-Version': version,
				'Mcp-Method': 'subscriptions/listen',
			},
			body: JSON.stringify({
				jsonrpc: '2.0',
				id: 1,
				method: 'subscriptions/listen',
				params: {
					notifications: { toolsListChanged: true },
					_meta: {
						'io.modelcontextprotocol/protocolVersion': version,
						'io.modelcontextprotocol/clientInfo': { name: 'stream-test', version: '1.0.0' },
						'io.modelcontextprotocol/clientCapabilities': {},
					},
				},
			}),
		});
		expect(response.headers.get('content-type')).toContain('text/event-stream');
		await response.text();

		const [root] = await vi.waitFor(() => {
			const spans = exporter.getFinishedSpans();
			expect(spans).toHaveLength(1);
			return spans;
		});
		expect(root.name).toBe('subscriptions/listen');
		expect(root.status.code).toBe(SpanStatusCode.UNSET);
		expect(root.attributes).toMatchObject({
			'mcp.method.name': 'subscriptions/listen',
			'n8n.mcp.outcome': 'ok',
		});
	});

	it('records a call to an unknown tool as a failed root span, with no tool span and no metric', async () => {
		await callTool('no_such_tool').catch(() => undefined);

		const { root, children } = await toolCallTrace();
		expect(root.name).toBe('tools/call');
		expect(root.status.code).toBe(SpanStatusCode.ERROR);
		expect(root.attributes).toMatchObject({
			'http.response.status_code': 200,
			'n8n.mcp.outcome': 'unknown_tool',
			'rpc.status_code': '-32602',
			'error.type': '-32602',
		});
		expect(JSON.stringify(root.attributes)).not.toContain('no_such_tool');
		expect(children).toEqual([]);
		expect(metrics.distributions('mcp.tool.duration')).toEqual([]);
	});

	it('records the error reason of a failed run, without the text of the error', async () => {
		mockRun().mockResolvedValue(FAILED_RUN);

		await callTool();

		const { children } = await toolCallTrace();
		expect(children[0].status).toEqual({ code: SpanStatusCode.ERROR });
		expect(children[0].attributes).toMatchObject({
			'n8n.mcp.tool.status': 'error',
			'n8n.mcp.tool.error_reason': 'run_error',
			'error.type': 'run_error',
		});
		expect(JSON.stringify(children[0].attributes)).not.toContain(SECRET_OUTPUT);
		expect(metrics.sink.distribution).toHaveBeenCalledWith(
			'mcp.tool.duration',
			expect.any(Number),
			expect.objectContaining({
				attributes: expect.objectContaining({ 'n8n.mcp.tool.error_reason': 'run_error' }),
			}),
		);
	});

	it.each(['the tool is looked up', 'the tool runs'])(
		'keeps the result of the tool in the trace when the client disconnects while %s',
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
			onTestFinished(beforeMcpServerToolLookup(async () => await pauseAt('the tool is looked up')));
			const run = mockRun().mockImplementation(async () => {
				await pauseAt('the tool runs');
				return FAILED_RUN;
			});
			const requestEnd = vi.spyOn(McpRequestTrace.prototype, 'end');

			const abort = new AbortController();
			const { port } = testServer.httpServer.address() as AddressInfo;
			const request = fetch(`http://127.0.0.1:${port}/mcp-servers/${slug}`, {
				method: 'POST',
				signal: abort.signal,
				headers: {
					Authorization: `Bearer ${token}`,
					Accept: 'application/json, text/event-stream',
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({
					jsonrpc: '2.0',
					id: 1,
					method: 'tools/call',
					params: { name: TOOL_NAME, arguments: { owner_email: SECRET_INPUT } },
				}),
			}).catch(() => undefined);
			await vi.waitFor(() => expect(reached).toHaveBeenCalled());
			abort.abort();
			await request;
			await vi.waitFor(() => expect(requestEnd).toHaveBeenCalled());
			resume();

			await vi.waitFor(() => expect(run).toHaveBeenCalled());
			await vi.waitFor(() =>
				expect(exporter.getFinishedSpans().map(({ name }) => name)).toEqual([
					`execute_tool ${TOOL_NAME}`,
					`tools/call ${TOOL_NAME}`,
				]),
			);
			const [tool, root] = exporter.getFinishedSpans();
			expect(tool.attributes['n8n.mcp.tool.status']).toBe('error');
			expect(root.attributes['n8n.mcp.outcome']).toBe('client_disconnected');
			expect(root.attributes['error.type']).toBe('tool_error');
		},
	);

	it('marks the tool span and the root span as failed when the run throws', async () => {
		mockRun().mockRejectedValue(new Error('Lost the DB'));

		await callTool().catch(() => undefined);

		const { root, children } = await toolCallTrace();
		expect(root.status.code).toBe(SpanStatusCode.ERROR);
		expect(root.attributes).toMatchObject({
			'n8n.mcp.outcome': 'rpc_error',
			'rpc.status_code': '-32603',
			'error.type': '-32603',
		});
		expect(children[0].attributes['n8n.mcp.tool.error_reason']).toBe('unexpected');
	});

	it('shows a failed tool on the root span, although the request itself worked', async () => {
		mockRun().mockResolvedValue(FAILED_RUN);

		await callTool();

		const { root, children } = await toolCallTrace();
		expect(root.status.code).toBe(SpanStatusCode.ERROR);
		expect(root.attributes).toMatchObject({
			'http.response.status_code': 200,
			'n8n.mcp.outcome': 'ok',
			'n8n.mcp.tool.status': 'error',
			'n8n.mcp.tool.error_reason': children[0].attributes['n8n.mcp.tool.error_reason'],
			'error.type': 'tool_error',
		});
	});

	it('names no tool on the root span of a batch with several calls, but shows that one failed', async () => {
		mockRun().mockResolvedValueOnce(FAILED_RUN).mockResolvedValueOnce(SUCCESS);
		const call = (id: number) => ({
			jsonrpc: '2.0',
			id,
			method: 'tools/call',
			params: { name: TOOL_NAME, arguments: {} },
		});

		await testServer.restlessAgent
			.post(`/mcp-servers/${slug}`)
			.set('Accept', 'application/json, text/event-stream')
			.set('Authorization', `Bearer ${token}`)
			.send([call(1), call(2)])
			.expect(200);

		const { root, children } = await toolCallTrace();
		expect(children).toHaveLength(2);
		expect(root.name).toBe('tools/call');
		expect(root.attributes).not.toHaveProperty(['gen_ai.tool.name']);
		expect(root.attributes).not.toHaveProperty(['n8n.mcp.tool.status']);
		expect(root.status.code).toBe(SpanStatusCode.ERROR);
	});

	it('records why n8n refused a tool call', async () => {
		mockRun().mockResolvedValue({ status: 'refused', reason: 'not_published' });

		await callTool();

		const { children } = await toolCallTrace();
		expect(children[0].attributes).toMatchObject({
			'n8n.mcp.tool.status': 'error',
			'n8n.mcp.tool.error_reason': 'refused',
			'n8n.mcp.tool.refusal_reason': 'not_published',
		});
	});

	it('records the arguments and the message of a call with invalid input', async () => {
		const message = 'The input owner_email must be a string.';
		mockRun().mockResolvedValue({ status: 'invalid_input', message });

		await callTool().catch(() => undefined);

		const { children } = await toolCallTrace();
		expect(children[0].attributes).toMatchObject({
			'error.type': 'invalid_input',
			'gen_ai.tool.call.arguments': JSON.stringify({ owner_email: SECRET_INPUT }),
			'gen_ai.tool.call.result': JSON.stringify(message),
		});
		// The client gets a protocol error, so there is no tool result to measure.
		expect(metrics.named('mcp.tool.result_size')).toEqual([]);
	});

	it('marks the tool span as failed when the run goes on after the answer, so that n8n keeps the trace', async () => {
		mockRun().mockResolvedValue({
			status: 'running',
			executionId: '1',
			finished: Promise.resolve(),
			trigger: 'executeWorkflow',
		});

		await callTool();

		const { children } = await toolCallTrace();
		expect(children[0].status).toEqual({ code: SpanStatusCode.ERROR });
		expect(children[0].attributes).toMatchObject({
			'n8n.mcp.tool.status': 'unfinished',
			'n8n.mcp.tool.error_reason': 'still_running',
			'error.type': 'still_running',
		});
	});

	/** A tool that n8n adds to the server has the same records as a tool of the builder. */
	async function expectBuiltInToolCall(call: {
		name: string;
		args: Record<string, unknown>;
		kind: string;
		status: string;
		reason?: string;
		/** A part of the result. A call that throws has no result. */
		result?: string;
	}) {
		const { name, args, kind, status, reason, result } = call;
		const { children } = await toolCallTrace();
		const shared = {
			'n8n.mcp.client.name': 'Claude Code',
			'n8n.mcp.server.type': 'custom',
			'n8n.mcp.server.id': serverId,
			'n8n.mcp.server.preview': false,
			'n8n.mcp.tool.kind': kind,
			'n8n.mcp.tool.status': status,
			...(reason && { 'n8n.mcp.tool.error_reason': reason }),
		};
		expect(children).toHaveLength(1);
		expect(children[0].attributes).toEqual({
			...shared,
			'gen_ai.operation.name': 'execute_tool',
			'gen_ai.tool.call.arguments': JSON.stringify(args),
			...(result && { 'gen_ai.tool.call.result': expect.stringContaining(result) }),
			'gen_ai.tool.name': name,
			...(reason && { 'error.type': reason }),
		});
		expect(metrics.distributions('mcp.tool.duration')).toEqual([
			[
				'mcp.tool.duration',
				expect.any(Number),
				{ unit: 'millisecond', attributes: shared, spanContext: children[0].spanContext() },
			],
		]);
	}

	describe('with a file on the server', () => {
		const FILE_ID = 'file-1';

		beforeEach(() => {
			const files = Container.get(McpServerFilePort);
			const file = mock<McpServerFileDto>({
				id: FILE_ID,
				fileName: 'prices.txt',
				mimeType: 'text/plain',
			});
			vi.spyOn(files, 'isAvailable').mockReturnValue(true);
			vi.spyOn(files, 'list').mockResolvedValue([file]);
			vi.spyOn(files, 'read').mockImplementation(async ({ fileId }) =>
				fileId === FILE_ID ? { file, content: SECRET_OUTPUT, truncated: false } : null,
			);
		});

		it.each([
			{
				name: 'list_resources',
				args: {},
				status: 'success',
				reason: undefined,
				result: 'prices.txt',
			},
			{
				name: 'read_resource',
				args: { uri: `n8n://files/${FILE_ID}` },
				status: 'success',
				reason: undefined,
				result: SECRET_OUTPUT,
			},
			{
				name: 'read_resource',
				args: {},
				status: 'error',
				reason: 'invalid_input',
				result: '"isError":true',
			},
			{
				name: 'read_resource',
				args: { uri: 'n8n://files/other' },
				status: 'error',
				reason: 'not_found',
				result: '"isError":true',
			},
		])('records $name as a tool call: $status $reason', async (call) => {
			await callTool(call.name, call.args);

			await expectBuiltInToolCall({ ...call, kind: 'resource' });
		});

		it('does not look up the client name while traces and metrics are off', async () => {
			trace.disable();
			Container.get(InternalMetrics).setSink(undefined);
			// The first use of a client looks up its name for the list of connections.
			await callTool('list_resources', {});
			const getName = vi.spyOn(Container.get(OAuthClientNamePort), 'getName');

			const result = await callTool('list_resources', {});

			expect(result.structuredContent).toEqual({
				files: [{ name: 'prices.txt', uri: `n8n://files/${FILE_ID}`, mimeType: 'text/plain' }],
			});
			expect(getName).not.toHaveBeenCalled();
		});

		it('records the metric with the client name while only the traces are off', async () => {
			trace.disable();

			await callTool('list_resources', {});

			expect(metrics.distributions('mcp.tool.duration')).toEqual([
				[
					'mcp.tool.duration',
					expect.any(Number),
					expect.objectContaining({
						attributes: expect.objectContaining({
							'n8n.mcp.client.name': 'Claude Code',
							'n8n.mcp.tool.kind': 'resource',
						}),
					}),
				],
			]);
		});

		it('records a file read that throws as an unexpected failure', async () => {
			vi.spyOn(Container.get(McpServerFilePort), 'read').mockRejectedValue(
				new Error('Lost the DB'),
			);

			const args = { uri: `n8n://files/${FILE_ID}` };
			await callTool('read_resource', args).catch(() => undefined);

			await expectBuiltInToolCall({
				name: 'read_resource',
				args,
				kind: 'resource',
				status: 'error',
				reason: 'unexpected',
			});
		});
	});

	describe('with a skill on the server', () => {
		let skillUri: string;

		beforeEach(async () => {
			vi.spyOn(Container.get(SkillsGate), 'isEnabled', 'get').mockReturnValue(true);
			const skill = await createSkill({ projectId, content: { name: 'Brand voice' } });
			skillUri = `skill://${skill.id}/brand-voice/SKILL.md`;
			await createMcpServerTool({
				id: uuidv7(),
				serverId,
				kind: 'skill',
				targetId: skill.id,
				toolName: `skill:${skill.id}`,
				description: '',
				draftSource: 'defaults',
				toolData: { skillName: 'Brand voice' },
				position: 1,
			});
		});

		it.each([
			{
				name: 'list_skills',
				args: () => ({}),
				status: 'success',
				reason: undefined,
				result: 'Write in our voice',
			},
			{
				name: 'read_skill',
				args: () => ({ uri: skillUri }),
				status: 'success',
				reason: undefined,
				result: 'Write in our voice',
			},
			{
				name: 'read_skill',
				args: () => ({}),
				status: 'error',
				reason: 'invalid_input',
				result: '"isError":true',
			},
			{
				name: 'read_skill',
				args: () => ({ uri: 'skill://other/other/SKILL.md' }),
				status: 'error',
				reason: 'not_found',
				result: '"isError":true',
			},
		])('records $name as a tool call: $status $reason', async (call) => {
			const args = call.args();
			await callTool(call.name, args);

			await expectBuiltInToolCall({ ...call, args, kind: 'skill' });
		});
	});

	it.each([
		{
			step: 'the server lookup',
			fail: () => vi.spyOn(Container.get(CustomMcpServersGate), 'isEnabled'),
			knowsServer: false,
		},
		{
			step: 'the token check',
			fail: () => vi.spyOn(Container.get(ResourceAdmission), 'admit'),
			knowsServer: true,
		},
	])('records a failed root span when $step throws', async ({ fail, knowsServer }) => {
		fail().mockRejectedValue(new Error('Lost the DB'));

		await testServer.restlessAgent
			.post(`/mcp-servers/${slug}`)
			.set('Accept', 'application/json, text/event-stream')
			.set('Authorization', `Bearer ${token}`)
			.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: TOOL_NAME } })
			.expect(500);

		const { root, children } = await toolCallTrace();
		expect(root.status.code).toBe(SpanStatusCode.ERROR);
		expect(root.attributes).toEqual({
			'http.request.method': 'POST',
			'mcp.method.name': 'tools/call',
			'http.response.status_code': 500,
			'n8n.mcp.outcome': 'error',
			'error.type': '500',
			'n8n.mcp.server.type': 'custom',
			'n8n.mcp.server.preview': false,
			...(knowsServer && {
				'n8n.mcp.server.id': serverId,
				'n8n.mcp.server.name': 'Sales tools',
			}),
		});
		expect(children).toEqual([]);
	});

	it('records a request without a token as a root span only, and not as an error', async () => {
		await postWithoutToken();

		const { root, children } = await toolCallTrace();
		expect(root.status.code).toBe(SpanStatusCode.UNSET);
		expect(root.attributes).toMatchObject({
			'http.response.status_code': 401,
			'n8n.mcp.outcome': 'no_credential',
			'n8n.mcp.server.id': serverId,
		});
		expect(children).toEqual([]);
		expect(metrics.distributions('mcp.tool.duration')).toEqual([]);
	});

	it('records a request to an unknown server', async () => {
		await postWithoutToken('no-such-server');

		const { root } = await toolCallTrace();
		expect(root.attributes).toMatchObject({
			'http.response.status_code': 404,
			'n8n.mcp.outcome': 'not_found',
		});
		expect(root.attributes).not.toHaveProperty('n8n.mcp.server.id');
	});

	it.each([
		{ httpMethod: 'GET', known: true, httpStatus: 405, outcome: 'bad_request' },
		{ httpMethod: 'DELETE', known: true, httpStatus: 405, outcome: 'bad_request' },
		{ httpMethod: 'GET', known: false, httpStatus: 404, outcome: 'not_found' },
	])(
		'records a $httpMethod request that gets a $httpStatus as a root span, and not as an error',
		async ({ httpMethod, known, httpStatus, outcome }) => {
			const { port } = testServer.httpServer.address() as AddressInfo;
			const response = await fetch(
				`http://127.0.0.1:${port}/mcp-servers/${known ? slug : 'no-such-server'}`,
				{ method: httpMethod },
			);
			expect(response.status).toBe(httpStatus);

			const root = await vi.waitFor(() => {
				const [span] = exporter.getFinishedSpans();
				if (!span) throw new Error('The root span has not ended');
				return span;
			});
			expect(root).toMatchObject({ kind: SpanKind.SERVER, status: { code: SpanStatusCode.UNSET } });
			expect(root.attributes).toEqual({
				'http.request.method': httpMethod,
				'mcp.method.name': 'unknown',
				'http.response.status_code': httpStatus,
				'n8n.mcp.outcome': outcome,
				'n8n.mcp.server.type': 'custom',
				'n8n.mcp.server.preview': false,
				...(known && { 'n8n.mcp.server.id': serverId, 'n8n.mcp.server.name': 'Sales tools' }),
			});
			expect(metrics.distributions('mcp.tool.duration')).toEqual([]);
		},
	);

	it('records a Data Table operation of the workflow below the tool span', async () => {
		vi.spyOn(Container.get(DataTableService), 'getManyRowsAndCount').mockResolvedValue({
			count: 40,
			data: [{ id: 1, createdAt: new Date(), updatedAt: new Date(), stage: SECRET_OUTPUT }],
		});
		mockRun().mockImplementation(async () => {
			await Container.get(DataTableProxyService)
				.makeDataTableOperations(projectId, 'table-1')
				.getManyRowsAndCount({});
			return SUCCESS;
		});

		await callTool();

		const { children } = await toolCallTrace();
		const step = exporter.getFinishedSpans().find(({ name }) => name === 'data_table get_rows');
		expect(step?.parentSpanContext?.spanId).toBe(children[0].spanContext().spanId);
		expect(step?.attributes).toEqual({
			'n8n.data_table.operation': 'get_rows',
			'n8n.data_table.id': 'table-1',
			'n8n.data_table.row_count': 1,
		});
	});

	it.each([{ dryRun: true }, { dryRun: false }])(
		'counts each changed row one time when dryRun is $dryRun',
		async ({ dryRun }) => {
			const table = await createDataTable(project, {
				columns: [{ name: 'stage', type: 'string' }],
				data: [{ stage: 'open' }, { stage: 'open' }, { stage: 'won' }],
			});
			const filter = (value: string): DataTableFilter => ({
				type: 'and',
				filters: [{ columnName: 'stage', condition: 'eq', value }],
			});
			mockRun().mockImplementation(async () => {
				const operations = Container.get(DataTableProxyService).makeDataTableOperations(
					projectId,
					table.id,
				);
				// The update keeps the value, so that the delete finds the same rows in both cases.
				const data = { stage: 'open' };
				await operations.updateRows({ filter: filter('open'), data, dryRun });
				await operations.upsertRow({ filter: filter('won'), data: { stage: 'won' }, dryRun });
				await operations.deleteRows({ filter: filter('open'), dryRun });
				return SUCCESS;
			});

			await callTool();

			const { children } = await toolCallTrace();
			const steps = exporter
				.getFinishedSpans()
				.filter((span) => span.parentSpanContext?.spanId === children[0].spanContext().spanId);
			expect(
				steps.map(({ name, attributes }) => [name, attributes['n8n.data_table.row_count']]),
			).toEqual([
				['data_table update_rows', 2],
				['data_table upsert_row', 1],
				['data_table delete_rows', 2],
			]);
		},
	);

	it('records no span for a Data Table operation outside an MCP call', async () => {
		vi.spyOn(Container.get(DataTableService), 'getManyRowsAndCount').mockResolvedValue({
			count: 0,
			data: [],
		});

		await Container.get(DataTableProxyService)
			.makeDataTableOperations(projectId, 'table-1')
			.getManyRowsAndCount({});

		expect(exporter.getFinishedSpans()).toEqual([]);
	});

	it('does not make an MCP span active when the workflow starts', async () => {
		let activeSpan: unknown = 'the workflow did not start';
		mockRun().mockImplementation(async () => {
			activeSpan = trace.getActiveSpan();
			return SUCCESS;
		});

		await callTool();

		expect(activeSpan).toBeUndefined();
	});
});

describe('Custom MCP server spans and metrics, sent to a local server in place of Sentry', () => {
	interface Received {
		path: string;
		headers: IncomingHttpHeaders;
		body: string;
	}

	let received: Received[];
	let answer: 'ok' | 'error' | 'nothing';
	let sentryServer: Server;
	let dsn: string;
	let errorReporter: ErrorReporter;
	let customerExporter: InMemorySpanExporter;
	let traces: InternalSentryTraces;
	let requestStart: MockInstance<McpObservability['startRequest']>;
	let requestEnd: MockInstance<McpRequestTrace['end']>;

	beforeAll(async () => {
		sentryServer = createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on('data', (chunk: Buffer) => chunks.push(chunk));
			req.on('end', () => {
				const raw = Buffer.concat(chunks);
				const body = req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw;
				received.push({ path: req.url ?? '', headers: req.headers, body: body.toString('latin1') });
				if (answer === 'nothing') return;
				res.writeHead(answer === 'ok' ? 200 : 500).end('{}');
			});
		});
		await new Promise<void>((resolve) => sentryServer.listen(0, '127.0.0.1', resolve));
		dsn = `http://publickey@127.0.0.1:${(sentryServer.address() as AddressInfo).port}/42`;

		errorReporter = Container.get(ErrorReporter);
		await outsideTestMode(
			async () =>
				await errorReporter.init({
					serverType: 'main',
					dsn,
					release: SENTRY_RELEASE,
					environment: 'staging',
					serverName: 'instance-1',
					releaseDate: new Date(),
					withEventLoopBlockDetection: false,
					tracesSampleRate: 1,
					profilingEnabled: false,
					eligibleIntegrations: { Http: true },
				}),
		);
		expect(errorReporter.isSentryActive()).toBe(true);
		// The local server runs in this process, so the SDK also traces the requests to it. Without
		// this filter, each event that the SDK sends causes the next one.
		Sentry.addEventProcessor((event) =>
			event.transaction?.startsWith('POST /api/42/') ? null : event,
		);
	});

	afterAll(async () => {
		sentryServer.closeAllConnections();
		await new Promise((resolve) => sentryServer.close(resolve));
		await Sentry.close(100);
	});

	beforeEach(async () => {
		await Sentry.flush(1000);
		received = [];
		answer = 'ok';
		requestStart = vi.spyOn(Container.get(McpObservability), 'startRequest');
		requestEnd = vi.spyOn(McpRequestTrace.prototype, 'end');
	});

	/** Starts the real tracing setup, with a customer export next to the internal route. */
	async function start(internalSentryTracesEnabled: boolean, reporter = errorReporter) {
		const config = mock<TracingSourcesConfig>({
			internalSentryTracesEnabled,
			daytonaTracingEnabled: false,
			microsoftAgent365TracingEnabled: false,
			microsoftAgent365ExportEnabled: false,
		});
		traces = new InternalSentryTraces(
			mock<Logger>(),
			config,
			mock<SentryConfig>({
				backendDsn: dsn,
				environment: 'staging',
				deploymentName: 'instance-1',
			}),
			reporter,
			Container.get(OutboundHttp),
			Container.get(InternalMetrics),
		);
		const sdk = new OtelSdk(mock<Logger>(), config, traces);
		sdk.start();
		customerExporter = new InMemorySpanExporter();
		await sdk.apply({
			spanProcessors: [new SimpleSpanProcessor(customerExporter)],
			sampler: new AlwaysOnSampler(),
			propagator: new W3CTraceContextPropagator(),
		});
	}

	async function flush() {
		// The root span ends just after the response.
		await vi.waitFor(() =>
			expect(requestEnd).toHaveBeenCalledTimes(requestStart.mock.calls.length),
		);
		await traces.shutdown();
		await Sentry.flush(2000);
	}

	const tracesSent = () => received.filter(({ path }) => path.includes('/otlp/'));
	const envelopesSent = () => received.filter(({ path }) => path.includes('/envelope/'));
	const metricsSent = () =>
		envelopesSent().filter(({ body }) => body.includes('mcp.tool.duration'));
	const sdkSpansSent = () =>
		envelopesSent().filter(
			({ body }) =>
				body.includes('"type":"transaction"') && body.includes('"transaction":"POST /mcp-servers/'),
		);

	it('sends the trace and the metric with the same release, environment and instance name', async () => {
		mockRun().mockRejectedValue(new Error('Lost the DB'));
		await start(true);

		await callTool().catch(() => undefined);
		await flush();

		const [sentTrace] = tracesSent();
		expect(sentTrace.path).toBe('/api/42/integration/otlp/v1/traces/');
		expect(sentTrace.headers['x-sentry-auth']).toBe(
			'Sentry sentry_version=7, sentry_key=publickey',
		);
		const [sentMetric] = metricsSent();
		expect(sentMetric.path).toMatch(/^\/api\/42\/envelope\//);
		for (const { body } of [sentTrace, sentMetric]) {
			for (const text of [
				'sentry.release',
				SENTRY_RELEASE,
				'sentry.environment',
				'staging',
				'server.address',
				'instance-1',
				'n8n.mcp.tool.error_reason',
				'unexpected',
			]) {
				expect(body).toContain(text);
			}
		}
	});

	it('gives the metric the trace ID of the MCP trace', async () => {
		mockRun().mockRejectedValue(new Error('Lost the DB'));
		await start(true);

		await callTool().catch(() => undefined);
		await flush();

		const [, traceId] = /"trace_id":"([0-9a-f]{32})"[^{}]*"name":"mcp\.tool\.duration"/.exec(
			metricsSent()[0].body,
		)!;
		// OTLP sends the ID as bytes.
		const idBytes = Buffer.from(traceId, 'hex').toString('latin1');
		expect(tracesSent().some(({ body }) => body.includes(idBytes))).toBe(true);
	});

	it.each(['OTEL_SDK_DISABLED is true', 'another OpenTelemetry setup is registered'])(
		'still sends the metric, but no MCP trace, when %s',
		async (reason) => {
			if (reason.startsWith('OTEL_SDK_DISABLED')) vi.stubEnv('OTEL_SDK_DISABLED', 'true');
			else new NodeTracerProvider().register();
			mockRun().mockRejectedValue(new Error('Lost the DB'));
			await start(true);

			await callTool().catch(() => undefined);
			await flush();

			expect(metricsSent()).toHaveLength(1);
			expect(tracesSent()).toEqual([]);
			expect(sdkSpansSent().length).toBeGreaterThan(0);
		},
	);

	it('gives an n8n error during a call the trace ID of the MCP trace', async () => {
		const message = 'n8n could not save the execution';
		mockRun().mockImplementation(async () => {
			await new Promise((resolve) => setImmediate(resolve));
			errorReporter.error(new Error(message));
			return SUCCESS;
		});
		await start(true);

		await callTool();
		await flush();

		const errors = envelopesSent().filter(({ body }) => body.includes(message));
		expect(errors).toHaveLength(1);
		const [, traceId] = /"contexts":\{"trace":\{[^{}]*"trace_id":"([0-9a-f]{32})"/.exec(
			errors[0].body,
		)!;
		// OTLP sends the ID as bytes.
		const idBytes = Buffer.from(traceId, 'hex').toString('latin1');
		expect(tracesSent().some(({ body }) => body.includes(idBytes))).toBe(true);
	});

	it('sends the arguments and the result of a failed call, without named secrets and headers', async () => {
		const secret = 'kept-private-1';
		mockRun().mockResolvedValue({
			...FAILED_RUN,
			error: {
				message: JSON.stringify({ reason: 'No such owner', auth: { password: secret } }),
				nodeType: 'n8n-nodes-base.stopAndError',
			},
		});
		await start(true);

		await callTool(TOOL_NAME, {
			owner_email: SECRET_INPUT,
			apiKey: secret,
			filter: [{ connection: { access_token: secret } }],
		});
		await flush();

		const traceBodies = tracesSent()
			.map(({ body }) => body)
			.join();
		expect(traceBodies).toContain(SECRET_INPUT);
		expect(traceBodies).toContain('No such owner');
		const sent = received.map(({ body }) => body).join();
		expect(sent).not.toContain(secret);
		expect(sent).not.toContain(token);
		expect(
			metricsSent()
				.map(({ body }) => body)
				.join(),
		).not.toContain('gen_ai.tool.call');
	});

	it('replaces the span of the Sentry SDK, and keeps the MCP spans out of the customer export', async () => {
		mockRun().mockImplementation(async () => {
			trace.getTracer('n8n-workflow').startSpan('workflow.execute').end();
			throw new Error('Lost the DB');
		});
		await start(true);

		await callTool().catch(() => undefined);
		await flush();

		expect(tracesSent().length).toBeGreaterThan(0);
		expect(sdkSpansSent()).toEqual([]);
		const customerSpans = customerExporter.getFinishedSpans();
		expect(customerSpans.map(({ name }) => name)).toEqual(['workflow.execute']);
		expect(customerSpans[0].parentSpanContext).toBeUndefined();
		expect(tracesSent().some(({ body }) => body.includes('workflow.execute'))).toBe(false);
	});

	it('sends the request durations and the counters to Sentry', async () => {
		mockRun().mockResolvedValue(SUCCESS);
		await start(true);

		await callTool();
		await flush();

		const sent = envelopesSent()
			.map(({ body }) => body)
			.join('\n');
		expect(sent).toContain('trace_metric');
		for (const name of ['mcp.request.duration', 'mcp.tool.result_size', 'mcp.client.initialized']) {
			expect(sent).toContain(name);
		}
	});

	it('sends no MCP trace and no metric when the pilot is off, and keeps the span of the Sentry SDK', async () => {
		mockRun().mockRejectedValue(new Error('Lost the DB'));
		await start(false);

		await callTool().catch(() => undefined);
		await flush();

		expect(tracesSent()).toEqual([]);
		expect(envelopesSent().filter(({ body }) => body.includes('trace_metric'))).toEqual([]);
		expect(sdkSpansSent().length).toBeGreaterThan(0);
		expect(customerExporter.getFinishedSpans()).toEqual([]);
	});

	it('keeps the span of the Sentry SDK for a request that fails before it reaches the MCP server', async () => {
		await start(true);

		await testServer.restlessAgent
			.post(`/mcp-servers/${slug}`)
			.set('Content-Type', 'application/json')
			.send('{ not JSON');
		await flush();

		expect(requestStart).not.toHaveBeenCalled();
		expect(sdkSpansSent()).toHaveLength(1);
	});

	it('sends no MCP trace and no metric for a release that is older than six weeks', async () => {
		mockRun().mockRejectedValue(new Error('Lost the DB'));
		const reporter = new ErrorReporter(mock<Logger>(), mock());
		await outsideTestMode(
			async () =>
				await reporter.init({
					serverType: 'main',
					dsn,
					release: SENTRY_RELEASE,
					environment: 'staging',
					serverName: 'instance-1',
					releaseDate: new Date(Date.now() - 43 * 24 * 60 * 60 * 1000),
					withEventLoopBlockDetection: false,
					tracesSampleRate: 1,
					profilingEnabled: false,
				}),
		);
		await start(true, reporter);

		await callTool().catch(() => undefined);
		await flush();

		expect(tracesSent()).toEqual([]);
		expect(metricsSent()).toEqual([]);
	});

	it.each(['error', 'nothing'] as const)(
		'answers the tool call when Sentry answers with: %s',
		async (sentryAnswer) => {
			answer = sentryAnswer;
			// A failed run, because n8n always sends its trace.
			const run = mockRun().mockResolvedValue(FAILED_RUN);
			await start(true);

			await callTool();
			await Sentry.flush(200);
			await vi.waitFor(() => expect(tracesSent().length).toBeGreaterThan(0), { timeout: 10_000 });
			run.mockResolvedValue(SUCCESS);
			const result = await callTool();

			expect(result.isError).toBeUndefined();
			expect(JSON.stringify(result.content)).toContain(SECRET_OUTPUT);
			await vi.waitFor(() => expect(metricsSent().length).toBeGreaterThan(0), { timeout: 10_000 });
		},
	);
});
