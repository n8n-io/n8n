import {
	BaseRepository,
	ExecutionEntity,
	type OperationContext,
	TransactionRunner,
	WorkflowPublishHistory,
} from '@n8n/db';
import { Service } from '@n8n/di';
import {
	type BaseEntity,
	DataSource,
	In,
	IsNull,
	LessThan,
	MoreThan,
	MoreThanOrEqual,
	QueryFailedError,
} from '@n8n/typeorm';

import { ModelUsageEntity } from '../entities/model-usage.entity';

/** About 15,500 parameters for each insert: below the limits of Postgres and SQLite. */
const INSERT_CHUNK_SIZE = 500;

/** Rows in one price update: three parameters for each row. */
export const SET_PRICES_CHUNK_SIZE = 200;

type RequiredColumns = 'callId' | 'finishedAt' | 'callerType' | 'provider' | 'model';

/** A row to insert. Columns left out get NULL, or their default in the migration. */
export type NewModelUsageRow = Pick<ModelUsageEntity, RequiredColumns> &
	Partial<Omit<ModelUsageEntity, RequiredColumns | keyof BaseEntity>>;

/** A call without a price, with the columns that its price depends on. */
export type UnpricedRow = Pick<
	ModelUsageEntity,
	| 'callId'
	| 'provider'
	| 'model'
	| 'finishedAt'
	| 'inputTokens'
	| 'outputTokens'
	| 'cacheReadTokens'
	| 'cacheWriteTokens'
	| 'cacheWriteLongTtlTokens'
	| 'units'
>;

/** The estimated cost in USD of one stored call. */
export type CallPrice = { callId: string; estimatedCostUsd: number };

/** The workflow version that an execution runs. */
export type WorkflowVersion = { workflowId: string; versionId: string };

/** A key that identifies a workflow version. */
export function versionKey({ workflowId, versionId }: WorkflowVersion) {
	return `${workflowId}:${versionId}`;
}

/**
 * Whether the database refuses a row for good, such as a value too long for its column. Writing
 * it again fails again, so the row is dropped instead.
 */
export function isRefusedRow(error: unknown) {
	if (!(error instanceof QueryFailedError)) return false;
	const driverError: unknown = error.driverError;
	if (typeof driverError !== 'object' || driverError === null || !('code' in driverError)) {
		return false;
	}
	const { code } = driverError;
	if (typeof code !== 'string') return false;
	// Postgres: data exceptions (class 22) and constraint violations (class 23). SQLite: constraints.
	return code.startsWith('22') || code.startsWith('23') || code.startsWith('SQLITE_CONSTRAINT');
}

class ModelUsageTable extends BaseRepository<ModelUsageEntity> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ModelUsageEntity, dataSource.manager, transactionRunner);
	}
}

/** The only reader and writer of `model_usage`. */
@Service()
export class ModelUsageRepository {
	private readonly table: ModelUsageTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new ModelUsageTable(dataSource, transactionRunner);
	}

	/**
	 * Inserts the rows in chunks. A row whose `callId` is already stored is skipped, because
	 * two capture points that see the same call report the same `callId`.
	 */
	async insertIgnoringDuplicates(
		rows: readonly NewModelUsageRow[],
		ctx: OperationContext,
	): Promise<void> {
		const manager = this.table.managerFor(ctx);

		for (let offset = 0; offset < rows.length; offset += INSERT_CHUNK_SIZE) {
			await manager
				.createQueryBuilder()
				.insert()
				.into(ModelUsageEntity)
				.values(rows.slice(offset, offset + INSERT_CHUNK_SIZE))
				// Both drivers render ON CONFLICT DO NOTHING, which skips unique conflicts only.
				.orIgnore()
				.updateEntity(false)
				.execute();
		}
	}

	/**
	 * The workflow version of each execution that has one. Deleted executions are included: a run
	 * that does not save its data is deleted when it ends, before its calls are written.
	 */
	async findWorkflowVersions(
		executionIds: readonly string[],
		ctx: OperationContext,
	): Promise<Map<string, WorkflowVersion>> {
		const versions = new Map<string, WorkflowVersion>();
		// Execution IDs are numbers in the database: another value would fail the whole query.
		const ids = executionIds.filter((id) => /^\d+$/.test(id));
		if (ids.length === 0) return versions;

		const executions = await this.table.managerFor(ctx).find(ExecutionEntity, {
			select: ['id', 'workflowId', 'workflowVersionId'],
			where: { id: In(ids) },
			withDeleted: true,
		});
		for (const { id, workflowId, workflowVersionId } of executions) {
			if (workflowVersionId) versions.set(id, { workflowId, versionId: workflowVersionId });
		}
		return versions;
	}

	/**
	 * The user who published each version: the user of the latest activation of that exact
	 * version. A version without an activation, or whose latest activation has no user, is left out.
	 */
	async findPublishers(
		versions: readonly WorkflowVersion[],
		ctx: OperationContext,
	): Promise<Map<string, string>> {
		const publishers = new Map<string, string>();
		if (versions.length === 0) return publishers;

		const wanted = new Set(versions.map(versionKey));
		const activations = await this.table.managerFor(ctx).find(WorkflowPublishHistory, {
			select: ['id', 'workflowId', 'versionId', 'userId'],
			where: {
				event: 'activated',
				workflowId: In([...new Set(versions.map(({ workflowId }) => workflowId))]),
				versionId: In([...new Set(versions.map(({ versionId }) => versionId))]),
			},
			order: { id: 'DESC' },
		});

		const seen = new Set<string>();
		for (const { workflowId, versionId, userId } of activations) {
			if (!versionId) continue;
			const key = versionKey({ workflowId, versionId });
			// The rows come newest first: only the first row of a version counts.
			if (!wanted.has(key) || seen.has(key)) continue;
			seen.add(key);
			if (userId) publishers.set(key, userId);
		}
		return publishers;
	}

	/**
	 * Deletes up to `limit` of the oldest calls that finished before `cutoff`, and returns how
	 * many it deleted. Call it again until it returns less than `limit`.
	 */
	async deleteFinishedBefore(cutoff: Date, limit: number, ctx: OperationContext): Promise<number> {
		const manager = this.table.managerFor(ctx);

		// Select first, so one delete never holds more than `limit` rows. The finishedAt index serves it.
		const expired = await manager.find(ModelUsageEntity, {
			select: { callId: true },
			where: { finishedAt: LessThan(cutoff) },
			order: { finishedAt: 'ASC' },
			take: limit,
		});
		if (expired.length === 0) return 0;

		const { affected } = await manager.delete(ModelUsageEntity, {
			callId: In(expired.map(({ callId }) => callId)),
		});
		return affected ?? 0;
	}

	/**
	 * Up to `limit` calls without a price that finished at or after `since`, in call ID order,
	 * after the call `afterCallId`. To read all of them, pass the last call ID of each page.
	 */
	async findUnpriced(
		since: Date,
		limit: number,
		afterCallId: string | undefined,
		ctx: OperationContext,
	): Promise<UnpricedRow[]> {
		return await this.table.managerFor(ctx).find(ModelUsageEntity, {
			// A list, not an object: in the object form, the JSON column `units` takes a nested select.
			select: [
				'callId',
				'provider',
				'model',
				'finishedAt',
				'inputTokens',
				'outputTokens',
				'cacheReadTokens',
				'cacheWriteTokens',
				'cacheWriteLongTtlTokens',
				'units',
			],
			// `IsNull()` is a literal `IS NULL`, not a parameter, so the partial index on calls
			// without a price serves this query in call ID order.
			where: {
				estimatedCostUsd: IsNull(),
				finishedAt: MoreThanOrEqual(since),
				...(afterCallId !== undefined && { callId: MoreThan(afterCallId) }),
			},
			order: { callId: 'ASC' },
			take: limit,
		});
	}

	/**
	 * Stores the cost of calls without a price, with one statement for each chunk, and returns how
	 * many it priced. A call that has a price is never changed, also when another write priced it first.
	 */
	async setMissingPrices(prices: readonly CallPrice[], ctx: OperationContext): Promise<number> {
		const manager = this.table.managerFor(ctx);
		// An UPDATE has no alias, so the camelCase columns are quoted by hand.
		const callIdColumn = manager.connection.driver.escape('callId');
		const costColumn = manager.connection.driver.escape('estimatedCostUsd');

		let priced = 0;
		for (let offset = 0; offset < prices.length; offset += SET_PRICES_CHUNK_SIZE) {
			const chunk = prices.slice(offset, offset + SET_PRICES_CHUNK_SIZE);
			// The cast types each parameter on Postgres, which would read it as text.
			const cases = chunk
				.map((_, index) => `WHEN :id${index} THEN CAST(:cost${index} AS DOUBLE PRECISION)`)
				.join(' ');
			const parameters = Object.fromEntries(
				chunk.flatMap(({ callId, estimatedCostUsd }, index) => [
					[`id${index}`, callId],
					[`cost${index}`, estimatedCostUsd],
				]),
			);

			const { affected } = await manager
				.createQueryBuilder()
				.update(ModelUsageEntity)
				.set({ estimatedCostUsd: () => `CASE ${callIdColumn} ${cases} END` })
				.where(`${callIdColumn} IN (:...callIds)`, { callIds: chunk.map(({ callId }) => callId) })
				.andWhere(`${costColumn} IS NULL`)
				.setParameters(parameters)
				.execute();
			priced += affected ?? 0;
		}
		return priced;
	}
}
