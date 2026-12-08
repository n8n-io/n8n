import { errorChain } from '@n8n/utils/errors/error-chain';
import { isRecord } from '@n8n/utils/is-record';
import type { ModelMessage } from 'ai';

import { isLlmMessage } from '../../sdk/message';
import type { AgentDbMessage } from '../../types/sdk/message';

/** Provider keys that replay signed/encrypted reasoning (see `PROVIDER_QUIRKS.*.reasoningReplayKeys`). */
const REPLAY_KEYS: Record<string, readonly string[]> = {
	openai: ['itemId', 'reasoningEncryptedContent'],
	anthropic: ['signature', 'redactedData'],
};

const ANTHROPIC_THINKING_SIGNATURE_ERROR =
	/invalid\s+(?:`?signature`?\s+in\s+`?thinking`?|data\s+in\s+`?redacted_thinking`?)\s+block|bound to a different conversation/i;

function isRejectedReasoningDetail(detail: unknown): boolean {
	if (!isRecord(detail)) return false;
	if (detail.code === 'invalid_encrypted_content') return true;
	const isBadRequest =
		detail.type === 'invalid_request_error' ||
		detail.statusCode === 400 ||
		detail.status === 'INVALID_ARGUMENT';
	return (
		isBadRequest &&
		typeof detail.message === 'string' &&
		ANTHROPIC_THINKING_SIGNATURE_ERROR.test(detail.message)
	);
}

/**
 * Providers reject replayed reasoning when it cannot be verified:
 * - OpenAI encrypts reasoning with the org's key (`invalid_encrypted_content`).
 * - Anthropic / Vertex Claude bind thinking signatures to the conversation prefix
 *   and reject stale blocks when `block_binding` is not enabled (e.g. behind a proxy).
 */
export function isEncryptedReasoningRejected(error: unknown): boolean {
	return errorChain(error)
		.flatMap((entry) => [entry, entry.data, entry.error])
		.flatMap((detail) =>
			isRecord(detail) && isRecord(detail.error) ? [detail, detail.error] : [detail],
		)
		.some(isRejectedReasoningDetail);
}

function hasOpenAiEncryptedReasoning(options: Record<string, unknown> | undefined): boolean {
	if (!options) return false;
	const openai = options.openai;
	return isRecord(openai) && typeof openai.reasoningEncryptedContent === 'string';
}

function hasAnthropicSignedReasoning(options: Record<string, unknown> | undefined): boolean {
	if (!options) return false;
	const anthropic = options.anthropic;
	return (
		isRecord(anthropic) &&
		(typeof anthropic.signature === 'string' || typeof anthropic.redactedData === 'string')
	);
}

function hasEncryptedReasoning(
	options: Record<string, unknown> | undefined,
	preserveAnthropic: boolean,
): boolean {
	if (hasOpenAiEncryptedReasoning(options)) return true;
	return !preserveAnthropic && hasAnthropicSignedReasoning(options);
}

function withoutReplayKeys<T extends Record<string, unknown>>(
	options: T | undefined,
	preserveAnthropic: boolean,
): T | undefined {
	if (!options) return options;
	const updates: Record<string, Record<string, unknown>> = {};
	let changed = false;
	for (const [provider, replayKeys] of Object.entries(REPLAY_KEYS)) {
		if (preserveAnthropic && provider === 'anthropic') continue;
		const providerData = options[provider];
		if (!isRecord(providerData)) continue;
		updates[provider] = Object.fromEntries(
			Object.entries(providerData).filter(([key]) => !replayKeys.includes(key)),
		);
		changed = true;
	}
	return changed ? { ...options, ...updates } : options;
}

/**
 * When a retry runs inside an open tool loop, Anthropic requires the final
 * assistant `tool_use` message to keep its starting `thinking` block while
 * thinking is enabled. Return that message's index, or `-1` otherwise.
 */
function openToolLoopAssistantIndex(messages: readonly AgentDbMessage[]): number {
	let index = messages.length - 1;
	while (index >= 0 && (!isLlmMessage(messages[index]) || messages[index].role === 'tool')) {
		index -= 1;
	}
	const last = index >= 0 ? messages[index] : undefined;
	if (!last || !isLlmMessage(last) || last.role !== 'assistant') return -1;
	return last.content.some((block) => block.type === 'tool-call' && !block.providerExecuted)
		? index
		: -1;
}

function openToolLoopModelAssistantIndex(messages: readonly ModelMessage[]): number {
	let index = messages.length - 1;
	while (index >= 0 && messages[index].role === 'tool') {
		index -= 1;
	}
	if (index === messages.length - 1 || index < 0) return -1;
	const candidate = messages[index];
	if (candidate.role !== 'assistant' || typeof candidate.content === 'string') return -1;
	return candidate.content.some((part) => part.type === 'tool-call') ? index : -1;
}

/**
 * Remove provider replay data from every reasoning block, in place. The
 * blocks stay, so the reasoning text and block positions do not change, but
 * the next request no longer replays them. Preserves Anthropic signatures on
 * the final assistant `tool-call` message of an open tool loop so retries with
 * thinking enabled remain valid. Returns the changed messages.
 */
export function stripEncryptedReasoning(messages: readonly AgentDbMessage[]): AgentDbMessage[] {
	const preserveAnthropicAt = openToolLoopAssistantIndex(messages);
	return messages.filter((message, index) => {
		if (!isLlmMessage(message) || message.role !== 'assistant') return false;
		const preserveAnthropic = index === preserveAnthropicAt;
		let changed = false;
		const content = message.content.map((block) => {
			if (
				block.type !== 'reasoning' ||
				(!hasEncryptedReasoning(block.providerMetadata, preserveAnthropic) &&
					!hasEncryptedReasoning(block.providerOptions, preserveAnthropic))
			)
				return block;
			changed = true;
			return {
				...block,
				providerMetadata: withoutReplayKeys(block.providerMetadata, preserveAnthropic),
				providerOptions: withoutReplayKeys(block.providerOptions, preserveAnthropic),
			};
		});
		if (changed) message.content = content;
		return changed;
	});
}

/** Drop the reasoning parts that replay encrypted or signed content from a prepared request. */
export function withoutEncryptedReasoning(messages: ModelMessage[]): ModelMessage[] {
	const preserveAnthropicAt = openToolLoopModelAssistantIndex(messages);
	return messages.flatMap((message, index) => {
		if (message.role !== 'assistant' || typeof message.content === 'string') return [message];
		const preserveAnthropic = index === preserveAnthropicAt;
		const content = message.content.filter(
			(part) =>
				part.type !== 'reasoning' ||
				!hasEncryptedReasoning(part.providerOptions, preserveAnthropic),
		);
		if (content.length === message.content.length) return [message];
		return content.length > 0 ? [{ ...message, content }] : [];
	});
}
