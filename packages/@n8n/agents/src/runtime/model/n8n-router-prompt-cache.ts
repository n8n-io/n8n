import type * as AiSdk from 'ai';

import {
	hasAnthropicCacheControl,
	MAX_ANTHROPIC_CACHE_BREAKPOINTS,
	mergeProviderOptions,
} from './prompt-cache';

type RoutedModel = Extract<
	Parameters<typeof AiSdk.wrapLanguageModel>[0]['model'],
	{ specificationVersion: 'v4' }
>;
type CallOptions = Parameters<RoutedModel['doGenerate']>[0];

/** Credential type of the one provider that caches a prompt only where a marker says so. */
const ANTHROPIC_CREDENTIAL_TYPE = 'anthropicApi';

/** The marker, with the TTL that agents on a Claude model get by default. */
const CACHE_MARKER = { anthropic: { cacheControl: { type: 'ephemeral', ttl: '1h' } } };

function countCacheMarkers(callOptions: CallOptions): number {
	let count = 0;
	for (const tool of callOptions.tools ?? []) {
		if ('providerOptions' in tool && hasAnthropicCacheControl(tool.providerOptions)) count++;
	}
	for (const message of callOptions.prompt) {
		if (hasAnthropicCacheControl(message.providerOptions)) count++;
		if (typeof message.content === 'string') continue;
		for (const part of message.content) {
			if (hasAnthropicCacheControl(part.providerOptions)) count++;
		}
	}
	return count;
}

/**
 * Mark a model call for Anthropic's prompt cache, as the agent runtime does for
 * an agent on a Claude model. The runtime cannot do it for the n8n Router: it
 * marks by the agent's model id, and the router's model is only known at the
 * call.
 *
 * The marker on the instructions caches the tools and the instructions, which
 * are the same in every call. The marker on the last message caches the
 * conversation up to this call, so the next call of a tool loop reads it.
 * Markers that the call already has stay, and Anthropic's limit is kept.
 */
export function withPromptCacheMarkers(
	credentialType: string,
	callOptions: CallOptions,
): CallOptions {
	if (credentialType !== ANTHROPIC_CREDENTIAL_TYPE || callOptions.prompt.length === 0) {
		return callOptions;
	}

	let used = countCacheMarkers(callOptions);
	const prompt = [...callOptions.prompt];
	const mark = (index: number) => {
		const message = prompt[index];
		if (used >= MAX_ANTHROPIC_CACHE_BREAKPOINTS) return;
		if (hasAnthropicCacheControl(message.providerOptions)) return;
		prompt[index] = {
			...message,
			providerOptions: mergeProviderOptions(message.providerOptions, CACHE_MARKER),
		};
		used++;
	};

	const lastSystem = prompt.map((message) => message.role).lastIndexOf('system');
	if (lastSystem >= 0) mark(lastSystem);
	if (prompt.length - 1 !== lastSystem) mark(prompt.length - 1);

	return { ...callOptions, prompt };
}
