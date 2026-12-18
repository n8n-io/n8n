import {
	getModelUsageSink,
	reportModelUsage,
	type ModelUsageCredential,
} from '@n8n/ai-utilities/model-usage';
import type * as AiSdk from 'ai';

import { loadAi } from './lazy-ai';
import { createRawUsageReader, type RawUsageReader } from './raw-usage';

type MiddlewareGenerate = NonNullable<AiSdk.LanguageModelMiddleware['wrapGenerate']>;
type CallUsage = Awaited<ReturnType<MiddlewareGenerate>>['usage'];
type StreamResult = Awaited<ReturnType<NonNullable<AiSdk.LanguageModelMiddleware['wrapStream']>>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer Part> ? Part : never;
type WrappableModel = Parameters<typeof AiSdk.wrapLanguageModel>[0]['model'];

interface Tokens {
	input: number;
	output: number;
	cacheRead?: number;
	cacheWrite?: number;
	/** The part of the output that the model used to reason. */
	reasoning?: number;
	/** The part of the cache writes with the 1-hour lifetime, which costs more. */
	cacheWriteLongTtl?: number;
}

/**
 * Anthropic counts the cache writes with the 1-hour lifetime apart. The AI SDK keeps that count
 * only in the raw usage of the provider.
 */
function longTtlCacheWrites(raw: CallUsage['raw']): number | undefined {
	const cacheCreation = raw?.cache_creation;
	if (
		typeof cacheCreation !== 'object' ||
		cacheCreation === null ||
		!('ephemeral_1h_input_tokens' in cacheCreation)
	) {
		return undefined;
	}
	const tokens = cacheCreation.ephemeral_1h_input_tokens;
	return typeof tokens === 'number' ? tokens : undefined;
}

/** The models that this function returned, so that a model is never wrapped twice. */
const reportingModels = new WeakSet<object>();

/**
 * Reports every call of the model to the model usage sink: agent turns, titles, memory and
 * verification calls alike. `provider` is the configured provider. Without it, the model's
 * transport name is used, which a proxied model reports as the proxy. `credential` is the
 * credential that the model was built with, when the host knows it. `configModelId` is the
 * `provider/model` ID of the config: with it, a stopped stream of a provider that streams its
 * usage is still reported.
 */
export function withModelUsageReporting(
	model: WrappableModel,
	provider?: string,
	credential?: ModelUsageCredential,
	configModelId?: string,
): WrappableModel {
	// Without a sink (capture is off), the model stays unwrapped, so its stream parts pass no
	// extra transform. The model usage module sets the sink at startup, before any model is built.
	if (!getModelUsageSink() || reportingModels.has(model)) return model;
	const providerName = provider ?? model.provider;
	// A stopped stream has no finish part. Only providers that stream their usage as it grows
	// have a reader, so only they can report a stopped call.
	const newRawUsageReader = (): RawUsageReader | undefined =>
		configModelId === undefined ? undefined : createRawUsageReader(configModelId);
	const canReportStopped = newRawUsageReader() !== undefined;
	// Stream calls for which this wrapper asked for raw chunks, so it removes them again.
	const addedRawChunks = new WeakSet<object>();

	const send = (
		tokens: Tokens,
		modelId: string,
		responseId: string | undefined,
		startedAt: Date,
	) => {
		// Reading usage runs inside the model call and its stream, so it must never throw there.
		try {
			// The host runs each agent turn in a call scope, which names the agent, project and user.
			reportModelUsage({
				provider: providerName,
				model: modelId,
				providerResponseId: responseId,
				inputTokens: tokens.input,
				outputTokens: tokens.output,
				cacheReadTokens: tokens.cacheRead,
				cacheWriteTokens: tokens.cacheWrite,
				reasoningTokens: tokens.reasoning,
				cacheWriteLongTtlTokens: tokens.cacheWriteLongTtl,
				startedAt,
				finishedAt: new Date(),
				capturedBy: 'ai-sdk',
				credential,
			});
		} catch {
			// Capture must never break the agent.
		}
	};

	const report = (
		usage: CallUsage,
		modelId: string,
		responseId: string | undefined,
		startedAt: Date,
	) => {
		// Some OpenAI-compatible endpoints send no usage. A record without tokens says nothing.
		if (usage.inputTokens.total === undefined && usage.outputTokens.total === undefined) return;
		send(
			{
				input: usage.inputTokens.total ?? 0,
				output: usage.outputTokens.total ?? 0,
				cacheRead: usage.inputTokens.cacheRead,
				cacheWrite: usage.inputTokens.cacheWrite,
				reasoning: usage.outputTokens.reasoning,
				cacheWriteLongTtl: longTtlCacheWrites(usage.raw),
			},
			modelId,
			responseId,
			startedAt,
		);
	};

	const reportStopped = (
		reader: RawUsageReader | undefined,
		modelId: string,
		responseId: string | undefined,
		startedAt: Date,
	) => {
		try {
			const usage = reader?.getUsage();
			if (!usage) return;
			send(
				{
					input: usage.promptTokens,
					output: usage.completionTokens,
					cacheRead: usage.inputTokenDetails?.cacheRead,
					cacheWrite: usage.inputTokenDetails?.cacheWrite,
				},
				modelId,
				responseId,
				startedAt,
			);
		} catch {
			// Capture must never break the agent.
		}
	};

	const wrapped = loadAi().wrapLanguageModel({
		model,
		middleware: {
			...(canReportStopped && {
				transformParams: async ({ params, type }) => {
					if (type !== 'stream' || params.includeRawChunks) return params;
					const withRawChunks = { ...params, includeRawChunks: true };
					addedRawChunks.add(withRawChunks);
					return withRawChunks;
				},
			}),
			wrapGenerate: async ({ doGenerate }) => {
				const startedAt = new Date();
				const result = await doGenerate();
				report(
					result.usage,
					result.response?.modelId ?? model.modelId,
					result.response?.id,
					startedAt,
				);
				return result;
			},
			wrapStream: async ({ doStream, params }) => {
				const startedAt = new Date();
				const result = await doStream();
				const removeRawChunks = addedRawChunks.has(params);
				const rawUsage = newRawUsageReader();
				const source = result.stream.getReader();
				let modelId = model.modelId;
				let responseId: string | undefined;
				let reported = false;
				// Once for each call: from the finish part, else from the raw usage when it stopped.
				const settleStopped = () => {
					if (reported) return;
					reported = true;
					reportStopped(rawUsage, modelId, responseId, startedAt);
				};
				const stream = new ReadableStream<StreamPart>({
					async pull(controller) {
						// Read until a part goes out: a pull that enqueues nothing is not called again.
						for (;;) {
							let next: ReadableStreamReadResult<StreamPart>;
							try {
								next = await source.read();
							} catch (error) {
								settleStopped();
								controller.error(error);
								return;
							}
							if (next.done) {
								settleStopped();
								controller.close();
								return;
							}
							const chunk = next.value;
							if (chunk.type === 'raw') {
								rawUsage?.capture(chunk.rawValue);
								if (removeRawChunks) continue;
							}
							if (chunk.type === 'response-metadata') {
								modelId = chunk.modelId ?? modelId;
								responseId = chunk.id ?? responseId;
							}
							if (chunk.type === 'finish' && !reported) {
								reported = true;
								report(chunk.usage, modelId, responseId, startedAt);
							}
							controller.enqueue(chunk);
							return;
						}
					},
					async cancel(reason) {
						settleStopped();
						await source.cancel(reason);
					},
				});
				return { ...result, stream };
			},
		},
	});
	reportingModels.add(wrapped);
	return wrapped;
}
