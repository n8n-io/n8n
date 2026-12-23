import { convertArrayToReadableStream, MockLanguageModelV3, MockLanguageModelV4 } from 'ai/test';
import { mock } from 'vitest-mock-extended';

import type { StreamWriterGuard } from '../../streaming/stream-writer-guard';
import type { RunServices } from '../run-output-sink';
import { StreamSink } from '../stream-sink';

type MockStreamResult = Awaited<ReturnType<MockLanguageModelV3['doStream']>>;
type MockStreamPart = MockStreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const USAGE: Extract<MockStreamPart, { type: 'finish' }>['usage'] = {
	inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 5, text: 5, reasoning: 0 },
};

function makeEmptyTurn(): MockStreamResult {
	return {
		stream: convertArrayToReadableStream([{ type: 'stream-start', warnings: [] }]),
	};
}

function makeTextTurn(text: string): MockStreamResult {
	const parts: MockStreamPart[] = [
		{ type: 'stream-start', warnings: [] },
		{ type: 'text-start', id: 'txt-1' },
		{ type: 'text-delta', id: 'txt-1', delta: text },
		{ type: 'text-end', id: 'txt-1' },
		{ type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: USAGE },
	];
	return { stream: convertArrayToReadableStream(parts) };
}

describe('StreamSink', () => {
	it.each([true, false])('keeps native URL citations only when requested (%s)', async (enabled) => {
		const source = {
			type: 'source',
			sourceType: 'url',
			id: 'provider-id',
			url: 'https://example.org/docs',
			title: 'Docs',
			providerMetadata: { example: { index: 'private' } },
		} as const;
		const text = 'See [Docs](https://example.org/docs).';
		const model = new MockLanguageModelV4({
			doStream: {
				stream: convertArrayToReadableStream([
					{ type: 'stream-start', warnings: [] },
					{ ...source, url: 'https://unused.example.org' },
					{ type: 'text-start', id: 'txt' },
					{ type: 'text-delta', id: 'txt', delta: text },
					{
						type: 'text-end',
						id: 'txt',
						citations: [
							{ source, citedText: 'private' },
							{ source: { ...source, url: 'https://example.net/a(b)', title: 'Other' } },
							{ source: { ...source, url: 'file:///other' } },
						],
					},
					{ type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: USAGE },
				]),
			},
		});
		const reported: Array<{ url: string; title?: string }> = [];
		const guard = mock<StreamWriterGuard>();
		const sink = new StreamSink(guard, { modelId: 'mock/scripted' } as RunServices, {
			onWebSources: enabled ? (links) => reported.push(...links) : undefined,
		});
		await sink.callModel({
			model,
			system: [],
			messages: [{ role: 'user', content: 'hello' }],
			abortSignal: new AbortController().signal,
			hasTools: false,
			aiTools: {},
			aiSdkOptions: {},
		});
		const output = guard.write.mock.calls
			.map(([c]) => (c.type === 'text-delta' ? c.delta : ''))
			.join('');
		expect(output).toBe(enabled ? `${text} [example.net](<https://example.net/a(b)>)` : text);
		expect(reported).toEqual(
			enabled
				? [
						{ url: 'https://example.org/docs', title: 'Docs' },
						{ url: 'https://example.net/a(b)', title: 'Other' },
					]
				: [],
		);
	});

	it('emits model input and output check lifecycle chunks', async () => {
		const write = vi.fn<StreamWriterGuard['write']>().mockResolvedValue(undefined);
		const sink = new StreamSink(
			{ write } as unknown as StreamWriterGuard,
			{ modelId: 'mock/scripted' } as RunServices,
			undefined,
		);

		await sink.emitModelCheck('input', 'start');
		await sink.emitModelCheck('input', 'end');
		await sink.emitModelCheck('output', 'start');
		await sink.emitModelCheck('output', 'end');

		expect(write.mock.calls.map(([chunk]) => chunk)).toEqual([
			{ type: 'model-input-check-start' },
			{ type: 'model-input-check-end' },
			{ type: 'model-output-check-start' },
			{ type: 'model-output-check-end' },
		]);
	});

	it('retries an empty model stream without forwarding its error', async () => {
		const model = new MockLanguageModelV3({
			provider: 'mock',
			modelId: 'scripted',
			doStream: [makeEmptyTurn(), makeTextTurn('recovered response')],
		});
		const write = vi.fn<StreamWriterGuard['write']>().mockResolvedValue(undefined);
		const guard = { write } as unknown as StreamWriterGuard;
		const sink = new StreamSink(guard, { modelId: 'mock/scripted' } as RunServices, {
			modelStreamIdleTimeoutMs: 0,
			smoothStream: false,
		});

		const result = await sink.callModel({
			model,
			system: [],
			messages: [{ role: 'user', content: 'hello' }],
			abortSignal: new AbortController().signal,
			hasTools: false,
			aiTools: {},
			aiSdkOptions: {},
		});

		expect(result.newMessages).toEqual([
			{ role: 'assistant', content: [{ type: 'text', text: 'recovered response' }] },
		]);
		expect(write.mock.calls.some(([chunk]) => chunk.type === 'error')).toBe(false);
		expect(model.doStreamCalls).toHaveLength(2);
	});

	it('preserves the no-output error after one retry', async () => {
		const model = new MockLanguageModelV3({
			provider: 'mock',
			modelId: 'scripted',
			doStream: [makeEmptyTurn(), makeEmptyTurn()],
		});
		const sink = new StreamSink(
			{ write: async () => {} } as unknown as StreamWriterGuard,
			{ modelId: 'mock/scripted' } as RunServices,
			{ modelStreamIdleTimeoutMs: 0, smoothStream: false },
		);

		await expect(
			sink.callModel({
				model,
				system: [],
				messages: [{ role: 'user', content: 'hello' }],
				abortSignal: new AbortController().signal,
				hasTools: false,
				aiTools: {},
				aiSdkOptions: {},
			}),
		).rejects.toHaveProperty('name', 'AI_NoOutputGeneratedError');
		expect(model.doStreamCalls).toHaveLength(2);
	});

	it('does not snapshot buffered text that an after-model check has not released', async () => {
		const model = new MockLanguageModelV3({
			provider: 'mock',
			modelId: 'scripted',
			doStream: makeTextTurn('unchecked reply'),
		});
		const write = vi.fn<StreamWriterGuard['write']>().mockResolvedValue(undefined);
		const sink = new StreamSink(
			{ write } as unknown as StreamWriterGuard,
			{ modelId: 'mock/scripted' } as RunServices,
			{ modelStreamIdleTimeoutMs: 0, smoothStream: false },
		);
		sink.setModelOutputBuffering(true);

		await sink.callModel({
			model,
			system: [],
			messages: [{ role: 'user', content: 'hello' }],
			abortSignal: new AbortController().signal,
			hasTools: false,
			aiTools: {},
			aiSdkOptions: {},
		});

		expect(sink.getAbortSnapshot()).toBeUndefined();
		expect(write.mock.calls.some(([chunk]) => chunk.type === 'text-delta')).toBe(false);

		await sink.releaseBufferedModelOutput({ action: 'allow' });

		expect(sink.getAbortSnapshot()).toEqual({
			role: 'assistant',
			content: [{ type: 'text', text: 'unchecked reply' }],
		});
	});
});
