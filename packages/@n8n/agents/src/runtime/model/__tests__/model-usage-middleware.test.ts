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
});
