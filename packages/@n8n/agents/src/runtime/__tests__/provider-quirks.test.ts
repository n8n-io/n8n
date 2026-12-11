import { MockLanguageModelV3 } from 'ai/test';
import { describe, it, expect } from 'vitest';

import {
	HIGH_REASONING_DEFAULT_MAX_OUTPUT_TOKENS,
	applyToolProviderOptionDefaults,
	fitThinkingBudgetIntoOutputLimit,
	getProviderQuirks,
	resolveBackgroundCallProviderOptions,
	resolveDefaultMaxOutputTokens,
} from '../model/provider-quirks';

const OFFICIAL = { isOfficialApi: true };

describe('getProviderQuirks', () => {
	it('returns an empty object for an unknown provider', () => {
		expect(getProviderQuirks('some-unknown-provider')).toEqual({});
	});
});

describe('applyToolProviderOptionDefaults', () => {
	it('merges the anthropic default into tools with no providerOptions', () => {
		expect(applyToolProviderOptionDefaults(undefined)).toEqual({
			anthropic: { eagerInputStreaming: false },
		});
	});

	it('keeps an explicit per-tool override over the default', () => {
		expect(applyToolProviderOptionDefaults({ anthropic: { eagerInputStreaming: true } })).toEqual({
			anthropic: { eagerInputStreaming: true },
		});
	});

	it('leaves other providers untouched', () => {
		expect(applyToolProviderOptionDefaults({ openai: { strict: true } })).toEqual({
			openai: { strict: true },
			anthropic: { eagerInputStreaming: false },
		});
	});
});

describe('thinkingToProviderOptions', () => {
	it('anthropic: budget-thinking model defaults budgetTokens to 10000', () => {
		expect(
			getProviderQuirks('anthropic').thinkingToProviderOptions?.(
				{},
				'anthropic/claude-sonnet-4-5',
				OFFICIAL,
			),
		).toEqual({
			anthropic: { thinking: { type: 'enabled', budgetTokens: 10000 } },
		});
	});

	it('anthropic: adaptive mode defaults display to summarized and effort to medium', () => {
		expect(
			getProviderQuirks('anthropic').thinkingToProviderOptions?.(
				{ mode: 'adaptive' },
				'anthropic/claude-sonnet-5',
				OFFICIAL,
			),
		).toEqual({
			anthropic: {
				thinking: {
					type: 'adaptive',
					display: 'summarized',
					blockBinding: { prefixMismatchBehavior: 'drop_block' },
				},
				effort: 'medium',
			},
		});
	});

	it('anthropic: omits blockBinding when the model does not call the official API', () => {
		expect(
			getProviderQuirks('anthropic').thinkingToProviderOptions?.(
				{ mode: 'adaptive' },
				'anthropic/claude-haiku-5-5',
				{ isOfficialApi: false },
			),
		).toEqual({
			anthropic: {
				thinking: { type: 'adaptive', display: 'summarized' },
				effort: 'medium',
			},
		});
	});

	it('anthropic: adaptive mode forwards explicit effort', () => {
		expect(
			getProviderQuirks('anthropic').thinkingToProviderOptions?.(
				{ mode: 'adaptive', effort: 'high' },
				'anthropic/claude-sonnet-5',
				OFFICIAL,
			),
		).toEqual({
			anthropic: {
				thinking: {
					type: 'adaptive',
					display: 'summarized',
					blockBinding: { prefixMismatchBehavior: 'drop_block' },
				},
				effort: 'high',
			},
		});
	});

	// The APIs are mutually exclusive: sending the config's shape rather than the
	// model's is a rejected request, not a degraded one.
	it('anthropic: sends adaptive to an adaptive model even when a token budget was configured', () => {
		expect(
			getProviderQuirks('anthropic').thinkingToProviderOptions?.(
				{ budgetTokens: 4000 },
				'anthropic/claude-sonnet-5',
				OFFICIAL,
			),
		).toEqual({
			anthropic: {
				thinking: {
					type: 'adaptive',
					display: 'summarized',
					blockBinding: { prefixMismatchBehavior: 'drop_block' },
				},
				effort: 'medium',
			},
		});
	});

	it('anthropic: sends a budget to a budget-thinking model even when adaptive was configured', () => {
		expect(
			getProviderQuirks('anthropic').thinkingToProviderOptions?.(
				{ mode: 'adaptive' },
				'anthropic/claude-sonnet-4-5',
				OFFICIAL,
			),
		).toEqual({
			anthropic: { thinking: { type: 'enabled', budgetTokens: 10000 } },
		});
	});

	it('anthropic: enabled mode with effort keeps default budgetTokens', () => {
		expect(
			getProviderQuirks('anthropic').thinkingToProviderOptions?.(
				{ mode: 'enabled', effort: 'medium' },
				'anthropic/claude-sonnet-4-5',
				OFFICIAL,
			),
		).toEqual({
			anthropic: {
				thinking: { type: 'enabled', budgetTokens: 10000 },
				effort: 'medium',
			},
		});
	});

	it('anthropic: enabled mode with effort forwards explicit budgetTokens', () => {
		expect(
			getProviderQuirks('anthropic').thinkingToProviderOptions?.(
				{ mode: 'enabled', effort: 'medium', budgetTokens: 5000 },
				'anthropic/claude-sonnet-4-5',
				OFFICIAL,
			),
		).toEqual({
			anthropic: {
				thinking: { type: 'enabled', budgetTokens: 5000 },
				effort: 'medium',
			},
		});
	});

	it('google-vertex-anthropic: emits Anthropic adaptive thinking under the anthropic namespace', () => {
		expect(
			getProviderQuirks('google-vertex-anthropic').thinkingToProviderOptions?.(
				{ mode: 'adaptive', effort: 'medium' },
				'google-vertex-anthropic/claude-opus-4-8',
				OFFICIAL,
			),
		).toEqual({
			anthropic: {
				thinking: { type: 'adaptive', display: 'summarized' },
				effort: 'medium',
			},
		});
	});

	it('google-vertex-anthropic: tool defaults land under the anthropic namespace', () => {
		expect(getProviderQuirks('google-vertex-anthropic').providerOptionsNamespace).toBe('anthropic');
		expect(applyToolProviderOptionDefaults(undefined)).toEqual({
			anthropic: { eagerInputStreaming: false },
		});
	});

	it('aws-bedrock: forwards an explicit budget and effort to a budget-thinking Claude model', () => {
		expect(
			getProviderQuirks('aws-bedrock').thinkingToProviderOptions?.(
				{ mode: 'enabled', budgetTokens: 4000, effort: 'low' },
				'aws-bedrock/anthropic.claude-haiku-4-5-20251001-v1:0',
				OFFICIAL,
			),
		).toEqual({
			amazonBedrock: {
				reasoningConfig: { type: 'enabled', budgetTokens: 4000, maxReasoningEffort: 'low' },
			},
		});
	});

	it('aws-bedrock: sends adaptive defaults to an adaptive Claude model even when a token budget was configured', () => {
		expect(
			getProviderQuirks('aws-bedrock').thinkingToProviderOptions?.(
				{ mode: 'enabled', budgetTokens: 5000, effort: 'low' },
				'aws-bedrock/global.anthropic.claude-opus-4-6-v1',
				OFFICIAL,
			),
		).toEqual({
			amazonBedrock: {
				reasoningConfig: { type: 'adaptive', display: 'summarized', maxReasoningEffort: 'medium' },
			},
		});
	});

	it('aws-bedrock: sends no thinking options to a model that is not Claude', () => {
		expect(
			getProviderQuirks('aws-bedrock').thinkingToProviderOptions?.(
				{ mode: 'adaptive' },
				'aws-bedrock/amazon.nova-pro-v1:0',
				OFFICIAL,
			),
		).toEqual({});
	});

	it('openai: defaults reasoningEffort to medium', () => {
		expect(
			getProviderQuirks('openai').thinkingToProviderOptions?.({}, 'openai/gpt-5', OFFICIAL),
		).toEqual({
			openai: { reasoningEffort: 'medium', reasoningSummary: null },
		});
	});

	it('openai: forwards GPT-5.6 Sol compatible reasoningEffort values', () => {
		expect(
			getProviderQuirks('openai').thinkingToProviderOptions?.(
				{ reasoningEffort: 'medium' },
				'openai/gpt-5.6-sol',
				OFFICIAL,
			),
		).toEqual({
			openai: { reasoningEffort: 'medium', reasoningSummary: null },
		});
		expect(
			getProviderQuirks('openai').thinkingToProviderOptions?.(
				{ reasoningEffort: 'xhigh' },
				'openai/gpt-5.6-sol',
				OFFICIAL,
			),
		).toEqual({
			openai: { reasoningEffort: 'xhigh', reasoningSummary: null },
		});
	});

	it('google: forwards thinkingBudget and thinkingLevel when set', () => {
		expect(
			getProviderQuirks('google').thinkingToProviderOptions?.(
				{ thinkingBudget: 2048, thinkingLevel: 'high' },
				'google/gemini-3-pro',
				OFFICIAL,
			),
		).toEqual({
			google: { thinkingConfig: { thinkingBudget: 2048, thinkingLevel: 'high' } },
		});
	});

	it('xai: defaults reasoningEffort to high', () => {
		expect(
			getProviderQuirks('xai').thinkingToProviderOptions?.({}, 'xai/grok-4', OFFICIAL),
		).toEqual({
			xai: { reasoningEffort: 'high' },
		});
	});

	it('custom: maps reasoningEffort to providerOptions.custom', () => {
		expect(
			getProviderQuirks('custom').thinkingToProviderOptions?.(
				{
					reasoningEffort: 'high',
				},
				'custom/Kimi-K3',
				OFFICIAL,
			),
		).toEqual({
			custom: { reasoningEffort: 'high' },
		});
	});

	it('ollama: forwards an explicit reasoning setting without a default', () => {
		const options = getProviderQuirks('ollama').thinkingToProviderOptions;
		expect(options?.({ reasoningEffort: 'none' }, 'ollama/gemma4:latest', OFFICIAL)).toEqual({
			ollama: { reasoningEffort: 'none' },
		});
		expect(options?.({}, 'ollama/gemma4:latest', OFFICIAL)).toEqual({});
	});

	it('custom: omits reasoning effort when unset', () => {
		expect(
			getProviderQuirks('custom').thinkingToProviderOptions?.({}, 'custom/Kimi-K3', OFFICIAL),
		).toEqual({});
	});

	it('moonshotai: maps reasoningEffort to providerOptions.moonshotai', () => {
		expect(
			getProviderQuirks('moonshotai').thinkingToProviderOptions?.(
				{
					reasoningEffort: 'low',
				},
				'moonshotai/kimi-k3',
				OFFICIAL,
			),
		).toEqual({
			moonshotai: { reasoningEffort: 'low' },
		});
	});
});

describe('resolveDefaultMaxOutputTokens', () => {
	it.each([
		'custom/accounts/fireworks/models/kimi-k3',
		'openrouter/moonshotai/kimi-k3',
		'moonshotai/kimi-k3',
		'custom/Kimi-K3',
	] as const)('raises the output cap to the Kimi K3 default for %s', (modelId) => {
		expect(resolveDefaultMaxOutputTokens(modelId)).toBe(HIGH_REASONING_DEFAULT_MAX_OUTPUT_TOKENS);
	});

	it.each(['minimax/MiniMax-M3', 'MiniMax/MiniMax-M2.7'] as const)(
		'raises the output cap for a direct MiniMax model: %s',
		(modelId) => {
			expect(resolveDefaultMaxOutputTokens(modelId)).toBe(HIGH_REASONING_DEFAULT_MAX_OUTPUT_TOKENS);
		},
	);

	it('leaves unrelated models unset', () => {
		expect(resolveDefaultMaxOutputTokens('custom/deepseek-ai/DeepSeek-V4-Pro')).toBeUndefined();
		expect(resolveDefaultMaxOutputTokens('anthropic/claude-sonnet-4-5')).toBeUndefined();
		expect(resolveDefaultMaxOutputTokens('openrouter/minimax/minimax-m3')).toBeUndefined();
	});
});

describe('fitThinkingBudgetIntoOutputLimit', () => {
	const withBudget = (budgetTokens: number) => ({
		anthropic: { thinking: { type: 'enabled', budgetTokens }, effort: 'low' },
	});

	it.each([
		{ limit: 32_000, maxOutputTokens: 22_000, budgetTokens: 10_000 },
		{ limit: 10_500, maxOutputTokens: 5_250, budgetTokens: 5_250 },
		{ limit: 5_000, maxOutputTokens: 2_500, budgetTokens: 2_500 },
		{ limit: 2_048, maxOutputTokens: 1_024, budgetTokens: 1_024 },
	])(
		'keeps a budget of $budgetTokens inside a limit of $limit',
		({ limit, maxOutputTokens, budgetTokens }) => {
			expect(fitThinkingBudgetIntoOutputLimit(limit, withBudget(10_000))).toEqual({
				maxOutputTokens,
				providerOptions: withBudget(budgetTokens),
			});
		},
	);

	it('turns thinking off when the limit cannot hold the minimum budget', () => {
		expect(fitThinkingBudgetIntoOutputLimit(2_000, withBudget(10_000))).toEqual({
			maxOutputTokens: 2_000,
			providerOptions: { anthropic: { effort: 'low' } },
		});
	});

	it('turns Bedrock thinking off when the limit cannot hold the minimum budget', () => {
		const providerOptions = {
			amazonBedrock: {
				reasoningConfig: { type: 'enabled', budgetTokens: 10_000 },
				serviceTier: 'priority',
			},
		};

		expect(fitThinkingBudgetIntoOutputLimit(2_000, providerOptions)).toEqual({
			maxOutputTokens: 2_000,
			providerOptions: { amazonBedrock: { serviceTier: 'priority' } },
		});
	});

	it.each<{ name: string; providerOptions?: Record<string, Record<string, unknown>> }>([
		{
			name: 'adaptive thinking',
			providerOptions: { anthropic: { thinking: { type: 'adaptive' } } },
		},
		{ name: 'another provider', providerOptions: { openai: { reasoningEffort: 'high' } } },
		{ name: 'no provider options' },
		{
			name: 'disabled thinking that keeps a budget',
			providerOptions: {
				amazonBedrock: { reasoningConfig: { type: 'disabled', budgetTokens: 4_000 } },
			},
		},
		{
			name: 'enabled thinking without a budget, as Amazon Nova takes it',
			providerOptions: {
				amazonBedrock: { reasoningConfig: { type: 'enabled', maxReasoningEffort: 'low' } },
			},
		},
	])('gives the whole limit to the request with $name', ({ providerOptions }) => {
		expect(fitThinkingBudgetIntoOutputLimit(5_000, providerOptions)).toEqual({
			maxOutputTokens: 5_000,
			providerOptions,
		});
	});
});

describe('resolveBackgroundCallProviderOptions', () => {
	it.each([
		'anthropic/claude-haiku-5-5',
		'anthropic/claude-sonnet-5-5',
		'anthropic/claude-opus-5-20261001',
		'anthropic/claude-fable-5-2',
		'anthropic/claude-haiku-6',
		'google-vertex-anthropic/claude-haiku-5-5',
		'google-vertex/claude-haiku-5-5',
		'google-vertex/claude-sonnet-5-5@20261001',
	] as const)('sets low effort for Claude 5+ model %s', (modelId) => {
		expect(resolveBackgroundCallProviderOptions(modelId)).toEqual({
			anthropic: { effort: 'low' },
		});
	});

	it.each(['anthropic.messages', 'googleVertex.anthropic.messages'])(
		'sets low effort for a pre-built %s Claude 5+ model',
		(provider) => {
			const model = new MockLanguageModelV3({ provider, modelId: 'claude-haiku-5-5' });

			expect(resolveBackgroundCallProviderOptions(model)).toEqual({
				anthropic: { effort: 'low' },
			});
		},
	);

	it('resolves an object ModelConfig with an explicit Vertex Anthropic sdk', () => {
		expect(
			resolveBackgroundCallProviderOptions({
				id: 'google-vertex/claude-haiku-5-5',
				sdk: '@ai-sdk/google-vertex/anthropic',
			}),
		).toEqual({ anthropic: { effort: 'low' } });
	});

	it.each([
		// Thinking is off by default before Claude 5, so there is nothing to cap.
		'anthropic/claude-sonnet-4-6',
		'anthropic/claude-opus-4-8',
		'anthropic/claude-haiku-4-5-20251001',
		'anthropic/claude-sonnet-4-5',
		'anthropic/claude-3-5-sonnet-20241022',
		'google-vertex/claude-sonnet-4@20250514',
		// Custom aliases may serve a model that rejects `effort`.
		'anthropic/claude-team-memory',
		'anthropic/claude-production',
		'google-vertex/gemini-2.5-flash',
		'openai/gpt-4o-mini',
		'google/gemini-2.5-flash',
		'openrouter/anthropic/claude-haiku-5-5',
	] as const)('returns undefined for %s', (modelId) => {
		expect(resolveBackgroundCallProviderOptions(modelId)).toBeUndefined();
	});
});
