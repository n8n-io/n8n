import type { ModelPrices } from '../price-source';
import { type BillableUsage, priceUsage } from '../price-usage';

const prices: ModelPrices = { input: 2, output: 10 };

function usage(overrides: Partial<BillableUsage> = {}): BillableUsage {
	return { inputTokens: 0, outputTokens: 0, ...overrides };
}

describe('priceUsage', () => {
	it('prices input and output tokens', () => {
		expect(priceUsage(usage({ inputTokens: 100, outputTokens: 20 }), prices)).toBe(400);
	});

	it('prices cache reads and writes at their own rates and the rest of the input at the input rate', () => {
		const cost = priceUsage(
			usage({ inputTokens: 100, cacheReadTokens: 30, cacheWriteTokens: 20, outputTokens: 1 }),
			{ ...prices, cacheRead: 0.5, cacheWrite: 3 },
		);

		// 50 uncached * 2 + 30 * 0.5 + 20 * 3 + 1 * 10
		expect(cost).toBe(185);
	});

	it('prices cache reads and writes at the input rate when the source has no cache rates', () => {
		const cost = priceUsage(
			usage({ inputTokens: 100, cacheReadTokens: 30, cacheWriteTokens: 20 }),
			prices,
		);

		expect(cost).toBe(200);
	});

	it('prices long-lifetime cache writes at their own rate, as a part of the cache writes', () => {
		const cost = priceUsage(
			usage({ inputTokens: 100, cacheWriteTokens: 100, cacheWriteLongTtlTokens: 40 }),
			{ ...prices, cacheWrite: 3, cacheWriteLongTtl: 4 },
		);

		// 60 * 3 + 40 * 4
		expect(cost).toBe(340);
	});

	it('prices long-lifetime cache writes at the cache write rate when the source has no long rate', () => {
		const cost = priceUsage(
			usage({ inputTokens: 100, cacheWriteTokens: 100, cacheWriteLongTtlTokens: 40 }),
			{ ...prices, cacheWrite: 3 },
		);

		expect(cost).toBe(300);
	});

	it('never gives a negative input cost when the cached tokens are more than the input tokens', () => {
		const cost = priceUsage(usage({ inputTokens: 10, cacheReadTokens: 30 }), {
			...prices,
			cacheRead: 1,
		});

		expect(cost).toBe(30);
	});

	it('adds the cost of each unit to the cost of the tokens', () => {
		const cost = priceUsage(usage({ outputTokens: 1, units: { webSearchCall: 2 } }), {
			...prices,
			units: { webSearchCall: 0.01 },
		});

		expect(cost).toBe(10.02);
	});

	it('gives no cost when the call used a unit that has no price', () => {
		const cost = priceUsage(
			usage({ outputTokens: 1, units: { webSearchCall: 2, codeExecutionCall: 5 } }),
			{
				...prices,
				units: { webSearchCall: 0.01 },
			},
		);

		expect(cost).toBeNull();
	});

	it('gives no cost when the call used a unit and the source has no unit prices', () => {
		expect(priceUsage(usage({ outputTokens: 1, units: { webSearchCall: 2 } }), prices)).toBeNull();
	});

	it('ignores a unit that the call used 0 times', () => {
		expect(priceUsage(usage({ outputTokens: 1, units: { webSearchCall: 0 } }), prices)).toBe(10);
	});

	it('never takes an inherited key, such as constructor, as a unit price', () => {
		expect(priceUsage(usage({ outputTokens: 1, units: { constructor: 2 } }), prices)).toBeNull();
	});

	it('gives 0 for a call without usage', () => {
		expect(priceUsage(usage(), prices)).toBe(0);
	});
});
