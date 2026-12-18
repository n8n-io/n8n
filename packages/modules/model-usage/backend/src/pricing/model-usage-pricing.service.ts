import { Service } from '@n8n/di';

import type { NewModelUsageRow } from '../database/repositories/model-usage.repository';
import { ModelsDevPriceSource } from './models-dev-price-source';
import type { PriceSource } from './price-source';
import { type BillableUsage, priceUsage } from './price-usage';

/** The columns of a call that its price depends on. */
export type BillableCall = BillableUsage &
	Pick<NewModelUsageRow, 'provider' | 'model' | 'finishedAt'>;

/** Prices model calls from the price source of the instance. */
@Service()
export class ModelUsagePricing {
	constructor(private readonly modelsDev: ModelsDevPriceSource) {}

	/**
	 * The estimated cost of a call in USD, from the prices that are loaded now. `null` when the
	 * source has no prices for its model, or for a unit that the call used, yet: repricing gives
	 * it a cost after the prices change.
	 * A call paid with Gateway credits gets the same price as other calls.
	 */
	priceRow(row: BillableCall): number | null {
		const prices = this.choosePriceSource().lookup({
			provider: row.provider,
			model: row.model,
			inputTokens: row.inputTokens ?? 0,
			finishedAt: row.finishedAt,
		});
		if (!prices) return null;

		const cost = priceUsage(row, prices);
		return cost !== null && Number.isFinite(cost) ? cost : null;
	}

	/**
	 * Starts loading the prices without waiting. Else the first lookup starts the load, and the
	 * calls before the load ends are stored without a cost until the next repricing.
	 */
	startLoading(): void {
		void this.modelsDev.loadIfDue();
	}

	/** The revision of the loaded prices. It changes when prices that are different load. */
	revision(): string | undefined {
		return this.choosePriceSource().revision();
	}

	/** The one place that chooses the price source. Today it is always models.dev. */
	private choosePriceSource(): PriceSource {
		return this.modelsDev;
	}
}
