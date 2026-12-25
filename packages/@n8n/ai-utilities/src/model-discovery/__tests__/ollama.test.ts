import { UserError } from '@n8n/errors';

import { listModelsForProvider } from '../index';

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status });
}

describe('Ollama model discovery', () => {
	it('lists exact installed names and reads capabilities without prices', async () => {
		const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (url, init) => {
			const requestUrl = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
			if (requestUrl.endsWith('/api/tags')) {
				return json({
					models: [
						{ name: 'team/gemma4:latest' },
						{ name: 'embed:latest' },
						{ name: 'chat:4b' },
						{ name: 'team/gemma4:latest' },
						{},
						null,
					],
				});
			}
			if (typeof init?.body !== 'string') throw new Error('Expected a JSON request body');
			const { model } = JSON.parse(init.body) as { model: string };
			return json({
				capabilities:
					model === 'embed:latest'
						? ['embedding']
						: model === 'chat:4b'
							? ['completion']
							: ['completion', 'tools', 'thinking', 'vision'],
				model_info: { 'general.architecture': 'gemma4', 'gemma4.context_length': 262144 },
			});
		});

		const models = await listModelsForProvider('ollama', {
			apiKey: 'proxy-key',
			baseURL: 'https://models.example.com/ollama/',
			fetch,
		});

		expect(models).toEqual([
			{
				id: 'chat:4b',
				name: 'chat:4b',
				metadata: { toolCall: false, reasoning: false, limits: { context: 262144 } },
			},
			{
				id: 'team/gemma4:latest',
				name: 'team/gemma4:latest',
				metadata: { toolCall: true, reasoning: true, limits: { context: 262144 } },
			},
		]);
		expect(fetch).toHaveBeenCalledTimes(4);
		const signals = fetch.mock.calls.map(([, init]) => init?.signal);
		expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
		expect(new Set(signals).size).toBe(4);
		expect(fetch).toHaveBeenCalledWith(
			'https://models.example.com/ollama/api/show',
			expect.objectContaining({
				method: 'POST',
				body: JSON.stringify({ model: 'team/gemma4:latest' }),
				headers: { Authorization: 'Bearer proxy-key', 'Content-Type': 'application/json' },
			}),
		);
	});

	it('fails discovery without starting another metadata batch after the deadline', async () => {
		const deadline = new AbortController();
		const timeout = AbortSignal.timeout;
		const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
			return ms === 30_000 ? deadline.signal : timeout(ms);
		});
		try {
			const names = ['chat-a', 'chat-b', 'chat-c', 'chat-d', 'chat-e'];
			const fetch = vi
				.fn<typeof globalThis.fetch>()
				.mockResolvedValueOnce(json({ models: names.map((name) => ({ name })) }))
				.mockImplementation(async () => {
					deadline.abort();
					return json({ capabilities: ['completion'] });
				});
			await expect(listModelsForProvider('ollama', { apiKey: '', fetch })).rejects.toMatchObject({
				name: 'AbortError',
			});
			expect(fetch).toHaveBeenCalledTimes(5);
		} finally {
			timeoutSpy.mockRestore();
		}
	});

	it('accepts an empty server without an API key', async () => {
		const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(json({ models: [] }));
		expect(await listModelsForProvider('ollama', { apiKey: '', fetch })).toEqual([]);
		expect(fetch).toHaveBeenCalledWith(
			'http://localhost:11434/api/tags',
			expect.objectContaining({ headers: {} }),
		);
	});

	it('keeps installed models when metadata is not found or lacks optional fields', async () => {
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(
				json({ models: [{ name: 'custom:latest' }, { name: 'legacy:latest' }] }),
			)
			.mockResolvedValueOnce(json({ error: 'not supported' }, 404))
			.mockResolvedValueOnce(
				json({ model_info: { 'general.architecture': 'llama', 'llama.context_length': -1 } }),
			);
		expect(await listModelsForProvider('ollama', { apiKey: '', fetch })).toEqual([
			{ id: 'custom:latest', name: 'custom:latest' },
			{ id: 'legacy:latest', name: 'legacy:latest', metadata: {} },
		]);
	});

	it.each([
		[401, UserError],
		[403, UserError],
		[429, 'Failed to list ollama models (status 429)'],
		[503, 'Failed to list ollama models (status 503)'],
	])('fails discovery when a metadata request returns %s', async (status, expected) => {
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(json({ models: [{ name: 'chat:latest' }] }))
			.mockResolvedValueOnce(json({}, status));
		await expect(listModelsForProvider('ollama', { apiKey: '', fetch })).rejects.toThrow(expected);
	});

	it('fails discovery when model capabilities are malformed', async () => {
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(json({ models: [{ name: 'chat:latest' }] }))
			.mockResolvedValueOnce(json({ capabilities: 'tools' }));
		await expect(listModelsForProvider('ollama', { apiKey: '', fetch })).rejects.toThrow();
	});

	it.each([401, 403])('reports rejected credentials (%s)', async (status) => {
		const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(json({}, status));
		await expect(
			listModelsForProvider('ollama', { apiKey: 'invalid', fetch }),
		).rejects.toBeInstanceOf(UserError);
	});

	it.each([{}, { models: null }])('rejects a malformed model list', async (body) => {
		const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(json(body));
		await expect(listModelsForProvider('ollama', { apiKey: '', fetch })).rejects.toThrow();
	});

	it('propagates server failures', async () => {
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockRejectedValue(new Error('connection refused'));
		await expect(listModelsForProvider('ollama', { apiKey: '', fetch })).rejects.toThrow(
			'connection refused',
		);
	});
});
