import type {
	AssistantUsageDay,
	AssistantUsageProject,
	AssistantUsageProjectsSortBy,
	AssistantUsageSummary,
	AssistantUsageUser,
	AssistantUsageUsersSortBy,
} from '@n8n/api-types';
import { GlobalConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { BaseRepository, OperationContext, Person, Project, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, LessThan, type SelectQueryBuilder } from '@n8n/typeorm';
import { DateTime } from 'luxon';

import { AssistantUsageEvent } from './assistant-usage-event.entity';

class AssistantUsageEventTable extends BaseRepository<AssistantUsageEvent> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AssistantUsageEvent, dataSource.manager, transactionRunner);
	}
}

export type AssistantUsageRange = {
	startDate: Date;
	endDate: Date;
	/** Only the usage in this project. See the `projectId` column of the event. */
	projectId?: string;
};

type AssistantUsageUsersPage = {
	skip: number;
	take: number;
	sortBy: AssistantUsageUsersSortBy;
};

type AssistantUsageProjectsPage = {
	skip: number;
	take: number;
	sortBy: AssistantUsageProjectsSortBy;
};

type NewAssistantUsageEvent = Pick<
	AssistantUsageEvent,
	'type' | 'userId' | 'threadId' | 'projectId'
> &
	Partial<Pick<AssistantUsageEvent, 'resourceType' | 'resourceId' | 'data'>>;

type NewAssistantResourceEvent = Pick<AssistantUsageEvent, 'userId' | 'threadId' | 'projectId'> & {
	type: 'resource-created' | 'resource-modified';
	resourceType: string;
	resourceId: string;
};

/** The tokens of the model calls of one model, in one thread. */
export type NewAssistantTokenUsage = Pick<
	AssistantUsageEvent,
	'userId' | 'threadId' | 'projectId'
> & {
	model: string;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
};

type Tokens = Pick<
	NewAssistantTokenUsage,
	'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'
>;
type Counts = Omit<AssistantUsageSummary, 'activeUsers'> & Tokens;
type Summary = AssistantUsageSummary & Tokens;
export type UsageDay = AssistantUsageDay & Summary;

/** Counts are `bigint` strings on Postgres and numbers on SQLite. */
function toCount(value: unknown): number {
	const count = Number(value ?? 0);
	return Number.isFinite(count) ? count : 0;
}

/** Postgres returns a `Date`. SQLite returns a UTC datetime string without a zone. */
function toDate(value: unknown): Date | null {
	if (value instanceof Date) return value;
	if (typeof value !== 'string' || value === '') return null;
	const hasZone = /(Z|[+-]\d{2}:?\d{2})$/.test(value);
	const date = new Date(hasZone ? value : `${value.replace(' ', 'T')}Z`);
	return Number.isNaN(date.getTime()) ? null : date;
}

function toText(value: unknown): string | null {
	return typeof value === 'string' ? value : null;
}

function toProjectType(value: unknown): AssistantUsageProject['type'] {
	return value === 'personal' || value === 'team' ? value : null;
}

function toCounts(row: Record<string, unknown> | undefined): Counts {
	return {
		conversations: toCount(row?.conversations),
		messages: toCount(row?.messages),
		workflowsCreated: toCount(row?.workflowsCreated),
		agentsCreated: toCount(row?.agentsCreated),
		dataTablesCreated: toCount(row?.dataTablesCreated),
		inputTokens: toCount(row?.inputTokens),
		outputTokens: toCount(row?.outputTokens),
		cacheReadTokens: toCount(row?.cacheReadTokens),
		cacheWriteTokens: toCount(row?.cacheWriteTokens),
	};
}

function toSummary(row: Record<string, unknown> | undefined): Summary {
	return {
		...toCounts(row),
		activeUsers: toCount(row?.activeUsers) + toCount(row?.deletedUsers),
	};
}

/** Adds the counts of {@link Counts} to a query over the events. */
function selectCounts<T extends object>(query: SelectQueryBuilder<T>): SelectQueryBuilder<T> {
	const createdOf = (resourceType: 'workflow' | 'agent' | 'data-table') =>
		`SUM(CASE WHEN event.type = 'resource-created' AND event.resourceType = '${resourceType}' THEN 1 ELSE 0 END)`;
	return query
		.addSelect(
			"COUNT(DISTINCT CASE WHEN event.type = 'message-sent' THEN event.threadId END)",
			'conversations',
		)
		.addSelect("SUM(CASE WHEN event.type = 'message-sent' THEN 1 ELSE 0 END)", 'messages')
		.addSelect(createdOf('workflow'), 'workflowsCreated')
		.addSelect(createdOf('agent'), 'agentsCreated')
		.addSelect(createdOf('data-table'), 'dataTablesCreated')
		.addSelect('SUM(event.inputTokens)', 'inputTokens')
		.addSelect('SUM(event.outputTokens)', 'outputTokens')
		.addSelect('SUM(event.cacheReadTokens)', 'cacheReadTokens')
		.addSelect('SUM(event.cacheWriteTokens)', 'cacheWriteTokens');
}

function selectSummary<T extends object>(query: SelectQueryBuilder<T>): SelectQueryBuilder<T> {
	// Deleted senders share the `null` group and count as one user.
	return selectCounts(query)
		.addSelect(
			"COUNT(DISTINCT CASE WHEN event.type = 'message-sent' THEN event.userId END)",
			'activeUsers',
		)
		.addSelect(
			"MAX(CASE WHEN event.type = 'message-sent' AND event.userId IS NULL THEN 1 ELSE 0 END)",
			'deletedUsers',
		);
}

/**
 * The UTC offsets that the time zone has in the range, oldest first. `from` is the
 * first instant of each offset. SQLite has no time zone database, so a query picks
 * the offset of each event from this list.
 */
function utcOffsetsIn(range: AssistantUsageRange, timeZone: string) {
	const offsetAt = (ms: number) => DateTime.fromMillis(ms, { zone: timeZone }).offset;
	const start = range.startDate.getTime();
	const end = range.endDate.getTime();
	const offsets = [{ from: range.startDate, minutes: offsetAt(start) }];
	// A zone changes its offset a few times a year at most. Step one day at a time,
	// and find the exact millisecond of each change with a binary search.
	for (let time = start; time < end; time += Time.days.toMilliseconds) {
		const next = Math.min(time + Time.days.toMilliseconds, end);
		const current = offsets[offsets.length - 1].minutes;
		if (offsetAt(next) === current) continue;
		let [low, high] = [time, next];
		while (high - low > 1) {
			const middle = Math.floor((low + high) / 2);
			if (offsetAt(middle) === current) low = middle;
			else high = middle;
		}
		offsets.push({ from: new Date(high), minutes: offsetAt(high) });
	}
	return offsets;
}

@Service()
export class AssistantUsageRepository {
	private readonly table: AssistantUsageEventTable;

	private readonly isPostgres: boolean;

	constructor(
		dataSource: DataSource,
		transactionRunner: TransactionRunner,
		globalConfig: GlobalConfig,
	) {
		this.table = new AssistantUsageEventTable(dataSource, transactionRunner);
		this.isPostgres = globalConfig.database.type === 'postgresdb';
	}

	async addEvent(row: NewAssistantUsageEvent, ctx: OperationContext) {
		// A copy, because the insert writes the generated ID back to the values.
		await this.table.managerFor(ctx).insert(AssistantUsageEvent, { ...row });
	}

	/**
	 * Adds an event that names only the thread. Its project is the project of
	 * the latest message of the thread, or `null` when the thread has none.
	 */
	async addThreadEvent(row: Omit<NewAssistantUsageEvent, 'projectId'>, ctx: OperationContext) {
		const manager = this.table.managerFor(ctx);
		const message = await manager.findOne(AssistantUsageEvent, {
			select: { projectId: true },
			where: { threadId: row.threadId, type: 'message-sent' },
			order: { id: 'DESC' },
		});
		await manager.insert(AssistantUsageEvent, { ...row, projectId: message?.projectId ?? null });
	}

	/**
	 * Does nothing when the event is already recorded: a creation once for each
	 * resource, and a change once for each resource and thread.
	 */
	async addResourceEvent(row: NewAssistantResourceEvent, ctx: OperationContext) {
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.insert()
			.into(AssistantUsageEvent)
			.values({ ...row })
			.orIgnore()
			.execute();
	}

	async addTokenUsage(rows: NewAssistantTokenUsage[], ctx: OperationContext) {
		if (rows.length === 0) return;
		await this.table.managerFor(ctx).insert(
			AssistantUsageEvent,
			rows.map((row) => ({ ...row, type: 'tokens-used' as const })),
		);
	}

	async summarize(range: AssistantUsageRange, ctx: OperationContext) {
		const query = this.eventsIn(range, ctx).select([]);
		return toSummary(await selectSummary(query).getRawOne<Record<string, unknown>>());
	}

	/** The days with usage, as ISO dates in the time zone, oldest first. */
	async countByDay(
		range: AssistantUsageRange,
		timeZone: string,
		ctx: OperationContext,
	): Promise<UsageDay[]> {
		const query = this.eventsIn(range, ctx);
		if (this.isPostgres) {
			query
				.select(
					"TO_CHAR(event.createdAt AT TIME ZONE CAST(:timeZone AS text), 'YYYY-MM-DD')",
					'day',
				)
				.setParameter('timeZone', timeZone);
		} else {
			const offsets = utcOffsetsIn(range, timeZone);
			const cases = offsets
				.map((_, i) => `WHEN event.createdAt >= :offsetFrom${i} THEN :offset${i}`)
				.reverse()
				.join(' ');
			query.select(`strftime('%Y-%m-%d', event.createdAt, CASE ${cases} END)`, 'day');
			offsets.forEach(({ from, minutes }, i) => {
				query.setParameter(`offsetFrom${i}`, from).setParameter(`offset${i}`, `${minutes} minutes`);
			});
		}
		const rows = await selectSummary(query)
			.groupBy('day')
			.orderBy('day', 'ASC')
			.getRawMany<Record<string, unknown>>();
		return rows.flatMap((row) => {
			const date = toText(row.day);
			return date ? [{ date, ...toSummary(row) }] : [];
		});
	}

	/** One page of the users with usage in the range, and how many such users there are. */
	async countByUser(
		range: AssistantUsageRange,
		page: AssistantUsageUsersPage,
		ctx: OperationContext,
	): Promise<{ count: number; data: (AssistantUsageUser & Tokens)[] }> {
		const [column, direction] = page.sortBy.split(':');
		const escape = (name: string) => this.table.managerFor(ctx).connection.driver.escape(name);

		// Deleted users share the `null` group, so they add one row to the distinct users.
		const totals = this.eventsIn(range, ctx)
			.select('COUNT(DISTINCT event.userId)', 'users')
			.addSelect('MAX(CASE WHEN event.userId IS NULL THEN 1 ELSE 0 END)', 'deletedUsers')
			.getRawOne<Record<string, unknown>>();

		const query = this.eventsIn(range, ctx)
			.leftJoin(Person, 'person', 'person.id = event.userId')
			.select('event.userId', 'userId')
			.addSelect('person.firstName', 'firstName')
			.addSelect('person.lastName', 'lastName')
			.addSelect('person.email', 'email');
		const rows = selectCounts(query)
			// Only for the sort: the response has the input and output tokens.
			.addSelect('SUM(COALESCE(event.inputTokens, 0) + COALESCE(event.outputTokens, 0))', 'tokens')
			.addSelect(
				"MAX(CASE WHEN event.type = 'message-sent' THEN event.createdAt END)",
				'lastUsedAt',
			)
			.groupBy('event.userId')
			.addGroupBy('person.firstName')
			.addGroupBy('person.lastName')
			.addGroupBy('person.email')
			// Postgres and SQLite put NULL at opposite ends. Users without a message in the range
			// have no last use, and deleted users have no ID: they come last on both.
			.orderBy(escape(column), direction === 'asc' ? 'ASC' : 'DESC', 'NULLS LAST')
			.addOrderBy('event.userId', 'ASC', 'NULLS LAST')
			.offset(page.skip)
			.limit(page.take)
			.getRawMany<Record<string, unknown>>();

		const [total, data] = await Promise.all([totals, rows]);
		return {
			count: toCount(total?.users) + toCount(total?.deletedUsers),
			data: data.map((row) => ({
				userId: toText(row.userId),
				firstName: toText(row.firstName),
				lastName: toText(row.lastName),
				email: toText(row.email),
				...toCounts(row),
				lastUsedAt: toDate(row.lastUsedAt)?.toISOString() ?? null,
			})),
		};
	}

	/**
	 * One page of the projects with usage in the range, and how many such projects there are.
	 * The usage without a project and the usage of deleted projects share one row.
	 */
	async countByProject(
		range: Omit<AssistantUsageRange, 'projectId'>,
		page: AssistantUsageProjectsPage,
		ctx: OperationContext,
	): Promise<{ count: number; data: (AssistantUsageProject & Summary)[] }> {
		const [column, direction] = page.sortBy.split(':');
		const escape = (name: string) => this.table.managerFor(ctx).connection.driver.escape(name);

		// The `null` group adds one row to the distinct projects.
		const totals = this.eventsIn(range, ctx)
			.select('COUNT(DISTINCT event.projectId)', 'projects')
			.addSelect('MAX(CASE WHEN event.projectId IS NULL THEN 1 ELSE 0 END)', 'noProject')
			.getRawOne<Record<string, unknown>>();

		const query = this.eventsIn(range, ctx)
			.leftJoin(Project, 'project', 'project.id = event.projectId')
			.select('event.projectId', 'projectId')
			.addSelect('project.name', 'name')
			.addSelect('project.type', 'type');
		const rows = selectSummary(query)
			// Only for the sort: the response has the input and output tokens.
			.addSelect('SUM(COALESCE(event.inputTokens, 0) + COALESCE(event.outputTokens, 0))', 'tokens')
			.groupBy('event.projectId')
			.addGroupBy('project.name')
			.addGroupBy('project.type')
			.orderBy(escape(column), direction === 'asc' ? 'ASC' : 'DESC', 'NULLS LAST')
			// Postgres and SQLite put NULL at opposite ends. On a tie, the `null` group comes last on both.
			.addOrderBy('event.projectId', 'ASC', 'NULLS LAST')
			.offset(page.skip)
			.limit(page.take)
			.getRawMany<Record<string, unknown>>();

		const [total, data] = await Promise.all([totals, rows]);
		return {
			count: toCount(total?.projects) + toCount(total?.noProject),
			data: data.map((row) => ({
				projectId: toText(row.projectId),
				name: toText(row.name),
				type: toProjectType(row.type),
				...toSummary(row),
			})),
		};
	}

	/** Deletes the events created before the date, and returns how many it deleted. */
	async deleteCreatedBefore(date: Date, ctx: OperationContext): Promise<number> {
		const result = await this.table
			.managerFor(ctx)
			.delete(AssistantUsageEvent, { createdAt: LessThan(date) });
		return result.affected ?? 0;
	}

	private eventsIn(
		range: AssistantUsageRange,
		ctx: OperationContext,
	): SelectQueryBuilder<AssistantUsageEvent> {
		const query = this.table
			.managerFor(ctx)
			.createQueryBuilder(AssistantUsageEvent, 'event')
			.where('event.createdAt >= :startDate', { startDate: range.startDate })
			.andWhere('event.createdAt <= :endDate', { endDate: range.endDate });
		if (range.projectId) {
			query.andWhere('event.projectId = :projectId', { projectId: range.projectId });
		}
		return query;
	}
}
