import type { Attributes, Tracer } from '@opentelemetry/api';
import {
	BasicTracerProvider,
	InMemorySpanExporter,
	SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-base';
import { generateText, simulateReadableStream, streamText } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';

import { buildAiSdkTelemetry } from '../../runtime/telemetry/telemetry-options';
import { createGenAiUsageTracer } from '../gen-ai-usage-tracer';
import { Telemetry } from '../telemetry';

type GenerateResult = Awaited<ReturnType<MockLanguageModelV3['doGenerate']>>;
type ModelUsage = GenerateResult['usage'];

const GEN_AI_CACHE_AND_REASONING_KEYS = [
	'gen_ai.usage.cache_read.input_tokens',
	'gen_ai.usage.cache_write.input_tokens',
	'gen_ai.usage.reasoning.output_tokens',
];

function usage(cacheRead?: number, cacheWrite?: number, reasoning?: number): ModelUsage {
	return {
		inputTokens: { total: 24_579, noCache: 4, cacheRead, cacheWrite },
		outputTokens: { total: 120, text: 100, reasoning },
	};
}

function mockModel(modelUsage: ModelUsage): MockLanguageModelV3 {
	const finishReason = { unified: 'stop', raw: 'stop' } as const;
	return new MockLanguageModelV3({
		doGenerate: async () =>
			await Promise.resolve({
				content: [{ type: 'text', text: 'hi' }],
				finishReason,
				usage: modelUsage,
				warnings: [],
			}),
		doStream: async () =>
			await Promise.resolve({
				stream: simulateReadableStream({
					chunks: [
						{ type: 'text-start', id: 't1' },
						{ type: 'text-delta', id: 't1', delta: 'hi' },
						{ type: 'text-end', id: 't1' },
						{ type: 'finish', finishReason, usage: modelUsage },
					],
				}),
			}),
	});
}

async function runModelCall(
	operation: 'generateText' | 'streamText',
	modelUsage: ModelUsage,
): Promise<ReadableSpan[]> {
	const exporter = new InMemorySpanExporter();
	const provider = new BasicTracerProvider({
		spanProcessors: [new SimpleSpanProcessor(exporter)],
	});
	try {
		const built = await new Telemetry().tracer(provider.getTracer('test')).build();
		const options = {
			model: mockModel(modelUsage),
			prompt: 'hello',
			...buildAiSdkTelemetry(built),
		};
		if (operation === 'generateText') {
			await generateText(options);
		} else {
			await streamText(options).consumeStream();
		}
		return exporter.getFinishedSpans();
	} finally {
		await provider.shutdown();
	}
}

async function withWrappedTracer(
	use: (tracer: ReturnType<typeof createGenAiUsageTracer>) => void,
): Promise<ReadableSpan[]> {
	const exporter = new InMemorySpanExporter();
	const provider = new BasicTracerProvider({
		spanProcessors: [new SimpleSpanProcessor(exporter)],
	});
	try {
		use(createGenAiUsageTracer(provider.getTracer('test')));
		return exporter.getFinishedSpans();
	} finally {
		await provider.shutdown();
	}
}

function spanNamed(spans: ReadableSpan[], name: string): ReadableSpan {
	const span = spans.find((s) => s.name === name);
	if (!span) throw new Error(`Span ${name} not found in ${spans.map((s) => s.name).join(', ')}`);
	return span;
}

function attributesOf(spans: ReadableSpan[], name: string) {
	return spanNamed(spans, name).attributes;
}

describe('Telemetry — GenAI cache and reasoning usage attributes', () => {
	it.each([
		['generateText', 'ai.generateText.doGenerate'],
		['streamText', 'ai.streamText.doStream'],
	] as const)(
		'adds the semconv usage attributes only to %s model-call spans and keeps the AI SDK ones',
		async (operation, modelCallSpanName) => {
			const spans = await runModelCall(operation, usage(23_900, 675, 20));

			const modelCall = attributesOf(spans, modelCallSpanName);
			expect(modelCall).toMatchObject({
				'gen_ai.usage.cache_read.input_tokens': 23_900,
				'gen_ai.usage.cache_write.input_tokens': 675,
				'gen_ai.usage.reasoning.output_tokens': 20,
				'gen_ai.usage.input_tokens': 24_579,
				'gen_ai.usage.output_tokens': 120,
				'ai.usage.inputTokenDetails.cacheReadTokens': 23_900,
				'ai.usage.inputTokenDetails.cacheWriteTokens': 675,
				'ai.usage.outputTokenDetails.reasoningTokens': 20,
			});

			const root = attributesOf(spans, `ai.${operation}`);
			expect(root['ai.usage.inputTokenDetails.cacheReadTokens']).toBe(23_900);
			for (const key of GEN_AI_CACHE_AND_REASONING_KEYS) {
				expect(root).not.toHaveProperty([key]);
			}
		},
	);

	it('keeps the span tree and stream events of the wrapped spans', async () => {
		const spans = await runModelCall('streamText', usage(23_900, 675, 20));

		const root = spanNamed(spans, 'ai.streamText');
		const modelCall = spanNamed(spans, 'ai.streamText.doStream');
		expect(modelCall.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
		expect(modelCall.events.map((event) => event.name)).toEqual([
			'ai.stream.firstChunk',
			'ai.stream.finish',
		]);
	});

	it('passes other tracer calls through to the wrapped tracer', async () => {
		let result: string | undefined;
		const spans = await withWrappedTracer((tracer) => {
			result = tracer.startActiveSpan('active', (span) => {
				span.end();
				return 'done';
			});
		});

		expect(result).toBe('done');
		expect(spans.map((span) => span.name)).toEqual(['active']);
	});

	it('adds the semconv usage attributes when setAttributes is chained after another span method', async () => {
		let isRecording: boolean | undefined;
		const spans = await withWrappedTracer((tracer) => {
			const span = tracer.startSpan('ai.streamText.doStream');
			isRecording = span.isRecording();
			span
				.setAttribute('other', 1)
				.setAttributes({ 'ai.usage.inputTokenDetails.cacheReadTokens': 5 })
				.end();
		});

		expect(isRecording).toBe(true);
		expect(attributesOf(spans, 'ai.streamText.doStream')).toMatchObject({
			other: 1,
			'gen_ai.usage.cache_read.input_tokens': 5,
		});
	});

	it('keeps properties and methods of tracers and spans that use #private fields', () => {
		class PrivateSpan {
			readonly kind = 'private-span';

			#attributes: Attributes = {};

			setAttribute(key: string, value: number) {
				this.#attributes[key] = value;
				return this;
			}

			setAttributes(attributes: Attributes) {
				this.#attributes = { ...this.#attributes, ...attributes };
				return this;
			}

			attributes() {
				return this.#attributes;
			}
		}
		class PrivateTracer {
			readonly kind = 'private-tracer';

			#span = new PrivateSpan();

			startSpan() {
				return this.#span;
			}

			startActiveSpan(_name: string, fn: (span: PrivateSpan) => string) {
				return fn(this.#span);
			}
		}
		const tracer = createGenAiUsageTracer(new PrivateTracer() as unknown as Tracer);

		const span = tracer.startSpan('ai.generateText.doGenerate') as unknown as PrivateSpan;
		span.setAttribute('other', 1).setAttributes({
			'ai.usage.inputTokenDetails.cacheReadTokens': 5,
		});

		expect((tracer as unknown as PrivateTracer).kind).toBe('private-tracer');
		expect(tracer.startActiveSpan('active', () => 'done')).toBe('done');
		expect(span.kind).toBe('private-span');
		expect(span.attributes()).toEqual({
			other: 1,
			'ai.usage.inputTokenDetails.cacheReadTokens': 5,
			'gen_ai.usage.cache_read.input_tokens': 5,
		});
	});

	it('does not add the semconv usage attributes when the values are not numbers', async () => {
		const spans = await withWrappedTracer((tracer) => {
			const span = tracer.startSpan('ai.streamText.doStream');
			span.setAttributes({
				'ai.usage.inputTokenDetails.cacheReadTokens': '5',
				'ai.usage.inputTokenDetails.cacheWriteTokens': true,
			});
			span.end();
		});

		const attributes = attributesOf(spans, 'ai.streamText.doStream');
		for (const key of GEN_AI_CACHE_AND_REASONING_KEYS) {
			expect(attributes).not.toHaveProperty([key]);
		}
	});

	it.each([
		['zero', usage(0, 0, 0)],
		['missing', usage(undefined, undefined, undefined)],
	])('does not add the semconv usage attributes when the values are %s', async (_, modelUsage) => {
		const spans = await runModelCall('streamText', modelUsage);

		for (const name of ['ai.streamText', 'ai.streamText.doStream']) {
			const attributes = attributesOf(spans, name);
			for (const key of GEN_AI_CACHE_AND_REASONING_KEYS) {
				expect(attributes).not.toHaveProperty([key]);
			}
			expect(attributes['ai.usage.inputTokens']).toBe(24_579);
		}
	});
});
