import { setModelUsageSink } from '@n8n/ai-utilities/model-usage';
import { ModuleRegistry } from '@n8n/backend-common';
import { ModelUsageConfig } from '@n8n/backend-module-model-usage';
import '@n8n/backend-module-model-usage/module';
import { EventService } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import express from 'express';
import { InstanceSettings } from 'n8n-core';
import promClient from 'prom-client';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import { PrometheusMetricsService } from '../prometheus';
import { DatabaseMetricQueryService } from '../prometheus/database-metric-query.service';

afterEach(() => {
	vi.useRealTimers();
	setModelUsageSink(undefined);
	promClient.register.clear();
});

it('exposes model usage once in the shared registry', async () => {
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	Object.assign(Container.get(InstanceSettings), { instanceType: 'main' });
	mockInstance(DbConnection);
	mockInstance(DatabaseMetricQueryService).activeWorkflowCount.mockReturnValue(mock());
	const metrics = Container.get(GlobalConfig).endpoints.metrics;
	metrics.enable = true;
	metrics.includeDefaultMetrics = false;
	metrics.prefix = 'test_';
	Container.get(ModelUsageConfig).enabled = true;
	await Container.get(ModuleRegistry).initModules('main', ['model-usage']);
	const app = express();
	const service = Container.get(PrometheusMetricsService);
	await service.init(app);
	await service.init(app);

	const events = Container.get(EventService);
	events.emit('model-usage-call-captured', { callerType: 'node', capturedBy: 'langchain' });
	events.emit('model-usage-rows-written', { count: 3, unpriced: 2 });
	events.emit('model-usage-write-failed', {});
	events.emit('model-usage-records-dropped', { reason: 'buffer_full' });

	const { text } = await request(app).get('/metrics').expect(200);
	const lines = text.split('\n').filter((line) => line.startsWith('test_model_usage_'));
	expect(lines.sort()).toEqual([
		'test_model_usage_calls_captured_total{caller_type="node",captured_by="langchain"} 1',
		'test_model_usage_records_dropped_total{reason="buffer_full"} 1',
		'test_model_usage_rows_unpriced_total 2',
		'test_model_usage_rows_written_total 3',
		'test_model_usage_write_failures_total 1',
	]);
});
