/* eslint-disable import-x/order, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument */
import type { Mock } from 'vitest';

const mockAgentInstances: Array<{ thinking: Mock; reasoning: Mock }> = [];

vi.mock('@n8n/agents', () => ({
	Agent: vi.fn().mockImplementation(function Agent(this: (typeof mockAgentInstances)[number]) {
		this.thinking = vi.fn().mockReturnThis();
		this.reasoning = vi.fn().mockReturnThis();
		mockAgentInstances.push(this);
	}),
}));

import { Agent as AgentImport } from '@n8n/agents';

import { applyAgentThinking } from '../apply-agent-thinking';

const Agent = AgentImport as unknown as Mock;

describe('applyAgentThinking', () => {
	beforeEach(() => {
		mockAgentInstances.length = 0;
		vi.clearAllMocks();
		vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', undefined);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it('enables adaptive thinking with medium effort for Anthropic', () => {
		const agent = new Agent('test');
		applyAgentThinking(agent, 'anthropic/claude-opus-5');
		expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('anthropic', {
			mode: 'adaptive',
			effort: 'medium',
		});
	});

	it('enables adaptive thinking with medium effort for Google Vertex Anthropic', () => {
		const agent = new Agent('test');
		applyAgentThinking(agent, 'google-vertex-anthropic/claude-opus-4-8');
		expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('google-vertex-anthropic', {
			mode: 'adaptive',
			effort: 'medium',
		});
	});

	it.each([
		{ configured: 'high', effort: 'high' },
		{ configured: undefined, effort: 'medium' },
	])(
		'enables adaptive thinking with effort $effort for Claude on Bedrock',
		({ configured, effort }) => {
			vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', configured);
			const agent = new Agent('test');
			applyAgentThinking(agent, {
				id: 'aws-bedrock/eu.anthropic.claude-sonnet-4-6',
				region: 'eu-west-1',
			});
			expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('aws-bedrock', {
				mode: 'adaptive',
				effort,
			});
		},
	);

	it('skips thinking for a Bedrock model that is not Claude', () => {
		const agent = new Agent('test');
		applyAgentThinking(agent, 'aws-bedrock/amazon.nova-pro-v1:0');
		expect(mockAgentInstances[0]?.thinking).not.toHaveBeenCalled();
		expect(mockAgentInstances[0]?.reasoning).not.toHaveBeenCalled();
	});

	it('enables adaptive thinking with medium effort for dotted Anthropic provider IDs', () => {
		const agent = new Agent('test');
		applyAgentThinking(agent, 'anthropic.messages/claude-opus-4-8');
		expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('anthropic', {
			mode: 'adaptive',
			effort: 'medium',
		});
	});

	it('enables adaptive thinking with medium effort for AI SDK Anthropic model objects', () => {
		const agent = new Agent('test');
		applyAgentThinking(agent, {
			modelId: 'claude-opus-4-8',
			config: { provider: 'anthropic.messages' },
		} as unknown as Parameters<typeof applyAgentThinking>[1]);
		expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('anthropic', {
			mode: 'adaptive',
			effort: 'medium',
		});
	});

	it.each([
		'openai/gpt-5.6-sol',
		'openai/gpt-5.6-terra',
		'openai/gpt-5.6-luna',
		'openai/gpt-5.10',
		'openai/gpt-6-astra',
		'openai/gpt-6.1-sol',
		'openai/gpt-7',
	] as const)('enables medium OpenAI reasoning effort for %s', (modelId) => {
		const agent = new Agent('test');
		applyAgentThinking(agent, modelId);
		expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('openai', {
			reasoningEffort: 'medium',
		});
	});

	it.each([
		'openai/gpt-4.1',
		'openai/gpt-4o',
		'openai/gpt-5',
		'openai/gpt-5.5',
		'openai/o3',
	] as const)('enables high OpenAI reasoning effort for %s', (modelId) => {
		const agent = new Agent('test');
		applyAgentThinking(agent, modelId);
		expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('openai', {
			reasoningEffort: 'high',
		});
	});

	it.each([
		['a custom base URL', 'https://gateway.example.com/v1', undefined],
		['the official API', 'https://api.openai.com/v1', { reasoningEffort: 'medium' }],
		['no base URL', '', { reasoningEffort: 'medium' }],
	])('sends a default OpenAI reasoning effort only to the official API: %s', (_, url, expected) => {
		const agent = new Agent('test');
		applyAgentThinking(agent, { kind: 'endpoint', id: 'openai/gpt-6.1-terra', url } as never);
		if (expected) {
			expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('openai', expected);
		} else {
			expect(mockAgentInstances[0]?.thinking).not.toHaveBeenCalled();
		}
	});

	it('uses an explicit effort for OpenAI models', () => {
		const agent = new Agent('test');
		applyAgentThinking(agent, 'openai/gpt-6-luna', 'low');
		expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('openai', {
			reasoningEffort: 'low',
		});
	});

	it('enables mapped low reasoning effort for known custom Kimi K3 models', () => {
		const agent = new Agent('test');
		applyAgentThinking(agent, 'custom/Kimi-K3');
		expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('custom', {
			reasoningEffort: 'low',
		});
	});

	it('enables mapped low reasoning effort for proxied moonshotai/kimi-k3', () => {
		const agent = new Agent('test');
		applyAgentThinking(agent, 'moonshotai/kimi-k3');
		expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('moonshotai', {
			reasoningEffort: 'low',
		});
	});

	it('enables mapped low reasoning effort for moonshotai LanguageModel objects', () => {
		const agent = new Agent('test');
		applyAgentThinking(agent, {
			provider: 'moonshotai',
			modelId: 'kimi-k3',
		} as unknown as Parameters<typeof applyAgentThinking>[1]);
		expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('moonshotai', {
			reasoningEffort: 'low',
		});
	});

	it('enables mapped low reasoning effort for Databricks AI Gateway Kimi-K3', () => {
		const agent = new Agent('test');
		applyAgentThinking(agent, 'custom/workspace.default.kimi-k3');
		expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('custom', {
			reasoningEffort: 'low',
		});
	});

	it('skips thinking for unknown custom models without an env override', () => {
		const agent = new Agent('test');
		applyAgentThinking(agent, 'custom/unknown-model');
		expect(mockAgentInstances[0]?.thinking).not.toHaveBeenCalled();
	});

	it('asks for whole-conversation reasoning replay when N8N_INSTANCE_AI_REPLAY_REASONING is conversation', () => {
		const previous = process.env.N8N_INSTANCE_AI_REPLAY_REASONING;
		process.env.N8N_INSTANCE_AI_REPLAY_REASONING = 'conversation';
		try {
			applyAgentThinking(new Agent('test'), 'custom/unknown-model');
			expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('custom', {
				replayReasoning: 'conversation',
			});

			applyAgentThinking(new Agent('test'), 'custom/Kimi-K3');
			expect(mockAgentInstances[1]?.thinking).toHaveBeenCalledWith('custom', {
				reasoningEffort: 'low',
				replayReasoning: 'conversation',
			});
		} finally {
			if (previous === undefined) delete process.env.N8N_INSTANCE_AI_REPLAY_REASONING;
			else process.env.N8N_INSTANCE_AI_REPLAY_REASONING = previous;
		}
	});

	it('prefers N8N_INSTANCE_AI_REASONING_EFFORT over the known-model map', () => {
		const previous = process.env.N8N_INSTANCE_AI_REASONING_EFFORT;
		process.env.N8N_INSTANCE_AI_REASONING_EFFORT = 'high';
		try {
			const agent = new Agent('test');
			applyAgentThinking(agent, 'custom/Kimi-K3');
			expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('custom', {
				reasoningEffort: 'high',
			});
		} finally {
			if (previous === undefined) delete process.env.N8N_INSTANCE_AI_REASONING_EFFORT;
			else process.env.N8N_INSTANCE_AI_REASONING_EFFORT = previous;
		}
	});

	it.each([
		['low', 'low'],
		['max', 'max'],
		['minimal', 'medium'],
		['bogus', 'medium'],
	])('maps N8N_INSTANCE_AI_REASONING_EFFORT=%s to Anthropic effort %s', (value, expected) => {
		const previous = process.env.N8N_INSTANCE_AI_REASONING_EFFORT;
		process.env.N8N_INSTANCE_AI_REASONING_EFFORT = value;
		try {
			const agent = new Agent('test');
			applyAgentThinking(agent, 'anthropic/claude-sonnet-5-5');
			expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('anthropic', {
				mode: 'adaptive',
				effort: expected,
			});
		} finally {
			if (previous === undefined) delete process.env.N8N_INSTANCE_AI_REASONING_EFFORT;
			else process.env.N8N_INSTANCE_AI_REASONING_EFFORT = previous;
		}
	});

	it('prefers an explicit Anthropic effort over N8N_INSTANCE_AI_REASONING_EFFORT', () => {
		const previous = process.env.N8N_INSTANCE_AI_REASONING_EFFORT;
		process.env.N8N_INSTANCE_AI_REASONING_EFFORT = 'low';
		try {
			const agent = new Agent('test');
			applyAgentThinking(agent, 'anthropic/claude-sonnet-5-5', 'high');
			expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('anthropic', {
				mode: 'adaptive',
				effort: 'high',
			});
		} finally {
			if (previous === undefined) delete process.env.N8N_INSTANCE_AI_REASONING_EFFORT;
			else process.env.N8N_INSTANCE_AI_REASONING_EFFORT = previous;
		}
	});

	it('skips Google reasoning when no effort is configured', () => {
		const agent = new Agent('test');
		applyAgentThinking(agent, 'google/gemini-2.5-pro');
		expect(mockAgentInstances[0]?.thinking).not.toHaveBeenCalled();
		expect(mockAgentInstances[0]?.reasoning).not.toHaveBeenCalled();
	});

	describe('Google and Google Vertex thinking', () => {
		afterEach(() => vi.unstubAllEnvs());

		it.each(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const)(
			'forwards N8N_INSTANCE_AI_REASONING_EFFORT=%s to agent.reasoning for google/* and google-vertex/gemini-*',
			(level) => {
				vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', level);

				applyAgentThinking(new Agent('test'), 'google/gemini-3-flash-preview');
				expect(mockAgentInstances[0]?.reasoning).toHaveBeenCalledWith(level);

				applyAgentThinking(new Agent('test'), 'google-vertex/gemini-3-flash-preview');
				expect(mockAgentInstances[1]?.reasoning).toHaveBeenCalledWith(level);
			},
		);

		it.each([undefined, '', 'bogus'])(
			'omits Google reasoning when N8N_INSTANCE_AI_REASONING_EFFORT=%s',
			(configured) => {
				vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', configured);
				applyAgentThinking(new Agent('test'), 'google-vertex/gemini-3-flash-preview');
				expect(mockAgentInstances[0]?.thinking).not.toHaveBeenCalled();
				expect(mockAgentInstances[0]?.reasoning).not.toHaveBeenCalled();
			},
		);

		it('prefers an explicit effort over N8N_INSTANCE_AI_REASONING_EFFORT for Gemini', () => {
			vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', 'high');
			applyAgentThinking(new Agent('test'), 'google-vertex/gemini-3-flash-preview', 'low');
			expect(mockAgentInstances[0]?.reasoning).toHaveBeenCalledWith('low');
		});

		it('enables adaptive thinking for Claude models on google-vertex/*', () => {
			vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', 'high');
			applyAgentThinking(new Agent('test'), 'google-vertex/claude-opus-5-5');
			expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('google-vertex-anthropic', {
				mode: 'adaptive',
				effort: 'high',
			});
		});

		it('skips thinking for non-Gemini, non-Claude google-vertex/* models', () => {
			vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', 'high');
			applyAgentThinking(new Agent('test'), 'google-vertex/mistral-medium-3');
			expect(mockAgentInstances[0]?.thinking).not.toHaveBeenCalled();
			expect(mockAgentInstances[0]?.reasoning).not.toHaveBeenCalled();
		});
	});

	describe('OpenRouter reasoning', () => {
		afterEach(() => vi.unstubAllEnvs());

		it.each(['low', 'medium', 'high', 'xhigh', 'max'])('uses configured effort %s', (effort) => {
			vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', effort);
			applyAgentThinking(new Agent('test'), 'openrouter/moonshotai/kimi-k3');
			expect(mockAgentInstances[0]?.reasoning).toHaveBeenCalledWith(effort);
		});

		it.each([undefined, '', 'minimal', 'unknown'])('omits reasoning for %s', (configured) => {
			vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', configured);
			applyAgentThinking(new Agent('test'), 'openrouter/moonshotai/kimi-k3');
			expect(mockAgentInstances[0]?.reasoning).not.toHaveBeenCalled();
		});

		it('prefers an explicit effort over the configured effort', () => {
			vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', 'high');
			applyAgentThinking(new Agent('test'), 'openrouter/moonshotai/kimi-k3', 'low');
			expect(mockAgentInstances[0]?.reasoning).toHaveBeenCalledWith('low');
		});
	});

	describe('Microsoft Foundry reasoning', () => {
		it.each([
			{
				model: 'azure-openai/anthropic/claude-opus-5-5',
				configured: undefined,
				expected: 'medium',
			},
			{ model: 'azure-openai/anthropic/claude-opus-5-5', configured: 'high', expected: 'high' },
			{ model: 'azure-openai/gpt-6-luna', configured: 'minimal', expected: 'minimal' },
		])(
			'uses effort $expected for $model with configured effort $configured',
			({ model, configured, expected }) => {
				vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', configured);
				applyAgentThinking(new Agent('test'), model);
				expect(mockAgentInstances[0]?.reasoning).toHaveBeenCalledWith(expected);
				expect(mockAgentInstances[0]?.thinking).not.toHaveBeenCalled();
			},
		);

		it('gives an OpenAI deployment no default effort', () => {
			applyAgentThinking(new Agent('test'), 'azure-openai/gpt-6-luna');
			expect(mockAgentInstances[0]?.reasoning).not.toHaveBeenCalled();
			expect(mockAgentInstances[0]?.thinking).not.toHaveBeenCalled();
		});

		it('ignores the effort of a helper agent for a deployment that is not Claude', () => {
			applyAgentThinking(new Agent('test'), 'azure-openai/gpt-6-luna', 'low');
			expect(mockAgentInstances[0]?.reasoning).not.toHaveBeenCalled();

			applyAgentThinking(new Agent('test'), 'azure-openai/anthropic/claude-opus-5-5', 'low');
			expect(mockAgentInstances[1]?.reasoning).toHaveBeenCalledWith('low');
		});
	});

	it('enables medium reasoning effort for Grok 4.5 via xAI', () => {
		const agent = new Agent('test');
		applyAgentThinking(agent, 'xai/grok-4.5');
		expect(mockAgentInstances[0]?.thinking).toHaveBeenCalledWith('xai', {
			reasoningEffort: 'medium',
		});
	});

	it('skips xAI models that are not Grok 4.5', () => {
		const agent = new Agent('test');
		applyAgentThinking(agent, 'xai/grok-3');
		expect(mockAgentInstances[0]?.thinking).not.toHaveBeenCalled();
	});
});
