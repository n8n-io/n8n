import type { Mock } from 'vitest';

import type {
	ModelUsageRepository,
	UnpricedRow,
} from '../../database/repositories/model-usage.repository';
import type { ModelUsagePricing } from '../model-usage-pricing.service';
import { ModelUsageRepricer, REPRICE_PAGE_SIZE } from '../model-usage-repricer.service';

const since = new Date('2026-11-15T00:00:00.000Z');

function unpriced(callId: string, model = 'gpt-4o'): UnpricedRow {
	return {
		callId,
		provider: 'openai',
		model,
		finishedAt: new Date('2026-12-15T10:00:00.000Z'),
		inputTokens: 10,
		outputTokens: 5,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		cacheWriteLongTtlTokens: 0,
		units: null,
	};
}

/** Call IDs `call-0000`, `call-0001`, ...: in call ID order. */
function page(start: number, size: number, model?: string) {
	return Array.from({ length: size }, (_, i) =>
		unpriced(`call-${String(start + i).padStart(4, '0')}`, model),
	);
}

describe('ModelUsageRepricer', () => {
	let repository: {
		findUnpriced: Mock<ModelUsageRepository['findUnpriced']>;
		setMissingPrices: Mock<ModelUsageRepository['setMissingPrices']>;
	};
	let pricing: { priceRow: Mock<ModelUsagePricing['priceRow']> };
	let repricer: ModelUsageRepricer;

	beforeEach(() => {
		repository = {
			findUnpriced: vi.fn().mockResolvedValue([]),
			setMissingPrices: vi.fn(async (prices) => prices.length),
		};
		pricing = { priceRow: vi.fn((row) => (row.model === 'gpt-4o' ? 0.5 : null)) };
		repricer = new ModelUsageRepricer(
			repository as unknown as ModelUsageRepository,
			pricing as unknown as ModelUsagePricing,
		);
	});

	it('stores the cost of each call that has prices now, and skips the others', async () => {
		repository.findUnpriced.mockResolvedValueOnce([
			unpriced('a'),
			unpriced('b', 'unknown-model'),
			unpriced('c'),
		]);

		const result = await repricer.reprice({ since });

		expect(repository.findUnpriced).toHaveBeenCalledExactlyOnceWith(
			since,
			REPRICE_PAGE_SIZE,
			undefined,
			{},
		);
		expect(repository.setMissingPrices).toHaveBeenCalledExactlyOnceWith(
			[
				{ callId: 'a', estimatedCostUsd: 0.5 },
				{ callId: 'c', estimatedCostUsd: 0.5 },
			],
			{},
		);
		expect(result).toEqual({ priced: 2, complete: true, lastCallId: undefined });
	});

	it('reads the next page after the last call ID of a full page, until a page is not full', async () => {
		repository.findUnpriced
			.mockResolvedValueOnce(page(0, REPRICE_PAGE_SIZE, 'unknown-model'))
			.mockResolvedValueOnce(page(REPRICE_PAGE_SIZE, 3));

		const result = await repricer.reprice({ since });

		expect(repository.findUnpriced.mock.calls.map(([, , afterCallId]) => afterCallId)).toEqual([
			undefined,
			'call-0999',
		]);
		expect(result).toEqual({ priced: 3, complete: true, lastCallId: undefined });
	});

	it('stops between pages when the signal aborts, and tells that it did not read all calls', async () => {
		const abort = new AbortController();
		repository.findUnpriced.mockImplementation(async () => {
			abort.abort();
			return page(0, REPRICE_PAGE_SIZE);
		});

		const result = await repricer.reprice({ since, signal: abort.signal });

		expect(repository.findUnpriced).toHaveBeenCalledTimes(1);
		expect(result).toEqual({ priced: REPRICE_PAGE_SIZE, complete: false, lastCallId: 'call-0999' });
	});

	it('reports the last call ID of each full page as it goes', async () => {
		repository.findUnpriced
			.mockResolvedValueOnce(page(0, REPRICE_PAGE_SIZE))
			.mockResolvedValueOnce(page(REPRICE_PAGE_SIZE, REPRICE_PAGE_SIZE))
			.mockRejectedValueOnce(new Error('database down'));
		const onPage = vi.fn();

		await expect(repricer.reprice({ since, onPage })).rejects.toThrow('database down');

		expect(onPage.mock.calls).toEqual([['call-0999'], ['call-1999']]);
	});

	it('starts after the given call ID, to continue a run that stopped', async () => {
		await repricer.reprice({ since, afterCallId: 'call-0999' });

		expect(repository.findUnpriced).toHaveBeenCalledExactlyOnceWith(
			since,
			REPRICE_PAGE_SIZE,
			'call-0999',
			{},
		);
	});
});
