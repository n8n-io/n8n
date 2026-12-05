import { defineAsyncComponent } from 'vue';

import type { AgentsChatInteractionExtension } from '@/features/ai/shared/agentsChat/interactionRegistry';

import { parseRenderCard, RENDER_CARD_TOOL_NAME } from '../richCard.utils';

/**
 * Renders finished `render_card` tool calls inline in the Assistant reply,
 * replacing the default tool step so the rich card stays visible when steps collapse.
 */
export const assistantRichCardExtension: AgentsChatInteractionExtension = {
	key: 'assistant_rich_card',
	matchToolResult: (toolCall) =>
		toolCall.tool === RENDER_CARD_TOOL_NAME &&
		parseRenderCard(toolCall.output, toolCall.input) !== undefined,
	resultComponent: defineAsyncComponent(async () => await import('./AssistantRichCard.vue')),
};
