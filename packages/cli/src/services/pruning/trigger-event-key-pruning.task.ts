import { Time } from '@n8n/constants';
import { TriggerEventKeyRepository } from '@n8n/db';
import { clusterTarget, intervalFromSeconds, SystemTask } from '@n8n/decorators';
import type { SystemTaskSchedule } from '@n8n/decorators';

const BATCH_SIZE = 500;

@SystemTask()
export class TriggerEventKeyPruningTask implements SystemTask {
	readonly name = 'trigger-event-key-pruning';

	readonly schedule: SystemTaskSchedule = intervalFromSeconds(10 * Time.minutes.toSeconds);

	readonly target = clusterTarget({
		scheduler: { retryOnFailure: true },
		// oxlint-disable-next-line typescript/no-deprecated -- Keep timer scheduling while the durable scheduler is disabled.
		leaderTimer: { runOnTakeover: true },
	});

	constructor(private readonly triggerEventKeyRepository: TriggerEventKeyRepository) {}

	async run(signal: AbortSignal): Promise<void> {
		let deleted: number;

		// Stop only on an empty batch, because a renewed row can make a batch short.
		do {
			if (signal.aborted) break;
			deleted = await this.triggerEventKeyRepository.deleteExpired(BATCH_SIZE, {});
		} while (deleted > 0);
	}
}
