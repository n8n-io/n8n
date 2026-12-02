import { isRecord } from '@n8n/utils/is-record';

import type { ModelConfig } from '../../types/sdk/agent';

/** Sets the tier of an n8n Router request, so the gateway skips its assessment. */
export const N8N_ROUTER_TIER_HEADER = 'x-n8n-router-tier';

/** The object form of a model config, not a model id or a built model instance. */
function isModelConfigObject(model: ModelConfig): model is { id: string; [k: string]: unknown } {
	const value: unknown = model;
	return isRecord(value) && typeof value.id === 'string';
}

/**
 * A runtime side call on the n8n Router, such as a thread title, carries the
 * user's ask but not its work. Mark it as a simple task, so the router takes
 * the simple model of the preset instead of rating the ask. Other models stay
 * unchanged.
 */
export function asN8nRouterSideCall(model: ModelConfig): ModelConfig {
	if (!isModelConfigObject(model) || !model.id.startsWith('n8n-router/')) return model;
	const headers = 'headers' in model && isRecord(model.headers) ? model.headers : {};
	return { ...model, headers: { ...headers, [N8N_ROUTER_TIER_HEADER]: 'simple' } };
}
