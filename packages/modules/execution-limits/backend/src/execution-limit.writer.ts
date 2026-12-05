import type { ExecutionLimitSettings } from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import { TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';

import { ExecutionLimitAuditRepository } from './execution-limit-audit.repository';
import { ExecutionLimitSettingsStore } from './execution-limit-settings.store';
import { ExecutionLimitsSnapshot } from './execution-limits-snapshot';
import type {
	ExecutionLimitChange,
	LimitPolicySaved,
	LimitWriteActor,
	LimitWriteReport,
	RecordedExecutionLimitChange,
	SystemWriteOrigin,
} from './execution-limits.types';

type LimitWriteResult<T> = {
	result: T;
	changes: ExecutionLimitChange[];
	report?: LimitWriteReport;
};

export type LimitWrite<T> = (
	ctx: OperationContext,
	settings: ExecutionLimitSettings,
) => Promise<LimitWriteResult<T>>;

/** A write that no user asked for, so it has nothing to report to telemetry. */
export type SystemLimitWrite<T> = (
	ctx: OperationContext,
	settings: ExecutionLimitSettings,
) => Promise<Omit<LimitWriteResult<T>, 'report'> & { report?: never }>;

// Policy writes add no audit row on purpose. A follow-up change adds their audit, once the
// audit table can hold policy changes.
export function unaudited<T>(result: T, report?: LimitWriteReport): LimitWriteResult<T> {
	return { result, changes: [], report };
}

export function policySavedReport(
	action: LimitPolicySaved['action'],
	policyScope: LimitPolicySaved['policyScope'],
	values: Pick<LimitPolicySaved, 'policyId' | 'periodUnit' | 'maxExecutions' | 'projectCount'>,
): LimitPolicySaved {
	return { kind: 'policySaved', action, policyScope, ...values };
}

/**
 * Runs each execution limit write: it locks the settings row, records the audit rows, and
 * after the commit emits the events and reloads the limits in memory.
 */
@Service()
export class ExecutionLimitWriter {
	constructor(
		private readonly settingsStore: ExecutionLimitSettingsStore,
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
		if (report) this.emitReport(actor, report);

		return result;
	}

	async commitAsSystem<T>(origin: SystemWriteOrigin, write: SystemLimitWrite<T>): Promise<T> {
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
		write: SystemLimitWrite<T>,
	): Promise<{ result: T; announce: () => Promise<void> }> {
		const { result, recorded } = await this.apply(ctx, origin, write);

		return { result, announce: async () => await this.announce(recorded) };
	}

	private async apply<T>(ctx: OperationContext, origin: SystemWriteOrigin, write: LimitWrite<T>) {
		const settings = await this.settingsStore.lockAndRead(ctx);
		const { result, changes, report } = await write(ctx, settings);
		const recorded: RecordedExecutionLimitChange[] = changes.map((change) => ({
			...change,
			updatedBy: origin.userId,
			loginId: origin.loginId,
		}));
		await this.auditRepository.append(recorded, ctx);

		return { result, recorded, report };
	}

	private async announce(recorded: RecordedExecutionLimitChange[]): Promise<void> {
		for (const change of recorded) {
			this.eventService.emit('execution-limit-updated', change);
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
