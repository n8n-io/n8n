import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CUSTOM_MCP_SERVERS_FLAG_VARIANT } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { AgentToolPort } from '@n8n/backend-module-mcp-servers';
import {
	clearMcpServerTables,
	createMcpServer,
	createMcpServerTool,
} from '@n8n/backend-module-mcp-servers/testing';
import {
	CacheService,
	EventService,
	PostHogClient,
	UrlService,
	type OAuthDiscoveryClient,
} from '@n8n/backend-services';
import { MCP_ATTR, MCP_TRACER_NAME } from '@n8n/backend-services/observability';
import {
	createActiveWorkflow,
	createTeamProject,
	linkUserToProject,
	mockInstance,
	testDb,
} from '@n8n/backend-test-utils';
import { ExecutionsConfig } from '@n8n/config';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { LocalAuthorizationServer } from '@n8n/inbound-auth';
import { DataSource } from '@n8n/typeorm';
import { ErrorReporter, getErrorTrace, type ErrorTrace } from 'n8n-core';
import { ProxyTracerProvider, SpanStatusCode, TraceFlags, trace } from '@opentelemetry/api';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-base';
import { ExecuteWorkflowTrigger } from 'n8n-nodes-base/nodes/ExecuteWorkflow/ExecuteWorkflowTrigger/ExecuteWorkflowTrigger.node';
import {
	NodeConnectionTypes,
	type IConnections,
	type IExecuteFunctions,
	type INode,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
	type IWorkflowSettings,
} from 'n8n-workflow';
import { AsyncResource } from 'node:async_hooks';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { v7 as uuidv7 } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { OAuthTokenService } from '@/modules/oauth-server/oauth-token.service';
import { OtelTestProvider } from '@/modules/otel/__tests__/support/otel-test-provider';
import { OtelConfig } from '@/modules/otel/otel.config';
import { JobProcessor } from '@/scaling/job-processor';
import { ScalingService } from '@/scaling/scaling.service';
import type { Job, JobData, JobFinishedProps, JobMessage } from '@/scaling/scaling.types';
import { createMember } from '@test-integration/db/users';
import { initBinaryDataService, initNodeTypes, setupTestServer } from '@test-integration/utils';

process.env.N8N_OTEL_ENABLED = 'true';
process.env.N8N_OTEL_TRACES_PRODUCTION_ONLY = 'false';

/** Real MCP requests start real workflows. The tests read the spans of both from memory. */
const testServer = setupTestServer({
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'mcp', 'mcp-servers', 'otel'],
	endpointGroups: ['mcp', 'jwks', 'mcp-servers'],
});

const CLIENT_ID = 'claude-code-client';
const TOOL_NAME = 'get_pipeline_summary';
const SECRET = 'maya@example.com';
const SLOW_MS = 150;
/** Longer than the shortest workflow timeout, which is one second. */
const HANG_MS = 2_000;
/** More node runs than the 200 that keep a span. */
const LOOP_RUNS = 230;
const SLOW_LOOP_RUN = 40;

const description = (name: string, outputs: number): INodeTypeDescription => ({
	displayName: name,
	name,
	group: ['transform'],
	version: 1,
	description: name,
	defaults: { name },
	inputs: [NodeConnectionTypes.Main],
	outputs: Array.from({ length: outputs }, () => NodeConnectionTypes.Main),
	properties: [
		{ displayName: 'Behavior', name: 'behavior', type: 'string', default: '' },
		{
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			options: [{ name: 'Read', value: 'read' }],
			default: 'read',
		},
	],
	usableAsTool: true,
});

class BehaviorNode implements INodeType {
	description = description('behaviorTestNode', 1);

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const behavior = this.getNodeParameter('behavior', 0);
		if (behavior === 'slow') await sleep(SLOW_MS);
		if (behavior === 'hang') await sleep(HANG_MS);
		if (behavior === 'crash') throw new Error('Unexpected state');
		if (behavior === 'return-error') return [[{ json: { error: `No access for ${SECRET}` } }]];
		if (behavior === 'fail') throw new UserError(`No access for ${SECRET}`);
		if (behavior === 'loop') {
			const run = this.getInputData()[0].json.run;
			if (run === SLOW_LOOP_RUN) await sleep(SLOW_MS);
			if (run === LOOP_RUNS) throw new UserError('The last run failed');
		}
		return [this.getInputData()];
	}
}

class LoopNode implements INodeType {
	description = description('loopTestNode', 1);

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const { run } = this.getInputData()[0].json;
		return [[{ json: { run: typeof run === 'number' ? run + 1 : 1 } }]];
	}
}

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

const node = (name: string, behavior: string, type = 'behaviorTestNode'): INode => ({
	id: name,
	name,
	type: `n8n-nodes-base.${type}`,
	typeVersion: 1,
	position: [0, 0],
	parameters: { behavior },
});

const connect = (...names: string[]): IConnections =>
	Object.fromEntries(
		names
			.slice(0, -1)
			.map((name, i) => [
				name,
				{ main: [[{ node: names[i + 1], type: NodeConnectionTypes.Main, index: 0 }]] },
			]),
	);

const SLOW_AND_FAILED = {
	nodes: [TRIGGER, node('Slow lookup', 'slow'), node('Broken update', 'fail')],
	connections: connect('Start', 'Slow lookup', 'Broken update'),
};

let otel: OtelTestProvider;
let member: User;
let project: Project;
let serverId: string;
let slug: string;

beforeAll(async () => {
	otel = OtelTestProvider.create();
	Container.get(OtelConfig).includeNodeSpans = true;
	await initNodeTypes({
		'n8n-nodes-base.executeWorkflowTrigger': { type: new ExecuteWorkflowTrigger(), sourcePath: '' },
		'n8n-nodes-base.behaviorTestNode': { type: new BehaviorNode(), sourcePath: '' },
		'n8n-nodes-base.loopTestNode': { type: new LoopNode(), sourcePath: '' },
	});
	await initBinaryDataService();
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
	otel.reset();
});

afterEach(() => {
	vi.restoreAllMocks();
	Container.get(ExecutionsConfig).mode = 'regular';
});

afterAll(async () => {
	await otel.shutdown();
	delete process.env.N8N_OTEL_ENABLED;
	delete process.env.N8N_OTEL_TRACES_PRODUCTION_ONLY;
});

async function createWorkflowTool(workflowData: {
	nodes: INode[];
	connections: IConnections;
	settings?: IWorkflowSettings;
}) {
	const workflow = await createActiveWorkflow({ name: 'Pipeline', ...workflowData }, project);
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
}

async function callTool(
	serverPath = slug,
	args: Record<string, unknown> = { owner_email: SECRET },
) {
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
	const { port } = testServer.httpServer.address() as AddressInfo;
	const client = new Client({ name: 'trace-test', version: '1.0.0' });
	await client.connect(
		new StreamableHTTPClientTransport(
			new URL(`http://127.0.0.1:${port}/mcp-servers/${serverPath}`),
			{
				requestInit: { headers: { Authorization: `Bearer ${pair.accessToken}` } },
			},
		),
	);
	try {
		return await client.callTool({ name: TOOL_NAME, arguments: args });
	} finally {
		await client.close();
	}
}

const spans = () => otel.getFinishedSpans() as ReadableSpan[];
const workflowSpans = () =>
	spans().filter(({ instrumentationScope }) => instrumentationScope.name !== MCP_TRACER_NAME);
const durationMs = ({ duration: [seconds, nanos] }: ReadableSpan) => seconds * 1000 + nanos / 1e6;

async function toolTrace() {
	const tool = await vi.waitFor(() => {
		const found = spans().find(({ name }) => name === `execute_tool ${TOOL_NAME}`);
		if (!found) throw new Error('The tool span has not ended');
		return found;
	});
	const nodeRuns = spans().filter(
		({ parentSpanContext }) => parentSpanContext?.spanId === tool.spanContext().spanId,
	);
	return { tool, nodeRuns };
}

async function workflowRoot() {
	return await vi.waitFor(() => {
		const found = workflowSpans().find(({ name }) => name === 'workflow.execute');
		if (!found) throw new Error('The workflow span has not ended');
		return found;
	});
}

async function expectSlowAndFailedNodes() {
	const { tool, nodeRuns } = await toolTrace();
	const workflow = await workflowRoot();

	expect(nodeRuns.map(({ attributes }) => attributes['n8n.node.name'])).toEqual([
		'Start',
		'Slow lookup',
		'Broken update',
	]);
	const [start, slow, failed] = nodeRuns;
	expect(start.attributes['n8n.node.type']).toBe('n8n-nodes-base.executeWorkflowTrigger');
	expect(durationMs(slow)).toBeGreaterThanOrEqual(SLOW_MS - 10);
	expect(durationMs(slow)).toBeGreaterThan(durationMs(failed));
	expect(slow.status.code).toBe(SpanStatusCode.UNSET);
	expect(failed.status.code).toBe(SpanStatusCode.ERROR);
	expect(failed.attributes['n8n.node.type']).toBe('n8n-nodes-base.behaviorTestNode');
	expect(failed.attributes['error.type']).toEqual(expect.any(String));
	expect(failed.attributes['error.message']).toContain('No access for');
	expect(slow.attributes).not.toHaveProperty('error.message');

	expect(tool.attributes['n8n.execution.id']).toBe(workflow.attributes['n8n.execution.id']);
	expect(tool.links.map(({ context }) => context.traceId)).toEqual([
		workflow.spanContext().traceId,
	]);
	expect(workflow.spanContext().traceId).not.toBe(tool.spanContext().traceId);
	const mcpSpans = spans().filter((span) => !workflowSpans().includes(span));
	// The tool span has the arguments and the result of the call, but nothing else has customer data.
	const withoutToolContent = mcpSpans.map(({ attributes, events }) => [
		{
			...attributes,
			[MCP_ATTR.TOOL_ARGUMENTS]: undefined,
			[MCP_ATTR.TOOL_RESULT]: undefined,
		},
		events,
	]);
	expect(JSON.stringify(withoutToolContent)).not.toContain(SECRET);
}

/** A worker is another process, so it does not get the async context of the call. */
const workerProcess = new AsyncResource('worker');

/** Stands in for Redis. The real job processor of a worker runs the job. */
function useQueueWorker() {
	Container.get(ExecutionsConfig).mode = 'queue';
	const queue = mockInstance(ScalingService);
	const results = new Map<string, JobFinishedProps>();
	queue.addJob.mockImplementation(async (data: JobData) =>
		Object.assign(mock<Job>(), {
			id: `job-${data.executionId}`,
			data,
			progress: vi.fn(async (message: JobMessage) => {
				if (message.kind === 'job-finished' && message.version === 2) {
					results.set(message.executionId, message);
				}
			}),
		}),
	);
	queue.waitForJob.mockImplementation(async (job) => {
		await workerProcess.runInAsyncScope(
			async () => await Container.get(JobProcessor).processJob(job),
		);
	});
	queue.popJobResult.mockImplementation((job) => results.get(job.data.executionId));
	return queue;
}

describe('What ran behind a tool call', () => {
	it('names the slow node and the failed node of a workflow', async () => {
		await createWorkflowTool(SLOW_AND_FAILED);
		await callTool();
		await expectSlowAndFailedNodes();
	});

	it('names the slow node and the failed node of a preview', async () => {
		await createWorkflowTool(SLOW_AND_FAILED);
		await callTool(`${slug}/preview`);
		await expectSlowAndFailedNodes();
	});

	it('names the slow node and the failed node of a run on a queue worker', async () => {
		await createWorkflowTool(SLOW_AND_FAILED);
		const queue = useQueueWorker();

		await callTool();

		expect(queue.addJob).toHaveBeenCalledTimes(1);
		await expectSlowAndFailedNodes();
	});

	it('shows the error of a node that returns it and continues', async () => {
		await createWorkflowTool({
			nodes: [
				TRIGGER,
				{ ...node('Optional update', 'return-error'), onError: 'continueRegularOutput' },
				node('Last', ''),
			],
			connections: connect('Start', 'Optional update', 'Last'),
		});

		const result = await callTool();

		expect(result.isError).not.toBe(true);
		const { nodeRuns } = await toolTrace();
		expect(nodeRuns.map(({ status }) => status.code)).toEqual([
			SpanStatusCode.UNSET,
			SpanStatusCode.ERROR,
			SpanStatusCode.UNSET,
		]);
		expect(nodeRuns[1].attributes['error.message']).toBe('No access for [REDACTED]');
	});

	it('names the nodes that finished before the workflow timeout', async () => {
		await createWorkflowTool({
			nodes: [TRIGGER, node('Slow lookup', 'slow'), node('Hanging', 'hang')],
			connections: connect('Start', 'Slow lookup', 'Hanging'),
			settings: { executionTimeout: 1 },
		});

		await callTool();

		const { nodeRuns } = await toolTrace();
		expect(nodeRuns.map(({ attributes }) => attributes['n8n.node.name'])).toEqual([
			'Start',
			'Slow lookup',
		]);
	});

	it.each(['regular', 'queue'] as const)(
		'links to the workflow trace when n8n does not save the run in %s mode',
		async (mode) => {
			await createWorkflowTool({
				nodes: [TRIGGER, node('Last', '')],
				connections: connect('Start', 'Last'),
				settings: { saveDataSuccessExecution: 'none' },
			});
			if (mode === 'queue') useQueueWorker();

			await callTool();

			const { tool } = await toolTrace();
			const workflow = await workflowRoot();
			expect(tool.links.map(({ context }) => context.traceId)).toEqual([
				workflow.spanContext().traceId,
			]);
		},
	);

	it('links an error that a queue worker reports to the trace of the call', async () => {
		await createWorkflowTool({
			nodes: [TRIGGER, node('Crash', 'crash')],
			connections: connect('Start', 'Crash'),
		});
		useQueueWorker();
		const errorTraces: Array<ErrorTrace | undefined> = [];
		vi.spyOn(Container.get(ErrorReporter), 'error').mockImplementation(() => {
			const errorTrace = getErrorTrace();
			errorTrace?.onError?.();
			errorTraces.push(errorTrace);
		});

		await callTool();

		const { tool } = await toolTrace();
		expect(errorTraces).toHaveLength(1);
		expect(errorTraces[0]?.traceId).toBe(tool.spanContext().traceId);
		const marked = spans().filter(({ attributes }) => attributes[MCP_ATTR.ERROR_REPORTED]);
		expect(marked.map((span) => span.spanContext().traceId)).toEqual([errorTraces[0]?.traceId]);
	});

	it('keeps the slowest and the failed node run of a loop that is over the span limit', async () => {
		await createWorkflowTool({
			nodes: [TRIGGER, node('Loop', '', 'loopTestNode'), node('Body', 'loop')],
			connections: { ...connect('Start', 'Loop', 'Body'), ...connect('Body', 'Loop') },
		});

		await callTool();

		const { tool, nodeRuns } = await toolTrace();
		expect(tool.attributes['n8n.execution.node_run_count']).toBe(1 + 2 * LOOP_RUNS);
		expect(nodeRuns).toHaveLength(200);
		const bodyRuns = nodeRuns.filter(({ attributes }) => attributes['n8n.node.name'] === 'Body');
		const runIndex = (span?: ReadableSpan) => span?.attributes['n8n.node.run_index'];
		const slowest = bodyRuns.reduce((a, b) => (durationMs(b) > durationMs(a) ? b : a));
		expect(runIndex(slowest)).toBe(SLOW_LOOP_RUN - 1);
		expect(runIndex(bodyRuns.find(({ status }) => status.code === SpanStatusCode.ERROR))).toBe(
			LOOP_RUNS - 1,
		);
	});

	it('does not change the trace of the customer workflow', async () => {
		await createWorkflowTool(SLOW_AND_FAILED);
		const customerTrace = async () => {
			otel.reset();
			await callTool();
			const root = await workflowRoot();
			const all = workflowSpans();
			const nameOf = (id?: string) => all.find((span) => span.spanContext().spanId === id)?.name;
			expect(all.length).toBeGreaterThan(1);
			return {
				rootParent: root.parentSpanContext,
				spans: all.map((span) => ({
					name: span.name,
					parent: nameOf(span.parentSpanContext?.spanId),
					links: span.links,
					status: span.status,
					attributes: Object.entries(span.attributes)
						.filter(([key]) => key !== 'n8n.execution.id')
						.sort(([a], [b]) => a.localeCompare(b)),
				})),
			};
		};
		const withPilot = await customerTrace();

		const getTracer = trace.getTracer.bind(trace);
		const off = new ProxyTracerProvider();
		vi.spyOn(trace, 'getTracer').mockImplementation((name, version) =>
			name === MCP_TRACER_NAME ? off.getTracer(name) : getTracer(name, version),
		);
		const withoutPilot = await customerTrace();

		expect(spans()).toHaveLength(workflowSpans().length);
		expect(withPilot.rootParent).toBeUndefined();
		expect(withPilot).toEqual(withoutPilot);
	});

	it.each([
		['links to its trace', TraceFlags.SAMPLED, 1],
		['has no link when its trace is not sampled', TraceFlags.NONE, 0],
	])('records the session of an agent and %s', async (_, traceFlags, linkCount) => {
		await createMcpServerTool({
			id: uuidv7(),
			serverId,
			kind: 'agent',
			targetId: 'agent-1',
			toolName: TOOL_NAME,
			description: 'Description',
			draftSource: 'defaults',
			toolData: null,
			position: 0,
		});
		const agentSpan = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), traceFlags };
		const run = vi.spyOn(Container.get(AgentToolPort), 'run').mockResolvedValue({
			status: 'success',
			sessionId: 'session-1',
			text: 'Done',
			finished: Promise.resolve(),
			spanContext: agentSpan,
		});

		await callTool(slug, { message: 'Hi' });

		const { tool } = await toolTrace();
		expect(run.mock.calls[0].at(-1)).toMatchObject({ collectTrace: true });
		expect(tool.attributes['gen_ai.conversation.id']).toBe('session-1');
		expect(tool.links.map(({ context }) => context)).toEqual(Array(linkCount).fill(agentSpan));
	});

	it('records the node type and the operation of a single-node tool', async () => {
		await createMcpServerTool({
			id: uuidv7(),
			serverId,
			kind: 'node',
			targetId: null,
			toolName: TOOL_NAME,
			description: 'Description',
			draftSource: 'defaults',
			toolData: {
				node: {
					name: 'Behavior',
					nodeType: 'n8n-nodes-base.behaviorTestNode',
					nodeTypeVersion: 1,
					nodeParameters: { behavior: '' },
				},
			},
			position: 0,
		});

		await callTool(slug, {});

		const { tool } = await toolTrace();
		expect(tool.attributes).toMatchObject({
			'n8n.node.type': 'n8n-nodes-base.behaviorTestNode',
			'n8n.node.operation': 'read',
		});
	});
});
