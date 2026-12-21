import type { PriceLookup, PriceSource } from '../price-source';

export interface PriceSourceFixture {
	/** A source that has not loaded prices yet. */
	empty: () => PriceSource;
	/** A source that has loaded prices that include `knownCall` and not `unknownCall`. */
	loaded: () => Promise<PriceSource>;
	knownCall: PriceLookup;
	unknownCall: PriceLookup;
}

/** The behavior that the pricing and the repricing expect from each price source. */
export function describePriceSourceContract(name: string, fixture: PriceSourceFixture) {
	describe(`${name} (price source contract)`, () => {
		it('gives no prices and no revision before prices load', () => {
			const source = fixture.empty();

			expect(source.lookup(fixture.knownCall)).toBeUndefined();
			expect(source.revision()).toBeUndefined();
		});

		it('gives prices in USD for each token for a known model', async () => {
			const prices = (await fixture.loaded()).lookup(fixture.knownCall);

			expect(prices?.input).toBeGreaterThanOrEqual(0);
			expect(prices?.input).toBeLessThan(0.01);
			expect(prices?.output).toBeGreaterThanOrEqual(0);
			expect(prices?.output).toBeLessThan(0.01);
		});

		it('gives no prices for an unknown model', async () => {
			expect((await fixture.loaded()).lookup(fixture.unknownCall)).toBeUndefined();
		});

		it('keeps its revision while the prices stay the same', async () => {
			const source = await fixture.loaded();
			const revision = source.revision();

			source.lookup(fixture.knownCall);

			expect(revision).toEqual(expect.any(String));
			expect(source.revision()).toBe(revision);
		});
	});
}
