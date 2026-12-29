import type { ModuleRegistry } from '@n8n/backend-common';
import type { CacheService } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { PrometheusMetricsConfig } from '@n8n/config';
import type { DbConnection, WorkflowCountByEngine, WorkflowRepository } from '@n8n/db';
import promClient from 'prom-client';
import { mock } from 'vitest-mock-extended';

import { CachedMetricQueryFactory } from '@/metrics/prometheus/cached-metric-query';
import { DatabaseMetricQueryService } from '@/metrics/prometheus/database-metric-query.service';

import { PrometheusWorkflowEngineMetricsService } from '../workflow-engine-metrics.service';

describe('PrometheusWorkflowEngineMetricsService', () => {
	const dbConnection = mock<DbConnection>({
		connectionState: { connected: true, migrated: true },
	});
	const config = mockInstance(PrometheusMetricsConfig, {
		prefix: 'n8n_',
		activeWorkflowCountInterval: 30,
	});
	const moduleRegistry = mock<ModuleRegistry>();
	const workflowRepository = mock<WorkflowRepository>();
	const cacheService = mock<CacheService>();
	const counts: WorkflowCountByEngine = {
		total: { v1: 7, v2: 5 },
		active: { v1: 2, v2: 3 },
	};
	let service: PrometheusWorkflowEngineMetricsService;

	beforeEach(() => {
		promClient.register.clear();
		dbConnection.connectionState.connected = true;
		Object.assign(config, { prefix: 'n8n_', activeWorkflowCountInterval: 30 });
		moduleRegistry.isActive.mockImplementation((name) => name === 'engine-v2');
		service = new PrometheusWorkflowEngineMetricsService(
			config,
			moduleRegistry,
			new DatabaseMetricQueryService(
				new CachedMetricQueryFactory(cacheService, dbConnection),
				workflowRepository,
				mock(),
				mock(),
				mock(),
				mock(),
			),
		);
	});

	afterEach(() => {
		vi.clearAllMocks();
		vi.restoreAllMocks();
	});

	describe('enabled', () => {
		it('is true when the engine-v2 module is active', () => {
			expect(service.enabled).toBe(true);
		});

		it('is false when the engine-v2 module is not active', () => {
			moduleRegistry.isActive.mockReturnValue(false);

			expect(service.enabled).toBe(false);
		});
	});

	describe('collect', () => {
		const valuesByEngine = async (name: string) => {
			const { values } = await promClient.register.getSingleMetric(name)!.get();
			return Object.fromEntries(values.map(({ labels, value }) => [labels.engine, value]));
		};

		it('reports all and active workflows per engine from one query per scrape', async () => {
			cacheService.get.mockResolvedValue(undefined);
			workflowRepository.getCountByEngine.mockResolvedValue(counts);
			service.init();

			const output = await promClient.register.metrics();

			expect(output).toContain('n8n_workflows_by_engine{engine="v1"} 7');
			expect(output).toContain('n8n_workflows_by_engine{engine="v2"} 5');
			expect(output).toContain('n8n_active_workflows_by_engine{engine="v1"} 2');
			expect(output).toContain('n8n_active_workflows_by_engine{engine="v2"} 3');
			expect(workflowRepository.getCountByEngine).toHaveBeenCalledTimes(1);
			expect(cacheService.set).toHaveBeenCalledWith(
				'metrics:workflow-count-by-engine:v1',
				counts,
				30 * 1000,
			);
		});

		it('uses the cached counts when the cache hits', async () => {
			cacheService.get.mockResolvedValue(counts);
			service.init();

			expect(await valuesByEngine('n8n_active_workflows_by_engine')).toEqual({ v1: 2, v2: 3 });
			expect(cacheService.get).toHaveBeenCalledWith('metrics:workflow-count-by-engine:v1');
			expect(workflowRepository.getCountByEngine).not.toHaveBeenCalled();
		});

		it('reports NaN while the database is disconnected and the cache has no counts', async () => {
			dbConnection.connectionState.connected = false;
			cacheService.get.mockResolvedValue(undefined);
			service.init();

			expect(await valuesByEngine('n8n_workflows_by_engine')).toEqual({ v1: NaN, v2: NaN });
			expect(workflowRepository.getCountByEngine).not.toHaveBeenCalled();
		});
	});
});
