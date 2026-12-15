import { errorChain } from '@n8n/utils/errors/error-chain';
import { isRecord } from '@n8n/utils/is-record';
import type { ModelMessage } from 'ai';

import { isLlmMessage } from '../../sdk/message';
import type { AgentDbMessage } from '../../types/sdk/message';
import { PROVIDER_QUIRKS } from './provider-quirks';

/** The replay keys of every provider that declares some, read from `PROVIDER_QUIRKS`. */
function replayKeysByProvider(): Array<[string, string[]]> {
	return Object.entries(PROVIDER_QUIRKS).flatMap(([provider, quirks]) =>
		quirks?.reasoningReplayKeys
			? [[provider, quirks.reasoningReplayKeys] as [string, string[]]]
			: [],
	);
}

/** An item id alone carries no encrypted content, so it does not mark a block as rejectable. */
const ID_ONLY_KEYS = ['itemId'];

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

function hasEncryptedReasoning(
	options: Record<string, unknown> | undefined,
	onlyProvider?: string,
): boolean {
	return replayKeysByProvider().some(([provider, keys]) => {
		if (onlyProvider !== undefined && provider !== onlyProvider) return false;
		const namespace = options?.[provider];
		return (
			isRecord(namespace) &&
			keys.some((key) => !ID_ONLY_KEYS.includes(key) && typeof namespace[key] === 'string')
		);
	});
}

function withoutReplayKeys<T extends Record<string, unknown>>(
	options: T | undefined,
	onlyProvider?: string,
): T | undefined {
	if (!options) return options;
	const result: Record<string, unknown> = { ...options };
	for (const [provider, keys] of replayKeysByProvider()) {
		if (onlyProvider !== undefined && provider !== onlyProvider) continue;
		const namespace = options[provider];
		if (!isRecord(namespace)) continue;
		result[provider] = Object.fromEntries(
			Object.entries(namespace).filter(([key]) => !keys.includes(key)),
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

/**
 * A copy of the message without the Anthropic signature data on its reasoning
 * blocks, so the next request does not replay them. Anthropic binds a signature
 * to the content before it; once memory masking has removed that content the
 * block can only be rejected. The stored message is not changed.
 */
export function withoutAnthropicSignatures(message: AgentDbMessage): AgentDbMessage {
	if (!isLlmMessage(message) || message.role !== 'assistant') return message;
	let changed = false;
	const content = message.content.map((block) => {
		if (
			block.type !== 'reasoning' ||
			(!hasEncryptedReasoning(block.providerMetadata, 'anthropic') &&
				!hasEncryptedReasoning(block.providerOptions, 'anthropic'))
		)
			return block;
		changed = true;
		return {
			...block,
			providerMetadata: withoutReplayKeys(block.providerMetadata, 'anthropic'),
			providerOptions: withoutReplayKeys(block.providerOptions, 'anthropic'),
		};
	});
	return changed ? { ...message, content } : message;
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
