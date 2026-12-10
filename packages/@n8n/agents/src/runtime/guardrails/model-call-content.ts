import type { ModelMessage } from 'ai';

import { filterLlmMessages, isRuntimeMessage } from '../../sdk/message';
import type { AgentMessage, MessageContent } from '../../types/sdk/message';

/**
 * Helpers for the model-call guardrail stages. A before-stage check reads the
 * last user message; an after-stage check reads the assistant text. These
 * helpers rewrite the message list the caller passes. The caller stores a
 * before-stage redact so the next turn reloads that text.
 */

function textOfContent(parts: MessageContent[]): string {
	return parts
		.filter((p) => p.type === 'text')
		.map((p) => (p as { text: string }).text)
		.join('');
}

/**
 * The text of the last user message the model receives. Runtime reminders,
 * cues, and skill updates use the user role too, and this skips them.
 * `undefined` when no user message is present, so the before-stage check can
 * skip cleanly.
 */
export function lastUserMessageText(messages: ModelMessage[]): string | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message.role !== 'user' || isRuntimeMessage(message)) continue;
		const content = message.content;
		if (typeof content === 'string') return content;
		return textOfContent(content as MessageContent[]) || undefined;
	}
	return undefined;
}

/**
 * Returns a new message list with the last real user message's text replaced.
 * Runtime reminders stay as they are. Non-text parts stay. The caller stores
 * the same text on the history message.
 */
export function withLastUserMessageText(messages: ModelMessage[], text: string): ModelMessage[] {
	const result = [...messages];
	for (let i = result.length - 1; i >= 0; i--) {
		const message = result[i];
		if (message.role !== 'user' || isRuntimeMessage(message)) continue;
		const content = message.content;
		if (typeof content === 'string') {
			result[i] = { ...message, content: text };
		} else {
			// Keep non-text parts (files, etc.); replace text parts with one block.
			const nonText = (content as MessageContent[]).filter((p) => p.type !== 'text');
			result[i] = {
				...message,
				content: [{ type: 'text', text }, ...nonText] as MessageContent[],
			} as ModelMessage;
		}
		break;
	}
	return result;
}

/** The assistant text the model produced this turn. */
export function modelOutputText(messages: AgentMessage[]): string {
	return filterLlmMessages(messages)
		.filter((m) => m.role === 'assistant')
		.flatMap((m) => m.content)
		.filter((c) => c.type === 'text')
		.map((c) => (c as { text: string }).text)
		.join('');
}

/**
 * Returns a new message list with every assistant message's text parts replaced
 * by one text block carrying the redacted text. Non-text parts (tool calls,
 * reasoning, files) stay in place.
 */
export function withModelOutputText(messages: AgentMessage[], text: string): AgentMessage[] {
	return messages.map((message) => {
		if (!('role' in message) || message.role !== 'assistant') return message;
		const content = message.content;
		const hasText = content.some((c) => c.type === 'text');
		if (!hasText) return message;
		const nonText = content.filter((c) => c.type !== 'text');
		return { ...message, content: [{ type: 'text', text }, ...nonText] };
	});
}
