import { DatabaseConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import { UnexpectedError, UserError } from '@n8n/errors';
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
import { idStringifier } from '../utils/transformers';
import {
	dbNowLiteral,
	dbNowPlusColumnSecondsLiteral,
	dbNowPlusMsLiteral,
} from '../utils/dialect-time';
import { BaseRepository } from './base-repository';

export const TRIGGER_EVENT_KEY_PRUNE_GRACE_MS = 10 * Time.minutes.toMilliseconds;

const MAX_KEY_LENGTH = 255;
const MAX_WINDOW_SECONDS = 3600;

export interface NormalisedTriggerEventKeyClaim {
	key: string;
	workflowId: string;
	windowSeconds: number;
	acceptedStatuses: ReadonlySet<TerminalExecutionStatus>;
	redelivered?: boolean;
}

export function normaliseTriggerEventKeyClaim(
	input: TriggerEventKeyClaim,
): NormalisedTriggerEventKeyClaim {
	if (input.key.length === 0) {
		throw new UserError('The trigger event key must not be empty');
	}
	if (input.key.length > MAX_KEY_LENGTH) {
		throw new UserError(
			`The trigger event key must not be longer than ${MAX_KEY_LENGTH} characters`,
		);
	}
	if (!Number.isInteger(input.windowSeconds) || input.windowSeconds <= 0) {
		throw new UserError('The trigger event key window must be a positive whole number of seconds');
	}
	const requested: readonly ExecutionStatus[] = input.acceptedStatuses ?? ['success'];
	const acceptedStatuses = new Set<TerminalExecutionStatus>();
	for (const status of requested) {
		if (isTerminalExecutionStatus(status) && status !== 'crashed') acceptedStatuses.add(status);
	}
	return {
		key: input.key,
		workflowId: input.workflowId,
		windowSeconds: Math.min(input.windowSeconds, MAX_WINDOW_SECONDS),
		acceptedStatuses,
		redelivered: input.redelivered,
	};
}

export type ClaimResult =
	| { kind: 'claimed' }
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

	async claim(input: TriggerEventKeyClaim, ctx: OperationContext): Promise<ClaimResult> {
		const claim = normaliseTriggerEventKeyClaim(input);
		for (let attempt = 0; attempt < 2; attempt++) {
			if (await this.insertNew(ctx, claim)) return { kind: 'claimed' };
			const result = await this.table.runInTransaction(
				ctx,
				async (manager) => await this.resolveConflict(manager, claim),
			);
			if (result) return result;
		}
		throw new UnexpectedError('Trigger event key row vanished twice during claim');
	}

	async setOwner(key: string, executionId: string, ctx: OperationContext): Promise<void> {
		const result = await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(TriggerEventKey)
			.set({ executionId })
			.where('"key" = :key AND "executionId" IS NULL', { key })
			.execute();
		if (!result.affected) {
			throw new UnexpectedError('Trigger event key row has no free owner slot');
		}
	}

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
				expiresAt: () => dbNowPlusColumnSecondsLiteral(this.isPostgres, '"windowSeconds"'),
			})
			.where('"executionId" = :executionId', { executionId: idStringifier.to(executionId) })
			.execute();
	}

	async deleteExpired(batchSize: number, ctx: OperationContext): Promise<number> {
		const manager = this.table.managerFor(ctx);
		const cutoff = dbNowPlusMsLiteral(this.isPostgres, -TRIGGER_EVENT_KEY_PRUNE_GRACE_MS);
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
			.andWhere(`"expiresAt" < ${cutoff}`)
			.execute();
		return result.affected ?? 0;
	}

	private async insertNew(
		ctx: OperationContext,
		claim: NormalisedTriggerEventKeyClaim,
	): Promise<boolean> {
		const manager = this.table.managerFor(ctx);
		const ownQueryRunner = manager.queryRunner
			? undefined
			: this.table.manager.connection.createQueryRunner();
		const queryRunner = manager.queryRunner ?? ownQueryRunner;
		if (queryRunner === undefined) {
			throw new UnexpectedError('Trigger event key claim has no query runner');
		}
		try {
			const query = manager
				.createQueryBuilder()
				.insert()
				.into(TriggerEventKey)
				.values({
					key: claim.key,
					workflowId: claim.workflowId,
					executionId: null,
					status: null,
					windowSeconds: claim.windowSeconds,
					expiresAt: () => dbNowPlusMsLiteral(this.isPostgres, claim.windowSeconds * 1000),
				})
				.orIgnore();
			if (this.isPostgres) query.returning('"key"');
			const [sql, parameters] = query.getQueryAndParameters();
			const result = await queryRunner.query(sql, parameters, true);
			return (result.affected ?? 0) > 0;
		} finally {
			await ownQueryRunner?.release();
		}
	}

	private async resolveConflict(
		manager: EntityManager,
		claim: NormalisedTriggerEventKeyClaim,
	): Promise<ClaimResult | undefined> {
		const query = manager
			.createQueryBuilder(TriggerEventKey, 'row')
			.addSelect(
				`CASE WHEN "row"."expiresAt" <= ${dbNowLiteral(this.isPostgres)} THEN 1 ELSE 0 END`,
				'expired',
			)
			.where('"row"."key" = :key', { key: claim.key });
		if (this.isPostgres) query.setLock('pessimistic_write');
		const { entities, raw } = await query.getRawAndEntities<{ expired: number | string }>();
		const row = entities[0];
		if (!row) return undefined;

		const takeOver = async (): Promise<ClaimResult> => {
			await this.takeOver(manager, claim, row.executionId);
			return { kind: 'claimed' };
		};

		if (claim.redelivered === false) return await takeOver();
		if (Number(raw[0]?.expired) === 1) return await takeOver();

		const ownerStatus = row.executionId
			? (
					await manager.findOne(ExecutionEntity, {
						where: { id: row.executionId },
						select: ['id', 'status'],
						withDeleted: true,
					})
				)?.status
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

	private async takeOver(
		manager: EntityManager,
		claim: NormalisedTriggerEventKeyClaim,
		previousOwner: string | null | undefined,
	): Promise<void> {
		const query = manager
			.createQueryBuilder()
			.update(TriggerEventKey)
			.set({
				executionId: null,
				status: null,
				windowSeconds: claim.windowSeconds,
				expiresAt: () => dbNowPlusMsLiteral(this.isPostgres, claim.windowSeconds * 1000),
			})
			.where('"key" = :key', { key: claim.key });
		if (previousOwner === undefined || previousOwner === null) {
			query.andWhere('"executionId" IS NULL');
		} else {
			query.andWhere('"executionId" = :previousOwner', {
				previousOwner: idStringifier.to(previousOwner),
			});
		}
		const result = await query.execute();
		if (!result.affected) {
			throw new UnexpectedError('Trigger event key take-over matched no row');
		}
	}
}
