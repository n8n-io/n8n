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
	])('sets $name', ({ model, configured, limit }) => {
		const agent = { maxOutputTokens: vi.fn() };

		applyAgentOutputLimit(agent as unknown as Agent, model, configured);

		expect(agent.maxOutputTokens).toHaveBeenCalledWith({
			limit,
			envVarName: 'N8N_INSTANCE_AI_MAX_OUTPUT_TOKENS',
		});
	});

	it.each(['anthropic/claude-opus-5-5', 'openai/my-gateway-alias', 'custom/my-gateway-alias'])(
		'sets no limit for %s without an operator limit',
		(model) => {
			const agent = { maxOutputTokens: vi.fn() };

			applyAgentOutputLimit(agent as unknown as Agent, model, 0);

			expect(agent.maxOutputTokens).not.toHaveBeenCalled();
		},
	);

	it('leaves a model that the runtime has its own default for unchanged', () => {
		const agent = { maxOutputTokens: vi.fn() };

		applyAgentOutputLimit(agent as unknown as Agent, 'anthropic/kimi-k3', 0);

		expect(agent.maxOutputTokens).not.toHaveBeenCalled();
	});
});
