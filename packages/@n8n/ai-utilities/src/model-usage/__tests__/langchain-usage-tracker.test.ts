import { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import type { ChatGeneration, LLMResult } from '@langchain/core/outputs';
import type { ModelUsageNodeRecord } from 'n8n-workflow';

import { LangChainUsageTracker, type LangChainUsageTarget } from '../langchain-usage-tracker';

const STARTED_AT = new Date('2026-12-11T10:00:00.000Z');
const FINISHED_AT = new Date('2026-12-11T10:00:02.000Z');

const chatResult = (message: AIMessage | AIMessageChunk): LLMResult => {
	const generation: ChatGeneration = { text: '', message };
	return { generations: [[generation]] };
};

describe('LangChainUsageTracker', () => {
	let records: ModelUsageNodeRecord[];
	let target: LangChainUsageTarget;
	let tracker: LangChainUsageTracker;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(STARTED_AT);
		records = [];
		target = {
			sink: { write: (record) => records.push(record) },
			context: { callerType: 'node', workflowId: 'wf-1', nodeName: 'Model' },
			credential: { id: 'cred-1' },
		};
		tracker = new LangChainUsageTracker();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	const endRun = (output: LLMResult, runTarget = target) => {
		vi.setSystemTime(FINISHED_AT);
		tracker.end(output, 'run-1', runTarget);
	};

	it('reports the usage of a chat message with the run start and the node context', () => {
		tracker.start('run-1', { ls_provider: 'openai', ls_model_name: 'gpt-5' });

		endRun(
			chatResult(
				new AIMessage({
					content: 'hi',
					id: 'chatcmpl-123',
					response_metadata: { model_name: 'gpt-5-2026-01-01' },
					usage_metadata: {
						input_tokens: 100,
						output_tokens: 40,
						total_tokens: 140,
						input_token_details: { cache_read: 60, cache_creation: 10 },
						output_token_details: { reasoning: 25 },
					},
				}),
			),
		);

		expect(records).toEqual([
			expect.objectContaining({
				provider: 'openai',
				model: 'gpt-5-2026-01-01',
				providerResponseId: 'chatcmpl-123',
				inputTokens: 100,
				outputTokens: 40,
				reasoningTokens: 25,
				cacheReadTokens: 60,
				cacheWriteTokens: 10,
				startedAt: STARTED_AT,
				finishedAt: FINISHED_AT,
				capturedBy: 'langchain',
				credential: { id: 'cred-1' },
				context: { callerType: 'node', workflowId: 'wf-1', nodeName: 'Model' },
			}),
		]);
	});

	it('reports the cache writes with the 1-hour lifetime of an Anthropic response', () => {
		tracker.start('run-1', { ls_provider: 'anthropic', ls_model_name: 'claude-x' });

		// LangChain's Anthropic adapter keeps this count only in the raw usage of the response.
		endRun(
			chatResult(
				new AIMessage({
					content: 'hi',
					response_metadata: {
						model_provider: 'anthropic',
						usage: {
							cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 6 },
						},
					},
					usage_metadata: {
						input_tokens: 100,
						output_tokens: 5,
						total_tokens: 105,
						input_token_details: { cache_creation: 10 },
					},
				}),
			),
		);

		expect(records).toEqual([
			expect.objectContaining({ cacheWriteTokens: 10, cacheWriteLongTtlTokens: 6 }),
		]);
	});

	it('reports a streamed run from its message chunk', () => {
		tracker.start('run-1');

		endRun(
			chatResult(
				new AIMessageChunk({
					content: 'hi',
					response_metadata: { model_name: 'claude-sonnet-5-5' },
					usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
				}),
			),
		);

		expect(records).toEqual([
			expect.objectContaining({ model: 'claude-sonnet-5-5', inputTokens: 10, outputTokens: 5 }),
		]);
	});

	it('reports a call with several choices once, because each choice carries the whole usage', () => {
		tracker.start('run-1');
		const usage = { input_tokens: 10, output_tokens: 8, total_tokens: 18 };
		const choice = (text: string): ChatGeneration => ({
			text,
			message: new AIMessage({ content: text, usage_metadata: usage }),
		});

		endRun({ generations: [[choice('a'), choice('b')]] });

		expect(records).toHaveLength(1);
		expect(records[0].outputTokens).toBe(8);
	});

	it('takes the provider of the target over the one that LangChain reports', () => {
		tracker.start('run-1', { ls_provider: 'openai' });

		endRun(
			chatResult(
				new AIMessage({
					content: '',
					usage_metadata: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
				}),
			),
			{ ...target, provider: 'deepseek' },
		);

		expect(records[0].provider).toBe('deepseek');
	});

	it('counts reasoning tokens that an integration leaves out of the output as output', () => {
		tracker.start('run-1');

		// Gemini reports reasoning in the total only.
		endRun(
			chatResult(
				new AIMessage({
					content: '',
					usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 25 },
				}),
			),
		);

		expect(records[0].outputTokens).toBe(15);
	});

	describe('Bedrock Converse, which leaves cached tokens out of the input but not out of the total', () => {
		// Bedrock usage: 100 uncached input, 600 cache reads, 50 cache writes, 40 output.
		const bedrockUsage = {
			inputTokens: 100,
			outputTokens: 40,
			totalTokens: 790,
			cacheReadInputTokens: 600,
			cacheWriteInputTokens: 50,
		};
		const usageMetadata = { input_tokens: 100, output_tokens: 40, total_tokens: 790 };
		const expected = {
			provider: 'aws-bedrock',
			inputTokens: 750,
			outputTokens: 40,
			cacheReadTokens: 600,
			cacheWriteTokens: 50,
		};

		it('counts the cached tokens as input of a response, not as output', () => {
			tracker.start('run-1', { ls_provider: 'amazon_bedrock' });

			endRun(
				chatResult(
					new AIMessage({
						content: 'hi',
						response_metadata: { usage: bedrockUsage, model_provider: 'bedrock-converse' },
						usage_metadata: usageMetadata,
					}),
				),
			);

			expect(records).toEqual([expect.objectContaining(expected)]);
		});

		it('counts the cached tokens as input of a stream, not as output', () => {
			tracker.start('run-1', { ls_provider: 'amazon_bedrock' });

			endRun(
				chatResult(
					new AIMessageChunk({
						content: 'hi',
						response_metadata: {
							metadata: { usage: bedrockUsage },
							model_provider: 'bedrock-converse',
						},
						usage_metadata: usageMetadata,
					}),
				),
			);

			expect(records).toEqual([expect.objectContaining(expected)]);
		});
	});

	it('keeps the output tokens when an integration reports no total', () => {
		tracker.start('run-1');
		const usage = { input_tokens: 10, output_tokens: 5 } as AIMessage['usage_metadata'];

		endRun(chatResult(new AIMessage({ content: '', usage_metadata: usage })));

		expect(records[0].outputTokens).toBe(5);
	});

	it('reports a text completion run from the token usage of the run output', () => {
		tracker.start('run-1', { ls_provider: 'openai', ls_model_name: 'gpt-3.5-turbo-instruct' });

		endRun({
			generations: [[{ text: 'hi' }]],
			llmOutput: { tokenUsage: { promptTokens: 7, completionTokens: 3 } },
		});

		expect(records).toEqual([
			expect.objectContaining({
				provider: 'openai',
				model: 'gpt-3.5-turbo-instruct',
				inputTokens: 7,
				outputTokens: 3,
			}),
		]);
	});

	it('reports nothing for a run without usage', () => {
		tracker.start('run-1');

		endRun(chatResult(new AIMessage({ content: 'hi' })));

		expect(records).toEqual([]);
	});

	it('forgets a discarded run, so a later end has no start time', () => {
		tracker.start('run-1');
		tracker.discard('run-1');

		endRun(
			chatResult(
				new AIMessage({
					content: '',
					usage_metadata: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
				}),
			),
		);

		expect(records[0].startedAt).toBeUndefined();
	});

	it('does not wait for an async sink, and keeps its failure out of the process', async () => {
		const unhandled = vi.fn();
		process.on('unhandledRejection', unhandled);
		tracker.start('run-1');
		const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };

		endRun(chatResult(new AIMessage({ content: '', usage_metadata: usage })), {
			...target,
			sink: { write: async () => await Promise.reject(new Error('sink failed')) },
		});
		// Real timers, so the rejection gets a turn of the event loop to surface.
		vi.useRealTimers();
		await new Promise((resolve) => setImmediate(resolve));
		process.off('unhandledRejection', unhandled);

		expect(unhandled).not.toHaveBeenCalled();
	});

	it('never throws, also when the sink throws or the output is malformed', () => {
		tracker.start('run-1');
		const throwingSink = {
			write: () => {
				throw new Error('sink failed');
			},
		};
		const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };

		expect(() =>
			endRun(chatResult(new AIMessage({ content: '', usage_metadata: usage })), {
				...target,
				sink: throwingSink,
			}),
		).not.toThrow();
		expect(() => endRun({ generations: undefined } as unknown as LLMResult)).not.toThrow();
	});
});
