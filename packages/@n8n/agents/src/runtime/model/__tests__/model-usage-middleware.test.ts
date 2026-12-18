import {
	runWithModelCallContext,
	setModelUsageSink,
	type ModelUsageRecord,
} from '@n8n/ai-utilities/model-usage';
import { generateText, streamText } from 'ai';
import { convertArrayToReadableStream, MockLanguageModelV3 } from 'ai/test';

import { withModelUsageReporting } from '../model-usage-middleware';

type MockStreamResult = Awaited<ReturnType<MockLanguageModelV3['doStream']>>;
type MockGenerateResult = Awaited<ReturnType<MockLanguageModelV3['doGenerate']>>;
type MockStreamPart = MockStreamResult['stream'] extends ReadableStream<infer P> ? P : never;
type CallUsage = MockGenerateResult['usage'];

const usage: CallUsage = {
	inputTokens: { total: 120, noCache: 20, cacheRead: 90, cacheWrite: 10 },
	outputTokens: { total: 7, text: 7, reasoning: 0 },
};
const noUsage: CallUsage = {
	inputTokens: {
		total: undefined,
		noCache: undefined,
		cacheRead: undefined,
		cacheWrite: undefined,
	},
	outputTokens: { total: undefined, text: undefined, reasoning: undefined },
};
const finishReason = { unified: 'stop' as const, raw: 'stop' };

const generateResult = (callUsage: CallUsage = usage): MockGenerateResult => ({
	content: [{ type: 'text', text: 'OK' }],
	finishReason,
	usage: callUsage,
	warnings: [],
	response: { id: 'msg_1', modelId: 'claude-x-20260101', timestamp: new Date() },
});

const streamParts = (callUsage: CallUsage = usage): MockStreamPart[] => [
	{ type: 'stream-start', warnings: [] },
	{ type: 'response-metadata', id: 'msg_2', modelId: 'claude-x-20260101' },
	{ type: 'text-start', id: 'txt-1' },
	{ type: 'text-delta', id: 'txt-1', delta: 'OK' },
	{ type: 'text-end', id: 'txt-1' },
	{ type: 'finish', finishReason, usage: callUsage },
];

const mockModel = (callUsage: CallUsage = usage) =>
	new MockLanguageModelV3({
		provider: 'proxy.chat',
		modelId: 'claude-x',
		doGenerate: async () => generateResult(callUsage),
		doStream: async () => ({ stream: convertArrayToReadableStream(streamParts(callUsage)) }),
	});

describe('withModelUsageReporting', () => {
	let records: ModelUsageRecord[];

	beforeEach(() => {
		records = [];
		setModelUsageSink({ write: (record) => records.push(record) });
	});

	afterEach(() => setModelUsageSink(undefined));

	it('reports a generated call with the configured provider and the answering model', async () => {
		await generateText({
			model: withModelUsageReporting(mockModel(), 'anthropic', { id: 'cred-1' }),
			prompt: 'hi',
		});

		expect(records).toEqual([
			expect.objectContaining({
				provider: 'anthropic',
				model: 'claude-x-20260101',
				providerResponseId: 'msg_1',
				inputTokens: 120,
				outputTokens: 7,
				cacheReadTokens: 90,
				cacheWriteTokens: 10,
				capturedBy: 'ai-sdk',
				credential: { id: 'cred-1' },
			}),
		]);
	});

	it('reports a streamed call when its stream finishes', async () => {
		const result = streamText({ model: withModelUsageReporting(mockModel()), prompt: 'hi' });
		await result.consumeStream();

		expect(records).toEqual([
			expect.objectContaining({
				provider: 'proxy',
				model: 'claude-x-20260101',
				providerResponseId: 'msg_2',
				inputTokens: 120,
			}),
		]);
	});

	it('reports the reasoning tokens of a generated and of a streamed call', async () => {
		const withReasoning: CallUsage = {
			...usage,
			outputTokens: { total: 47, text: 7, reasoning: 40 },
		};

		await generateText({
			model: withModelUsageReporting(mockModel(withReasoning)),
			prompt: 'hi',
		});
		const result = streamText({
			model: withModelUsageReporting(mockModel(withReasoning)),
			prompt: 'hi',
		});
		await result.consumeStream();

		expect(records).toEqual([
			expect.objectContaining({ outputTokens: 47, reasoningTokens: 40 }),
			expect.objectContaining({ outputTokens: 47, reasoningTokens: 40 }),
		]);
	});

	it('reports the cache writes with the 1-hour lifetime from the raw Anthropic usage', async () => {
		const withLongTtlWrites: CallUsage = {
			...usage,
			raw: { cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 6 } },
		};

		await generateText({
			model: withModelUsageReporting(mockModel(withLongTtlWrites)),
			prompt: 'hi',
		});
		const result = streamText({
			model: withModelUsageReporting(mockModel(withLongTtlWrites)),
			prompt: 'hi',
		});
		await result.consumeStream();
		await generateText({ model: withModelUsageReporting(mockModel()), prompt: 'hi' });

		expect(records).toEqual([
			expect.objectContaining({ cacheWriteTokens: 10, cacheWriteLongTtlTokens: 6 }),
			expect.objectContaining({ cacheWriteTokens: 10, cacheWriteLongTtlTokens: 6 }),
			expect.objectContaining({ cacheWriteTokens: 10, cacheWriteLongTtlTokens: undefined }),
		]);
	});

	it('gives the record the context of the call scope', async () => {
		const context = { callerType: 'agent' as const, agentId: 'agent-1', threadId: 'thread-1' };

		await runWithModelCallContext(context, async () => {
			await generateText({ model: withModelUsageReporting(mockModel()), prompt: 'hi' });
		});

		expect(records[0].context).toEqual(context);
	});

	it('reports nothing for a call without usage', async () => {
		await generateText({ model: withModelUsageReporting(mockModel(noUsage)), prompt: 'hi' });

		expect(records).toEqual([]);
	});

	it('reports 0 for the token count that a call leaves out', async () => {
		const onlyInput: CallUsage = {
			...noUsage,
			inputTokens: { ...noUsage.inputTokens, total: 10 },
		};
		const onlyOutput: CallUsage = {
			...noUsage,
			outputTokens: { ...noUsage.outputTokens, total: 5 },
		};

		await generateText({ model: withModelUsageReporting(mockModel(onlyInput)), prompt: 'hi' });
		await generateText({ model: withModelUsageReporting(mockModel(onlyOutput)), prompt: 'hi' });

		expect(records).toEqual([
			expect.objectContaining({ inputTokens: 10, outputTokens: 0 }),
			expect.objectContaining({ inputTokens: 0, outputTokens: 5 }),
		]);
	});

	it('names the configured model when the response names none', async () => {
		const model = new MockLanguageModelV3({
			provider: 'proxy.chat',
			modelId: 'claude-x',
			doGenerate: async () => ({ ...generateResult(), response: { timestamp: new Date() } }),
			doStream: async () => ({
				stream: convertArrayToReadableStream([
					{ type: 'stream-start', warnings: [] },
					{ type: 'response-metadata' },
					{ type: 'finish', finishReason, usage },
				]),
			}),
		});
		const wrapped = withModelUsageReporting(model);

		await generateText({ model: wrapped, prompt: 'hi' });
		await streamText({ model: wrapped, prompt: 'hi' }).consumeStream();

		expect(records).toEqual([
			expect.objectContaining({ model: 'claude-x', providerResponseId: undefined }),
			expect.objectContaining({ model: 'claude-x', providerResponseId: undefined }),
		]);
	});

	it('does not change the text, the stream or the errors of the model', async () => {
		const plain = await generateText({ model: mockModel(), prompt: 'hi' });
		const wrapped = await generateText({
			model: withModelUsageReporting(mockModel()),
			prompt: 'hi',
		});
		expect(wrapped.text).toBe(plain.text);

		const streamed = streamText({ model: withModelUsageReporting(mockModel()), prompt: 'hi' });
		expect(await streamed.text).toBe('OK');

		const failing = new MockLanguageModelV3({
			doGenerate: async () => {
				throw new Error('provider failed');
			},
		});
		await expect(
			generateText({ model: withModelUsageReporting(failing), prompt: 'hi', maxRetries: 0 }),
		).rejects.toThrow('provider failed');
	});

	it('keeps the call going when the sink throws', async () => {
		setModelUsageSink({
			write: () => {
				throw new Error('sink failed');
			},
		});

		const result = await generateText({
			model: withModelUsageReporting(mockModel()),
			prompt: 'hi',
		});

		expect(result.text).toBe('OK');
	});

	it('wraps a model once, so each call is reported once', async () => {
		const model = withModelUsageReporting(withModelUsageReporting(mockModel()));

		await generateText({ model, prompt: 'hi' });

		expect(records).toHaveLength(1);
	});

	it('leaves the model unwrapped while no sink is set', () => {
		setModelUsageSink(undefined);
		const model = mockModel();

		expect(withModelUsageReporting(model)).toBe(model);
	});

	describe('a stopped stream', () => {
		// Anthropic sends its usage as the stream grows: input and cache at the start,
		// cumulative output in each delta.
		const stoppedParts: MockStreamPart[] = [
			{ type: 'stream-start', warnings: [] },
			{ type: 'response-metadata', id: 'msg_3', modelId: 'claude-x-20260101' },
			{
				type: 'raw',
				rawValue: {
					type: 'message_start',
					message: {
						usage: {
							input_tokens: 20,
							cache_read_input_tokens: 80,
							cache_creation_input_tokens: 0,
							output_tokens: 1,
						},
					},
				},
			},
			{ type: 'text-start', id: 'txt-1' },
			{ type: 'raw', rawValue: { type: 'message_delta', usage: { output_tokens: 9 } } },
			{ type: 'text-delta', id: 'txt-1', delta: 'Hel' },
		];

		const streamingModel = (stream: () => ReadableStream<MockStreamPart>) => {
			let options: Parameters<MockLanguageModelV3['doStream']>[0] | undefined;
			const model = new MockLanguageModelV3({
				provider: 'anthropic.messages',
				modelId: 'claude-x',
				doStream: async (callOptions) => {
					options = callOptions;
					return { stream: stream() };
				},
			});
			return { model, providerOptions: () => options };
		};

		const anthropicModel = (stream: () => ReadableStream<MockStreamPart>) => {
			const { model, providerOptions } = streamingModel(stream);
			const wrapped = withModelUsageReporting(
				model,
				'anthropic',
				{ id: 'cred-1' },
				'anthropic/claude-x',
			) as MockLanguageModelV3;
			return { wrapped, providerOptions };
		};

		const recovered = expect.objectContaining({
			provider: 'anthropic',
			model: 'claude-x-20260101',
			providerResponseId: 'msg_3',
			inputTokens: 100,
			outputTokens: 9,
			cacheReadTokens: 80,
			cacheWriteTokens: 0,
			credential: { id: 'cred-1' },
		});

		it('reports the usage streamed so far when the consumer stops the stream', async () => {
			const { wrapped } = anthropicModel(() => convertArrayToReadableStream(stoppedParts));
			const { stream } = await wrapped.doStream({ prompt: [] } as never);
			const reader = stream.getReader();

			const seen: string[] = [];
			for (let i = 0; i < 4; i++) seen.push((await reader.read()).value?.type ?? 'done');
			await reader.cancel();

			expect(seen).toEqual(['stream-start', 'response-metadata', 'text-start', 'text-delta']);
			expect(records).toEqual([recovered]);
		});

		it('reports nothing when the consumer stops the stream before any usage arrives', async () => {
			const { wrapped } = anthropicModel(() =>
				convertArrayToReadableStream(stoppedParts.filter((part) => part.type !== 'raw')),
			);
			const { stream } = await wrapped.doStream({ prompt: [] } as never);
			const reader = stream.getReader();

			await reader.read();
			await reader.cancel();

			expect(records).toEqual([]);
		});

		it('reports the usage streamed so far when the provider stream fails, and keeps the error', async () => {
			const { wrapped } = anthropicModel(() => {
				// Fails after the parts are read, as an aborted request does.
				let index = 0;
				return new ReadableStream<MockStreamPart>({
					pull(controller) {
						if (index < stoppedParts.length) controller.enqueue(stoppedParts[index++]);
						else controller.error(new Error('aborted'));
					},
				});
			});
			const { stream } = await wrapped.doStream({ prompt: [] } as never);
			const reader = stream.getReader();

			await expect(
				(async () => {
					while (!(await reader.read()).done) {}
				})(),
			).rejects.toThrow('aborted');
			expect(records).toEqual([recovered]);
		});

		it('asks the provider for raw chunks but keeps them out of a stream that did not ask for them', async () => {
			const { wrapped, providerOptions } = anthropicModel(() =>
				convertArrayToReadableStream(streamParts()),
			);

			const result = streamText({ model: wrapped, prompt: 'hi' });
			const parts: string[] = [];
			for await (const part of result.fullStream) parts.push(part.type);

			expect(providerOptions()?.includeRawChunks).toBe(true);
			expect(parts).not.toContain('raw');
		});

		it('keeps the raw chunks for a caller that asked for them', async () => {
			const { wrapped } = anthropicModel(() => convertArrayToReadableStream(stoppedParts));
			const { stream } = await wrapped.doStream({ prompt: [], includeRawChunks: true } as never);

			const types: string[] = [];
			const reader = stream.getReader();
			for (let next = await reader.read(); !next.done; next = await reader.read()) {
				types.push(next.value.type);
			}

			expect(types.filter((type) => type === 'raw')).toHaveLength(2);
		});

		it('reports a finished stream once, from its finish part', async () => {
			const { wrapped } = anthropicModel(() =>
				convertArrayToReadableStream([...stoppedParts, ...streamParts().slice(-1)]),
			);

			await streamText({ model: wrapped, prompt: 'hi' }).consumeStream();

			expect(records).toHaveLength(1);
			expect(records[0].inputTokens).toBe(120);
		});

		it('does not ask a provider without streamed usage for raw chunks', async () => {
			const { model, providerOptions } = streamingModel(() =>
				convertArrayToReadableStream(streamParts()),
			);
			const wrapped = withModelUsageReporting(model, 'openai', undefined, 'openai/gpt-5');

			await streamText({ model: wrapped, prompt: 'hi' }).consumeStream();

			expect(providerOptions()?.includeRawChunks).toBeFalsy();
			expect(records).toHaveLength(1);
		});
	});
});
