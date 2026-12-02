import type { ModelConfig } from '../../types/sdk/agent';
import { modelConfigToId, withModelConfigHeaders } from '../../utils/model';

/** Sets the tier of an n8n Router request, so the gateway skips its assessment. */
export const N8N_ROUTER_TIER_HEADER = 'x-n8n-router-tier';

/**
 * A runtime side call on the n8n Router, such as a thread title, carries the
 * user's ask but not its work. Mark it as a simple task, so the router takes
 * the simple model of the preset instead of rating the ask. Other models stay
 * unchanged.
 */
export function asN8nRouterSideCall(model: ModelConfig): ModelConfig {
	if (!modelConfigToId(model)?.startsWith('n8n-router/')) return model;
	return withModelConfigHeaders(model, { [N8N_ROUTER_TIER_HEADER]: 'simple' });
}
