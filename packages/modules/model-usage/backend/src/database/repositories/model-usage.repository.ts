import {
	BaseRepository,
	CredentialsEntity,
	ExecutionEntity,
	type OperationContext,
	Person,
	Project,
	TransactionRunner,
	WorkflowEntity,
	WorkflowPublishHistory,
} from '@n8n/db';
import { Service } from '@n8n/di';
import {
	type BaseEntity,
	DataSource,
	type EntityManager,
	In,
	IsNull,
	LessThan,
	MoreThan,
	MoreThanOrEqual,
	QueryFailedError,
	type SelectQueryBuilder,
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

// The read types below are apart from the API types, so the repository does not depend on the
// API. The service passes API values in, so the compiler checks that the two match.

/** Calls that finished in this range: `from` included, `to` excluded. */
export type TimeRange = { from: Date; to: Date };

export type CallSortKey =
	| 'finishedAt'
	| 'estimatedCostUsd'
	| 'durationMs'
	| 'inputTokens'
	| 'outputTokens'
	| 'provider'
	| 'model';

export type TopGroup = 'workflow' | 'agent' | 'user' | 'credential' | 'model';

export interface UsageTotals {
	calls: number;
	/** Calls without an estimated cost. They are left out of `costUsd`. */
	unpricedCalls: number;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	costUsd: number;
}

/** A stored call, with the names of its workflow, project, users and credential. */
export type CallWithNames = Omit<ModelUsageEntity, keyof BaseEntity> & {
	workflowName: string | null;
	projectName: string | null;
	userEmail: string | null;
	accountableUserEmail: string | null;
	credentialName: string | null;
};

/**
 * The tables that give names, by their query alias: `usr` is the user who made the call, and
 * `payer` the user who pays for it.
 */
type NameTable = 'wf' | 'proj' | 'usr' | 'payer' | 'cred';

/**
 * How the summary keys and labels each group, and the table that gives its label. `where` keeps
 * only the calls that have the grouped target, so no list holds an empty group.
 */
const GROUP_COLUMNS: Record<
	TopGroup,
	{ key: string; label?: string; where?: string; names?: NameTable }
> = {
	workflow: {
		key: 'usage.workflowId',
		label: 'wf.name',
		where: 'usage.workflowId IS NOT NULL',
		names: 'wf',
	},
	// No label here: agents are in a table of another module. The service adds their names.
	// Agents only: calls of the n8n Assistant also name its system agent, and count as Assistant calls.
	agent: {
		key: 'usage.agentId',
		where: "usage.agentId IS NOT NULL AND usage.callerType = 'agent'",
	},
	// The user who pays: the publisher of the workflow for a production run.
	user: {
		// Cast: the column is a uuid on Postgres.
		key: 'CAST(usage.accountableUserId AS VARCHAR)',
		label: 'payer.email',
		where: 'usage.accountableUserId IS NOT NULL',
		names: 'payer',
	},
	// A call that n8n pays for has no credential, so it counts as `managed:<managedBy>`.
	credential: {
		key: "COALESCE(usage.credentialId, 'managed:' || usage.managedBy)",
		label: 'cred.name',
		where: '(usage.credentialId IS NOT NULL OR usage.managedBy IS NOT NULL)',
		names: 'cred',
	},
	model: {
		key: "usage.provider || '/' || usage.model",
		label: "usage.provider || '/' || usage.model",
	},
};

const TOTAL_COLUMNS: Array<[keyof UsageTotals, string]> = [
	['calls', 'COUNT(*)'],
	['unpricedCalls', 'SUM(CASE WHEN usage.estimatedCostUsd IS NULL THEN 1 ELSE 0 END)'],
	['inputTokens', 'SUM(usage.inputTokens)'],
	['outputTokens', 'SUM(usage.outputTokens)'],
	['cacheReadTokens', 'SUM(usage.cacheReadTokens)'],
	// COALESCE: a group of calls without a price sums to NULL.
	['costUsd', 'COALESCE(SUM(usage.estimatedCostUsd), 0)'],
];

const CALL_SORT_COLUMNS: Record<CallSortKey, string> = {
	finishedAt: 'usage.finishedAt',
	estimatedCostUsd: 'usage.estimatedCostUsd',
	durationMs: 'usage.durationMs',
	inputTokens: 'usage.inputTokens',
	outputTokens: 'usage.outputTokens',
	provider: 'usage.provider',
	model: 'usage.model',
};

/**
 * Sort keys whose column can be empty. Empty values sort last, in both directions and on both
 * databases. Only these: on a NOT NULL column, `NULLS LAST` keeps Postgres from using an index.
 */
const NULLABLE_SORT_KEYS: CallSortKey[] = ['estimatedCostUsd', 'durationMs'];

/** Sums are text on Postgres and can be NULL for no rows, so each one is read as a number. */
const toTotals = (raw: Record<string, unknown>): UsageTotals => ({
	calls: Number(raw.calls ?? 0),
	unpricedCalls: Number(raw.unpricedCalls ?? 0),
	inputTokens: Number(raw.inputTokens ?? 0),
	outputTokens: Number(raw.outputTokens ?? 0),
	cacheReadTokens: Number(raw.cacheReadTokens ?? 0),
	costUsd: Number(raw.costUsd ?? 0),
});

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
	 * One page of the calls in the range, with the names of their workflow, project, user and
	 * credential, and the count of all calls in the range. The page is chosen from the
	 * `model_usage` columns alone; the names are joined for that page only. The count and the page
	 * are two reads, so a call written or pruned between them can make the last page shorter.
	 */
	async listCalls(
		{
			skip,
			take,
			sortBy,
			sortOrder,
			...range
		}: TimeRange & {
			skip: number;
			take: number;
			sortBy: CallSortKey;
			sortOrder: 'asc' | 'desc';
		},
		ctx: OperationContext,
	): Promise<{ count: number; items: CallWithNames[] }> {
		const manager = this.table.managerFor(ctx);
		const count = await this.inRange(manager, range).getCount();
		const nulls = NULLABLE_SORT_KEYS.includes(sortBy) ? 'NULLS LAST' : undefined;
		const page = await this.inRange(manager, range)
			.select('usage.callId', 'callId')
			.orderBy(CALL_SORT_COLUMNS[sortBy], sortOrder === 'asc' ? 'ASC' : 'DESC', nulls)
			// A stable order, so a page never repeats or skips a call.
			.addOrderBy('usage.callId', 'DESC')
			.offset(skip)
			.limit(take)
			.getRawMany<{ callId: string }>();
		const callIds = page.map((row) => row.callId);
		if (callIds.length === 0) return { count, items: [] };

		const { entities, raw } = await this.withNames(
			manager.createQueryBuilder(ModelUsageEntity, 'usage'),
		)
			.where('usage.callId IN (:...callIds)', { callIds })
			.addSelect('wf.name', 'workflowName')
			.addSelect('proj.name', 'projectName')
			.addSelect('usr.email', 'userEmail')
			.addSelect('payer.email', 'accountableUserEmail')
			.addSelect('cred.name', 'credentialName')
			.getRawAndEntities<Record<string, string | null>>();
		const callsById = new Map(
			entities.map((call, index): [string, CallWithNames] => [
				call.callId,
				{
					...call,
					workflowName: raw[index]?.workflowName ?? null,
					projectName: raw[index]?.projectName ?? null,
					userEmail: raw[index]?.userEmail ?? null,
					accountableUserEmail: raw[index]?.accountableUserEmail ?? null,
					credentialName: raw[index]?.credentialName ?? null,
				},
			]),
		);
		// The name query has no order: the page keeps the order of the page query.
		const items = callIds.flatMap((callId) => callsById.get(callId) ?? []);
		return { count, items };
	}

	/** The totals of each UTC day with calls, oldest first. Their sum is the total of the range. */
	async dailyTotals(
		range: TimeRange,
		ctx: OperationContext,
	): Promise<Array<UsageTotals & { date: string }>> {
		const manager = this.table.managerFor(ctx);
		// Postgres reads a timestamptz in the session time zone, and formats a date in the session
		// date style, so it takes the UTC day and formats it itself. SQLite stores UTC and gives
		// `YYYY-MM-DD`.
		const day = this.isPostgres(manager)
			? "TO_CHAR(usage.finishedAt AT TIME ZONE 'UTC', 'YYYY-MM-DD')"
			: 'DATE(usage.finishedAt)';
		const rows = await this.withTotals(this.inRange(manager, range))
			.addSelect(day, 'date')
			.groupBy(day)
			.orderBy(day, 'ASC')
			.getRawMany<Record<string, unknown>>();
		return rows.map((raw) => ({ date: String(raw.date), ...toTotals(raw) }));
	}

	/** The `limit` most expensive entries of a group in the range, with their totals. */
	async totalsByGroup(
		{ groupBy, limit, ...range }: TimeRange & { groupBy: TopGroup; limit: number },
		ctx: OperationContext,
	): Promise<Array<UsageTotals & { key: string; label: string }>> {
		const manager = this.table.managerFor(ctx);
		const { key, label, where, names } = GROUP_COLUMNS[groupBy];
		// Only the table that names this group: SQLite does not drop joins that a query does not use.
		const query = this.withTotals(
			this.withNames(this.inRange(manager, range), names ? [names] : []),
		);
		if (where) query.andWhere(where);
		query
			.addSelect(key, 'key')
			.addSelect(label ? `COALESCE(${label}, '')` : "''", 'label')
			.groupBy(key);
		// A constant label stays out: Postgres refuses a constant in GROUP BY.
		if (label) query.addGroupBy(label);
		const rows = await query
			// TypeORM does not quote a plain alias in ORDER BY, and Postgres would lowercase it.
			.orderBy(manager.connection.driver.escape('costUsd'), 'DESC')
			.addOrderBy(manager.connection.driver.escape('calls'), 'DESC')
			// A stable order, so groups that tie keep their place from one request to the next.
			.addOrderBy(key, 'ASC')
			.limit(limit)
			.getRawMany<Record<string, unknown>>();
		return rows.map((raw) => ({
			key: String(raw.key),
			label: String(raw.label),
			...toTotals(raw),
		}));
	}

	/** The calls in the range. The `finishedAt` index serves it. */
	private inRange(manager: EntityManager, { from, to }: TimeRange) {
		return manager
			.createQueryBuilder(ModelUsageEntity, 'usage')
			.where('usage.finishedAt >= :from AND usage.finishedAt < :to', { from, to });
	}

	private withTotals(query: SelectQueryBuilder<ModelUsageEntity>) {
		query.select([]);
		for (const [alias, expression] of TOTAL_COLUMNS) query.addSelect(expression, alias);
		return query;
	}

	/** Joins the tables that give names, all of them unless `tables` limits them. */
	private withNames(
		query: SelectQueryBuilder<ModelUsageEntity>,
		tables: NameTable[] = ['wf', 'proj', 'usr', 'payer', 'cred'],
	) {
		if (tables.includes('wf')) query.leftJoin(WorkflowEntity, 'wf', 'wf.id = usage.workflowId');
		if (tables.includes('proj')) query.leftJoin(Project, 'proj', 'proj.id = usage.projectId');
		// `Person`, not `User`: the email is a column of people only, not of service accounts.
		if (tables.includes('usr')) query.leftJoin(Person, 'usr', 'usr.id = usage.userId');
		if (tables.includes('payer')) {
			query.leftJoin(Person, 'payer', 'payer.id = usage.accountableUserId');
		}
		if (tables.includes('cred')) {
			query.leftJoin(CredentialsEntity, 'cred', 'cred.id = usage.credentialId');
		}
		return query;
	}

	private isPostgres(manager: EntityManager) {
		return manager.connection.options.type === 'postgres';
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
