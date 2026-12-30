import { toValue, type MaybeRefOrGetter } from 'vue';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { useTelemetry } from '@n8n/composables/useTelemetry';

import type { AgentJsonToolRef } from '../types';

/**
 * Small, opinionated wrapper around `useTelemetry()` that centralizes the
 * Agent-tool events fired from the modal + sidebar. Keeping them in one
 * place means the event names and property shapes stay consistent — and when
 * we want to add a new property everywhere (e.g. `agent_id`), there's a single
 * edit.
 *
 * Event names follow the existing n8n convention ("User did X", not
 * snake_case) — see `features/agents/views/AgentBuilderView.vue`.
 */

/** A Gateway credits action is saved as an MCP server, so it is no tool ref. */
type AddedToolType = AgentJsonToolRef['type'] | 'gateway_action';

/** Send stable node and custom-tool identifiers. */
function identityProps(ref: AgentJsonToolRef): {
	node_type?: string;
	custom_id?: string;
} {
	if (ref.type === 'node') {
		return { node_type: ref.node?.nodeType };
	}
	if (ref.type === 'workflow') {
		return {};
	}
	return { custom_id: ref.id };
}

export function useAgentToolTelemetry(agentId?: MaybeRefOrGetter<string | undefined>) {
	const telemetry = useTelemetry();

	function agentProps(): { agent_id?: string } {
		const resolvedAgentId = toValue(agentId);
		return resolvedAgentId ? { agent_id: resolvedAgentId } : {};
	}

	/** Fired when the user clicks Connect on an Available row, or adds the tools of the Gateway credits card. */
	function trackAddStarted(
		toolType: AddedToolType,
		source: 'manual' | 'gateway_credits_card' = 'manual',
	) {
		telemetry.track(TELEMETRY_EVENT.AGENTS.USER_STARTED_ADDING_AGENT_TOOL, {
			tool_type: toolType,
			source,
			...agentProps(),
		});
	}

	/** Fired when an existing tool's config is saved. */
	function trackEdited(ref: AgentJsonToolRef) {
		telemetry.track(TELEMETRY_EVENT.AGENTS.USER_EDITED_AGENT_TOOL, {
			tool_type: ref.type,
			...identityProps(ref),
			...agentProps(),
		});
	}

	/** Fired when the user creates a workflow from a workflow guardrail's Check workflow dropdown. */
	function trackGuardrailCheckWorkflowCreated(workflowId: string) {
		telemetry.track(TELEMETRY_EVENT.AGENTS.USER_CREATED_GUARDRAIL_CHECK_WORKFLOW, {
			workflow_id: workflowId,
			...agentProps(),
		});
	}

	return {
		trackAddStarted,
		trackEdited,
		trackGuardrailCheckWorkflowCreated,
	};
}
