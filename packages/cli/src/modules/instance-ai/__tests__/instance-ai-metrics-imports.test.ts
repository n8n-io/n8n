import { ModuleRegistry } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { DbConnection } from '@n8n/db';
import { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import promClient from 'prom-client';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import { DatabaseMetricQueryService } from '@/metrics/prometheus/database-metric-query.service';
import { WebhookServer } from '@/webhooks/webhook-server';

import { InstanceAiModule } from '../instance-ai.module';

vi.mock('../instance-ai-metrics.collector', () => {
	throw new Error('Unexpected import of the Instance AI metrics collector');
});

beforeEach(() => {
	Container.reset();
	Container.get(ModuleMetadata).register('instance-ai', { class: InstanceAiModule });
	Object.assign(Container.get(InstanceSettings), { instanceType: 'webhook' });
	mockInstance(DbConnection);
});

afterEach(() => {
	promClient.register.clear();
});

it('does not load the collector when Prometheus is off', async () => {
	Container.get(GlobalConfig).endpoints.metrics.enable = false;
	await Container.get(ModuleRegistry).initModules('webhook', ['instance-ai']);
	const server = new WebhookServer();

	await server.configure();

	await request(server.app).get('/metrics').expect(404);
});

it('does not load the collector when Instance AI is inactive', async () => {
	mockInstance(DatabaseMetricQueryService).activeWorkflowCount.mockReturnValue(mock());
	const metrics = Container.get(GlobalConfig).endpoints.metrics;
	metrics.enable = true;
	metrics.includeDefaultMetrics = false;
	await Container.get(ModuleRegistry).initModules('webhook', []);
	const server = new WebhookServer();

	await server.configure();

	const { text } = await request(server.app).get('/metrics').expect(200);
	expect(text).toContain('version_info{');
	expect(text).not.toContain('instance_ai_');
});
