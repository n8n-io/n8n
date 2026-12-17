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
	 * call ID order. It stops between pages when `signal` aborts. Returns how many calls it priced,
	 * and whether it read all of them.
	 */
	async reprice({ since, signal }: { since: Date; signal?: AbortSignal }) {
		let priced = 0;
		let afterCallId: string | undefined;

		while (!signal?.aborted) {
			const page = await this.repository.findUnpriced(since, REPRICE_PAGE_SIZE, afterCallId, {});
			const prices = page.flatMap((row): CallPrice[] => {
				const estimatedCostUsd = this.pricing.priceRow(row);
				return estimatedCostUsd === null ? [] : [{ callId: row.callId, estimatedCostUsd }];
			});
			priced += await this.repository.setMissingPrices(prices, {});

			if (page.length < REPRICE_PAGE_SIZE) return { priced, complete: true };
			// Calls that stay without a price are behind the cursor, so a page never repeats.
			afterCallId = page[page.length - 1].callId;
		}
		return { priced, complete: false };
	}
}
