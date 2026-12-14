import type { AiGatewayModelPrice, AiGatewayModelPricesResponse } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import { Service } from '@n8n/di';

import { createAiProxyFetch } from '@/utils/ai-proxy-fetch';

/**
 * List prices of AI models from the models.dev catalog. The editor uses them to
 * suggest a lower-cost model only when it is really cheaper than the current one.
 *
 * The catalog is large, so n8n keeps only the prices and refreshes them once a day.
 */
@Service()
export class AiModelPricesService {
	private static readonly TTL_MS = 24 * 60 * 60 * 1000; // 1 day

	private static readonly FAILURE_TTL_MS = 10 * 60 * 1000; // 10 minutes

	private prices: Map<string, AiGatewayModelPrice> | null = null;

	private fetchedAt = 0;

	private failedAt = 0;

	private pending: Promise<Map<string, AiGatewayModelPrice> | null> | null = null;

	constructor(
		private readonly logger: Logger,
		private readonly outboundHttp: OutboundHttp,
	) {}

	/** Returns the price of each model id, or `null` when the price is not known. */
	async getPrices(modelIds: string[]): Promise<AiGatewayModelPricesResponse> {
		const prices = await this.getPriceMap();
		return Object.fromEntries(modelIds.map((id) => [id, prices?.get(id) ?? null]));
	}

	private async getPriceMap(): Promise<Map<string, AiGatewayModelPrice> | null> {
		const now = Date.now();
		if (this.prices && now - this.fetchedAt < AiModelPricesService.TTL_MS) return this.prices;
		if (now - this.failedAt < AiModelPricesService.FAILURE_TTL_MS) return this.prices;

		this.pending ??= this.fetchPriceMap().finally(() => {
			this.pending = null;
		});
		return await this.pending;
	}

	private async fetchPriceMap(): Promise<Map<string, AiGatewayModelPrice> | null> {
		try {
			const { fetchProviderCatalog } = await import('@n8n/agents');
			const catalog = await fetchProviderCatalog({ fetch: createAiProxyFetch(this.outboundHttp) });
			const prices = new Map<string, AiGatewayModelPrice>();
			for (const [provider, info] of Object.entries(catalog)) {
				for (const [model, details] of Object.entries(info.models)) {
					const cost = details.cost;
					if (cost && Number.isFinite(cost.input) && Number.isFinite(cost.output)) {
						prices.set(`${provider}/${model}`, { input: cost.input, output: cost.output });
					}
				}
			}
			this.prices = prices;
			this.fetchedAt = Date.now();
			this.failedAt = 0;
			return prices;
		} catch (error) {
			this.failedAt = Date.now();
			this.logger.debug('Failed to fetch the model price catalog', {
				error: error instanceof Error ? error.message : String(error),
			});
			// Keep the last prices that loaded, if there are any.
			return this.prices;
		}
	}
}
