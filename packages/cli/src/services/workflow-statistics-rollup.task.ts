import { SchedulerConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { clusterTarget, intervalFromSeconds, SystemTask } from '@n8n/decorators';
import type { SystemTaskSchedule } from '@n8n/decorators';

import { WorkflowStatisticsRollupService } from './workflow-statistics-rollup.service';

const ROLLUP_INTERVAL_SECONDS = 5;

/**
 * Folds pending workflow and agent statistics increments into their counters, and
 * fires the first-occurrence milestone events.
 */
@SystemTask()
export class WorkflowStatisticsRollupTask implements SystemTask {
	readonly name = 'workflow-statistics-rollup';

	readonly schedule: SystemTaskSchedule = intervalFromSeconds(ROLLUP_INTERVAL_SECONDS);

	readonly target = clusterTarget({
		scheduler: {
			retryOnFailure: true,
			// One poll adds one skip per claimed run that loses the advisory lock, so the
			// limit minus one bounds skips per poll. A run normally ends within the run
			// budget and its success resets the count before the next poll. Recheck this
			// value if the warning threshold, the run budget, or the claim batch size changes.
			concurrencyLimit: 3,
		},
		// oxlint-disable-next-line typescript/no-deprecated -- Keep timer scheduling while the durable scheduler is disabled.
		leaderTimer: {
			/** Increments pile up while no instance is the leader, so a backlog is waiting. */
			runOnTakeover: true,
		},
	});

	private readonly runBudgetMs: number;

	constructor(
		private readonly rollupService: WorkflowStatisticsRollupService,
		schedulerConfig: SchedulerConfig,
	) {
		// Ends a run before the next occurrence, so a backlog does not cause overlap skips.
		// It also ends before a lease too short for the heartbeat to renew in time.
		this.runBudgetMs =
			(Math.min(ROLLUP_INTERVAL_SECONDS, schedulerConfig.leaseDurationSeconds) - 1) *
			Time.seconds.toMilliseconds;
	}

	async run(signal: AbortSignal): Promise<void> {
		await this.rollupService.rollup(signal, this.runBudgetMs);
	}
}
