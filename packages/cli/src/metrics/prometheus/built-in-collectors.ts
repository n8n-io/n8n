import type { PrometheusMetricsCollectorClass } from '@n8n/decorators';

import { PrometheusActiveWorkflowMetricsService } from './active-workflow-metrics.service';
import { PrometheusAgentQueueMetricsService } from './agent-queue-metrics.service';
import { PrometheusCacheMetricsService } from './cache-metrics.service';
import { PrometheusDbPoolMetricsService } from './db-pool-metrics.service';
import { PrometheusDefaultMetricsService } from './default-metrics.service';
import { PrometheusDnsCacheMetricsService } from './dns-cache-metrics.service';
import { PrometheusEncryptionMetricsService } from './encryption-metrics.service';
import { PrometheusEventBusMetricsService } from './event-bus-metrics.service';
import { PrometheusExecutionDataMetricsService } from './execution-data-metrics.service';
import { PrometheusInstanceRoleMetricsService } from './instance-role-metrics.service';
import { PrometheusLicenseMetricsService } from './license-metrics.service';
import { PrometheusMemoryGuardMetricsService } from './memory-guard-metrics.service';
import { PrometheusPollTriggerMetricsService } from './poll-trigger-metrics.service';
import { PrometheusPssMetricsService } from './pss-metrics.service';
import { PrometheusQueueMetricsService } from './queue-metrics.service';
import { PrometheusRouteMetricsService } from './route-metrics.service';
import { PrometheusSchedulerMetricsService } from './scheduler-metrics.service';
import { PrometheusSsoLoginMetricsService } from './sso-login-metrics.service';
import { PrometheusSsrfMetricsService } from './ssrf-metrics.service';
import { PrometheusSystemTaskMetricsService } from './system-task-metrics.service';
import { PrometheusVersionMetricsService } from './version-metrics.service';
import { PrometheusWebhookAndFormMetricsService } from './webhook-and-form-metrics.service';
import { PrometheusWorkflowEngineMetricsService } from './workflow-engine-metrics.service';
import { PrometheusWorkflowExecutionDurationMetricsService } from './workflow-execution-duration-metrics.service';
import { PrometheusWorkflowInfoMetricsService } from './workflow-info-metrics.service';
import { PrometheusWorkflowPublicationMetricsService } from './workflow-publication-metrics.service';
import { PrometheusWorkflowStatisticsMetricsService } from './workflow-statistics-metrics.service';

export const BUILT_IN_COLLECTORS: readonly PrometheusMetricsCollectorClass[] = [
	PrometheusCacheMetricsService,
	PrometheusEventBusMetricsService,
	PrometheusQueueMetricsService,
	PrometheusRouteMetricsService,
	PrometheusInstanceRoleMetricsService,
	PrometheusActiveWorkflowMetricsService,
	PrometheusWorkflowEngineMetricsService,
	PrometheusWorkflowExecutionDurationMetricsService,
	PrometheusWorkflowStatisticsMetricsService,
	PrometheusExecutionDataMetricsService,
	PrometheusPssMetricsService,
	PrometheusVersionMetricsService,
	PrometheusDefaultMetricsService,
	PrometheusSsrfMetricsService,
	PrometheusDnsCacheMetricsService,
	PrometheusWebhookAndFormMetricsService,
	PrometheusWorkflowInfoMetricsService,
	PrometheusDbPoolMetricsService,
	PrometheusWorkflowPublicationMetricsService,
	PrometheusSchedulerMetricsService,
	PrometheusPollTriggerMetricsService,
	PrometheusEncryptionMetricsService,
	PrometheusSystemTaskMetricsService,
	PrometheusMemoryGuardMetricsService,
	PrometheusLicenseMetricsService,
	PrometheusSsoLoginMetricsService,
	PrometheusAgentQueueMetricsService,
];
