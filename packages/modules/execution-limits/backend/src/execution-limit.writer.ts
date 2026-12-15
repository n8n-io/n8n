import { EventService } from '@n8n/backend-services';
import { DbLock, DbLockService, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';

import { ExecutionLimitAssignmentRepository } from './execution-limit-assignment.repository';
import { ExecutionLimitAuditRepository } from './execution-limit-audit.repository';
import { ExecutionLimitsSnapshot } from './execution-limits-snapshot';
import type {
	ExecutionLimitAuditEntry,
	ExecutionLimits,
	LimitWriteActor,
	LimitWriteReport,
	RecordedExecutionLimitAuditEntry,
	SystemWriteOrigin,
} from './execution-limits.types';

type LimitWriteResult<T> = {
	result: T;
	changes: ExecutionLimitAuditEntry[];
	report?: LimitWriteReport | LimitWriteReport[];
};

export type LimitWrite<T> = (
	ctx: OperationContext,
	/** The limits of the instance policy, read under the lock. `null` when there is none. */
	instance: ExecutionLimits | null,
) => Promise<LimitWriteResult<T>>;

/**
 * Runs each execution limit write. It takes the write lock, so two writes run one after the
 * other. Then it reads the instance limits and records the audit rows. After the commit it emits
 * the events. It reloads the limits in memory only when the write recorded an audit row.
 */
@Service()
export class ExecutionLimitWriter {
	constructor(
		private readonly dbLockService: DbLockService,
		private readonly assignmentRepository: ExecutionLimitAssignmentRepository,
		private readonly transactionRunner: TransactionRunner,
		private readonly snapshot: ExecutionLimitsSnapshot,
		private readonly auditRepository: ExecutionLimitAuditRepository,
		private readonly eventService: EventService,
	) {}

	async commit<T>(actor: LimitWriteActor, write: LimitWrite<T>): Promise<T> {
		const { result, recorded, report } = await this.transactionRunner.run(
			{},
			async (ctx) => await this.apply(ctx, actor, write),
		);
		await this.announce(recorded);
		for (const item of [report ?? []].flat()) this.emitReport(actor, item);

		return result;
	}

	async commitAsSystem<T>(origin: SystemWriteOrigin, write: LimitWrite<T>): Promise<T> {
		const { result, announce } = await this.transactionRunner.run(
			{},
			async (ctx) => await this.writeIn(ctx, origin, write),
		);
		await announce();

		return result;
	}

	/** Writes in the caller's transaction. Call `announce` after that transaction commits. */
	async writeIn<T>(
		ctx: OperationContext,
		origin: SystemWriteOrigin,
		write: LimitWrite<T>,
	): Promise<{ result: T; announce: () => Promise<void> }> {
		const { result, recorded } = await this.apply(ctx, origin, write);

		return { result, announce: async () => await this.announce(recorded) };
	}

	private async apply<T>(ctx: OperationContext, origin: SystemWriteOrigin, write: LimitWrite<T>) {
		// The lock stays until the transaction ends, also for a write in the caller's transaction.
		await this.dbLockService.lockInTransaction(DbLock.EXECUTION_LIMITS, ctx);
		const instance = await this.assignmentRepository.findInstanceLimits(ctx);
		const { result, changes, report } = await write(ctx, instance);
		const recorded: RecordedExecutionLimitAuditEntry[] = changes.map((change) => ({
			...change,
			updatedBy: origin.userId,
			loginId: origin.loginId,
		}));
		await this.auditRepository.append(recorded, ctx);

		return { result, recorded, report };
	}

	private async announce(recorded: RecordedExecutionLimitAuditEntry[]): Promise<void> {
		// No audit row means that no limit changed, so the limits in memory are still correct.
		if (recorded.length === 0) return;

		for (const entry of recorded) {
			this.eventService.emit('execution-limit-audit-recorded', entry);
		}
		await this.snapshot.refreshAfterWrite();
	}

	private emitReport({ userId, publicApi }: LimitWriteActor, report: LimitWriteReport): void {
		if (report.kind === 'policySaved') {
			const { kind: _, ...event } = report;
			this.eventService.emit('execution-limit-policy-saved', { ...event, userId, publicApi });
		} else {
			const { kind: _, ...event } = report;
			this.eventService.emit('execution-limit-policy-assignments-updated', {
				...event,
				userId,
				publicApi,
			});
		}
	}
}
