import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, IsNull, LessThan, MoreThanOrEqual, Or } from '@n8n/typeorm';

import { InstanceAiPendingConfirmation } from '../entities/instance-ai-pending-confirmation.entity';

class InstanceAiPendingConfirmationTable extends BaseRepository<InstanceAiPendingConfirmation> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(InstanceAiPendingConfirmation, dataSource.manager, transactionRunner);
	}
}

export type NewInstanceAiPendingConfirmation = Pick<
	InstanceAiPendingConfirmation,
	'requestId' | 'threadId' | 'userId' | 'kind' | 'runId' | 'expiresAt'
> &
	Partial<Pick<InstanceAiPendingConfirmation, 'messageGroupId' | 'toolCallId' | 'checkpointKey'>>;

@Service()
export class InstanceAiPendingConfirmationRepository {
	private readonly table: InstanceAiPendingConfirmationTable;

	constructor(
		dataSource: DataSource,
		private readonly transactionRunner: TransactionRunner,
	) {
		this.table = new InstanceAiPendingConfirmationTable(dataSource, transactionRunner);
	}

	async createConfirmation(
		values: NewInstanceAiPendingConfirmation,
		ctx: OperationContext,
	): Promise<InstanceAiPendingConfirmation> {
		const manager = this.table.managerFor(ctx);
		const confirmation = manager.create(InstanceAiPendingConfirmation, values);
		return await manager.save(InstanceAiPendingConfirmation, confirmation);
	}

	/**
	 * Atomically take ownership of a pending confirmation. Returns the row to
	 * the caller who wins the delete; concurrent attempts (e.g. parallel
	 * confirm/cancel/TTL sweep) all return `undefined` except one.
	 *
	 * Scoped by `userId` so a different user cannot claim a confirmation that
	 * was registered for someone else, and by `expiresAt` so an expired row
	 * is treated as gone.
	 */
	async claim(
		requestId: string,
		userId: string,
		ctx: OperationContext,
	): Promise<InstanceAiPendingConfirmation | undefined> {
		return await this.transactionRunner.run(ctx, async (txCtx) => {
			const manager = this.table.managerFor(txCtx);
			const now = new Date();
			const liveWhere = {
				requestId,
				userId,
				expiresAt: Or(IsNull(), MoreThanOrEqual(now)),
			};
			const row = await manager.findOne(InstanceAiPendingConfirmation, {
				where: liveWhere,
				...(manager.connection.options.type === 'postgres'
					? { lock: { mode: 'pessimistic_write' as const } }
					: {}),
			});
			if (!row) return undefined;

			const result = await manager.delete(InstanceAiPendingConfirmation, liveWhere);
			if (result.affected === 0) return undefined;
			return row;
		});
	}

	/** Drop a confirmation regardless of owner — for thread/run-level teardown. */
	async deleteByRequestId(requestId: string, ctx: OperationContext): Promise<number> {
		const result = await this.table
			.managerFor(ctx)
			.delete(InstanceAiPendingConfirmation, { requestId });
		return result.affected ?? 0;
	}

	async deleteByThreadId(threadId: string, ctx: OperationContext): Promise<number> {
		const result = await this.table
			.managerFor(ctx)
			.delete(InstanceAiPendingConfirmation, { threadId });
		return result.affected ?? 0;
	}

	async deleteByRunId(runId: string, ctx: OperationContext): Promise<number> {
		const result = await this.table
			.managerFor(ctx)
			.delete(InstanceAiPendingConfirmation, { runId });
		return result.affected ?? 0;
	}

	async deleteExpired(now: Date, ctx: OperationContext): Promise<number> {
		const result = await this.table
			.managerFor(ctx)
			.delete(InstanceAiPendingConfirmation, { expiresAt: LessThan(now) });
		return result.affected ?? 0;
	}

	/**
	 * True when this user's confirmation row exists and its `expiresAt` is
	 * already in the past. Scoped by `userId` — mirroring `claim` and the
	 * in-memory path — so another user's request ID is treated as not-expired
	 * here and left to the caller's existing not-found/not-authorized handling.
	 * Rows with a null `expiresAt` (timeout disabled) — and a missing row — are
	 * not expired.
	 */
	async isPastExpiry(
		requestId: string,
		userId: string,
		now: Date,
		ctx: OperationContext,
	): Promise<boolean> {
		const count = await this.table.managerFor(ctx).count(InstanceAiPendingConfirmation, {
			where: { requestId, userId, expiresAt: LessThan(now) },
		});
		return count > 0;
	}

	async findByThreadId(
		threadId: string,
		ctx: OperationContext,
	): Promise<InstanceAiPendingConfirmation[]> {
		return await this.table
			.managerFor(ctx)
			.find(InstanceAiPendingConfirmation, { where: { threadId } });
	}

	/** Of the given request IDs, return those still actionable (row exists and
	 *  not past `expiresAt`). The complement is treated as expired by the UI. */
	async findLiveRequestIds(
		requestIds: string[],
		now: Date,
		ctx: OperationContext,
	): Promise<Set<string>> {
		if (requestIds.length === 0) return new Set();
		const rows = await this.table.managerFor(ctx).find(InstanceAiPendingConfirmation, {
			where: {
				requestId: In(requestIds),
				expiresAt: Or(IsNull(), MoreThanOrEqual(now)),
			},
			select: ['requestId'],
		});
		return new Set(rows.map((row) => row.requestId));
	}
}
