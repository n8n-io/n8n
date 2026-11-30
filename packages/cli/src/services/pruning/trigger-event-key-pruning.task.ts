import { Logger } from '@n8n/backend-common';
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

	constructor(
		private readonly logger: Logger,
		private readonly triggerEventKeyRepository: TriggerEventKeyRepository,
	) {
		this.logger = this.logger.scoped('trigger-event-key');
	}

	async run(signal: AbortSignal): Promise<void> {
		let total = 0;
		let deleted: number;

		do {
			if (signal.aborted) break;
			deleted = await this.triggerEventKeyRepository.deleteExpired(BATCH_SIZE, {});
			total += deleted;
		} while (deleted >= BATCH_SIZE);

		this.logger.debug('Pruned expired trigger event keys', { count: total });
	}
}
