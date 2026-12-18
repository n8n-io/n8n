/* eslint-disable @typescript-eslint/consistent-type-imports */
/* eslint-disable @typescript-eslint/no-require-imports */
import { createHash } from 'node:crypto';

import {
	AZURE_FOUNDRY_ANTHROPIC_PREFIX,
	isAzureFoundryAnthropicModel,
	splitModelId,
} from '@n8n/ai-utilities/agent-config';
import {
	AZURE_AI_FOUNDRY_AUDIENCE,
	ensureUrlPathSuffix,
	getAzureFoundryOrigin,
	isOpenAiCustomEndpoint,
} from '@n8n/ai-utilities/model-discovery';
import { isModelUsageCredential, type ModelUsageCredential } from '@n8n/ai-utilities/model-usage';
import { isAwsBedrockAnthropicModel } from '@n8n/api-types';
import type { ClientOAuth2Options } from '@n8n/client-oauth2';
import { isRecord } from '@n8n/utils/is-record';
import type * as AiSdk from 'ai';
import type { EmbeddingModel, LanguageModel } from 'ai';
import type * as Undici from 'undici';

import { createGoogleVertexModel, parseGoogleVertexAuthOptions } from './google-vertex';
import { loadAi } from './lazy-ai';
import { withModelUsageReporting } from './model-usage-middleware';
import type { NativeToolDeferral } from './native-tool-deferral';
import { anthropicToolDeferral } from './native-tool-deferral/anthropic';
import { openAiToolDeferral } from './native-tool-deferral/openai';
import { wrapOpenRouterModel } from './openrouter';
import { isAnthropicMessagesProvider } from './prompt-cache';
import {
	endpointRouteKey,
	guardOpenAiRoutes,
	withChatCompletionsFallback,
} from './openai-api-style';
import {
	PROVIDER_CREDENTIAL_SCHEMAS,
	isAzureEntraCredential,
	type ProviderId,
	type ProviderCredentials,
} from './provider-credentials';
import type { BuiltTelemetry } from '../../types/telemetry';
import { traceModelRequests } from '../telemetry/model-request-tracing';
import type { ModelConfig } from '../../types/sdk/agent';
import { getCatalogModelId, getModelIdString } from '../../utils/model';
import { resolveDefaultMaxOutputTokens } from './provider-quirks';

/**
 * A `fetch`-compatible function. Callers may inject a proxy-aware `fetch` so
 * model calls route through the configured HTTP(S)_PROXY.
 */
export type FetchFn = typeof globalThis.fetch;
export type EmbeddingProviderOptions = {
	apiKey?: string;
	baseURL?: string;
	fetch?: FetchFn;
} & Partial<ProviderCredentials<'aws-bedrock'>>;
type CreateEmbeddingProviderFn = (opts?: EmbeddingProviderOptions) => {
	embeddingModel(model: string): EmbeddingModel;
};

/**
 * A model config can carry one as `wrapFetch`. The host uses it to sign each request in the
 * transport, for a login that a fixed key or header cannot express, such as a token that expires.
 */
type FetchWrapper = (fetch: FetchFn) => FetchFn;

function isFetchWrapper(value: unknown): value is FetchWrapper {
	return typeof value === 'function';
}

function isLanguageModel(config: unknown): config is LanguageModel {
	return typeof config === 'object' && config !== null && 'doGenerate' in config;
}

/**
 * Env-proxy `fetch` fallback for standalone SDK use.
 *
 * `@n8n/agents` is a standalone SDK and deliberately does not depend on `@n8n/backend-network`,
 * so it cannot build the backend's centrally-guarded transport itself.
 * Inside the n8n backend that guarded `fetch` is always injected into {@link createModel} / {@link createEmbeddingModel}
 * (see cli's `createAiProxyFetch`, which wraps `@n8n/backend-network`), and this fallback is never reached.
 */
/**
 * Resolves `globalThis.fetch` per request, the same way the SDK does when no
 * `fetch` is passed, so a transport installed after the model was built is used.
 */
const globalFetch: FetchFn = async (input, init) => await globalThis.fetch(input, init);

function getProxyFetch(): FetchFn | undefined {
	const proxyUrl = process.env.HTTPS_PROXY ?? process.env.HTTP_PROXY;
	if (!proxyUrl) return undefined;

	// eslint-disable-next-line n8n-local-rules/no-uncentralized-http -- standalone SDK cannot depend on @n8n/backend-network; the backend always injects its guarded transport, so this env-proxy path runs only outside the backend (see doc comment above). To drop this: make `fetch` a required arg of createModel/createEmbeddingModel and delete the fallback, so standalone callers always supply their own transport
	const { ProxyAgent } = require('undici') as typeof Undici;
	const dispatcher = new ProxyAgent(proxyUrl);
	return async (url, init) =>
		await globalThis.fetch(url, {
			...init,
			// @ts-expect-error dispatcher is a valid undici option for Node.js fetch
			dispatcher,
		});
}

type EntryBuilder<P extends ProviderId> = (
	creds: ProviderCredentials<P>,
	modelName: string,
	fetch: FetchFn | undefined,
) => LanguageModel;

type RegistryEntry<P extends ProviderId = ProviderId> = {
	build: EntryBuilder<P>;
	toolDeferral?: NativeToolDeferral;
};

type ProviderRegistry = {
	[P in ProviderId]: RegistryEntry<P>;
};

type OpenAiCompatibleCreds = {
	apiKey?: string;
	baseURL?: string;
	headers?: Record<string, string>;
};

/** A model the AI SDK's `wrapLanguageModel` accepts. */
type UnwrappedLanguageModel = Parameters<typeof AiSdk.wrapLanguageModel>[0]['model'];

/**
 * Azure OpenAI scope for Entra Bearer auth. Mirrors the LangChain Azure node's
 * `AZURE_OPENAI_SCOPE` and the `resource` claim the reference impl sends in the
 * client-credentials token request.
 */
const AZURE_OPENAI_ENTRA_RESOURCE = 'https://cognitiveservices.azure.com/';

/** A token this close to its expiry is renewed, so a request does not carry one that expires on the way. */
const ENTRA_TOKEN_RENEWAL_MARGIN_MS = 2 * 60_000;

/**
 * The Entra ID tokens of this process, by a hash of the token request. Each agent run builds a
 * new model, and a token is valid for much longer than a run, so the models share the tokens.
 */
const entraTokens = new Map<string, { accessToken: string; renewAt: number }>();

/** The open token requests. Model requests that start together share one. */
const entraTokenRequests = new Map<string, Promise<string>>();

/** Gives a token, and drops a kept token that an endpoint rejected. */
type EntraTokenProvider = (() => Promise<string>) & { drop: (accessToken: string) => void };

/**
 * Builds a `() => Promise<string>` bearer-token provider for an Azure Entra
 * OAuth2 credential. Ports `N8nOAuth2TokenCredential.getToken` from the
 * LangChain Azure node: mints a token via `@n8n/client-oauth2`'s
 * client-credentials flow. No stored token is needed.
 *
 * A model calls the provider on every request, so the provider uses a token
 * until shortly before it expires.
 *
 * `@ai-sdk/azure`'s `createAzure` accepts this shape directly as `tokenProvider`;
 * it must not be paired with `apiKey`.
 */
function createEntraTokenProvider(
	creds: {
		oauthClientId?: string;
		oauthClientSecret?: string;
		oauthAccessTokenUrl?: string;
		oauthScope?: string;
		oauthAuthentication?: 'body' | 'header';
		oauthTokenData?: { access_token: string } & Record<string, unknown>;
	},
	options: { resource?: string; ssrfBridge?: ClientOAuth2Options['ssrfBridge'] } = {},
): EntraTokenProvider {
	const { oauthClientId, oauthClientSecret, oauthAccessTokenUrl, oauthScope, oauthAuthentication } =
		creds;
	const resource = options.resource ?? AZURE_OPENAI_ENTRA_RESOURCE;
	// The key has all that changes the token or the checks of its request. Two credentials do
	// not share a token, and a caller with an outbound policy does not get one from a caller without.
	const key = createHash('sha256')
		.update(
			JSON.stringify([
				oauthAccessTokenUrl,
				oauthClientId,
				oauthClientSecret,
				oauthScope,
				oauthAuthentication,
				resource,
				options.ssrfBridge !== undefined,
			]),
		)
		.digest('hex');

	const mintToken = async () => {
		if (!oauthClientId || !oauthAccessTokenUrl) {
			throw new Error('Azure Entra OAuth2 credential is missing clientId or accessTokenUrl');
		}
		const { ClientOAuth2 } = require('@n8n/client-oauth2') as typeof import('@n8n/client-oauth2');
		const client = new ClientOAuth2({
			clientId: oauthClientId,
			clientSecret: oauthClientSecret,
			accessTokenUri: oauthAccessTokenUrl,
			scopes: oauthScope?.split(' '),
			authentication: oauthAuthentication,
			additionalBodyProperties: { resource },
			ssrfBridge: options.ssrfBridge,
		});
		const { access_token: accessToken, expires_in: expiresIn } = (
			await client.credentials.getToken()
		).data;

		const now = Date.now();
		for (const [otherKey, other] of entraTokens) {
			if (now >= other.renewAt) entraTokens.delete(otherKey);
		}
		// A token without a lifetime is not kept
		const renewAt = now + Number(expiresIn) * 1000 - ENTRA_TOKEN_RENEWAL_MARGIN_MS;
		if (now < renewAt) entraTokens.set(key, { accessToken, renewAt });
		return accessToken;
	};

	const getToken = async () => {
		const token = entraTokens.get(key);
		if (token && Date.now() < token.renewAt) return token.accessToken;

		let request = entraTokenRequests.get(key);
		if (!request) {
			request = mintToken().finally(() => entraTokenRequests.delete(key));
			entraTokenRequests.set(key, request);
		}
		return await request;
	};
	// A newer token stays: a request that started before the renewal can still be rejected
	const drop = (accessToken: string) => {
		if (entraTokens.get(key)?.accessToken === accessToken) entraTokens.delete(key);
	};
	return Object.assign(getToken, { drop });
}

/**
 * Mints an Entra ID token for the Foundry deployments-list call from a mapped
 * `azure-openai` credential. The token URL is stored on the credential, so the
 * caller passes the instance's SSRF bridge.
 */
export async function mintAzureFoundryDeploymentsToken(
	creds: Record<string, unknown>,
	ssrfBridge?: ClientOAuth2Options['ssrfBridge'],
): Promise<string> {
	const parsed = PROVIDER_CREDENTIAL_SCHEMAS['azure-openai'].parse(creds);
	return await createEntraTokenProvider(parsed, {
		resource: `${AZURE_AI_FOUNDRY_AUDIENCE}/`,
		ssrfBridge,
	})();
}

/**
 * Wraps a `fetch` so each request carries an `Authorization: Bearer <token>`
 * header resolved from a token provider. Used for Foundry Entra, where
 * `buildOpenAiCompatible` has no `tokenProvider` slot.
 */
function withBearerAuth(fetch: FetchFn | undefined, tokenProvider: () => Promise<string>): FetchFn {
	const base = fetch ?? globalFetch;
	return async (input, init) => {
		const token = await tokenProvider();
		const headers = new Headers(init?.headers);
		headers.set('Authorization', `Bearer ${token}`);
		return await base(input, { ...init, headers });
	};
}

/**
 * Wraps a `fetch` so a 401 drops the Entra ID token of the request. The next request then
 * gets a new token and does not wait for the kept one to expire.
 */
function withEntraTokenDrop(
	fetch: FetchFn | undefined,
	tokenProvider: EntraTokenProvider,
): FetchFn {
	const base = fetch ?? globalFetch;
	return async (input, init) => {
		const response = await base(input, init);
		if (response.status === 401) {
			const authorization = new Headers(init?.headers).get('authorization');
			if (authorization) tokenProvider.drop(authorization.replace(/^Bearer /, ''));
		}
		return response;
	};
}

/**
 * Shared builder for OpenAI-compatible HTTP providers. Prefer this over
 * `@ai-sdk/<provider>` packages that pull optional NAPI binaries or v4-only types.
 */
export function buildOpenAiCompatible(
	name: string,
	defaultBaseURL: string | undefined,
	creds: OpenAiCompatibleCreds,
	model: string,
	fetch: FetchFn | undefined,
	options?: {
		includeUsage?: boolean;
		supportsStructuredOutputs?: boolean;
		supportedUrls?: Record<string, RegExp[]>;
	},
): UnwrappedLanguageModel {
	const { createOpenAICompatible } =
		require('@ai-sdk/openai-compatible') as typeof import('@ai-sdk/openai-compatible');
	const baseURL = creds.baseURL ?? defaultBaseURL;
	if (!baseURL) {
		throw new Error(`baseURL is required for OpenAI-compatible provider "${name}"`);
	}
	const supportedUrls = options?.supportedUrls;
	return createOpenAICompatible({
		name,
		baseURL,
		apiKey: creds.apiKey,
		headers: creds.headers,
		fetch,
		includeUsage: options?.includeUsage,
		supportsStructuredOutputs: options?.supportsStructuredOutputs,
		...(supportedUrls && { supportedUrls: () => supportedUrls }),
	})(model);
}

/** The `openai` call options that the OpenAI-compatible chat adapter reads. */
const OPENAI_COMPATIBLE_CHAT_OPTIONS = new Set([
	'reasoningEffort',
	'strictJsonSchema',
	'textVerbosity',
	'user',
]);

/**
 * The chat route of an `openai/` model on a custom base URL. A server there
 * speaks chat completions but is not OpenAI, so it gets the OpenAI-compatible
 * adapter. That adapter accepts streams that leave out fields OpenAI always
 * sends, and it sends back the metadata a server attaches to a tool call. The
 * options keep what the OpenAI chat adapter sent: usage on streams, JSON Schema
 * response formats, and image URLs.
 */
function buildOpenAiCompatibleChat(
	creds: OpenAiCompatibleCreds,
	model: string,
	fetch: FetchFn,
): ReturnType<typeof AiSdk.wrapLanguageModel> {
	// Without a key, `createOpenAI` falls back to OPENAI_API_KEY. This adapter has
	// no fallback, so it gets the same key, or the chat route sends no auth.
	const apiKey = creds.apiKey ?? process.env.OPENAI_API_KEY;
	const chat = buildOpenAiCompatible('openai', undefined, { ...creds, apiKey }, model, fetch, {
		includeUsage: true,
		supportsStructuredOutputs: true,
		supportedUrls: { 'image/*': [/^https?:\/\/.*$/] },
	});
	// The adapter sends each `openai` option it does not know as a raw body
	// field, so the OpenAI-only options (such as the prompt cache key) are dropped.
	return loadAi().wrapLanguageModel({
		model: chat,
		middleware: {
			transformParams: async ({ params }) => {
				const openai = params.providerOptions?.openai;
				if (!openai) return params;
				return {
					...params,
					providerOptions: {
						...params.providerOptions,
						openai: Object.fromEntries(
							Object.entries(openai).filter(([key]) => OPENAI_COMPATIBLE_CHAT_OPTIONS.has(key)),
						),
					},
				};
			},
		},
	});
}

/**
 * Defaults Responses calls to `store: false`. The runtime replays the whole
 * history each turn, but with the SDK default (`store: true`) earlier output
 * goes out as `item_reference` items. Only the server and the OpenAI org that
 * stored them can resolve these. Proxies such as LiteLLM do not store them, and
 * a new API key (for example after a switch away from Gateway credits) belongs
 * to a different org. In both cases every later turn fails. With `store: false`
 * the SDK sends full items, asks for encrypted reasoning, and drops replayed
 * reasoning that has no encrypted content, so broken sessions recover.
 */
export function statelessResponses(
	model: Parameters<typeof AiSdk.wrapLanguageModel>[0]['model'],
): ReturnType<typeof AiSdk.wrapLanguageModel> {
	const { wrapLanguageModel, defaultSettingsMiddleware } = loadAi();
	return wrapLanguageModel({
		model,
		middleware: defaultSettingsMiddleware({
			settings: { providerOptions: { openai: { store: false } } },
		}),
	});
}

/**
 * Sends a requested reasoning level to a custom endpoint whatever the model id.
 * The OpenAI SDK sends reasoning only for model ids it knows as OpenAI reasoning
 * models and drops it for all others without an error. A custom endpoint names
 * its own models (for example Claude behind an OpenAI-compatible proxy), so the
 * SDK cannot tell from the id.
 */
function sendRequestedReasoning(
	model: Parameters<typeof AiSdk.wrapLanguageModel>[0]['model'],
): ReturnType<typeof AiSdk.wrapLanguageModel> {
	return loadAi().wrapLanguageModel({
		model,
		middleware: {
			transformParams: async ({ params }) => {
				const openai = params.providerOptions?.openai;
				const requested =
					(params.reasoning !== undefined &&
						params.reasoning !== 'provider-default' &&
						params.reasoning !== 'none') ||
					openai?.reasoningEffort !== undefined;
				if (!requested || openai?.forceReasoning !== undefined) return params;
				return {
					...params,
					providerOptions: {
						...params.providerOptions,
						openai: { ...openai, forceReasoning: true },
					},
				};
			},
		},
	});
}

type OpenAiCompatibleProviderId = 'nvidia';

export function isOfficialOpenAiBaseUrl(baseURL: string | undefined): boolean {
	return baseURL?.replace(/\/+$/, '') === 'https://api.openai.com/v1';
}

/**
 * The custom base URL of a model config. Reads `baseURL`, then the `url` alias,
 * the same way `createModel` does. An empty value means the provider default.
 */
function getConfigBaseUrl(model: unknown): string | undefined {
	if (!isRecord(model) || isLanguageModel(model)) return undefined;
	const baseURL = model.baseURL ?? model.url;
	return typeof baseURL === 'string' && baseURL !== '' ? baseURL : undefined;
}

/**
 * Whether a model on the `anthropic` provider has a name that is not a Claude
 * model id, for example a gateway alias, and no default limit in the runtime.
 * The Anthropic SDK gives such a name an output limit of 4096 tokens. It reads
 * a name with `claude-` in it (case-sensitive) as a Claude model, and uses the
 * limit of that model family. Claude on Bedrock counts too: the Bedrock SDK
 * sends a fixed thinking budget plus 4096 tokens, or no limit. A Claude
 * deployment on Foundry counts when the SDK gets neither its served model nor
 * a deployment name with `claude-` in it.
 */
export function usesAnthropicSdkOutputLimit(model: ModelConfig): boolean {
	const modelId = getModelIdString(model);
	return (
		isAwsBedrockAnthropicModel(modelId) ||
		(isAzureFoundryAnthropicModel(modelId) && !getCatalogModelId(model).includes('claude-')) ||
		(modelId.startsWith('anthropic/') &&
			!modelId.includes('claude-') &&
			resolveDefaultMaxOutputTokens(modelId) === undefined)
	);
}
/** Whether a model accepts the stable and volatile prompt sections as separate system messages. */
export function supportsSplitSystemMessages(model: ModelConfig): boolean {
	const modelId = getModelIdString(model);
	// Bedrock joins leading system messages into one system list, with the cache point between them.
	if (isAnthropicMessagesProvider(modelId) || isAwsBedrockAnthropicModel(modelId)) return true;
	switch (modelId.split('/')[0]) {
		case 'openrouter':
			return true;
		case 'openai': {
			const baseURL = getConfigBaseUrl(model);
			return baseURL === undefined || isOfficialOpenAiBaseUrl(baseURL);
		}
		default:
			return false;
	}
}

/**
 * Microsoft Foundry exposes an OpenAI-compatible `/openai/v1` base on
 * `*.services.ai.azure.com`. `@ai-sdk/azure`'s URL builder assumes the classic
 * `*.openai.azure.com` shape (it appends `/openai` and injects
 * `/deployments/{id}`), which mangles the Foundry URL into `…/openai/v1/openai`.
 * Drive it as a plain OpenAI-compatible endpoint so the configured base is used
 * verbatim. The model id is the deployment name, which Foundry matches against.
 */
function buildAzureFoundryModel(
	creds: ProviderCredentials<'azure-openai'>,
	model: string,
	fetch: FetchFn | undefined,
): LanguageModel {
	const { baseURL, apiKey, catalogModelId } = creds;
	// Neither SDK takes a token provider, so Entra ID wraps the transport to
	// send a fresh `Authorization: Bearer <token>` on every request.
	const isEntra = isAzureEntraCredential(creds);
	const tokenProvider = isEntra
		? createEntraTokenProvider(creds, { ssrfBridge: creds.ssrfBridge })
		: undefined;
	const transport = tokenProvider
		? withBearerAuth(withEntraTokenDrop(fetch, tokenProvider), tokenProvider)
		: fetch;

	if (model.startsWith(AZURE_FOUNDRY_ANTHROPIC_PREFIX)) {
		return buildAzureFoundryAnthropicModel(baseURL, isEntra ? undefined : apiKey, transport, {
			deployment: model.slice(AZURE_FOUNDRY_ANTHROPIC_PREFIX.length),
			servedModel: catalogModelId ? splitModelId(catalogModelId).model : undefined,
		});
	}
	// Azure does not say which API a deployment serves. The agent flag selects
	// Responses. An unset style stays on Chat Completions.
	if (creds.apiStyle === 'responses') {
		return buildAzureFoundryResponsesModel(creds, model, transport, isEntra);
	}
	return buildOpenAiCompatible(
		'azure-openai',
		undefined,
		isEntra ? { baseURL } : { apiKey, baseURL },
		model,
		transport,
	);
}

/**
 * Calls a Foundry deployment on `{baseURL}/responses`. The deployment name is not
 * an OpenAI model id, so reasoning must be forced when the agent requested it.
 * `store: false` sends full items on later turns. A placeholder key keeps Entra
 * off `OPENAI_API_KEY`; the bearer transport replaces that header.
 */
function buildAzureFoundryResponsesModel(
	creds: ProviderCredentials<'azure-openai'>,
	model: string,
	transport: FetchFn | undefined,
	isEntra: boolean,
): LanguageModel {
	const { createOpenAI } = require('@ai-sdk/openai') as typeof import('@ai-sdk/openai');
	const provider = createOpenAI({
		apiKey: isEntra ? 'entra-id' : creds.apiKey,
		baseURL: creds.baseURL,
		fetch: transport,
	});
	return statelessResponses(sendRequestedReasoning(provider(model)));
}

/**
 * Claude on Foundry answers on `<resource origin>/anthropic`; the SDK appends
 * `/messages` to the versioned base. The SDK reads output limits, structured
 * output and thinking support from the model id, so it gets the served model
 * when known, and the request still names the deployment.
 */
function buildAzureFoundryAnthropicModel(
	baseURL: string | undefined,
	apiKey: string | undefined,
	transport: FetchFn | undefined,
	{ deployment, servedModel }: { deployment: string; servedModel?: string },
): LanguageModel {
	if (!baseURL) throw new Error('baseURL is required for a Microsoft Foundry credential');
	const { createAnthropic } = require('@ai-sdk/anthropic') as typeof import('@ai-sdk/anthropic');
	return createAnthropic({
		baseURL: `${getAzureFoundryOrigin(baseURL)}/anthropic/v1`,
		// Without an API key the SDK needs some credential. The placeholder bearer
		// token also keeps it from reading ANTHROPIC_API_KEY off the host; the Entra
		// transport replaces it on every request.
		...(apiKey ? { apiKey } : { authToken: 'entra-id' }),
		fetch: servedModel ? withRequestModel(transport, deployment) : transport,
	})(servedModel ?? deployment);
}

/** Wraps a `fetch` so each JSON request body names `model` instead of the SDK's model id. */
function withRequestModel(fetch: FetchFn | undefined, model: string): FetchFn {
	const base = fetch ?? globalFetch;
	return async (input, init) => {
		if (typeof init?.body !== 'string') return await base(input, init);
		const body: unknown = JSON.parse(init.body);
		if (!isRecord(body)) return await base(input, init);
		return await base(input, { ...init, body: JSON.stringify({ ...body, model }) });
	};
}

function openAiCompatibleEntry<P extends OpenAiCompatibleProviderId>(
	name: P,
	defaultBaseURL: string,
	options?: { includeUsage?: boolean; supportsStructuredOutputs?: boolean },
): RegistryEntry<P> {
	return {
		build: (creds, model, fetch) =>
			buildOpenAiCompatible(name, defaultBaseURL, creds, model, fetch, options),
	};
}

/**
 * Registry of language model providers.
 * Each entry maps a provider id to a builder that loads its @ai-sdk/* package
 * and instantiates the model. Credentials are Zod-validated before being passed in.
 */
const LANGUAGE_PROVIDERS: ProviderRegistry = {
	openai: {
		toolDeferral: openAiToolDeferral,
		build: (creds, model, fetch) => {
			const { createOpenAI } = require('@ai-sdk/openai') as typeof import('@ai-sdk/openai');
			const { apiStyle, statelessResponses: isStateless, ...providerCreds } = creds;
			const { baseURL } = providerCreds;
			// The official API serves /responses, which the provider's default model
			// targets. OpenAI credentials also carry that base URL. `isOpenAiCustomEndpoint`
			// reads the model-discovery host list, so a host added there to fix a model
			// dropdown also stops this endpoint from being probed.
			if (baseURL === undefined || !isOpenAiCustomEndpoint(baseURL)) {
				const provider = createOpenAI({ ...providerCreds, fetch });
				return apiStyle === 'chat' ? provider.chat(model) : statelessResponses(provider(model));
			}
			// A custom baseURL can sit behind a reverse proxy whose catch-all answers
			// 200 with an HTML page, which the SDK stream parser accepts as an empty
			// stream. Every route through such an endpoint runs on the guarded
			// transport, whichever API the user pinned.
			const guardedFetch = guardOpenAiRoutes(fetch ?? globalFetch);
			const guarded = createOpenAI({ ...providerCreds, fetch: guardedFetch });
			// `apiStyle` is the explicit override and wins over the automatic choice:
			// it pins the route, so a refusal on it surfaces instead of falling back.
			if (apiStyle === 'chat') return buildOpenAiCompatibleChat(providerCreds, model, guardedFetch);
			if (apiStyle === 'responses') {
				const pinned = sendRequestedReasoning(guarded(model));
				return isStateless ? statelessResponses(pinned) : pinned;
			}
			// Without it, only the endpoint knows whether it is a proxy for real
			// OpenAI or an OpenAI-COMPATIBLE server, so both adapters share the
			// transport and the first answer decides.
			return withChatCompletionsFallback(
				(headers) => endpointRouteKey(baseURL, providerCreds, headers),
				statelessResponses(sendRequestedReasoning(guarded(model))),
				buildOpenAiCompatibleChat(providerCreds, model, guardedFetch),
			);
		},
	},
	custom: {
		build: (creds, model, fetch) =>
			buildOpenAiCompatible('custom', undefined, creds, model, fetch, {
				supportsStructuredOutputs: creds.supportsStructuredOutputs,
			}),
	},
	ollama: {
		build: (creds, model, fetch) =>
			buildOpenAiCompatible(
				'ollama',
				undefined,
				{
					...creds,
					baseURL: ensureUrlPathSuffix(creds.baseURL ?? 'http://localhost:11434', '/v1'),
				},
				model,
				fetch,
				{ includeUsage: true, supportsStructuredOutputs: true },
			),
	},
	anthropic: {
		toolDeferral: anthropicToolDeferral,
		build: (creds, model, fetch) => {
			const { createAnthropic } =
				require('@ai-sdk/anthropic') as typeof import('@ai-sdk/anthropic');
			let normalizedBaseURL = creds.baseURL;
			// The SDK expects the versioned base (default `https://api.anthropic.com/v1`),
			// but n8n Anthropic credentials store the host without `/v1` — their
			// consumers append the version segment themselves.
			if (normalizedBaseURL) {
				const url = new URL(normalizedBaseURL);
				if (!url.pathname.replace(/\/$/, '').endsWith('/v1')) {
					url.pathname = url.pathname.replace(/\/?$/, '/v1');
					normalizedBaseURL = url.toString();
				}
			}
			return createAnthropic({ ...creds, baseURL: normalizedBaseURL, fetch })(model);
		},
	},
	'google-vertex-anthropic': {
		build: (creds, model, fetch) => {
			const { createVertexAnthropic } =
				require('@ai-sdk/google-vertex/anthropic') as typeof import('@ai-sdk/google-vertex/anthropic');
			const googleAuthOptions = parseGoogleVertexAuthOptions(creds.googleCredentials);
			return createVertexAnthropic({
				project: creds.project,
				location: creds.location,
				baseURL: creds.baseURL,
				headers: creds.headers,
				...(googleAuthOptions ? { googleAuthOptions } : {}),
				fetch,
			})(model);
		},
	},
	google: {
		build: (creds, model, fetch) => {
			const { createGoogle } = require('@ai-sdk/google') as typeof import('@ai-sdk/google');
			// The SDK expects a version-qualified base (its own default ends in
			// `/v1beta`), but `googlePalmApi.host` stores the bare host — the Gemini
			// node's SDK appends the API version itself. Passing the host through
			// unqualified drops the version from every request path, and Google
			// answers 404 for any model.
			const normalizedBaseURL = creds.baseURL
				? ensureUrlPathSuffix(creds.baseURL, '/v1beta')
				: creds.baseURL;
			return createGoogle({ ...creds, baseURL: normalizedBaseURL, fetch })(model);
		},
	},
	'google-vertex': {
		build: createGoogleVertexModel,
	},
	xai: {
		build: (creds, model, fetch) => {
			const { createXai } = require('@ai-sdk/xai') as typeof import('@ai-sdk/xai');
			return createXai({ ...creds, fetch }).chat(model);
		},
	},
	groq: {
		build: (creds, model, fetch) => {
			const { createGroq } = require('@ai-sdk/groq') as typeof import('@ai-sdk/groq');
			return createGroq({ ...creds, fetch })(model);
		},
	},
	deepseek: {
		build: (creds, model, fetch) => {
			const { createDeepSeek } = require('@ai-sdk/deepseek') as typeof import('@ai-sdk/deepseek');
			return createDeepSeek({ ...creds, fetch })(model);
		},
	},
	cohere: {
		build: (creds, model, fetch) => {
			const { createCohere } = require('@ai-sdk/cohere') as typeof import('@ai-sdk/cohere');
			return createCohere({ ...creds, fetch })(model);
		},
	},
	mistral: {
		build: (creds, model, fetch) => {
			const { createMistral } = require('@ai-sdk/mistral') as typeof import('@ai-sdk/mistral');
			return createMistral({ ...creds, fetch })(model);
		},
	},
	vercel: {
		build: (creds, model, fetch) => {
			const { createGateway } = require('@ai-sdk/gateway') as typeof import('@ai-sdk/gateway');
			return createGateway({ ...creds, fetch })(model);
		},
	},
	openrouter: {
		build: (creds, model, fetch) => {
			const { createOpenRouter } =
				require('@openrouter/ai-sdk-provider') as typeof import('@openrouter/ai-sdk-provider');
			return wrapOpenRouterModel(
				createOpenRouter({ apiKey: creds.apiKey, baseURL: creds.baseURL, fetch })(model),
			);
		},
	},
	nvidia: openAiCompatibleEntry('nvidia', 'https://integrate.api.nvidia.com/v1', {}),
	moonshotai: {
		build: (creds, model, fetch) => {
			const { createMoonshotAI } =
				require('@ai-sdk/moonshotai') as typeof import('@ai-sdk/moonshotai');
			return createMoonshotAI({ ...creds, fetch })(model);
		},
	},
	alibaba: {
		build: (creds, model, fetch) => {
			const { createAlibaba } = require('@ai-sdk/alibaba') as typeof import('@ai-sdk/alibaba');
			// The SDK expects the OpenAI-compatible base, but n8n Alibaba credentials
			// store the region's bare host — Alibaba serves its native and its
			// OpenAI-compatible API under different paths on that host.
			const normalizedBaseURL = creds.baseURL
				? ensureUrlPathSuffix(creds.baseURL, '/compatible-mode/v1')
				: creds.baseURL;
			return createAlibaba({ ...creds, baseURL: normalizedBaseURL, fetch })(model);
		},
	},
	minimax: {
		build: (creds, model, fetch) => {
			const { createMiniMax } = require('@ai-sdk/minimax') as typeof import('@ai-sdk/minimax');
			// The SDK speaks MiniMax's Anthropic-compatible API, which MiniMax also
			// recommends, but n8n MiniMax credentials store the OpenAI-compatible base.
			const normalizedBaseURL = creds.baseURL
				? ensureUrlPathSuffix(creds.baseURL, '/anthropic/v1', { stripSuffix: '/v1' })
				: creds.baseURL;
			return createMiniMax({ ...creds, baseURL: normalizedBaseURL, fetch })(model);
		},
	},
	'azure-openai': {
		build: (creds, model, fetch) => {
			const { baseURL, resourceName, apiVersion, apiKey, endpointType } = creds;
			const isEntra = isAzureEntraCredential(creds);

			if (endpointType === 'foundry') return buildAzureFoundryModel(creds, model, fetch);
			if (model.startsWith(AZURE_FOUNDRY_ANTHROPIC_PREFIX)) {
				throw new Error('Claude deployments need a Microsoft Foundry credential');
			}

			// Classic Azure OpenAI (`*.openai.azure.com`, or `resourceName` only).
			// Use chat completions over deployment-based URLs so the credential's
			// date-based `apiVersion` (e.g. `2025-03-01-preview`) matches the URL
			// scheme Azure expects — mirroring the LangChain Azure node, which
			// forces `useResponsesApi: false`. The SDK's default `provider(model)`
			// selects the Responses API + the `/v1/` path, which Azure rejects with
			// "API version not supported" for date-based versions.
			//
			// Agents no longer accept new Classic credentials, but published agents
			// keep running: the model id is used as the deployment name.
			const { createAzure } = require('@ai-sdk/azure') as typeof import('@ai-sdk/azure');
			let normalizedBaseURL = baseURL;
			// SDK expects url like `https://resourceName.openai.azure.com/openai`
			if (normalizedBaseURL) {
				const url = new URL(normalizedBaseURL);
				if (!url.pathname.endsWith('/openai')) {
					url.pathname = url.pathname.replace(/\/?$/, '/openai');
					normalizedBaseURL = url.toString();
				}
			}
			// `@ai-sdk/azure` rejects `apiKey + tokenProvider` together, so pass
			// exactly one. Entra mints a Bearer via the token provider; apiKey
			// drives the `api-key` header path.
			const tokenProvider = isEntra
				? createEntraTokenProvider(creds, { ssrfBridge: creds.ssrfBridge })
				: undefined;
			const auth = tokenProvider
				? { tokenProvider, fetch: withEntraTokenDrop(fetch, tokenProvider) }
				: { apiKey, fetch };
			return createAzure({
				resourceName,
				baseURL: normalizedBaseURL,
				apiVersion,
				useDeploymentBasedUrls: true,
				...auth,
			}).chat(model);
		},
	},
	'aws-bedrock': {
		build: (creds, model, fetch) => {
			const { createAmazonBedrock } =
				require('@ai-sdk/amazon-bedrock') as typeof import('@ai-sdk/amazon-bedrock');
			return createAmazonBedrock({
				...creds,
				// An empty key stops the SDK from reading AWS_BEARER_TOKEN_BEDROCK from the process env.
				apiKey: '',
				// With an empty base URL, the SDK reads `AWS_ENDPOINT_URL_BEDROCK_RUNTIME` and
				// `AWS_ENDPOINT_URL` from the process env, then builds the regional endpoint.
				baseURL: creds.baseURL || undefined,
				fetch,
			})(model);
		},
	},
};

const SUPPORTED_PROVIDERS = Object.keys(LANGUAGE_PROVIDERS).join(', ');

export function resolveNativeToolDeferral(config: ModelConfig): NativeToolDeferral | undefined {
	// A pre-built model does not expose its endpoint.
	if (isLanguageModel(config)) return undefined;
	const { provider, model } = splitModelId(getModelIdString(config));
	const entry = Object.entries(LANGUAGE_PROVIDERS).find(([id]) => id === provider)?.[1];
	const implementation = entry?.toolDeferral;
	if (!implementation?.supports(model, config)) return undefined;
	return implementation;
}

/**
 * Provider packages are loaded dynamically via require() so only the
 * provider needed at runtime must be installed.
 */
export function createModel(
	config: ModelConfig,
	fetch?: FetchFn,
	telemetry?: BuiltTelemetry,
): LanguageModel {
	if (isLanguageModel(config)) {
		// `LanguageModel` also types model ID strings. Only model objects are wrapped.
		return typeof config === 'string' ? config : withModelUsageReporting(config);
	}

	const rawId = typeof config === 'string' ? config : config.id;
	if (!rawId || rawId.trim() === '') {
		throw new Error('Model ID is required');
	}

	const slashIndex = rawId.indexOf('/');
	if (slashIndex <= 0) {
		throw new Error(`Invalid model ID "${rawId}": expected "provider/model-name" format`);
	}
	const provider = rawId.slice(0, slashIndex) as ProviderId;
	const modelName = rawId.slice(slashIndex + 1);

	const entry = LANGUAGE_PROVIDERS[provider];
	if (!entry) {
		throw new Error(
			`Unsupported provider: "${provider}". Supported providers: ${SUPPORTED_PROVIDERS}`,
		);
	}

	// Collect credential fields: strip `id`, pass the rest to Zod validation.
	let credFields: Record<string, unknown> = {};
	let modelUsageCredential: ModelUsageCredential | undefined;
	if (typeof config !== 'string') {
		const { id: _id, modelUsageCredential: credential, ...rest } = config;
		credFields = rest;
		// Set by the host for model usage records. It is not a field of the provider.
		if (isModelUsageCredential(credential)) {
			// Copy only the known field, so nothing else in the value can reach a usage record.
			modelUsageCredential =
				'id' in credential ? { id: credential.id } : { managedBy: credential.managedBy };
		}
	}
	// Host configs (e.g. Instance AI's `{ id, url }` for OpenAI-compatible
	// endpoints) spell the base URL as `url`; the provider schemas only know
	// `baseURL`, and Zod strips unknown keys, so normalize before validation.
	// An EMPTY url means "no custom endpoint" (Instance AI emits `url: ''` for
	// the api-key-only config) and must keep the provider default.
	if (typeof credFields.url === 'string' && credFields.baseURL === undefined) {
		const { url, ...restCreds } = credFields;
		credFields = url ? { ...restCreds, baseURL: url } : restCreds;
	}

	const schema = PROVIDER_CREDENTIAL_SCHEMAS[provider];
	const parsed = schema.safeParse(credFields);
	if (!parsed.success) {
		const issues = parsed.error.issues
			.map((i) => `  - ${i.path.join('.')}: ${i.message}`)
			.join('\n');
		throw new Error(`Invalid credentials for provider "${provider}":\n${issues}`);
	}

	// Caller-injected transport wins; fall back to the ambient env-proxy resolver.
	const baseTransport = fetch ?? getProxyFetch();
	// The tracing below wraps this, so a trace never holds what the wrapper adds.
	const transport = isFetchWrapper(credFields.wrapFetch)
		? credFields.wrapFetch(baseTransport ?? globalFetch)
		: baseTransport;
	const resolvedFetch = telemetry?.traceModelRequests
		? traceModelRequests(transport ?? globalFetch, telemetry, provider, modelName)
		: transport;
	// Type cast: the registry guarantees the schema and builder are aligned per provider.
	const model = (entry.build as EntryBuilder<typeof provider>)(
		parsed.data,
		modelName,
		resolvedFetch,
	);
	return typeof model === 'string'
		? model
		: withModelUsageReporting(model, provider, modelUsageCredential, rawId);
}

/**
 * Registry of embedding provider packages and their factory function names.
 * Each AI SDK provider follows the same pattern:
 *   createProvider({ apiKey }).embeddingModel(modelName)
 *
 * To add a new provider, install its @ai-sdk/* package and add an entry here.
 */
const BEDROCK_SDK = '@ai-sdk/amazon-bedrock';

const EMBEDDING_PROVIDERS = {
	openai: { pkg: '@ai-sdk/openai', factory: 'createOpenAI' },
	google: { pkg: '@ai-sdk/google', factory: 'createGoogle' },
	mistral: { pkg: '@ai-sdk/mistral', factory: 'createMistral' },
	cohere: { pkg: '@ai-sdk/cohere', factory: 'createCohere' },
	amazon: { pkg: BEDROCK_SDK, factory: 'createAmazonBedrock' },
	bedrock: { pkg: BEDROCK_SDK, factory: 'createAmazonBedrock' },
} as const;

/**
 * The Bedrock SDK reads any key material left undefined from the process environment.
 * Giving each of those fields a value keeps the resolved credential the only one that can
 * sign the request. An empty `apiKey` leaves the provider on SigV4, which is the scheme
 * the chat models use; `sessionToken` needs no default, because the SDK only looks it up
 * when one of the two keys is absent. `region` is not key material and a caller may leave
 * it to the environment, so it stays as it arrived.
 */
function withPinnedBedrockAuth(options: EmbeddingProviderOptions): EmbeddingProviderOptions {
	return {
		...options,
		apiKey: options.apiKey ?? '',
		accessKeyId: options.accessKeyId ?? '',
		secretAccessKey: options.secretAccessKey ?? '',
	};
}

type EmbeddingProvider = keyof typeof EMBEDDING_PROVIDERS;
type EmbeddingModelId = `${EmbeddingProvider}/${string}`;

/**
 * Create an embedding model from a "provider/model" string (e.g. "openai/text-embedding-3-small").
 * Supports any AI SDK provider that exposes `.embeddingModel()`.
 * The provider package must be installed at runtime.
 */
export function createEmbeddingModel(
	embedderString: EmbeddingModelId | (string & {}),
	options?: string | EmbeddingProviderOptions,
): EmbeddingModel {
	const [provider, ...rest] = embedderString.split('/');
	const modelName = rest.join('/');

	const entry = EMBEDDING_PROVIDERS[provider as EmbeddingProvider];
	if (!entry) {
		const supported = Object.keys(EMBEDDING_PROVIDERS).join(', ');
		throw new Error(`Unsupported embedding provider: "${provider}". Supported: ${supported}`);
	}

	const mod = require(entry.pkg) as Record<string, CreateEmbeddingProviderFn>;
	const factory = mod[entry.factory];
	const providerOptions = typeof options === 'string' ? { apiKey: options } : options;
	// Only when the caller named a credential. n8n always does, because the credential
	// resolver returns an object; a caller of this package that passes nothing has no
	// credential to protect and keeps the SDK's own lookup.
	const resolved =
		entry.pkg === BEDROCK_SDK && providerOptions !== undefined
			? withPinnedBedrockAuth(providerOptions)
			: providerOptions;
	return factory(resolved).embeddingModel(modelName);
}
