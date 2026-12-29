import { ServiceUnavailableError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';
import type { Logger } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';

import { AiModelPricesService } from '../ai-model-prices.service';

const fetchMock = vi.hoisted(() => vi.fn());

vi.mock('@/utils/ai-proxy-fetch', () => ({ createAiProxyFetch: () => fetchMock }));

function respondWith(body: unknown) {
	fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => body });
}

// The raw models.dev shape.
const catalog = {
	openai: {
		id: 'openai',
		models: {
			'gpt-4.1': {
				id: 'gpt-4.1',
				family: 'gpt',
				status: 'deprecated',
				cost: { input: 2, output: 8 },
			},
			'gpt-image-2': { id: 'gpt-image-2' },
		},
	},
	moonshotai: {
		id: 'moonshotai',
		models: { 'kimi-k2.6': { id: 'kimi-k2.6', cost: { input: 0.95, output: 4 } } },
	},
	broken: { models: 'not an object' },
};

describe('AiModelPricesService', () => {
	let service: AiModelPricesService;
	let logger: ReturnType<typeof mock<Logger>>;

	beforeEach(() => {
		vi.useRealTimers();
		fetchMock.mockReset();
		logger = mock<Logger>();
		service = new AiModelPricesService(logger, mock<OutboundHttp>());
	});

	it('returns the price of each model, also deprecated ones, and null when it is not known', async () => {
		respondWith(catalog);

		const prices = await service.getPrices(['openai/gpt-4.1', 'openai/gpt-image-2', 'openai/x']);

		expect(prices).toEqual({
			'openai/gpt-4.1': { input: 2, output: 8, family: 'gpt' },
			'openai/gpt-image-2': null,
			'openai/x': null,
		});
	});

	it('keeps only the prices of the compared providers', async () => {
		respondWith(catalog);

		expect(await service.getPrices(['moonshotai/kimi-k2.6'])).toEqual({
			'moonshotai/kimi-k2.6': null,
		});
	});

	it('ignores catalog entries without a usable price', async () => {
		respondWith({
			openai: {
				models: {
					'no-family': { cost: { input: 1, output: 2 } },
					'not-an-object': 'gpt',
					'no-output': { cost: { input: 1 } },
					'not-finite': { cost: { input: 1, output: Infinity } },
				},
			},
		});

		expect(
			await service.getPrices([
				'openai/no-family',
				'openai/not-an-object',
				'openai/no-output',
				'openai/not-finite',
			]),
		).toEqual({
			'openai/no-family': { input: 1, output: 2 },
			'openai/not-an-object': null,
			'openai/no-output': null,
			'openai/not-finite': null,
		});
	});

	it('throws when the catalog is not an object', async () => {
		respondWith(['not', 'a', 'catalog']);

		await expect(service.getPrices(['openai/gpt-4.1'])).rejects.toThrow(ServiceUnavailableError);
	});

	it('fetches the catalog once for many requests', async () => {
		respondWith(catalog);

		await Promise.all([
			service.getPrices(['openai/gpt-4.1']),
			service.getPrices(['openai/gpt-image-2']),
		]);
		await service.getPrices(['openai/gpt-4.1']);

		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('throws when the catalog fails, and waits before it tries again', async () => {
		vi.useFakeTimers();
		fetchMock.mockRejectedValue(new Error('offline'));

		await expect(service.getPrices(['openai/gpt-4.1'])).rejects.toThrow(ServiceUnavailableError);
		await expect(service.getPrices(['openai/gpt-4.1'])).rejects.toThrow(ServiceUnavailableError);
		expect(fetchMock).toHaveBeenCalledTimes(1);

		respondWith(catalog);
		vi.advanceTimersByTime(11 * 60 * 1000);
		expect(await service.getPrices(['openai/gpt-4.1'])).toEqual({
			'openai/gpt-4.1': { input: 2, output: 8, family: 'gpt' },
		});
	});

	it('logs a failure that is not an Error', async () => {
		fetchMock.mockRejectedValue('offline');

		await expect(service.getPrices(['openai/gpt-4.1'])).rejects.toThrow(ServiceUnavailableError);
		expect(logger.debug).toHaveBeenCalledWith('Failed to fetch the model price catalog', {
			error: 'offline',
		});
	});

	it('throws when models.dev responds with an error', async () => {
		fetchMock.mockResolvedValue({ ok: false, status: 503, json: async () => ({}) });

		await expect(service.getPrices(['openai/gpt-4.1'])).rejects.toThrow(ServiceUnavailableError);
	});

	it('keeps the last prices when models.dev returns an empty catalog', async () => {
		vi.useFakeTimers();
		respondWith(catalog);
		await service.getPrices(['openai/gpt-4.1']);

		respondWith({});
		vi.advanceTimersByTime(25 * 60 * 60 * 1000);

		expect(await service.getPrices(['openai/gpt-4.1'])).toEqual({
			'openai/gpt-4.1': { input: 2, output: 8, family: 'gpt' },
		});
	});
});
