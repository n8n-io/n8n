import type { ModelConfig } from '@n8n/agents';
import { N8N_ROUTER_CUSTOM_MODEL, type AgentJsonConfig } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

/** Carries a custom n8n Router preset to the gateway, which reads its tiers from it. */
export const N8N_ROUTER_PRESET_HEADER = 'x-n8n-router-preset';

/**
 * Add the agent's custom n8n Router preset to the model request as a header.
 * Only the main agent model can use a custom preset: other model slots
 * (sub-agents, memory, guardrails) have no preset of their own.
 */
export function withN8nRouterPreset(config: AgentJsonConfig, model: ModelConfig): ModelConfig {
	const preset = config.config?.n8nRouter;
	if (config.model !== N8N_ROUTER_CUSTOM_MODEL || !preset || !isModelConfigObject(model)) {
		return model;
	}
	const value = Buffer.from(
		JSON.stringify({ tiers: preset.tiers, useJudge: preset.useJudge === true }),
	).toString('base64url');
	const headers = 'headers' in model && isRecord(model.headers) ? model.headers : {};
	return { ...model, headers: { ...headers, [N8N_ROUTER_PRESET_HEADER]: value } };
}

/** The object form of a model config, not a model id or a built model instance. */
function isModelConfigObject(model: ModelConfig): model is { id: string; [k: string]: unknown } {
	const value: unknown = model;
	return isRecord(value) && typeof value.id === 'string';
}
