import { EventService } from '@n8n/backend-services';
import { SettingsRepository, TransactionRunner, type OperationContext } from '@n8n/db';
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

// Policy writes add no audit row on purpose. A follow-up change adds their audit, once the
// audit table can hold policy changes.
export function unaudited<T>(
	result: T,
	report?: LimitWriteReport | LimitWriteReport[],
): LimitWriteResult<T> {
	return { result, changes: [], report };
}

// Every write locks this row, so two writes run one after the other. It holds no limits.
const LOCK_SETTINGS_KEY = 'features.executionLimits';

/**
 * Runs each execution limit write. It locks the settings row, reads the instance limits and
 * records the audit rows. After the commit it emits the events and reloads the limits in memory.
 */
@Service()
export class ExecutionLimitWriter {
	constructor(
		private readonly settingsRepository: SettingsRepository,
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
		// A lock needs a row, so this creates an empty row when none exists.
		await this.settingsRepository.getOrCreateWithWriteLock(LOCK_SETTINGS_KEY, '{}', false, ctx);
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
