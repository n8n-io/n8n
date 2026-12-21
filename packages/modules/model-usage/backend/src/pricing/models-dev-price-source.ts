import type { ModelCost, ProviderCatalog } from '@n8n/agents/catalog';
import { Logger } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import { createHash } from 'node:crypto';

import type { ModelPrices, PriceLookup, PriceSource } from './price-source';

const RELOAD_INTERVAL_MS = Time.days.toMilliseconds;
const RETRY_INTERVAL_MS = Time.hours.toMilliseconds;
const LOAD_TIMEOUT_MS = 30 * Time.seconds.toMilliseconds;

/** models.dev lists each price in USD for one million tokens. */
const TOKENS_PER_LISTED_PRICE = 1_000_000;
/** The cache write premium over the input price, for the 5-minute lifetime. */
const CACHE_WRITE_PREMIUM = 1.25;
/** A cache write with the 1-hour lifetime costs 2 times the input: 1.6 times the 5-minute rate. */
const LONG_TTL_CACHE_WRITE_FACTOR = 1.6;

/** The price of an Ollama model depends on the server that runs it. */
const UNPRICED_PROVIDERS = new Set(['ollama']);

/**
 * Dated model names, such as `gpt-4o-2024-08-06`, `claude-haiku-4-5-20251001` or
 * `claude-opus-4@20250514`. A dated model that models.dev does not list gets the price of the
 * model without the date. For an old snapshot that price can be wrong: `gpt-4o-2024-05-13` cost
 * more than `gpt-4o`.
 */
const DATE_SUFFIX = /(?:-\d{4}-\d{2}-\d{2}|-\d{8}|@\d{8})$/;

/** Bedrock inference profiles, such as `us.anthropic.claude-sonnet-4-5-20250929-v1:0`. */
const BEDROCK_REGION_PREFIX = /^(?:us|us-gov|eu|apac|au|ca|global|in|jp)\./;

/** The prices of each model of each provider (host ID). */
type PriceTable = Map<string, Map<string, ModelPrices>>;

/**
 * Prices from models.dev, which agents also use for the cost of their calls. It is the price
 * source until the n8n model catalog replaces it. models.dev has no long-context prices and no
 * unit prices.
 *
 * It loads in the background, at the first lookup and then once a day. A failed load, or a
 * response without prices, keeps the last good prices and tries again an hour later.
 */
@Service()
export class ModelsDevPriceSource implements PriceSource {
	private table: PriceTable | undefined;

	private fingerprint: string | undefined;

	private nextLoadAt = 0;

	private loading: Promise<void> | undefined;

	/** Logs a failed load only once, so an instance without internet access logs no more. */
	private loadFailing = false;

	constructor(
		private readonly logger: Logger,
		private readonly outboundHttp: OutboundHttp,
	) {
		this.logger = this.logger.scoped('model-usage');
	}

	lookup({ provider, model }: PriceLookup): ModelPrices | undefined {
		this.startLoadIfDue();

		if (UNPRICED_PROVIDERS.has(provider)) return undefined;
		const models = this.table?.get(provider);
		if (!models) return undefined;

		for (const id of candidateIds(provider, model)) {
			const prices = models.get(id);
			if (prices) return prices;
		}
		return undefined;
	}

	revision(): string | undefined {
		this.startLoadIfDue();

		return this.fingerprint;
	}

	/** Starts a load when it is due, and waits for the load that runs. It never throws. */
	async loadIfDue(): Promise<void> {
		this.startLoadIfDue();
		await this.loading;
	}

	/**
	 * Starts a load when it is due, without waiting. It is synchronous, so a lookup creates no
	 * promise.
	 */
	private startLoadIfDue() {
		if (this.loading || Date.now() < this.nextLoadAt) return;
		this.loading = this.load().finally(() => {
			this.loading = undefined;
		});
	}

	private async load() {
		try {
			const { fetchProviderCatalog } = await import('@n8n/agents/catalog');
			const catalog = await fetchProviderCatalog({
				fetch: this.outboundHttp.transport({ proxy: 'env' }).asCustomFetch(),
				signal: AbortSignal.timeout(LOAD_TIMEOUT_MS),
			});

			const table = toPriceTable(catalog);
			// A response without prices, such as after a change of its format, must not remove
			// the last good prices.
			if (table.size === 0) throw new Error('The response of models.dev has no model prices');

			this.table = table;
			this.fingerprint = fingerprintOf(this.table);
			this.nextLoadAt = Date.now() + RELOAD_INTERVAL_MS;
			this.loadFailing = false;
		} catch (error) {
			this.nextLoadAt = Date.now() + RETRY_INTERVAL_MS;
			if (!this.loadFailing) {
				const effect = this.table
					? 'The prices from the last load stay in use'
					: 'Model calls are stored without a cost until a load works';
				this.logger.warn(`Could not load model prices from models.dev. ${effect}`, { error });
			}
			this.loadFailing = true;
		}
	}
}

/**
 * The model IDs to try, in order. `fetchProviderCatalog` already renames the providers to the
 * host IDs of the records.
 */
function candidateIds(provider: string, model: string): string[] {
	const ids = [model];
	if (provider === 'aws-bedrock') ids.push(model.replace(BEDROCK_REGION_PREFIX, ''));
	return [...ids, ...ids.map((id) => id.replace(DATE_SUFFIX, ''))];
}

function toPriceTable(catalog: ProviderCatalog): PriceTable {
	const table: PriceTable = new Map();
	for (const [providerId, provider] of Object.entries(catalog)) {
		const models = new Map<string, ModelPrices>();
		// A deprecated model still runs until the provider shuts it down, so its calls still cost
		// money. A live model with the same ID wins.
		for (const [modelId, model] of Object.entries(provider.deprecatedModels ?? {})) {
			if (model.cost && isUsableCost(model.cost)) {
				models.set(modelId, toPricesPerToken(model.cost));
			}
		}
		for (const [modelId, model] of Object.entries(provider.models)) {
			if (model.cost && isUsableCost(model.cost)) {
				models.set(modelId, toPricesPerToken(model.cost));
			}
		}
		if (models.size > 0) table.set(providerId, models);
	}
	return table;
}

/** A negative price is an error in the data, so the model stays without a price. */
function isUsableCost({ input, output, cacheRead = 0, cacheWrite = 0 }: ModelCost): boolean {
	return [input, output, cacheRead, cacheWrite].every(
		(price) => Number.isFinite(price) && price >= 0,
	);
}

/**
 * models.dev lists the cache write with the 5-minute lifetime, which Anthropic bills at 1.25 times
 * the input. A write with the 1-hour lifetime costs 2 times the input, so 1.6 times that rate. A
 * model without a write price pays the same premiums. The agents runtime has the same rules
 * (`computeCost` in `@n8n/agents`), so both give a call the same cost. Only Anthropic models report
 * cache writes.
 */
function toPricesPerToken(cost: ModelCost): ModelPrices {
	const cacheWrite = cost.cacheWrite ?? cost.input * CACHE_WRITE_PREMIUM;
	return {
		input: cost.input / TOKENS_PER_LISTED_PRICE,
		output: cost.output / TOKENS_PER_LISTED_PRICE,
		...(cost.cacheRead !== undefined && { cacheRead: cost.cacheRead / TOKENS_PER_LISTED_PRICE }),
		cacheWrite: cacheWrite / TOKENS_PER_LISTED_PRICE,
		cacheWriteLongTtl: (cacheWrite * LONG_TTL_CACHE_WRITE_FACTOR) / TOKENS_PER_LISTED_PRICE,
	};
}

/**
 * The same priced models give the same fingerprint, in any order. The prices are left out: a
 * stored cost never changes, so only a model that gets a price can price stored calls again.
 */
function fingerprintOf(table: PriceTable): string {
	const hash = createHash('sha256');
	for (const [provider, models] of [...table].sort(byKey)) {
		for (const model of [...models.keys()].sort()) {
			hash.update(JSON.stringify([provider, model]));
		}
	}
	return hash.digest('hex');
}

function byKey([a]: [string, unknown], [b]: [string, unknown]): number {
	return a < b ? -1 : a > b ? 1 : 0;
}
