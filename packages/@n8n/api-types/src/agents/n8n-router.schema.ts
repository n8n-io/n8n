import { z } from 'zod';

/** Agent model provider id of the n8n Router. */
export const N8N_ROUTER_PROVIDER = 'n8n-router';

/** Built-in presets: the model id is `n8n-router/<preset>` and needs no other config. */
export const N8N_ROUTER_BUILTIN_PRESETS = ['cost', 'balanced', 'quality'] as const;

/** Model id of a custom preset. Its tiers come from `config.n8nRouter`. */
export const N8N_ROUTER_CUSTOM_MODEL = `${N8N_ROUTER_PROVIDER}/custom`;

/** Task complexity tiers of a preset, lowest first. */
export const N8N_ROUTER_TIERS = ['simple', 'moderate', 'complex'] as const;
export type N8nRouterTier = (typeof N8N_ROUTER_TIERS)[number];

/**
 * Providers a custom preset can route to. OpenAI only for now: the router
 * receives the Responses API, and other providers need a translation from it.
 */
export const N8N_ROUTER_TARGET_PROVIDERS = ['openai'] as const;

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
