import type { ModelUsageUnit } from '@n8n/ai-utilities/model-usage';

/**
 * The prices of one model, in USD for each token, and in USD for each unit of the usage that
 * is not tokens. A cache rate that is not set falls back to the input rate.
 */
export interface ModelPrices {
	input: number;
	output: number;
	cacheRead?: number;
	cacheWrite?: number;
	/** Cache writes with the long (1 hour) lifetime. Falls back to `cacheWrite`. */
	cacheWriteLongTtl?: number;
	units?: Partial<Record<ModelUsageUnit, number>>;
}

/** The call to price. A source can use the input tokens and the date to select a price tier. */
export interface PriceLookup {
	provider: string;
	model: string;
	inputTokens: number;
	finishedAt: Date;
}

/** Gives the prices of model calls. A source loads its prices in the background. */
export interface PriceSource {
	/**
	 * The prices for one call, from the prices that are loaded now. It never waits for a load.
	 * Returns `undefined` when no prices are loaded or the source does not know the model.
	 */
	lookup(call: PriceLookup): ModelPrices | undefined;

	/**
	 * Changes only when the loaded prices can price calls that the earlier prices could not, such
	 * as a model that gets a price. A new revision starts repricing of the calls without a price.
	 * Returns `undefined` when no prices are loaded.
	 */
	revision(): string | undefined;
}
