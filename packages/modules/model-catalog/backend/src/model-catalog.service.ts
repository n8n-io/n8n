import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { singleFlight } from '@n8n/utils/promise/single-flight';

import type { CatalogV1, ModelV1 } from './catalog-v1.schema';
import { catalogHostId } from './host-aliases';
import { ModelCatalogFetcher } from './model-catalog-fetcher';
import { nextFreshUntil, nextRetryAt } from './refresh-schedule';

/** The published catalog. n8n reads only the v1 contract at this URL. */
const MODEL_CATALOG_URL = 'https://model-catalog.n8n.io';

export interface ModelCatalogSnapshot {
	readonly catalog: CatalogV1;
	readonly revision: string;
	/** When this process loaded this revision. */
	readonly fetchedAt: Date;
}

/**
 * Holds the last good model catalog in memory. Reads never wait on the network: a read of a
 * stale catalog starts a refresh in the background. Before the first good fetch there is no
 * catalog, and callers treat every value as unknown.
 */
@Service()
export class ModelCatalogService {
	private current: ModelCatalogSnapshot | undefined;

	private isEnabled: boolean | undefined;

	private freshUntil = 0;

	private retryAt = 0;

	private failureCount = 0;

	/** A published revision that this client could not use. It is not downloaded again. */
	private rejectedRevision: string | undefined;

	private readonly logger: Logger;

	private readonly refresh = singleFlight(async () => await this.runRefresh());

	constructor(
		logger: Logger,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly fetcher: ModelCatalogFetcher,
	) {
		this.logger = logger.scoped('model-catalog');
	}

	/**
	 * The module only runs on main, so other processes can't check that it is active. The list of
	 * eligible modules comes from the environment and is the same on every process. It does not
	 * change while the process runs, so it is read once.
	 */
	private get enabled(): boolean {
		this.isEnabled ??= this.moduleRegistry.eligibleModules.includes('model-catalog');
		return this.isEnabled;
	}

	/** Starts the first fetch. Does not wait for it. */
	start(): void {
		if (this.enabled) void this.refresh();
	}

	getCatalog(): ModelCatalogSnapshot | undefined {
		if (!this.enabled) return undefined;
		this.refreshIfStale();
		return this.current;
	}

	/** The model on a host, or `undefined` when the catalog does not know it. */
	getModel(hostId: string, modelId: string): ModelV1 | undefined {
		const providers = this.getCatalog()?.catalog.providers;
		const host = catalogHostId(hostId);
		if (!providers || !Object.hasOwn(providers, host)) return undefined;
		const { models } = providers[host];
		return Object.hasOwn(models, modelId) ? models[modelId] : undefined;
	}

	private refreshIfStale(): void {
		const now = Date.now();
		if (now >= this.freshUntil && now >= this.retryAt) void this.refresh();
	}

	private async runRefresh(): Promise<void> {
		try {
			const { parseCatalog, parsePointer } = await import('./catalog-validation.js');
			const pointerText = await this.fetcher.fetchPointer(MODEL_CATALOG_URL);
			if (!pointerText.ok) return this.recordFailure(pointerText.reason);
			const pointer = parsePointer(pointerText.value);
			if (!pointer.ok) return this.recordFailure(pointer.reason);

			const revision = pointer.value;
			if (revision === this.current?.revision) return this.recordSuccess();
			// Wait for a new revision instead of a download of the same bad file on each retry.
			if (revision === this.rejectedRevision) return this.waitForNextRevision();

			const catalogText = await this.fetcher.fetchCatalog(MODEL_CATALOG_URL, revision);
			if (!catalogText.ok) return this.recordFailure(catalogText.reason);
			const catalog = parseCatalog(catalogText.value);
			if (!catalog.ok) {
				// Only a file that breaks the contract is bad for good. Other errors are retried.
				if (catalog.breaksContract) this.rejectedRevision = revision;
				return this.recordFailure(`${catalog.reason} (revision ${revision})`);
			}

			// The pointer names the revision. The catalog's own `revision` field is not compared.
			this.current = { catalog: catalog.value, revision, fetchedAt: new Date() };
			this.logger.info('Loaded the model catalog', { revision });
			this.recordSuccess();
		} catch (error) {
			this.recordFailure('unexpected error', ensureError(error));
		}
	}

	private recordSuccess(): void {
		if (this.failureCount > 0) this.logger.info('The model catalog refresh works again');
		this.failureCount = 0;
		this.retryAt = 0;
		this.freshUntil = nextFreshUntil(Date.now());
	}

	/** The rejection was already logged, so the next failure warns again. */
	private waitForNextRevision(): void {
		this.failureCount = 0;
		this.retryAt = 0;
		this.freshUntil = nextFreshUntil(Date.now());
	}

	private recordFailure(reason: string, error?: Error): void {
		this.failureCount++;
		this.retryAt = nextRetryAt(Date.now(), this.failureCount);
		const message = this.current
			? 'Could not refresh the model catalog. The loaded catalog stays in use'
			: 'Could not load the model catalog. Model data is unknown until a refresh works';
		const meta = { reason, failureCount: this.failureCount, ...(error && { error }) };
		if (error) this.logger.error(message, meta);
		// Warn once for a run of failures, so that a long outage does not fill the log.
		else if (this.failureCount === 1) this.logger.warn(message, meta);
		else this.logger.debug(message, meta);
	}
}
