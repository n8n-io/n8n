export const MOONSHOTAI_KIMI_K3_PROVIDER = 'moonshotai' as const;
export const MOONSHOTAI_KIMI_K3_MODEL_NAME = 'kimi-k3' as const;
export const MOONSHOTAI_KIMI_K3_MODEL_ID =
	`${MOONSHOTAI_KIMI_K3_PROVIDER}/${MOONSHOTAI_KIMI_K3_MODEL_NAME}` as const;

/** Exact-match guard for proxy routing and billing model ids (no wildcards). */
export function isMoonshotaiKimiK3ModelId(modelId: string): boolean {
	return modelId === MOONSHOTAI_KIMI_K3_MODEL_ID;
}

/**
 * Known model experiment defaults (reasoning effort, structured output, etc.).
 * First case-insensitive substring match wins. This is broader than proxy routing,
 * which uses exact `isMoonshotaiKimiK3ModelId` for the Kimi trial cohort only.
 * A custom endpoint always gets these models on Chat Completions, so the backend
 * and the model dialog both read this list.
 */
const CUSTOM_MODEL_DEFAULTS = [
	{
		match: 'kimi-k3',
		reasoningEffort: 'low',
		supportsStructuredOutputs: true,
	},
	{
		match: 'glm-5.2',
		reasoningEffort: 'medium',
		supportsStructuredOutputs: true,
	},
	{
		match: 'deepseek',
		supportsStructuredOutputs: true,
	},
] as const;

export function findCustomModelDefaults(modelId: string) {
	return CUSTOM_MODEL_DEFAULTS.find((entry) =>
		modelId.toLowerCase().includes(entry.match.toLowerCase()),
	);
}

/** Whether the known-model map has defaults for this model id. Env overrides do not count. */
export function hasCustomModelDefaults(modelId: string): boolean {
	return findCustomModelDefaults(modelId) !== undefined;
}
