import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { computeCost, fetchProviderCatalog, getCachedCatalog, getModelCost } from '../catalog';

describe('fetchProviderCatalog', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('does not fetch or infer a token price for an Ollama model', async () => {
		const fetchMock = vi.fn();
		expect(await getModelCost('ollama/gemma4:latest', fetchMock)).toBeUndefined();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('returns provider ids that match the agents runtime', async () => {
		const abortController = new AbortController();
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () =>
				await Promise.resolve({
					openai: {
						id: 'openai',
						name: 'OpenAI',
						npm: '@ai-sdk/openai',
						models: {
							'gpt-5': {
								id: 'gpt-5',
								name: 'GPT-5',
								tool_call: true,
								modalities: { input: ['text', 'image'], output: ['text'] },
							},
							'gpt-4.1-mini': {
								id: 'gpt-4.1-mini',
								name: 'GPT-4.1 mini',
								reasoning: false,
							},
						},
					},
					'google-vertex': {
						id: 'google-vertex',
						name: 'Vertex',
						npm: '@ai-sdk/google-vertex',
						models: {
							'claude-opus-5@default': {
								id: 'claude-opus-5@default',
								name: 'Claude Opus 5',
								provider: { npm: '@ai-sdk/google-vertex/anthropic' },
							},
						},
					},
					'amazon-bedrock': {
						id: 'amazon-bedrock',
						name: 'Amazon Bedrock',
						models: {
							'anthropic.claude-sonnet-5-5': {
								id: 'anthropic.claude-sonnet-5-5',
								name: 'Claude Sonnet 5.5',
							},
						},
					},
					azure: {
						id: 'azure',
						name: 'Azure',
						models: {
							'gpt-4o': {
								id: 'gpt-4o',
								name: 'GPT-4o',
							},
						},
					},
					'azure-cognitive-services': {
						id: 'azure-cognitive-services',
						name: 'Azure Cognitive Services',
						models: {
							'cohere-command-a': {
								id: 'cohere-command-a',
								name: 'Command A',
							},
						},
					},
				}),
		});

		const catalog = await fetchProviderCatalog({
			signal: abortController.signal,
			fetch: fetchMock as typeof fetch,
		});

		expect(catalog.openai.models['gpt-5'].toolCall).toBe(true);
		expect(catalog.openai.models['gpt-5'].sdk).toBe('@ai-sdk/openai');
		expect(catalog['google-vertex'].models['claude-opus-5@default'].sdk).toBe(
			'@ai-sdk/google-vertex/anthropic',
		);
		expect(catalog.openai.models['gpt-5'].toolCallKnown).toBe(true);
		expect(catalog.openai.models['gpt-5'].modalities).toEqual({
			input: ['text', 'image'],
			output: ['text'],
		});
		expect(catalog.openai.models['gpt-5']).not.toHaveProperty('reasoning');
		expect(catalog.openai.models['gpt-4.1-mini'].reasoning).toBe(false);
		expect(catalog.openai.models['gpt-4.1-mini'].toolCall).toBe(false);
		expect(catalog.openai.models['gpt-4.1-mini'].toolCallKnown).toBe(false);
		expect(catalog['aws-bedrock'].models['anthropic.claude-sonnet-5-5'].name).toBe(
			'Claude Sonnet 5.5',
		);
		expect(catalog['azure-openai'].models['gpt-4o'].name).toBe('GPT-4o');
		expect(catalog['azure-openai'].models['cohere-command-a'].name).toBe('Command A');
		expect(catalog['amazon-bedrock']).toBeUndefined();
		expect(catalog.azure).toBeUndefined();
		expect(catalog['azure-cognitive-services']).toBeUndefined();
		expect(fetchMock).toHaveBeenCalledWith('https://models.dev/api.json', {
			signal: abortController.signal,
		});
	});

	it('uses an injected fetch', async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => await Promise.resolve({}),
		});

		await fetchProviderCatalog({ fetch: fetchMock as typeof fetch });
		await getCachedCatalog({ fetch: fetchMock as typeof fetch });

		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(fetchMock).toHaveBeenCalledWith('https://models.dev/api.json', { signal: undefined });
	});

	it('rejects a malformed catalog response', async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => await Promise.resolve([]),
		});

		await expect(fetchProviderCatalog({ fetch: fetchMock as typeof fetch })).rejects.toThrow();
	});

	it('omits malformed providers and models while retaining valid entries', async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () =>
				await Promise.resolve({
					invalidProvider: {
						id: 'invalid-provider',
						models: {},
					},
					openai: {
						id: 'openai',
						name: 'OpenAI',
						models: {
							'gpt-valid': {
								id: 'gpt-valid',
								name: 'GPT Valid',
								tool_call: true,
							},
							'gpt-missing-name': {
								id: 'gpt-missing-name',
							},
							'gpt-invalid-tool-call': {
								id: 'gpt-invalid-tool-call',
								name: 'GPT Invalid Tool Call',
								tool_call: 'yes',
							},
						},
					},
				}),
		});

		const catalog = await fetchProviderCatalog({ fetch: fetchMock as typeof fetch });

		expect(catalog.invalidProvider).toBeUndefined();
		expect(catalog.openai.models).toEqual({
			'gpt-valid': {
				id: 'gpt-valid',
				name: 'GPT Valid',
				toolCall: true,
				toolCallKnown: true,
			},
		});
		expect(catalog.openai.deprecatedModelIds).toEqual([]);
	});

	it('keeps deprecated model ids out of models but exposes them for validation', async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () =>
				await Promise.resolve({
					anthropic: {
						id: 'anthropic',
						name: 'Anthropic',
						models: {
							'claude-3-haiku-20240307': {
								id: 'claude-3-haiku-20240307',
								name: 'Claude Haiku 3',
								status: 'deprecated',
							},
							'claude-sonnet-4-6': {
								id: 'claude-sonnet-4-6',
								name: 'Claude Sonnet 4.6',
							},
							'claude-beta-model': {
								id: 'claude-beta-model',
								name: 'Claude Beta Model',
								status: 'beta',
							},
						},
					},
				}),
		});

		const catalog = await fetchProviderCatalog({ fetch: fetchMock as typeof fetch });

		expect(catalog.anthropic.models['claude-3-haiku-20240307']).toBeUndefined();
		expect(catalog.anthropic.deprecatedModelIds).toContain('claude-3-haiku-20240307');
		expect(catalog.anthropic.models['claude-sonnet-4-6'].name).toBe('Claude Sonnet 4.6');
		expect(catalog.anthropic.models['claude-beta-model'].name).toBe('Claude Beta Model');
		expect(catalog.anthropic.models['claude-beta-model'].status).toBe('beta');
	});

	it('keeps the cost of a deprecated model, which still runs until the provider shuts it down', async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () =>
				await Promise.resolve({
					openai: {
						id: 'openai',
						name: 'OpenAI',
						models: {
							'gpt-5.4-nano': {
								id: 'gpt-5.4-nano',
								name: 'GPT-5.4 nano',
								status: 'deprecated',
								cost: { input: 0.2, output: 1.25, cache_read: 0.02 },
							},
						},
					},
				}),
		});

		const catalog = await fetchProviderCatalog({ fetch: fetchMock as typeof fetch });

		expect(catalog.openai.models['gpt-5.4-nano']).toBeUndefined();
		expect(catalog.openai.deprecatedModels?.['gpt-5.4-nano'].cost).toEqual({
			input: 0.2,
			output: 1.25,
			cacheRead: 0.02,
		});
	});

	it('records the family, reasoning and temperature support of deprecated models', async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () =>
				await Promise.resolve({
					openai: {
						id: 'openai',
						name: 'OpenAI',
						models: {
							'gpt-4o-mini': {
								id: 'gpt-4o-mini',
								name: 'GPT-4o mini',
								family: 'gpt-mini',
								reasoning: false,
								temperature: false,
								status: 'deprecated',
							},
							'gpt-5.4-mini': { id: 'gpt-5.4-mini', name: 'GPT-5.4 mini', family: 'gpt-mini' },
						},
					},
				}),
		});

		const catalog = await fetchProviderCatalog({ fetch: fetchMock as typeof fetch });

		expect(catalog.openai.models['gpt-5.4-mini'].family).toBe('gpt-mini');
		expect(catalog.openai.deprecatedModels).toEqual({
			'gpt-4o-mini': { family: 'gpt-mini', reasoning: false, temperature: false },
		});
	});

	it('retains a provider that only has deprecated models so callers can detect them', async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () =>
				await Promise.resolve({
					anthropic: {
						id: 'anthropic',
						name: 'Anthropic',
						models: {
							'claude-3-haiku-20240307': {
								id: 'claude-3-haiku-20240307',
								name: 'Claude Haiku 3',
								status: 'deprecated',
							},
						},
					},
					openai: {
						id: 'openai',
						name: 'OpenAI',
						models: {
							'gpt-5': { id: 'gpt-5', name: 'GPT-5' },
						},
					},
				}),
		});

		const catalog = await fetchProviderCatalog({ fetch: fetchMock as typeof fetch });

		expect(catalog.anthropic.models).toEqual({});
		expect(catalog.anthropic.deprecatedModelIds).toContain('claude-3-haiku-20240307');
		expect(catalog.openai.models['gpt-5'].name).toBe('GPT-5');
		expect(catalog.openai.deprecatedModelIds).toEqual([]);
	});

	it('parses the temperature capability flag from models.dev', async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () =>
				await Promise.resolve({
					openai: {
						id: 'openai',
						name: 'OpenAI',
						models: {
							'gpt-5-mini': {
								id: 'gpt-5-mini',
								name: 'GPT-5 mini',
								temperature: false,
								tool_call: true,
							},
							'gpt-4.1-mini': {
								id: 'gpt-4.1-mini',
								name: 'GPT-4.1 mini',
								temperature: true,
							},
						},
					},
				}),
		});

		const catalog = await fetchProviderCatalog({ fetch: fetchMock as typeof fetch });

		expect(catalog.openai.models['gpt-5-mini'].temperature).toBe(false);
		expect(catalog.openai.models['gpt-4.1-mini'].temperature).toBe(true);
	});

	it('strips the "(latest)" suffix from model names and drops duplicate pinned snapshots', async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () =>
				await Promise.resolve({
					anthropic: {
						id: 'anthropic',
						name: 'Anthropic',
						models: {
							'claude-opus-4-5': {
								id: 'claude-opus-4-5',
								name: 'Claude Opus 4.5 (latest)',
							},
							'claude-opus-4-5-20251101': {
								id: 'claude-opus-4-5-20251101',
								name: 'Claude Opus 4.5',
							},
							'claude-opus-4-8': {
								id: 'claude-opus-4-8',
								name: 'Claude Opus 4.8',
							},
							'claude-3-5-haiku-latest': {
								id: 'claude-3-5-haiku-latest',
								name: 'Claude Haiku 3.5 (latest)',
							},
						},
					},
					google: {
						id: 'google',
						name: 'Google',
						models: {
							'gemini-flash-latest': {
								id: 'gemini-flash-latest',
								name: 'Gemini Flash Latest',
							},
						},
					},
				}),
		});

		const catalog = await fetchProviderCatalog({ fetch: fetchMock as typeof fetch });

		// Alias keeps its id but loses the "(latest)" tag
		expect(catalog.anthropic.models['claude-opus-4-5'].name).toBe('Claude Opus 4.5');
		expect(catalog.anthropic.models['claude-3-5-haiku-latest'].name).toBe('Claude Haiku 3.5');
		// Pinned snapshot with the same name as an alias is dropped
		expect(catalog.anthropic.models['claude-opus-4-5-20251101']).toBeUndefined();
		// Models without a same-named alias are untouched
		expect(catalog.anthropic.models['claude-opus-4-8'].name).toBe('Claude Opus 4.8');
		// Only the parenthesized suffix is stripped, not other "latest" naming
		expect(catalog.google.models['gemini-flash-latest'].name).toBe('Gemini Flash Latest');
	});
});

describe('computeCost', () => {
	it('bills all prompt tokens at the flat input rate when there is no cache breakdown', () => {
		const cost = computeCost(
			{ promptTokens: 1_000_000, completionTokens: 1_000_000 },
			{ input: 3, output: 15 },
		);

		expect(cost).toBeCloseTo(18);
	});

	it('bills each cache tier at its catalog rate when a breakdown is present', () => {
		const cost = computeCost(
			{
				promptTokens: 1_000_000,
				completionTokens: 0,
				inputTokenDetails: { noCache: 200_000, cacheRead: 500_000, cacheWrite: 300_000 },
			},
			{ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
		);

		expect(cost).toBeCloseTo(1.875);
	});

	it('falls back to the flat input rate for cache tiers missing a catalog rate', () => {
		const cost = computeCost(
			{
				promptTokens: 1_000_000,
				completionTokens: 0,
				inputTokenDetails: { noCache: 500_000, cacheRead: 500_000 },
			},
			{ input: 3, output: 15 },
		);

		expect(cost).toBeCloseTo(3);
	});

	it('scales the cache-write rate for a 1h Anthropic TTL when a cacheWrite rate is present', () => {
		const cost = computeCost(
			{
				promptTokens: 1_000_000,
				completionTokens: 0,
				inputTokenDetails: { cacheWrite: 1_000_000 },
			},
			{ input: 3, output: 15, cacheWrite: 3.75 },
			{ anthropicCacheTtl: '1h' },
		);

		expect(cost).toBeCloseTo(3.75 * 1.6);
	});

	it('scales the flat input rate for a 1h Anthropic TTL when no cacheWrite rate is available', () => {
		const cost = computeCost(
			{
				promptTokens: 1_000_000,
				completionTokens: 0,
				inputTokenDetails: { cacheWrite: 1_000_000 },
			},
			{ input: 3, output: 15 },
			{ anthropicCacheTtl: '1h' },
		);

		expect(cost).toBeCloseTo(3 * 2);
	});
});

describe('getCachedCatalog without an injected fetch', () => {
	const PROXY_ENV_VARS = [
		'HTTP_PROXY',
		'http_proxy',
		'HTTPS_PROXY',
		'https_proxy',
		'NO_PROXY',
		'no_proxy',
		'ALL_PROXY',
		'all_proxy',
	];

	let proxy: Server;
	let proxyUrl: string;
	let tunnelTargets: string[];

	/** Loads a new copy of the module, so the cached catalog of other tests does not apply. */
	async function loadCatalog() {
		vi.resetModules();
		// The shared test setup mocks this module and keeps one instance. These tests need a new one.
		vi.doUnmock('../catalog');
		return await import('../catalog.js');
	}

	beforeEach(async () => {
		for (const name of PROXY_ENV_VARS) vi.stubEnv(name, undefined);
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		tunnelTargets = [];
		// An HTTPS request through a forward proxy starts with CONNECT. The proxy records the
		// target and refuses the tunnel, so the test does not reach the network.
		proxy = createServer();
		proxy.on('connect', (req, socket) => {
			tunnelTargets.push(req.url ?? '');
			socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
		});
		await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
		proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		proxy.closeAllConnections();
		await new Promise<void>((resolve) => proxy.close(() => resolve()));
	});

	it('downloads the catalog through HTTPS_PROXY and keeps the fallback when the download fails', async () => {
		vi.stubEnv('HTTPS_PROXY', proxyUrl);
		const catalog = await loadCatalog();

		await expect(catalog.getCachedCatalog()).resolves.toBeUndefined();

		expect(tunnelTargets).toEqual(['models.dev:443']);
		expect(console.warn).toHaveBeenCalledWith(
			expect.stringContaining('Failed to fetch model catalog'),
			expect.anything(),
		);
	});

	it('downloads the catalog with the global fetch when no proxy is set', async () => {
		const globalFetch = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(Response.json({ openai: { id: 'openai', name: 'OpenAI', models: {} } }));
		const catalog = await loadCatalog();

		await expect(catalog.getCachedCatalog()).resolves.toEqual({});

		expect(globalFetch).toHaveBeenCalledWith('https://models.dev/api.json', { signal: undefined });
		expect(tunnelTargets).toEqual([]);
	});

	it.each(['proxy:8080', ' '])('keeps the fallback when HTTPS_PROXY is %j', async (value) => {
		vi.stubEnv('HTTPS_PROXY', value);
		const catalog = await loadCatalog();

		await expect(catalog.getCachedCatalog()).resolves.toBeUndefined();

		expect(console.warn).toHaveBeenCalledWith(
			expect.stringContaining('Failed to fetch model catalog'),
			expect.anything(),
		);
	});

	it('still uses an injected fetch when a proxy is set', async () => {
		vi.stubEnv('HTTPS_PROXY', proxyUrl);
		const injected = vi.fn<typeof fetch>().mockResolvedValue(Response.json({}));
		const catalog = await loadCatalog();

		await catalog.getCachedCatalog({ fetch: injected });

		expect(injected).toHaveBeenCalledWith('https://models.dev/api.json', { signal: undefined });
		expect(tunnelTargets).toEqual([]);
	});
});

describe('getModelCost', () => {
	/** Loads a new copy of the module, so the cached catalog of other tests does not apply. */
	async function loadCatalog() {
		vi.resetModules();
		// The shared test setup mocks this module and keeps one instance. These tests need a new one.
		vi.doUnmock('../catalog');
		return await import('../catalog.js');
	}

	const fetchMock = vi.fn().mockResolvedValue({
		ok: true,
		json: async () =>
			await Promise.resolve({
				openai: {
					id: 'openai',
					name: 'OpenAI',
					models: {
						'gpt-5.4-mini': {
							id: 'gpt-5.4-mini',
							name: 'GPT-5.4 mini',
							cost: { input: 0.75, output: 4.5 },
						},
						'gpt-5.4-nano': {
							id: 'gpt-5.4-nano',
							name: 'GPT-5.4 nano',
							status: 'deprecated',
							cost: { input: 0.2, output: 1.25 },
						},
					},
				},
			}),
	});

	it('gives the cost of a live model and of a deprecated model that still runs', async () => {
		const catalog = await loadCatalog();
		const fetch = fetchMock as typeof globalThis.fetch;

		expect(await catalog.getModelCost('openai/gpt-5.4-mini', fetch)).toEqual({
			input: 0.75,
			output: 4.5,
		});
		expect(await catalog.getModelCost('openai/gpt-5.4-nano', fetch)).toEqual({
			input: 0.2,
			output: 1.25,
		});
		expect(await catalog.getModelCost('openai/gpt-unknown', fetch)).toBeUndefined();
	});
});
