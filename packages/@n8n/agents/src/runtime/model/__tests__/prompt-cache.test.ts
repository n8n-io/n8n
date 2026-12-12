import type { ModelMessage, SystemModelMessage, ToolSet } from 'ai';

import {
	applyBedrockCachePoints,
	applyRuntimeCacheBreakpoints,
	buildCallPromptCacheOptions,
	buildInstructionPromptCacheOptions,
	getEffectiveAnthropicCacheTtl,
	mergeProviderOptions,
	moveCallCacheControlToLastMessage,
	getPromptCacheRetentionMs,
} from '../prompt-cache';

const ANTHROPIC_CACHE_CONTROL = { anthropic: { cacheControl: { type: 'ephemeral' as const } } };

const anthropicSystem: SystemModelMessage = {
	role: 'system',
	content: 'Base instructions',
	providerOptions: ANTHROPIC_CACHE_CONTROL,
};

const plainSystem: SystemModelMessage = { role: 'system', content: 'Base instructions' };

function makeUserMessage(text: string, providerOptions?: Record<string, unknown>): ModelMessage {
	return { role: 'user', content: [{ type: 'text', text }], providerOptions } as ModelMessage;
}

function makeTool(providerOptions?: Record<string, unknown>): ToolSet[string] {
	return { inputSchema: {}, providerOptions } as ToolSet[string];
}

describe('buildInstructionPromptCacheOptions — Anthropic', () => {
	it.each([
		'anthropic/claude-sonnet-5-5',
		'google-vertex-anthropic/claude-opus-4-8',
		'google-vertex/claude-opus-5@default',
		'azure-openai/anthropic/my-claude',
	])('defaults to a 1h cache breakpoint for %s', (modelId) => {
		expect(buildInstructionPromptCacheOptions({ enabled: true }, modelId)).toEqual({
			anthropic: { cacheControl: { type: 'ephemeral', ttl: '1h' } },
		});
	});

	it('respects an explicit 5m ttl override', () => {
		expect(
			buildInstructionPromptCacheOptions(
				{ anthropic: { ttl: '5m' } },
				'anthropic/claude-sonnet-5-5',
			),
		).toEqual({
			anthropic: { cacheControl: { type: 'ephemeral', ttl: '5m' } },
		});
	});

	it.each(['openai/gpt-5.1', 'google-vertex/gemini-3-flash-preview'])(
		'returns undefined for %s without Anthropic caching',
		(modelId) => {
			expect(buildInstructionPromptCacheOptions({ enabled: true }, modelId)).toBeUndefined();
		},
	);

	it('returns undefined when config is disabled', () => {
		expect(
			buildInstructionPromptCacheOptions({ enabled: false }, 'anthropic/claude-sonnet-5-5'),
		).toBeUndefined();
	});

	it('returns undefined when anthropic scope is disabled', () => {
		expect(
			buildInstructionPromptCacheOptions({ anthropic: false }, 'anthropic/claude-sonnet-5-5'),
		).toBeUndefined();
	});

	it('returns undefined when config is not set', () => {
		expect(
			buildInstructionPromptCacheOptions(undefined, 'anthropic/claude-sonnet-5-5'),
		).toBeUndefined();
	});
});

describe('buildCallPromptCacheOptions — OpenAI', () => {
	const context = { agentName: 'assistant', instructions: 'You are a helpful assistant.' };

	it('defaults to 24h retention and an auto-generated key when enabled with no overrides', () => {
		const result = buildCallPromptCacheOptions({ enabled: true }, 'openai/gpt-5.1', context);

		expect(result?.openai).toMatchObject({ promptCacheRetention: '24h' });
		if (!result?.openai) throw new Error('Expected OpenAI prompt cache options');
		expect(typeof (result.openai as { promptCacheKey: string }).promptCacheKey).toBe('string');
	});

	it.each([
		'openai/gpt-4.1',
		'openai/gpt-5.1',
		'openai/gpt-5.5',
		'openai/gpt-5.6-luna',
		'openai/my-finetune',
	])('keeps the 24h default for %s', (modelId) => {
		expect(buildCallPromptCacheOptions({ enabled: true }, modelId, context)?.openai).toMatchObject({
			promptCacheRetention: '24h',
		});
	});

	it.each(['openai/gpt-6-luna', 'openai/gpt-6-sol', 'openai/gpt-6.1-sol'])(
		'sends no promptCacheRetention by default for %s, which rejects it',
		(modelId) => {
			const openai = buildCallPromptCacheOptions({ enabled: true }, modelId, context)?.openai;

			expect(openai).not.toHaveProperty('promptCacheRetention');
			expect(openai).toHaveProperty('promptCacheKey');
		},
	);

	it.each(['24h', 'in_memory'] as const)(
		'omits a configured promptCacheRetention of %s for GPT-6, which would only log a warning',
		(promptCacheRetention) => {
			expect(
				buildCallPromptCacheOptions(
					{ openai: { promptCacheKey: 'assistant-v1', promptCacheRetention } },
					'openai/gpt-6.1-sol',
					context,
				),
			).toEqual({ openai: { promptCacheKey: 'assistant-v1' } });
		},
	);

	it('passes through an explicit promptCacheKey and promptCacheRetention unchanged', () => {
		expect(
			buildCallPromptCacheOptions(
				{ openai: { promptCacheKey: 'assistant-v1', promptCacheRetention: 'in_memory' } },
				'openai/gpt-5.1',
				context,
			),
		).toEqual({
			openai: { promptCacheKey: 'assistant-v1', promptCacheRetention: 'in_memory' },
		});
	});

	it('returns undefined for a non-OpenAI model', () => {
		expect(
			buildCallPromptCacheOptions({ enabled: true }, 'anthropic/claude-sonnet-5-5', context),
		).toBeUndefined();
	});

	it('returns undefined when openai scope is disabled', () => {
		expect(
			buildCallPromptCacheOptions({ openai: false }, 'openai/gpt-5.1', context),
		).toBeUndefined();
	});

	it('returns undefined when config is not set', () => {
		expect(buildCallPromptCacheOptions(undefined, 'openai/gpt-5.1', context)).toBeUndefined();
	});
});

describe('createOpenAIPromptCacheKey (via buildCallPromptCacheOptions)', () => {
	const modelId = 'openai/gpt-5.1';
	const context = {
		agentName: 'assistant',
		instructions: 'You are a helpful assistant with very specific secret instructions.',
	};

	function generatedKey(overrides: { agentName?: string; instructions?: string } = {}): string {
		const result = buildCallPromptCacheOptions({ enabled: true }, modelId, {
			...context,
			...overrides,
		});
		if (!result?.openai) throw new Error('Expected OpenAI prompt cache options');
		return (result.openai as { promptCacheKey: string }).promptCacheKey;
	}

	it('is deterministic for the same agent, model, and instructions', () => {
		expect(generatedKey()).toBe(generatedKey());
	});

	it('changes when the instructions change (per-agent-version granularity)', () => {
		expect(generatedKey()).not.toBe(generatedKey({ instructions: 'Different instructions.' }));
	});

	it('never embeds the raw instructions text', () => {
		expect(generatedKey()).not.toContain('secret instructions');
	});

	it('changes when only the agent name changes', () => {
		expect(generatedKey()).not.toBe(generatedKey({ agentName: 'other-assistant' }));
	});

	it("stays within OpenAI's 64-character limit for a 128-character agent name", () => {
		const longName = 'a'.repeat(128);
		const key = generatedKey({ agentName: longName });

		expect(key.length).toBe(64);
		expect(key.startsWith('agent:')).toBe(true);
		expect(key).not.toContain(longName);
	});
});

describe('getEffectiveAnthropicCacheTtl', () => {
	it.each([
		'anthropic/claude-sonnet-5-5',
		'google-vertex/claude-opus-5@default',
		'openrouter/anthropic/claude-sonnet-5.5',
	])('returns the default 1h TTL for %s with caching enabled', (modelId) => {
		expect(getEffectiveAnthropicCacheTtl({ enabled: true }, modelId)).toBe('1h');
	});

	it('returns an explicit 5m override for an Anthropic model', () => {
		expect(
			getEffectiveAnthropicCacheTtl({ anthropic: { ttl: '5m' } }, 'anthropic/claude-sonnet-5-5'),
		).toBe('5m');
	});

	it('returns undefined for an Anthropic model with no promptCaching config', () => {
		expect(getEffectiveAnthropicCacheTtl(undefined, 'anthropic/claude-sonnet-5-5')).toBeUndefined();
	});

	it('returns undefined when the anthropic scope is disabled', () => {
		expect(
			getEffectiveAnthropicCacheTtl({ anthropic: false }, 'anthropic/claude-sonnet-5-5'),
		).toBeUndefined();
	});

	it('returns undefined for a non-Anthropic model even when enabled', () => {
		expect(getEffectiveAnthropicCacheTtl({ enabled: true }, 'openai/gpt-5.1')).toBeUndefined();
	});
});

describe('mergeProviderOptions', () => {
	it('returns undefined when every argument is undefined', () => {
		expect(mergeProviderOptions(undefined, undefined)).toBeUndefined();
	});

	it('preserves unrelated providers from different arguments', () => {
		expect(
			mergeProviderOptions(
				{ anthropic: { cacheControl: { type: 'ephemeral' } } },
				{ openai: { a: 1 } },
			),
		).toEqual({
			anthropic: { cacheControl: { type: 'ephemeral' } },
			openai: { a: 1 },
		});
	});

	it('lets later arguments win on conflicting keys within the same provider', () => {
		expect(
			mergeProviderOptions(
				{ anthropic: { cacheControl: { type: 'ephemeral', ttl: '5m' } } },
				{ anthropic: { cacheControl: { type: 'ephemeral', ttl: '1h' } } },
			),
		).toEqual({
			anthropic: { cacheControl: { type: 'ephemeral', ttl: '1h' } },
		});
	});
});

describe('applyRuntimeCacheBreakpoints', () => {
	it.each(['anthropic/claude-sonnet-5-5', 'google-vertex/claude-opus-5@default'])(
		'marks the last conversation message with an Anthropic cache breakpoint for %s',
		(modelId) => {
			const messages = [makeUserMessage('hi'), makeUserMessage('there')];

			const { messages: result } = applyRuntimeCacheBreakpoints({
				system: anthropicSystem,
				messages,
				aiTools: {},
				promptCaching: { enabled: true },
				modelId,
				staticToolCacheName: undefined,
			});

			expect(result[0].providerOptions).toBeUndefined();
			expect(result[1].providerOptions).toEqual({
				anthropic: { cacheControl: { type: 'ephemeral', ttl: '1h' } },
			});
		},
	);

	it('does not generate a cache marker on a deferred tool', () => {
		const aiTools = { lookup: makeTool({ anthropic: { deferLoading: true } }) };
		const result = applyRuntimeCacheBreakpoints({
			system: anthropicSystem,
			messages: [],
			aiTools,
			promptCaching: { enabled: true },
			modelId: 'anthropic/claude-sonnet-4-6',
			staticToolCacheName: 'lookup',
		});
		expect(result.aiTools.lookup.providerOptions?.anthropic?.cacheControl).toBeUndefined();
	});

	it('marks the static tool with a cache breakpoint when staticToolCacheName is provided', () => {
		const aiTools = { tool_a: makeTool(), tool_b: makeTool() };

		const { aiTools: result } = applyRuntimeCacheBreakpoints({
			system: anthropicSystem,
			messages: [],
			aiTools,
			promptCaching: { enabled: true },
			modelId: 'anthropic/claude-sonnet-5-5',
			staticToolCacheName: 'tool_b',
		});

		expect(result.tool_a?.providerOptions).toBeUndefined();
		expect(result.tool_b?.providerOptions).toEqual({
			anthropic: { cacheControl: { type: 'ephemeral', ttl: '1h' } },
		});
	});

	it('is a no-op for non-Anthropic models', () => {
		const messages = [makeUserMessage('hi')];
		const aiTools = { tool_a: makeTool() };

		const result = applyRuntimeCacheBreakpoints({
			system: plainSystem,
			messages,
			aiTools,
			promptCaching: { enabled: true },
			modelId: 'openai/gpt-5.1',
			staticToolCacheName: 'tool_a',
		});

		expect(result.messages).toBe(messages);
		expect(result.aiTools).toBe(aiTools);
	});

	it('is a no-op when Anthropic prompt caching is disabled', () => {
		const messages = [makeUserMessage('hi')];

		const result = applyRuntimeCacheBreakpoints({
			system: plainSystem,
			messages,
			aiTools: {},
			promptCaching: { anthropic: false },
			modelId: 'anthropic/claude-sonnet-5-5',
			staticToolCacheName: undefined,
		});

		expect(result.messages).toBe(messages);
	});

	it('clamps at the 4-breakpoint limit and preserves caller-supplied breakpoints', () => {
		const messages = [
			makeUserMessage('a', ANTHROPIC_CACHE_CONTROL),
			makeUserMessage('b', ANTHROPIC_CACHE_CONTROL),
		];
		const aiTools = {
			tool_a: makeTool({ anthropic: { cache_control: { type: 'ephemeral' } } }),
			tool_b: makeTool(),
		};

		// Budget already exhausted: system (1) + 2 messages (2) + tool_a (1) = 4.
		const result = applyRuntimeCacheBreakpoints({
			system: anthropicSystem,
			messages,
			aiTools,
			promptCaching: { enabled: true },
			modelId: 'anthropic/claude-sonnet-5-5',
			staticToolCacheName: 'tool_b',
		});

		expect(result.messages).toBe(messages);
		expect(result.aiTools).toBe(aiTools);
		expect(result.aiTools.tool_b?.providerOptions).toBeUndefined();
	});

	it('prioritizes the message breakpoint over the tool breakpoint when only one slot remains', () => {
		const messages = [makeUserMessage('a', ANTHROPIC_CACHE_CONTROL), makeUserMessage('b')];
		const aiTools = { tool_a: makeTool(ANTHROPIC_CACHE_CONTROL), tool_b: makeTool() };

		// Budget before this call: system (1) + first message (1) + tool_a (1) = 3, one slot left.
		const result = applyRuntimeCacheBreakpoints({
			system: anthropicSystem,
			messages,
			aiTools,
			promptCaching: { enabled: true },
			modelId: 'anthropic/claude-sonnet-5-5',
			staticToolCacheName: 'tool_b',
		});

		expect(result.messages[1]?.providerOptions).toEqual({
			anthropic: { cacheControl: { type: 'ephemeral', ttl: '1h' } },
		});
		expect(result.aiTools.tool_b?.providerOptions).toBeUndefined();
	});

	it('does not re-mark or double-count a last message that already carries a marker, leaving room for the tool breakpoint', () => {
		// Existing markers: system (1) + first message (1) + last message (1) = 3.
		// The last message is already an anchor, so the remaining slot must go to
		// the tool. Double-counting the last message would push used to 4 and wrongly
		// suppress the tool breakpoint.
		const messages = [
			makeUserMessage('a', ANTHROPIC_CACHE_CONTROL),
			makeUserMessage('b', ANTHROPIC_CACHE_CONTROL),
		];
		const aiTools = { tool_a: makeTool(), tool_b: makeTool() };

		const result = applyRuntimeCacheBreakpoints({
			system: anthropicSystem,
			messages,
			aiTools,
			promptCaching: { enabled: true },
			modelId: 'anthropic/claude-sonnet-5-5',
			staticToolCacheName: 'tool_b',
		});

		// The last message keeps its original caller marker untouched (not evicted).
		expect(result.messages).toBe(messages);
		expect(result.messages[1]?.providerOptions).toEqual(ANTHROPIC_CACHE_CONTROL);
		// The tool breakpoint is still added — the existing marker was not double-counted.
		expect(result.aiTools.tool_b?.providerOptions).toEqual({
			anthropic: { cacheControl: { type: 'ephemeral', ttl: '1h' } },
		});
	});

	it.each(['cacheControl', 'cache_control'])(
		'preserves a caller %s marker on the static tool',
		(marker) => {
			const callerOptions = { anthropic: { [marker]: { type: 'ephemeral', ttl: '5m' } } };
			const aiTools = {
				tool_a: makeTool(),
				tool_b: makeTool(callerOptions),
			};
			const messages = [makeUserMessage('hi')];

			const result = applyRuntimeCacheBreakpoints({
				system: plainSystem,
				messages,
				aiTools,
				promptCaching: { enabled: true },
				modelId: 'anthropic/claude-sonnet-5-5',
				staticToolCacheName: 'tool_b',
			});

			// The caller's 5m marker on the static tool must survive untouched, not be
			// overwritten by the runtime's (1h default) marker.
			expect(result.aiTools.tool_b?.providerOptions).toEqual(callerOptions);
			// The message breakpoint is unaffected by the tool already being marked.
			expect(result.messages[0]?.providerOptions).toEqual({
				anthropic: { cacheControl: { type: 'ephemeral', ttl: '1h' } },
			});
		},
	);

	it('skips a marker already on the last content part (not just message-level)', () => {
		// The marker lives on the last content part; a message-level marker from the
		// runtime would land on the same part, so it must not be added or counted.
		const partMarked = {
			role: 'user',
			content: [{ type: 'text', text: 'b', providerOptions: ANTHROPIC_CACHE_CONTROL }],
		} as ModelMessage;
		const messages = [makeUserMessage('a', ANTHROPIC_CACHE_CONTROL), partMarked];
		const aiTools = { tool_a: makeTool(), tool_b: makeTool() };

		const result = applyRuntimeCacheBreakpoints({
			system: anthropicSystem,
			messages,
			aiTools,
			promptCaching: { enabled: true },
			modelId: 'anthropic/claude-sonnet-5-5',
			staticToolCacheName: 'tool_b',
		});

		expect(result.messages).toBe(messages);
		expect(result.aiTools.tool_b?.providerOptions).toEqual({
			anthropic: { cacheControl: { type: 'ephemeral', ttl: '1h' } },
		});
	});
});

describe('moveCallCacheControlToLastMessage', () => {
	const toolMessage = {
		role: 'tool',
		content: [
			{
				type: 'tool-result',
				toolCallId: 'call-1',
				toolName: 'lookup',
				output: { type: 'text', value: 'ok' },
			},
		],
	} as ModelMessage;

	function move(overrides: Partial<Parameters<typeof moveCallCacheControlToLastMessage>[0]>) {
		return moveCallCacheControlToLastMessage({
			system: plainSystem,
			messages: [makeUserMessage('hi')],
			aiTools: {},
			providerOptions: ANTHROPIC_CACHE_CONTROL,
			modelId: 'anthropic/claude-sonnet-5-5',
			...overrides,
		});
	}

	it.each([
		['user', makeUserMessage('there')],
		['tool', toolMessage],
	])('moves the call-level marker onto a last %s message', (_role, lastMessage) => {
		const result = move({
			messages: [makeUserMessage('hi'), lastMessage],
			providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' }, effort: 'low' } },
		});

		expect(result.messages[0].providerOptions).toBeUndefined();
		expect(result.messages[1].providerOptions).toEqual(ANTHROPIC_CACHE_CONTROL);
		expect(result.providerOptions).toEqual({ anthropic: { effort: 'low' } });
	});

	it('keeps the TTL of the call-level marker', () => {
		const cacheControl = { type: 'ephemeral', ttl: '1h' };

		const result = move({ providerOptions: { anthropic: { cacheControl } } });

		expect(result.messages[0].providerOptions).toEqual({ anthropic: { cacheControl } });
	});

	it('adds no marker when four breakpoints are in use', () => {
		const messages = [
			makeUserMessage('a', ANTHROPIC_CACHE_CONTROL),
			makeUserMessage('b', ANTHROPIC_CACHE_CONTROL),
			makeUserMessage('c'),
		];

		const result = move({
			system: anthropicSystem,
			messages,
			aiTools: { tool_a: makeTool(ANTHROPIC_CACHE_CONTROL) },
		});

		expect(result.messages).toBe(messages);
		expect(result.providerOptions).toEqual({ anthropic: {} });
	});

	it('leaves a marker that is already on the last message', () => {
		const marker = { anthropic: { cacheControl: { type: 'ephemeral', ttl: '1h' } } };
		const messages = [makeUserMessage('hi', marker)];

		const result = move({ messages });

		expect(result.messages).toBe(messages);
		expect(result.providerOptions).toEqual({ anthropic: {} });
	});

	it('changes nothing for a model outside the Anthropic Messages API', () => {
		const messages = [makeUserMessage('hi')];

		const result = move({ messages, modelId: 'openai/gpt-5.1' });

		expect(result.messages).toBe(messages);
		expect(result.providerOptions).toBe(ANTHROPIC_CACHE_CONTROL);
	});

	it('changes nothing when the last message is not a user or tool message', () => {
		const messages = [
			makeUserMessage('hi'),
			{ role: 'assistant', content: [{ type: 'text', text: 'hello' }] } as ModelMessage,
		];

		const result = move({ messages });

		expect(result.messages).toBe(messages);
		expect(result.providerOptions).toBe(ANTHROPIC_CACHE_CONTROL);
	});
});

describe('getPromptCacheRetentionMs', () => {
	const HOUR = 60 * 60_000;

	it('uses the configured Anthropic TTL', () => {
		expect(
			getPromptCacheRetentionMs(
				{ enabled: true, anthropic: { ttl: '5m' } },
				'anthropic/claude-sonnet-5-5',
			),
		).toBe(5 * 60_000);
		expect(getPromptCacheRetentionMs({ enabled: true }, 'anthropic/claude-sonnet-5-5')).toBe(HOUR);
	});

	it('uses the five minute lifetime of a Bedrock cache point for Claude on Bedrock', () => {
		const model = 'aws-bedrock/eu.anthropic.claude-sonnet-4-6';
		expect(getPromptCacheRetentionMs({ enabled: true }, model)).toBe(5 * 60_000);
		expect(getPromptCacheRetentionMs({ enabled: false }, model)).toBe(HOUR);
	});

	it('uses the OpenAI retention, which defaults to 24 hours', () => {
		expect(getPromptCacheRetentionMs({ enabled: true }, 'openai/gpt-5')).toBe(24 * HOUR);
		expect(
			getPromptCacheRetentionMs(
				{ enabled: true, openai: { promptCacheRetention: 'in_memory' } },
				'openai/gpt-5',
			),
		).toBe(HOUR);
	});

	it('assumes the 30 minute minimum lifetime for GPT-6 and later, which take no retention', () => {
		expect(getPromptCacheRetentionMs({ enabled: true }, 'openai/gpt-6.1-sol')).toBe(30 * 60_000);
		expect(getPromptCacheRetentionMs({ enabled: true }, 'openai/gpt-5.6-luna')).toBe(24 * HOUR);
		// A configured retention is not sent to GPT-6, so it does not change the assumed lifetime.
		expect(
			getPromptCacheRetentionMs(
				{ enabled: true, openai: { promptCacheRetention: '24h' } },
				'openai/gpt-6.1-sol',
			),
		).toBe(30 * 60_000);
		expect(
			getPromptCacheRetentionMs(
				{ enabled: true, openai: { promptCacheRetention: 'in_memory' } },
				'openai/gpt-6-luna',
			),
		).toBe(30 * 60_000);
		// Up to GPT-5.6 a configured retention still decides.
		expect(
			getPromptCacheRetentionMs(
				{ enabled: true, openai: { promptCacheRetention: 'in_memory' } },
				'openai/gpt-5.6-luna',
			),
		).toBe(HOUR);
	});

	it('falls back to one hour for other providers', () => {
		expect(getPromptCacheRetentionMs({ enabled: true }, 'google/gemini-2.5-flash')).toBe(HOUR);
	});
});

describe('applyBedrockCachePoints', () => {
	const BEDROCK_CACHE_POINT = { amazonBedrock: { cachePoint: { type: 'default' } } };

	it('adds a cache point to a marked message and to a marked content part', () => {
		const { messages } = applyBedrockCachePoints({
			system: plainSystem,
			modelId: 'aws-bedrock/eu.anthropic.claude-sonnet-4-6',
			messages: [
				makeUserMessage('first', ANTHROPIC_CACHE_CONTROL),
				{
					role: 'user',
					content: [
						{ type: 'text', text: 'plain' },
						{ type: 'text', text: 'marked', providerOptions: ANTHROPIC_CACHE_CONTROL },
					],
				},
			],
		});

		expect(messages).toEqual([
			makeUserMessage('first', { ...ANTHROPIC_CACHE_CONTROL, ...BEDROCK_CACHE_POINT }),
			{
				role: 'user',
				content: [
					{ type: 'text', text: 'plain' },
					{
						type: 'text',
						text: 'marked',
						providerOptions: { ...ANTHROPIC_CACHE_CONTROL, ...BEDROCK_CACHE_POINT },
					},
				],
			},
		]);
	});
});
