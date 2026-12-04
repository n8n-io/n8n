import { z } from 'zod';

import { AGENT_MODEL_PROVIDER_CREDENTIAL_TYPES, type AgentModelProvider } from './model-providers';

/** Model id of a custom n8n Router preset. Its tiers come from `config.n8nRouter`. */
export const N8N_ROUTER_CUSTOM_MODEL = 'n8n-router/custom';

/** Task complexity tiers of a preset, lowest first. */
export const N8N_ROUTER_TIERS = ['simple', 'moderate', 'complex'] as const;
export type N8nRouterTier = (typeof N8N_ROUTER_TIERS)[number];

/**
 * Providers the n8n Router can route to: the chat model providers that Gateway
 * credits serve. The router only chooses the model; the call then goes to the
 * provider in its own API, so a target needs no translation. The gateway offers
 * the ones it has a key for.
 */
export const N8N_ROUTER_TARGET_PROVIDERS = [
	'openai',
	'anthropic',
	'google',
	'xai',
	'deepseek',
	'moonshotai',
	'alibaba',
	'minimax',
] as const satisfies readonly AgentModelProvider[];

export type N8nRouterTargetProvider = (typeof N8N_ROUTER_TARGET_PROVIDERS)[number];

/**
 * The built-in presets of the n8n Router: one for each of these providers. A
 * preset routes within its provider, and its model id is `n8n-router/<provider>`.
 * When a call fails, the router tries the same level of the other presets.
 */
export const N8N_ROUTER_PRESET_PROVIDERS = [
	'openai',
	'google',
	'anthropic',
] as const satisfies readonly N8nRouterTargetProvider[];

export type N8nRouterPresetProvider = (typeof N8N_ROUTER_PRESET_PROVIDERS)[number];

/**
 * The credential type that names a router target to the gateway. The gateway
 * and n8n name some providers differently, so they share the credential type.
 */
export function getN8nRouterTargetCredentialType(provider: N8nRouterTargetProvider): string {
	return AGENT_MODEL_PROVIDER_CREDENTIAL_TYPES[provider][0];
}

/** The router target that a credential type serves, if any. */
export function findN8nRouterTargetProvider(
	credentialType: string,
): N8nRouterTargetProvider | undefined {
	return N8N_ROUTER_TARGET_PROVIDERS.find(
		(provider) => getN8nRouterTargetCredentialType(provider) === credentialType,
	);
}

const N8nRouterTierEntrySchema = z.object({
	provider: z.enum(N8N_ROUTER_TARGET_PROVIDERS),
	model: z.string().trim().min(1),
});

export const N8nRouterCustomPresetSchema = z
	.object({
		label: z.string().trim().min(1).max(64),
		tiers: z.object({
			simple: N8nRouterTierEntrySchema,
			moderate: N8nRouterTierEntrySchema,
			complex: N8nRouterTierEntrySchema,
		}),
		useJudge: z.boolean().optional(),
		/** When a call fails, try the same level of the built-in presets. */
		fallback: z.boolean().optional(),
	})
	.describe(
		`Custom preset of the n8n Router: the model for each task complexity tier. Used only when the model is "${N8N_ROUTER_CUSTOM_MODEL}". Do not set unless the user explicitly asks.`,
	);

export type N8nRouterCustomPreset = z.infer<typeof N8nRouterCustomPresetSchema>;

/** An agent on the custom preset must carry the preset. */
export function checkN8nRouterPreset(
	config: { model?: string; config?: { n8nRouter?: N8nRouterCustomPreset } },
	ctx: z.RefinementCtx,
): void {
	if (config.model !== N8N_ROUTER_CUSTOM_MODEL || config.config?.n8nRouter) return;
	ctx.addIssue({
		code: z.ZodIssueCode.custom,
		path: ['config', 'n8nRouter'],
		message: 'A custom n8n Router preset needs a model for each tier',
	});
}
