import { UserError } from '@n8n/errors';

import { isOpenAiCustomEndpoint, listModelsForProvider, MODEL_DISCOVERY_PROVIDERS } from '../index';

function mockFetch(body: unknown, ok = true, status = 200) {
	return vi.fn().mockResolvedValue({
		ok,
		status,
		text: async () => JSON.stringify(body),
		json: async () => body,
	}) as unknown as typeof globalThis.fetch;
}

function calledUrl(fetchFn: unknown): string {
	return String((fetchFn as ReturnType<typeof vi.fn>).mock.calls[0][0]);
}

function calledHeaders(fetchFn: unknown): Record<string, string> {
	const init = (fetchFn as ReturnType<typeof vi.fn>).mock.calls[0][1] as {
		headers: Record<string, string>;
	};
	return init.headers;
}

describe('model-discovery', () => {
	describe('anthropic', () => {
		it('lists models from /v1/models with x-api-key auth, newest first', async () => {
			const fetch = mockFetch({
				data: [
					{ id: 'claude-old', display_name: 'Claude Old', created_at: '2024-01-01T00:00:00Z' },
					{ id: 'claude-new', display_name: 'Claude New', created_at: '2026-01-01T00:00:00Z' },
				],
			});

			const models = await listModelsForProvider('anthropic', { apiKey: 'key', fetch });

			expect(calledUrl(fetch)).toBe('https://api.anthropic.com/v1/models');
			expect(calledHeaders(fetch)['x-api-key']).toBe('key');
			expect(calledHeaders(fetch)['anthropic-version']).toBe('2023-06-01');
			expect(models).toEqual([
				{ id: 'claude-new', name: 'Claude New' },
				{ id: 'claude-old', name: 'Claude Old' },
			]);
		});

		it('respects a custom baseURL', async () => {
			const fetch = mockFetch({ data: [] });
			await listModelsForProvider('anthropic', {
				apiKey: 'key',
				baseURL: 'https://proxy.example.com/',
				fetch,
			});
			expect(calledUrl(fetch)).toBe('https://proxy.example.com/v1/models');
		});
	});

	describe('openai', () => {
		describe('isOpenAiCustomEndpoint', () => {
			it.each([
				[undefined, false],
				['https://api.openai.com/v1/', false],
				['https://ai-assistant.n8n.io/v1', false],
				['https://litellm.example.com/v1', true],
				['not-a-valid-url', true],
			] as const)('classifies %s as custom: %s', (baseURL, expected) => {
				expect(isOpenAiCustomEndpoint(baseURL)).toBe(expected);
			});
		});

		it('filters out non-chat models on the official API and sorts by id', async () => {
			const fetch = mockFetch({
				data: [
					{ id: 'gpt-5' },
					{ id: 'whisper-1' },
					{ id: 'dall-e-3' },
					{ id: 'gpt-image-2' },
					{ id: 'gpt-4o-transcribe' },
					{ id: 'text-embedding-3-small' },
					{ id: 'gpt-4o' },
				],
			});

			const models = await listModelsForProvider('openai', { apiKey: 'key', fetch });

			expect(calledUrl(fetch)).toBe('https://api.openai.com/v1/models');
			expect(calledHeaders(fetch).Authorization).toBe('Bearer key');
			expect(models.map((m) => m.id)).toEqual(['gpt-4o', 'gpt-5']);
		});

		it('includes all models for a custom (non-OpenAI) baseURL', async () => {
			const fetch = mockFetch({ data: [{ id: 'whisper-1' }, { id: 'my-model' }] });

			const models = await listModelsForProvider('openai', {
				apiKey: 'key',
				baseURL: 'https://llm.internal.example.com/v1',
				fetch,
			});

			expect(models.map((m) => m.id)).toEqual(['my-model', 'whisper-1']);
		});

		it('merges caller-supplied headers into the request', async () => {
			const fetch = mockFetch({ data: [] });
			await listModelsForProvider('openai', {
				apiKey: 'key',
				headers: { 'x-custom': 'yes' },
				fetch,
			});
			expect(calledHeaders(fetch)['x-custom']).toBe('yes');
		});
	});

	describe('google', () => {
		it('lists models from /v1beta/models with header auth, keeping only chat models', async () => {
			const fetch = mockFetch({
				models: [
					{
						name: 'models/gemini-2.5-flash',
						description: 'Fast',
						supportedGenerationMethods: ['generateContent'],
					},
					{
						name: 'models/text-embedding-004',
						description: 'Embeddings',
						supportedGenerationMethods: ['embedContent'],
					},
					{
						name: 'models/imagen-3',
						description: 'Images',
						supportedGenerationMethods: ['predict'],
					},
					{
						name: 'models/veo-2.0',
						description: 'Video',
						supportedGenerationMethods: ['predictLongRunning'],
					},
					{
						name: 'models/gemini-2.5-pro',
						description: 'Smart',
						supportedGenerationMethods: ['generateContent'],
					},
				],
			});

			const models = await listModelsForProvider('google', { apiKey: 'g-key', fetch });

			// The API key goes in the x-goog-api-key header, never the query string,
			// so it cannot leak through access logs or proxies.
			expect(calledUrl(fetch)).toBe('https://generativelanguage.googleapis.com/v1beta/models');
			expect(calledHeaders(fetch)['x-goog-api-key']).toBe('g-key');
			expect(models).toEqual([
				{ id: 'models/gemini-2.5-flash', name: 'models/gemini-2.5-flash' },
				{ id: 'models/gemini-2.5-pro', name: 'models/gemini-2.5-pro' },
			]);
		});

		it("labels models with the API's displayName, else the id", async () => {
			const fetch = mockFetch({
				models: [
					{
						name: 'models/gemini-2.5-pro',
						displayName: 'Gemini 2.5 Pro',
						supportedGenerationMethods: ['generateContent'],
					},
					{
						name: 'models/gemini-2.5-flash',
						displayName: ' ',
						supportedGenerationMethods: ['generateContent'],
					},
				],
			});

			const models = await listModelsForProvider('google', { apiKey: 'g-key', fetch });

			expect(models).toEqual([
				{ id: 'models/gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
				{ id: 'models/gemini-2.5-flash', name: 'models/gemini-2.5-flash' },
			]);
		});

		it('lists models with a priority first and passes the priority on', async () => {
			const fetch = mockFetch({
				models: [
					{ name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
					{
						name: 'models/gemini-featured',
						priority: 10,
						supportedGenerationMethods: ['generateContent'],
					},
					{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
				],
			});

			const models = await listModelsForProvider('google', { apiKey: 'g-key', fetch });

			expect(models).toEqual([
				{ id: 'models/gemini-featured', name: 'models/gemini-featured', priority: 10 },
				{ id: 'models/gemini-2.5-flash', name: 'models/gemini-2.5-flash' },
				{ id: 'models/gemini-2.5-pro', name: 'models/gemini-2.5-pro' },
			]);
		});
	});

	describe('google empty response', () => {
		it('returns no models when the response has no models list', async () => {
			const fetch = mockFetch({});

			await expect(listModelsForProvider('google', { apiKey: 'g-key', fetch })).resolves.toEqual(
				[],
			);
		});
	});

	describe('google priority', () => {
		it('drops a priority that is not a finite number', async () => {
			const fetch = mockFetch({
				models: [
					{
						name: 'models/gemini-2.5-pro',
						priority: Number.POSITIVE_INFINITY,
						supportedGenerationMethods: ['generateContent'],
					},
					{
						name: 'models/gemini-2.5-flash',
						priority: '5',
						supportedGenerationMethods: ['generateContent'],
					},
				],
			});

			const models = await listModelsForProvider('google', { apiKey: 'g-key', fetch });

			expect(models).toEqual([
				{ id: 'models/gemini-2.5-flash', name: 'models/gemini-2.5-flash' },
				{ id: 'models/gemini-2.5-pro', name: 'models/gemini-2.5-pro' },
			]);
		});
	});

	describe('groq', () => {
		it('keeps only active model objects', async () => {
			const fetch = mockFetch({
				data: [
					{ id: 'llama-3.3-70b', active: true, object: 'model' },
					{ id: 'retired-model', active: false, object: 'model' },
					{ id: 'not-a-model', active: true, object: 'other' },
				],
			});

			const models = await listModelsForProvider('groq', { apiKey: 'key', fetch });

			expect(calledUrl(fetch)).toBe('https://api.groq.com/openai/v1/models');
			expect(models.map((m) => m.id)).toEqual(['llama-3.3-70b']);
		});
	});

	describe('mistral', () => {
		it('excludes embedding models and sorts by name', async () => {
			const fetch = mockFetch({
				data: [{ id: 'mistral-large' }, { id: 'mistral-embed' }, { id: 'codestral' }],
			});

			const models = await listModelsForProvider('mistral', { apiKey: 'key', fetch });

			expect(calledUrl(fetch)).toBe('https://api.mistral.ai/v1/models');
			expect(models.map((m) => m.id)).toEqual(['codestral', 'mistral-large']);
		});
	});

	describe('cohere', () => {
		it('lists chat models by name', async () => {
			const fetch = mockFetch({
				models: [{ name: 'command-r-plus' }, { name: 'command-a-03-2025' }],
			});

			const models = await listModelsForProvider('cohere', { apiKey: 'key', fetch });

			expect(calledUrl(fetch)).toBe('https://api.cohere.ai/v1/models?page_size=100&endpoint=chat');
			expect(models.map((m) => m.id)).toEqual(['command-a-03-2025', 'command-r-plus']);
		});
	});

	describe('nvidia', () => {
		it('keeps only supported Nemotron models', async () => {
			const fetch = mockFetch({
				data: [
					{ id: 'nvidia/llama-3.3-nemotron-super-49b-v1' },
					{ id: 'meta/llama-3.1-405b-instruct' },
				],
			});

			const models = await listModelsForProvider('nvidia', { apiKey: 'key', fetch });

			expect(calledUrl(fetch)).toBe('https://integrate.api.nvidia.com/v1/models');
			expect(models.map((m) => m.id)).toEqual(['nvidia/llama-3.3-nemotron-super-49b-v1']);
		});
	});

	describe.each([
		['deepseek', 'https://api.deepseek.com/models'],
		['openrouter', 'https://openrouter.ai/api/v1/models'],
		['xai', 'https://api.x.ai/v1/models'],
		['vercel', 'https://ai-gateway.vercel.sh/v1/models'],
		['moonshotai', 'https://api.moonshot.ai/v1/models'],
		['minimax', 'https://api.minimax.io/v1/models'],
		['alibaba', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models'],
	] as const)('%s', (provider, expectedUrl) => {
		it('lists models with bearer auth, sorted by name', async () => {
			const fetch = mockFetch({ data: [{ id: 'model-b' }, { id: 'model-a' }] });

			const models = await listModelsForProvider(provider, { apiKey: 'key', fetch });

			expect(calledUrl(fetch)).toBe(expectedUrl);
			expect(calledHeaders(fetch).Authorization).toBe('Bearer key');
			expect(models.map((m) => m.id)).toEqual(['model-a', 'model-b']);
		});
	});

	describe('alibaba', () => {
		it("appends the compatible-mode path to a credential's bare-host baseURL", async () => {
			const fetch = mockFetch({ data: [{ id: 'model-a' }] });

			await listModelsForProvider('alibaba', {
				apiKey: 'key',
				baseURL: 'https://dashscope-intl.aliyuncs.com',
				fetch,
			});

			expect(calledUrl(fetch)).toBe(
				'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models',
			);
		});

		it('returns an empty list when the response has no data field', async () => {
			const fetch = mockFetch({});

			const models = await listModelsForProvider('alibaba', { apiKey: 'key', fetch });

			expect(models).toEqual([]);
		});
	});

	describe('error handling', () => {
		it.each([401, 403])(
			'throws a non-reportable user error on an authentication response with status %s',
			async (status) => {
				const fetch = mockFetch(
					{ error: { message: 'provider response must not be exposed' } },
					false,
					status,
				);

				const error = await listModelsForProvider('anthropic', {
					apiKey: 'bad',
					fetch,
				}).catch((error: unknown) => error);

				expect(error).toBeInstanceOf(UserError);
				expect(error).toMatchObject({
					message:
						"Models couldn't be loaded. Check that the selected credential is valid and has the required permissions, then try again.",
					shouldReport: false,
				});
			},
		);

		it('reports server status and cancels the response body', async () => {
			const cancel = vi.fn();
			const body = new ReadableStream<Uint8Array>({ cancel });
			const fetch = vi
				.fn<typeof globalThis.fetch>()
				.mockResolvedValue(new Response(body, { status: 500 }));

			const error = await listModelsForProvider('anthropic', {
				apiKey: 'key',
				fetch,
			}).catch((error: unknown) => error);

			expect(error).toBeInstanceOf(Error);
			expect(error).not.toBeInstanceOf(UserError);
			expect(error).toMatchObject({
				message: 'Failed to list anthropic models (status 500)',
			});
			expect(cancel).toHaveBeenCalledOnce();
		});

		it('propagates network errors unchanged', async () => {
			const networkError = new Error('Network unavailable');
			const fetch = vi.fn().mockRejectedValue(networkError) as unknown as typeof globalThis.fetch;

			await expect(listModelsForProvider('anthropic', { apiKey: 'key', fetch })).rejects.toBe(
				networkError,
			);
		});

		it('reports malformed model data without including the response text', async () => {
			const fetch = vi
				.fn<typeof globalThis.fetch>()
				.mockResolvedValue(new Response('invalid provider payload'));

			await expect(listModelsForProvider('anthropic', { apiKey: 'key', fetch })).rejects.toThrow(
				'Failed to read anthropic model data. The response must be valid JSON and no larger than 4 MiB.',
			);
		});

		it('limits streamed model data without a content length', async () => {
			const cancel = vi.fn();
			const chunk = new Uint8Array(1024 * 1024).fill(32);
			const body = new ReadableStream<Uint8Array>({
				pull: (controller) => controller.enqueue(chunk),
				cancel,
			});
			const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(body));

			await expect(listModelsForProvider('ollama', { apiKey: '', fetch })).rejects.toThrow(
				'The response must be valid JSON and no larger than 4 MiB.',
			);
			expect(cancel).toHaveBeenCalledOnce();
		});

		it('rejects an OpenAI API key that is not a ByteString and does not call fetch', async () => {
			const fetch = vi.fn() as unknown as typeof globalThis.fetch;

			const error = await listModelsForProvider('openai', {
				apiKey: 'sk-test\u202f',
				fetch,
			}).catch((caught: unknown) => caught);

			expect(fetch).not.toHaveBeenCalled();
			expect(error).toBeInstanceOf(UserError);
			expect(error).toMatchObject({
				message:
					'The credential contains a character that cannot be sent in an HTTP header. Check the API key and custom headers for extra spaces or non-ASCII characters, then try again.',
				shouldReport: false,
			});
		});

		it('rejects a non-Latin-1 custom header and does not call fetch', async () => {
			const fetch = vi.fn() as unknown as typeof globalThis.fetch;

			const error = await listModelsForProvider('openai', {
				apiKey: 'key',
				headers: { 'X-Custom': 'value\u202f' },
				fetch,
			}).catch((caught: unknown) => caught);

			expect(fetch).not.toHaveBeenCalled();
			expect(error).toBeInstanceOf(UserError);
			expect(error).toMatchObject({ shouldReport: false });
		});

		it('rejects an Anthropic API key that is not a ByteString and does not call fetch', async () => {
			const fetch = vi.fn() as unknown as typeof globalThis.fetch;

			const error = await listModelsForProvider('anthropic', {
				apiKey: 'key\u044f',
				fetch,
			}).catch((caught: unknown) => caught);

			expect(fetch).not.toHaveBeenCalled();
			expect(error).toBeInstanceOf(UserError);
			expect(error).toMatchObject({ shouldReport: false });
		});

		it('throws for an unknown provider', async () => {
			await expect(
				listModelsForProvider('not-a-provider', { apiKey: 'key', fetch: mockFetch({}) }),
			).rejects.toThrow(/unknown/i);
		});
	});

	it('exposes a registry of all supported providers', () => {
		expect(Object.keys(MODEL_DISCOVERY_PROVIDERS).sort()).toEqual([
			'alibaba',
			'anthropic',
			'cohere',
			'deepseek',
			'google',
			'groq',
			'minimax',
			'mistral',
			'moonshotai',
			'nvidia',
			'ollama',
			'openai',
			'openrouter',
			'vercel',
			'xai',
		]);
	});
});
