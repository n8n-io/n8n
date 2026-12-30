import { ModuleRegistry } from '@n8n/backend-common';
import { ExecutionLimitsModule } from '@n8n/backend-module-execution-limits/module';
import { mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { DbConnection } from '@n8n/db';
import { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { InstanceSettings } from 'n8n-core';
import promClient from 'prom-client';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import { DatabaseMetricQueryService } from '@/metrics/prometheus/database-metric-query.service';
import { WebhookServer } from '@/webhooks/webhook-server';

vi.mock(
	'../../../../modules/execution-limits/backend/src/execution-limits-metrics.collector',
	() => {
		throw new Error('Unexpected import of the execution limits collector');
	},
);

beforeEach(() => {
	Container.reset();
	Container.get(ModuleMetadata).register('execution-limits', { class: ExecutionLimitsModule });
	Object.assign(Container.get(InstanceSettings), { instanceType: 'webhook' });
	mockInstance(DbConnection);
	Container.get(GlobalConfig).endpoints.metrics.includeExecutionLimitsMetrics = true;
});

afterEach(() => {
	vi.useRealTimers();
	promClient.register.clear();
});

it('does not load the collector when Prometheus is off', async () => {
	Container.get(GlobalConfig).endpoints.metrics.enable = false;
	mockInstance(DataSource);
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	await Container.get(ModuleRegistry).initModules('webhook', ['execution-limits']);
	const server = new WebhookServer();
	await server.configure();

	await request(server.app).get('/metrics').expect(404);
});

it('does not load the collector when execution limits are inactive', async () => {
	mockInstance(DatabaseMetricQueryService).activeWorkflowCount.mockReturnValue(mock());
	const metrics = Container.get(GlobalConfig).endpoints.metrics;
	metrics.enable = true;
	metrics.includeDefaultMetrics = false;
	await Container.get(ModuleRegistry).initModules('webhook', []);
	const server = new WebhookServer();
	await server.configure();

	const { text } = await request(server.app).get('/metrics').expect(200);
	expect(text).toContain('version_info{');
	expect(text).not.toContain('execution_limit_usage_');
});
