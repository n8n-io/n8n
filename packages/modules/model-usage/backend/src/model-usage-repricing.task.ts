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
 * Prices the calls without a price within the retention period, once for each revision of the
 * prices. A call has no price when no prices were loaded yet or the source did not know its
 * model. One run covers the rows of all processes, so it runs once for the cluster.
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

	/**
	 * The revision of the last run that read all calls. The calls of unknown models are not read
	 * again until the prices change.
	 */
	private repricedRevision: string | undefined;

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
		if (revision === undefined || revision === this.repricedRevision) return;

		const since = new Date(Date.now() - this.config.retentionDays * Time.days.toMilliseconds);
		const { priced, complete } = await this.repricer.reprice({ since, signal });
		// A run that stopped early, or failed, runs again at the next occurrence.
		if (complete) this.repricedRevision = revision;

		if (priced > 0) {
			this.logger.debug('Priced model usage rows that had no price', { priced, revision });
		}
	}
}
