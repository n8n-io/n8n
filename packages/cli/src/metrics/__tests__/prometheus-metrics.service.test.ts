/* eslint-disable @typescript-eslint/unbound-method -- vi mocks */
import type { Mock, Mocked } from 'vitest';
import { type Logger, ModuleRegistry } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { PrometheusMetricsConfig } from '@n8n/config';
import { ModuleMetadata } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import type express from 'express';
import { mock } from 'vitest-mock-extended';
import promClient from 'prom-client';

import { McpModule } from '@/modules/mcp/mcp.module';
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

@Service()
class McpMetricsModule {
	async prometheusMetrics() {
		return await new McpModule().prometheusMetrics();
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
			agent,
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
		agent = mock<PrometheusAgentMetricsService>({ enabled: true });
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
			expect(dbPool.init).toHaveBeenCalledWith(options);
			expect(workflowPublication.init).toHaveBeenCalledWith(options);
			expect(scheduler.init).toHaveBeenCalledWith(options);
			expect(pollTrigger.init).toHaveBeenCalledWith(options);
			expect(encryption.init).toHaveBeenCalledWith(options);
			expect(systemTask.init).toHaveBeenCalledWith(options);
			expect(memoryGuard.init).toHaveBeenCalledWith(options);
			expect(executionLedger.init).toHaveBeenCalledWith(options);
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

		it('serves the enabled MCP metrics once from the shared registry', async () => {
			const config = mock<PrometheusMetricsConfig>({
				prefix: 'test_',
				includeMcpPostSaveMetrics: true,
			});
			const eventService = mock<EventService>();
			Container.set(PrometheusMetricsConfig, config);
			Container.set(EventService, eventService);

			metadata.register('mcp', { class: McpMetricsModule, instanceTypes: ['main'] });
			await registry.initModules('main');
			await service.init(app);

			const eventHandlers = eventService.on.mock.calls as unknown as Array<
				[string, (payload: { tool: string; errorType: string }) => void]
			>;
			const postSaveFailureHandler = eventHandlers.find(
				(call) => call[0] === 'mcp-post-save-failure',
			)?.[1];
			expect(postSaveFailureHandler).toBeDefined();
			postSaveFailureHandler?.({ tool: 'create', errorType: 'TypeError' });

			const metricsHandler = (app.get as Mock).mock.calls.find(
				(call) => call[0] === '/metrics',
			)?.[1] as (req: express.Request, res: express.Response) => Promise<void>;
			const response = mock<express.Response>();
			response.send.mockReturnValue(response);
			await metricsHandler(mock<express.Request>(), response);

			const exposition = response.send.mock.calls[0][0] as string;
			expect(exposition).toContain(
				'test_mcp_post_save_failures_total{tool="create",error_type="TypeError"} 1',
			);
			expect(
				exposition.match(/# TYPE test_mcp_post_save_failures_total counter/g) ?? [],
			).toHaveLength(1);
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
