import { retryWithExponentialBackoff } from '@ai-sdk/provider-utils';
import type { OpenAiModel, ProviderTool } from '@n8n/ai-utilities';
import type { EgressFilter } from '@n8n/ai-utilities/http-proxy-agent';
import { isRecord } from '@n8n/utils/is-record';
import type { LanguageModel, LanguageModelMiddleware } from 'ai';
import camelCase from 'lodash/camelCase';

import { loadAi } from './lazy-ai';
import { buildOpenAiCompatible, statelessResponses, type FetchFn } from './model-factory';

type RequestBody = Record<string, unknown>;

/**
 * A node written in JavaScript can leave the key out, although the type requires
 * it. Typing it as optional keeps the fallback below honest: without a key, the
 * OpenAI provider would send the `OPENAI_API_KEY` of the host to the vendor.
 */
type SuppliedConfig = Omit<OpenAiModel, 'apiKey'> & Partial<Pick<OpenAiModel, 'apiKey'>>;

/** The fields that carry the conversation. `additionalParams` cannot replace them. */
const CONVERSATION_FIELDS: ReadonlySet<string> = new Set(['messages', 'input', 'stream']);

/** The token limit that means "no limit" in the config. */
const UNLIMITED_TOKENS = -1;

/** Provider tools work only with the Responses API, so a config with them uses it too. */
function usesResponsesApi(config: SuppliedConfig): boolean {
	return (
		config.useResponsesApi === true ||
		Boolean(config.reasoning?.summary) ||
		Boolean(config.providerTools?.length)
	);
}

function withRequestBody(
	fetch: FetchFn,
	transform: (body: Readonly<RequestBody>) => RequestBody,
): FetchFn {
	return async (input, init) => {
		if (typeof init?.body !== 'string') return await fetch(input, init);
		const body: unknown = JSON.parse(init.body);
		if (!isRecord(body)) return await fetch(input, init);
		return await fetch(input, { ...init, body: JSON.stringify(transform(body)) });
	};
}

/**
 * Adds the config fields that the AI SDK did not set to the request body. Then
 * copies `additionalParams` to the top level of the body, where they replace
 * any field except the conversation.
 */
function applyConfigFields(
	body: Readonly<RequestBody>,
	configFields: Readonly<RequestBody>,
	additionalParams: Readonly<RequestBody> = {},
): RequestBody {
	const result = { ...body };
	for (const [key, value] of Object.entries(configFields)) {
		if (value !== undefined && result[key] === undefined) result[key] = value;
	}
	for (const [key, value] of Object.entries(additionalParams)) {
		if (!CONVERSATION_FIELDS.has(key)) result[key] = value;
	}
	return result;
}

/** The config fields that the AI SDK has no setting for, as chat completions names them. */
function chatCompletionsFields(config: SuppliedConfig): RequestBody {
	return {
		n: config.n,
		logit_bias: config.logitBias,
		user: config.user,
		logprobs: config.logprobs,
		top_logprobs: config.topLogprobs,
		service_tier: config.service_tier,
		prompt_cache_key: config.promptCacheKey,
		verbosity: config.verbosity,
		reasoning_effort: config.reasoning?.effort,
	};
}

/**
 * The AI SDK sends the token limit as `max_tokens`. A config with
 * `maxCompletionTokens` asks for `max_completion_tokens`, which reasoning models need.
 */
function withTokenLimitField(
	{ max_tokens, ...body }: Readonly<RequestBody>,
	config: SuppliedConfig,
): RequestBody {
	return config.maxCompletionTokens === undefined
		? { ...body, max_tokens }
		: { ...body, max_completion_tokens: max_tokens };
}

/** The config fields that the AI SDK has no setting for, as the Responses API names them. */
function responsesFields(config: SuppliedConfig): RequestBody {
	return {
		user: config.user,
		service_tier: config.service_tier,
		prompt_cache_key: config.promptCacheKey,
		reasoning: config.reasoning,
	};
}

/** The Responses API reads verbosity from `text`, next to the response format. */
function withVerbosity(text: unknown, verbosity: OpenAiModel['verbosity']): unknown {
	switch (true) {
		case verbosity === undefined:
			return text;
		case isRecord(text) && text.verbosity !== undefined:
			return text;
		default:
			return { ...(isRecord(text) ? text : {}), verbosity };
	}
}

/** A tool that does not set `strict` gets `supportsStrictToolCalling` of the config. */
function strictToolsByDefault(strict: boolean): LanguageModelMiddleware {
	return {
		transformParams: async ({ params }) => ({
			...params,
			tools: params.tools?.map((tool) =>
				tool.type === 'function' && tool.strict === undefined ? { ...tool, strict } : tool,
			),
		}),
	};
}

/** Nodes write tool arguments in snake case, as the OpenAI API names them. The AI SDK reads camel case. */
function toCamelCaseKeys(record: Readonly<Record<string, unknown>>): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(record).map(([key, value]) => [camelCase(key), withCamelCaseKeys(value)]),
	);
}

function withCamelCaseKeys(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(withCamelCaseKeys);
	return isRecord(value) ? toCamelCaseKeys(value) : value;
}

/**
 * Adds the config's provider tools, such as web search, to every call. A tool
 * of the agent with the same name wins.
 */
function withProviderTools(providerTools: readonly ProviderTool[]): LanguageModelMiddleware {
	return {
		transformParams: async ({ params }) => {
			const tools = params.tools ?? [];
			const names = new Set(tools.map((tool) => tool.name));
			const added = providerTools
				.filter((tool) => !names.has(tool.name))
				.map((tool) => ({
					type: 'provider' as const,
					id: `openai.${tool.name}` as const,
					name: tool.name,
					args: tool.args ? toCamelCaseKeys(tool.args) : {},
				}));
			return { ...params, tools: [...tools, ...added] };
		},
	};
}

/** Keeps the delay far below the largest timer delay of Node, which is about 24 days. */
const MAX_RETRY_DELAY_MS = 60_000;

/** Marks an error as not retryable, so the caller of the model does not retry again on top. */
function notRetryable(error: unknown): unknown {
	const { APICallError } = loadAi();
	if (!APICallError.isInstance(error) || !error.isRetryable) return error;
	return new APICallError({
		message: error.message,
		url: error.url,
		requestBodyValues: error.requestBodyValues,
		statusCode: error.statusCode,
		responseHeaders: error.responseHeaders,
		responseBody: error.responseBody,
		data: error.data,
		cause: error,
		isRetryable: false,
	});
}

/**
 * Retries a call with the backoff of the AI SDK, as often as `maxRetries` of
 * the config allows (2 by default). Gives each failure to `onFailedAttempt`
 * first, which can stop the retries by throwing.
 */
function withRetries(
	maxRetries: OpenAiModel['maxRetries'],
	onFailedAttempt: OpenAiModel['onFailedAttempt'],
): LanguageModelMiddleware {
	const retry = async <T>(call: () => PromiseLike<T>, abortSignal?: AbortSignal): Promise<T> => {
		const { APICallError } = loadAi();
		const attempt = async () => {
			try {
				return await call();
			} catch (error) {
				onFailedAttempt?.(error);
				throw error;
			}
		};
		try {
			return await retryWithExponentialBackoff({
				maxRetries,
				abortSignal,
				shouldRetry: (error) => APICallError.isInstance(error) && error.isRetryable,
				getDelayInMs: ({ exponentialBackoffDelay }) =>
					Math.min(exponentialBackoffDelay, MAX_RETRY_DELAY_MS),
				createRetryError: ({ errors }) => errors.at(-1),
			})(attempt);
		} catch (error) {
			throw notRetryable(error);
		}
	};
	return {
		wrapGenerate: async ({ doGenerate, params }) => await retry(doGenerate, params.abortSignal),
		wrapStream: async ({ doStream, params }) => await retry(doStream, params.abortSignal),
	};
}

/** Follows redirects one by one, so `assertAllowedUrl` sees each URL before the request goes out. */
async function checkingEachHop(
	transport: FetchFn,
	assertAllowedUrl: (url: string) => void,
): Promise<FetchFn> {
	const { fetchFollowingRedirects } = await import('@n8n/ai-utilities/follow-redirects');
	return async (input, init) => {
		if (typeof input === 'string' || input instanceof URL) {
			return await fetchFollowingRedirects(transport, input, init, {
				onBeforeHop: (url) => assertAllowedUrl(url),
			});
		}
		// The AI SDK sends a URL, not a Request. A Request keeps its body only without redirects.
		assertAllowedUrl(input.url);
		return await transport(input, { ...init, redirect: 'error' });
	};
}

type Credentials = Parameters<typeof buildOpenAiCompatible>[2];

async function createBaseModel(
	config: SuppliedConfig,
	transport: FetchFn,
	credentials: Credentials,
	responsesApi: boolean,
): Promise<Parameters<typeof statelessResponses>[0]> {
	if (responsesApi) {
		const { createOpenAI } = await import('@ai-sdk/openai');
		const fetch = withRequestBody(transport, (body) => ({
			...applyConfigFields(
				{ ...body, text: withVerbosity(body.text, config.verbosity) },
				responsesFields(config),
				config.additionalParams,
			),
			// The runtime sends the whole history on each turn, which an endpoint that
			// does not store responses can only read with `store: false`. So
			// `additionalParams` cannot turn stored responses back on.
			store: false,
		}));
		return statelessResponses(createOpenAI({ ...credentials, fetch }).responses(config.model));
	}
	const fetch = withRequestBody(transport, (body) =>
		applyConfigFields(
			withTokenLimitField(body, config),
			chatCompletionsFields(config),
			config.additionalParams,
		),
	);
	return buildOpenAiCompatible('custom', undefined, credentials, config.model, fetch, {
		includeUsage: config.streamUsage ?? true,
	});
}

/**
 * Builds an AI SDK model from the OpenAI-compatible config that a community
 * chat model node passes to `supplyModel`. The vendor gets the same request
 * as from the node in a workflow. Requests go through the transport
 * that `supplyModel` uses: the node's egress filter, the environment proxy,
 * `timeout` as the headers and body timeout, and the AI response size limit.
 *
 * The config fields that the SDK knows as call settings (such as `temperature`)
 * are defaults: a value in the call replaces them.
 *
 * `fetch` replaces that transport, for runs that record or mock model calls.
 * `id` is the `provider/model` id the model reports, such as the id of an agent,
 * in place of the `custom/<model>` id of the SDK model.
 * `assertAllowedUrl` checks the URL of each request and of each redirect
 * before the model follows it, and throws to stop the request.
 */
export async function createOpenAiConfigModel(
	config: SuppliedConfig,
	egressFilter: EgressFilter,
	{
		fetch,
		id,
		assertAllowedUrl,
	}: { fetch?: FetchFn; id?: string; assertAllowedUrl?: (url: string) => void } = {},
): Promise<LanguageModel> {
	const { proxyFetch } = await import('@n8n/ai-utilities/http-proxy-agent');
	const timeoutOptions =
		config.timeout === undefined
			? undefined
			: { headersTimeout: config.timeout, bodyTimeout: config.timeout };
	const baseTransport: FetchFn =
		fetch ??
		(async (input, init) => await proxyFetch({ input, init, timeoutOptions, egressFilter }));
	const transport =
		assertAllowedUrl === undefined
			? baseTransport
			: await checkingEachHop(baseTransport, assertAllowedUrl);
	const credentials: Credentials = {
		baseURL: config.baseUrl,
		// Without a key the OpenAI provider reads `OPENAI_API_KEY` of the host,
		// which must not reach the vendor's base URL.
		apiKey: config.apiKey ?? '',
		headers: config.defaultHeaders,
	};

	const responsesApi = usesResponsesApi(config);
	const model = await createBaseModel(config, transport, credentials, responsesApi);

	const maxTokens = config.maxCompletionTokens ?? config.maxTokens;
	const { wrapLanguageModel, defaultSettingsMiddleware } = loadAi();
	const middleware = [
		defaultSettingsMiddleware({
			settings: {
				temperature: config.temperature,
				topP: config.topP,
				// The Responses API has no penalty fields.
				...(!responsesApi && {
					frequencyPenalty: config.frequencyPenalty,
					presencePenalty: config.presencePenalty,
				}),
				maxOutputTokens: maxTokens === UNLIMITED_TOKENS ? undefined : maxTokens,
				stopSequences: config.stopSequences ?? config.stop,
			},
		}),
		...(config.supportsStrictToolCalling === undefined
			? []
			: [strictToolsByDefault(config.supportsStrictToolCalling)]),
		...(config.providerTools?.length ? [withProviderTools(config.providerTools)] : []),
		// Without either setting, the retries of the AI SDK apply as they are.
		...(config.maxRetries === undefined && config.onFailedAttempt === undefined
			? []
			: [withRetries(config.maxRetries, config.onFailedAttempt)]),
	];
	const [providerId, ...modelId] = id?.split('/') ?? [];
	return wrapLanguageModel({
		model,
		middleware,
		...(modelId.length > 0 && { providerId, modelId: modelId.join('/') }),
	});
}
