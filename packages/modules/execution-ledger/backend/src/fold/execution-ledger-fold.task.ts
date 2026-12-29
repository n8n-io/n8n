import { Time } from '@n8n/constants';
import { intervalFromSeconds, leaderTimerTarget, SystemTask } from '@n8n/decorators';
import type { SystemTaskSchedule } from '@n8n/decorators';

import { ExecutionLedgerFoldService } from './execution-ledger-fold.service';

const FOLD_INTERVAL_SECONDS = 5;

/** Ends a run before the next tick. */
const RUN_BUDGET_MS = (FOLD_INTERVAL_SECONDS - 1) * Time.seconds.toMilliseconds;

/** Folds the execution ledger into the tables of every registered fold step. */
@SystemTask()
export class ExecutionLedgerFoldTask implements SystemTask {
	readonly name = 'execution-ledger-fold';

	readonly schedule: SystemTaskSchedule = intervalFromSeconds(FOLD_INTERVAL_SECONDS);

	// oxlint-disable-next-line typescript/no-deprecated -- a durable run writes scheduler rows every 5 seconds, also with no work
	readonly target = leaderTimerTarget({
		// Rows pile up while no instance is the leader, so a backlog is waiting.
		runOnTakeover: true,
	});

	constructor(private readonly foldService: ExecutionLedgerFoldService) {}

	async run(signal: AbortSignal): Promise<void> {
		await this.foldService.fold(signal, RUN_BUDGET_MS);
	}
}
