import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleVertex } from '@ai-sdk/google-vertex';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import type { LanguageModel } from 'ai';

import {
	mintAzureFoundryDeploymentsToken,
	createEmbeddingModel,
	createModel,
	supportsSplitSystemMessages,
	usesOfficialAnthropicApi,
} from '../model/model-factory';
import { forgetEndpointApiStyles } from '../model/openai-api-style';

type ProviderOpts = {
	apiKey?: string;
	authToken?: string;
	baseURL?: string;
	fetch?: typeof globalThis.fetch;
	headers?: Record<string, string>;
	includeUsage?: boolean;
	supportsStructuredOutputs?: boolean;
};

// All providers are mocked via vi.mock so require() inside the registry entries
// returns these stubs instead of the real packages.
vi.mock('@ai-sdk/anthropic', () => ({
	createAnthropic: (opts?: ProviderOpts) => (model: string) => ({
		provider: 'anthropic',
		modelId: model,
		apiKey: opts?.apiKey,
		authToken: opts?.authToken,
		baseURL: opts?.baseURL,
		fetch: opts?.fetch,
		headers: opts?.headers,
		specificationVersion: 'v3',
	}),
}));

vi.mock('@ai-sdk/openai', () => {
	// The stubs really call the endpoint: `doGenerate`/`doStream` POST through the
	// injected fetch to the path their API lives on, and throw an ai-sdk-shaped
	// error (an `APICallError` carries `statusCode`) when the endpoint rejects it.
	const buildModel =
		(opts: ProviderOpts | undefined, api?: 'chat-completions') => (model: string) => {
			const callEndpoint = async (options?: { providerOptions?: unknown }) => {
				const base = (opts?.baseURL ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
				const url = `${base}${api === 'chat-completions' ? '/chat/completions' : '/responses'}`;
				const response = await (opts?.fetch ?? globalThis.fetch)(url, { method: 'POST' });
				if (!response.ok) {
					throw Object.assign(new Error(`Endpoint returned ${response.status}`), {
						statusCode: response.status,
						url,
					});
				}
				return { api, url, providerOptions: options?.providerOptions };
			};
			return {
				provider: 'openai',
				modelId: model,
				api,
				apiKey: opts?.apiKey,
				baseURL: opts?.baseURL,
				fetch: opts?.fetch,
				headers: opts?.headers,
				// Match the real provider: `ai` adapts a v3 model and reads its result content.
				specificationVersion: 'v4',
				supportedUrls: {},
				doGenerate: callEndpoint,
				doStream: callEndpoint,
			};
		};

	return {
		createOpenAI: (opts?: ProviderOpts) =>
			Object.assign(buildModel(opts), {
				chat: buildModel(opts, 'chat-completions'),
				embeddingModel: (model: string) => ({
					provider: 'openai',
					modelId: model,
					apiKey: opts?.apiKey,
					baseURL: opts?.baseURL,
					specificationVersion: 'v2',
				}),
			}),
	};
});

vi.mock('@ai-sdk/google', () => ({
	createGoogle: (opts?: ProviderOpts) => (model: string) => ({
		provider: 'google',
		modelId: model,
		apiKey: opts?.apiKey,
		baseURL: opts?.baseURL,
		fetch: opts?.fetch,
		specificationVersion: 'v3',
	}),
}));

vi.mock('@ai-sdk/google-vertex', () => ({
	createGoogleVertex: vi.fn((opts: Record<string, unknown>) => (model: string) => ({
		...opts,
		provider: 'google-vertex',
		modelId: model,
		specificationVersion: 'v4',
	})),
}));

vi.mock('@ai-sdk/xai', () => ({
	createXai: (opts?: ProviderOpts) => ({
		chat: (model: string) => ({
			provider: 'xai',
			modelId: model,
			apiKey: opts?.apiKey,
			fetch: opts?.fetch,
			specificationVersion: 'v3',
		}),
	}),
}));

vi.mock('@ai-sdk/groq', () => ({
	createGroq: (opts?: ProviderOpts) => (model: string) => ({
		provider: 'groq',
		modelId: model,
		apiKey: opts?.apiKey,
		fetch: opts?.fetch,
		specificationVersion: 'v3',
	}),
}));

vi.mock('@ai-sdk/deepseek', () => ({
	createDeepSeek: (opts?: ProviderOpts) => (model: string) => ({
		provider: 'deepseek',
		modelId: model,
		apiKey: opts?.apiKey,
		fetch: opts?.fetch,
		specificationVersion: 'v3',
	}),
}));

vi.mock('@ai-sdk/cohere', () => ({
	createCohere: (opts?: ProviderOpts) => (model: string) => ({
		provider: 'cohere',
		modelId: model,
		apiKey: opts?.apiKey,
		fetch: opts?.fetch,
		specificationVersion: 'v3',
	}),
}));

vi.mock('@ai-sdk/mistral', () => ({
	createMistral: (opts?: ProviderOpts) => (model: string) => ({
		provider: 'mistral',
		modelId: model,
		apiKey: opts?.apiKey,
		fetch: opts?.fetch,
		specificationVersion: 'v3',
	}),
}));

vi.mock('@ai-sdk/gateway', () => ({
	createGateway: (opts?: ProviderOpts) => (model: string) => ({
		provider: 'vercel',
		modelId: model,
		apiKey: opts?.apiKey,
		baseURL: opts?.baseURL,
		fetch: opts?.fetch,
		specificationVersion: 'v3',
	}),
}));

vi.mock('@ai-sdk/azure', () => ({
	createAzure: (opts?: {
		apiKey?: string;
		resourceName?: string;
		apiVersion?: string;
		baseURL?: string;
		useDeploymentBasedUrls?: boolean;
		tokenProvider?: () => Promise<string>;
		fetch?: typeof globalThis.fetch;
	}) => ({
		// The factory calls `.chat(model)` (chat completions over deployment
		// URLs), not the default responses model. Surface that via the
		// returned object's `chat` builder and the captured options.
		chat: (model: string) => ({
			provider: 'azure-openai',
			modelId: model,
			apiKey: opts?.apiKey,
			resourceName: opts?.resourceName,
			apiVersion: opts?.apiVersion,
			baseURL: opts?.baseURL,
			useDeploymentBasedUrls: opts?.useDeploymentBasedUrls,
			tokenProvider: opts?.tokenProvider,
			fetch: opts?.fetch,
			builder: 'chat',
			specificationVersion: 'v3',
		}),
	}),
}));

vi.mock('@openrouter/ai-sdk-provider', () => ({
	createOpenRouter: vi.fn((opts?: ProviderOpts) => (model: string) => ({
		provider: 'openrouter',
		modelId: model,
		apiKey: opts?.apiKey,
		baseURL: opts?.baseURL,
		fetch: opts?.fetch,
		specificationVersion: 'v3',
	})),
}));

// Entra OAuth2 token mint: stubbed so the model-factory's tokenProvider
// returns a fixed bearer token without a live HTTP call to Entra.
const { mockClientOAuth2 } = vi.hoisted(() => ({
	mockClientOAuth2: {
		credentials: {
			getToken: vi.fn(),
		},
	},
}));
vi.mock('@n8n/client-oauth2', () => ({
	ClientOAuth2: vi.fn(function () {
		return mockClientOAuth2;
	}),
}));

vi.mock('@ai-sdk/openai-compatible', () => ({
	createOpenAICompatible:
		(opts: ProviderOpts & { name: string; supportedUrls?: () => unknown }) => (model: string) => {
			// Like the OpenAI stub: a call really POSTs to /chat/completions through the
			// injected fetch, and reports what the adapter was built with.
			const callEndpoint = async (options?: { providerOptions?: unknown }) => {
				const url = `${(opts.baseURL ?? '').replace(/\/+$/, '')}/chat/completions`;
				const response = await (opts.fetch ?? globalThis.fetch)(url, { method: 'POST' });
				if (!response.ok) {
					throw Object.assign(new Error(`Endpoint returned ${response.status}`), {
						statusCode: response.status,
						url,
					});
				}
				return {
					api: 'chat-completions',
					adapter: opts.name,
					url,
					includeUsage: opts.includeUsage,
					supportsStructuredOutputs: opts.supportsStructuredOutputs,
					providerOptions: options?.providerOptions,
				};
			};
			return {
				provider: opts.name,
				modelId: model,
				apiKey: opts.apiKey,
				baseURL: opts.baseURL,
				headers: opts.headers,
				fetch: opts.fetch,
				includeUsage: opts.includeUsage,
				supportsStructuredOutputs: opts.supportsStructuredOutputs,
				specificationVersion: 'v4',
				supportedUrls: opts.supportedUrls?.() ?? {},
				doGenerate: callEndpoint,
				doStream: callEndpoint,
			};
		},
}));

vi.mock('@ai-sdk/moonshotai', () => ({
	createMoonshotAI: (opts?: ProviderOpts) => (model: string) => ({
		provider: 'moonshotai.chat',
		modelId: model,
		apiKey: opts?.apiKey,
		baseURL: opts?.baseURL,
		headers: opts?.headers,
		fetch: opts?.fetch,
		specificationVersion: 'v4',
	}),
}));

vi.mock('@ai-sdk/alibaba', () => ({
	createAlibaba: (opts?: ProviderOpts) => (model: string) => ({
		provider: 'alibaba.chat',
		modelId: model,
		apiKey: opts?.apiKey,
		baseURL: opts?.baseURL,
		headers: opts?.headers,
		fetch: opts?.fetch,
		specificationVersion: 'v4',
	}),
}));

vi.mock('@ai-sdk/minimax', () => ({
	createMiniMax: (opts?: ProviderOpts) => (model: string) => ({
		provider: 'minimax.messages',
		modelId: model,
		apiKey: opts?.apiKey,
		baseURL: opts?.baseURL,
		headers: opts?.headers,
		fetch: opts?.fetch,
		specificationVersion: 'v4',
	}),
}));

vi.mock('@ai-sdk/amazon-bedrock', () => ({
	createAmazonBedrock: (opts?: {
		apiKey?: string;
		region?: string;
		accessKeyId?: string;
		secretAccessKey?: string;
		sessionToken?: string;
	}) => {
		const describe = (model: string) => ({
			provider: 'aws-bedrock',
			modelId: model,
			apiKey: opts?.apiKey,
			region: opts?.region,
			accessKeyId: opts?.accessKeyId,
			secretAccessKey: opts?.secretAccessKey,
			sessionToken: opts?.sessionToken,
			specificationVersion: 'v3',
		});
		// The chat path calls the factory result; the embedding path reads `embeddingModel`
		return Object.assign(describe, { embeddingModel: describe });
	},
}));

vi.mock('@ai-sdk/google-vertex/anthropic', () => ({
	createVertexAnthropic:
		(opts?: {
			project?: string;
			location?: string;
			googleAuthOptions?: { credentials?: Record<string, unknown> };
			fetch?: typeof globalThis.fetch;
		}) =>
		(model: string) => ({
			provider: 'google-vertex-anthropic',
			modelId: model,
			project: opts?.project,
			location: opts?.location,
			googleAuthOptions: opts?.googleAuthOptions,
			fetch: opts?.fetch,
			specificationVersion: 'v3',
		}),
}));

const { mockProxyAgent } = vi.hoisted(() => ({ mockProxyAgent: vi.fn() }));
vi.mock('undici', () => ({
	ProxyAgent: mockProxyAgent,
}));

/** What the mocked OpenAI stubs report back about the endpoint they reached. */
type EndpointModel = {
	doGenerate: (
		options: unknown,
	) => Promise<{ api?: string; url: string; providerOptions?: unknown }>;
	doStream: (options: unknown) => Promise<{ api?: string; url: string }>;
};

/** Mock HTTP: `routes` maps a request path to the status the fake server answers. */
function fakeEndpoint(routes: Record<string, number>) {
	const paths: string[] = [];
	const fetchFn = (async (input: unknown) => {
		const { pathname } = new URL(String(input));
		paths.push(pathname);
		await Promise.resolve();
		return new Response('{}', { status: routes[pathname] ?? 404 });
	}) as typeof globalThis.fetch;
	return { fetchFn, paths };
}

describe('createModel', () => {
	const originalEnv = process.env;

	beforeEach(() => {
		process.env = { ...originalEnv };
		delete process.env.HTTPS_PROXY;
		delete process.env.HTTP_PROXY;
		mockProxyAgent.mockClear();
	});

	afterAll(() => {
		process.env = originalEnv;
	});

	it('should accept a string config', () => {
		const model = createModel('anthropic/claude-opus-5') as unknown as Record<string, unknown>;
		expect(model.provider).toBe('anthropic');
		expect(model.modelId).toBe('claude-opus-5');
	});

	it('uses the Responses API when a baseURL explicitly serves it', async () => {
		// The n8n Connect gateway proxies real OpenAI, so it sets a baseURL but does
		// serve /responses. An explicit `apiStyle` pins that and skips the probe.
		const { fetchFn, paths } = fakeEndpoint({ '/v1/gateway/openai/v1/responses': 200 });
		const model = createModel(
			{
				id: 'openai/gpt-5-mini',
				apiKey: 'gateway-jwt',
				baseURL: 'https://gw.example/v1/gateway/openai/v1',
				apiStyle: 'responses',
			},
			fetchFn,
		) as unknown as EndpointModel;
		await expect(model.doGenerate({ prompt: [] })).resolves.toMatchObject({
			api: undefined,
			url: 'https://gw.example/v1/gateway/openai/v1/responses',
		});
		expect(paths).toEqual(['/v1/gateway/openai/v1/responses']);
	});

	it('accepts `url` as an alias for baseURL (host configs like Instance AI)', async () => {
		const { fetchFn } = fakeEndpoint({ '/v1/responses': 200 });
		const model = createModel(
			{
				id: 'openai/mock-model',
				apiKey: 'sk-test',
				url: 'http://127.0.0.1:1234/v1',
				apiStyle: 'responses',
			},
			fetchFn,
		) as unknown as EndpointModel;
		await expect(model.doGenerate({ prompt: [] })).resolves.toMatchObject({
			api: undefined,
			url: 'http://127.0.0.1:1234/v1/responses',
		});
	});

	it('treats an empty url as no custom endpoint (api-key-only host config)', () => {
		// Instance AI emits { id, url: '', apiKey } when only the API key is set;
		// the provider default endpoint and default model must be preserved.
		const model = createModel({
			id: 'anthropic/claude-sonnet-4-6',
			apiKey: 'sk-ant-test',
			url: '',
		}) as unknown as Record<string, unknown>;
		expect(model.baseURL).toBeUndefined();
		expect(model.apiKey).toBe('sk-ant-test');
	});

	it('keeps the default Responses API model for plain OpenAI (no baseURL)', () => {
		const model = createModel({
			id: 'openai/gpt-4o',
			apiKey: 'sk-test',
		}) as unknown as Record<string, unknown>;
		expect(model.api).toBeUndefined();
	});

	describe('openai endpoint selection', () => {
		// Endpoint answers are shared across model instances for the whole process.
		beforeEach(forgetEndpointApiStyles);

		const build = (creds: Record<string, unknown>, fetchFn: typeof globalThis.fetch) =>
			createModel(
				{ id: 'openai/gpt-5.6', apiKey: 'sk-fake', ...creds },
				fetchFn,
			) as unknown as EndpointModel;

		it('uses the Responses API on a custom endpoint that serves it', async () => {
			// Reported failure: a proxy in front of real OpenAI was pinned to
			// /chat/completions, which rejects reasoning effort once tools are attached.
			const { fetchFn, paths } = fakeEndpoint({ '/v1/responses': 200 });
			const model = build({ url: 'https://proxy.example/v1' }, fetchFn);

			await expect(model.doGenerate({ prompt: [] })).resolves.toMatchObject({
				url: 'https://proxy.example/v1/responses',
			});
			expect(paths).toEqual(['/v1/responses']);
		});

		it('sends Responses calls to a custom endpoint with store disabled', async () => {
			// Reported failure: LiteLLM serves /responses without storing items, so the
			// SDK default `store: true` replayed history as unresolvable item_reference.
			const { fetchFn } = fakeEndpoint({ '/v1/responses': 200 });
			const model = build({ url: 'https://litellm.example/v1' }, fetchFn);

			const result = await model.doGenerate({
				prompt: [],
				providerOptions: { openai: { reasoningEffort: 'low' } },
			});
			// A requested effort is forced through, as the SDK cannot tell from a proxy's model id.
			expect(result.providerOptions).toEqual({
				openai: { store: false, reasoningEffort: 'low', forceReasoning: true },
			});
		});

		it('moves to chat completions when the endpoint has no /responses route', async () => {
			// OpenAI-COMPATIBLE servers (LM Studio, vLLM, Ollama) must keep working.
			const { fetchFn, paths } = fakeEndpoint({ '/v1/chat/completions': 200 });
			const model = build({ url: 'http://127.0.0.1:1234/v1' }, fetchFn);

			await expect(model.doGenerate({ prompt: [] })).resolves.toMatchObject({
				api: 'chat-completions',
				adapter: 'openai',
				url: 'http://127.0.0.1:1234/v1/chat/completions',
				includeUsage: true,
				supportsStructuredOutputs: true,
			});
			expect(paths).toEqual(['/v1/responses', '/v1/chat/completions']);
		});

		it('passes the openai options the chat adapter reads, and drops the others', async () => {
			const { fetchFn } = fakeEndpoint({ '/v1/chat/completions': 200 });
			const model = build({ url: 'http://127.0.0.1:1234/v1', apiStyle: 'chat' }, fetchFn);

			const result = await model.doGenerate({
				prompt: [],
				providerOptions: {
					openai: {
						reasoningEffort: 'high',
						reasoningSummary: null,
						promptCacheKey: 'agent-key',
						strictJsonSchema: false,
					},
					other: { kept: true },
				},
			});
			expect(result.providerOptions).toEqual({
				openai: { reasoningEffort: 'high', strictJsonSchema: false },
				other: { kept: true },
			});
		});

		it('moves to chat completions on a streaming call too', async () => {
			const { fetchFn, paths } = fakeEndpoint({ '/v1/chat/completions': 200 });
			const model = build({ url: 'http://127.0.0.1:1234/v1' }, fetchFn);

			await expect(model.doStream({ prompt: [] })).resolves.toMatchObject({
				api: 'chat-completions',
			});
			expect(paths).toEqual(['/v1/responses', '/v1/chat/completions']);
		});

		it('probes the endpoint one time, then stays on chat completions', async () => {
			const { fetchFn, paths } = fakeEndpoint({ '/v1/chat/completions': 200 });
			const model = build({ url: 'http://127.0.0.1:1234/v1' }, fetchFn);

			await model.doGenerate({ prompt: [] });
			await model.doStream({ prompt: [] });
			expect(paths).toEqual(['/v1/responses', '/v1/chat/completions', '/v1/chat/completions']);
		});

		it.each([401, 403, 429, 500])('reports a %i without a second endpoint', async (status) => {
			// Auth, rate-limit and server failures say nothing about the API style.
			const { fetchFn, paths } = fakeEndpoint({
				'/v1/responses': status,
				'/v1/chat/completions': 200,
			});
			const model = build({ url: 'https://proxy.example/v1' }, fetchFn);

			await expect(model.doGenerate({ prompt: [] })).rejects.toThrow(`Endpoint returned ${status}`);
			expect(paths).toEqual(['/v1/responses']);
		});

		it('reports a network failure without a second endpoint', async () => {
			const fetchFn = vi.fn(async () => {
				await Promise.resolve();
				throw new Error('ECONNREFUSED');
			}) as unknown as typeof globalThis.fetch;
			const model = build({ url: 'https://proxy.example/v1' }, fetchFn);

			await expect(model.doGenerate({ prompt: [] })).rejects.toThrow('ECONNREFUSED');
			expect(fetchFn).toHaveBeenCalledTimes(1);
		});

		it('keeps an explicit chat override on /chat/completions', async () => {
			const { fetchFn, paths } = fakeEndpoint({ '/v1/chat/completions': 200 });
			const model = build({ url: 'https://proxy.example/v1', apiStyle: 'chat' }, fetchFn);

			await expect(model.doGenerate({ prompt: [] })).resolves.toMatchObject({
				adapter: 'openai',
			});
			expect(paths).toEqual(['/v1/chat/completions']);
		});

		it('keeps an explicit responses override on /responses and reports its error', async () => {
			const { fetchFn, paths } = fakeEndpoint({ '/v1/chat/completions': 200 });
			const model = build({ url: 'https://proxy.example/v1', apiStyle: 'responses' }, fetchFn);

			await expect(model.doGenerate({ prompt: [] })).rejects.toThrow('Endpoint returned 404');
			expect(paths).toEqual(['/v1/responses']);
		});

		it.each([
			[true, { openai: { store: false } }],
			[undefined, undefined],
		])(
			'sends pinned Responses calls with store disabled only when statelessResponses is %s',
			async (statelessResponses, providerOptions) => {
				const { fetchFn } = fakeEndpoint({ '/v1/responses': 200 });
				const model = build(
					{ url: 'https://gateway.example/v1', apiStyle: 'responses', statelessResponses },
					fetchFn,
				);

				const result = await model.doGenerate({ prompt: [] });

				expect(result.providerOptions).toEqual(providerOptions);
			},
		);

		it('keeps the official API on /responses without a probe', async () => {
			const { fetchFn, paths } = fakeEndpoint({ '/v1/chat/completions': 200 });
			const model = build({}, fetchFn);

			await expect(model.doGenerate({ prompt: [] })).rejects.toThrow('Endpoint returned 404');
			expect(paths).toEqual(['/v1/responses']);
		});
	});

	it('should pass through a prebuilt LanguageModel', () => {
		const prebuilt = {
			doGenerate: vi.fn(),
			doStream: vi.fn(),
			specificationVersion: 'v2' as const,
			modelId: 'custom-model',
			provider: 'custom',
			defaultObjectGenerationMode: undefined,
		} as unknown as LanguageModel;

		const result = createModel(prebuilt);
		expect(result).toBe(prebuilt);
	});

	it('should handle model IDs with multiple slashes', () => {
		const model = createModel('openai/ft:gpt-4o:my-org:custom:abc123') as unknown as Record<
			string,
			unknown
		>;
		expect(model.provider).toBe('openai');
		expect(model.modelId).toBe('ft:gpt-4o:my-org:custom:abc123');
	});

	it('passes a gateway model ID after the provider through unchanged', () => {
		const model = createModel('openai/@OpenAI/gpt-5-mini') as unknown as Record<string, unknown>;
		expect(model.provider).toBe('openai');
		expect(model.modelId).toBe('@OpenAI/gpt-5-mini');
	});

	it('passes credential headers to the OpenAI provider', () => {
		// The chat style skips the Responses wrapper, so the provider stub is visible.
		const model = createModel({
			id: 'openai/gpt-5-mini',
			apiKey: 'key',
			apiStyle: 'chat',
			headers: { 'x-custom-header': 'value' },
		}) as unknown as Record<string, unknown>;
		expect(model.headers).toEqual({ 'x-custom-header': 'value' });
	});

	it('should not pass fetch when no proxy env vars are set', () => {
		const model = createModel('anthropic/claude-sonnet-5-5') as unknown as Record<string, unknown>;
		expect(model.fetch).toBeUndefined();
	});

	it('should pass proxy-aware fetch when HTTPS_PROXY is set', () => {
		process.env.HTTPS_PROXY = 'http://proxy:8080';
		const model = createModel('anthropic/claude-sonnet-5-5') as unknown as Record<string, unknown>;
		expect(model.fetch).toBeInstanceOf(Function);
		expect(mockProxyAgent).toHaveBeenCalledWith('http://proxy:8080');
	});

	it('should pass proxy-aware fetch when HTTP_PROXY is set', () => {
		process.env.HTTP_PROXY = 'http://proxy:9090';
		const model = createModel({ id: 'openai/gpt-4o', apiStyle: 'chat' }) as unknown as Record<
			string,
			unknown
		>;
		expect(model.fetch).toBeInstanceOf(Function);
		expect(mockProxyAgent).toHaveBeenCalledWith('http://proxy:9090');
	});

	it('should forward custom headers to the provider factory', () => {
		const model = createModel({
			id: 'anthropic/claude-sonnet-5-5',
			apiKey: 'sk-test',
			headers: { 'x-proxy-auth': 'Bearer abc', 'anthropic-beta': 'tools-2024' },
		}) as unknown as Record<string, unknown>;
		expect(model.headers).toEqual({
			'x-proxy-auth': 'Bearer abc',
			'anthropic-beta': 'tools-2024',
		});
	});

	it('should build the model on the transport that the config wraps', () => {
		const injected = vi.fn<typeof globalThis.fetch>();
		const wrapped = vi.fn<typeof globalThis.fetch>();
		const wrapFetch = vi.fn(() => wrapped);

		const model = createModel(
			{ id: 'anthropic/claude-sonnet-5-5', apiKey: 'sk-test', wrapFetch },
			injected,
		) as unknown as Record<string, unknown>;

		expect(wrapFetch).toHaveBeenCalledWith(injected);
		expect(model.fetch).toBe(wrapped);
	});

	it('should prefer HTTPS_PROXY over HTTP_PROXY', () => {
		process.env.HTTPS_PROXY = 'http://https-proxy:8080';
		process.env.HTTP_PROXY = 'http://http-proxy:9090';
		createModel('anthropic/claude-sonnet-5-5');
		expect(mockProxyAgent).toHaveBeenCalledWith('http://https-proxy:8080');
	});

	describe('standard providers', () => {
		it.each(['groq', 'deepseek', 'cohere', 'mistral', 'google', 'xai'])(
			'should create model for %s',
			(provider) => {
				const model = createModel({
					id: `${provider}/some-model`,
					apiKey: 'test-key',
				}) as unknown as Record<string, unknown>;
				expect(model.provider).toBe(provider);
				expect(model.modelId).toBe('some-model');
				expect(model.apiKey).toBe('test-key');
			},
		);

		it('should create model for vercel gateway', () => {
			const model = createModel({
				id: 'vercel/gpt-4o',
				apiKey: 'vk-test',
			}) as unknown as Record<string, unknown>;
			expect(model.provider).toBe('vercel');
			expect(model.modelId).toBe('gpt-4o');
		});

		it('should create model for openrouter', () => {
			const model = createModel({
				id: 'openrouter/openai/gpt-4o',
				apiKey: 'or-test',
			}) as unknown as Record<string, unknown>;
			expect(model.provider).toBe('openrouter');
			expect(model.modelId).toBe('openai/gpt-4o');
			expect(createOpenRouter).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'or-test' }));
		});

		it('should create model for nvidia with SDK defaults for usage and structured outputs', () => {
			const model = createModel({
				id: 'nvidia/nvidia/llama-3.3-nemotron-super-49b-v1',
				apiKey: 'nv-test',
				baseURL: 'https://integrate.api.nvidia.com/v1',
			}) as unknown as Record<string, unknown>;
			expect(model.provider).toBe('nvidia');
			expect(model.modelId).toBe('nvidia/llama-3.3-nemotron-super-49b-v1');
			expect(model.apiKey).toBe('nv-test');
			expect(model.baseURL).toBe('https://integrate.api.nvidia.com/v1');
			expect(model.includeUsage).toBeUndefined();
			expect(model.supportsStructuredOutputs).toBeUndefined();
		});

		it('should create model for moonshotai', () => {
			const model = createModel({
				id: 'moonshotai/kimi-k3',
				apiKey: 'ms-test',
			}) as unknown as Record<string, unknown>;
			expect(model.provider).toBe('moonshotai.chat');
			expect(model.modelId).toBe('kimi-k3');
			expect(model.apiKey).toBe('ms-test');
		});

		it('should pass a region-specific baseURL through for moonshotai', () => {
			const model = createModel({
				id: 'moonshotai/kimi-k3',
				apiKey: 'ms-test',
				url: 'https://api.moonshot.cn/v1',
			}) as unknown as Record<string, unknown>;
			expect(model.baseURL).toBe('https://api.moonshot.cn/v1');
		});

		it('should create model for alibaba', () => {
			const model = createModel({
				id: 'alibaba/qwen-plus',
				apiKey: 'ali-test',
			}) as unknown as Record<string, unknown>;
			expect(model.provider).toBe('alibaba.chat');
			expect(model.modelId).toBe('qwen-plus');
			expect(model.apiKey).toBe('ali-test');
		});

		it('should have undefined supportsStructuredOutputs for custom when unset', () => {
			const model = createModel({
				id: 'custom/Kimi-K3',
				apiKey: 'key',
				baseURL: 'https://example.com/v1',
			}) as unknown as Record<string, unknown>;
			expect(model.provider).toBe('custom');
			expect(model.supportsStructuredOutputs).toBe(undefined);
		});

		it('should forward supportsStructuredOutputs for custom when set', () => {
			const model = createModel({
				id: 'custom/Kimi-K3',
				apiKey: 'key',
				baseURL: 'https://example.com/v1',
				supportsStructuredOutputs: true,
			}) as unknown as Record<string, unknown>;
			expect(model.supportsStructuredOutputs).toBe(true);
		});
	});

	describe('anthropic baseURL normalization', () => {
		it('appends /v1 to a custom baseURL without a version segment (e.g. Azure AI Foundry)', () => {
			const model = createModel({
				id: 'anthropic/claude-sonnet-4-6',
				apiKey: 'sk-ant',
				baseURL: 'https://internal.example.services.ai.azure.com/anthropic/',
			}) as unknown as Record<string, unknown>;
			expect(model.baseURL).toBe('https://internal.example.services.ai.azure.com/anthropic/v1');
		});

		it('appends /v1 to a bare host baseURL', () => {
			const model = createModel({
				id: 'anthropic/claude-sonnet-4-6',
				apiKey: 'sk-ant',
				baseURL: 'https://api.anthropic.com',
			}) as unknown as Record<string, unknown>;
			expect(model.baseURL).toBe('https://api.anthropic.com/v1');
		});

		it('leaves a baseURL that already ends in /v1 unchanged', () => {
			const model = createModel({
				id: 'anthropic/claude-sonnet-4-6',
				apiKey: 'sk-ant',
				baseURL: 'https://proxy.example/api-proxy/anthropic/v1',
			}) as unknown as Record<string, unknown>;
			expect(model.baseURL).toBe('https://proxy.example/api-proxy/anthropic/v1');
		});

		it('leaves baseURL undefined when none is provided', () => {
			const model = createModel('anthropic/claude-sonnet-5-5') as unknown as Record<
				string,
				unknown
			>;
			expect(model.baseURL).toBeUndefined();
		});
	});

	describe('google baseURL normalization', () => {
		const baseURLFor = (creds: Record<string, unknown>) =>
			(
				createModel({
					id: 'google/gemini-3.7-flash',
					apiKey: 'g-test',
					...creds,
				}) as unknown as Record<string, unknown>
			).baseURL;

		// `googlePalmApi.host` defaults to the bare host, which drops the API
		// version from every request path — Google then 404s for any model.
		it('appends the API version to the credential host', () => {
			expect(baseURLFor({ url: 'https://generativelanguage.googleapis.com' })).toBe(
				'https://generativelanguage.googleapis.com/v1beta',
			);
		});

		it('leaves a baseURL that already targets the API version unchanged', () => {
			expect(baseURLFor({ url: 'https://generativelanguage.googleapis.com/v1beta' })).toBe(
				'https://generativelanguage.googleapis.com/v1beta',
			);
		});

		it('appends to a proxy host', () => {
			expect(baseURLFor({ url: 'https://proxy.example/gemini' })).toBe(
				'https://proxy.example/gemini/v1beta',
			);
		});

		it('leaves the SDK default in place when no host is configured', () => {
			expect(baseURLFor({})).toBeUndefined();
		});
	});

	describe('alibaba baseURL normalization', () => {
		const baseURLFor = (creds: Record<string, unknown>) =>
			(
				createModel({ id: 'alibaba/qwen-plus', apiKey: 'ali-test', ...creds }) as unknown as Record<
					string,
					unknown
				>
			).baseURL;

		it('appends the OpenAI-compatible path to a region base host', () => {
			expect(baseURLFor({ url: 'https://dashscope-intl.aliyuncs.com' })).toBe(
				'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
			);
		});

		it('appends it to a non-default region host too', () => {
			expect(baseURLFor({ url: 'https://cn-hongkong.dashscope.aliyuncs.com' })).toBe(
				'https://cn-hongkong.dashscope.aliyuncs.com/compatible-mode/v1',
			);
		});

		it('leaves a baseURL that already targets compatible mode unchanged', () => {
			expect(baseURLFor({ url: 'https://proxy.example/compatible-mode/v1' })).toBe(
				'https://proxy.example/compatible-mode/v1',
			);
		});

		it('leaves baseURL undefined when none is provided', () => {
			expect(baseURLFor({})).toBeUndefined();
		});
	});

	describe('minimax baseURL normalization', () => {
		const baseURLFor = (creds: Record<string, unknown>) =>
			(
				createModel({ id: 'minimax/MiniMax-M3', apiKey: 'mm-test', ...creds }) as unknown as Record<
					string,
					unknown
				>
			).baseURL;

		it('rewrites the OpenAI-compatible base to the Anthropic-compatible one', () => {
			expect(baseURLFor({ url: 'https://api.minimax.io/v1' })).toBe(
				'https://api.minimax.io/anthropic/v1',
			);
		});

		it('rewrites the China region base too', () => {
			expect(baseURLFor({ url: 'https://api.minimaxi.com/v1' })).toBe(
				'https://api.minimaxi.com/anthropic/v1',
			);
		});

		it('appends to a bare host', () => {
			expect(baseURLFor({ url: 'https://api.minimax.io' })).toBe(
				'https://api.minimax.io/anthropic/v1',
			);
		});

		it('leaves a baseURL that already targets the Anthropic base unchanged', () => {
			expect(baseURLFor({ url: 'https://proxy.example/minimax/anthropic/v1' })).toBe(
				'https://proxy.example/minimax/anthropic/v1',
			);
		});

		it('leaves baseURL undefined when none is provided', () => {
			expect(baseURLFor({})).toBeUndefined();
		});
	});

	describe('azure-openai', () => {
		it('should create a chat model with deployment-based URLs for a classic resource', () => {
			const model = createModel({
				id: 'azure-openai/gpt-4o',
				apiKey: 'az-key',
				resourceName: 'my-resource',
				apiVersion: '2024-02-01',
				endpointType: 'classic',
			}) as unknown as Record<string, unknown>;
			expect(model.provider).toBe('azure-openai');
			expect(model.modelId).toBe('gpt-4o');
			expect(model.apiKey).toBe('az-key');
			expect(model.resourceName).toBe('my-resource');
			expect(model.apiVersion).toBe('2024-02-01');
			// Classic Azure OpenAI must use chat completions over deployment-based
			// URLs so the credential's date-based apiVersion matches the endpoint
			// (mirrors the LangChain Azure node's `useResponsesApi: false`).
			expect(model.builder).toBe('chat');
			expect(model.useDeploymentBasedUrls).toBe(true);
		});

		it('should append /openai to a classic endpoint that lacks it', () => {
			const model = createModel({
				id: 'azure-openai/gpt-4o',
				apiKey: 'az-key',
				resourceName: 'my-resource',
				apiVersion: '2024-02-01',
				endpointType: 'classic',
				baseURL: 'https://my-resource.openai.azure.com',
			}) as unknown as Record<string, unknown>;
			expect(model.baseURL).toBe('https://my-resource.openai.azure.com/openai');
			expect(model.builder).toBe('chat');
			expect(model.useDeploymentBasedUrls).toBe(true);
		});

		it('should use the model id as the deployment id for classic', () => {
			const model = createModel({
				id: 'azure-openai/gpt-4o',
				apiKey: 'az-key',
				resourceName: 'my-resource',
				apiVersion: '2024-02-01',
				endpointType: 'classic',
			}) as unknown as Record<string, unknown>;
			expect(model.modelId).toBe('gpt-4o');
			expect(model.builder).toBe('chat');
		});

		it('should drive a Foundry endpoint as OpenAI-compatible when endpointType is foundry', () => {
			const foundryURL = 'https://my-resource.services.ai.azure.com/openai/v1';
			const model = createModel({
				id: 'azure-openai/gpt-4o',
				apiKey: 'az-key',
				endpointType: 'foundry',
				baseURL: foundryURL,
			}) as unknown as Record<string, unknown>;
			// Routed through @ai-sdk/openai-compatible, which uses the base verbatim.
			expect(model.provider).toBe('azure-openai');
			expect(model.modelId).toBe('gpt-4o');
			expect(model.baseURL).toBe(foundryURL);
			expect(model.builder).toBeUndefined();
			expect(model.useDeploymentBasedUrls).toBeUndefined();
		});

		it('should treat a foundry endpoint without resourceName as valid', () => {
			expect(() =>
				createModel({
					id: 'azure-openai/gpt-4o',
					apiKey: 'az-key',
					endpointType: 'foundry',
					baseURL: 'https://my-resource.services.ai.azure.com/openai/v1',
				}),
			).not.toThrow();
		});

		it('should throw if a classic endpoint is missing resourceName', () => {
			expect(() =>
				createModel({
					id: 'azure-openai/gpt-4o',
					apiKey: 'az-key',
					endpointType: 'classic',
				}),
			).toThrow(/Invalid credentials for provider "azure-openai"[\s\S]*resourceName/);
		});

		it('should throw if resourceName is missing when endpointType is omitted', () => {
			expect(() =>
				createModel({
					id: 'azure-openai/gpt-4o',
					apiKey: 'az-key',
				}),
			).toThrow(/Invalid credentials for provider "azure-openai"[\s\S]*resourceName/);
		});

		it('sends a Claude deployment to the Anthropic endpoint of the Foundry resource', () => {
			const model = createModel({
				id: 'azure-openai/anthropic/my-claude',
				apiKey: 'az-key',
				endpointType: 'foundry',
				baseURL: 'https://my-resource.services.ai.azure.com/openai/v1',
			}) as unknown as Record<string, unknown>;

			expect(model.provider).toBe('anthropic');
			expect(model.modelId).toBe('my-claude');
			expect(model.apiKey).toBe('az-key');
			expect(model.baseURL).toBe('https://my-resource.services.ai.azure.com/anthropic/v1');
		});

		it('builds a Foundry Claude deployment for its served model and still names the deployment', async () => {
			let sentBody: Record<string, unknown> | undefined;
			const baseFetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
				sentBody = JSON.parse(init?.body as string) as Record<string, unknown>;
				return new Response('{}', { status: 200 });
			}) as unknown as typeof globalThis.fetch;

			const model = createModel(
				{
					id: 'azure-openai/anthropic/my-claude',
					apiKey: 'az-key',
					endpointType: 'foundry',
					baseURL: 'https://my-resource.services.ai.azure.com/openai/v1',
					catalogModelId: 'azure-openai/claude-opus-4-5',
				},
				baseFetch,
			) as unknown as { modelId: string; fetch: typeof globalThis.fetch };

			expect(model.modelId).toBe('claude-opus-4-5');
			await model.fetch('https://example.com', {
				method: 'POST',
				body: JSON.stringify({ model: 'claude-opus-4-5', max_tokens: 64000 }),
			});
			expect(sentBody).toEqual({ model: 'my-claude', max_tokens: 64000 });
		});

		it('rejects a Claude deployment on a classic credential', () => {
			expect(() =>
				createModel({
					id: 'azure-openai/anthropic/my-claude',
					apiKey: 'az-key',
					resourceName: 'my-resource',
					apiVersion: '2024-02-01',
					endpointType: 'classic',
				}),
			).toThrow('Claude deployments need a Microsoft Foundry credential');
		});

		it('calls the Responses API for a Foundry deployment when apiStyle is responses', async () => {
			const foundryURL = 'https://my-resource.services.ai.azure.com/openai/v1';
			const { fetchFn, paths } = fakeEndpoint({ '/openai/v1/responses': 200 });
			const model = createModel(
				{
					id: 'azure-openai/gpt-6-luna',
					apiKey: 'az-key',
					endpointType: 'foundry',
					baseURL: foundryURL,
					apiStyle: 'responses',
				},
				fetchFn,
			) as unknown as EndpointModel;

			await expect(model.doGenerate({ prompt: [] })).resolves.toMatchObject({
				url: `${foundryURL}/responses`,
			});
			expect(paths).toEqual(['/openai/v1/responses']);
		});

		it('keeps the Anthropic endpoint when a Claude deployment sets apiStyle to responses', () => {
			const model = createModel({
				id: 'azure-openai/anthropic/my-claude',
				apiKey: 'az-key',
				endpointType: 'foundry',
				baseURL: 'https://my-resource.services.ai.azure.com/openai/v1',
				apiStyle: 'responses',
			}) as unknown as Record<string, unknown>;

			expect(model.provider).toBe('anthropic');
			expect(model.baseURL).toBe('https://my-resource.services.ai.azure.com/anthropic/v1');
		});

		it('keeps classic chat completions when apiStyle is responses', () => {
			const model = createModel({
				id: 'azure-openai/gpt-4o',
				apiKey: 'az-key',
				resourceName: 'my-resource',
				apiVersion: '2024-02-01',
				endpointType: 'classic',
				apiStyle: 'responses',
			}) as unknown as Record<string, unknown>;

			expect(model.builder).toBe('chat');
			expect(model.useDeploymentBasedUrls).toBe(true);
		});

		it('should throw if a foundry endpoint is missing baseURL', () => {
			expect(() =>
				createModel({
					id: 'azure-openai/gpt-4o',
					apiKey: 'az-key',
					endpointType: 'foundry',
				}),
			).toThrow(/Invalid credentials for provider "azure-openai"[\s\S]*baseURL/);
		});
	});

	describe('azure-openai Entra OAuth2', () => {
		const entraCreds = {
			oauthClientId: 'client-id',
			oauthClientSecret: 'client-secret',
			oauthAccessTokenUrl: 'https://login.microsoftonline.com/tenant/oauth2/v2.0/token',
			oauthScope: 'https://cognitiveservices.azure.com/.default',
			oauthAuthentication: 'body' as const,
			oauthTokenData: { access_token: 'stored-token' },
		};

		beforeEach(() => {
			mockClientOAuth2.credentials.getToken.mockResolvedValue({
				data: { access_token: 'minted-bearer' },
			});
		});

		afterEach(() => {
			mockClientOAuth2.credentials.getToken.mockReset();
		});

		it('passes a tokenProvider (not apiKey) to createAzure for classic Entra', () => {
			const model = createModel({
				id: 'azure-openai/gpt-4o',
				resourceName: 'my-resource',
				apiVersion: '2024-02-01',
				endpointType: 'classic',
				...entraCreds,
			}) as unknown as Record<string, unknown>;

			expect(model.provider).toBe('azure-openai');
			expect(model.builder).toBe('chat');
			expect(model.apiKey).toBeUndefined();
			expect(model.tokenProvider).toBeInstanceOf(Function);
			expect(model.useDeploymentBasedUrls).toBe(true);
		});

		it('mints a bearer token via @n8n/client-oauth2 client-credentials on call', async () => {
			const model = createModel({
				id: 'azure-openai/gpt-4o',
				resourceName: 'my-resource',
				apiVersion: '2024-02-01',
				endpointType: 'classic',
				...entraCreds,
			}) as unknown as { tokenProvider: () => Promise<string> };

			const token = await model.tokenProvider();
			expect(token).toBe('minted-bearer');
			expect(mockClientOAuth2.credentials.getToken).toHaveBeenCalledTimes(1);
		});

		it('mints a bearer token when the credential has no stored token', async () => {
			const { oauthTokenData: _omit, ...withoutToken } = entraCreds;
			const model = createModel({
				id: 'azure-openai/gpt-4o',
				resourceName: 'my-resource',
				apiVersion: '2024-02-01',
				endpointType: 'classic',
				...withoutToken,
			}) as unknown as { tokenProvider: () => Promise<string> };

			await expect(model.tokenProvider()).resolves.toBe('minted-bearer');
		});

		it('calls the Responses API with a minted bearer for Foundry Entra', async () => {
			const foundryURL = 'https://my-resource.services.ai.azure.com/openai/v1';
			let capturedHeaders: Headers | undefined;
			const baseFetch = vi.fn(async (input: unknown, init?: RequestInit) => {
				capturedHeaders = new Headers(init?.headers);
				const { pathname } = new URL(String(input));
				return new Response('{}', { status: pathname.endsWith('/responses') ? 200 : 404 });
			}) as unknown as typeof globalThis.fetch;

			const model = createModel(
				{
					id: 'azure-openai/gpt-6-luna',
					endpointType: 'foundry',
					baseURL: foundryURL,
					apiStyle: 'responses',
					...entraCreds,
				},
				baseFetch,
			) as unknown as EndpointModel;

			await expect(model.doGenerate({ prompt: [] })).resolves.toMatchObject({
				url: `${foundryURL}/responses`,
			});
			expect(capturedHeaders?.get('Authorization')).toBe('Bearer minted-bearer');
			expect(capturedHeaders?.get('Authorization')).not.toBe('Bearer entra-id');
		});

		it('wraps fetch with a Bearer header for Foundry Entra', async () => {
			const foundryURL = 'https://my-resource.services.ai.azure.com/openai/v1';
			let capturedHeaders: Headers | undefined;
			const baseFetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
				capturedHeaders = new Headers(init?.headers);
				return new Response('{}', { status: 200 });
			}) as unknown as typeof globalThis.fetch;

			const model = createModel(
				{
					id: 'azure-openai/gpt-4o',
					endpointType: 'foundry',
					baseURL: foundryURL,
					...entraCreds,
				},
				baseFetch,
			) as unknown as { fetch: typeof globalThis.fetch; apiKey?: string };

			// Foundry Entra routes through @ai-sdk/openai-compatible, which has no
			// tokenProvider slot, so the factory wraps the transport with a Bearer.
			expect(model.apiKey).toBeUndefined();
			expect(model.fetch).toBeInstanceOf(Function);

			await model.fetch('https://example.com', { headers: { 'x-foo': 'bar' } });
			expect(capturedHeaders?.get('Authorization')).toBe('Bearer minted-bearer');
			expect(capturedHeaders?.get('x-foo')).toBe('bar');
			expect(mockClientOAuth2.credentials.getToken).toHaveBeenCalledTimes(1);
		});

		type EntraModel = { tokenProvider: () => Promise<string>; fetch: typeof globalThis.fetch };
		it.each([
			{
				endpoint: {
					endpointType: 'classic' as const,
					resourceName: 'my-resource',
					apiVersion: '2024-02-01',
				},
				mint: async (model: EntraModel) => await model.tokenProvider(),
			},
			{
				endpoint: {
					endpointType: 'foundry' as const,
					baseURL: 'https://my-resource.services.ai.azure.com/openai/v1',
				},
				mint: async (model: EntraModel) => await model.fetch('https://example.com'),
			},
		])(
			'mints a $endpoint.endpointType Entra token within the given outbound policy',
			async ({ endpoint, mint }) => {
				const { ClientOAuth2 } = await import('@n8n/client-oauth2');
				const ssrfBridge = {
					validateUrl: vi.fn(),
					validateRedirectSync: vi.fn(),
					createSecureLookup: vi.fn(),
				};
				const baseFetch = vi.fn(
					async () => new Response('{}', { status: 200 }),
				) as unknown as typeof globalThis.fetch;
				const model = createModel(
					{ id: 'azure-openai/gpt-4o', ...endpoint, ...entraCreds, ssrfBridge },
					baseFetch,
				) as unknown as EntraModel;

				await mint(model);

				expect(ClientOAuth2).toHaveBeenLastCalledWith(
					expect.objectContaining({
						additionalBodyProperties: { resource: 'https://cognitiveservices.azure.com/' },
						ssrfBridge,
					}),
				);
			},
		);

		it('mints a Foundry deployments token within the given outbound policy', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const ssrfBridge = {
				validateUrl: vi.fn(),
				validateRedirectSync: vi.fn(),
				createSecureLookup: vi.fn(),
			};

			const token = await mintAzureFoundryDeploymentsToken(
				{
					endpointType: 'foundry',
					baseURL: 'https://my-resource.services.ai.azure.com/openai/v1',
					...entraCreds,
				},
				ssrfBridge,
			);

			expect(token).toBe('minted-bearer');
			expect(ClientOAuth2).toHaveBeenLastCalledWith(
				expect.objectContaining({
					additionalBodyProperties: { resource: 'https://ai.azure.com/' },
					ssrfBridge,
				}),
			);
		});

		it('sends a fresh Bearer token, not an API key, for a Foundry Claude deployment', async () => {
			let capturedHeaders: Headers | undefined;
			const baseFetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
				capturedHeaders = new Headers(init?.headers);
				return new Response('{}', { status: 200 });
			}) as unknown as typeof globalThis.fetch;

			const model = createModel(
				{
					id: 'azure-openai/anthropic/my-claude',
					endpointType: 'foundry',
					baseURL: 'https://my-resource.services.ai.azure.com/openai/v1',
					...entraCreds,
				},
				baseFetch,
			) as unknown as { fetch: typeof globalThis.fetch; apiKey?: string; provider: string };

			expect(model.provider).toBe('anthropic');
			expect(model.apiKey).toBeUndefined();
			await model.fetch('https://example.com', {
				headers: { Authorization: 'Bearer entra-id' },
			});
			expect(capturedHeaders?.get('Authorization')).toBe('Bearer minted-bearer');
		});

		describe('token reuse', () => {
			const { getToken } = mockClientOAuth2.credentials;
			const token = (accessToken: string) => ({
				data: { access_token: accessToken, expires_in: '3600' },
			});
			// The process keeps the tokens, so each test signs in as its own client
			let testCount = 0;
			let creds: typeof entraCreds;
			const createTokenProvider = (overrides: Record<string, unknown> = {}) =>
				(
					createModel({
						id: 'azure-openai/gpt-4o',
						resourceName: 'my-resource',
						apiVersion: '2024-02-01',
						endpointType: 'classic',
						...creds,
						...overrides,
					}) as unknown as { tokenProvider: () => Promise<string> }
				).tokenProvider;

			beforeEach(() => {
				vi.useFakeTimers();
				creds = { ...entraCreds, oauthClientId: `client-of-test-${++testCount}` };
			});

			afterEach(() => {
				vi.useRealTimers();
			});

			it('requests one token for the models of one credential', async () => {
				getToken.mockResolvedValue(token('first-token'));

				const together = await Promise.all([createTokenProvider()(), createTokenProvider()()]);
				vi.advanceTimersByTime(57 * 60_000);
				const later = await createTokenProvider()();

				expect([...together, later]).toEqual(['first-token', 'first-token', 'first-token']);
				expect(getToken).toHaveBeenCalledTimes(1);
			});

			it('requests a new token 2 minutes before the old one expires', async () => {
				getToken
					.mockResolvedValueOnce(token('first-token'))
					.mockResolvedValueOnce(token('second-token'));

				await createTokenProvider()();
				vi.advanceTimersByTime(58 * 60_000);

				await expect(createTokenProvider()()).resolves.toBe('second-token');
			});

			it('requests a token for each model request when the token has no lifetime', async () => {
				getToken
					.mockResolvedValueOnce({ data: { access_token: 'first-token' } })
					.mockResolvedValueOnce({ data: { access_token: 'second-token' } });
				const tokenProvider = createTokenProvider();

				await expect(tokenProvider()).resolves.toBe('first-token');
				await expect(tokenProvider()).resolves.toBe('second-token');
			});

			it('requests a token again after a failed token request', async () => {
				getToken
					.mockRejectedValueOnce(new Error('Token endpoint is down'))
					.mockResolvedValueOnce(token('first-token'));
				const tokenProvider = createTokenProvider();

				await expect(tokenProvider()).rejects.toThrow('Token endpoint is down');
				await expect(tokenProvider()).resolves.toBe('first-token');
			});

			it.each([
				{ difference: 'another client', overrides: { oauthClientId: 'other-client' } },
				{ difference: 'another secret', overrides: { oauthClientSecret: 'other-secret' } },
				{
					difference: 'another token URL',
					overrides: {
						oauthAccessTokenUrl: 'https://login.microsoftonline.com/other-tenant/oauth2/token',
					},
				},
				{ difference: 'another scope', overrides: { oauthScope: 'other-scope' } },
				{ difference: 'another sign-in method', overrides: { oauthAuthentication: 'header' } },
				{
					difference: 'an outbound policy',
					overrides: {
						ssrfBridge: {
							validateUrl: vi.fn(),
							validateRedirectSync: vi.fn(),
							createSecureLookup: vi.fn(),
						},
					},
				},
			])('does not share a token with a model that has $difference', async ({ overrides }) => {
				getToken
					.mockResolvedValueOnce(token('first-token'))
					.mockResolvedValueOnce(token('second-token'));

				await expect(createTokenProvider()()).resolves.toBe('first-token');
				await expect(createTokenProvider(overrides)()).resolves.toBe('second-token');
				// The first model keeps its token
				await expect(createTokenProvider()()).resolves.toBe('first-token');
			});

			it('does not share the token of a model with the deployments list', async () => {
				getToken
					.mockResolvedValueOnce(token('first-token'))
					.mockResolvedValueOnce(token('second-token'));

				await expect(createTokenProvider()()).resolves.toBe('first-token');
				await expect(
					mintAzureFoundryDeploymentsToken({
						endpointType: 'foundry',
						baseURL: 'https://my-resource.services.ai.azure.com/openai/v1',
						...creds,
					}),
				).resolves.toBe('second-token');
			});

			describe('when the endpoint rejects a token', () => {
				type EntraModel = { tokenProvider: () => Promise<string>; fetch: typeof globalThis.fetch };
				const url = 'https://my-resource.services.ai.azure.com/openai/v1/chat/completions';
				const endpoints = {
					classic: {
						endpointType: 'classic' as const,
						resourceName: 'my-resource',
						apiVersion: '2024-02-01',
					},
					foundry: {
						endpointType: 'foundry' as const,
						baseURL: 'https://my-resource.services.ai.azure.com/openai/v1',
					},
				};
				/** A model whose endpoint answers with the given statuses, and the tokens that it received. */
				const createEntraModel = (endpointType: 'classic' | 'foundry', statuses: number[]) => {
					const received: Array<string | null> = [];
					const baseFetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
						received.push(new Headers(init?.headers).get('authorization'));
						return new Response('{}', { status: statuses.shift() ?? 200 });
					}) as unknown as typeof globalThis.fetch;
					const model = createModel(
						{ id: 'azure-openai/gpt-4o', ...endpoints[endpointType], ...creds },
						baseFetch,
					) as unknown as EntraModel;
					// `@ai-sdk/azure` adds the token of the provider to a classic request itself
					const send = async (accessToken?: string) =>
						await model.fetch(
							url,
							endpointType === 'classic'
								? {
										headers: {
											authorization: `Bearer ${accessToken ?? (await model.tokenProvider())}`,
										},
									}
								: undefined,
						);
					return { send, received };
				};

				it.each(['classic', 'foundry'] as const)(
					'requests a new token for the next request to a %s endpoint after a 401',
					async (endpointType) => {
						getToken
							.mockResolvedValueOnce(token('first-token'))
							.mockResolvedValueOnce(token('second-token'));
						const { send, received } = createEntraModel(endpointType, [401, 200]);

						await send();
						await send();

						expect(received).toEqual(['Bearer first-token', 'Bearer second-token']);
					},
				);

				it.each([200, 403, 500])('keeps the token after a %d', async (status) => {
					getToken.mockResolvedValue(token('first-token'));
					const { send, received } = createEntraModel('foundry', [status]);

					await send();
					await send();

					expect(received).toEqual(['Bearer first-token', 'Bearer first-token']);
					expect(getToken).toHaveBeenCalledTimes(1);
				});

				it('keeps the token when a request with an older token gets a 401', async () => {
					getToken.mockResolvedValue(token('first-token'));
					const { send, received } = createEntraModel('classic', [200, 401]);

					await send();
					await send('older-token');
					await send();

					expect(received).toEqual([
						'Bearer first-token',
						'Bearer older-token',
						'Bearer first-token',
					]);
					expect(getToken).toHaveBeenCalledTimes(1);
				});
			});
		});

		it('rejects credentials that supply both apiKey and Entra', () => {
			expect(() =>
				createModel({
					id: 'azure-openai/gpt-4o',
					apiKey: 'az-key',
					resourceName: 'my-resource',
					apiVersion: '2024-02-01',
					endpointType: 'classic',
					...entraCreds,
				}),
			).toThrow(/Use only one of apiKey or Entra OAuth2/);
		});

		it('rejects Entra credentials missing clientId', () => {
			expect(() =>
				createModel({
					id: 'azure-openai/gpt-4o',
					resourceName: 'my-resource',
					apiVersion: '2024-02-01',
					endpointType: 'classic',
					...entraCreds,
					oauthClientId: undefined,
				}),
			).toThrow(/clientId is required for Entra/);
		});

		it('rejects Entra credentials missing accessTokenUrl', () => {
			expect(() =>
				createModel({
					id: 'azure-openai/gpt-4o',
					resourceName: 'my-resource',
					apiVersion: '2024-02-01',
					endpointType: 'classic',
					...entraCreds,
					oauthAccessTokenUrl: undefined,
				}),
			).toThrow(/accessTokenUrl is required for Entra/);
		});
	});

	describe('aws-bedrock', () => {
		it('should create model with AWS credentials', () => {
			const model = createModel({
				id: 'aws-bedrock/amazon.titan-text-lite-v1',
				region: 'us-east-1',
				accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
				secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
			}) as unknown as Record<string, unknown>;
			expect(model.provider).toBe('aws-bedrock');
			expect(model.modelId).toBe('amazon.titan-text-lite-v1');
			expect(model.region).toBe('us-east-1');
			expect(model.accessKeyId).toBe('AKIAIOSFODNN7EXAMPLE');
		});

		it('should pin an empty apiKey so the SDK ignores AWS_BEARER_TOKEN_BEDROCK', () => {
			const model = createModel({
				id: 'aws-bedrock/amazon.titan-text-lite-v1',
				region: 'us-east-1',
				accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
				secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
			}) as unknown as Record<string, unknown>;
			expect(model.apiKey).toBe('');
		});

		it('should throw if region is missing', () => {
			expect(() =>
				createModel({
					id: 'aws-bedrock/amazon.titan-text-lite-v1',
					accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
					secretAccessKey: 'secret',
				}),
			).toThrow(/Invalid credentials for provider "aws-bedrock"/);
		});

		it('should throw if accessKeyId is missing', () => {
			expect(() =>
				createModel({
					id: 'aws-bedrock/amazon.titan-text-lite-v1',
					region: 'us-east-1',
					secretAccessKey: 'secret',
				}),
			).toThrow(/Invalid credentials for provider "aws-bedrock"/);
		});
	});

	describe('google-vertex', () => {
		const credentials = {
			id: 'google-vertex/gemini-3-flash-preview',
			project: 'selected-project',
			location: 'europe-west4',
			clientEmail: 'agent@selected-project.iam.gserviceaccount.com',
			privateKey: '-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----\\n',
		};

		it('uses the selected service account, project, region, and guarded transport', () => {
			vi.stubEnv('GOOGLE_VERTEX_API_KEY', 'ambient-key');
			vi.stubEnv('GOOGLE_VERTEX_PROJECT', 'ambient-project');
			vi.stubEnv('GOOGLE_VERTEX_LOCATION', 'ambient-region');
			const guardedFetch = vi.fn<typeof globalThis.fetch>();
			try {
				const model = createModel(credentials, guardedFetch);
				expect(model).toMatchObject({
					modelId: 'gemini-3-flash-preview',
					apiKey: '',
					project: 'selected-project',
					location: 'europe-west4',
					fetch: guardedFetch,
					googleAuthOptions: {
						credentials: {
							client_email: credentials.clientEmail,
							private_key: '-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----\n',
						},
					},
				});
			} finally {
				vi.unstubAllEnvs();
			}
		});

		it.each(['project', 'location', 'clientEmail', 'privateKey'])(
			'requires an explicit %s before model execution',
			(field) => {
				expect(() => createModel({ ...credentials, [field]: '' })).toThrow(
					'Invalid credentials for provider "google-vertex"',
				);
			},
		);

		it.each([
			'global',
			'eu',
			'us',
			'us-central1',
			'europe-west12',
			'northamerica-northeast1',
			'me-central2',
		])('accepts location %s', (location) => {
			expect(createModel({ ...credentials, location })).toMatchObject({ location });
		});

		it.each(['us-central', 'US-central1', 'us-central1-a', 'us.central1', 'us/central1'])(
			'rejects invalid location %s before provider creation',
			(location) => {
				vi.mocked(createGoogleVertex).mockClear();

				expect(() => createModel({ ...credentials, location })).toThrow(
					/Invalid credentials for provider "google-vertex"[\s\S]*location/,
				);
				expect(createGoogleVertex).not.toHaveBeenCalled();
			},
		);
	});

	describe('google-vertex-anthropic', () => {
		it('should create model with project, location, and service-account JSON', () => {
			const model = createModel({
				id: 'google-vertex-anthropic/claude-opus-4-8',
				project: 'my-project',
				location: 'global',
				googleCredentials: JSON.stringify({
					client_email: 'svc@my-project.iam.gserviceaccount.com',
					private_key: '-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----\\n',
				}),
			}) as unknown as Record<string, unknown>;
			expect(model.provider).toBe('google-vertex-anthropic');
			expect(model.modelId).toBe('claude-opus-4-8');
			expect(model.project).toBe('my-project');
			expect(model.location).toBe('global');
			expect(model.googleAuthOptions).toEqual({
				credentials: {
					client_email: 'svc@my-project.iam.gserviceaccount.com',
					private_key: '-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----\n',
				},
			});
		});

		it('should default location to global when omitted', () => {
			const model = createModel({
				id: 'google-vertex-anthropic/claude-opus-4-8',
				project: 'my-project',
			}) as unknown as Record<string, unknown>;
			expect(model.location).toBe('global');
			expect(model.googleAuthOptions).toBeUndefined();
		});

		it('should throw if project is missing', () => {
			expect(() =>
				createModel({
					id: 'google-vertex-anthropic/claude-opus-4-8',
					location: 'global',
				}),
			).toThrow(/Invalid credentials for provider "google-vertex-anthropic"/);
		});

		it('should throw if googleCredentials is not valid JSON', () => {
			expect(() =>
				createModel({
					id: 'google-vertex-anthropic/claude-opus-4-8',
					project: 'my-project',
					googleCredentials: 'not-json',
				}),
			).toThrow(/googleCredentials must be a valid JSON object/);
		});
	});

	describe('ollama', () => {
		it('uses the local chat endpoint without requiring an API key', () => {
			expect(createModel('ollama/gemma4:latest')).toMatchObject({
				provider: 'ollama',
				modelId: 'gemma4:latest',
				baseURL: 'http://localhost:11434/v1',
				apiKey: undefined,
				includeUsage: true,
				supportsStructuredOutputs: true,
			});
		});

		it.each(['https://models.example.com/ollama/', 'https://models.example.com/ollama/v1'])(
			'preserves proxy paths and credentials for %s',
			(baseURL) => {
				const fetch = vi.fn();
				expect(
					createModel({ id: 'ollama/team/gemma4:latest', baseURL, apiKey: 'proxy-key' }, fetch),
				).toMatchObject({
					provider: 'ollama',
					modelId: 'team/gemma4:latest',
					baseURL: 'https://models.example.com/ollama/v1',
					apiKey: 'proxy-key',
					fetch,
				});
			},
		);
	});

	describe('unsupported provider', () => {
		it('should throw for an unknown provider', () => {
			expect(() => createModel('unknown/llama3')).toThrow(/Unsupported provider: "unknown"/);
		});

		it('should include supported providers in the error message', () => {
			expect(() => createModel('unknown-provider/some-model')).toThrow(/Supported providers:/);
		});

		it('should throw when no model ID is provided', () => {
			expect(() => createModel('')).toThrow(/Model ID is required/);
		});

		it('should throw when model has no slash', () => {
			expect(() => createModel('anthropic-only')).toThrow(/expected "provider\/model-name"/);
		});
	});
});

describe('supportsSplitSystemMessages', () => {
	it.each([
		['anthropic/claude-sonnet-5-5', true],
		['google-vertex-anthropic/claude-opus-4-8', true],
		['google-vertex/claude-sonnet-5-5', true],
		['google-vertex/claude-opus-5@default', true],
		['google-vertex/gemini-3-flash-preview', false],
		['google-vertex/mistral-large-2411', false],
		['google-vertex/xai/grok-4', false],
		['azure-openai/anthropic/my-claude', true],
		['azure-openai/my-chat', false],
	] as const)('checks split system messages for %s', (model, expected) => {
		expect(supportsSplitSystemMessages(model)).toBe(expected);
	});
});

describe('usesOfficialAnthropicApi', () => {
	it.each([
		['a model id string', 'anthropic/claude-sonnet-5', true],
		['a config with no base URL', { id: 'anthropic/claude-sonnet-5', apiKey: 'k' }, true],
		[
			'a config with the Anthropic base URL',
			{ id: 'anthropic/claude-sonnet-5', apiKey: 'k', baseURL: 'https://api.anthropic.com' },
			true,
		],
		[
			'a config with a custom base URL',
			{ id: 'anthropic/claude-sonnet-5', apiKey: 'k', baseURL: 'https://gateway.example.com/v1' },
			false,
		],
		[
			'a config with a custom url alias',
			{ id: 'anthropic/claude-sonnet-5', apiKey: 'k', url: 'https://gateway.example.com' },
			false,
		],
		['a config with an empty url', { id: 'anthropic/claude-sonnet-5', apiKey: 'k', url: '' }, true],
		[
			'a config with an unparsable base URL',
			{ id: 'anthropic/claude-sonnet-5', apiKey: 'k', baseURL: 'not a url' },
			false,
		],
		[
			'a pre-built model',
			createAnthropic({ apiKey: 'k', baseURL: 'https://proxy.example.com/anthropic/v1' })(
				'claude-haiku-5-5',
			),
			false,
		],
	] as const)('returns the expected value for %s', (_name, model, expected) => {
		expect(usesOfficialAnthropicApi(model)).toBe(expected);
	});
});

describe('createEmbeddingModel', () => {
	it('should accept a legacy api key string', () => {
		const model = createEmbeddingModel(
			'openai/text-embedding-3-small',
			'sk-test',
		) as unknown as Record<string, unknown>;

		expect(model.provider).toBe('openai');
		expect(model.modelId).toBe('text-embedding-3-small');
		expect(model.apiKey).toBe('sk-test');
	});

	// n8n always names a credential: the resolver returns an object, empty at the least
	it.each(['bedrock', 'amazon'])(
		'should give %s embeddings a value for every field the SDK reads from the environment',
		(prefix) => {
			const model = createEmbeddingModel(
				`${prefix}/amazon.titan-embed-text-v2:0`,
				{},
			) as unknown as Record<string, unknown>;

			expect(model).toMatchObject({
				provider: 'aws-bedrock',
				apiKey: '',
				accessKeyId: '',
				secretAccessKey: '',
			});
			// Not key material, and a caller may leave it to AWS_REGION
			expect(model.region).toBeUndefined();
		},
	);

	// A caller of this package that names no credential has none to protect, so taking
	// the SDK's own lookup away from it would only break it
	it('should leave the Bedrock SDK its own lookup when no options are given', () => {
		const model = createEmbeddingModel('bedrock/amazon.titan-embed-text-v2:0') as unknown as Record<
			string,
			unknown
		>;

		expect(model.provider).toBe('aws-bedrock');
		expect(model.apiKey).toBeUndefined();
		expect(model.accessKeyId).toBeUndefined();
		expect(model.secretAccessKey).toBeUndefined();
	});

	it('should carry the resolved Bedrock credential through unchanged', () => {
		const model = createEmbeddingModel('bedrock/amazon.titan-embed-text-v2:0', {
			region: 'eu-central-1',
			accessKeyId: 'AKIAEXAMPLE',
			secretAccessKey: 'secret',
			sessionToken: 'session',
		}) as unknown as Record<string, unknown>;

		expect(model).toMatchObject({
			apiKey: '',
			region: 'eu-central-1',
			accessKeyId: 'AKIAEXAMPLE',
			secretAccessKey: 'secret',
			sessionToken: 'session',
		});
	});

	it('should pass baseURL through to OpenAI-compatible embedding providers', () => {
		const model = createEmbeddingModel('openai/text-embedding-3-small', {
			apiKey: 'sk-test',
			baseURL: 'https://custom.example/v1',
		}) as unknown as Record<string, unknown>;

		expect(model.provider).toBe('openai');
		expect(model.modelId).toBe('text-embedding-3-small');
		expect(model.apiKey).toBe('sk-test');
		expect(model.baseURL).toBe('https://custom.example/v1');
	});
});
