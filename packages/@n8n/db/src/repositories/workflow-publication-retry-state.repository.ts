import { GlobalConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import { DataSource, In, Not } from '@n8n/typeorm';

import { BaseRepository } from './base-repository';
import { UNPUBLISH_VERSION_SENTINEL, WorkflowPublicationRetryState } from '../entities';
import type { OperationContext } from '../services/transaction';
import { TransactionRunner } from '../services/transaction';

/** Not zero, because a retry at once would hit the same outage that just failed the activation. */
const FIRST_RETRY_DELAY_SECONDS = 1 * Time.minutes.toSeconds;

/** The doubling stops here, so a trigger comes back within four hours of its server and a dead one costs at most six attempts a day. */
const MAX_RETRY_DELAY_SECONDS = 4 * Time.hours.toSeconds;

/** Three days, because that covers an outage from Friday evening to Monday morning. */
const RETRY_PERIOD_SECONDS = 3 * Time.days.toSeconds;

type DatabaseType = GlobalConfig['database']['type'];

/** SQL for the current database time, in the format `updatedAt` is stored in. */
export function databaseNow(type: DatabaseType): string {
	return type === 'postgresdb' ? 'CURRENT_TIMESTAMP(3)' : "STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW')";
}

function plusSeconds(type: DatabaseType, timestamp: string, seconds: string): string {
	return type === 'postgresdb'
		? `${timestamp} + make_interval(secs => ${seconds})`
		: `STRFTIME('%Y-%m-%d %H:%M:%f', ${timestamp}, '+' || ${seconds} || ' seconds')`;
}

/** SQL for the time the retry note under `alias` becomes due. */
export function retryDueAt(type: DatabaseType, alias: string): string {
	return plusSeconds(type, `${alias}."updatedAt"`, `${alias}."retryDelaySeconds"`);
}

@Service()
export class WorkflowPublicationRetryStateRepository extends BaseRepository<WorkflowPublicationRetryState> {
	constructor(
		dataSource: DataSource,
		private readonly globalConfig: GlobalConfig,
		transactionRunner: TransactionRunner,
	) {
		super(WorkflowPublicationRetryState, dataSource.manager, transactionRunner);
	}

	/**
	 * The target of an unresolved failure that a user publish or unpublish
	 * caused, or `null`. A successful apply deletes the note.
	 */
	async findUserRequestRetryTarget(
		workflowId: string,
		ctx: OperationContext = {},
	): Promise<string | null> {
		const note = await this.managerFor(ctx).findOne(WorkflowPublicationRetryState, {
			select: { workflowId: true, targetVersionId: true },
			where: { workflowId, fromUserRequest: true },
		});
		return note?.targetVersionId ?? null;
	}

	/** Records that a user request of `targetVersionId` failed. Call it after the note is written. */
	async markFromUserRequest(
		workflowId: string,
		targetVersionId: string,
		ctx: OperationContext = {},
	): Promise<void> {
		await this.managerFor(ctx).update(
			WorkflowPublicationRetryState,
			{ workflowId, targetVersionId },
			// `updatedAt` is the retry clock, so the mark must not move it.
			{ fromUserRequest: true, updatedAt: () => '"updatedAt"' },
		);
	}

	/** Records that a hook already reported the failed user request, so later retries do not report it again. */
	async unmarkFromUserRequest(workflowId: string, ctx: OperationContext = {}): Promise<void> {
		await this.managerFor(ctx).update(
			WorkflowPublicationRetryState,
			{ workflowId, fromUserRequest: true },
			// `updatedAt` is the retry clock, so this must not move it.
			{ fromUserRequest: false, updatedAt: () => '"updatedAt"' },
		);
	}

	async suppressRetry(
		workflowId: string,
		targetVersionId: string,
		ctx: OperationContext = {},
	): Promise<void> {
		targetVersionId = await this.resolveTarget(workflowId, targetVersionId, ctx);
		// A note for another target starts over, so it does not keep the old `fromUserRequest`.
		await this.managerFor(ctx).delete(WorkflowPublicationRetryState, {
			workflowId,
			targetVersionId: Not(targetVersionId),
		});
		await this.managerFor(ctx).upsert(
			WorkflowPublicationRetryState,
			{ workflowId, targetVersionId, retryDelaySeconds: null },
			['workflowId'],
		);
	}

	/**
	 * Doubles the delay of a due retry of the same target, up to the cap, and
	 * stops the retries once the target has failed for the retry period. Starts
	 * a note for another target at the first delay, with `fromUserRequest` unset.
	 * A note that is not due yet, or that has no delay, stays as it is.
	 */
	async scheduleRetry(
		workflowId: string,
		targetVersionId: string,
		ctx: OperationContext = {},
	): Promise<void> {
		targetVersionId = await this.resolveTarget(workflowId, targetVersionId, ctx);
		const { type } = this.globalConfig.database;
		const tableName = this.getTableName('workflow_publication_retry_state');
		const params = type === 'postgresdb' ? '$1, $2' : '?, ?';
		const startsNewNote = 'retry."targetVersionId" <> excluded."targetVersionId"';
		const retryPeriodEndsAt = plusSeconds(type, 'retry."createdAt"', `${RETRY_PERIOD_SECONDS}`);
		const falseLiteral = type === 'postgresdb' ? 'FALSE' : '0';

		await this.managerFor(ctx).query(
			`INSERT INTO ${tableName} AS retry ("workflowId", "targetVersionId", "retryDelaySeconds")
			 VALUES (${params}, ${FIRST_RETRY_DELAY_SECONDS})
			 ON CONFLICT ("workflowId") DO UPDATE SET
				 "retryDelaySeconds" = CASE
					 WHEN ${startsNewNote}
						 THEN ${FIRST_RETRY_DELAY_SECONDS}
					 WHEN ${retryPeriodEndsAt} <= ${databaseNow(type)}
						 THEN NULL
					 WHEN retry."retryDelaySeconds" * 2 > ${MAX_RETRY_DELAY_SECONDS}
						 THEN ${MAX_RETRY_DELAY_SECONDS}
					 ELSE retry."retryDelaySeconds" * 2
				 END,
				 "createdAt" = CASE
					 WHEN ${startsNewNote} THEN ${databaseNow(type)}
					 ELSE retry."createdAt"
				 END,
				 "fromUserRequest" = CASE
					 WHEN ${startsNewNote} THEN ${falseLiteral}
					 ELSE retry."fromUserRequest"
				 END,
				 "targetVersionId" = excluded."targetVersionId",
				 "updatedAt" = ${databaseNow(type)}
			 WHERE ${startsNewNote}
				 OR ${retryDueAt(type, 'retry')} <= ${databaseNow(type)}`,
			[workflowId, targetVersionId],
		);
	}

	/** Keeps the note of a failed user request with its retries started over, and deletes any other note. */
	async carryOverToNewOwner(workflowIds: string[], ctx: OperationContext = {}): Promise<void> {
		if (workflowIds.length > 0) {
			const manager = this.managerFor(ctx);
			const now = () => databaseNow(this.globalConfig.database.type);
			await manager.delete(WorkflowPublicationRetryState, {
				workflowId: In(workflowIds),
				fromUserRequest: false,
			});
			await manager.update(
				WorkflowPublicationRetryState,
				{ workflowId: In(workflowIds), fromUserRequest: true },
				{ retryDelaySeconds: FIRST_RETRY_DELAY_SECONDS, createdAt: now, updatedAt: now },
			);
		}
	}

	async clearRetrySuppression(workflowId: string, ctx: OperationContext = {}): Promise<void> {
		await this.managerFor(ctx).delete(WorkflowPublicationRetryState, { workflowId });
	}

	/**
	 * A retry of a failed user unpublish carries the unpublish sentinel, but the
	 * note of the user request holds the unpublished version. Its failure keeps
	 * that note, so the retry that works still reports the user request.
	 */
	private async resolveTarget(
		workflowId: string,
		targetVersionId: string,
		ctx: OperationContext,
	): Promise<string> {
		if (targetVersionId !== UNPUBLISH_VERSION_SENTINEL) return targetVersionId;
		return (await this.findUserRequestRetryTarget(workflowId, ctx)) ?? targetVersionId;
	}

	private getTableName(name: string): string {
		const { tablePrefix } = this.globalConfig.database;
		return this.manager.connection.driver.escape(`${tablePrefix}${name}`);
	}
}
