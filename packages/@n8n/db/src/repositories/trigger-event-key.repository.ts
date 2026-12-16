import { createHash, randomUUID } from 'node:crypto';

import { DatabaseConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { DataSource, type EntityManager } from '@n8n/typeorm';
import {
	isTerminalExecutionStatus,
	type ExecutionStatus,
	type TerminalExecutionStatus,
	type TriggerEventDuplicateOutcome,
} from 'n8n-workflow';

import { ExecutionEntity } from '../entities/execution-entity';
import { TriggerEventKey, type TriggerEventKeyClaim } from '../entities/trigger-event-key';
import { type OperationContext, TransactionRunner } from '../services/transaction';
import {
	dbClockNowLiteral,
	dbStatementStartPlusMsLiteral,
	dbTxNowPlusColumnSecondsLiteral,
	dbTxNowPlusMsLiteral,
} from '../utils/dialect-time';
import { BaseRepository } from './base-repository';

export const TRIGGER_EVENT_KEY_PRUNE_GRACE_MS = 10 * Time.minutes.toMilliseconds;

const MAX_KEY_LENGTH = 255;
const KEY_DIGEST_LENGTH = 64;
const KEY_PREFIX_LENGTH = MAX_KEY_LENGTH - KEY_DIGEST_LENGTH - 1;
const MAX_WINDOW_SECONDS = 2 ** 31 - 1;
/** How long a claim holds the key before an execution owns it; a claim left by a crash expires after this. */
const CLAIM_TIMEOUT_MS = 2 * Time.minutes.toMilliseconds;

interface NormalisedTriggerEventKeyClaim {
	key: string;
	workflowId: string;
	windowSeconds: number;
	acceptedStatuses: ReadonlySet<TerminalExecutionStatus>;
	redelivered?: boolean;
}

function shortenTriggerEventKey(key: string): string {
	if (key.length <= MAX_KEY_LENGTH) return key;
	// Replace the tail with a SHA-256 of the full key, so that long keys stay distinct within the column length.
	const digest = createHash('sha256').update(key).digest('hex');
	return `${key.slice(0, KEY_PREFIX_LENGTH)}:${digest}`;
}

function normaliseTriggerEventKeyClaim(
	input: TriggerEventKeyClaim,
): NormalisedTriggerEventKeyClaim {
	if (input.key.length === 0) {
		throw new UnexpectedError('The trigger event key must not be empty');
	}
	if (
		!Number.isInteger(input.windowSeconds) ||
		input.windowSeconds <= 0 ||
		input.windowSeconds > MAX_WINDOW_SECONDS
	) {
		throw new UnexpectedError(
			`The trigger event key window must be a whole number of seconds from 1 to ${MAX_WINDOW_SECONDS}`,
		);
	}
	const requested: readonly ExecutionStatus[] = input.acceptedStatuses ?? ['success'];
	const acceptedStatuses = new Set<TerminalExecutionStatus>();
	// A crashed owner is always taken over, so `crashed` is never an accepted status.
	for (const status of requested) {
		if (isTerminalExecutionStatus(status) && status !== 'crashed') acceptedStatuses.add(status);
	}
	return {
		key: shortenTriggerEventKey(input.key),
		workflowId: input.workflowId,
		windowSeconds: input.windowSeconds,
		acceptedStatuses,
		redelivered: input.redelivered,
	};
}

export type ClaimResult =
	| { kind: 'claimed'; claimId: string }
	| { kind: 'duplicate'; outcome: TriggerEventDuplicateOutcome };

class TriggerEventKeyTable extends BaseRepository<TriggerEventKey> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(TriggerEventKey, dataSource.manager, transactionRunner);
	}
}

@Service()
export class TriggerEventKeyRepository {
	private readonly table: TriggerEventKeyTable;

	private readonly isPostgres: boolean;

	constructor(
		dataSource: DataSource,
		transactionRunner: TransactionRunner,
		config: DatabaseConfig,
	) {
		this.table = new TriggerEventKeyTable(dataSource, transactionRunner);
		this.isPostgres = config.type === 'postgresdb';
	}

	/**
	 * Claims the key before its execution exists, or returns the duplicate outcome when another claim or execution holds the key.
	 * The claim expires after a short timeout unless `attach` gives the key to an execution.
	 */
	async claim(input: TriggerEventKeyClaim, ctx: OperationContext): Promise<ClaimResult> {
		const claim = normaliseTriggerEventKeyClaim(input);
		return await this.table.runInTransaction(ctx, async (manager) => {
			// Retry once when the conflicting row is deleted before it can be read.
			for (let attempt = 0; attempt < 2; attempt++) {
				const claimId = randomUUID();
				if (await this.insertNew(manager, claim, claimId)) return { kind: 'claimed', claimId };
				const result = await this.resolveConflict(manager, claim);
				if (result) return result;
			}
			throw new UnexpectedError('Trigger event key row vanished twice during claim');
		});
	}

	/**
	 * Gives the claimed key to its execution and starts the window from now.
	 * Returns false when the claim expired and another claim took the key.
	 */
	async attach(
		key: string,
		claimId: string,
		executionId: string,
		ctx: OperationContext,
	): Promise<boolean> {
		const result = await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(TriggerEventKey)
			.set({
				executionId,
				claimId: null,
				expiresAt: () => dbTxNowPlusColumnSecondsLiteral(this.isPostgres, '"windowSeconds"'),
			})
			.where('"key" = :key AND "claimId" = :claimId AND "executionId" IS NULL', {
				key: shortenTriggerEventKey(key),
				claimId,
			})
			.execute();
		return (result.affected ?? 0) > 0;
	}

	/** Deletes the key of a claim that no execution owns, so that the event can start again; does nothing once the claim is attached or lost. */
	async release(key: string, claimId: string, ctx: OperationContext): Promise<void> {
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.delete()
			.from(TriggerEventKey)
			.where('"key" = :key AND "claimId" = :claimId AND "executionId" IS NULL', {
				key: shortenTriggerEventKey(key),
				claimId,
			})
			.execute();
	}

	/** Sets the final status of the owning execution and restarts the window from now; matches no row for an execution without a key. */
	async setOutcome(
		executionId: string,
		status: TerminalExecutionStatus,
		ctx: OperationContext,
	): Promise<void> {
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(TriggerEventKey)
			.set({
				status,
				expiresAt: () => dbTxNowPlusColumnSecondsLiteral(this.isPostgres, '"windowSeconds"'),
			})
			.where('"executionId" = :executionId', { executionId })
			.execute();
	}

	/** Deletes at most `batchSize` rows that expired more than the prune grace period ago, and returns the number deleted. */
	async deleteExpired(batchSize: number, ctx: OperationContext): Promise<number> {
		const manager = this.table.managerFor(ctx);
		const cutoff = dbTxNowPlusMsLiteral(this.isPostgres, -TRIGGER_EVENT_KEY_PRUNE_GRACE_MS);
		const rows = await manager
			.createQueryBuilder(TriggerEventKey, 'row')
			.select('"row"."key"', 'key')
			.where(`"row"."expiresAt" < ${cutoff}`)
			.limit(batchSize)
			.getRawMany<{ key: string }>();
		if (rows.length === 0) return 0;
		const result = await manager
			.createQueryBuilder()
			.delete()
			.from(TriggerEventKey)
			.where('"key" IN (:...keys)', { keys: rows.map((row) => row.key) })
			// Repeat the expiry condition, so that a row that a take-over renewed after the select stays.
			.andWhere(`"expiresAt" < ${cutoff}`)
			.execute();
		return result.affected ?? 0;
	}

	private async insertNew(
		manager: EntityManager,
		claim: NormalisedTriggerEventKeyClaim,
		claimId: string,
	): Promise<boolean> {
		const { queryRunner } = manager;
		if (queryRunner === undefined) {
			throw new UnexpectedError('Trigger event key claim must run within a transaction');
		}
		const query = manager
			.createQueryBuilder()
			.insert()
			.into(TriggerEventKey)
			.values({
				key: claim.key,
				workflowId: claim.workflowId,
				executionId: null,
				claimId,
				status: null,
				windowSeconds: claim.windowSeconds,
				expiresAt: () => dbStatementStartPlusMsLiteral(this.isPostgres, CLAIM_TIMEOUT_MS),
			})
			.orIgnore();
		// The TypeORM fork throws on RETURNING for SQLite, so both drivers decide the claim from the affected-row count.
		if (this.isPostgres) query.returning('"key"');
		const [sql, parameters] = query.getQueryAndParameters();
		const result = await queryRunner.query(sql, parameters, true);
		return (result.affected ?? 0) > 0;
	}

	/** Applies the claim rules to an existing row; returns `undefined` when the row is gone. */
	private async resolveConflict(
		manager: EntityManager,
		claim: NormalisedTriggerEventKeyClaim,
	): Promise<ClaimResult | undefined> {
		const query = manager
			.createQueryBuilder(TriggerEventKey, 'row')
			.addSelect(
				`CASE WHEN "row"."expiresAt" <= ${dbClockNowLiteral(this.isPostgres)} THEN 1 ELSE 0 END`,
				'expired',
			)
			.where('"row"."key" = :key', { key: claim.key });
		// SQLite has one write connection, so only Postgres needs the row lock.
		if (this.isPostgres) query.setLock('pessimistic_write');
		const { entities, raw } = await query.getRawAndEntities<{ expired: number | string }>();
		const row = entities[0];
		if (!row) return undefined;

		const takeOver = async (): Promise<ClaimResult> => {
			const claimId = randomUUID();
			await this.takeOver(manager, claim, row.executionId, claimId);
			return { kind: 'claimed', claimId };
		};

		if (claim.redelivered === false) return await takeOver();
		if (Number(raw[0]?.expired) === 1) return await takeOver();

		const ownerStatus = row.executionId
			? await this.findOwnerStatus(manager, row.executionId)
			: undefined;
		const ownerGone = row.executionId !== undefined && row.executionId !== null && !ownerStatus;

		const finalStatus =
			row.status ??
			(isTerminalExecutionStatus(ownerStatus) && ownerStatus !== 'crashed' ? ownerStatus : null);
		if (finalStatus !== null) {
			if (isTerminalExecutionStatus(finalStatus) && claim.acceptedStatuses.has(finalStatus)) {
				return { kind: 'duplicate', outcome: 'succeeded' };
			}
			return await takeOver();
		}
		if (ownerGone || ownerStatus === 'crashed') return await takeOver();
		return { kind: 'duplicate', outcome: 'in-progress' };
	}

	private async findOwnerStatus(
		manager: EntityManager,
		executionId: string,
	): Promise<ExecutionStatus | undefined> {
		// A non-integer id cannot match an execution row, so the owner counts as gone.
		if (!/^\d+$/.test(executionId) || !Number.isSafeInteger(Number(executionId))) return undefined;
		const execution = await manager.findOne(ExecutionEntity, {
			where: { id: executionId },
			select: ['id', 'status'],
			withDeleted: true,
		});
		return execution?.status;
	}

	/** Gives the key to a new claim; throws when the old owner no longer holds the key. */
	private async takeOver(
		manager: EntityManager,
		claim: NormalisedTriggerEventKeyClaim,
		previousOwner: string | null | undefined,
		claimId: string,
	): Promise<void> {
		const query = manager
			.createQueryBuilder()
			.update(TriggerEventKey)
			.set({
				executionId: null,
				claimId,
				status: null,
				windowSeconds: claim.windowSeconds,
				expiresAt: () => dbStatementStartPlusMsLiteral(this.isPostgres, CLAIM_TIMEOUT_MS),
			})
			.where('"key" = :key', { key: claim.key });
		// Match the old owner, so that the take-over never replaces an owner that another claim set.
		if (previousOwner === undefined || previousOwner === null) {
			query.andWhere('"executionId" IS NULL');
		} else {
			query.andWhere('"executionId" = :previousOwner', { previousOwner });
		}
		const result = await query.execute();
		if (!result.affected) {
			throw new UnexpectedError('Trigger event key take-over matched no row');
		}
	}
}
