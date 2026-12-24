import type { ServerTool } from '@langchain/core/tools';
import { ChatOpenAI, type ClientOptions } from '@langchain/openai';
import type { ISupplyDataFunctions, SupplyData } from 'n8n-workflow';

import { LangchainChatModelAdapter } from '../adapters/langchain-chat-model';
import type { ChatModel } from '../types/chat-model';
import type { OpenAIModelOptions } from '../types/openai';
import { makeN8nLlmFailedAttemptHandler } from '../utils/failed-attempt-handler/n8nLlmFailedAttemptHandler';
import {
	bearerAuthHeaders,
	getOpenAiClientIdentity,
	withoutHostEnvHeaders,
} from '../utils/host-env-guard';
import { getProxyAgent, aiClientFetch } from '../utils/http-proxy-agent';
import { N8nLlmTracing } from '../utils/n8n-llm-tracing';
import { createRefreshingAuthFetch } from '../utils/refreshing-auth-fetch';

export type OpenAiModel = OpenAIModelOptions & {
	type: 'openai';
};
export type SupplyModelOptions = ChatModel | OpenAiModel;

/**
 * A `ChatModel` can also have `type: 'openai'`. It is told apart by its methods
 * and not by `instanceof`, because a node and the host can load different
 * copies of this package (ESM and CJS).
 */
export function isOpenAiModel(model: SupplyModelOptions): model is OpenAiModel {
	const isChatModel = 'generate' in model && typeof model.generate === 'function';
	return 'type' in model && model.type === 'openai' && !isChatModel;
}

function getOpenAiModel(ctx: ISupplyDataFunctions, model: OpenAiModel) {
	const clientConfiguration: ClientOptions = {
		// The guard is outside the refreshing fetch, so headers resolved per request merge after it
		// and are never dropped. What the integrator configured is put back if a host value of the
		// same name replaced it.
		fetch: withoutHostEnvHeaders(
			model.resolveHeaders
				? createRefreshingAuthFetch({
						baseFetch: aiClientFetch,
						resolveHeaders: model.resolveHeaders,
					})
				: aiClientFetch,
			{
				...model.defaultHeaders,
				...bearerAuthHeaders(model.apiKey),
			},
		),
		baseURL: model.baseUrl,
		...getOpenAiClientIdentity(),
	};

	if (model.defaultHeaders) {
		clientConfiguration.defaultHeaders = model.defaultHeaders;
	}

	const timeout = model.timeout;
	clientConfiguration.fetchOptions = {
		dispatcher: getProxyAgent(
			model.baseUrl,
			{
				headersTimeout: timeout,
				bodyTimeout: timeout,
			},
			ctx.helpers.getSecureEgressFilter(),
		),
	};

	const openAiModel = new ChatOpenAI({
		configuration: clientConfiguration,
		model: model.model,
		apiKey: model.apiKey,
		useResponsesApi: model.useResponsesApi,
		logprobs: model.logprobs,
		topLogprobs: model.topLogprobs,
		supportsStrictToolCalling: model.supportsStrictToolCalling,
		reasoning: model.reasoning,
		zdrEnabled: model.zdrEnabled,
		service_tier: model.service_tier,
		promptCacheKey: model.promptCacheKey,
		temperature: model.temperature,
		topP: model.topP,
		frequencyPenalty: model.frequencyPenalty,
		presencePenalty: model.presencePenalty,
		stopSequences: model.stopSequences,
		maxRetries: model.maxRetries,
		modelKwargs: model.additionalParams,
		verbosity: model.verbosity,
		streaming: model.streaming,
		streamUsage: model.streamUsage,
		stop: model.stop,
		maxTokens: model.maxTokens,
		maxCompletionTokens: model.maxCompletionTokens,
		timeout: model.timeout,
		callbacks: [new N8nLlmTracing(ctx)],
		onFailedAttempt: makeN8nLlmFailedAttemptHandler(ctx, model.onFailedAttempt),
	});

	if (model.providerTools?.length) {
		openAiModel.metadata = {
			...openAiModel.metadata,
			// Tools in metadata are read by ToolAgent and added to a list of all agent tools.
			tools: model.providerTools.map<ServerTool>((tool) => ({
				// openai format requires type to be the name of the tool
				// langchain simply passes the tool object to openai as is
				type: tool.name,
				...tool.args,
			})),
		};
	}

	return openAiModel;
}

// `Symbol.for` so the ESM and CJS copies of this package share the key.
const SUPPLIED_MODEL_OPTIONS: unique symbol = Symbol.for('@n8n/ai-utilities.suppliedModelOptions');

export interface SuppliedModel {
	[SUPPLIED_MODEL_OPTIONS]: SupplyModelOptions;
}

function hasOptions(value: unknown): value is SuppliedModel {
	return (
		typeof value === 'object' && value !== null && Object.hasOwn(value, SUPPLIED_MODEL_OPTIONS)
	);
}

/** Returns the options that `supplyModel` attached to this model, or `undefined`. */
export function getSuppliedModelOptions(response: unknown): SupplyModelOptions | undefined {
	return hasOptions(response) ? response[SUPPLIED_MODEL_OPTIONS] : undefined;
}

function attachOptions(
	response: object,
	options: SupplyModelOptions,
): asserts response is SuppliedModel {
	// Non-enumerable so the options, which can hold an API key, are not copied or printed.
	Object.defineProperty(response, SUPPLIED_MODEL_OPTIONS, { value: options });
}

export function supplyModel(
	ctx: ISupplyDataFunctions,
	model: SupplyModelOptions,
): SupplyData & { response: SuppliedModel } {
	const response = isOpenAiModel(model)
		? getOpenAiModel(ctx, model)
		: new LangchainChatModelAdapter(model, ctx);
	attachOptions(response, model);
	return { response };
}
