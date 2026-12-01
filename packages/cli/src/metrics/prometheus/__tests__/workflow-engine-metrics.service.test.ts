import type { ModuleRegistry } from '@n8n/backend-common';
import type { CacheService } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { PrometheusMetricsConfig } from '@n8n/config';
import type { DbConnection, WorkflowCountByEngine, WorkflowRepository } from '@n8n/db';
import promClient from 'prom-client';
import { mock } from 'vitest-mock-extended';

import { CachedMetricQueryFactory } from '../cached-metric-query';
import { DatabaseMetricQueryService } from '../database-metric-query.service';
import { PrometheusWorkflowEngineMetricsService } from '../workflow-engine-metrics.service';

vi.mock('prom-client');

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
		Object.assign(config, { prefix: 'n8n_', activeWorkflowCountInterval: 30 });
		Object.assign(moduleRegistry, { eligibleModules: ['engine-v2'] });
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
				mock(),
			),
		);
	});

	afterEach(() => {
		vi.clearAllMocks();
		vi.restoreAllMocks();
	});

	describe('enabled', () => {
		it('is true when the engine-v2 module is eligible', () => {
			expect(service.enabled).toBe(true);
		});

		it('is false when the engine-v2 module is not eligible', () => {
			Object.assign(moduleRegistry, { eligibleModules: ['insights'] });

			expect(service.enabled).toBe(false);
		});
	});

	describe('init', () => {
		it('creates the workflow_count gauge with engine and scope labels', () => {
			service.init();

			expect(promClient.Gauge).toHaveBeenCalledWith({
				name: 'n8n_workflow_count',
				help: expect.stringContaining('by engine') as unknown,
				labelNames: ['engine', 'scope'],
				collect: expect.any(Function) as unknown,
			});
		});
	});

	describe('collect callback', () => {
		const extractCollectFn = () => {
			service.init();
			return vi.mocked(promClient.Gauge).mock.calls[0][0].collect!;
		};

		it('sets one value per engine and scope from the repository', async () => {
			cacheService.get.mockResolvedValue(undefined);
			workflowRepository.getCountByEngine.mockResolvedValue(counts);
			const collectFn = extractCollectFn();
			const mockGauge = { set: vi.fn() };

			await collectFn.call(mockGauge as unknown as promClient.Gauge<string>);

			expect(workflowRepository.getCountByEngine).toHaveBeenCalledTimes(1);
			expect(cacheService.set.mock.calls[0]).toEqual([
				'metrics:workflow-count-by-engine:v1',
				counts,
				30 * 1000,
			]);
			expect(mockGauge.set.mock.calls).toEqual([
				[{ engine: 'v1', scope: 'total' }, 7],
				[{ engine: 'v2', scope: 'total' }, 5],
				[{ engine: 'v1', scope: 'active' }, 2],
				[{ engine: 'v2', scope: 'active' }, 3],
			]);
		});

		it('uses the cached counts when the cache hits', async () => {
			cacheService.get.mockResolvedValue(counts);
			const collectFn = extractCollectFn();
			const mockGauge = { set: vi.fn() };

			await collectFn.call(mockGauge as unknown as promClient.Gauge<string>);

			expect(cacheService.get.mock.calls[0]).toEqual(['metrics:workflow-count-by-engine:v1']);
			expect(workflowRepository.getCountByEngine).not.toHaveBeenCalled();
			expect(mockGauge.set).toHaveBeenCalledWith({ engine: 'v2', scope: 'active' }, 3);
		});
	});
});
