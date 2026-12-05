import { richCardSchema } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

import {
	cardChoiceLabel,
	type N8nChatInteractionInput,
	type N8nChatResumeValue,
} from '@/features/ai/shared/agentsChat/n8nChatInteraction';

export const RENDER_CARD_TOOL_NAME = 'render_card';

/**
 * Extracts a validated rich card from a `render_card` tool call's output or input.
 * Returns `undefined` when the payload does not match `richCardSchema`.
 */
export function parseRenderCard(
	output: unknown,
	input?: unknown,
): N8nChatInteractionInput | undefined {
	const candidate = isRecord(output) && 'card' in output ? output.card : input;
	const parsed = richCardSchema.safeParse(candidate);
	if (!parsed.success) return undefined;
	return { card: parsed.data };
}

/** Converts a user interaction on a summary card into a follow-up prompt string. */
export function renderCardActionToPrompt(
	input: N8nChatInteractionInput,
	resume: N8nChatResumeValue,
): string {
	return cardChoiceLabel(input.card, resume);
}
