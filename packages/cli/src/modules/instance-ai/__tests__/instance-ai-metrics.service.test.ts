import { ModuleRegistry } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig, PrometheusMetricsConfig } from '@n8n/config';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import promClient from 'prom-client';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import { DatabaseMetricQueryService } from '@/metrics/prometheus/database-metric-query.service';
import { WebhookServer } from '@/webhooks/webhook-server';

import { PrometheusInstanceAiMetricsService } from '../instance-ai-metrics.service';
import { InstanceAiRunProbe } from '../instance-ai-run-probe';
import '../instance-ai.module';

afterEach(() => {
	promClient.register.clear();
});

it('exposes each Instance AI run once in the shared registry', async () => {
	Object.assign(Container.get(InstanceSettings), { instanceType: 'webhook' });
	mockInstance(DbConnection);
	mockInstance(DatabaseMetricQueryService).activeWorkflowCount.mockReturnValue(mock());
	const metrics = Container.get(GlobalConfig).endpoints.metrics;
	metrics.enable = true;
	metrics.includeDefaultMetrics = false;
	metrics.prefix = 'test_';
	await Container.get(ModuleRegistry).initModules('webhook', ['instance-ai']);
	const server = new WebhookServer();
	await server.configure();
	await server.configure();

	Container.get(InstanceAiRunProbe).registerActiveRunCountProvider(() => 3);
	Container.get(EventService).emit('instance-ai-run-finished', {
		status: 'completed',
		model: 'custom',
		durationMs: 4200,
		toolCalls: 5,
		toolErrors: 2,
		usage: { promptTokens: 1200, completionTokens: 300, totalTokens: 1500, costUsd: 0.0123 },
	});

	const { text } = await request(server.app).get('/metrics').expect(200);
	const lines = text.split('\n');
	expect(lines).toContain('test_instance_ai_runs_total{status="completed",model="custom"} 1');
	expect(lines).toContain('test_instance_ai_active_runs 3');
	expect(lines).toContain('test_instance_ai_tool_calls_total 5');
	expect(lines).toContain('test_instance_ai_tool_errors_total 2');
	expect(lines).toContain('test_instance_ai_tokens_total{type="input"} 1200');
	expect(lines).toContain('test_instance_ai_tokens_total{type="output"} 300');
	expect(lines).toContain('test_instance_ai_cost_usd_total 0.0123');
	expect(lines).toContain('test_instance_ai_run_duration_seconds_sum{status="completed"} 4.2');
	const buckets = lines.filter((line) =>
		line.startsWith('test_instance_ai_run_duration_seconds_bucket{'),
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

describe('instance-ai-run-finished', () => {
	let events: EventService;

	beforeEach(() => {
		events = new EventService();
		const config = new PrometheusMetricsConfig();
		const collector = new PrometheusInstanceAiMetricsService(
			config,
			events,
			new InstanceAiRunProbe(),
		);
		collector.init({ app: mock(), promClient });
	});

	it('counts usage and tool calls but not runs or duration for suspended segments', async () => {
		events.emit('instance-ai-run-finished', {
			status: 'suspended',
			durationMs: 4200,
			model: 'custom',
			toolCalls: 2,
			toolErrors: 0,
			usage: { promptTokens: 100, completionTokens: 10, totalTokens: 110, costUsd: 0.5 },
		});

		const metrics = await promClient.register.metrics();
		expect(metrics).not.toContain('instance_ai_runs_total{');
		expect(metrics).not.toContain('instance_ai_run_duration_seconds_count{');
		expect(metrics).toContain('n8n_instance_ai_tool_calls_total 2');
		expect(metrics).toContain('n8n_instance_ai_tokens_total{type="input"} 100');
		expect(metrics).toContain('n8n_instance_ai_tokens_total{type="output"} 10');
		expect(metrics).toContain('n8n_instance_ai_cost_usd_total 0.5');
	});

	it('counts a run without duration or usage and leaves tool and usage counters at zero', async () => {
		events.emit('instance-ai-run-finished', {
			status: 'cancelled',
			model: 'custom',
			toolCalls: 0,
			toolErrors: 0,
		});

		const metrics = await promClient.register.metrics();
		expect(metrics).toContain('n8n_instance_ai_runs_total{status="cancelled",model="custom"} 1');
		expect(metrics).not.toContain('instance_ai_run_duration_seconds_count{');
		expect(metrics).toContain('n8n_instance_ai_tool_calls_total 0');
		expect(metrics).toContain('n8n_instance_ai_tool_errors_total 0');
		expect(metrics).toContain('n8n_instance_ai_tokens_total{type="input"} 0');
		expect(metrics).toContain('n8n_instance_ai_tokens_total{type="output"} 0');
		expect(metrics).toContain('n8n_instance_ai_cost_usd_total 0');
	});
});
