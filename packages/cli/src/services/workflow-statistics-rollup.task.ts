import { Time } from '@n8n/constants';
import { intervalFromSeconds, leaderTimerTarget, SystemTask } from '@n8n/decorators';
import type { SystemTaskSchedule } from '@n8n/decorators';

import { WorkflowStatisticsRollupService } from './workflow-statistics-rollup.service';

const ROLLUP_INTERVAL_SECONDS = 5;

/** Ends a run before the next occurrence, so a backlog does not cause overlap skips. */
const RUN_BUDGET_MS = (ROLLUP_INTERVAL_SECONDS - 1) * Time.seconds.toMilliseconds;

/**
 * Folds pending workflow and agent statistics increments into their counters, and
 * fires the first-occurrence milestone events.
 */
@SystemTask()
export class WorkflowStatisticsRollupTask implements SystemTask {
	readonly name = 'workflow-statistics-rollup';

	readonly schedule: SystemTaskSchedule = intervalFromSeconds(ROLLUP_INTERVAL_SECONDS);

	// oxlint-disable-next-line typescript/no-deprecated -- a durable run writes scheduler rows every 5 seconds, also with no work
	readonly target = leaderTimerTarget({
		/** Increments pile up while no instance is the leader, so a backlog is waiting. */
		runOnTakeover: true,
	});

	constructor(private readonly rollupService: WorkflowStatisticsRollupService) {}

	async run(signal: AbortSignal): Promise<void> {
		await this.rollupService.rollup(signal, RUN_BUDGET_MS);
	}
}
