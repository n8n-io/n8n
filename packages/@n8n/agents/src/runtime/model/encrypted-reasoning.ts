import { errorChain } from '@n8n/utils/errors/error-chain';
import { isRecord } from '@n8n/utils/is-record';
import type { ModelMessage } from 'ai';

import { isLlmMessage } from '../../sdk/message';
import type { AgentDbMessage } from '../../types/sdk/message';

/**
 * The keys that replay a signed or encrypted reasoning block, per provider
 * namespace (see `PROVIDER_QUIRKS[provider].reasoningReplayKeys`).
 */
const REPLAY_KEYS: Record<string, { all: string[]; marker: string[] }> = {
	openai: { all: ['itemId', 'reasoningEncryptedContent'], marker: ['reasoningEncryptedContent'] },
	anthropic: { all: ['signature', 'redactedData'], marker: ['signature', 'redactedData'] },
};

/** Anthropic's 400 for a signed thinking block that does not match the request it is replayed in. */
const ANTHROPIC_SIGNATURE_REJECTED =
	/invalid\s+`?signature`?\s+in\s+`?(?:redacted_)?thinking`?\s+block/i;

/**
 * A provider rejected replayed reasoning. OpenAI encrypts it with a key of the
 * org that produced it, so another org rejects it with `invalid_encrypted_content`,
 * for example after a session changes from Gateway credits to an own API key.
 * Anthropic binds a signed thinking block to the content before it, so a request
 * that lost that content (observation masking, history trimming) is rejected.
 */
export function isEncryptedReasoningRejected(error: unknown): boolean {
	return errorChain(error)
		.flatMap((entry) => [entry, entry.data, entry.error])
		.flatMap((detail) =>
			isRecord(detail) && isRecord(detail.error) ? [detail, detail.error] : [detail],
		)
		.some(
			(detail) =>
				isRecord(detail) &&
				(detail.code === 'invalid_encrypted_content' ||
					[detail.message, detail.responseBody].some(
						(text) => typeof text === 'string' && ANTHROPIC_SIGNATURE_REJECTED.test(text),
					)),
		);
}

function hasEncryptedReasoning(options: Record<string, unknown> | undefined): boolean {
	return Object.entries(REPLAY_KEYS).some(([provider, { marker }]) => {
		const namespace = options?.[provider];
		return isRecord(namespace) && marker.some((key) => typeof namespace[key] === 'string');
	});
}

function withoutReplayKeys<T extends Record<string, unknown>>(
	options: T | undefined,
): T | undefined {
	if (!options) return options;
	const result: Record<string, unknown> = { ...options };
	for (const [provider, { all }] of Object.entries(REPLAY_KEYS)) {
		const namespace = options[provider];
		if (!isRecord(namespace)) continue;
		result[provider] = Object.fromEntries(
			Object.entries(namespace).filter(([key]) => !all.includes(key)),
		);
	}
	return result as T;
}

/**
 * Remove the OpenAI replay data from every reasoning block, in place. The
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

function hasAnthropicSignature(options: Record<string, unknown> | undefined): boolean {
	const anthropic = options?.anthropic;
	return (
		isRecord(anthropic) &&
		(typeof anthropic.signature === 'string' || typeof anthropic.redactedData === 'string')
	);
}

/**
 * Drop Anthropic signed thinking from the assistant messages before `endIndex`.
 * Anthropic binds a signature to the content before it, so once memory masking
 * has removed that content the block can only be rejected.
 */
export function withoutSignedReasoningBefore(
	messages: ModelMessage[],
	endIndex: number,
): ModelMessage[] {
	return messages.flatMap((message, index) => {
		if (index >= endIndex || message.role !== 'assistant' || typeof message.content === 'string')
			return [message];
		const content = message.content.filter(
			(part) => part.type !== 'reasoning' || !hasAnthropicSignature(part.providerOptions),
		);
		if (content.length === message.content.length) return [message];
		return content.length > 0 ? [{ ...message, content }] : [];
	});
}

/** Drop the reasoning parts that replay signed or encrypted content from a prepared request. */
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
