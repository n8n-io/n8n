import { retryWithExponentialBackoff, type ProviderOptions } from '@ai-sdk/provider-utils';
import type { OpenAiModel, ProviderTool } from '@n8n/ai-utilities';
import { splitModelId } from '@n8n/ai-utilities/agent-config';
import type { EgressFilter } from '@n8n/ai-utilities/http-proxy-agent';
import { isRecord } from '@n8n/utils/is-record';
import type { JSONValue, LanguageModel, LanguageModelMiddleware } from 'ai';
import camelCase from 'lodash/camelCase';
import isNil from 'lodash/isNil';
import omitBy from 'lodash/omitBy';
import pickBy from 'lodash/pickBy';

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

/**
 * The fields that the agent sets for its tools, structured output and usage.
 * `additionalParams` only fills them in when the call leaves them out.
 */
const CALL_FIELDS: ReadonlySet<string> = new Set([
	'tools',
	'tool_choice',
	'response_format',
	'text',
	'stream_options',
]);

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

/** Adds the config fields that the AI SDK did not set to the request body. */
function withMissingFields(
	body: Readonly<RequestBody>,
	configFields: Readonly<RequestBody>,
): RequestBody {
	const result = { ...body };
	for (const [key, value] of Object.entries(configFields)) {
		if (value !== undefined && result[key] === undefined) result[key] = value;
	}
	return result;
}

/** Copies `additionalParams` to the top level of the body, where they replace the fields of the config. */
function withAdditionalParams(
	body: Readonly<RequestBody>,
	additionalParams: Readonly<RequestBody> = {},
): RequestBody {
	const callFields = pickBy(additionalParams, (_, key) => CALL_FIELDS.has(key));
	const configFields = omitBy(
		additionalParams,
		(_, key) => CONVERSATION_FIELDS.has(key) || CALL_FIELDS.has(key),
	);
	return withMissingFields({ ...body, ...configFields }, callFields);
}

/** The name of the chat completions provider, which is also the key of its provider options. */
const CHAT_PROVIDER = 'custom';

/**
 * The provider options of chat completions. The adapter sends `user`,
 * `reasoningEffort` and `textVerbosity` as their API fields, and every other
 * key as it is.
 */
function chatCompletionsOptions(config: SuppliedConfig): ProviderOptions {
	return {
		[CHAT_PROVIDER]: definedFields({
			user: config.user,
			reasoningEffort: config.reasoning?.effort,
			textVerbosity: config.verbosity,
			n: config.n,
			logit_bias: config.logitBias,
			logprobs: config.logprobs,
			top_logprobs: config.topLogprobs,
			service_tier: config.service_tier,
			prompt_cache_key: config.promptCacheKey,
		}),
	};
}

/** The provider options of the Responses API, for the fields that it sends as they are. */
function responsesOptions(config: SuppliedConfig): ProviderOptions {
	return {
		openai: definedFields({
			user: config.user,
			promptCacheKey: config.promptCacheKey,
			textVerbosity: config.verbosity,
		}),
	};
}

/**
 * The config fields that go to the Responses API in the body. The AI SDK sends
 * reasoning only to model names that it knows as reasoning models, rejects the
 * `scale` service tier, and drops the `flex` and `priority` tiers for model
 * names that it does not know.
 */
function responsesBodyFields(config: SuppliedConfig): RequestBody {
	return { service_tier: config.service_tier, reasoning: config.reasoning };
}

/** Leaves out unset fields. The AI SDK checks the option types, and a `null` fails that check. */
function definedFields(fields: Record<string, JSONValue | undefined>) {
	return omitBy(fields, isNil);
}

/** The model names that `ChatOpenAI` treats as reasoning models, which reject `max_tokens`. */
function isReasoningModel(model: string): boolean {
	return /^o\d/.test(model) || (model.startsWith('gpt-5') && !model.startsWith('gpt-5-chat'));
}

/**
 * The AI SDK sends the token limit as `max_tokens`. As `ChatOpenAI` does, a config
 * with `maxCompletionTokens` or a reasoning model asks for `max_completion_tokens`.
 */
function withTokenLimitField(
	{ max_tokens, ...body }: Readonly<RequestBody>,
	config: SuppliedConfig,
): RequestBody {
	const needsCompletionTokens =
		config.maxCompletionTokens !== undefined || isReasoningModel(config.model);
	return needsCompletionTokens
		? { ...body, max_completion_tokens: max_tokens }
		: { ...body, max_tokens };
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

/**
 * Tool arguments whose keys the user names, such as the HTTP headers of an MCP
 * server or the JSON Schema properties of a tool search.
 */
const FREE_FORM_ARGS = new Set(['headers', 'parameters']);

/** The provider tools that the AI SDK sends. It drops a tool with another name without a warning. */
const KNOWN_PROVIDER_TOOLS: ReadonlySet<string> = new Set([
	'apply_patch',
	'code_interpreter',
	'computer',
	'custom',
	'file_search',
	'image_generation',
	'local_shell',
	'mcp',
	'programmatic_tool_calling',
	'shell',
	'tool_search',
	'web_search',
	'web_search_preview',
]);

function assertKnownProviderTools(providerTools: readonly ProviderTool[]): void {
	const unknown = providerTools.filter(({ name }) => !KNOWN_PROVIDER_TOOLS.has(name));
	if (unknown.length > 0) {
		const names = unknown.map(({ name }) => name).join(', ');
		throw new Error(`The agent cannot send these provider tools of the model: ${names}`);
	}
}

/** Nodes write tool arguments in snake case, as the OpenAI API names them. The AI SDK reads camel case. */
function toCamelCaseKeys(record: Readonly<Record<string, unknown>>): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(record).map(([key, value]) => [
			camelCase(key),
			FREE_FORM_ARGS.has(key) ? value : withCamelCaseKeys(value),
		]),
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

type FailedAttemptHandler = (error: unknown) => void;

/**
 * Adds the fields that LangChain handlers read, such as `status` and `headers`,
 * to an error of the AI SDK, which names them `statusCode` and `responseHeaders`.
 */
function withLangChainFields(error: unknown): unknown {
	const { APICallError } = loadAi();
	if (!APICallError.isInstance(error)) return error;
	const body = isRecord(error.data) && isRecord(error.data.error) ? error.data.error : undefined;
	return Object.assign(error, {
		status: error.statusCode,
		headers: error.responseHeaders,
		...(body && { error: body, code: body.code }),
	});
}

/** The wait that the handlers ask for, such as the `retry-after` of a 429. */
function retryAfterMs(error: unknown): number | undefined {
	return isRecord(error) && typeof error.retryAfterMs === 'number' ? error.retryAfterMs : undefined;
}

/**
 * Retries a call with the backoff of the AI SDK, as often as `maxRetries` of
 * the config allows (2 by default). As in a workflow, each failure goes to
 * `onFailedAttempt` of the config and then to the default handler of n8n. A
 * handler that throws stops the retries.
 */
function withRetries(
	maxRetries: OpenAiModel['maxRetries'],
	handlers: readonly FailedAttemptHandler[],
): LanguageModelMiddleware {
	const retry = async <T>(call: () => PromiseLike<T>, abortSignal?: AbortSignal): Promise<T> => {
		const { APICallError } = loadAi();
		const attempt = async () => {
			try {
				return await call();
			} catch (error) {
				try {
					for (const handler of handlers) handler(withLangChainFields(error));
				} catch (rejection) {
					throw notRetryable(rejection);
				}
				throw error;
			}
		};
		try {
			return await retryWithExponentialBackoff({
				maxRetries,
				abortSignal,
				shouldRetry: (error) => APICallError.isInstance(error) && error.isRetryable,
				getDelayInMs: ({ error, exponentialBackoffDelay }) =>
					Math.min(retryAfterMs(error) ?? exponentialBackoffDelay, MAX_RETRY_DELAY_MS),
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

/**
 * Follows redirects one by one, so each URL is checked before the request goes
 * out. A redirect to another origin stops the call, because the headers of the
 * node can hold a key that only the original origin may see.
 */
async function checkingEachHop(
	transport: FetchFn,
	assertAllowedUrl: (url: string) => void = () => {},
): Promise<FetchFn> {
	const { fetchFollowingRedirects } = await import('@n8n/ai-utilities/follow-redirects');
	return async (input, init) => {
		if (typeof input === 'string' || input instanceof URL) {
			return await fetchFollowingRedirects(transport, input, init, {
				onBeforeHop: (url, { crossedOrigin }) => {
					assertAllowedUrl(url);
					if (crossedOrigin) {
						throw new Error(`The model endpoint redirected to another origin: ${url}`);
					}
				},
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
			...withAdditionalParams(
				withMissingFields(body, responsesBodyFields(config)),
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
		withAdditionalParams(withTokenLimitField(body, config), config.additionalParams),
	);
	return buildOpenAiCompatible(CHAT_PROVIDER, undefined, credentials, config.model, fetch, {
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
 * `wrapFetch` wraps that transport, for runs that record or mock model calls.
 * A wrapper that calls the transport keeps the checks of the node.
 * `id` is the `provider/model` id the model reports, such as the id of an agent,
 * in place of the `custom/<model>` id of the SDK model.
 * `assertAllowedUrl` checks the URL of each request and of each redirect
 * before the model follows it, and throws to stop the request. A redirect to
 * another origin always stops the request.
 *
 * `onFailedAttempt` gets the error of the AI SDK, with the `status`, `headers`
 * and `code` fields that LangChain handlers read added to it.
 */
export async function createOpenAiConfigModel(
	config: SuppliedConfig,
	egressFilter: EgressFilter,
	{
		wrapFetch = (transport) => transport,
		id,
		assertAllowedUrl,
	}: {
		wrapFetch?: (transport: FetchFn) => FetchFn;
		id?: string;
		assertAllowedUrl?: (url: string) => void;
	} = {},
): Promise<LanguageModel> {
	const { createProxyFetch } = await import('@n8n/ai-utilities/http-proxy-agent');
	const timeoutOptions =
		config.timeout === undefined
			? undefined
			: { headersTimeout: config.timeout, bodyTimeout: config.timeout };
	const nodeTransport = createProxyFetch({
		targetUrl: config.baseUrl,
		timeoutOptions,
		egressFilter,
	});
	const transport = await checkingEachHop(wrapFetch(nodeTransport), assertAllowedUrl);
	const credentials: Credentials = {
		baseURL: config.baseUrl,
		// Without a key the OpenAI provider reads `OPENAI_API_KEY` of the host,
		// which must not reach the vendor's base URL.
		apiKey: config.apiKey ?? '',
		headers: config.defaultHeaders,
	};

	assertKnownProviderTools(config.providerTools ?? []);
	const responsesApi = usesResponsesApi(config);
	const model = await createBaseModel(config, transport, credentials, responsesApi);
	const { n8nDefaultFailedAttemptHandler } = await import(
		'@n8n/ai-utilities/failed-attempt-handler'
	);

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
				providerOptions: responsesApi ? responsesOptions(config) : chatCompletionsOptions(config),
			},
		}),
		...(config.supportsStrictToolCalling === undefined
			? []
			: [strictToolsByDefault(config.supportsStrictToolCalling)]),
		...(config.providerTools?.length ? [withProviderTools(config.providerTools)] : []),
		withRetries(config.maxRetries, [
			...(config.onFailedAttempt ? [config.onFailedAttempt] : []),
			n8nDefaultFailedAttemptHandler,
		]),
	];
	return wrapLanguageModel({ model, middleware, ...(id !== undefined && reportedId(id)) });
}

function reportedId(id: string): { providerId: string; modelId: string } {
	const { provider, model } = splitModelId(id);
	if (provider === '') throw new Error(`The model id "${id}" has no provider`);
	return { providerId: provider, modelId: model };
}
