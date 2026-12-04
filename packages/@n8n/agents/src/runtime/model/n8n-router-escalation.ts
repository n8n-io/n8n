import type * as AiSdk from 'ai';

type RoutedModel = Extract<
	Parameters<typeof AiSdk.wrapLanguageModel>[0]['model'],
	{ specificationVersion: 'v4' }
>;
type Prompt = Parameters<RoutedModel['doGenerate']>[0]['prompt'];

/** Task complexity tiers of the n8n Router, lowest first. */
const TIERS = ['simple', 'moderate', 'complex'] as const;
export type N8nRouterTier = (typeof TIERS)[number];

/** A turn that needs more model calls than this on one tier is struggling. */
export const MAX_MODEL_CALLS_PER_TIER = 6;
/** One failed tool call is often the fault of the tool. Two in a turn point at the model. */
export const TOOL_ERRORS_PER_TIER = 2;

export function isN8nRouterTier(value: unknown): value is N8nRouterTier {
	return TIERS.some((tier) => tier === value);
}

/** The tier above `tier`, or undefined at the top. */
export function nextTier(tier: N8nRouterTier): N8nRouterTier | undefined {
	return TIERS[TIERS.indexOf(tier) + 1];
}

/** The number of tool calls that failed since the latest user message. */
export function countToolErrorsThisTurn(prompt: Prompt): number {
	let errors = 0;
	for (let i = prompt.length - 1; i >= 0; i--) {
		const message = prompt[i];
		if (message.role === 'user') break;
		if (typeof message.content === 'string') continue;
		for (const part of message.content) {
			if (
				part.type === 'tool-result' &&
				(part.output.type === 'error-text' || part.output.type === 'error-json')
			) {
				errors++;
			}
		}
	}
	return errors;
}
