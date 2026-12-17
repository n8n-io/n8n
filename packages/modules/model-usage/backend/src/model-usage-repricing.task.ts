import { Logger } from '@n8n/backend-common';
import { DatabaseConfig, statementTimeoutSeconds } from '@n8n/config';
import { Time } from '@n8n/constants';
import {
	clusterTarget,
	intervalFromSeconds,
	SystemTask,
	type SystemTaskSchedule,
	timeoutAfterLimit,
} from '@n8n/decorators';

import { ModelUsageConfig } from './model-usage.config';
import { ModelUsagePricing } from './pricing/model-usage-pricing.service';
import { ModelUsageRepricer } from './pricing/model-usage-repricer.service';

/**
 * A call can be written up to this long after it finished: the collector writes in batches and
 * waits after a database error.
 */
const LATE_WRITE_MARGIN_MS = Time.hours.toMilliseconds;

/**
 * Prices the calls without a price. A call has no price when the process that stored it had no
 * prices loaded yet, or when the source does not know its model. One run covers the rows of all
 * processes, so it runs once for the cluster.
 */
@SystemTask()
export class ModelUsageRepricingTask implements SystemTask {
	readonly name = 'model-usage-repricing';

	readonly schedule: SystemTaskSchedule = intervalFromSeconds(15 * Time.minutes.toSeconds);

	readonly target = clusterTarget({
		scheduler: {
			retryOnFailure: true,
			// The run stops between pages when it is aborted, so it must outlast one page: a
			// select and an update, each limited by the statement timeout.
			timeoutSeconds: timeoutAfterLimit(
				2 * statementTimeoutSeconds(this.databaseConfig),
				5 * Time.minutes.toSeconds,
			),
		},
	});

	/** The last run that read all calls in its range. */
	private lastCompleteRun: { revision: string; startedAt: number } | undefined;

	constructor(
		private readonly config: ModelUsageConfig,
		private readonly databaseConfig: DatabaseConfig,
		private readonly pricing: ModelUsagePricing,
		private readonly repricer: ModelUsageRepricer,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('model-usage');
	}

	async run(signal: AbortSignal): Promise<void> {
		const revision = this.pricing.revision();
		if (revision === undefined) return;

		const startedAt = Date.now();
		const since = new Date(this.rangeStart(revision, startedAt));
		const { priced, complete } = await this.repricer.reprice({ since, signal });
		// A run that stopped early, or failed, leaves the range of the next run as it is.
		if (complete) this.lastCompleteRun = { revision, startedAt };

		if (priced > 0) {
			this.logger.debug('Priced model usage rows that had no price', { priced, revision });
		}
	}

	/**
	 * New prices can price every call within the retention period. With the same prices, only the
	 * calls stored since the last complete run can get a price: those of another process that had
	 * no prices loaded yet. So the calls of unknown models are not read again and again.
	 */
	private rangeStart(revision: string, now: number): number {
		const retentionStart = now - this.config.retentionDays * Time.days.toMilliseconds;
		if (this.lastCompleteRun?.revision !== revision) return retentionStart;
		return Math.max(retentionStart, this.lastCompleteRun.startedAt - LATE_WRITE_MARGIN_MS);
	}
}
