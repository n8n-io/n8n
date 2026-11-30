import type {
	Agent,
	AnthropicThinkingEffort,
	GoogleThinkingConfig,
	ModelConfig,
} from '@n8n/agents';
import { isGoogleVertexAnthropicModel, PROVIDER_CAPABILITIES } from '@n8n/api-types';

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

const ANTHROPIC_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
type AnthropicEffort = (typeof ANTHROPIC_EFFORTS)[number];

const GOOGLE_THINKING_LEVELS = ['minimal', 'low', 'medium', 'high'] as const;
type GoogleThinkingLevel = NonNullable<GoogleThinkingConfig['thinkingLevel']>;

function getConfiguredEffort(): AnthropicEffort | undefined {
	const effort = parseReasoningEffort(process.env.N8N_INSTANCE_AI_REASONING_EFFORT);
	return ANTHROPIC_EFFORTS.find((supported) => supported === effort);
}

function getConfiguredGoogleThinkingLevel(
	effort?: AnthropicThinkingEffort,
): GoogleThinkingLevel | undefined {
	const value = effort ?? parseReasoningEffort(process.env.N8N_INSTANCE_AI_REASONING_EFFORT);
	return GOOGLE_THINKING_LEVELS.find((supported) => supported === value);
}

/** An explicit effort wins over the env override and the OpenAI per-model default. */
export function applyAgentThinking(
	agent: Agent,
	modelId: ModelConfig,
	effort?: AnthropicThinkingEffort,
): void {
	const provider = resolveModelProvider(modelId);

	if (provider === 'openrouter') {
		const reasoningEffort = effort ?? getConfiguredEffort();
		if (reasoningEffort !== undefined) agent.reasoning(reasoningEffort);
		return;
	}

	if (provider === 'google') {
		const thinkingLevel = getConfiguredGoogleThinkingLevel(effort);
		if (thinkingLevel !== undefined) {
			agent.thinking('google', { thinkingLevel });
		}
		return;
	}

	if (provider === 'google-vertex') {
		const resolvedModelId = resolveModelIdString(modelId) ?? '';
		if (isGoogleVertexAnthropicModel(resolvedModelId)) {
			agent.thinking('google-vertex-anthropic', {
				mode: 'adaptive',
				effort: effort ?? getConfiguredEffort() ?? 'medium',
			});
			return;
		}
		const modelName = resolvedModelId.slice('google-vertex/'.length);
		if (modelName.startsWith('gemini-')) {
			const thinkingLevel = getConfiguredGoogleThinkingLevel(effort);
			if (thinkingLevel !== undefined) {
				agent.thinking('google', { thinkingLevel });
			}
		}
		return;
	}

	if (!provider || !PROVIDER_CAPABILITIES[provider]?.thinking) return;

	if (provider === 'custom') {
		// No blanket default: env override → known-model map → omit.
		const resolvedModelId = resolveModelIdString(modelId) ?? '';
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
		const resolvedModelId = resolveModelIdString(modelId) ?? '';
		const { reasoningEffort } = resolveCustomModelExperimentDefaultsFromEnv(resolvedModelId);

		if (reasoningEffort !== undefined) {
			agent.thinking('moonshotai', { reasoningEffort });
		}
		return;
	}

	if (provider === 'openai') {
		agent.thinking('openai', {
			reasoningEffort: effort ?? (isGpt56OrNewerModel(modelId) ? 'medium' : 'high'),
		});
		return;
	}

	if (provider === 'anthropic' || provider === 'google-vertex-anthropic') {
		agent.thinking(provider, {
			mode: 'adaptive',
			effort: effort ?? getConfiguredEffort() ?? 'medium',
		});
		return;
	}

	if (provider === 'xai') {
		if (isGrok45Model(modelId)) {
			agent.thinking('xai', { reasoningEffort: 'medium' });
		}
	}
}
