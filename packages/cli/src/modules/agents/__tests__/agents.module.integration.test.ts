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

import { AgentsModule } from '../agents.module';

vi.mock('../agent-metrics.collector', () => {
	throw new Error('Unexpected import of the Agent metrics collector');
});

describe('Agents module Prometheus metrics', () => {
	beforeEach(() => {
		Container.reset();
		Object.assign(Container.get(InstanceSettings), { instanceType: 'webhook' });
		mockInstance(DbConnection);
		Container.get(ModuleMetadata).register('agents', { class: AgentsModule });
		Container.get(GlobalConfig).endpoints.metrics.includeAgentMetrics = true;
	});

	afterEach(() => {
		promClient.register.clear();
	});

	it('does not import the collector when Prometheus is off', async () => {
		Container.get(GlobalConfig).endpoints.metrics.enable = false;
		const agents = Container.get(AgentsModule);
		vi.spyOn(agents, 'init').mockResolvedValue(undefined);
		vi.spyOn(agents, 'systemTasks').mockResolvedValue([]);
		vi.spyOn(agents, 'settings').mockResolvedValue(mock());
		vi.spyOn(agents, 'context').mockResolvedValue(mock());
		await Container.get(ModuleRegistry).initModules('webhook', ['agents']);
		const server = new WebhookServer();

		await server.configure();

		await request(server.app).get('/metrics').expect(404);
	});

	it('does not import the collector when Agents is inactive', async () => {
		mockInstance(DatabaseMetricQueryService).activeWorkflowCount.mockReturnValue(mock());
		const metrics = Container.get(GlobalConfig).endpoints.metrics;
		metrics.enable = true;
		metrics.includeDefaultMetrics = false;
		await Container.get(ModuleRegistry).initModules('webhook', []);
		const server = new WebhookServer();

		await server.configure();

		const { text } = await request(server.app).get('/metrics').expect(200);
		expect(text).toContain('version_info{');
		expect(text).not.toContain('agent_executions_total');
	});
});
