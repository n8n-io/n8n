import { getModelProviderQuirks, type AnthropicThinkingEffort } from '@n8n/agents';
import { isOpenAiCustomEndpoint } from '@n8n/ai-utilities/model-discovery';
import { isAzureFoundryAnthropicModel, splitModelId } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

import { resolveAgentThinking, type AgentThinking } from '../../src/agent/apply-agent-thinking';
import { resolveEvalModelUrl } from '../../src/utils/eval-agents';

/**
 * The OpenAI SDK drops the effort, without an error, for a model id that it does not know as a
 * reasoning model. This is its rule. The SDK does not export it, so the tests compare the two.
 */
function openAiSdkSendsEffort(model: string): boolean {
	if (/^o\d+(?:-|$)/.test(model)) return true;
	const gpt = /^gpt-(\d+)(\.\d+)?(?:-(.+))?$/.exec(model);
	if (!gpt || Number(gpt[1]) < 5) return false;
	// `gpt-5-chat-latest` cannot reason, but `gpt-5.1-chat-latest` can.
	return gpt[2] !== undefined || !gpt[3]?.startsWith('chat');
}

/** The top-level reasoning level, after the runtime and the SDK of the provider change it. */
function sentReasoningLevel(modelId: string, level: string): string | undefined {
	const { provider } = splitModelId(modelId);
	// The runtime drops it when the config does not name the served Claude model. Ours never does.
	if (isAzureFoundryAnthropicModel(modelId)) return undefined;
	// Gemini has no level above `high`. Gemini 2 gets a token budget that depends on the level.
	if (provider === 'google' || provider === 'google-vertex') {
		return level === 'xhigh' || level === 'max' ? 'high' : level;
	}
	return level;
}

/** The effort in the provider options that the runtime makes from the thinking config. */
function sentThinkingEffort(
	modelId: string,
	config: Extract<AgentThinking, { config: unknown }>['config'],
): string | undefined {
	const toProviderOptions = getModelProviderQuirks(modelId).thinkingToProviderOptions;
	// Each provider option object is under one namespace.
	const [options] = Object.values(toProviderOptions?.(config, modelId) ?? {});
	if (!options) return undefined;
	// Claude on Bedrock takes the effort inside `reasoningConfig`.
	const sent = isRecord(options.reasoningConfig)
		? options.reasoningConfig.maxReasoningEffort
		: (options.effort ?? options.reasoningEffort);
	return typeof sent === 'string' ? sent : undefined;
}

/**
 * The effort that the request of a judge uses: the setting that `applyAgentThinking` puts on the
 * agent, after the runtime and the SDK of the provider change or drop it. `undefined` when no
 * effort changes the request, for example for Grok 3, for GPT-4.1, or for a Claude model that
 * takes a fixed token budget.
 */
export function resolveSentEffort(
	modelId: string,
	effort: AnthropicThinkingEffort | undefined,
): string | undefined {
	const url = resolveEvalModelUrl(modelId);
	const settings = resolveAgentThinking({ id: modelId, url }, effort);
	if (!settings) return undefined;
	if ('reasoning' in settings) return sentReasoningLevel(modelId, settings.reasoning);

	// The runtime makes the SDK send the effort to a custom endpoint, whatever the model id.
	const { provider, model } = splitModelId(modelId);
	const dropped =
		provider === 'openai' &&
		!(url !== undefined && isOpenAiCustomEndpoint(url)) &&
		!openAiSdkSendsEffort(model);
	return dropped ? undefined : sentThinkingEffort(modelId, settings.config);
}
