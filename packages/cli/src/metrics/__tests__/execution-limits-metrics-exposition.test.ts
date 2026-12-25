import { ModuleRegistry } from '@n8n/backend-common';
import { ExecutionLimitsModule } from '@n8n/backend-module-execution-limits/module';
import { EventService } from '@n8n/backend-services';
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

afterEach(() => {
	promClient.register.clear();
});

it('exposes execution limit refreshes once in the shared registry', async () => {
	Object.assign(Container.get(InstanceSettings), { instanceType: 'webhook' });
	mockInstance(DbConnection);
	mockInstance(DatabaseMetricQueryService).activeWorkflowCount.mockReturnValue(mock());
	const metrics = Container.get(GlobalConfig).endpoints.metrics;
	metrics.enable = true;
	metrics.includeDefaultMetrics = false;
	metrics.includeExecutionLimitsMetrics = true;
	metrics.prefix = 'test_';
	// Do not start the database-backed caches.
	vi.spyOn(ExecutionLimitsModule.prototype, 'init').mockResolvedValue(undefined);
	await Container.get(ModuleRegistry).initModules('webhook', ['execution-limits']);
	const server = new WebhookServer();
	await server.configure();
	await server.configure();

	vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
	const events = Container.get(EventService);
	events.emit('execution-limit-usage-refreshed', { durationMs: 250, queried: true });
	events.emit('execution-limit-usage-refresh-failed', {});

	const { text } = await request(server.app).get('/metrics').expect(200);
	expect(text).toContain('test_version_info{');
	const samples = text.split('\n').filter((line) => line.startsWith('test_execution_limit_'));
	expect(samples).toEqual([
		'test_execution_limit_usage_refresh_duration_seconds_bucket{le="0.001"} 0',
		'test_execution_limit_usage_refresh_duration_seconds_bucket{le="0.005"} 0',
		'test_execution_limit_usage_refresh_duration_seconds_bucket{le="0.01"} 0',
		'test_execution_limit_usage_refresh_duration_seconds_bucket{le="0.05"} 0',
		'test_execution_limit_usage_refresh_duration_seconds_bucket{le="0.1"} 0',
		'test_execution_limit_usage_refresh_duration_seconds_bucket{le="0.5"} 1',
		'test_execution_limit_usage_refresh_duration_seconds_bucket{le="1"} 1',
		'test_execution_limit_usage_refresh_duration_seconds_bucket{le="5"} 1',
		'test_execution_limit_usage_refresh_duration_seconds_bucket{le="+Inf"} 1',
		'test_execution_limit_usage_refresh_duration_seconds_sum 0.25',
		'test_execution_limit_usage_refresh_duration_seconds_count 1',
		'test_execution_limit_usage_refresh_last_success_timestamp_seconds 1700000000',
		'test_execution_limit_usage_refresh_failures_total 1',
	]);
});
