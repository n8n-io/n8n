// Experiment cleanup (123_surface_mcp_to_claude_trial_users, 175_surface_mcp_to_trial_users_v2)
import type { McpDiscoveryEventMap } from '@/modules/mcp-discovery/events';
// EOF Experiment cleanup
import type { CodeSandboxMetricsEventMap } from '@n8n/backend-module-code-sandbox';
import type { CustomFieldsEventMap } from '@n8n/backend-module-custom-fields';
import type { ExecutionLedgerMetricsEventMap } from '@n8n/backend-module-execution-ledger';
import type { ExecutionLimitsMetricsEventMap } from '@n8n/backend-module-execution-limits';
import type { ModelUsageMetricsEventMap } from '@n8n/backend-module-model-usage';
import { EventService, type EventMap } from '@n8n/backend-services';
import { expectTypeOf } from 'vitest';

import type { KnowledgeEventMap } from '@/modules/knowledge/knowledge-events';
import type { OAuthServerEventMap } from '@/modules/oauth-server/oauth-server.events';

import type { AgentMetricsEventMap } from '../maps/agent-metrics.event-map';
import type { AiEventMap } from '../maps/ai.event-map';
import type { ExecutionDataEventMap } from '../maps/execution-data.event-map';
import type { InstanceAiEventMap } from '../maps/instance-ai.event-map';
import type { McpPostSaveMetricsEventMap } from '../maps/mcp-post-save-metrics.event-map';
import type { PollTriggerMetricsEventMap } from '../maps/poll-trigger-metrics.event-map';
import type { QueueMetricsEventMap } from '../maps/queue-metrics.event-map';
import type { RelayEventMap } from '../maps/relay.event-map';
import type { SystemTaskMetricsEventMap } from '../maps/system-task-metrics.event-map';
import type { WorkflowPublicationMetricsEventMap } from '../maps/workflow-publication-metrics.event-map';

describe('CLI event map', () => {
	it('registers all existing event payloads on the shared service', () => {
		// Experiment cleanup (123_surface_mcp_to_claude_trial_users, 175_surface_mcp_to_trial_users_v2)
		// Remove only McpDiscoveryEventMap from the intersection when both retire.
		type CliEventMap = McpDiscoveryEventMap &
			RelayEventMap &
			QueueMetricsEventMap &
			AiEventMap &
			ExecutionDataEventMap &
			InstanceAiEventMap &
			AgentMetricsEventMap &
			McpPostSaveMetricsEventMap &
			WorkflowPublicationMetricsEventMap &
			PollTriggerMetricsEventMap &
			SystemTaskMetricsEventMap &
			CodeSandboxMetricsEventMap &
			ExecutionLedgerMetricsEventMap &
			ExecutionLimitsMetricsEventMap &
			ModelUsageMetricsEventMap &
			OAuthServerEventMap &
			KnowledgeEventMap &
			CustomFieldsEventMap;

		expectTypeOf<EventMap>().toMatchTypeOf<CliEventMap>();
		expectTypeOf<CliEventMap>().toMatchTypeOf<EventMap>();
		expectTypeOf<keyof EventMap>().toEqualTypeOf<keyof CliEventMap>();
	});

	it('delivers CLI events through the package export', () => {
		const events = new EventService();
		const listener = vi.fn();
		events.once('session-started', (payload) => {
			expectTypeOf(payload).toEqualTypeOf<{ pushRef?: string }>();
			listener(payload);
		});

		events.emit('session-started', { pushRef: 'test-push-ref' });
		events.emit('session-started', {});

		expect(listener).toHaveBeenCalledExactlyOnceWith({ pushRef: 'test-push-ref' });
		// @ts-expect-error CLI payload types must remain strict.
		events.emit('session-started', { pushRef: 123 });
		// @ts-expect-error Unknown event names must remain invalid.
		events.emit('unregistered-event', {});
	});
});
