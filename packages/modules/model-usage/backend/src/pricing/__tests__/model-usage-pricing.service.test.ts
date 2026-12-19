import { ModelUsagePricing, type BillableCall } from '../model-usage-pricing.service';
import type { ModelsDevPriceSource } from '../models-dev-price-source';
import type { ModelPrices } from '../price-source';

const finishedAt = new Date('2026-12-15T10:00:00.000Z');

const row: BillableCall = {
	provider: 'openai',
	model: 'gpt-4o',
	finishedAt,
	inputTokens: 100,
	outputTokens: 10,
};

function pricingWith(prices: ModelPrices | undefined) {
	const source = { lookup: vi.fn().mockReturnValue(prices), revision: vi.fn() };
	return { source, pricing: new ModelUsagePricing(source as unknown as ModelsDevPriceSource) };
}

describe('ModelUsagePricing', () => {
	it('prices a call from the prices of its model', () => {
		const { source, pricing } = pricingWith({ input: 2, output: 10 });

		expect(pricing.priceRow(row)).toBe(300);
		expect(source.lookup).toHaveBeenCalledWith({
			provider: 'openai',
			model: 'gpt-4o',
			inputTokens: 100,
			finishedAt,
		});
	});

	it('gives NULL when the source has no prices for the model', () => {
		expect(pricingWith(undefined).pricing.priceRow(row)).toBeNull();
	});

	it('gives NULL instead of a cost that is not a number', () => {
		const { pricing } = pricingWith({ input: Number.NaN, output: 10 });

		expect(pricing.priceRow(row)).toBeNull();
	});

	it('starts loading the prices without waiting for them', () => {
		const loadIfDue = vi.fn().mockReturnValue(new Promise(() => {}));
		const source = { lookup: vi.fn(), revision: vi.fn(), loadIfDue };

		new ModelUsagePricing(source as unknown as ModelsDevPriceSource).startLoading();

		expect(loadIfDue).toHaveBeenCalledTimes(1);
	});
});
