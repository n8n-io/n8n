import {
	getModelUsageSink,
	reportModelUsage,
	type ModelUsageCredential,
} from '@n8n/ai-utilities/model-usage';
import type * as AiSdk from 'ai';

import { loadAi } from './lazy-ai';

type MiddlewareGenerate = NonNullable<AiSdk.LanguageModelMiddleware['wrapGenerate']>;
type CallUsage = Awaited<ReturnType<MiddlewareGenerate>>['usage'];
type StreamResult = Awaited<ReturnType<NonNullable<AiSdk.LanguageModelMiddleware['wrapStream']>>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer Part> ? Part : never;
type WrappableModel = Parameters<typeof AiSdk.wrapLanguageModel>[0]['model'];

/** The models that this function returned, so that a model is never wrapped twice. */
const reportingModels = new WeakSet<object>();

/**
 * Reports every call of the model to the model usage sink: agent turns, titles, memory and
 * verification calls alike. `provider` is the configured provider. Without it, the model's
 * transport name is used, which a proxied model reports as the proxy. `credential` is the
 * credential that the model was built with, when the host knows it.
 */
export function withModelUsageReporting(
	model: WrappableModel,
	provider?: string,
	credential?: ModelUsageCredential,
): WrappableModel {
	// Without a sink (capture is off), the model stays unwrapped, so its stream parts pass no
	// extra transform. The model usage module sets the sink at startup, before any model is built.
	if (!getModelUsageSink() || reportingModels.has(model)) return model;
	const providerName = provider ?? model.provider;

	const report = (
		usage: CallUsage,
		modelId: string,
		responseId: string | undefined,
		startedAt: Date,
	) => {
		// Reading usage runs inside the model call and its stream, so it must never throw there.
		try {
			// Some OpenAI-compatible endpoints send no usage. A record without tokens says nothing.
			if (usage.inputTokens.total === undefined && usage.outputTokens.total === undefined) return;
			// The host runs each agent turn in a call scope, which names the agent, project and user.
			reportModelUsage({
				provider: providerName,
				model: modelId,
				providerResponseId: responseId,
				inputTokens: usage.inputTokens.total ?? 0,
				outputTokens: usage.outputTokens.total ?? 0,
				cacheReadTokens: usage.inputTokens.cacheRead,
				cacheWriteTokens: usage.inputTokens.cacheWrite,
				startedAt,
				finishedAt: new Date(),
				capturedBy: 'ai-sdk',
				credential,
			});
		} catch {
			// Capture must never break the agent.
		}
	};

	const wrapped = loadAi().wrapLanguageModel({
		model,
		middleware: {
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
			wrapStream: async ({ doStream }) => {
				const startedAt = new Date();
				const result = await doStream();
				let modelId = model.modelId;
				let responseId: string | undefined;
				return {
					...result,
					stream: result.stream.pipeThrough(
						new TransformStream<StreamPart, StreamPart>({
							transform(chunk, controller) {
								if (chunk.type === 'response-metadata') {
									modelId = chunk.modelId ?? modelId;
									responseId = chunk.id ?? responseId;
								}
								// A stopped stream has no finish part, so a stopped call is not reported.
								if (chunk.type === 'finish') report(chunk.usage, modelId, responseId, startedAt);
								controller.enqueue(chunk);
							},
						}),
					),
				};
			},
		},
	});
	reportingModels.add(wrapped);
	return wrapped;
}
