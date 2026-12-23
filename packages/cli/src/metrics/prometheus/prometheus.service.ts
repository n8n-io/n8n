import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import type express from 'express';
import promClient from 'prom-client';

import { DatabaseIndependentRoutes } from '@/services/database-independent-routes.service';

import { PrometheusActiveWorkflowMetricsService } from './active-workflow-metrics.service';
import { PrometheusAgentMetricsService } from './agent-metrics.service';
import { PrometheusAgentQueueMetricsService } from './agent-queue-metrics.service';
import type { PrometheusMetricsCollector } from './base';
import { PrometheusCacheMetricsService } from './cache-metrics.service';
import { PrometheusCodeSandboxMetricsService } from './code-sandbox-metrics.service';
import { METRICS_PATH } from './constant';
import { PrometheusDbPoolMetricsService } from './db-pool-metrics.service';
import { PrometheusDefaultMetricsService } from './default-metrics.service';
import { PrometheusDnsCacheMetricsService } from './dns-cache-metrics.service';
import { PrometheusEncryptionMetricsService } from './encryption-metrics.service';
import { PrometheusEventBusMetricsService } from './event-bus-metrics.service';
import { PrometheusExecutionDataMetricsService } from './execution-data-metrics.service';
import { PrometheusExecutionLedgerMetricsService } from './execution-ledger-metrics.service';
import { PrometheusExecutionLimitsMetricsService } from './execution-limits-metrics.service';
import { PrometheusInstanceAiMetricsService } from './instance-ai-metrics.service';
import { PrometheusInstanceRoleMetricsService } from './instance-role-metrics.service';
import { PrometheusLeaseMetricsService } from './lease-metrics.service';
import { PrometheusLicenseMetricsService } from './license-metrics.service';
import { PrometheusMcpPostSaveMetricsService } from './mcp-post-save-metrics.service';
import { PrometheusMemoryGuardMetricsService } from './memory-guard-metrics.service';
import { PrometheusModelUsageMetricsService } from './model-usage-metrics.service';
import { PrometheusPollTriggerMetricsService } from './poll-trigger-metrics.service';
import { PrometheusPssMetricsService } from './pss-metrics.service';
import { PrometheusQueueMetricsService } from './queue-metrics.service';
import { PrometheusRouteMetricsService } from './route-metrics.service';
import { PrometheusSchedulerMetricsService } from './scheduler-metrics.service';
import { PrometheusSsoLoginMetricsService } from './sso-login-metrics.service';
import { PrometheusSsrfMetricsService } from './ssrf-metrics.service';
import { PrometheusSystemTaskMetricsService } from './system-task-metrics.service';
import { PrometheusTokenExchangeMetricsService } from './token-exchange-metrics.service';
import { PrometheusVersionMetricsService } from './version-metrics.service';
import { PrometheusWebhookAndFormMetricsService } from './webhook-and-form-metrics.service';
import { PrometheusWorkflowEngineMetricsService } from './workflow-engine-metrics.service';
import { PrometheusWorkflowExecutionDurationMetricsService } from './workflow-execution-duration-metrics.service';
import { PrometheusWorkflowInfoMetricsService } from './workflow-info-metrics.service';
import { PrometheusWorkflowPublicationMetricsService } from './workflow-publication-metrics.service';
import { PrometheusWorkflowStatisticsMetricsService } from './workflow-statistics-metrics.service';

@Service()
export class PrometheusMetricsService {
	private initialized = false;
	private readonly logger: Logger;
	private readonly collectors: PrometheusMetricsCollector[];

	constructor(
		logger: Logger,
		cache: PrometheusCacheMetricsService,
		eventBus: PrometheusEventBusMetricsService,
		queue: PrometheusQueueMetricsService,
		route: PrometheusRouteMetricsService,
		roleInstance: PrometheusInstanceRoleMetricsService,
		activeWorkflow: PrometheusActiveWorkflowMetricsService,
		workflowEngine: PrometheusWorkflowEngineMetricsService,
		workflowExecutionDuration: PrometheusWorkflowExecutionDurationMetricsService,
		workflowStatistics: PrometheusWorkflowStatisticsMetricsService,
		executionData: PrometheusExecutionDataMetricsService,
		pss: PrometheusPssMetricsService,
		version: PrometheusVersionMetricsService,
		defaultMetrics: PrometheusDefaultMetricsService,
		tokenExchange: PrometheusTokenExchangeMetricsService,
		ssrf: PrometheusSsrfMetricsService,
		dnsCache: PrometheusDnsCacheMetricsService,
		webhook: PrometheusWebhookAndFormMetricsService,
		workflowInfo: PrometheusWorkflowInfoMetricsService,
		instanceAi: PrometheusInstanceAiMetricsService,
		agent: PrometheusAgentMetricsService,
		mcpPostSave: PrometheusMcpPostSaveMetricsService,
		dbPool: PrometheusDbPoolMetricsService,
		workflowPublication: PrometheusWorkflowPublicationMetricsService,
		scheduler: PrometheusSchedulerMetricsService,
		pollTrigger: PrometheusPollTriggerMetricsService,
		encryption: PrometheusEncryptionMetricsService,
		systemTask: PrometheusSystemTaskMetricsService,
		memoryGuard: PrometheusMemoryGuardMetricsService,
		executionLedger: PrometheusExecutionLedgerMetricsService,
		executionLimits: PrometheusExecutionLimitsMetricsService,
		lease: PrometheusLeaseMetricsService,
		license: PrometheusLicenseMetricsService,
		ssoLogin: PrometheusSsoLoginMetricsService,
		modelUsage: PrometheusModelUsageMetricsService,
		codeSandbox: PrometheusCodeSandboxMetricsService,
		agentQueue: PrometheusAgentQueueMetricsService,
		private readonly databaseIndependentRoutes: DatabaseIndependentRoutes,
		private readonly moduleRegistry: ModuleRegistry,
	) {
		this.logger = logger.scoped('metrics');
		this.collectors = [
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
		];
	}

	async init(app: express.Application) {
		if (!this.initialized) {
			this.initialized = true;
			this.logger.debug('Initialization of prometheus metrics...');
			await this.initCollectors(app);
			this.mountMetricsEndpoint(app);
			this.logger.debug('Initialization of prometheus metrics: done.');
		} else {
			this.logger.warn('The prometheus initialization should not be called twice.');
		}
	}

	private async initCollectors(app: express.Application) {
		const moduleCollectors = await this.moduleRegistry.getPrometheusMetricsCollectors();
		[...this.collectors, ...moduleCollectors]
			.filter((collector) => collector.enabled)
			.forEach((collector) => {
				this.logger.debug(
					`Initialization of prometheus metrics: init '${collector.constructor.name}'.`,
				);
				collector.init({ app, promClient });
			});
	}

	private mountMetricsEndpoint(app: express.Application) {
		this.logger.debug("Initialization of prometheus metrics: register endpoint 'metrics/'");
		app.get(METRICS_PATH, async (_req: express.Request, res: express.Response) => {
			const metrics = await promClient.register.metrics();
			res.setHeader('Content-Type', promClient.register.contentType);
			res.send(metrics).end();
		});
		this.databaseIndependentRoutes.add(METRICS_PATH);
	}
}
