import { ModuleRegistry } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import type { InstanceType } from '@n8n/constants';
import { DbConnection } from '@n8n/db';
import { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import express from 'express';
import { InstanceSettings } from 'n8n-core';
import promClient from 'prom-client';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import { PrometheusMetricsService } from '@/metrics/prometheus';
import { DatabaseMetricQueryService } from '@/metrics/prometheus/database-metric-query.service';
import { WebhookServer } from '@/webhooks/webhook-server';

import { AgentExecutionMetrics } from '../agent-execution-metrics';
import { AgentsSettingsService } from '../agents-settings.service';
import { AgentsModule } from '../agents.module';
import { PrometheusLiveAgentMetricsService } from '../live-agent-metrics.service';
import { AgentQueueMetrics } from '../queue/agent-queue-metrics';
import { SystemAgentRegistry } from '../system-agents/system-agent-registry';
import type { SystemAgentProvider } from '../system-agents/system-agent.types';

import { makeRecord, toolCall } from './test-utils/agent-metrics';

const metadata = Container.get(ModuleMetadata);

afterEach(() => {
	promClient.register.clear();
	Container.reset();
});

async function initAgents(instanceType: InstanceType, enabled: boolean) {
	Container.set(ModuleMetadata, metadata);
	Object.assign(Container.get(InstanceSettings), { instanceType });
	mockInstance(DbConnection);
	mockInstance(AgentsSettingsService).getEnabled.mockResolvedValue(enabled);
	mockInstance(PrometheusLiveAgentMetricsService, { enabled: false });
	mockInstance(DatabaseMetricQueryService).activeWorkflowCount.mockReturnValue(mock());
	const metrics = Container.get(GlobalConfig).endpoints.metrics;
	metrics.enable = true;
	metrics.includeDefaultMetrics = false;
	metrics.prefix = 'test_';

	const agents = Container.get(AgentsModule);
	vi.spyOn(agents, 'init').mockResolvedValue(undefined);
	vi.spyOn(agents, 'systemTasks').mockResolvedValue([]);
	vi.spyOn(agents, 'settings').mockResolvedValue(mock({ enabled }));
	vi.spyOn(agents, 'context').mockResolvedValue(mock());
	await Container.get(ModuleRegistry).initModules(instanceType, ['agents']);
}

describe.each([true, false])('with the Agents setting set to %s', (enabled) => {
	it.each(['main', 'worker', 'webhook'] as const)(
		'registers queue metrics once on %s',
		async (instanceType) => {
			await initAgents(instanceType, enabled);
			const app = express();
			const service = Container.get(PrometheusMetricsService);
			await service.init(app);
			await service.init(app);

			const { text } = await request(app).get('/metrics').expect(200);
			const lines = text.split('\n');
			expect(lines.filter((line) => line.startsWith('# TYPE test_agent_')).sort()).toEqual([
				'# TYPE test_agent_active_background_runs gauge',
				'# TYPE test_agent_active_turns gauge',
				'# TYPE test_agent_messages_rejected_total counter',
				'# TYPE test_agent_relays_dropped_total counter',
				'# TYPE test_agent_streams_skipped_total counter',
				'# TYPE test_agent_turn_queue_jobs gauge',
				'# TYPE test_agent_turns_held_total counter',
				'# TYPE test_agent_turns_rejected_total counter',
				'# TYPE test_agent_turns_started_total counter',
				'# TYPE test_agent_turns_timed_out_total counter',
			]);
			expect(lines.filter((line) => line.startsWith('test_agent_')).sort()).toEqual([
				'test_agent_active_background_runs 0',
				'test_agent_active_turns 0',
				'test_agent_messages_rejected_total 0',
				'test_agent_turns_timed_out_total 0',
			]);

			Container.get(AgentQueueMetrics).record({ type: 'turn-timed-out' });
			const next = await request(app).get('/metrics').expect(200);
			expect(next.text.split('\n')).toContain('test_agent_turns_timed_out_total 1');
		},
	);
});

it('exposes each agent execution once in the shared registry', async () => {
	await initAgents('webhook', true);
	Container.get(GlobalConfig).endpoints.metrics.includeAgentMetrics = true;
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
