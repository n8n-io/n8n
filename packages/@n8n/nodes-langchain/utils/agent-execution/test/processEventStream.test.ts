import type { MessageContent, ToolCall } from '@langchain/core/messages';
import { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import type { StreamEvent } from '@langchain/core/types/stream';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { IterableReadableStream } from '@langchain/core/utils/stream';
import type { IExecuteFunctions } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { processEventStream } from '../processEventStream';

function toStream(events: StreamEvent[]): IterableReadableStream<StreamEvent> {
	return (async function* () {
		for (const event of events) {
			yield event;
		}
	})() as unknown as IterableReadableStream<StreamEvent>;
}

// Real message instances, because the code reads `.text` — a getter a plain object lacks
function streamChunk(content: MessageContent): StreamEvent {
	return {
		event: 'on_chat_model_stream',
		data: { chunk: new AIMessageChunk({ content }) },
	} as unknown as StreamEvent;
}

function modelEnd(fields: { content: MessageContent; tool_calls?: ToolCall[] }): StreamEvent {
	return {
		event: 'on_chat_model_end',
		data: { output: new AIMessage(fields) },
	} as unknown as StreamEvent;
}

describe('processEventStream', () => {
	let ctx: IExecuteFunctions;

	beforeEach(() => {
		ctx = mock<IExecuteFunctions>();
	});

	it('streams a plain final answer and returns it as output', async () => {
		const result = await processEventStream(
			ctx,
			toStream([streamChunk('All '), streamChunk('done!'), modelEnd({ content: 'All done!' })]),
			0,
		);

		expect(result.output).toBe('All done!');
		expect(result.toolCalls).toBeUndefined();
		expect(ctx.sendChunk).toHaveBeenCalledWith('item', 0, 'All ');
		expect(ctx.sendChunk).toHaveBeenCalledWith('item', 0, 'done!');
		expect(ctx.sendChunk).toHaveBeenCalledWith('end', 0);
	});

	it('waits for each chunk, including the final suffix and end', async () => {
		const events: string[] = [];
		ctx.sendChunk = vi.fn(async (type, _index, content) => {
			const label = type === 'item' ? String(content) : type;
			events.push('start ' + label);
			await new Promise<void>((resolve) => setImmediate(resolve));
			events.push('finish ' + label);
		});

		await processEventStream(
			ctx,
			toStream([streamChunk('hello'), streamChunk('world')]),
			0,
			(text) => text + '!',
		);

		expect(events).toEqual([
			'start hello',
			'finish hello',
			'start world',
			'finish world',
			'start !',
			'finish !',
			'start end',
			'finish end',
		]);
	});

	it('keeps reading the model while a chunk is pending and waits for delivery on error', async () => {
		const delivered: string[] = [];
		ctx.sendChunk = vi.fn(async (type) => {
			await new Promise<void>((resolve) => setImmediate(resolve));
			delivered.push(type);
		});
		async function* events() {
			yield streamChunk('hello');
			delivered.push('model failed');
			throw new Error('Model failed');
		}

		await expect(
			processEventStream(ctx, events() as IterableReadableStream<StreamEvent>, 0),
		).rejects.toThrow('Model failed');
		expect(delivered).toEqual(['model failed', 'item']);
	});

	it('reports failed delivery without waiting for another model event', async () => {
		const resume = createDeferredPromise();
		async function* events() {
			yield streamChunk('hello');
			await resume.promise;
			yield streamChunk('later');
		}
		ctx.sendChunk = vi.fn().mockRejectedValue(new Error('Delivery failed'));
		const stream = processEventStream(ctx, events() as IterableReadableStream<StreamEvent>, 0);
		const rejected = vi.fn();
		const result = stream.catch(rejected);

		await new Promise<void>((resolve) => setImmediate(resolve));
		const failedBeforeNextEvent = rejected.mock.calls.length;
		resume.resolve();
		await result;

		expect(failedBeforeNextEvent).toBe(1);
		expect(rejected).toHaveBeenCalledWith(new Error('Delivery failed'));
		expect(ctx.sendChunk).toHaveBeenCalledTimes(1);
	});

	it('keeps the model error when an outstanding delivery also fails', async () => {
		const modelError = new Error('Model failed');
		async function* events() {
			yield streamChunk('hello');
			throw modelError;
		}
		ctx.sendChunk = vi.fn(async () => {
			await new Promise<void>((resolve) => setImmediate(resolve));
			throw new Error('Delivery failed');
		});

		await expect(
			processEventStream(ctx, events() as IterableReadableStream<StreamEvent>, 0),
		).rejects.toBe(modelError);
	});

	it('propagates a failed chunk without sending the rest of the response', async () => {
		ctx.sendChunk = vi.fn(async (type) => {
			if (type === 'item') throw new Error('Delivery failed');
		});

		await expect(
			processEventStream(ctx, toStream([streamChunk('hello'), streamChunk('later')]), 0),
		).rejects.toThrow('Delivery failed');
		expect(ctx.sendChunk).toHaveBeenCalledTimes(1);
		expect(ctx.sendChunk).toHaveBeenCalledWith('item', 0, 'hello');
	});

	it('collects tool calls from a turn that only requests tools', async () => {
		const result = await processEventStream(
			ctx,
			toStream([
				modelEnd({
					content: '',
					tool_calls: [{ name: 'create_repair_order', args: { room: '1101' }, id: 'call-1' }],
				}),
			]),
			0,
		);

		expect(result.toolCalls).toHaveLength(1);
		expect(result.toolCalls?.[0]).toMatchObject({
			tool: 'create_repair_order',
			toolInput: { room: '1101' },
			toolCallId: 'call-1',
		});
	});

	it('extracts text from content blocks rather than the whole block array', async () => {
		const result = await processEventStream(
			ctx,
			toStream([
				streamChunk([
					{ type: 'text', text: 'Room 1101' },
					{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } },
				]),
				modelEnd({ content: [{ type: 'text', text: 'Room 1101' }] }),
			]),
			0,
		);

		expect(result.output).toBe('Room 1101');
		expect(ctx.sendChunk).toHaveBeenCalledWith('item', 0, 'Room 1101');
	});

	describe('mixed text + tool_use turns', () => {
		it('keeps the tool call when the turn also produced text', async () => {
			const result = await processEventStream(
				ctx,
				toStream([
					streamChunk([{ type: 'text', text: 'Room 1101' }]),
					modelEnd({
						content: [
							{ type: 'text', text: 'Room 1101' },
							{ type: 'tool_use', id: 'call-1', name: 'create_repair_order', input: {} },
						],
						tool_calls: [{ name: 'create_repair_order', args: { room: '1101' }, id: 'call-1' }],
					}),
				]),
				0,
			);

			expect(result.toolCalls).toHaveLength(1);
			expect(result.toolCalls?.[0].tool).toBe('create_repair_order');
		});

		it('records log as text, not the raw content-block array', async () => {
			const result = await processEventStream(
				ctx,
				toStream([
					modelEnd({
						content: [
							{ type: 'text', text: 'Room 1101' },
							{ type: 'tool_use', id: 'call-1', name: 'create_repair_order', input: {} },
						],
						tool_calls: [{ name: 'create_repair_order', args: { room: '1101' }, id: 'call-1' }],
					}),
				]),
				0,
			);

			expect(typeof result.toolCalls?.[0].log).toBe('string');
			expect(result.toolCalls?.[0].log).toBe('Room 1101');
		});

		it('falls back to a generated log when the turn produced no text', async () => {
			const result = await processEventStream(
				ctx,
				toStream([
					modelEnd({
						content: [],
						tool_calls: [{ name: 'create_repair_order', args: { room: '1101' }, id: 'call-1' }],
					}),
				]),
				0,
			);

			expect(result.toolCalls?.[0].log).toBe(
				'Calling create_repair_order with input: {"room":"1101"}',
			);
		});
	});
});

describe('processEventStream - finalizeOutput', () => {
	it('streams the added text as a last chunk before end on a final answer', async () => {
		const ctx = mock<IExecuteFunctions>();
		const result = await processEventStream(
			ctx,
			toStream([streamChunk('Done'), modelEnd({ content: 'Done' })]),
			0,
			(output) => `${output}\n\n(Powered by Genie)`,
		);

		expect(result.output).toBe('Done\n\n(Powered by Genie)');
		const calls = vi.mocked(ctx.sendChunk).mock.calls.map((call) => call.slice(0, 3));
		expect(calls).toEqual([
			['item', 0, 'Done'],
			['item', 0, '\n\n(Powered by Genie)'],
			['end', 0],
		]);
	});

	it('does not touch a turn that requests tools', async () => {
		const ctx = mock<IExecuteFunctions>();
		const result = await processEventStream(
			ctx,
			toStream([
				modelEnd({
					content: '',
					tool_calls: [{ id: 'c1', name: 'Genie_ask', args: {}, type: 'tool_call' }],
				}),
			]),
			0,
			(output) => `${output}!!`,
		);

		expect(result.output).toBe('');
		expect(ctx.sendChunk).not.toHaveBeenCalledWith('item', 0, expect.anything());
	});
});
