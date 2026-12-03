import { isRecord } from '@n8n/utils/is-record';
import { defineAsyncComponent, type InjectionKey } from 'vue';

import type { AgentsChatInteractionExtension } from '@/features/ai/shared/agentsChat/interactionRegistry';
import type { ToolCall } from '@/features/ai/shared/agentsChat/types';
import type { InstanceAiPrefillPayload } from '../prefills';

/** The Assistant tool that offers to send the user's message to one of their Agents. */
export const SUGGEST_AGENT_HANDOFF_TOOL = 'suggest-agent-handoff';

/** What the Assistant suggests: which Agent, and the message to send it. */
export interface AgentSuggestion {
	agentId: string;
	agentName: string;
	message: string;
}

/** The suggestion of a finished call, or `undefined` when the tool refused it. */
export function getAgentSuggestion(
	toolCall: Pick<ToolCall, 'tool' | 'output'>,
): AgentSuggestion | undefined {
	if (toolCall.tool !== SUGGEST_AGENT_HANDOFF_TOOL) return undefined;
	const { output } = toolCall;
	if (
		!isRecord(output) ||
		output.suggested !== true ||
		typeof output.agentId !== 'string' ||
		typeof output.agentName !== 'string' ||
		typeof output.message !== 'string'
	) {
		return undefined;
	}
	return { agentId: output.agentId, agentName: output.agentName, message: output.message };
}

/**
 * Sends a message into the open thread as the user, for a card that answers on
 * their behalf. The thread view provides it; a chat without it shows no buttons.
 */
export const ASSISTANT_AGENT_HOST_SEND: InjectionKey<(prefill: InstanceAiPrefillPayload) => void> =
	Symbol('assistantAgentHostSend');

/** Shows the suggestion as a card in place of the tool step. */
export const assistantAgentSuggestionExtension: AgentsChatInteractionExtension = {
	key: 'assistant_agent_suggestion',
	matchToolResult: (toolCall) => getAgentSuggestion(toolCall) !== undefined,
	resultComponent: defineAsyncComponent(
		async () => await import('./AssistantAgentSuggestionCard.vue'),
	),
};
