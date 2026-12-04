import { Logger } from '@n8n/backend-common';
import { DatabaseConfig, statementTimeoutSeconds } from '@n8n/config';
import { Time } from '@n8n/constants';
import { FoldStepRegistry, TransactionRunner, UNREADABLE_ROWS_STEP } from '@n8n/db';
import {
	clusterTarget,
	intervalFromSeconds,
	SystemTask,
	type SystemTaskSchedule,
	timeoutAfterLimit,
} from '@n8n/decorators';

import { ExecutionLedgerParkedRepository } from '../database/repositories/execution-ledger-parked.repository';
import { ExecutionLedgerConfig } from '../execution-ledger.config';

export const PRUNE_BATCH_SIZE = 1000;

/**
 * Deletes parked ledger rows older than the parked retention in bounded batches,
 * and warns about any parked rows belonging to unregistered fold steps.
 */
@SystemTask()
export class ExecutionLedgerParkedPruningTask implements SystemTask {
	readonly name = 'execution-ledger-parked-pruning';

	readonly schedule: SystemTaskSchedule = intervalFromSeconds(Time.days.toSeconds);

	readonly target = clusterTarget({
		scheduler: {
			retryOnFailure: true,
			timeoutSeconds: timeoutAfterLimit(
				statementTimeoutSeconds(this.databaseConfig),
				5 * Time.minutes.toSeconds,
			),
		},
		// oxlint-disable-next-line typescript/no-deprecated -- Keep timer scheduling while the durable scheduler is disabled.
		leaderTimer: {
			// A main that restarts more often than once a day must prune too.
			runOnTakeover: true,
		},
	});

	constructor(
		private readonly config: ExecutionLedgerConfig,
		private readonly databaseConfig: DatabaseConfig,
		private readonly transactionRunner: TransactionRunner,
		private readonly parkedRepository: ExecutionLedgerParkedRepository,
		private readonly stepRegistry: FoldStepRegistry,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('execution-ledger');
	}

	async run(signal: AbortSignal): Promise<void> {
		const cutoff = this.computeCutoff(new Date());
		const deletedByStep: Record<string, number> = {};

		try {
			while (!signal.aborted) {
				const batch = await this.transactionRunner.run(
					{},
					async (ctx) =>
						await this.parkedRepository.deleteOccurredBefore(cutoff, PRUNE_BATCH_SIZE, ctx),
				);

				let batchTotal = 0;
				for (const [step, count] of Object.entries(batch)) {
					batchTotal += count;
					deletedByStep[step] = (deletedByStep[step] ?? 0) + count;
				}

				if (batchTotal < PRUNE_BATCH_SIZE) break;
			}
		} finally {
			const sortedEntries = Object.entries(deletedByStep).sort(([a], [b]) => a.localeCompare(b));
			for (const [step, deleted] of sortedEntries) {
				if (deleted > 0) {
					this.logger.warn('Pruned parked execution ledger rows older than retention', {
						step,
						deleted,
						cutoff: cutoff.toISOString(),
					});
				}
			}
		}

		if (signal.aborted) return;

		await this.warnUnregisteredSteps();
	}

	/** Start of the UTC day `parkedRetentionDays` ago. */
	private computeCutoff(now: Date): Date {
		return new Date(
			Date.UTC(
				now.getUTCFullYear(),
				now.getUTCMonth(),
				now.getUTCDate() - this.config.parkedRetentionDays,
			),
		);
	}

	private async warnUnregisteredSteps(): Promise<void> {
		const remaining = await this.parkedRepository.countRowsByStep({});
		const unregistered = Object.entries(remaining)
			.filter(
				([step, rows]) => rows > 0 && step !== UNREADABLE_ROWS_STEP && !this.stepRegistry.get(step),
			)
			.sort(([a], [b]) => a.localeCompare(b));

		for (const [step, rows] of unregistered) {
			this.logger.warn(
				'Parked execution ledger rows belong to an unregistered fold step and will be pruned only by age',
				{ step, rows },
			);
		}
	}
}
