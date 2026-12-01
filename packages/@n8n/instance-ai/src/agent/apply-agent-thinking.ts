import type { Agent, AnthropicThinkingEffort, ModelConfig } from '@n8n/agents';
import { isOpenAiCustomEndpoint } from '@n8n/ai-utilities/model-discovery';
import { isGoogleVertexAnthropicModel, PROVIDER_CAPABILITIES, splitModelId } from '@n8n/api-types';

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

function isGeminiModel(provider: string | undefined, resolvedModelId: string): boolean {
	if (provider === 'google') return true;
	return provider === 'google-vertex' && splitModelId(resolvedModelId).model.startsWith('gemini-');
}

function applyAnthropicThinking(
	agent: Agent,
	provider: 'anthropic' | 'google-vertex-anthropic',
	effort?: AnthropicThinkingEffort,
): void {
	agent.thinking(provider, {
		mode: 'adaptive',
		effort: effort ?? getConfiguredEffort() ?? 'medium',
	});
}

/** An explicit effort wins over the env override and the OpenAI per-model default. */
export function applyAgentThinking(
	agent: Agent,
	modelId: ModelConfig,
	effort?: AnthropicThinkingEffort,
): void {
	const provider = resolveModelProvider(modelId);
	const resolvedModelId = resolveModelIdString(modelId) ?? '';

	if (provider === 'openrouter') {
		const reasoningEffort = effort ?? getConfiguredEffort();
		if (reasoningEffort !== undefined) agent.reasoning(reasoningEffort);
		return;
	}

	if (isGeminiModel(provider, resolvedModelId)) {
		const reasoningEffort =
			effort ?? parseReasoningEffort(process.env.N8N_INSTANCE_AI_REASONING_EFFORT);
		if (reasoningEffort !== undefined) agent.reasoning(reasoningEffort);
		return;
	}

	if (isGoogleVertexAnthropicModel(resolvedModelId)) {
		applyAnthropicThinking(agent, 'google-vertex-anthropic', effort);
		return;
	}

	if (!provider || !PROVIDER_CAPABILITIES[provider]?.thinking) return;

	if (provider === 'custom') {
		// No blanket default: env override → known-model map → omit.
		const { reasoningEffort } = resolveCustomModelExperimentDefaultsFromEnv(resolvedModelId);
		const replayReasoning = parseReplayReasoning(process.env.N8N_INSTANCE_AI_REPLAY_REASONING);
		if (reasoningEffort !== undefined || replayReasoning !== undefined) {
			agent.thinking('custom', {
				...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
				...(replayReasoning !== undefined ? { replayReasoning } : {}),
			});
		}
		return;
	}

	if (provider === 'moonshotai') {
		const { reasoningEffort } = resolveCustomModelExperimentDefaultsFromEnv(resolvedModelId);

		if (reasoningEffort !== undefined) {
			agent.thinking('moonshotai', { reasoningEffort });
		}
		return;
	}

	if (provider === 'openai') {
		// A custom base URL can be a gateway to any model, so it gets no default effort.
		if (effort === undefined && hasCustomOpenAiUrl(modelId)) return;
		agent.thinking('openai', {
			reasoningEffort: effort ?? (isGpt56OrNewerModel(modelId) ? 'medium' : 'high'),
		});
		return;
	}

	if (provider === 'anthropic' || provider === 'google-vertex-anthropic') {
		applyAnthropicThinking(agent, provider, effort);
		return;
	}

	if (provider === 'xai') {
		if (isGrok45Model(modelId)) {
			agent.thinking('xai', { reasoningEffort: 'medium' });
		}
	}
}
