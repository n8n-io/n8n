import type {
	Agent,
	AnthropicThinkingEffort,
	ModelConfig,
	Provider,
	ReasoningLevel,
	ThinkingConfig,
} from '@n8n/agents';
import { isOpenAiCustomEndpoint } from '@n8n/ai-utilities/model-discovery';
import {
	getGoogleVertexUnderlyingProvider,
	isAzureFoundryAnthropicModel,
	isGoogleVertexAnthropicModel,
	resolveModelCapabilities,
	splitModelId,
} from '@n8n/api-types';

import { resolveModelIdString, resolveModelProvider } from './model-config-identity';
import {
	parseReasoningEffort,
	parseReplayReasoning,
	resolveCustomModelExperimentDefaultsFromEnv,
} from '../utils/custom-model-defaults';

/** Grok 4.5 via xAI (`xai/grok-4.5`). */
function isGrok45Model(modelId: ModelConfig): boolean {
	const id = resolveModelIdString(modelId)?.toLowerCase() ?? '';
	return id.includes('grok-4.5');
}

/**
 * GPT-5.6 or newer via OpenAI (`openai/gpt-5.6-sol`, `openai/gpt-6.1-sol`, `openai/gpt-6-astra`).
 * GPT-5.5 and older give poor results on `medium` effort, so they keep `high`.
 */
function isGpt56OrNewerModel(modelId: ModelConfig): boolean {
	const id = resolveModelIdString(modelId)?.toLowerCase() ?? '';
	const match = /gpt-(\d+)(?:\.(\d+))?/.exec(id);
	if (!match) return false;

	const major = Number(match[1]);
	const minor = Number(match[2] ?? 0);
	return major > 5 || (major === 5 && minor >= 6);
}

/** Whether an endpoint config points at a base URL that is not OpenAI's own API. */
function hasCustomOpenAiUrl(modelId: ModelConfig): boolean {
	if (typeof modelId !== 'object' || !('url' in modelId)) return false;
	const { url } = modelId;
	return typeof url === 'string' && url !== '' && isOpenAiCustomEndpoint(url);
}

const ANTHROPIC_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
type AnthropicEffort = (typeof ANTHROPIC_EFFORTS)[number];

function getConfiguredEffort(): AnthropicEffort | undefined {
	const effort = parseReasoningEffort(process.env.N8N_INSTANCE_AI_REASONING_EFFORT);
	return ANTHROPIC_EFFORTS.find((supported) => supported === effort);
}

/** The one setting that {@link applyAgentThinking} puts on an agent. */
export type AgentThinking =
	| { reasoning: ReasoningLevel }
	| { provider: Provider; config: ThinkingConfig };

/** An explicit effort wins over the env override and the OpenAI per-model default. */
export function resolveAgentThinking(
	modelId: ModelConfig,
	effort?: AnthropicThinkingEffort,
): AgentThinking | undefined {
	const provider = resolveModelProvider(modelId);
	const resolvedModelId = resolveModelIdString(modelId) ?? '';

	if (provider === 'openrouter') {
		const reasoningEffort = effort ?? getConfiguredEffort();
		return reasoningEffort !== undefined ? { reasoning: reasoningEffort } : undefined;
	}

	// A Foundry deployment name does not say what the model can do, so only a Claude deployment
	// gets a default effort. The runtime drops it when it does not know the served Claude model.
	// Any other deployment gets only the effort that the operator set: an effort from a helper
	// agent would fail on a model that cannot reason.
	if (provider === 'azure-openai') {
		const reasoningEffort = isAzureFoundryAnthropicModel(resolvedModelId)
			? (effort ?? getConfiguredEffort() ?? 'medium')
			: parseReasoningEffort(process.env.N8N_INSTANCE_AI_REASONING_EFFORT);
		return reasoningEffort !== undefined ? { reasoning: reasoningEffort } : undefined;
	}

	const capabilities = resolveModelCapabilities(resolvedModelId || provider);
	if (!provider || !capabilities.thinking) return;

	if (
		provider === 'google' ||
		(provider === 'google-vertex' &&
			getGoogleVertexUnderlyingProvider(splitModelId(resolvedModelId).model) === 'google')
	) {
		const reasoningEffort =
			effort ?? parseReasoningEffort(process.env.N8N_INSTANCE_AI_REASONING_EFFORT);
		return reasoningEffort !== undefined ? { reasoning: reasoningEffort } : undefined;
	}

	if (provider === 'custom') {
		// No blanket default: env override → known-model map → omit.
		const { reasoningEffort } = resolveCustomModelExperimentDefaultsFromEnv(resolvedModelId);
		const replayReasoning = parseReplayReasoning(process.env.N8N_INSTANCE_AI_REPLAY_REASONING);
		if (reasoningEffort === undefined && replayReasoning === undefined) return;
		return {
			provider: 'custom',
			config: {
				...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
				...(replayReasoning !== undefined ? { replayReasoning } : {}),
			},
		};
	}

	if (provider === 'moonshotai') {
		const { reasoningEffort } = resolveCustomModelExperimentDefaultsFromEnv(resolvedModelId);

		if (reasoningEffort === undefined) return;
		return { provider: 'moonshotai', config: { reasoningEffort } };
	}

	if (provider === 'openai') {
		// A custom base URL can be a gateway to any model, so it gets no default effort.
		if (effort === undefined && hasCustomOpenAiUrl(modelId)) return;
		return {
			provider: 'openai',
			config: { reasoningEffort: effort ?? (isGpt56OrNewerModel(modelId) ? 'medium' : 'high') },
		};
	}

	// The capability check above lets only Claude through on Bedrock.
	if (
		provider === 'anthropic' ||
		provider === 'aws-bedrock' ||
		provider === 'google-vertex-anthropic' ||
		isGoogleVertexAnthropicModel(resolvedModelId)
	) {
		const claudeProvider =
			provider === 'anthropic' || provider === 'aws-bedrock' ? provider : 'google-vertex-anthropic';
		return {
			provider: claudeProvider,
			config: { mode: 'adaptive', effort: effort ?? getConfiguredEffort() ?? 'medium' },
		};
	}

	if (provider === 'xai' && isGrok45Model(modelId)) {
		return { provider: 'xai', config: { reasoningEffort: 'medium' } };
	}
	return;
}

export function applyAgentThinking(
	agent: Agent,
	modelId: ModelConfig,
	effort?: AnthropicThinkingEffort,
): void {
	const settings = resolveAgentThinking(modelId, effort);
	if (!settings) return;
	if ('reasoning' in settings) agent.reasoning(settings.reasoning);
	else agent.thinking(settings.provider, settings.config);
}
