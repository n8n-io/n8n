import {
	isAiModelPriceProvider,
	type AiGatewayModelPrice,
	type AiGatewayModelPricesResponse,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import { Service } from '@n8n/di';
import { ServiceUnavailableError } from '@n8n/errors';

import { createAiProxyFetch } from '@/utils/ai-proxy-fetch';

const MODELS_DEV_URL = 'https://models.dev/api.json';

const FETCH_TIMEOUT_MS = 30 * 1000;

/**
 * List prices of AI models from the models.dev catalog. The editor uses them to
 * suggest a lower-cost model only when it is really cheaper than the current one.
 *
 * This reads the raw catalog and not the `@n8n/agents` catalog, because that one
 * removes deprecated models, and many workflows still use them.
 *
 * The catalog is large (about 7 MB), so n8n keeps only the prices of the providers
 * in `AI_MODEL_PRICE_PROVIDERS`, and refreshes them once a day.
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

	/**
	 * Returns the price of each model id, or `null` when the catalog has no price for it.
	 * Throws when no catalog is loaded, so that the editor does not keep empty prices.
	 */
	async getPrices(modelIds: string[]): Promise<AiGatewayModelPricesResponse> {
		const prices = await this.getPriceMap();
		if (!prices) throw new ServiceUnavailableError('Model prices are not available');
		return Object.fromEntries(modelIds.map((id) => [id, prices.get(id) ?? null]));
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
			const fetch = createAiProxyFetch(this.outboundHttp);
			const response = await fetch(MODELS_DEV_URL, {
				signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
			});
			if (!response.ok) throw new Error(`models.dev responded with ${response.status}`);
			const prices = toPriceMap(await response.json());
			if (prices.size === 0) throw new Error('models.dev returned no prices');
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

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Keeps the price and family of each model of a compared provider, by `provider/model` id. */
function toPriceMap(catalog: unknown): Map<string, AiGatewayModelPrice> {
	const prices = new Map<string, AiGatewayModelPrice>();
	if (!isRecord(catalog)) return prices;
	for (const [provider, info] of Object.entries(catalog)) {
		if (!isAiModelPriceProvider(provider) || !isRecord(info) || !isRecord(info.models)) continue;
		for (const [model, details] of Object.entries(info.models)) {
			const cost = isRecord(details) ? details.cost : undefined;
			if (!isRecord(cost)) continue;
			const { input, output } = cost;
			if (typeof input !== 'number' || typeof output !== 'number') continue;
			if (!Number.isFinite(input) || !Number.isFinite(output)) continue;
			const family =
				isRecord(details) && typeof details.family === 'string' ? details.family : undefined;
			prices.set(`${provider}/${model}`, { input, output, ...(family && { family }) });
		}
	}
	return prices;
}
