/* eslint-disable @typescript-eslint/unbound-method -- vi mocks */
import type { Mock, Mocked } from 'vitest';
import { type Logger, ModuleRegistry } from '@n8n/backend-common';
import { ExecutionLedgerModule } from '@n8n/backend-module-execution-ledger/module';
import { EventService, ExecutionLedger } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig, PrometheusMetricsConfig } from '@n8n/config';
import { DbConnection } from '@n8n/db';
import { ModuleMetadata } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import type express from 'express';
import { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';
import promClient from 'prom-client';

import { McpModule } from '@/modules/mcp/mcp.module';
import type { DatabaseIndependentRoutes } from '@/services/database-independent-routes.service';

import { BUILT_IN_COLLECTORS } from '../prometheus/built-in-collectors';
import { CacheMetricsCollector } from '../prometheus/cache-metrics.collector';
import { DatabaseMetricQueryService } from '../prometheus/database-metric-query.service';
import { PrometheusMetricsService } from '../prometheus/prometheus.service';
import { VersionMetricsCollector } from '../prometheus/version-metrics.collector';

@Service()
class MetricsModule {
	async prometheusMetrics() {
		const { FirstCollector, SecondCollector, DisabledCollector } = await import(
			'./fixtures/module-collectors.js'
		);
		return [
			FirstCollector,
			SecondCollector,
			DisabledCollector,
			FirstCollector,
			VersionMetricsCollector,
		];
	}
}

@Service()
class McpMetricsModule {
	async prometheusMetrics() {
		return await new McpModule().prometheusMetrics();
	}
}

describe('PrometheusMetricsService', () => {
	let logger: Mocked<Logger>;
	let app: Mocked<express.Application>;

	const databaseIndependentRoutes = mock<DatabaseIndependentRoutes>();

	let service: PrometheusMetricsService;
	let metadata: ModuleMetadata;
	let registry: ModuleRegistry;

	async function scrapeMetrics() {
		const handler = (app.get as Mock).mock.calls.find(([path]) => path === '/metrics')?.[1];
		const res = mock<express.Response<string>>();
		res.send.mockReturnValue(res);
		await handler(mock<express.Request>(), res);

		expect(res.setHeader).toHaveBeenCalledWith('Content-Type', promClient.register.contentType);
		const body = res.send.mock.calls[0][0];
		assert(typeof body === 'string');
		return body;
	}

	beforeEach(() => {
		// Logger: scoped() must return a logger that also has warn/debug
		const scopedLogger = mock<Logger>();
		logger = mock<Logger>();
		logger.scoped.mockReturnValue(scopedLogger);

		app = mock<express.Application>();

		metadata = new ModuleMetadata();
		registry = new ModuleRegistry(metadata, mock(), logger, mock(), mock());
		service = new PrometheusMetricsService(logger, databaseIndependentRoutes, registry);
	});

	afterEach(() => {
		Container.reset();
		promClient.register.clear();
		vi.clearAllMocks();
	});

	it.each(['main', 'worker', 'webhook'] as const)(
		'serves core metrics but no agent queue metrics without active modules on %s',
		async (instanceType) => {
			Object.assign(Container.get(InstanceSettings), { instanceType });
			Object.assign(Container.get(PrometheusMetricsConfig), {
				enable: true,
				prefix: 'test_',
				includeDefaultMetrics: false,
			});
			mockInstance(DbConnection);
			mockInstance(DatabaseMetricQueryService).activeWorkflowCount.mockReturnValue(mock());
			await registry.initModules(instanceType);
			await service.init(app);

			const metrics = await scrapeMetrics();
			expect(metrics).toContain('test_version_info{');
			expect(metrics).not.toContain('# TYPE test_agent_');
			expect(databaseIndependentRoutes.add).toHaveBeenCalledWith('/metrics');
		},
	);

	describe('init', () => {
		beforeEach(() => {
			for (const Collector of BUILT_IN_COLLECTORS) {
				mockInstance(Collector, { enabled: true });
			}
		});

		it('initializes enabled collectors and mounts the endpoint only once', async () => {
			const scopedLogger = logger.scoped('metrics');

			await service.init(app);
			await service.init(app);

			for (const Collector of BUILT_IN_COLLECTORS) {
				expect(Container.get(Collector).init).toHaveBeenCalledExactlyOnceWith({ app, promClient });
			}
			expect(app.get).toHaveBeenCalledExactlyOnceWith('/metrics', expect.any(Function));
			expect(scopedLogger.warn).toHaveBeenCalledWith(
				'The prometheus initialization should not be called twice.',
			);
		});

		it('skips disabled collectors and initializes the remaining collectors', async () => {
			const cache = mockInstance(CacheMetricsCollector, { enabled: false });

			await service.init(app);

			expect(cache.init).not.toHaveBeenCalled();
			expect(Container.get(VersionMetricsCollector).init).toHaveBeenCalledOnce();
		});

		it('serves core and enabled module metrics together once discovery finishes', async () => {
			metadata.register('insights', { class: MetricsModule });
			await registry.initModules('main');
			const version = mockInstance(VersionMetricsCollector, { enabled: true });
			version.init.mockImplementation(() => {
				new promClient.Gauge({ name: 'core_version', help: 'Core version' }).set(1);
			});

			const ready = service.init(app);
			expect(app.get).not.toHaveBeenCalled();
			await ready;

			const metrics = await scrapeMetrics();
			expect(metrics.split('\n').filter((line) => line && !line.startsWith('#'))).toEqual([
				'core_version 1',
				'module_first 1',
				'module_second 2',
			]);
		});

		it('registers the ledger once and reuses both queries across scrapes', async () => {
			Container.get(GlobalConfig).cache.backend = 'memory';
			mockInstance(PrometheusMetricsConfig, {
				prefix: 'test_',
				includeExecutionLedgerMetrics: true,
			});
			mockInstance(InstanceSettings, { instanceType: 'main' });
			mockInstance(DbConnection, { connectionState: { connected: true, migrated: true } });
			const ledger = mockInstance(ExecutionLedger, { isEnabled: true });
			ledger.getBacklogStats.mockResolvedValue({ rows: 7, oldestOccurredAt: null });
			ledger.getParkedRowCounts.mockResolvedValue({ alpha: 4 });
			vi.spyOn(ExecutionLedgerModule.prototype, 'init').mockResolvedValue();
			metadata.register('execution-ledger', { class: ExecutionLedgerModule });
			await registry.initModules('main');

			await service.init(app);
			await service.init(app);
			vi.spyOn(Date, 'now').mockReturnValue(1_767_225_600_000);
			Container.get(EventService).emit('execution-ledger-fold-succeeded', { rows: 5 });
			Container.get(EventService).emit('execution-ledger-fold-step-failed', { step: 'alpha' });

			const first = await scrapeMetrics();
			const second = await scrapeMetrics();
			expect(second).toBe(first);
			const samples = first.split('\n').filter((line) => line.startsWith('test_execution_ledger_'));
			expect(samples).toHaveLength(6);
			expect(samples).toEqual(
				expect.arrayContaining([
					'test_execution_ledger_backlog_rows 7',
					'test_execution_ledger_backlog_oldest_row_age_seconds 0',
					'test_execution_ledger_parked_rows{step="alpha"} 4',
					'test_execution_ledger_fold_last_success_timestamp_seconds 1767225600',
					'test_execution_ledger_fold_rows_total 5',
					'test_execution_ledger_fold_step_failures_total{step="alpha"} 1',
				]),
			);
			expect(ledger.getBacklogStats).toHaveBeenCalledTimes(1);
			expect(ledger.getParkedRowCounts).toHaveBeenCalledTimes(1);
		});

		it('serves the enabled MCP metrics once from the shared registry', async () => {
			const config = mock<PrometheusMetricsConfig>({
				prefix: 'test_',
				includeMcpPostSaveMetrics: true,
			});
			const eventService = new EventService();
			Container.set(PrometheusMetricsConfig, config);
			Container.set(EventService, eventService);

			metadata.register('mcp', { class: McpMetricsModule, instanceTypes: ['main'] });
			await registry.initModules('main');
			await service.init(app);

			eventService.emit('mcp-post-save-failure', { tool: 'create', errorType: 'TypeError' });

			const exposition = await scrapeMetrics();
			expect(exposition).toContain(
				'test_mcp_post_save_failures_total{tool="create",error_type="TypeError"} 1',
			);
			expect(
				exposition.match(/# TYPE test_mcp_post_save_failures_total counter/g) ?? [],
			).toHaveLength(1);
		});
	});
});
