import type { NewModelUsageRow } from '../database/repositories/model-usage.repository';
import type { ModelPrices } from './price-source';

/** The usage of a call that costs money: its tokens and its units. */
export type BillableUsage = Pick<
	NewModelUsageRow,
	| 'inputTokens'
	| 'outputTokens'
	| 'cacheReadTokens'
	| 'cacheWriteTokens'
	| 'cacheWriteLongTtlTokens'
	| 'units'
>;

/**
 * The estimated cost of one call in USD, or `null` when the call used a unit that the prices do
 * not cover. A cost without that unit would be too low, and repricing never reads a call that has
 * a cost: without a cost, the call gets its full cost when a source with that unit price loads.
 * Batch discounts are not priced, because the call does not tell if it ran in a batch.
 */
export function priceUsage(usage: BillableUsage, prices: ModelPrices): number | null {
	const costOfUnits = unitCost(usage.units, prices.units);
	if (costOfUnits === null) return null;

	const inputTokens = usage.inputTokens ?? 0;
	const cacheRead = usage.cacheReadTokens ?? 0;
	const cacheWrite = usage.cacheWriteTokens ?? 0;
	// Long-lifetime writes are part of the cache writes.
	const cacheWriteLongTtl = Math.min(usage.cacheWriteLongTtlTokens ?? 0, cacheWrite);
	// Input tokens include the cached ones, which have their own rates.
	const uncachedInput = Math.max(inputTokens - cacheRead - cacheWrite, 0);

	const cacheReadRate = prices.cacheRead ?? prices.input;
	const cacheWriteRate = prices.cacheWrite ?? prices.input;
	const cacheWriteLongTtlRate = prices.cacheWriteLongTtl ?? cacheWriteRate;

	const tokenCost =
		uncachedInput * prices.input +
		cacheRead * cacheReadRate +
		(cacheWrite - cacheWriteLongTtl) * cacheWriteRate +
		cacheWriteLongTtl * cacheWriteLongTtlRate +
		(usage.outputTokens ?? 0) * prices.output;

	return tokenCost + costOfUnits;
}

/** The cost of the units of a call, or `null` when one of them has no price. */
function unitCost(units: BillableUsage['units'], unitPrices: ModelPrices['units']): number | null {
	if (!units) return 0;

	const prices: Record<string, number | undefined> = unitPrices ?? {};
	let cost = 0;
	for (const [unit, quantity] of Object.entries(units)) {
		if (quantity === 0) continue;
		// Only own keys: an inherited key such as `constructor` is not a price.
		const price = Object.hasOwn(prices, unit) ? prices[unit] : undefined;
		if (price === undefined) return null;
		cost += quantity * price;
	}
	return cost;
}
