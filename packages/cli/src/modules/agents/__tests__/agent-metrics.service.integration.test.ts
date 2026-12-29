import { ModuleRegistry } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import promClient from 'prom-client';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import { DatabaseMetricQueryService } from '@/metrics/prometheus/database-metric-query.service';
import { WebhookServer } from '@/webhooks/webhook-server';

import { AgentExecutionMetrics } from '../agent-execution-metrics';
import { AgentsModule } from '../agents.module';
import { PrometheusLiveAgentMetricsService } from '../live-agent-metrics.service';
import { SystemAgentRegistry } from '../system-agents/system-agent-registry';
import type { SystemAgentProvider } from '../system-agents/system-agent.types';

import { makeRecord, toolCall } from './test-utils/agent-metrics';

afterEach(() => {
	promClient.register.clear();
});

it('exposes each agent execution once in the shared registry', async () => {
	Object.assign(Container.get(InstanceSettings), { instanceType: 'webhook' });
	mockInstance(DbConnection);
	mockInstance(PrometheusLiveAgentMetricsService, { enabled: false });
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
