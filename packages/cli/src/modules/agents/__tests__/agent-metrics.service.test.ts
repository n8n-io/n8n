import { ModuleRegistry } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig, type PrometheusMetricsConfig } from '@n8n/config';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import promClient from 'prom-client';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import { DatabaseMetricQueryService } from '@/metrics/prometheus/database-metric-query.service';
import { WebhookServer } from '@/webhooks/webhook-server';

import { AgentExecutionMetrics } from '../agent-execution-metrics';
import { AgentExecutionProbe } from '../agent-execution-probe';
import { PrometheusAgentMetricsService } from '../agent-metrics.service';
import { AgentsModule } from '../agents.module';
import type { MessageRecord, TimelineEvent } from '../execution-recorder';
import { SystemAgentRegistry } from '../system-agents/system-agent-registry';
import type { SystemAgentProvider } from '../system-agents/system-agent.types';

function makeRecord(overrides: Partial<MessageRecord> = {}): MessageRecord {
	return {
		assistantResponse: '',
		model: null,
		finishReason: 'stop',
		usage: null,
		totalCost: null,
		cacheReadTokens: null,
		cacheWriteTokens: null,
		timeline: [],
		startTime: 0,
		duration: 2_000,
		error: null,
		guardrailCode: null,
		...overrides,
	};
}

function toolCall(
	toolCallId: string,
	overrides: Partial<TimelineEvent & { type: 'tool-call' }> = {},
): TimelineEvent {
	return {
		type: 'tool-call',
		kind: 'tool',
		name: 'search',
		toolCallId,
		input: {},
		output: {},
		startTime: 1,
		endTime: 2,
		success: true,
		...overrides,
	};
}

afterEach(() => {
	promClient.register.clear();
});

it('exposes each agent execution once in the shared registry', async () => {
	Object.assign(Container.get(InstanceSettings), { instanceType: 'webhook' });
	mockInstance(DbConnection);
	mockInstance(DatabaseMetricQueryService).activeWorkflowCount.mockReturnValue(mock());
	const metrics = Container.get(GlobalConfig).endpoints.metrics;
	metrics.enable = true;
	metrics.includeDefaultMetrics = false;
	metrics.includeAgentMetrics = true;
	metrics.prefix = 'test_';

	const agents = Container.get(AgentsModule);
	vi.spyOn(agents, 'init').mockResolvedValue(undefined);
	vi.spyOn(agents, 'systemTasks').mockResolvedValue([]);
	vi.spyOn(agents, 'settings').mockResolvedValue(mock());
	vi.spyOn(agents, 'context').mockResolvedValue(mock());
	await Container.get(ModuleRegistry).initModules('webhook', ['agents']);
	const server = new WebhookServer();
	await server.configure();
	await server.configure();

	const executions = Container.get(AgentExecutionMetrics);
	Container.get(SystemAgentRegistry).register(mock<SystemAgentProvider>({ agentId: 'assistant' }));
	const subject = { agentId: 'assistant' };
	executions.started('running', subject);
	executions.finished(
		subject,
		{ status: 'success' },
		makeRecord({
			timeline: [toolCall('search')],
			usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
			cacheReadTokens: 80,
			cacheWriteTokens: 10,
			totalCost: 0.25,
		}),
	);

	const { text } = await request(server.app).get('/metrics').expect(200);
	const lines = text.split('\n');
	expect(lines).toEqual(
		expect.arrayContaining([
			'test_agent_executions_in_flight{agent="assistant",kind="turn"} 1',
			'test_agent_executions_total{agent="assistant",kind="turn",status="success"} 1',
			'test_agent_tool_calls_total{agent="assistant",kind="turn",result="success"} 1',
			'test_agent_tokens_total{agent="assistant",kind="turn",type="input"} 100',
			'test_agent_tokens_total{agent="assistant",kind="turn",type="output"} 20',
			'test_agent_tokens_total{agent="assistant",kind="turn",type="cache_read"} 80',
			'test_agent_tokens_total{agent="assistant",kind="turn",type="cache_write"} 10',
			'test_agent_cost_usd_total{agent="assistant",kind="turn"} 0.25',
			'test_agent_execution_duration_seconds_count{agent="assistant",kind="turn"} 1',
			'test_agent_execution_duration_seconds_sum{agent="assistant",kind="turn"} 2',
		]),
	);
	const buckets = lines.filter((line) =>
		line.startsWith('test_agent_execution_duration_seconds_bucket{'),
	);
	expect(buckets.map((line) => line.match(/le="([^"]+)"/)?.[1])).toEqual([
		'0.005',
		'0.01',
		'0.025',
		'0.05',
		'0.1',
		'0.25',
		'0.5',
		'1',
		'2.5',
		'5',
		'10',
		'30',
		'60',
		'120',
		'300',
		'600',
		'+Inf',
	]);
});

describe('PrometheusAgentMetricsService', () => {
	const config = mock<PrometheusMetricsConfig>({
		prefix: 'n8n_',
		includeAgentMetrics: true,
	});

	let service: PrometheusAgentMetricsService;
	let executionMetrics: AgentExecutionMetrics;

	const value = async (name: string, labels: Record<string, string> = {}) => {
		const metric = await promClient.register.getSingleMetric(name)?.get();
		return metric?.values.find((v) =>
			Object.entries(labels).every(([key, label]) => v.labels[key] === label),
		)?.value;
	};

	beforeEach(() => {
		const eventService = new EventService();
		const registry = new SystemAgentRegistry();
		registry.register(mock<SystemAgentProvider>({ agentId: 'assistant' }));
		const probe = new AgentExecutionProbe();
		executionMetrics = new AgentExecutionMetrics(eventService, registry, probe);
		service = new PrometheusAgentMetricsService(config, eventService, probe);
		service.init({ app: mock(), promClient });
	});

	it('is enabled only when agent metrics are included', () => {
		expect(service.enabled).toBe(true);

		config.includeAgentMetrics = false;
		expect(service.enabled).toBe(false);
		config.includeAgentMetrics = true;
	});

	it('labels project agents as project, so their ids do not become labels', async () => {
		executionMetrics.finished({ agentId: 'some-user-agent' }, { status: 'error' }, makeRecord());

		expect(
			await value('n8n_agent_executions_total', {
				agent: 'project',
				kind: 'turn',
				status: 'error',
			}),
		).toBe(1);
	});

	it('counts a delegated run for the system agent at the root of the tree', async () => {
		executionMetrics.finished(
			{ agentId: 'builder-sub-agent', parentAgentId: 'assistant' },
			{ status: 'success' },
			makeRecord(),
		);

		expect(
			await value('n8n_agent_executions_total', {
				agent: 'assistant',
				kind: 'delegated',
				status: 'success',
			}),
		).toBe(1);
	});

	it('observes the duration of successful executions only', async () => {
		executionMetrics.finished({ agentId: 'assistant' }, { status: 'error' }, makeRecord());
		executionMetrics.finished({ agentId: 'assistant' }, { status: 'cancelled' }, makeRecord());
		executionMetrics.finished(
			{ agentId: 'assistant' },
			{ status: 'success', hitlStatus: 'suspended' },
			makeRecord(),
		);

		const duration = await promClient.register.getSingleMetricAsString(
			'n8n_agent_execution_duration_seconds',
		);
		expect(duration).not.toContain('n8n_agent_execution_duration_seconds_count{');
	});

	it('counts a turn that waits for the user as suspended', async () => {
		executionMetrics.finished(
			{ agentId: 'assistant' },
			{ status: 'success', hitlStatus: 'suspended' },
			makeRecord(),
		);

		expect(
			await value('n8n_agent_executions_total', {
				agent: 'assistant',
				kind: 'turn',
				status: 'suspended',
			}),
		).toBe(1);
	});

	it('counts ended tool calls by result, and skips open and suspended calls', async () => {
		executionMetrics.finished(
			{ agentId: 'assistant' },
			{ status: 'success', hitlStatus: 'suspended' },
			makeRecord({
				timeline: [
					toolCall('ok'),
					toolCall('failed', { success: false }),
					toolCall('stopped', { success: false, canceled: true }),
					toolCall('open', { endTime: 0 }),
					toolCall('asked'),
					{ type: 'suspension', toolName: 'search', toolCallId: 'asked', timestamp: 3 },
				],
			}),
		);

		const scope = { agent: 'assistant', kind: 'turn' };
		expect(await value('n8n_agent_tool_calls_total', { ...scope, result: 'success' })).toBe(1);
		expect(await value('n8n_agent_tool_calls_total', { ...scope, result: 'error' })).toBe(1);
		expect(await value('n8n_agent_tool_calls_total', { ...scope, result: 'cancelled' })).toBe(1);
	});

	it('counts an execution that the sweep interrupted', async () => {
		executionMetrics.interrupted({ agentId: 'assistant' });

		expect(
			await value('n8n_agent_executions_total', {
				agent: 'assistant',
				kind: 'turn',
				status: 'interrupted',
			}),
		).toBe(1);
	});

	it('reports the executions that run on this instance', async () => {
		executionMetrics.started('execution-1', { agentId: 'assistant' });
		executionMetrics.started('execution-2', { agentId: 'assistant' });
		executionMetrics.started('execution-3', { agentId: 'child', parentAgentId: 'assistant' });

		expect(
			await value('n8n_agent_executions_in_flight', { agent: 'assistant', kind: 'turn' }),
		).toBe(2);
		expect(
			await value('n8n_agent_executions_in_flight', { agent: 'assistant', kind: 'delegated' }),
		).toBe(1);

		executionMetrics.stopped('execution-1');
		executionMetrics.stopped('execution-3');
		// Stopping twice must not drive the count below the real value.
		executionMetrics.stopped('execution-3');

		expect(
			await value('n8n_agent_executions_in_flight', { agent: 'assistant', kind: 'turn' }),
		).toBe(1);
		expect(
			await value('n8n_agent_executions_in_flight', { agent: 'assistant', kind: 'delegated' }),
		).toBeUndefined();
	});
});
