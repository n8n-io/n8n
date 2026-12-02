import { withModelConfigHeaders, type ModelConfig } from '@n8n/agents';
import { N8N_ROUTER_CUSTOM_MODEL, type AgentJsonConfig } from '@n8n/api-types';

/** Carries a custom n8n Router preset to the gateway, which reads its tiers from it. */
export const N8N_ROUTER_PRESET_HEADER = 'x-n8n-router-preset';

/**
 * Add the agent's custom n8n Router preset to the model request as a header.
 * Only the main agent model can use a custom preset: other model slots
 * (sub-agents, memory, guardrails) have no preset of their own.
 */
export function withN8nRouterPreset(config: AgentJsonConfig, model: ModelConfig): ModelConfig {
	const preset = config.config?.n8nRouter;
	if (config.model !== N8N_ROUTER_CUSTOM_MODEL || !preset) return model;
	const value = Buffer.from(
		JSON.stringify({ tiers: preset.tiers, useJudge: preset.useJudge === true }),
	).toString('base64url');
	return withModelConfigHeaders(model, { [N8N_ROUTER_PRESET_HEADER]: value });
}
