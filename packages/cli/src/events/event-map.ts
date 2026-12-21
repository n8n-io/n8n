import type { CodeSandboxMetricsEventMap } from '@n8n/backend-module-code-sandbox';
import type { ExecutionLedgerMetricsEventMap } from '@n8n/backend-module-execution-ledger';
import type { ExecutionLimitsMetricsEventMap } from '@n8n/backend-module-execution-limits';
import type { ModelUsageMetricsEventMap } from '@n8n/backend-module-model-usage';
import type {} from '@n8n/backend-services';

import type { AgentMetricsEventMap } from './maps/agent-metrics.event-map';
import type { AiEventMap } from './maps/ai.event-map';
import type { ExecutionDataEventMap } from './maps/execution-data.event-map';
import type { InstanceAiEventMap } from './maps/instance-ai.event-map';
import type { McpPostSaveMetricsEventMap } from './maps/mcp-post-save-metrics.event-map';
import type { PollTriggerMetricsEventMap } from './maps/poll-trigger-metrics.event-map';
import type { QueueMetricsEventMap } from './maps/queue-metrics.event-map';
import type { RelayEventMap } from './maps/relay.event-map';
import type { SystemTaskMetricsEventMap } from './maps/system-task-metrics.event-map';
import type { WorkflowPublicationMetricsEventMap } from './maps/workflow-publication-metrics.event-map';

// Keep CLI payload types here so the shared service does not depend on CLI modules.
declare module '@n8n/backend-services' {
	interface EventMap
		extends RelayEventMap,
			QueueMetricsEventMap,
			AiEventMap,
			ExecutionDataEventMap,
			InstanceAiEventMap,
			AgentMetricsEventMap,
			McpPostSaveMetricsEventMap,
			WorkflowPublicationMetricsEventMap,
			PollTriggerMetricsEventMap,
			SystemTaskMetricsEventMap,
			CodeSandboxMetricsEventMap,
			ExecutionLedgerMetricsEventMap,
			ExecutionLimitsMetricsEventMap,
			ModelUsageMetricsEventMap {}
}
