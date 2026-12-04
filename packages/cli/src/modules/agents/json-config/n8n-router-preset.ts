import { withModelConfigHeaders, type ModelConfig } from '@n8n/agents';
import {
	getN8nRouterTargetCredentialType,
	N8N_ROUTER_CUSTOM_MODEL,
	N8N_ROUTER_TIERS,
	type AgentJsonConfig,
} from '@n8n/api-types';

/** Carries a custom n8n Router preset to the gateway, which reads its tiers from it. */
export const N8N_ROUTER_PRESET_HEADER = 'x-n8n-router-preset';
/** Turns the judge off for a built-in preset, with the value `off`. */
export const N8N_ROUTER_JUDGE_HEADER = 'x-n8n-router-judge';

const N8N_ROUTER_MODEL_PREFIX = 'n8n-router/';

/**
 * Add the agent's n8n Router settings to the model request as headers: the
 * tiers of a custom preset, or the judge switch of a built-in one. Only the
 * main agent model has these settings: other model slots (sub-agents, memory,
 * guardrails) have none of their own.
 */
export function withN8nRouterPreset(config: AgentJsonConfig, model: ModelConfig): ModelConfig {
	if (!config.model.startsWith(N8N_ROUTER_MODEL_PREFIX)) return model;
	if (config.model !== N8N_ROUTER_CUSTOM_MODEL) {
		// A custom preset carries its own judge choice, below.
		return config.config?.n8nRouterJudge === false
			? withModelConfigHeaders(model, { [N8N_ROUTER_JUDGE_HEADER]: 'off' })
			: model;
	}
	const preset = config.config?.n8nRouter;
	if (!preset) return model;
	// The gateway knows a provider by its credential type, not by n8n's provider id.
	const tiers = Object.fromEntries(
		N8N_ROUTER_TIERS.map((tier) => [
			tier,
			{
				credentialType: getN8nRouterTargetCredentialType(preset.tiers[tier].provider),
				model: preset.tiers[tier].model,
			},
		]),
	);
	const value = Buffer.from(
		JSON.stringify({
			tiers,
			useJudge: preset.useJudge === true,
			fallback: preset.fallback === true,
		}),
	).toString('base64url');
	return withModelConfigHeaders(model, { [N8N_ROUTER_PRESET_HEADER]: value });
}
