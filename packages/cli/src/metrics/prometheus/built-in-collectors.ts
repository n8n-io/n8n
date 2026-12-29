import type { PrometheusMetricsCollectorClass } from '@n8n/decorators';

import { PrometheusAgentQueueMetricsService } from './collectors/executions/agent-queue-metrics.service';
import { PrometheusExecutionDataMetricsService } from './collectors/executions/execution-data-metrics.service';
import { PrometheusQueueMetricsService } from './collectors/executions/queue-metrics.service';
import { PrometheusWorkflowExecutionDurationMetricsService } from './collectors/executions/workflow-execution-duration-metrics.service';
import { PrometheusRouteMetricsService } from './collectors/http/route-metrics.service';
import { PrometheusWebhookAndFormMetricsService } from './collectors/http/webhook-and-form-metrics.service';
import { PrometheusCacheMetricsService } from './collectors/infrastructure/cache-metrics.service';
import { PrometheusDbPoolMetricsService } from './collectors/infrastructure/db-pool-metrics.service';
import { PrometheusDnsCacheMetricsService } from './collectors/infrastructure/dns-cache-metrics.service';
import { PrometheusEventBusMetricsService } from './collectors/infrastructure/event-bus-metrics.service';
import { PrometheusDefaultMetricsService } from './collectors/runtime/default-metrics.service';
import { PrometheusInstanceRoleMetricsService } from './collectors/runtime/instance-role-metrics.service';
import { PrometheusLicenseMetricsService } from './collectors/runtime/license-metrics.service';
import { PrometheusMemoryGuardMetricsService } from './collectors/runtime/memory-guard-metrics.service';
import { PrometheusPssMetricsService } from './collectors/runtime/pss-metrics.service';
import { PrometheusVersionMetricsService } from './collectors/runtime/version-metrics.service';
import { PrometheusPollTriggerMetricsService } from './collectors/scheduling/poll-trigger-metrics.service';
import { PrometheusSchedulerMetricsService } from './collectors/scheduling/scheduler-metrics.service';
import { PrometheusSystemTaskMetricsService } from './collectors/scheduling/system-task-metrics.service';
import { PrometheusEncryptionMetricsService } from './collectors/security/encryption-metrics.service';
import { PrometheusSsoLoginMetricsService } from './collectors/security/sso-login-metrics.service';
import { PrometheusSsrfMetricsService } from './collectors/security/ssrf-metrics.service';
import { PrometheusActiveWorkflowMetricsService } from './collectors/workflows/active-workflow-metrics.service';
import { PrometheusWorkflowEngineMetricsService } from './collectors/workflows/workflow-engine-metrics.service';
import { PrometheusWorkflowInfoMetricsService } from './collectors/workflows/workflow-info-metrics.service';
import { PrometheusWorkflowPublicationMetricsService } from './collectors/workflows/workflow-publication-metrics.service';
import { PrometheusWorkflowStatisticsMetricsService } from './collectors/workflows/workflow-statistics-metrics.service';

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
