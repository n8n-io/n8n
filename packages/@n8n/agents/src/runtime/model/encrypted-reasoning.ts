import { errorChain } from '@n8n/utils/errors/error-chain';
import { isRecord } from '@n8n/utils/is-record';
import type { ModelMessage } from 'ai';

import { isLlmMessage } from '../../sdk/message';
import type { AgentDbMessage } from '../../types/sdk/message';

export type RejectedReasoningProvider = 'openai' | 'anthropic';

/** Provider keys that replay reasoning blocks (see `PROVIDER_QUIRKS[provider].reasoningReplayKeys`). */
const REPLAY_KEYS: Record<RejectedReasoningProvider, readonly string[]> = {
	openai: ['itemId', 'reasoningEncryptedContent'],
	anthropic: ['signature', 'redactedData'],
};

const DETECT_KEYS: Record<RejectedReasoningProvider, readonly string[]> = {
	openai: ['reasoningEncryptedContent'],
	anthropic: ['signature', 'redactedData'],
};

const ANTHROPIC_INVALID_THINKING_SIGNATURE =
	/\binvalid\s+`?signature`?\s+in\s+`?(?:redacted_)?thinking`?\s+block\b/i;

const NON_BAD_REQUEST_ERROR_TYPES = new Set([
	'api_error',
	'authentication_error',
	'not_found_error',
	'overloaded_error',
	'permission_error',
	'rate_limit_error',
	'server_error',
]);

function errorDetails(error: unknown): Array<Readonly<Record<string, unknown>>> {
	return errorChain(error)
		.flatMap((entry) => [entry, entry.data, entry.error])
		.flatMap((detail) =>
			isRecord(detail) && isRecord(detail.error) ? [detail, detail.error] : [detail],
		)
		.filter(isRecord);
}

function isAnthropicThinkingSignatureRejected(
	details: ReadonlyArray<Readonly<Record<string, unknown>>>,
): boolean {
	if (
		details.some((detail) => {
			if (typeof detail.statusCode === 'number' && detail.statusCode !== 400) return true;
			return typeof detail.type === 'string' && NON_BAD_REQUEST_ERROR_TYPES.has(detail.type);
		})
	) {
		return false;
	}
	const hasBadRequestSignal = details.some(
		(detail) =>
			detail.statusCode === 400 ||
			detail.code === 400 ||
			detail.type === 'invalid_request_error' ||
			detail.status === 'INVALID_ARGUMENT',
	);
	if (!hasBadRequestSignal) return false;
	return details.some(
		(detail) =>
			(typeof detail.message === 'string' &&
				ANTHROPIC_INVALID_THINKING_SIGNATURE.test(detail.message)) ||
			(typeof detail.responseBody === 'string' &&
				ANTHROPIC_INVALID_THINKING_SIGNATURE.test(detail.responseBody)),
	);
}

/**
 * Identify the provider that rejected replayed reasoning blocks in this error:
 * - OpenAI rejects encrypted reasoning produced by another org (`invalid_encrypted_content`).
 * - Anthropic rejects signed thinking blocks whose preceding conversation history changed
 *   or came from a different session (`Invalid signature in thinking block`).
 */
export function rejectedReasoningProvider(error: unknown): RejectedReasoningProvider | undefined {
	const details = errorDetails(error);
	if (details.some((detail) => detail.code === 'invalid_encrypted_content')) return 'openai';
	if (isAnthropicThinkingSignatureRejected(details)) return 'anthropic';
	return undefined;
}

export function isEncryptedReasoningRejected(error: unknown): boolean {
	return rejectedReasoningProvider(error) !== undefined;
}

function hasReplayableReasoning(
	options: Record<string, unknown> | undefined,
	provider: RejectedReasoningProvider,
): boolean {
	const providerOptions = options?.[provider];
	if (!isRecord(providerOptions)) return false;
	return DETECT_KEYS[provider].some((key) => typeof providerOptions[key] === 'string');
}

function withoutReplayKeys<T extends Record<string, unknown>>(
	options: T | undefined,
	provider: RejectedReasoningProvider,
): T | undefined {
	const providerOptions = options?.[provider];
	if (!options || !isRecord(providerOptions)) return options;
	const replayKeys = REPLAY_KEYS[provider];
	const kept = Object.fromEntries(
		Object.entries(providerOptions).filter(([key]) => !replayKeys.includes(key)),
	);
	return { ...options, [provider]: kept };
}

/**
 * Remove the provider's replay data from every matching reasoning block, in place.
 * The blocks stay, so the reasoning text and block positions do not change, but
 * the next request no longer replays them. Returns the changed messages.
 */
export function stripEncryptedReasoning(
	messages: readonly AgentDbMessage[],
	provider: RejectedReasoningProvider = 'openai',
): AgentDbMessage[] {
	return messages.filter((message) => {
		if (!isLlmMessage(message) || message.role !== 'assistant') return false;
		let changed = false;
		const content = message.content.map((block) => {
			if (
				block.type !== 'reasoning' ||
				(!hasReplayableReasoning(block.providerMetadata, provider) &&
					!hasReplayableReasoning(block.providerOptions, provider))
			)
				return block;
			changed = true;
			return {
				...block,
				providerMetadata: withoutReplayKeys(block.providerMetadata, provider),
				providerOptions: withoutReplayKeys(block.providerOptions, provider),
			};
		});
		if (changed) message.content = content;
		return changed;
	});
}

/**
 * Drop the reasoning parts that replay the rejected provider's metadata from a
 * prepared request. Returns `messages` unchanged when no matching parts exist.
 */
export function withoutEncryptedReasoning(
	messages: ModelMessage[],
	provider: RejectedReasoningProvider = 'openai',
): ModelMessage[] {
	let changed = false;
	const result = messages.flatMap((message) => {
		if (message.role !== 'assistant' || typeof message.content === 'string') return [message];
		const content = message.content.filter(
			(part) =>
				part.type !== 'reasoning' || !hasReplayableReasoning(part.providerOptions, provider),
		);
		if (content.length === message.content.length) return [message];
		changed = true;
		return content.length > 0 ? [{ ...message, content }] : [];
	});
	return changed ? result : messages;
}
