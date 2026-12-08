import { EventService } from '@n8n/backend-services';
import { SettingsRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';

import { ExecutionLimitAssignmentRepository } from './execution-limit-assignment.repository';
import { ExecutionLimitAuditRepository } from './execution-limit-audit.repository';
import { ExecutionLimitsSnapshot } from './execution-limits-snapshot';
import type {
	ExecutionLimitChange,
	ExecutionLimits,
	RecordedExecutionLimitChange,
} from './execution-limits.types';

export type LimitWrite<T> = (
	ctx: OperationContext,
	/** The limits of the instance policy, read under the lock. `null` when there is none. */
	instance: ExecutionLimits | null,
) => Promise<{ result: T; changes: ExecutionLimitChange[] }>;

// Policy writes add no audit row on purpose. A follow-up change adds their audit, once the
// audit table can hold policy changes.
export function unaudited<T>(result: T): { result: T; changes: ExecutionLimitChange[] } {
	return { result, changes: [] };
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

	async commit<T>(
		updatedBy: string | null,
		loginId: string | undefined,
		write: LimitWrite<T>,
	): Promise<T> {
		const { result, announce } = await this.transactionRunner.run(
			{},
			async (ctx) => await this.writeIn(ctx, updatedBy, loginId, write),
		);
		await announce();

		return result;
	}

	/** Writes in the caller's transaction. Call `announce` after that transaction commits. */
	async writeIn<T>(
		ctx: OperationContext,
		updatedBy: string | null,
		loginId: string | undefined,
		write: LimitWrite<T>,
	): Promise<{ result: T; announce: () => Promise<void> }> {
		// A lock needs a row, so this creates an empty row when none exists.
		await this.settingsRepository.getOrCreateWithWriteLock(LOCK_SETTINGS_KEY, '{}', false, ctx);
		const instance = await this.assignmentRepository.findInstanceLimits(ctx);
		const { result, changes } = await write(ctx, instance);
		const recorded: RecordedExecutionLimitChange[] = changes.map((change) => ({
			...change,
			updatedBy,
			loginId,
		}));
		await this.auditRepository.append(recorded, ctx);

		return { result, announce: async () => await this.announce(recorded) };
	}

	private async announce(recorded: RecordedExecutionLimitChange[]): Promise<void> {
		for (const change of recorded) {
			this.eventService.emit('execution-limit-updated', change);
		}
		await this.snapshot.refreshAfterWrite();
	}
}
