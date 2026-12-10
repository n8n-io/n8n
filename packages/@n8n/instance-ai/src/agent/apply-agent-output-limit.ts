import { usesAnthropicSdkOutputLimit, type Agent, type ModelConfig } from '@n8n/agents';

/**
 * Output token limit for a main model that the Anthropic SDK does not know, for
 * example a gateway alias. The SDK gives such a model 4096 tokens, which one
 * large tool call can exhaust. Claude on Bedrock gets it too: without a limit
 * the Bedrock SDK sends a fixed thinking budget plus 4096 tokens, or no limit.
 * A higher default would make a model with a 32K limit reject every request.
 */
export const UNKNOWN_ANTHROPIC_MODEL_MAX_OUTPUT_TOKENS = 32_000;

/**
 * Sets the output token limit on an agent that runs the main model: the
 * operator's limit, else the default for an unknown Anthropic model or Claude
 * on Bedrock. Any other model keeps its own limit.
 */
export function applyAgentOutputLimit(
	agent: Agent,
	modelId: ModelConfig,
	maxOutputTokens: number | undefined,
): void {
	const limit =
		maxOutputTokens !== undefined && maxOutputTokens > 0
			? maxOutputTokens
			: usesAnthropicSdkOutputLimit(modelId)
				? UNKNOWN_ANTHROPIC_MODEL_MAX_OUTPUT_TOKENS
				: undefined;
	if (limit !== undefined) agent.maxOutputTokens(limit);
}
