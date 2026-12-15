import { isValidTimeZone } from '@n8n/api-types';
import { GlobalConfig } from '@n8n/config';
import type { OperationContext, User } from '@n8n/db';
import {
	BaseRepository,
	DbLock,
	DbLockService,
	parseListQuerySortBy,
	sql,
	SharedWorkflowRepository,
	toDialectQuery,
	TransactionRunner,
} from '@n8n/db';
import { Container, Service } from '@n8n/di';
import type { EntityManager, SelectQueryBuilder } from '@n8n/typeorm';
import { DataSource, LessThanOrEqual } from '@n8n/typeorm';
import { DateTime } from 'luxon';
import { UnexpectedError } from '@n8n/errors';
import { z } from 'zod/v3';

import {
	getDateRangesCommonTableExpressionQuery,
	getDateRangesSelectQuery,
	getUtcOffsetSegments,
	type UtcOffsetSegment,
} from './insights-by-period-query.helper';
import { InsightsByPeriod } from './insights-by-period.entity';
import { InsightsRaw } from './insights-raw.entity';
import type { HourlyDelta, PeriodUnit, TypeUnitNumber, ByTimeInsightType } from './insights-shared';
import { FOLD_ROWS_PER_STATEMENT, PeriodUnitToNumber, TypeToNumber } from './insights-shared';

const dbType = Container.get(GlobalConfig).database.type;
const displayTypeName = {
	[TypeToNumber.success]: 'succeeded',
	[TypeToNumber.failure]: 'failed',
	[TypeToNumber.runtime_ms]: 'runTime',
	[TypeToNumber.time_saved_min]: 'timeSaved',
};

const summaryParser = z
	.object({
		period: z.enum(['previous', 'current']),
		type: z.union([
			z.literal(TypeToNumber.time_saved_min),
			z.literal(TypeToNumber.runtime_ms),
			z.literal(TypeToNumber.success),
			z.literal(TypeToNumber.failure),
			z.literal(TypeToNumber.billable),
		]),

		// depending on db engine, sum(value) can be a number or a string - because of big numbers
		total_value: z.union([z.number(), z.string()]),
	})
	.array();

const aggregatedInsightsByWorkflowParser = z
	.object({
		workflowId: z.string().nullable(),
		workflowName: z.string(),
		projectId: z.string().nullable(),
		projectName: z.string(),
		total: z.union([z.number(), z.string()]).transform((value) => Number(value)),
		succeeded: z.union([z.number(), z.string()]).transform((value) => Number(value)),
		failed: z.union([z.number(), z.string()]).transform((value) => Number(value)),
		failureRate: z.union([z.number(), z.string()]).transform((value) => Number(value)),
		runTime: z.union([z.number(), z.string()]).transform((value) => Number(value)),
		averageRunTime: z.union([z.number(), z.string()]).transform((value) => Number(value)),
		timeSaved: z.union([z.number(), z.string()]).transform((value) => Number(value)),
	})
	.array();

const optionalNumberLike = z
	.union([z.number(), z.string()])
	.optional()
	.transform((value) => (value !== undefined ? Number(value) : undefined));

/**
 * Parses a raw `periodStart` (a `Date` on Postgres, a SQL datetime string on SQLite) into a UTC ISO
 * string. `zone` is the zone of the SQLite wall-clock value: UTC for stored rows, the caller's
 * zone for buckets that `getPeriodStartExpr` truncates in local time. Postgres returns instants,
 * so `zone` does not apply to them.
 */
const makePeriodStartParser = (zone = 'utc') =>
	z.union([z.date(), z.string()]).transform((value): string => {
		if (value instanceof Date) {
			return value.toISOString();
		}

		const parsedDatetime = DateTime.fromSQL(value.toString(), { zone });
		if (parsedDatetime.isValid) {
			return parsedDatetime.toUTC().toISO() ?? new Date(value).toISOString();
		}

		return new Date(value).toISOString();
	});

const periodStartParser = makePeriodStartParser();

const makeAggregatedInsightsByTimeParser = (zone?: string) =>
	z
		.object({
			periodStart: makePeriodStartParser(zone),
			runTime: optionalNumberLike,
			succeeded: optionalNumberLike,
			failed: optionalNumberLike,
			timeSaved: optionalNumberLike,
		})
		.array();

const dailyBillableExecutionsParser = z
	.object({
		periodStart: periodStartParser,
		billable: z.union([z.number(), z.string()]).transform((value) => Number(value)),
	})
	.transform(({ periodStart, billable }) => ({ day: periodStart.slice(0, 10), billable }))
	.array();

type CallerTimeZone = { name: string; offsetSegments: UtcOffsetSegment[] };

/**
 * Identifies a caller whose insights must be limited to the workflows they can
 * read.
 */
export type InsightsAccessFilter = {
	user: User;
	projectRoles: string[];
	workflowRoles: string[];
};

// File-private. Never exported, never registered with DI.
class InsightsByPeriodTable extends BaseRepository<InsightsByPeriod> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(InsightsByPeriod, dataSource.manager, transactionRunner);
	}
}

@Service()
export class InsightsByPeriodRepository {
	private readonly table: InsightsByPeriodTable;

	private isRunningCompaction = false;

	constructor(
		dataSource: DataSource,
		transactionRunner: TransactionRunner,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly dbLockService: DbLockService,
	) {
		this.table = new InsightsByPeriodTable(dataSource, transactionRunner);
	}

	/** Each key occurs once. Add to prior batches and any rows from raw compaction. */
	async addHourlyDeltas(deltas: readonly HourlyDelta[], ctx: OperationContext): Promise<void> {
		const manager = this.table.managerFor(ctx);
		const table = manager.connection.driver.escape(this.table.metadata.tableName);
		const isPostgres = dbType === 'postgresdb';
		const key = '"metaId", "type", "periodUnit", "periodStart"';
		for (let start = 0; start < deltas.length; start += FOLD_ROWS_PER_STATEMENT) {
			const batch = deltas.slice(start, start + FOLD_ROWS_PER_STATEMENT);
			const params: Array<string | number | Date> = [];
			const values = batch.map(({ metaId, type, periodStart, value }) => {
				// SQLite compares timestamps as text. Match raw compaction, including milliseconds.
				const hour = isPostgres
					? periodStart
					: periodStart.toISOString().replace('T', ' ').replace('Z', '');
				const first = params.length + 1;
				params.push(metaId, TypeToNumber[type], hour, value.toString());
				return `($${first}, $${first + 1}, ${PeriodUnitToNumber.hour}, $${first + 2}, $${first + 3})`;
			});
			const query = toDialectQuery(
				isPostgres,
				`INSERT INTO ${table} (${key}, "value") VALUES ${values.join(', ')}
				ON CONFLICT (${key}) DO UPDATE SET "value" = ${table}."value" + EXCLUDED."value"`,
				params,
			);
			await manager.query(query.sql, query.params);
		}
	}

	private escapeField(fieldName: string, manager: EntityManager) {
		return manager.connection.driver.escape(fieldName);
	}

	/**
	 * Limits a query to insights for workflows the caller can read, by
	 * correlating against their workflow shares.
	 */
	private applyAccessFilter(
		qb: SelectQueryBuilder<InsightsByPeriod>,
		accessFilter: InsightsAccessFilter,
	) {
		// Ensure the metadata relation is joined, so we can correlate against workflowId
		if (!qb.expressionMap.joinAttributes.some((join) => join.alias.name === 'metadata')) {
			throw new UnexpectedError('The metadata relation must be joined before the access filter');
		}

		const subquery = this.sharedWorkflowRepository.buildSharedWorkflowIdsSubquery(
			accessFilter.user,
			{
				projectRoles: accessFilter.projectRoles,
				workflowRoles: accessFilter.workflowRoles,
			},
		);
		subquery.andWhere('"sw"."workflowId" = metadata."workflowId"');
		qb.andWhere(`EXISTS (${subquery.getQuery()})`).setParameters(subquery.getParameters());
	}

	private getPeriodFilterExpr(maxAgeInDays = 0) {
		// Database-specific period start expression to filter out data to compact by days matching the periodUnit
		let periodStartExpr = `date('now', '-${maxAgeInDays} days')`;
		if (dbType === 'postgresdb') {
			// Subtract days before converting back, so DST in the session zone cannot shift the cutoff
			periodStartExpr = `(DATE_TRUNC('day', NOW() AT TIME ZONE 'UTC') - INTERVAL '${maxAgeInDays} day') AT TIME ZONE 'UTC'`;
		}

		return periodStartExpr;
	}

	/**
	 * Builds the SQL expression that truncates `periodStart` to the start of its period bucket.
	 *
	 * @param callerTimeZone Caller timezone to bucket in. Omit to bucket in UTC, as compaction (whose
	 * boundaries define the stored period keys) and billable-execution counts do.
	 * When set, day/week boundaries follow the caller's local wall-clock (LIGO-808), so a
	 * positive-offset caller no longer gets an extra prior-day chart bar. `name` is the IANA zone;
	 * `offsetSegments` are that zone's UTC offsets over the queried range, used only for SQLite.
	 *
	 * On SQLite with a caller timezone, the expression yields the bucket start as a local wall-clock
	 * datetime. Parse it with `makePeriodStartParser(callerTimeZone.name)`.
	 */
	private getPeriodStartExpr(
		periodUnitToCompactInto: PeriodUnit,
		manager: EntityManager,
		callerTimeZone?: CallerTimeZone,
	) {
		// A bare DATE_TRUNC on timestamptz truncates in the session time zone, so always name one.
		// Postgres resolves the offset per row, so buckets stay exact across DST transitions.
		if (dbType === 'postgresdb') {
			// Re-check the zone so it cannot break out of the string literal
			const zone =
				callerTimeZone && isValidTimeZone(callerTimeZone.name) ? callerTimeZone.name : 'UTC';
			const periodField = this.escapeField('periodStart', manager);
			return `DATE_TRUNC('${periodUnitToCompactInto}', ${periodField} AT TIME ZONE '${zone}') AT TIME ZONE '${zone}'`;
		}

		if (!callerTimeZone) {
			return periodUnitToCompactInto === 'week'
				? "strftime('%Y-%m-%d 00:00:00.000', date(periodStart, '-6 days', 'weekday 1'))"
				: `strftime('%Y-%m-%d ${periodUnitToCompactInto === 'hour' ? '%H' : '00'}:00:00.000', periodStart)`;
		}

		// Truncating in UTC splits a caller-local day/week across two UTC buckets for non-UTC
		// callers (e.g. an extra prior-day chart bar for positive offsets, LIGO-808).
		// SQLite has no IANA timezone database. Shift each row into local wall-clock time with the
		// offset of its own DST segment, then truncate. The bucket start stays in local time: one
		// fixed offset cannot convert it back, because the offset at the bucket start can differ
		// from the offset of the rows in it.
		const offsetModifierExpr = this.getOffsetModifierExpr(callerTimeZone.offsetSegments);
		const localTruncatedExpr =
			periodUnitToCompactInto === 'week'
				? `date(periodStart, ${offsetModifierExpr}, '-6 days', 'weekday 1')`
				: `strftime('%Y-%m-%d ${periodUnitToCompactInto === 'hour' ? '%H' : '00'}:00:00', periodStart, ${offsetModifierExpr})`;

		return `strftime('%Y-%m-%d %H:%M:%f', ${localTruncatedExpr})`;
	}

	/** Builds a SQLite date modifier that shifts `periodStart` by the UTC offset of its segment. */
	private getOffsetModifierExpr(offsetSegments: UtcOffsetSegment[]) {
		const [firstSegment, ...laterSegments] = offsetSegments;
		const firstModifier = `'${firstSegment.offsetMinutes} minutes'`;
		if (laterSegments.length === 0) return firstModifier;

		const whenClauses = laterSegments
			.reverse()
			.map(
				({ fromUtc, offsetMinutes }) =>
					`WHEN periodStart >= '${fromUtc}' THEN '${offsetMinutes} minutes'`,
			);
		return `CASE ${whenClauses.join(' ')} ELSE ${firstModifier} END`;
	}

	private getPeriodInsightsBatchQuery(
		{
			periodUnitToCompactFrom,
			compactionBatchSize,
			maxAgeInDays,
		}: { periodUnitToCompactFrom: PeriodUnit; compactionBatchSize: number; maxAgeInDays: number },
		manager: EntityManager,
	) {
		const batchQuery = manager
			.createQueryBuilder(InsightsByPeriod, 'insightsByPeriod')
			.select(
				['id', 'metaId', 'type', 'periodStart', 'value'].map((fieldName) =>
					this.escapeField(fieldName, manager),
				),
			)
			.where(
				`${this.escapeField('periodUnit', manager)} = ${PeriodUnitToNumber[periodUnitToCompactFrom]}`,
			)
			.andWhere(
				`${this.escapeField('periodStart', manager)} < ${this.getPeriodFilterExpr(maxAgeInDays)}`,
			)
			.orderBy(this.escapeField('periodStart', manager), 'ASC')
			.limit(compactionBatchSize);

		// Lock each hour until we delete it to prevent loss of late increments.
		// Leave hours that another writer has locked for the next batch.
		if (dbType === 'postgresdb' && periodUnitToCompactFrom === 'hour') {
			batchQuery.setLock('pessimistic_write').setOnLocked('skip_locked');
		}

		return batchQuery;
	}

	private getAggregationQuery(periodUnit: PeriodUnit, manager: EntityManager) {
		// Get the start period expression depending on the period unit and database type
		const periodStartExpr = this.getPeriodStartExpr(periodUnit, manager);

		// Function to get the aggregation query
		const aggregationQuery = manager
			.createQueryBuilder()
			.select(this.escapeField('metaId', manager))
			.addSelect(this.escapeField('type', manager))
			.addSelect(PeriodUnitToNumber[periodUnit].toString(), 'periodUnit')
			.addSelect(periodStartExpr, 'periodStart')
			.addSelect(`SUM(${this.escapeField('value', manager)})`, 'value')
			.from('rows_to_compact', 'rtc')
			.groupBy(this.escapeField('metaId', manager))
			.addGroupBy(this.escapeField('type', manager))
			.addGroupBy(periodStartExpr);

		// After cutover, residual raw rows can update the same hours as the fold. Lock keys in fold order.
		if (dbType === 'postgresdb' && periodUnit === 'hour') {
			aggregationQuery
				.orderBy(this.escapeField('metaId', manager))
				.addOrderBy(this.escapeField('type', manager))
				.addOrderBy(periodStartExpr);
		}

		return aggregationQuery;
	}

	/**
	 * Compacts a batch of raw insights into hourly aggregates.
	 */
	// ponytail: compaction uses dbLockService.withLock instead of joining ctx.trx,
	// add when DbLockService joins an existing TransactionRunner context.
	async compactRawDataIntoHour(
		compactionBatchSize: number,
		ctx: OperationContext,
	): Promise<number> {
		const manager = this.table.managerFor(ctx);
		// ponytail: duplicate 10-line raw batch SELECT builder while InsightsRawRepository still keeps
		// its temporary getRawInsightsBatchQuery and getTableName; remove those copies in cleanup.
		const batchQuery = manager
			.createQueryBuilder(InsightsRaw, 'insightsRaw')
			.select(
				['id', 'metaId', 'type', 'value'].map((fieldName) => this.escapeField(fieldName, manager)),
			)
			.addSelect('timestamp', 'periodStart')
			.orderBy('timestamp', 'ASC')
			.addOrderBy('id', 'ASC')
			.limit(compactionBatchSize);

		return await this.compactSourceDataIntoInsightPeriod(
			{
				sourceBatchSql: batchQuery.getSql(),
				sourceTableName: manager.connection.getMetadata(InsightsRaw).tableName,
				periodUnitToCompactInto: 'hour',
			},
			manager,
		);
	}

	/**
	 * Compacts a batch of lower-granularity period insights into the target period unit.
	 */
	// ponytail: compaction uses dbLockService.withLock instead of joining ctx.trx,
	// add when DbLockService joins an existing TransactionRunner context.
	async compactPeriodDataIntoPeriod(
		{
			periodUnitToCompactFrom,
			periodUnitToCompactInto,
			compactionBatchSize,
			maxAgeInDays,
		}: {
			periodUnitToCompactFrom: PeriodUnit;
			periodUnitToCompactInto: PeriodUnit;
			compactionBatchSize: number;
			maxAgeInDays: number;
		},
		ctx: OperationContext,
	): Promise<number> {
		const manager = this.table.managerFor(ctx);
		const sourceBatchSql = this.getPeriodInsightsBatchQuery(
			{ periodUnitToCompactFrom, compactionBatchSize, maxAgeInDays },
			manager,
		).getSql();

		return await this.compactSourceDataIntoInsightPeriod(
			{
				sourceBatchSql,
				sourceTableName: manager.connection.getMetadata(InsightsByPeriod).tableName,
				periodUnitToCompactInto,
			},
			manager,
		);
	}

	/**
	 * Compacts source data into the target period unit
	 */
	private async compactSourceDataIntoInsightPeriod(
		{
			sourceBatchSql,
			sourceTableName,
			periodUnitToCompactInto,
		}: {
			/**
			 * SQL query to get batch source data. Must return these fields: 'id', 'metaId', 'type', 'periodStart', 'value'.
			 */
			sourceBatchSql: string;

			/**
			 * The source table name to get source data from.
			 */
			sourceTableName: string;

			/**
			 * The new period unit to compact the data into.
			 */
			periodUnitToCompactInto: PeriodUnit;
		},
		manager: EntityManager,
	): Promise<number> {
		// Skip compaction if the process is already running
		if (this.isRunningCompaction) {
			return 0;
		}
		const targetTableName = manager.connection.getMetadata(InsightsByPeriod).tableName;
		this.isRunningCompaction = true;

		try {
			// Create temp table that only exists in this transaction for rows to compact
			const getBatchAndStoreInTemporaryTable = sql`
				CREATE TEMPORARY TABLE rows_to_compact AS
				${sourceBatchSql};
			`;

			const countBatch = sql`
				SELECT COUNT(*) ${this.escapeField('rowsInBatch', manager)} FROM rows_to_compact;
			`;

			const targetColumnNamesStr = ['metaId', 'type', 'periodUnit', 'periodStart']
				.map((param) => this.escapeField(param, manager))
				.join(', ');
			const targetColumnNamesWithValue = `${targetColumnNamesStr}, value`;

			// Function to get the aggregation query
			const aggregationQuery = this.getAggregationQuery(periodUnitToCompactInto, manager);

			// Insert or update aggregated data
			const insertQueryBase = sql`
				INSERT INTO ${targetTableName}
					(${targetColumnNamesWithValue})
				${aggregationQuery.getSql()}
			`;

			// Database-specific duplicate key logic
			const deduplicateQuery = sql`
				ON CONFLICT(${targetColumnNamesStr})
				DO UPDATE SET value = ${targetTableName}.value + excluded.value`;

			const upsertEvents = sql`
				${insertQueryBase}
				${deduplicateQuery}
			`;

			// Postgres can scan the primary index once for the batch instead of once per locked row.
			const deleteBatch =
				dbType === 'postgresdb'
					? sql`DELETE FROM ${sourceTableName} WHERE id = ANY(ARRAY(SELECT id FROM rows_to_compact));`
					: sql`DELETE FROM ${sourceTableName} WHERE id IN (SELECT id FROM rows_to_compact);`;

			// Clean up
			const dropTemporaryTable = sql`
				DROP TABLE rows_to_compact;
			`;

			// One batch transaction at a time across all instances.
			const result = await this.dbLockService.withLock(DbLock.INSIGHTS_COMPACTION, async (trx) => {
				await trx.query(getBatchAndStoreInTemporaryTable);

				await trx.query(upsertEvents);

				const rowsInBatch = await trx.query<[{ rowsInBatch: number | string }]>(countBatch);

				await trx.query(deleteBatch);
				await trx.query(dropTemporaryTable);

				return Number(rowsInBatch[0].rowsInBatch);
			});

			return result;
		} finally {
			this.isRunningCompaction = false;
		}
	}

	async getPreviousAndCurrentPeriodTypeAggregates(
		{
			startDate,
			endDate,
			projectId,
			timeZone,
			accessFilter,
		}: {
			projectId?: string;
			startDate: Date;
			endDate: Date;
			accessFilter?: InsightsAccessFilter;
			timeZone?: string;
		},
		ctx: OperationContext,
	): Promise<
		Array<{
			period: 'previous' | 'current';
			type: TypeUnitNumber;
			total_value: string | number;
		}>
	> {
		const cte = getDateRangesCommonTableExpressionQuery({ dbType, startDate, endDate, timeZone });

		const rawRowsQuery = this.table
			.managerFor(ctx)
			.createQueryBuilder(InsightsByPeriod, 'insights')
			.addCommonTableExpression(cte, 'date_ranges')
			.select(
				sql`
						CASE
							WHEN insights.periodStart >= date_ranges.start_date AND insights.periodStart < date_ranges.end_date
							THEN 'current'
							ELSE 'previous'
						END
					`,
				'period',
			)
			.addSelect('insights.type', 'type')
			.addSelect('SUM(value)', 'total_value')
			// Use a cross join with the CTE
			.innerJoin('date_ranges', 'date_ranges', '1=1')
			.where('insights.periodStart >= date_ranges.prev_start_date')
			.andWhere('insights.periodStart < date_ranges.end_date')
			// Group by both period and type
			.groupBy('period')
			.addGroupBy('insights.type');

		// If we're filtering by projectId or accessFilter, we need a metadata join to access projectId and workflowId.
		if (projectId || accessFilter) {
			rawRowsQuery.innerJoin('insights.metadata', 'metadata');
		}

		if (projectId) {
			rawRowsQuery.andWhere('metadata.projectId = :projectId', { projectId });
		}

		if (accessFilter) {
			this.applyAccessFilter(rawRowsQuery, accessFilter);
		}

		const rawRows = await rawRowsQuery.getRawMany();

		return summaryParser.parse(rawRows);
	}

	private async countInsightsByWorkflowGroups(
		rawRowsQuery: SelectQueryBuilder<InsightsByPeriod>,
		manager: EntityManager,
	): Promise<number> {
		const resultRow = await manager
			.createQueryBuilder()
			.select('COUNT(*)', 'count')
			.from(`(${rawRowsQuery.getQuery()})`, 'workflow_groups')
			.setParameters(rawRowsQuery.getParameters())
			.getRawOne<{ count: string | number }>();

		return Number(resultRow?.count ?? 0);
	}

	async getInsightsByWorkflow(
		{
			startDate,
			endDate,
			skip = 0,
			take = 20,
			sortBy = 'total:desc',
			projectId,
			timeZone,
			accessFilter,
		}: {
			skip?: number;
			take?: number;
			sortBy?: string;
			projectId?: string;
			startDate: Date;
			endDate: Date;
			timeZone?: string;
			accessFilter?: InsightsAccessFilter;
		},
		ctx: OperationContext,
	) {
		const { column: sortField, direction: sortOrder } = parseListQuerySortBy(sortBy);
		const sumOfExecutions = sql`SUM(CASE WHEN insights.type IN (${TypeToNumber.success.toString()}, ${TypeToNumber.failure.toString()}) THEN value ELSE 0 END)`;

		const cte = getDateRangesCommonTableExpressionQuery({ dbType, startDate, endDate, timeZone });
		const manager = this.table.managerFor(ctx);

		const rawRowsQuery = manager
			.createQueryBuilder(InsightsByPeriod, 'insights')
			.addCommonTableExpression(cte, 'date_ranges')
			.select([
				'metadata.workflowId AS "workflowId"',
				'metadata.workflowName AS "workflowName"',
				'metadata.projectId AS "projectId"',
				'metadata.projectName AS "projectName"',
				`SUM(CASE WHEN insights.type = ${TypeToNumber.success} THEN value ELSE 0 END) AS "${displayTypeName[TypeToNumber.success]}"`,
				`SUM(CASE WHEN insights.type = ${TypeToNumber.failure} THEN value ELSE 0 END) AS "${displayTypeName[TypeToNumber.failure]}"`,
				`SUM(CASE WHEN insights.type IN (${TypeToNumber.success}, ${TypeToNumber.failure}) THEN value ELSE 0 END) AS "total"`,
				sql`CASE
								WHEN ${sumOfExecutions} = 0 THEN 0
								ELSE 1.0 * SUM(CASE WHEN insights.type = ${TypeToNumber.failure.toString()} THEN value ELSE 0 END) / ${sumOfExecutions}
							END AS "failureRate"`,
				`SUM(CASE WHEN insights.type = ${TypeToNumber.runtime_ms} THEN value ELSE 0 END) AS "${displayTypeName[TypeToNumber.runtime_ms]}"`,
				`SUM(CASE WHEN insights.type = ${TypeToNumber.time_saved_min} THEN value ELSE 0 END) AS "${displayTypeName[TypeToNumber.time_saved_min]}"`,
				sql`CASE
								WHEN ${sumOfExecutions} = 0	THEN 0
								ELSE 1.0 * SUM(CASE WHEN insights.type = ${TypeToNumber.runtime_ms.toString()} THEN value ELSE 0 END) / ${sumOfExecutions}
							END AS "averageRunTime"`,
			])
			.innerJoin('insights.metadata', 'metadata')
			// Use a cross join with the CTE
			.innerJoin('date_ranges', 'date_ranges', '1=1')
			.where('insights.periodStart >= date_ranges.start_date')
			.andWhere('insights.periodStart < date_ranges.end_date')
			.groupBy('metadata.workflowId')
			.addGroupBy('metadata.workflowName')
			.addGroupBy('metadata.projectId')
			.addGroupBy('metadata.projectName');

		if (projectId) {
			rawRowsQuery.andWhere('metadata.projectId = :projectId', { projectId });
		}

		if (accessFilter) {
			this.applyAccessFilter(rawRowsQuery, accessFilter);
		}

		const paginatedQuery = rawRowsQuery
			.clone()
			.orderBy(this.escapeField(sortField, manager), sortOrder)
			.offset(skip)
			.limit(take);

		const [count, rawRows] = await Promise.all([
			this.countInsightsByWorkflowGroups(rawRowsQuery, manager),
			paginatedQuery.getRawMany(),
		]);

		return { count, rows: aggregatedInsightsByWorkflowParser.parse(rawRows) };
	}

	async getInsightsByTime(
		{
			periodUnit,
			insightTypes,
			projectId,
			startDate,
			endDate,
			timeZone,
			accessFilter,
		}: {
			periodUnit: PeriodUnit;
			insightTypes: ByTimeInsightType[];
			projectId?: string;
			startDate: Date;
			endDate: Date;
			timeZone?: string;
			accessFilter?: InsightsAccessFilter;
		},
		ctx: OperationContext,
	) {
		const cte = getDateRangesCommonTableExpressionQuery({ dbType, startDate, endDate, timeZone });

		const typesAggregation = insightTypes.map((type) => {
			return `SUM(CASE WHEN insights.type = ${TypeToNumber[type]} THEN value ELSE 0 END) AS "${displayTypeName[TypeToNumber[type]]}"`;
		});

		// offsetSegments only feed SQLite. Postgres resolves the offset per row from the zone name.
		const callerTimeZone =
			timeZone && isValidTimeZone(timeZone)
				? {
						name: timeZone,
						offsetSegments: getUtcOffsetSegments({ startDate, endDate, timeZone }),
					}
				: undefined;
		const manager = this.table.managerFor(ctx);
		const periodStartExpr = this.getPeriodStartExpr(periodUnit, manager, callerTimeZone);

		const rawRowsQuery = manager
			.createQueryBuilder(InsightsByPeriod, 'insights')
			.addCommonTableExpression(cte, 'date_ranges')
			.select([`${periodStartExpr} as "periodStart"`, ...typesAggregation])
			.innerJoin('date_ranges', 'date_ranges', '1=1')
			.where(`${this.escapeField('periodStart', manager)} >= date_ranges.start_date`)
			.andWhere(`${this.escapeField('periodStart', manager)} < date_ranges.end_date`)
			.groupBy(periodStartExpr)
			.orderBy(periodStartExpr, 'ASC');

		// If we're filtering by projectId or accessFilter, we need a metadata join to access projectId and workflowId.
		if (projectId || accessFilter) {
			rawRowsQuery.innerJoin('insights.metadata', 'metadata');
		}

		if (projectId) {
			rawRowsQuery.andWhere('metadata.projectId = :projectId', { projectId });
		}

		if (accessFilter) {
			this.applyAccessFilter(rawRowsQuery, accessFilter);
		}

		const rawRows = await rawRowsQuery.getRawMany();
		return makeAggregatedInsightsByTimeParser(callerTimeZone?.name).parse(rawRows);
	}

	async getDailyBillableExecutions(
		{
			startDate,
			endDate,
		}: {
			startDate: Date;
			endDate: Date;
		},
		ctx: OperationContext,
	): Promise<Array<{ day: string; billable: number }>> {
		const firstDay = DateTime.fromJSDate(startDate, { zone: 'utc' }).startOf('day');
		const cte = getDateRangesSelectQuery({
			dbType,
			prevStartDateTime: firstDay,
			startDateTime: firstDay,
			endDateTime: DateTime.fromJSDate(endDate, { zone: 'utc' }).plus({ days: 1 }).startOf('day'),
		});
		const manager = this.table.managerFor(ctx);
		const periodStartExpr = this.getPeriodStartExpr('day', manager);

		const rawRows = await manager
			.createQueryBuilder(InsightsByPeriod, 'insights')
			.addCommonTableExpression(cte, 'date_ranges')
			.select([`${periodStartExpr} as "periodStart"`, 'SUM(value) AS "billable"'])
			.innerJoin('date_ranges', 'date_ranges', '1=1')
			.where(`${this.escapeField('periodStart', manager)} >= date_ranges.start_date`)
			.andWhere(`${this.escapeField('periodStart', manager)} < date_ranges.end_date`)
			.andWhere(`insights.type = ${TypeToNumber.billable}`)
			.groupBy(periodStartExpr)
			.orderBy(periodStartExpr, 'ASC')
			.getRawMany();

		return dailyBillableExecutionsParser.parse(rawRows);
	}

	async getFirstBillableDay(ctx: OperationContext): Promise<string | null> {
		const manager = this.table.managerFor(ctx);
		const result = await manager
			.createQueryBuilder(InsightsByPeriod, 'insights')
			.select(`MIN(${this.escapeField('periodStart', manager)})`, 'first')
			.where(`insights.type = ${TypeToNumber.billable}`)
			.getRawOne<{ first: Date | string | null }>();

		if (!result?.first) {
			return null;
		}

		return periodStartParser.parse(result.first).slice(0, 10);
	}

	async pruneOldData(
		maxAgeInDays: number,
		ctx: OperationContext,
	): Promise<{ affected: number | null | undefined }> {
		const thresholdDate = DateTime.now().minus({ days: maxAgeInDays }).startOf('day').toJSDate();
		const result = await this.table.managerFor(ctx).delete(InsightsByPeriod, {
			periodStart: LessThanOrEqual(thresholdDate),
		});

		return { affected: result.affected };
	}

	async getEarliestDataDate(ctx: OperationContext): Promise<Date | null> {
		const result = await this.table
			.managerFor(ctx)
			.createQueryBuilder(InsightsByPeriod, 'ibp')
			.select('MIN(ibp.periodStart)', 'minDate')
			.getRawOne<{ minDate: Date | string | null }>();
		// SQLite returns a UTC datetime string without a zone, which `new Date()`
		// would read as local time.
		return result?.minDate ? new Date(periodStartParser.parse(result.minDate)) : null;
	}

	/**
	 * Returns all compacted insight rows for a workflow with metadata loaded.
	 * Unscoped (bypasses access filtering); for test fixtures only.
	 */
	async findFixtureByWorkflowIdWithMetadata(
		workflowId: string,
		ctx: OperationContext,
	): Promise<InsightsByPeriod[]> {
		return await this.table.managerFor(ctx).find(InsightsByPeriod, {
			where: { metadata: { workflowId } },
			relations: ['metadata'],
		});
	}

	/** Persists a compacted insight row and returns it with its generated id. For test fixtures only. */
	async saveFixtureEvent(
		event: InsightsByPeriod,
		ctx: OperationContext,
	): Promise<InsightsByPeriod> {
		return await this.table.managerFor(ctx).save(InsightsByPeriod, event);
	}
}
