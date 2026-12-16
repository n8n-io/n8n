import {
	BaseRepository,
	type OperationContext,
	TransactionRunner,
	UNREADABLE_ROWS_STEP,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { DataSource, LessThan, LessThanOrEqual, MoreThan } from '@n8n/typeorm';

import { ExecutionLedgerParkedEntity } from '../entities/execution-ledger-parked.entity';
import { coerceLedgerRow, type RawLedgerRow } from '../ledger-row.parser';

/** Keeps one insert far below the Postgres limit of 65,535 parameters. */
const INSERT_CHUNK_SIZE = 500;

/** Stays well within SQLite's bind parameter limit for `IN (...)` deletes. */
const DELETE_CHUNK_SIZE = 500;

const ERROR_MAX_LENGTH = 255;

type ParkedReplayRow = {
	parkedId: number;
	ledgerId: string;
	raw: RawLedgerRow;
};

class ExecutionLedgerParkedTable extends BaseRepository<ExecutionLedgerParkedEntity> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ExecutionLedgerParkedEntity, dataSource.manager, transactionRunner);
	}
}

/** The only reader and writer of `execution_ledger_parked`. */
@Service()
export class ExecutionLedgerParkedRepository {
	private readonly table: ExecutionLedgerParkedTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new ExecutionLedgerParkedTable(dataSource, transactionRunner);
	}

	/** Parks the rows that no step can read, so no step name applies. */
	async parkUnreadable(rows: readonly RawLedgerRow[], ctx: OperationContext): Promise<void> {
		await this.park(UNREADABLE_ROWS_STEP, rows, 'Ledger row has an unexpected value', ctx);
	}

	/**
	 * Pass the fold transaction in `ctx`, so the rows are parked only if the claim commits.
	 * A row already parked for the step keeps its first park, so a repeat park cannot block the fold.
	 */
	async park(
		step: string,
		rows: readonly RawLedgerRow[],
		error: string,
		ctx: OperationContext,
	): Promise<void> {
		if (!ctx.trx) throw new UnexpectedError('Parking ledger rows needs an active transaction');

		const parkedAt = new Date();
		const parkedError = error.slice(0, ERROR_MAX_LENGTH);
		const manager = this.table.managerFor(ctx);

		for (let offset = 0; offset < rows.length; offset += INSERT_CHUNK_SIZE) {
			const values = rows.slice(offset, offset + INSERT_CHUNK_SIZE).map((row) => {
				const { id: ledgerId, ...ledgerValues } = coerceLedgerRow(row);
				return { ...ledgerValues, ledgerId, step, error: parkedError, parkedAt };
			});
			await manager
				.createQueryBuilder()
				.insert()
				.into(ExecutionLedgerParkedEntity)
				.values(values)
				// Both drivers render ON CONFLICT DO NOTHING, which skips unique conflicts only.
				.orIgnore()
				.updateEntity(false)
				.execute();
		}
	}

	/**
	 * Captures the highest parked primary key for `step` at the start of a replay, so rows
	 * parked by concurrent folds after replay starts are left for a later run.
	 */
	async findMaxParkedIdForStep(step: string, ctx: OperationContext = {}): Promise<number | null> {
		const result = await this.table
			.managerFor(ctx)
			.createQueryBuilder(ExecutionLedgerParkedEntity, 'parked')
			.select('MAX(parked.id)', 'maxId')
			.where('parked.step = :step', { step })
			.getRawOne<{ maxId: string | number | null }>();
		return result?.maxId === null || result?.maxId === undefined ? null : Number(result.maxId);
	}

	/**
	 * Reads up to `limit` parked rows for `step` in original `ledgerId` order, bounded by
	 * `maxParkedId`. Uses the `(step, ledgerId)` index and preserves `ledgerId` as `raw.id`.
	 */
	async findBatchForReplay(
		options: {
			step: string;
			maxParkedId: number;
			afterLedgerId?: string;
			limit: number;
		},
		ctx: OperationContext,
	): Promise<ParkedReplayRow[]> {
		if (!ctx.trx) {
			throw new UnexpectedError(
				'Reading parked ledger rows for replay needs an active transaction',
			);
		}
		if (!Number.isInteger(options.limit) || options.limit < 1) {
			throw new UnexpectedError('The replay batch limit must be a positive integer', {
				extra: { limit: options.limit },
			});
		}

		const rows = await this.table
			.managerFor(ctx)
			.getRepository(ExecutionLedgerParkedEntity)
			.find({
				where: {
					step: options.step,
					id: LessThanOrEqual(options.maxParkedId),
					...(options.afterLedgerId !== undefined
						? { ledgerId: MoreThan(options.afterLedgerId) }
						: {}),
				},
				order: { ledgerId: 'ASC' },
				take: options.limit,
			});

		return rows.map((row) => ({
			parkedId: row.id,
			ledgerId: row.ledgerId,
			raw: { ...row, id: row.ledgerId },
		}));
	}

	/**
	 * Deletes exact parked row IDs for `step` inside the caller's transaction and returns the
	 * affected row count. Replay uses it to roll back if a row disappeared mid-batch. Pruning
	 * uses it to delete expired rows.
	 */
	async deleteByStepAndIds(
		step: string,
		ids: readonly number[],
		ctx: OperationContext,
	): Promise<number> {
		if (!ctx.trx) {
			throw new UnexpectedError('Deleting replayed parked rows needs an active transaction');
		}
		if (ids.length === 0) return 0;

		const manager = this.table.managerFor(ctx);
		let deleted = 0;

		for (let offset = 0; offset < ids.length; offset += DELETE_CHUNK_SIZE) {
			const chunk = ids.slice(offset, offset + DELETE_CHUNK_SIZE);
			const result = await manager
				.createQueryBuilder()
				.delete()
				.from(ExecutionLedgerParkedEntity)
				.where('step = :step AND id IN (:...ids)', { step, ids: chunk })
				.execute();
			deleted += result.affected ?? 0;
		}

		return deleted;
	}

	/**
	 * Deletes up to `limit` parked rows with `occurredAt < cutoff` in `(occurredAt, id)` order.
	 * Uses select-then-delete rather than `DELETE ... RETURNING` because `sqlite-pooled` drops
	 * returned rows. Returns exact deleted counts per step.
	 */
	async deleteOccurredBefore(
		cutoff: Date,
		limit: number,
		ctx: OperationContext,
	): Promise<Record<string, number>> {
		if (!ctx.trx) {
			throw new UnexpectedError('Pruning parked ledger rows needs an active transaction');
		}
		if (!Number.isInteger(limit) || limit < 1) {
			throw new UnexpectedError('The prune batch limit must be a positive integer', {
				extra: { limit },
			});
		}

		const manager = this.table.managerFor(ctx);
		const expired = await manager.getRepository(ExecutionLedgerParkedEntity).find({
			select: { id: true, step: true },
			where: { occurredAt: LessThan(cutoff) },
			order: { occurredAt: 'ASC', id: 'ASC' },
			take: limit,
		});

		const deletedByStep: Record<string, number> = {};
		if (expired.length === 0) return deletedByStep;

		const idsByStep = new Map<string, number[]>();
		for (const { id, step } of expired) {
			const list = idsByStep.get(step);
			if (list) list.push(id);
			else idsByStep.set(step, [id]);
		}

		for (const [step, ids] of idsByStep) {
			const deleted = await this.deleteByStepAndIds(step, ids, ctx);
			if (deleted > 0) deletedByStep[step] = deleted;
		}

		return deletedByStep;
	}

	/** Counts parked rows per step using an index-only scan on `(step, ledgerId)`. */
	async countRowsByStep(ctx: OperationContext = {}): Promise<Record<string, number>> {
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(ExecutionLedgerParkedEntity, 'parked')
			.select('parked.step', 'step')
			.addSelect('COUNT(*)', 'count')
			.groupBy('parked.step')
			.getRawMany<{ step: string; count: string | number }>();

		const counts: Record<string, number> = {};
		for (const { step, count } of rows) {
			counts[step] = Number(count);
		}
		return counts;
	}
}
