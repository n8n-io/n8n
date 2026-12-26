import type { Agent } from '@n8n/agents';

import {
	applyAgentOutputLimit,
	UNKNOWN_ANTHROPIC_MODEL_MAX_OUTPUT_TOKENS,
} from '../apply-agent-output-limit';

describe('applyAgentOutputLimit', () => {
	const alias = { id: 'anthropic/my-gateway-alias', url: 'https://gateway.test/v1' };

	it.each([
		{ name: "the operator's limit", model: alias, configured: 64_000, limit: 64_000 },
		{
			name: 'the default for an Anthropic model id that the SDK does not know',
			model: alias,
			configured: 0,
			limit: UNKNOWN_ANTHROPIC_MODEL_MAX_OUTPUT_TOKENS,
		},
		{
			name: "the operator's limit for a known model id",
			model: 'anthropic/claude-opus-5-5',
			configured: 64_000,
			limit: 64_000,
		},
		{
			name: 'the default for Claude on Bedrock',
			model: {
				id: 'aws-bedrock/us.anthropic.claude-sonnet-4-5-20250929-v1:0',
				region: 'us-east-1',
			},
			configured: 0,
			limit: UNKNOWN_ANTHROPIC_MODEL_MAX_OUTPUT_TOKENS,
		},
		{
			name: 'the default for a Claude deployment on Foundry with a name that is not a model id',
			model: 'azure-openai/anthropic/opus-prod',
			configured: 0,
			limit: UNKNOWN_ANTHROPIC_MODEL_MAX_OUTPUT_TOKENS,
		},
	])('sets $name', ({ model, configured, limit }) => {
		const agent = { maxOutputTokens: vi.fn() };

		applyAgentOutputLimit(agent as unknown as Agent, model, configured);

		expect(agent.maxOutputTokens).toHaveBeenCalledWith(limit);
	});

	it.each([
		'anthropic/claude-opus-5-5',
		'openai/my-gateway-alias',
		'custom/my-gateway-alias',
		'aws-bedrock/amazon.nova-pro-v1:0',
		'azure-openai/anthropic/claude-opus-5-5',
		'azure-openai/gpt-6-luna',
	])('sets no limit for %s without an operator limit', (model) => {
		const agent = { maxOutputTokens: vi.fn() };

		applyAgentOutputLimit(agent as unknown as Agent, model, 0);

		expect(agent.maxOutputTokens).not.toHaveBeenCalled();
	});

	it('leaves a model that the runtime has its own default for unchanged', () => {
		const agent = { maxOutputTokens: vi.fn() };

		applyAgentOutputLimit(agent as unknown as Agent, 'anthropic/kimi-k3', 0);

		expect(agent.maxOutputTokens).not.toHaveBeenCalled();
	});
});
