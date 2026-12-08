import {
	BasicTracerProvider,
	InMemorySpanExporter,
	SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-base';
import { generateText, simulateReadableStream, streamText } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';

import { buildAiSdkTelemetry } from '../../runtime/telemetry/telemetry-options';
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

function attributesOf(spans: ReadableSpan[], name: string) {
	const span = spans.find((s) => s.name === name);
	if (!span) throw new Error(`Span ${name} not found in ${spans.map((s) => s.name).join(', ')}`);
	return span.attributes;
}

describe('Telemetry — GenAI cache and reasoning usage attributes', () => {
	it.each([
		['generateText', 'ai.generateText.doGenerate'],
		['streamText', 'ai.streamText.doStream'],
	] as const)(
		'adds the semconv usage attributes to %s model-call spans and keeps the AI SDK ones',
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
			expect(root).toMatchObject({
				'gen_ai.usage.cache_read.input_tokens': 23_900,
				'gen_ai.usage.cache_write.input_tokens': 675,
				'gen_ai.usage.reasoning.output_tokens': 20,
			});
		},
	);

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
