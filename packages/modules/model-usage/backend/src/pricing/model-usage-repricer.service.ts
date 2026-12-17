import { Service } from '@n8n/di';

import {
	type CallPrice,
	ModelUsageRepository,
} from '../database/repositories/model-usage.repository';
import { ModelUsagePricing } from './model-usage-pricing.service';

export const REPRICE_PAGE_SIZE = 1000;

/** Gives a cost to the stored calls that have no price, from the prices that are loaded now. */
@Service()
export class ModelUsageRepricer {
	constructor(
		private readonly repository: ModelUsageRepository,
		private readonly pricing: ModelUsagePricing,
	) {}

	/**
	 * Prices the calls without a price that finished at or after `since`, one page at a time in
	 * call ID order, after `afterCallId` when it is set. It stops between pages when `signal`
	 * aborts. Returns how many calls it priced, whether it read all of them, and the last call ID
	 * that it read, to continue a run that stopped.
	 */
	async reprice({
		since,
		afterCallId,
		signal,
	}: { since: Date; afterCallId?: string; signal?: AbortSignal }) {
		let priced = 0;
		let lastCallId = afterCallId;

		while (!signal?.aborted) {
			const page = await this.repository.findUnpriced(since, REPRICE_PAGE_SIZE, lastCallId, {});
			const prices = page.flatMap((row): CallPrice[] => {
				const estimatedCostUsd = this.pricing.priceRow(row);
				return estimatedCostUsd === null ? [] : [{ callId: row.callId, estimatedCostUsd }];
			});
			priced += await this.repository.setMissingPrices(prices, {});

			if (page.length < REPRICE_PAGE_SIZE) return { priced, complete: true, lastCallId: undefined };
			// Calls that stay without a price are behind the cursor, so a page never repeats.
			lastCallId = page[page.length - 1].callId;
		}
		return { priced, complete: false, lastCallId };
	}
}
