import { Logger, ModuleRegistry } from '@n8n/backend-common';
import type { CacheService } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { DatabaseConfig, GlobalConfig } from '@n8n/config';
import { DbConnection, DbConnectionMetrics, type WorkflowRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import promClient from 'prom-client';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import { AbstractServer } from '@/abstract-server';
import { BUILT_IN_COLLECTORS } from '@/metrics/prometheus/built-in-collectors';
import { CachedMetricQueryFactory } from '@/metrics/prometheus/cached-metric-query';
import { PrometheusActiveWorkflowMetricsService } from '@/metrics/prometheus/collectors/workflows/active-workflow-metrics.service';
import { DatabaseMetricQueryService } from '@/metrics/prometheus/database-metric-query.service';
import { PrometheusMetricsService } from '@/metrics/prometheus/prometheus.service';
import { DatabaseIndependentRoutes } from '@/services/database-independent-routes.service';

import { PrometheusDbPoolMetricsService } from '../db-pool-metrics.service';

class TestServer extends AbstractServer {}

describe('database pool metrics exposition', () => {
	const dbConnection = mockInstance(DbConnection, {
		connectionState: { connected: true, migrated: true },
	});
	const workflowRepository = mock<WorkflowRepository>();
	const cacheService = mock<CacheService>();
	let config: GlobalConfig;
	let metrics: DbConnectionMetrics;
	let server: TestServer;

	beforeEach(() => {
		vi.clearAllMocks();
		promClient.register.clear();
		cacheService.get.mockResolvedValue(undefined);
		workflowRepository.getActiveCount.mockResolvedValue(5);
		dbConnection.connectionState.connected = true;
		dbConnection.connectionState.migrated = true;
		config = Container.get(GlobalConfig);
		config.endpoints.metrics.enable = true;
		config.endpoints.metrics.includeDbPoolMetrics = true;
		config.endpoints.metrics.prefix = 'test_';
		Container.set(GlobalConfig, config);
		Container.set(DatabaseIndependentRoutes, new DatabaseIndependentRoutes());
		metrics = new DbConnectionMetrics();
		server = new TestServer();
		server['setupHealthCheck']();
	});

	afterEach(() => {
		promClient.register.clear();
	});

	const mountMetrics = async () => {
		const activeWorkflowMetrics = new PrometheusActiveWorkflowMetricsService(
			config.endpoints.metrics,
			new DatabaseMetricQueryService(
				new CachedMetricQueryFactory(cacheService, dbConnection),
				workflowRepository,
				mock(),
				mock(),
				mock(),
				mock(),
			),
		);
		const poolMetrics = new PrometheusDbPoolMetricsService(
			config.endpoints.metrics,
			Container.get(DatabaseConfig),
			dbConnection,
			metrics,
		);
		for (const Collector of BUILT_IN_COLLECTORS) {
			mockInstance(Collector, { enabled: false });
		}
		Container.set(PrometheusActiveWorkflowMetricsService, activeWorkflowMetrics);
		Container.set(PrometheusDbPoolMetricsService, poolMetrics);
		const prometheusMetrics = new PrometheusMetricsService(
			Container.get(Logger),
			Container.get(DatabaseIndependentRoutes),
			Container.get(ModuleRegistry),
		);
		await prometheusMetrics.init(server.app);
	};

	it('exports both outcomes at zero and counts each completed attempt by result', async () => {
		await mountMetrics();
		const initial = await request(server.app).get('/metrics').expect(200);
		expect(initial.text).toContain('test_db_pool_recovery_attempts_total{result="success"} 0');
		expect(initial.text).toContain('test_db_pool_recovery_attempts_total{result="failure"} 0');
		expect(initial.text).toContain('test_db_pool_disconnections_total 0');

		metrics.disconnectionObserver?.();
		metrics.recoveryAttemptObserver?.('failure');
		metrics.recoveryAttemptObserver?.('failure');
		metrics.recoveryAttemptObserver?.('success');

		const response = await request(server.app).get('/metrics').expect(200);
		expect(response.text).toContain('test_db_pool_recovery_attempts_total{result="failure"} 2');
		expect(response.text).toContain('test_db_pool_recovery_attempts_total{result="success"} 1');
		expect(response.text).toContain('test_db_pool_disconnections_total 1');
		expect(response.text).toContain('test_db_pool_connected 1');
	});

	it('serves recovery metrics during an outage without querying the database', async () => {
		await mountMetrics();
		server.markAsReady();
		await request(server.app).get('/healthz/readiness').expect(200);

		dbConnection.connectionState.connected = false;
		cacheService.get.mockResolvedValue(undefined);

		const response = await request(server.app).get('/metrics').expect(200);
		expect(response.type).toBe('text/plain');
		expect(response.headers['content-type']).toContain('version=0.0.4');
		expect(response.text).toContain('test_db_pool_connected 0');
		expect(response.text).toMatch(/test_active_workflow_count NaN/i);
		expect(workflowRepository.getActiveCount).not.toHaveBeenCalled();
		await request(server.app).get('/healthz/readiness').expect(503);
		await request(server.app).get('/rest/workflows').expect(503);

		dbConnection.connectionState.connected = true;
		workflowRepository.getActiveCount.mockResolvedValue(5);
		const recovered = await request(server.app).get('/metrics').expect(200);
		expect(recovered.text).toContain('test_db_pool_connected 1');
		expect(recovered.text).toContain('test_active_workflow_count 5');
		await request(server.app).get('/healthz/readiness').expect(200);
	});

	it('does not register pool metrics or observers when the pool metrics flag is disabled', async () => {
		config.endpoints.metrics.includeDbPoolMetrics = false;
		await mountMetrics();

		const response = await request(server.app).get('/metrics').expect(200);
		expect(response.text).not.toContain('db_pool_');
		expect(metrics.disconnectionObserver).toBeUndefined();
		expect(metrics.recoveryAttemptObserver).toBeUndefined();
	});

	it('reports startup before migrations finish', async () => {
		await mountMetrics();
		dbConnection.connectionState.migrated = false;

		const response = await request(server.app).get('/metrics').expect(200);
		expect(response.text).toBe('n8n is starting up. Please wait');
	});

	it('does not bypass database readiness when metrics are disabled', async () => {
		config.endpoints.metrics.enable = false;
		dbConnection.connectionState.connected = false;

		await request(server.app).get('/metrics').expect(503);
	});

	it('does not bypass database readiness when the metrics endpoint is not mounted', async () => {
		dbConnection.connectionState.connected = false;

		await request(server.app).get('/metrics').expect(503);
	});

	it.each(['/metrics/', '/metrics?format=prometheus'])(
		'serves %s during an outage',
		async (path) => {
			await mountMetrics();
			dbConnection.connectionState.connected = false;
			await request(server.app).get(path).expect(200);
		},
	);

	it('serves HEAD requests and rejects other methods during an outage', async () => {
		await mountMetrics();
		dbConnection.connectionState.connected = false;

		await request(server.app).head('/metrics').expect(200);
		await request(server.app).post('/metrics').expect(503);
	});
});
