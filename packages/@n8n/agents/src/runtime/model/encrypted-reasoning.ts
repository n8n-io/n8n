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

function hasEncryptedReasoning(options: Record<string, unknown> | undefined): boolean {
	if (!options) return false;
	const openai = options.openai;
	if (isRecord(openai) && typeof openai.reasoningEncryptedContent === 'string') return true;
	const anthropic = options.anthropic;
	return (
		isRecord(anthropic) &&
		(typeof anthropic.signature === 'string' || typeof anthropic.redactedData === 'string')
	);
}

function withoutReplayKeys<T extends Record<string, unknown>>(
	options: T | undefined,
): T | undefined {
	if (!options) return options;
	const updates: Record<string, Record<string, unknown>> = {};
	let changed = false;
	for (const [provider, replayKeys] of Object.entries(REPLAY_KEYS)) {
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
 * Remove provider replay data from every reasoning block, in place. The
 * blocks stay, so the reasoning text and block positions do not change, but
 * the next request no longer replays them. Returns the changed messages.
 */
export function stripEncryptedReasoning(messages: readonly AgentDbMessage[]): AgentDbMessage[] {
	return messages.filter((message) => {
		if (!isLlmMessage(message) || message.role !== 'assistant') return false;
		let changed = false;
		const content = message.content.map((block) => {
			if (
				block.type !== 'reasoning' ||
				(!hasEncryptedReasoning(block.providerMetadata) &&
					!hasEncryptedReasoning(block.providerOptions))
			)
				return block;
			changed = true;
			return {
				...block,
				providerMetadata: withoutReplayKeys(block.providerMetadata),
				providerOptions: withoutReplayKeys(block.providerOptions),
			};
		});
		if (changed) message.content = content;
		return changed;
	});
}

/** Drop the reasoning parts that replay OpenAI encrypted content from a prepared request. */
export function withoutEncryptedReasoning(messages: ModelMessage[]): ModelMessage[] {
	return messages.flatMap((message) => {
		if (message.role !== 'assistant' || typeof message.content === 'string') return [message];
		const content = message.content.filter(
			(part) => part.type !== 'reasoning' || !hasEncryptedReasoning(part.providerOptions),
		);
		if (content.length === message.content.length) return [message];
		return content.length > 0 ? [{ ...message, content }] : [];
	});
}
