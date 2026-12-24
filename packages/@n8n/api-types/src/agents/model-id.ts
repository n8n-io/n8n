import { CHAT_MODEL_NODE_PROVIDER } from './model-providers';

/** Provider prefix from a "provider/model" id (e.g. "anthropic/claude-…" → "anthropic"). */
export function getProviderPrefix(modelId: string): string {
	return splitModelId(modelId).provider;
}

/**
 * Split a model id into its provider prefix and model name. Guards degenerate
 * ids that an unvalidated persisted config may contain: an id with no prefix
 * (`claude-...`) or an empty model segment (`anthropic/`, `/`) keeps the raw id
 * as the model name with an empty provider, so callers never render a blank
 * model label. Multi-slash ids keep everything after the first slash as the
 * model name (`openrouter/amazon/x` -> `{ provider: 'openrouter', model: 'amazon/x' }`).
 */
export function splitModelId(modelId: string): { provider: string; model: string } {
	const slashIdx = modelId.indexOf('/');
	const model = modelId.slice(slashIdx + 1);
	if (slashIdx === -1 || model === '') return { provider: '', model: modelId };
	return { provider: modelId.slice(0, slashIdx), model };
}

/**
 * Whether a model id has the `provider/model` form that an agent config stores, for example
 * `anthropic/claude-sonnet-5-5`, `openrouter/amazon/nova-micro-v1` or `community/Llama 3 70B`.
 */
export function isAgentModelString(modelId: string): boolean {
	const { provider, model } = splitModelId(modelId);
	if (!/^[a-z0-9-]+$/i.test(provider)) return false;
	// The provider of an installed chat model node makes the ids, and the node sends them in the
	// request body.
	if (provider === CHAT_MODEL_NODE_PROVIDER) return model !== '' && model.trim() === model;
	// Some provider SDKs put the model id into the request path.
	return model
		.split('/')
		.every((segment) => /^[a-z0-9._:@-]+$/i.test(segment) && segment !== '.' && segment !== '..');
}
