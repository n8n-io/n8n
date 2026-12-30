import type { PrometheusMetricsCollectorClass } from '@n8n/decorators';

import { ActiveWorkflowMetricsCollector } from './active-workflow-metrics.collector';
import { AgentQueueMetricsCollector } from './agent-queue-metrics.collector';
import { CacheMetricsCollector } from './cache-metrics.collector';
import { DbPoolMetricsCollector } from './db-pool-metrics.collector';
import { DefaultMetricsCollector } from './default-metrics.collector';
import { DnsCacheMetricsCollector } from './dns-cache-metrics.collector';
import { EncryptionMetricsCollector } from './encryption-metrics.collector';
import { EventBusMetricsCollector } from './event-bus-metrics.collector';
import { ExecutionDataMetricsCollector } from './execution-data-metrics.collector';
import { InstanceRoleMetricsCollector } from './instance-role-metrics.collector';
import { LicenseMetricsCollector } from './license-metrics.collector';
import { MemoryGuardMetricsCollector } from './memory-guard-metrics.collector';
import { PollTriggerMetricsCollector } from './poll-trigger-metrics.collector';
import { PssMetricsCollector } from './pss-metrics.collector';
import { QueueMetricsCollector } from './queue-metrics.collector';
import { RouteMetricsCollector } from './route-metrics.collector';
import { SchedulerMetricsCollector } from './scheduler-metrics.collector';
import { SsoLoginMetricsCollector } from './sso-login-metrics.collector';
import { SsrfMetricsCollector } from './ssrf-metrics.collector';
import { SystemTaskMetricsCollector } from './system-task-metrics.collector';
import { VersionMetricsCollector } from './version-metrics.collector';
import { WebhookAndFormMetricsCollector } from './webhook-and-form-metrics.collector';
import { WorkflowEngineMetricsCollector } from './workflow-engine-metrics.collector';
import { WorkflowExecutionDurationMetricsCollector } from './workflow-execution-duration-metrics.collector';
import { WorkflowInfoMetricsCollector } from './workflow-info-metrics.collector';
import { WorkflowPublicationMetricsCollector } from './workflow-publication-metrics.collector';
import { WorkflowStatisticsMetricsCollector } from './workflow-statistics-metrics.collector';

export const BUILT_IN_COLLECTORS: readonly PrometheusMetricsCollectorClass[] = [
	CacheMetricsCollector,
	EventBusMetricsCollector,
	QueueMetricsCollector,
	RouteMetricsCollector,
	InstanceRoleMetricsCollector,
	ActiveWorkflowMetricsCollector,
	WorkflowEngineMetricsCollector,
	WorkflowExecutionDurationMetricsCollector,
	WorkflowStatisticsMetricsCollector,
	ExecutionDataMetricsCollector,
	PssMetricsCollector,
	VersionMetricsCollector,
	DefaultMetricsCollector,
	SsrfMetricsCollector,
	DnsCacheMetricsCollector,
	WebhookAndFormMetricsCollector,
	WorkflowInfoMetricsCollector,
	DbPoolMetricsCollector,
	WorkflowPublicationMetricsCollector,
	SchedulerMetricsCollector,
	PollTriggerMetricsCollector,
	EncryptionMetricsCollector,
	SystemTaskMetricsCollector,
	MemoryGuardMetricsCollector,
	LicenseMetricsCollector,
	SsoLoginMetricsCollector,
	AgentQueueMetricsCollector,
];
