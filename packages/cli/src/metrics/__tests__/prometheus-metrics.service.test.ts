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
import express from 'express';
import { InstanceSettings } from 'n8n-core';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';
import promClient from 'prom-client';

import type { DatabaseIndependentRoutes } from '@/services/database-independent-routes.service';

import type { PrometheusActiveWorkflowMetricsService } from '../prometheus/active-workflow-metrics.service';
import type { PrometheusCacheMetricsService } from '../prometheus/cache-metrics.service';
import type { PrometheusCodeSandboxMetricsService } from '../prometheus/code-sandbox-metrics.service';
import type { PrometheusDbPoolMetricsService } from '../prometheus/db-pool-metrics.service';
import type { PrometheusDefaultMetricsService } from '../prometheus/default-metrics.service';
import type { PrometheusDnsCacheMetricsService } from '../prometheus/dns-cache-metrics.service';
import type { PrometheusEncryptionMetricsService } from '../prometheus/encryption-metrics.service';
import type { PrometheusEventBusMetricsService } from '../prometheus/event-bus-metrics.service';
import type { PrometheusExecutionDataMetricsService } from '../prometheus/execution-data-metrics.service';
import type { PrometheusAgentMetricsService } from '../prometheus/agent-metrics.service';
import type { PrometheusInstanceRoleMetricsService } from '../prometheus/instance-role-metrics.service';
import type { PrometheusMcpPostSaveMetricsService } from '../prometheus/mcp-post-save-metrics.service';
import type { PrometheusPollTriggerMetricsService } from '../prometheus/poll-trigger-metrics.service';
import { PrometheusMetricsService } from '../prometheus/prometheus.service';
import type { PrometheusPssMetricsService } from '../prometheus/pss-metrics.service';
import type { PrometheusQueueMetricsService } from '../prometheus/queue-metrics.service';
import type { PrometheusRouteMetricsService } from '../prometheus/route-metrics.service';
import type { PrometheusSchedulerMetricsService } from '../prometheus/scheduler-metrics.service';
import type { PrometheusSsrfMetricsService } from '../prometheus/ssrf-metrics.service';
import type { PrometheusExecutionLimitsMetricsService } from '../prometheus/execution-limits-metrics.service';
import type { PrometheusLeaseMetricsService } from '../prometheus/lease-metrics.service';
import type { PrometheusLicenseMetricsService } from '../prometheus/license-metrics.service';
import type { PrometheusSsoLoginMetricsService } from '../prometheus/sso-login-metrics.service';
import type { PrometheusModelUsageMetricsService } from '../prometheus/model-usage-metrics.service';
import type { PrometheusMemoryGuardMetricsService } from '../prometheus/memory-guard-metrics.service';
import type { PrometheusAgentQueueMetricsService } from '../prometheus/agent-queue-metrics.service';
import type { PrometheusSystemTaskMetricsService } from '../prometheus/system-task-metrics.service';
import type { PrometheusTokenExchangeMetricsService } from '../prometheus/token-exchange-metrics.service';
import { PrometheusVersionMetricsService } from '../prometheus/version-metrics.service';
import type { PrometheusWebhookAndFormMetricsService } from '../prometheus/webhook-and-form-metrics.service';
import type { PrometheusWorkflowEngineMetricsService } from '../prometheus/workflow-engine-metrics.service';
import type { PrometheusWorkflowExecutionDurationMetricsService } from '../prometheus/workflow-execution-duration-metrics.service';
import type { PrometheusWorkflowInfoMetricsService } from '../prometheus/workflow-info-metrics.service';
import type { PrometheusWorkflowPublicationMetricsService } from '../prometheus/workflow-publication-metrics.service';
import type { PrometheusWorkflowStatisticsMetricsService } from '../prometheus/workflow-statistics-metrics.service';

@Service()
class MetricsModule {
	async prometheusMetrics() {
		const { FirstCollector, SecondCollector, DisabledCollector } = await import(
			'./fixtures/module-collectors.js'
		);
		return [FirstCollector, SecondCollector, DisabledCollector, FirstCollector];
	}
}

describe('PrometheusMetricsService', () => {
	let logger: Mocked<Logger>;
	let app: Mocked<express.Application>;

	let cache: Mocked<PrometheusCacheMetricsService>;
	let eventBus: Mocked<PrometheusEventBusMetricsService>;
	let queue: Mocked<PrometheusQueueMetricsService>;
	let route: Mocked<PrometheusRouteMetricsService>;
	let roleInstance: Mocked<PrometheusInstanceRoleMetricsService>;
	let activeWorkflow: Mocked<PrometheusActiveWorkflowMetricsService>;
	let workflowEngine: Mocked<PrometheusWorkflowEngineMetricsService>;
	let workflowExecutionDuration: Mocked<PrometheusWorkflowExecutionDurationMetricsService>;
	let workflowStatistics: Mocked<PrometheusWorkflowStatisticsMetricsService>;
	let executionData: Mocked<PrometheusExecutionDataMetricsService>;
	let pss: Mocked<PrometheusPssMetricsService>;
	let version: Mocked<PrometheusVersionMetricsService>;
	let defaultMetrics: Mocked<PrometheusDefaultMetricsService>;
	let tokenExchange: Mocked<PrometheusTokenExchangeMetricsService>;
	let ssrf: Mocked<PrometheusSsrfMetricsService>;
	let dnsCache: Mocked<PrometheusDnsCacheMetricsService>;
	let encryption: Mocked<PrometheusEncryptionMetricsService>;
	let webhook: Mocked<PrometheusWebhookAndFormMetricsService>;
	let workflowInfo: Mocked<PrometheusWorkflowInfoMetricsService>;
	let agent: Mocked<PrometheusAgentMetricsService>;
	let mcpPostSave: Mocked<PrometheusMcpPostSaveMetricsService>;
	let dbPool: Mocked<PrometheusDbPoolMetricsService>;
	let workflowPublication: Mocked<PrometheusWorkflowPublicationMetricsService>;
	let scheduler: Mocked<PrometheusSchedulerMetricsService>;
	let pollTrigger: Mocked<PrometheusPollTriggerMetricsService>;
	let systemTask: Mocked<PrometheusSystemTaskMetricsService>;
	let memoryGuard: Mocked<PrometheusMemoryGuardMetricsService>;
	let executionLimits: Mocked<PrometheusExecutionLimitsMetricsService>;
	let lease: Mocked<PrometheusLeaseMetricsService>;
	let license: Mocked<PrometheusLicenseMetricsService>;
	let ssoLogin: Mocked<PrometheusSsoLoginMetricsService>;
	let modelUsage: Mocked<PrometheusModelUsageMetricsService>;
	let codeSandbox: Mocked<PrometheusCodeSandboxMetricsService>;
	let agentQueue: Mocked<PrometheusAgentQueueMetricsService>;
	const databaseIndependentRoutes = mock<DatabaseIndependentRoutes>();

	let service: PrometheusMetricsService;
	let metadata: ModuleMetadata;
	let registry: ModuleRegistry;

	const buildService = () =>
		new PrometheusMetricsService(
			logger,
			cache,
			eventBus,
			queue,
			route,
			roleInstance,
			activeWorkflow,
			workflowEngine,
			workflowExecutionDuration,
			workflowStatistics,
			executionData,
			pss,
			version,
			defaultMetrics,
			tokenExchange,
			ssrf,
			dnsCache,
			webhook,
			workflowInfo,
			agent,
			mcpPostSave,
			dbPool,
			workflowPublication,
			scheduler,
			pollTrigger,
			encryption,
			systemTask,
			memoryGuard,
			executionLimits,
			lease,
			license,
			ssoLogin,
			modelUsage,
			codeSandbox,
			agentQueue,
			databaseIndependentRoutes,
			registry,
		);

	beforeEach(() => {
		// Logger: scoped() must return a logger that also has warn/debug
		const scopedLogger = mock<Logger>();
		logger = mock<Logger>();
		logger.scoped.mockReturnValue(scopedLogger);

		app = mock<express.Application>();

		// All collectors enabled by default
		cache = mock<PrometheusCacheMetricsService>({ enabled: true });
		eventBus = mock<PrometheusEventBusMetricsService>({ enabled: true });
		queue = mock<PrometheusQueueMetricsService>({ enabled: true });
		route = mock<PrometheusRouteMetricsService>({ enabled: true });
		roleInstance = mock<PrometheusInstanceRoleMetricsService>({ enabled: true });
		activeWorkflow = mock<PrometheusActiveWorkflowMetricsService>({ enabled: true });
		workflowEngine = mock<PrometheusWorkflowEngineMetricsService>({ enabled: true });
		workflowExecutionDuration = mock<PrometheusWorkflowExecutionDurationMetricsService>({
			enabled: true,
		});
		workflowStatistics = mock<PrometheusWorkflowStatisticsMetricsService>({ enabled: true });
		executionData = mock<PrometheusExecutionDataMetricsService>({ enabled: true });
		pss = mock<PrometheusPssMetricsService>({ enabled: true });
		version = mock<PrometheusVersionMetricsService>({ enabled: true });
		defaultMetrics = mock<PrometheusDefaultMetricsService>({ enabled: true });
		tokenExchange = mock<PrometheusTokenExchangeMetricsService>({ enabled: true });
		ssrf = mock<PrometheusSsrfMetricsService>({ enabled: true });
		dnsCache = mock<PrometheusDnsCacheMetricsService>({ enabled: true });
		webhook = mock<PrometheusWebhookAndFormMetricsService>({ enabled: true });
		workflowInfo = mock<PrometheusWorkflowInfoMetricsService>({ enabled: true });
		agent = mock<PrometheusAgentMetricsService>({ enabled: true });
		mcpPostSave = mock<PrometheusMcpPostSaveMetricsService>({ enabled: true });
		dbPool = mock<PrometheusDbPoolMetricsService>({ enabled: true });
		workflowPublication = mock<PrometheusWorkflowPublicationMetricsService>({ enabled: true });
		scheduler = mock<PrometheusSchedulerMetricsService>({ enabled: true });
		pollTrigger = mock<PrometheusPollTriggerMetricsService>({ enabled: true });
		encryption = mock<PrometheusEncryptionMetricsService>({ enabled: true });
		systemTask = mock<PrometheusSystemTaskMetricsService>({ enabled: true });
		memoryGuard = mock<PrometheusMemoryGuardMetricsService>({ enabled: true });
		executionLimits = mock<PrometheusExecutionLimitsMetricsService>({ enabled: true });
		lease = mock<PrometheusLeaseMetricsService>({ enabled: true });
		license = mock<PrometheusLicenseMetricsService>({ enabled: true });
		ssoLogin = mock<PrometheusSsoLoginMetricsService>({ enabled: true });
		modelUsage = mock<PrometheusModelUsageMetricsService>({ enabled: true });
		codeSandbox = mock<PrometheusCodeSandboxMetricsService>({ enabled: true });
		agentQueue = mock<PrometheusAgentQueueMetricsService>({ enabled: true });

		metadata = new ModuleMetadata();
		registry = new ModuleRegistry(metadata, mock(), logger, mock(), mock());
		service = buildService();
	});

	afterEach(() => {
		promClient.register.clear();
		vi.clearAllMocks();
	});

	describe('init', () => {
		it('should call init on all enabled collectors', async () => {
			await service.init(app);

			const options = { app, promClient };
			expect(cache.init).toHaveBeenCalledWith(options);
			expect(eventBus.init).toHaveBeenCalledWith(options);
			expect(queue.init).toHaveBeenCalledWith(options);
			expect(route.init).toHaveBeenCalledWith(options);
			expect(roleInstance.init).toHaveBeenCalledWith(options);
			expect(activeWorkflow.init).toHaveBeenCalledWith(options);
			expect(workflowEngine.init).toHaveBeenCalledWith(options);
			expect(workflowExecutionDuration.init).toHaveBeenCalledWith(options);
			expect(workflowStatistics.init).toHaveBeenCalledWith(options);
			expect(executionData.init).toHaveBeenCalledWith(options);
			expect(pss.init).toHaveBeenCalledWith(options);
			expect(version.init).toHaveBeenCalledWith(options);
			expect(defaultMetrics.init).toHaveBeenCalledWith(options);
			expect(tokenExchange.init).toHaveBeenCalledWith(options);
			expect(ssrf.init).toHaveBeenCalledWith(options);
			expect(dnsCache.init).toHaveBeenCalledWith(options);
			expect(webhook.init).toHaveBeenCalledWith(options);
			expect(workflowInfo.init).toHaveBeenCalledWith(options);
			expect(agent.init).toHaveBeenCalledWith(options);
			expect(mcpPostSave.init).toHaveBeenCalledWith(options);
			expect(dbPool.init).toHaveBeenCalledWith(options);
			expect(workflowPublication.init).toHaveBeenCalledWith(options);
			expect(scheduler.init).toHaveBeenCalledWith(options);
			expect(pollTrigger.init).toHaveBeenCalledWith(options);
			expect(encryption.init).toHaveBeenCalledWith(options);
			expect(systemTask.init).toHaveBeenCalledWith(options);
			expect(memoryGuard.init).toHaveBeenCalledWith(options);
			expect(executionLimits.init).toHaveBeenCalledWith(options);
			expect(lease.init).toHaveBeenCalledWith(options);
			expect(license.init).toHaveBeenCalledWith(options);
			expect(ssoLogin.init).toHaveBeenCalledWith(options);
			expect(modelUsage.init).toHaveBeenCalledWith(options);
			expect(codeSandbox.init).toHaveBeenCalledWith(options);
		});

		it('should NOT call init on disabled collectors', async () => {
			vi.spyOn(cache, 'enabled', 'get').mockReturnValue(false);
			vi.spyOn(queue, 'enabled', 'get').mockReturnValue(false);
			vi.spyOn(pss, 'enabled', 'get').mockReturnValue(false);
			vi.spyOn(lease, 'enabled', 'get').mockReturnValue(false);

			await service.init(app);

			expect(cache.init).not.toHaveBeenCalled();
			expect(queue.init).not.toHaveBeenCalled();
			expect(pss.init).not.toHaveBeenCalled();
			expect(lease.init).not.toHaveBeenCalled();

			// Still call enabled ones
			expect(version.init).toHaveBeenCalledWith({ app, promClient });
			expect(eventBus.init).toHaveBeenCalledWith({ app, promClient });
		});

		it.each(['main', 'worker', 'webhook'] as const)(
			'serves core metrics without module collectors on %s',
			async (instanceType) => {
				await registry.initModules(instanceType);
				const core = new PrometheusVersionMetricsService(mock({ prefix: 'test_' }));
				version.init.mockImplementation(() => core.init());
				await service.init(app);

				expect(await promClient.register.metrics()).toContain('test_version_info{');

				expect(app.get).toHaveBeenCalledWith('/metrics', expect.any(Function));
				expect(databaseIndependentRoutes.add).toHaveBeenCalledWith('/metrics');
			},
		);

		it('serves core and enabled module metrics together once discovery finishes', async () => {
			metadata.register('insights', { class: MetricsModule });
			await registry.initModules('main');
			version.init.mockImplementation(() => {
				new promClient.Gauge({ name: 'core_version', help: 'Core version' }).set(1);
			});

			const ready = service.init(app);
			expect(app.get).not.toHaveBeenCalled();
			await ready;

			const handler = (app.get as Mock).mock.calls.find((c) => c[0] === '/metrics')?.[1];
			const res = mock<express.Response>();
			res.send.mockReturnValue(res);
			await handler(mock<express.Request>(), res);

			expect(res.setHeader).toHaveBeenCalledWith('Content-Type', promClient.register.contentType);
			for (const sample of ['core_version 1', 'module_first 1', 'module_second 2']) {
				expect(res.send).toHaveBeenCalledWith(expect.stringContaining(sample));
			}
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

			const server = express();
			await service.init(server);
			await service.init(server);
			vi.spyOn(Date, 'now').mockReturnValue(1_767_225_600_000);
			Container.get(EventService).emit('execution-ledger-fold-succeeded', { rows: 5 });
			Container.get(EventService).emit('execution-ledger-fold-step-failed', { step: 'alpha' });

			const first = await request(server).get('/metrics').expect(200);
			const second = await request(server).get('/metrics').expect(200);
			expect(second.text).toBe(first.text);
			const samples = first.text
				.split('\n')
				.filter((line) => line.startsWith('test_execution_ledger_'));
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

		it('should warn and skip re-initialization when called a second time', async () => {
			const scopedLogger = logger.scoped('metrics');

			await service.init(app);

			// Reset init call counts
			vi.clearAllMocks();
			app.get.mockClear();

			await service.init(app);

			// Collectors should NOT be re-initialized
			expect(cache.init).not.toHaveBeenCalled();
			expect(version.init).not.toHaveBeenCalled();

			// Logger warn should be called
			expect((scopedLogger as Mocked<Logger>).warn).toHaveBeenCalledWith(
				'The prometheus initialization should not be called twice.',
			);
		});

		it('should handle a mix of enabled and disabled collectors correctly', async () => {
			vi.spyOn(cache, 'enabled', 'get').mockReturnValue(false);
			vi.spyOn(queue, 'enabled', 'get').mockReturnValue(false);
			vi.spyOn(defaultMetrics, 'enabled', 'get').mockReturnValue(false);
			vi.spyOn(pss, 'enabled', 'get').mockReturnValue(false);
			vi.spyOn(eventBus, 'enabled', 'get').mockReturnValue(false);

			await service.init(app);

			expect(cache.init).not.toHaveBeenCalled();
			expect(queue.init).not.toHaveBeenCalled();
			expect(defaultMetrics.init).not.toHaveBeenCalled();
			expect(pss.init).not.toHaveBeenCalled();
			expect(eventBus.init).not.toHaveBeenCalled();

			expect(route.init).toHaveBeenCalled();
			expect(version.init).toHaveBeenCalled();
			expect(tokenExchange.init).toHaveBeenCalled();
			expect(activeWorkflow.init).toHaveBeenCalled();
		});
	});
});
