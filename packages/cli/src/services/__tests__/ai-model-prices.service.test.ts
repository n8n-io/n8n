import { mock } from 'vitest-mock-extended';
import type { Logger } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';

import { AiModelPricesService } from '../ai-model-prices.service';

const fetchProviderCatalog = vi.hoisted(() => vi.fn());

vi.mock('@n8n/agents', () => ({ fetchProviderCatalog }));

vi.mock('@/utils/ai-proxy-fetch', () => ({ createAiProxyFetch: () => vi.fn() }));

const catalog = {
	openai: {
		id: 'openai',
		name: 'OpenAI',
		models: {
			'gpt-4.1': { id: 'gpt-4.1', name: 'GPT-4.1', cost: { input: 2, output: 8 } },
			'gpt-image-2': { id: 'gpt-image-2', name: 'GPT Image 2' },
		},
	},
	moonshotai: {
		id: 'moonshotai',
		name: 'Moonshot AI',
		models: {
			'kimi-k2.6': { id: 'kimi-k2.6', name: 'Kimi K2.6', cost: { input: 0.95, output: 4 } },
		},
	},
};

describe('AiModelPricesService', () => {
	let service: AiModelPricesService;

	beforeEach(() => {
		vi.useRealTimers();
		fetchProviderCatalog.mockReset();
		service = new AiModelPricesService(mock<Logger>(), mock<OutboundHttp>());
	});

	it('returns the price of each model, and null when it is not known', async () => {
		fetchProviderCatalog.mockResolvedValue(catalog);

		const prices = await service.getPrices(['openai/gpt-4.1', 'openai/gpt-image-2', 'acme/x']);

		expect(prices).toEqual({
			'openai/gpt-4.1': { input: 2, output: 8 },
			'openai/gpt-image-2': null,
			'acme/x': null,
		});
	});

	it('fetches the catalog once for many requests', async () => {
		fetchProviderCatalog.mockResolvedValue(catalog);

		await Promise.all([
			service.getPrices(['openai/gpt-4.1']),
			service.getPrices(['moonshotai/kimi-k2.6']),
		]);
		await service.getPrices(['openai/gpt-4.1']);

		expect(fetchProviderCatalog).toHaveBeenCalledTimes(1);
	});

	it('returns no prices when the catalog fails, and waits before it tries again', async () => {
		vi.useFakeTimers();
		fetchProviderCatalog.mockRejectedValue(new Error('offline'));

		expect(await service.getPrices(['openai/gpt-4.1'])).toEqual({ 'openai/gpt-4.1': null });
		await service.getPrices(['openai/gpt-4.1']);
		expect(fetchProviderCatalog).toHaveBeenCalledTimes(1);

		fetchProviderCatalog.mockResolvedValue(catalog);
		vi.advanceTimersByTime(11 * 60 * 1000);
		expect(await service.getPrices(['openai/gpt-4.1'])).toEqual({
			'openai/gpt-4.1': { input: 2, output: 8 },
		});
	});
});
