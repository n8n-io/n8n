import { Logger } from '@n8n/backend-common';
import {
	type AfterFoldCommit,
	DbLock,
	DbLockService,
	type ExecutionLedgerFoldStep,
	type ExecutionLedgerRow,
	FoldStepRegistry,
	type OperationContext,
	UNREADABLE_ROWS_STEP,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { sleep } from '@n8n/utils/sleep';
import { ErrorReporter } from 'n8n-core';

import { parseLedgerRow } from '../database/ledger-row.parser';
import { ExecutionLedgerParkedRepository } from '../database/repositories/execution-ledger-parked.repository';
import { ParkedRowsChangedError, ParkedStepNotRegisteredError } from './parked-replay.errors';

/** Small enough that each batch transaction finishes quickly and yields the fold lock. */
export const REPLAY_BATCH_SIZE = 1000;

/** Pause between full batches so the 5-second fold task can acquire the lock. */
export const REPLAY_BATCH_DELAY_MS = 250;

const REPLAY_LOCK_TIMEOUT_MS = 30_000;

export type ParkedReplayOptions = {
	signal?: AbortSignal;
	batchSize?: number;
	batchDelayMs?: number;
};

export type ParkedReplayResult = {
	step: string;
	targetSteps: string[];
	replayed: number;
	unreadableSkipped: number;
	remainingByStep: Record<string, number>;
};

type BatchOutcome = {
	fetchedCount: number;
	replayedCount: number;
	unreadableCount: number;
	lastLedgerId: string | undefined;
	afterCommit: AfterFoldCommit[];
};

/**
 * Replays parked execution ledger rows in bounded transactions under `DbLock.EXECUTION_LEDGER_FOLD`.
 * A named step runs only itself. `_unreadable` runs every registered step and leaves rows that
 * this version still cannot read.
 */
@Service()
export class ExecutionLedgerParkedReplayService {
	constructor(
		private readonly logger: Logger,
		private readonly errorReporter: ErrorReporter,
		private readonly dbLockService: DbLockService,
		private readonly stepRegistry: FoldStepRegistry,
		private readonly parkedRepository: ExecutionLedgerParkedRepository,
	) {
		this.logger = this.logger.scoped('execution-ledger');
	}

	async replay(stepName: string, options: ParkedReplayOptions = {}): Promise<ParkedReplayResult> {
		const targets = await this.resolveTargets(stepName);
		const targetSteps = targets.map((step) => step.name);
		const batchSize = options.batchSize ?? REPLAY_BATCH_SIZE;
		const batchDelayMs = options.batchDelayMs ?? REPLAY_BATCH_DELAY_MS;

		const maxParkedId = await this.parkedRepository.findMaxParkedIdForStep(stepName, {});
		if (maxParkedId === null) {
			const remainingByStep = await this.parkedRepository.countRowsByStep({});
			return {
				step: stepName,
				targetSteps,
				replayed: 0,
				unreadableSkipped: 0,
				remainingByStep,
			};
		}

		this.logger.info('Starting replay of parked execution ledger rows', {
			step: stepName,
			targetSteps,
			maxParkedId,
		});

		let replayed = 0;
		let unreadableSkipped = 0;
		let afterLedgerId: string | undefined;

		try {
			while (!options.signal?.aborted) {
				const outcome = await this.dbLockService.withLockContext(
					DbLock.EXECUTION_LEDGER_FOLD,
					async (ctx) =>
						await this.replayBatch(stepName, targets, maxParkedId, afterLedgerId, batchSize, ctx),
					{ timeoutMs: REPLAY_LOCK_TIMEOUT_MS },
				);

				replayed += outcome.replayedCount;
				unreadableSkipped += outcome.unreadableCount;

				for (const work of outcome.afterCommit) {
					try {
						await work();
					} catch (error) {
						this.errorReporter.error(error, { shouldBeLogged: true });
					}
				}

				if (outcome.fetchedCount < batchSize || outcome.lastLedgerId === undefined) {
					break;
				}
				afterLedgerId = outcome.lastLedgerId;

				if (batchDelayMs > 0) {
					try {
						await sleep(batchDelayMs, options.signal);
					} catch {
						// `sleep` rejects only on abort, which the loop checks next.
					}
				}
			}
		} catch (error) {
			const remainingByStep = await this.parkedRepository
				.countRowsByStep({})
				.catch((): Record<string, number> => ({}));
			this.logger.error('Replay of parked execution ledger rows stopped after an error', {
				step: stepName,
				targetSteps,
				replayed,
				left: remainingByStep[stepName],
				error,
			});
			throw error;
		}

		const remainingByStep = await this.parkedRepository.countRowsByStep({});
		this.logger.info('Finished replay of parked execution ledger rows', {
			step: stepName,
			targetSteps,
			replayed,
			unreadableSkipped,
			left: remainingByStep[stepName] ?? 0,
		});

		return {
			step: stepName,
			targetSteps,
			replayed,
			unreadableSkipped,
			remainingByStep,
		};
	}

	private async resolveTargets(stepName: string): Promise<readonly ExecutionLedgerFoldStep[]> {
		if (stepName === UNREADABLE_ROWS_STEP) {
			const allSteps = this.stepRegistry.getAll();
			if (allSteps.length === 0) {
				throw new UserError(
					`No fold steps are registered. Cannot replay "${UNREADABLE_ROWS_STEP}" parked rows.`,
				);
			}
			return allSteps;
		}

		const step = this.stepRegistry.get(stepName);
		if (!step) {
			const registeredNames = this.stepRegistry.getAll().map((s) => s.name);
			const parkedCounts = await this.parkedRepository.countRowsByStep({});
			throw new ParkedStepNotRegisteredError(stepName, registeredNames, parkedCounts);
		}
		return [step];
	}

	private async replayBatch(
		stepName: string,
		targets: readonly ExecutionLedgerFoldStep[],
		maxParkedId: number,
		afterLedgerId: string | undefined,
		batchSize: number,
		ctx: OperationContext,
	): Promise<BatchOutcome> {
		const batch = await this.parkedRepository.findBatchForReplay(
			{ step: stepName, maxParkedId, afterLedgerId, limit: batchSize },
			ctx,
		);
		if (batch.length === 0) {
			return {
				fetchedCount: 0,
				replayedCount: 0,
				unreadableCount: 0,
				lastLedgerId: undefined,
				afterCommit: [],
			};
		}

		const readableRows: ExecutionLedgerRow[] = [];
		const readableParkedIds: number[] = [];
		let unreadableCount = 0;

		for (const item of batch) {
			const parsed = parseLedgerRow(item.raw);
			if (parsed) {
				readableRows.push(parsed);
				readableParkedIds.push(item.parkedId);
			} else {
				unreadableCount++;
			}
		}

		const afterCommit: AfterFoldCommit[] = [];
		if (readableRows.length > 0) {
			for (const target of targets) {
				const work = await target.fold(readableRows, ctx);
				if (work) afterCommit.push(work);
			}

			const deleted = await this.parkedRepository.deleteReplayedByIds(
				stepName,
				readableParkedIds,
				ctx,
			);
			if (deleted !== readableParkedIds.length) {
				throw new ParkedRowsChangedError(stepName, readableParkedIds.length, deleted);
			}
		}

		return {
			fetchedCount: batch.length,
			replayedCount: readableRows.length,
			unreadableCount,
			lastLedgerId: batch[batch.length - 1].ledgerId,
			afterCommit,
		};
	}
}
