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

import { ModelUsageRepository } from './database/repositories/model-usage.repository';
import { ModelUsageConfig } from './model-usage.config';

export const PRUNE_BATCH_SIZE = 1000;

/** Deletes the recorded model calls that are older than the retention, in batches. */
@SystemTask()
export class ModelUsagePruningTask implements SystemTask {
	readonly name = 'model-usage-pruning';

	// Hourly, not daily: the table has a row for each call, so a daily run would delete a whole
	// day of rows at once.
	readonly schedule: SystemTaskSchedule = intervalFromSeconds(Time.hours.toSeconds);

	readonly target = clusterTarget({
		scheduler: {
			retryOnFailure: true,
			// The run stops between batches when it is aborted, so it must outlast one batch: a
			// select and a delete, each limited by the statement timeout.
			timeoutSeconds: timeoutAfterLimit(
				2 * statementTimeoutSeconds(this.databaseConfig),
				5 * Time.minutes.toSeconds,
			),
		},
		// oxlint-disable-next-line typescript/no-deprecated -- Keep timer scheduling while the durable scheduler is disabled.
		leaderTimer: {
			// A main that restarts more often than once an hour must prune too.
			runOnTakeover: true,
		},
	});

	constructor(
		private readonly config: ModelUsageConfig,
		private readonly databaseConfig: DatabaseConfig,
		private readonly repository: ModelUsageRepository,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('model-usage');
	}

	async run(signal: AbortSignal): Promise<void> {
		const cutoff = new Date(Date.now() - this.config.retentionDays * Time.days.toMilliseconds);
		let deleted = 0;

		while (!signal.aborted) {
			const batch = await this.repository.deleteFinishedBefore(cutoff, PRUNE_BATCH_SIZE, {});
			deleted += batch;
			if (batch < PRUNE_BATCH_SIZE) break;
		}

		if (deleted > 0) {
			this.logger.debug('Pruned model usage rows older than the retention', {
				deleted,
				cutoff: cutoff.toISOString(),
			});
		}
	}
}
