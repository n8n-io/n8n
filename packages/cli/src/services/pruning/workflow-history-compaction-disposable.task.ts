import { Time } from '@n8n/constants';
import { clusterTarget, SystemTask } from '@n8n/decorators';
import type { SystemTaskSchedule } from '@n8n/decorators';

import { WorkflowHistoryCompactionService } from './workflow-history-compaction.service';

/** Thins the disposable workflow versions, of every age, to one for each hour. */
@SystemTask()
export class WorkflowHistoryCompactionDisposableTask implements SystemTask {
	readonly name = 'workflow-history-compaction-disposable';

	readonly schedule: SystemTaskSchedule = {
		kind: 'cron',
		cronExpression: '0 1 * * *',
		// `null` resolves to `GENERIC_TIMEZONE` at run time.
		timezone: null,
	};

	readonly target = clusterTarget({
		scheduler: {
			retryOnFailure: true,
			missedAfterSeconds: Time.hours.toSeconds,
			// The first run on a large backlog takes longer than the default timeout; a retry continues it.
			timeoutSeconds: Time.hours.toSeconds,
		},
	});

	constructor(private readonly compactionService: WorkflowHistoryCompactionService) {}

	async run(signal: AbortSignal): Promise<void> {
		await this.compactionService.compactDisposableVersions(signal);
	}
}
