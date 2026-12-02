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

	describe('init', () => {
		it('creates one gauge for all workflows and one for active workflows, each by engine', () => {
			service.init();

			expect(vi.mocked(promClient.Gauge).mock.calls.map(([options]) => options)).toEqual([
				expect.objectContaining({ name: 'n8n_workflows_by_engine', labelNames: ['engine'] }),
				expect.objectContaining({ name: 'n8n_active_workflows_by_engine', labelNames: ['engine'] }),
			]);
		});
	});

	describe('collect callback', () => {
		/** Runs the collect callback of the gauge with the given name on a fake gauge. */
		const collect = async (name: string) => {
			service.init();
			const options = vi
				.mocked(promClient.Gauge)
				.mock.calls.map(([gaugeOptions]) => gaugeOptions)
				.find((gaugeOptions) => gaugeOptions.name === name)!;
			const mockGauge = { set: vi.fn() };
			await options.collect!.call(mockGauge as unknown as promClient.Gauge<string>);
			return mockGauge.set.mock.calls;
		};

		it('sets the count of all workflows per engine from the repository', async () => {
			cacheService.get.mockResolvedValue(undefined);
			workflowRepository.getCountByEngine.mockResolvedValue(counts);

			expect(await collect('n8n_workflows_by_engine')).toEqual([
				[{ engine: 'v1' }, 7],
				[{ engine: 'v2' }, 5],
			]);
			expect(workflowRepository.getCountByEngine).toHaveBeenCalledTimes(1);
			expect(cacheService.set.mock.calls[0]).toEqual([
				'metrics:workflow-count-by-engine:v1',
				counts,
				30 * 1000,
			]);
		});

		it('sets the count of active workflows per engine from the repository', async () => {
			cacheService.get.mockResolvedValue(undefined);
			workflowRepository.getCountByEngine.mockResolvedValue(counts);

			expect(await collect('n8n_active_workflows_by_engine')).toEqual([
				[{ engine: 'v1' }, 2],
				[{ engine: 'v2' }, 3],
			]);
		});

		it('uses the cached counts when the cache hits', async () => {
			cacheService.get.mockResolvedValue(counts);

			expect(await collect('n8n_active_workflows_by_engine')).toContainEqual([{ engine: 'v2' }, 3]);
			expect(cacheService.get.mock.calls[0]).toEqual(['metrics:workflow-count-by-engine:v1']);
			expect(workflowRepository.getCountByEngine).not.toHaveBeenCalled();
		});
	});
});
