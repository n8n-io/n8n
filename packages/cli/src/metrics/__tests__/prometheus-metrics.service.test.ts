/* eslint-disable @typescript-eslint/unbound-method -- vi mocks */
import type { Mock, Mocked } from 'vitest';
import { type Logger, ModuleRegistry } from '@n8n/backend-common';
import { ModuleMetadata } from '@n8n/decorators';
import { Service } from '@n8n/di';
import type express from 'express';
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
import type { PrometheusInstanceAiMetricsService } from '../prometheus/instance-ai-metrics.service';
import type { PrometheusInstanceRoleMetricsService } from '../prometheus/instance-role-metrics.service';
import type { PrometheusMcpPostSaveMetricsService } from '../prometheus/mcp-post-save-metrics.service';
import type { PrometheusPollTriggerMetricsService } from '../prometheus/poll-trigger-metrics.service';
import { PrometheusMetricsService } from '../prometheus/prometheus.service';
import type { PrometheusPssMetricsService } from '../prometheus/pss-metrics.service';
import type { PrometheusQueueMetricsService } from '../prometheus/queue-metrics.service';
import type { PrometheusRouteMetricsService } from '../prometheus/route-metrics.service';
import type { PrometheusSchedulerMetricsService } from '../prometheus/scheduler-metrics.service';
import type { PrometheusSsrfMetricsService } from '../prometheus/ssrf-metrics.service';
import type { PrometheusExecutionLedgerMetricsService } from '../prometheus/execution-ledger-metrics.service';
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
	let instanceAi: Mocked<PrometheusInstanceAiMetricsService>;
	let agent: Mocked<PrometheusAgentMetricsService>;
	let mcpPostSave: Mocked<PrometheusMcpPostSaveMetricsService>;
	let dbPool: Mocked<PrometheusDbPoolMetricsService>;
	let workflowPublication: Mocked<PrometheusWorkflowPublicationMetricsService>;
	let scheduler: Mocked<PrometheusSchedulerMetricsService>;
	let pollTrigger: Mocked<PrometheusPollTriggerMetricsService>;
	let systemTask: Mocked<PrometheusSystemTaskMetricsService>;
	let memoryGuard: Mocked<PrometheusMemoryGuardMetricsService>;
	let executionLedger: Mocked<PrometheusExecutionLedgerMetricsService>;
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
			instanceAi,
			agent,
			mcpPostSave,
			dbPool,
			workflowPublication,
			scheduler,
			pollTrigger,
			encryption,
			systemTask,
			memoryGuard,
			executionLedger,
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
		instanceAi = mock<PrometheusInstanceAiMetricsService>({ enabled: true });
		agent = mock<PrometheusAgentMetricsService>({ enabled: true });
		mcpPostSave = mock<PrometheusMcpPostSaveMetricsService>({ enabled: true });
		dbPool = mock<PrometheusDbPoolMetricsService>({ enabled: true });
		workflowPublication = mock<PrometheusWorkflowPublicationMetricsService>({ enabled: true });
		scheduler = mock<PrometheusSchedulerMetricsService>({ enabled: true });
		pollTrigger = mock<PrometheusPollTriggerMetricsService>({ enabled: true });
		encryption = mock<PrometheusEncryptionMetricsService>({ enabled: true });
		systemTask = mock<PrometheusSystemTaskMetricsService>({ enabled: true });
		memoryGuard = mock<PrometheusMemoryGuardMetricsService>({ enabled: true });
		executionLedger = mock<PrometheusExecutionLedgerMetricsService>({ enabled: true });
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

			expect(cache.init).toHaveBeenCalledWith(app, promClient);
			expect(eventBus.init).toHaveBeenCalledWith(app, promClient);
			expect(queue.init).toHaveBeenCalledWith(app, promClient);
			expect(route.init).toHaveBeenCalledWith(app, promClient);
			expect(roleInstance.init).toHaveBeenCalledWith(app, promClient);
			expect(activeWorkflow.init).toHaveBeenCalledWith(app, promClient);
			expect(workflowEngine.init).toHaveBeenCalledWith(app, promClient);
			expect(workflowExecutionDuration.init).toHaveBeenCalledWith(app, promClient);
			expect(workflowStatistics.init).toHaveBeenCalledWith(app, promClient);
			expect(executionData.init).toHaveBeenCalledWith(app, promClient);
			expect(pss.init).toHaveBeenCalledWith(app, promClient);
			expect(version.init).toHaveBeenCalledWith(app, promClient);
			expect(defaultMetrics.init).toHaveBeenCalledWith(app, promClient);
			expect(tokenExchange.init).toHaveBeenCalledWith(app, promClient);
			expect(ssrf.init).toHaveBeenCalledWith(app, promClient);
			expect(dnsCache.init).toHaveBeenCalledWith(app, promClient);
			expect(webhook.init).toHaveBeenCalledWith(app, promClient);
			expect(workflowInfo.init).toHaveBeenCalledWith(app, promClient);
			expect(instanceAi.init).toHaveBeenCalledWith(app, promClient);
			expect(agent.init).toHaveBeenCalledWith(app, promClient);
			expect(mcpPostSave.init).toHaveBeenCalledWith(app, promClient);
			expect(dbPool.init).toHaveBeenCalledWith(app, promClient);
			expect(workflowPublication.init).toHaveBeenCalledWith(app, promClient);
			expect(scheduler.init).toHaveBeenCalledWith(app, promClient);
			expect(pollTrigger.init).toHaveBeenCalledWith(app, promClient);
			expect(encryption.init).toHaveBeenCalledWith(app, promClient);
			expect(systemTask.init).toHaveBeenCalledWith(app, promClient);
			expect(memoryGuard.init).toHaveBeenCalledWith(app, promClient);
			expect(executionLedger.init).toHaveBeenCalledWith(app, promClient);
			expect(executionLimits.init).toHaveBeenCalledWith(app, promClient);
			expect(lease.init).toHaveBeenCalledWith(app, promClient);
			expect(license.init).toHaveBeenCalledWith(app, promClient);
			expect(ssoLogin.init).toHaveBeenCalledWith(app, promClient);
			expect(modelUsage.init).toHaveBeenCalledWith(app, promClient);
			expect(codeSandbox.init).toHaveBeenCalledWith(app, promClient);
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
			expect(version.init).toHaveBeenCalledWith(app, promClient);
			expect(eventBus.init).toHaveBeenCalledWith(app, promClient);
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
