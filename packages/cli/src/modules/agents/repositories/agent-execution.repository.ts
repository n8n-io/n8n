import type { AgentExecutionStatus } from '@n8n/api-types';
import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, IsNull, LessThanOrEqual, Not } from '@n8n/typeorm';
import type { QueryDeepPartialEntity } from '@n8n/typeorm/query-builder/QueryPartialEntity';
import { jsonParse } from 'n8n-workflow';

import { AgentAttentionFlagRepository } from './agent-attention-flag.repository';
import { AgentExecution, type AgentExecutionStopRequest } from '../entities/agent-execution.entity';
import { AgentExecutionThread } from '../entities/agent-execution-thread.entity';
import { AgentExecutionMessageLink } from '../entities/agent-execution-message-link.entity';
import { AgentMessageEntity } from '../entities/agent-message.entity';
import { toolCallTimeMs } from '../utils/tool-call-time';
import type {
	AgentExecutionFailureSummary,
	ThreadFailureSummary,
} from '../utils/execution-failure-summary';

export type RunningAgentExecution = Pick<
	AgentExecution,
	'id' | 'threadId' | 'startedAt' | 'updatedAt' | 'timeline' | 'ownerKey' | 'source'
>;

const RUNNING_EXECUTION_COLUMNS = [
	'id',
	'threadId',
	'startedAt',
	'updatedAt',
	'timeline',
	'ownerKey',
	'source',
] as const satisfies ReadonlyArray<keyof RunningAgentExecution>;

/** Extra conditions for the terminal write of a running turn. */
export interface RunningRowGuard {
	/** Write only when the last heartbeat is at or before this time. */
	staleBefore?: Date;
	/** Write only when this process owns the row, or the row has no owner. */
	ownerKey?: string;
}

/** Result of one heartbeat of a running turn. */
export type AgentExecutionHeartbeat =
	/** The row is no longer running, or another process owns it. */
	{ owned: false } | { owned: true; stopRequest: AgentExecutionStopRequest | null };

const USAGE_COLUMNS = [
	'id',
	'threadId',
	'parentExecutionId',
	'status',
	'model',
	'startedAt',
	'stoppedAt',
	'duration',
	'promptTokens',
	'completionTokens',
	'totalTokens',
	'cacheReadTokens',
	'cacheWriteTokens',
	'cost',
] as const satisfies ReadonlyArray<keyof AgentExecution>;

export type AgentExecutionUsageRow = Pick<AgentExecution, (typeof USAGE_COLUMNS)[number]>;

/** Link of a delegated run to the execution of the turn that started it. */
export interface AgentExecutionLinks {
	parentExecutionId: string;
}

/** Keeps `IN (...)` lists below the SQLite bound-parameter limit. */
const PARENT_ID_BATCH_SIZE = 500;

type AgentExecutionFinalizationValues = Pick<
	AgentExecution,
	'status' | 'stoppedAt' | 'duration' | 'timeline' | 'storedAt' | 'error' | 'failureSummary'
> &
	Partial<
		Pick<
			AgentExecution,
			| 'model'
			| 'promptTokens'
			| 'completionTokens'
			| 'totalTokens'
			| 'cacheReadTokens'
			| 'cacheWriteTokens'
			| 'hitlStatus'
			| 'finishReason'
			| 'guardrailCode'
		>
	>;

@Service()
export class AgentExecutionRepository extends BaseRepository<AgentExecution> {
	constructor(
		dataSource: DataSource,
		transactionRunner: TransactionRunner,
		private readonly attentionFlags: AgentAttentionFlagRepository,
	) {
		super(AgentExecution, dataSource.manager, transactionRunner);
	}

	async saveInContext(execution: AgentExecution, ctx: OperationContext): Promise<AgentExecution> {
		return await this.managerFor(ctx).save(execution);
	}

	/** All executions in a thread, oldest first — used by the timeline view. */
	async findByThreadIdOrdered(threadId: string): Promise<AgentExecution[]> {
		return await this.find({ where: { threadId }, order: { createdAt: 'ASC', id: 'ASC' } });
	}

	/**
	 * The top-level runs of one agent that the user can see, newest first,
	 * with the total row count. A project session is visible to every project
	 * member, a user session only to its owner. Runs of a sub-agent are not
	 * listed. The `timeline` column is skipped.
	 */
	async findListForAgent(
		agentId: string,
		userId: string,
		filter: { sessionId?: string; status?: AgentExecutionStatus },
		{ offset, limit }: { offset: number; limit: number },
	): Promise<[AgentExecution[], number]> {
		const query = this.createQueryBuilder('execution')
			.select([
				'execution.id',
				'execution.threadId',
				'execution.status',
				'execution.source',
				'execution.createdAt',
				'execution.startedAt',
				'execution.stoppedAt',
				'execution.promptTokens',
				'execution.completionTokens',
				'execution.totalTokens',
				'execution.cost',
			])
			.innerJoin(AgentExecutionThread, 'thread', 'execution.threadId = thread.id')
			.where('thread.agentId = :agentId', { agentId })
			.andWhere(
				"(thread.accessScope = 'project' OR (thread.accessScope = 'user' AND thread.ownerId = :userId))",
				{ userId },
			)
			.andWhere('execution.parentExecutionId IS NULL AND thread.parentThreadId IS NULL')
			.orderBy('execution.createdAt', 'DESC')
			.addOrderBy('execution.id', 'DESC')
			.skip(offset)
			.take(limit);
		if (filter.sessionId) {
			query.andWhere('execution.threadId = :sessionId', { sessionId: filter.sessionId });
		}
		if (filter.status) {
			query.andWhere('execution.status = :status', { status: filter.status });
		}
		return await query.getManyAndCount();
	}

	/**
	 * Up to `limit` executions of a thread, newest first. With `before`, only
	 * the executions older than that one. The `id` breaks ties in `createdAt`.
	 */
	async findByThreadIdNewestFirst(
		threadId: string,
		limit: number,
		before?: { createdAt: Date; id: string },
	): Promise<AgentExecution[]> {
		const query = this.createQueryBuilder('execution')
			.where('execution.threadId = :threadId', { threadId })
			.orderBy('execution.createdAt', 'DESC')
			.addOrderBy('execution.id', 'DESC')
			.take(limit);
		if (before) {
			query.andWhere(
				'(execution.createdAt < :beforeCreatedAt OR (execution.createdAt = :beforeCreatedAt AND execution.id < :beforeId))',
				{ beforeCreatedAt: before.createdAt, beforeId: before.id },
			);
		}
		return await query.getMany();
	}

	/** Usage columns of all executions in a thread, oldest first. Skips the timeline. */
	async findUsageByThreadId(threadId: string): Promise<AgentExecutionUsageRow[]> {
		return await this.find({
			select: [...USAGE_COLUMNS],
			where: { threadId },
			order: { createdAt: 'ASC', id: 'ASC' },
		});
	}

	/**
	 * Usage columns of the delegated runs of the given executions, oldest
	 * first. Skips the timeline. Delegation has one level, so these are all
	 * the delegated runs of the given turns.
	 */
	async findChildUsageByParentIds(parentIds: string[]): Promise<AgentExecutionUsageRow[]> {
		const rows: AgentExecutionUsageRow[] = [];
		for (let i = 0; i < parentIds.length; i += PARENT_ID_BATCH_SIZE) {
			rows.push(
				...(await this.find({
					select: [...USAGE_COLUMNS],
					where: { parentExecutionId: In(parentIds.slice(i, i + PARENT_ID_BATCH_SIZE)) },
					order: { createdAt: 'ASC', id: 'ASC' },
				})),
			);
		}
		return rows;
	}

	/**
	 * The time that each given execution spent inside tool calls, in milliseconds. The result maps an
	 * execution id to its time. It loads the timelines, so ask only for the executions that need it.
	 */
	async findToolCallTimeByIds(ids: string[]): Promise<Map<string, number>> {
		const times = new Map<string, number>();
		for (let i = 0; i < ids.length; i += PARENT_ID_BATCH_SIZE) {
			const rows = await this.find({
				select: ['id', 'timeline'],
				where: { id: In(ids.slice(i, i + PARENT_ID_BATCH_SIZE)) },
			});
			for (const row of rows) times.set(row.id, toolCallTimeMs(row.timeline));
		}
		return times;
	}

	/**
	 * Link for a run that the given execution delegates. Returns null when the
	 * parent execution does not exist, so the caller stores no dangling link.
	 */
	async findLinksForChildOf(parentExecutionId: string): Promise<AgentExecutionLinks | null> {
		const exists = await this.existsBy({ id: parentExecutionId });
		return exists ? { parentExecutionId } : null;
	}

	/**
	 * Link of the first linked execution in a delegated thread. A resumed child
	 * reuses it, so all its executions point at the turn that delegated it.
	 */
	async findFirstLinksInThread(threadId: string): Promise<AgentExecutionLinks | null> {
		const first = await this.findOne({
			select: ['id', 'parentExecutionId'],
			where: { threadId, parentExecutionId: Not(IsNull()) },
			order: { createdAt: 'ASC', id: 'ASC' },
		});
		return first?.parentExecutionId ? { parentExecutionId: first.parentExecutionId } : null;
	}

	async hasRunningForProject(projectId: string): Promise<boolean> {
		return await this.exists({ where: { status: 'running', thread: { projectId } } });
	}

	async findRunning(): Promise<RunningAgentExecution[]> {
		return await this.find({
			select: [...RUNNING_EXECUTION_COLUMNS],
			where: { status: 'running' },
		});
	}

	async findRunningByIds(executionIds: string[]): Promise<RunningAgentExecution[]> {
		const rows: RunningAgentExecution[] = [];
		for (let i = 0; i < executionIds.length; i += PARENT_ID_BATCH_SIZE) {
			rows.push(
				...(await this.find({
					select: [...RUNNING_EXECUTION_COLUMNS],
					where: { id: In(executionIds.slice(i, i + PARENT_ID_BATCH_SIZE)), status: 'running' },
				})),
			);
		}
		return rows;
	}

	async existsRunningByThread(threadId: string, ctx: OperationContext = {}): Promise<boolean> {
		return await this.managerFor(ctx).existsBy(AgentExecution, { threadId, status: 'running' });
	}

	/** An earlier turn of the thread ran. The turn that is running now does not count. */
	async hasFinishedByThread(threadId: string): Promise<boolean> {
		return await this.exists({ where: { threadId, status: Not('running') } });
	}

	async findRunningByThread(threadId: string, ctx: OperationContext): Promise<AgentExecution[]> {
		return await this.managerFor(ctx).findBy(AgentExecution, { threadId, status: 'running' });
	}

	async findExecution(
		executionId: string,
		ctx: OperationContext = {},
	): Promise<AgentExecution | null> {
		return await this.managerFor(ctx).findOneBy(AgentExecution, { id: executionId });
	}

	/** The thread of an execution, in one query and without loading the execution row. */
	async findThreadOf(
		executionId: string,
		ctx: OperationContext = {},
	): Promise<AgentExecutionThread | null> {
		return await this.managerFor(ctx)
			.createQueryBuilder(AgentExecutionThread, 'thread')
			.innerJoin(AgentExecution, 'execution', 'execution.threadId = thread.id')
			.where('execution.id = :executionId', { executionId })
			.getOne();
	}

	async findLatestByThreadId(threadId: string): Promise<AgentExecution | null> {
		return await this.findOne({ where: { threadId }, order: { createdAt: 'DESC', id: 'DESC' } });
	}

	/**
	 * Heartbeat of a running turn. Only the owner can refresh the row, so a
	 * process that lost the turn sees `owned: false`. Rows without an owner
	 * come from processes that ran before the owner column.
	 */
	async touchRunning(
		executionId: string,
		ownerKey: string | null,
	): Promise<AgentExecutionHeartbeat> {
		const column = this.manager.connection.driver.escape('ownerKey');
		const qb = this.createQueryBuilder()
			.update(AgentExecution)
			.set({ updatedAt: new Date() })
			.where({ id: executionId, status: 'running' });
		if (ownerKey) {
			qb.andWhere(`(${column} = :ownerKey OR ${column} IS NULL)`, { ownerKey });
		} else {
			qb.andWhere({ ownerKey: IsNull() });
		}
		const result = await qb.execute();
		if (result.affected !== 1) return { owned: false };
		const row = await this.findOne({ select: ['id', 'stopRequest'], where: { id: executionId } });
		return { owned: true, stopRequest: row?.stopRequest ?? null };
	}

	/**
	 * Record a stop request on running turns. A foreground stop does not
	 * replace a wider request that is already recorded.
	 */
	async requestStop(
		executionIds: string[],
		request: AgentExecutionStopRequest,
		ctx: OperationContext = {},
	): Promise<void> {
		const manager = this.managerFor(ctx);
		const updatedAt = manager.connection.driver.escape('updatedAt');
		for (let i = 0; i < executionIds.length; i += PARENT_ID_BATCH_SIZE) {
			const qb = manager
				.createQueryBuilder()
				.update(AgentExecution)
				// The stop is not a heartbeat. Keep the liveness timestamp.
				.set({ stopRequest: request, updatedAt: () => updatedAt })
				.where({ id: In(executionIds.slice(i, i + PARENT_ID_BATCH_SIZE)), status: 'running' });
			if (request === 'foreground') qb.andWhere({ stopRequest: IsNull() });
			await qb.execute();
		}
	}

	/**
	 * One main claims a dead run. A newer heartbeat or a finished row loses.
	 * The claim writes the owner key of the claiming process, so the heartbeat
	 * of the previous owner no longer matches the row.
	 */
	async claimStaleRunning(
		executionId: string,
		staleBefore: Date,
		ownerKey: string | null,
	): Promise<boolean> {
		const result = await this.update(
			{ id: executionId, status: 'running', updatedAt: LessThanOrEqual(staleBefore) },
			{ updatedAt: new Date(), ownerKey },
		);
		return result.affected === 1;
	}

	async updateTimelineIfRunning(
		executionId: string,
		timeline: AgentExecution['timeline'],
		ctx: OperationContext = {},
	): Promise<boolean> {
		const result = await this.managerFor(ctx).update(
			AgentExecution,
			{ id: executionId, status: 'running' },
			{
				timeline,
				updatedAt: new Date(),
			} as QueryDeepPartialEntity<AgentExecution>,
		);
		return result.affected === 1;
	}

	async findSteerable(threadId: string, ctx: OperationContext = {}) {
		return await this.managerFor(ctx).findOne(AgentExecution, {
			select: ['id'],
			where: {
				threadId,
				status: 'running',
				acceptsSteering: true,
			},
		});
	}

	async closeSteering(threadId: string, executionId: string, ctx: OperationContext) {
		await this.managerFor(ctx).update(
			AgentExecution,
			{ id: executionId, threadId, acceptsSteering: true },
			// The sweep reads `updatedAt` as the liveness time of the run. A Stop
			// on a dead run must not make the run look alive.
			{ acceptsSteering: false, updatedAt: () => '"updatedAt"' },
		);
	}

	async updateIfRunning(
		executionId: string,
		values: AgentExecutionFinalizationValues,
		guard: RunningRowGuard = {},
		ctx: OperationContext = {},
		costIncrement?: number,
	): Promise<boolean> {
		const current = await this.managerFor(ctx).findOne(AgentExecution, {
			select: ['timeline'],
			where: { id: executionId, status: 'running' },
		});
		const inputIds = new Set(
			values.timeline?.filter((event) => event.type === 'input').map((event) => event.messageId),
		);
		// A failed commit acknowledgement must not let terminal recording erase durable input.
		if (
			current?.timeline?.some((event) => event.type === 'input' && !inputIds.has(event.messageId))
		)
			return false;
		// Build the SET values once. `cost` is never set as a literal here —
		// the only way to move cost is the additive `costIncrement` fragment
		// below, which preserves any in-flight side-call `incrementCost` calls
		// (`COALESCE(cost, 0) + :costIncrement` instead of `cost = :value`).
		const setValues = {
			...values,
			acceptsSteering: false,
		} as QueryDeepPartialEntity<AgentExecution>;
		const params: Record<string, unknown> = { executionId, status: 'running' };
		if (costIncrement !== undefined && costIncrement > 0) {
			setValues.cost = () => 'COALESCE(cost, 0) + :costIncrement';
			params.costIncrement = costIncrement;
		}
		const qb = this.managerFor(ctx)
			.createQueryBuilder()
			.update(AgentExecution)
			.set(setValues)
			.where('id = :executionId', { executionId })
			.andWhere('status = :status', { status: 'running' });
		if (guard.staleBefore) {
			qb.andWhere('updatedAt <= :staleBefore', { staleBefore: guard.staleBefore });
			params.staleBefore = guard.staleBefore;
		}
		if (guard.ownerKey) {
			// A process that lost the turn must not overwrite the outcome that its new owner wrote.
			const column = this.manager.connection.driver.escape('ownerKey');
			qb.andWhere(`(${column} = :ownerKey OR ${column} IS NULL)`);
			params.ownerKey = guard.ownerKey;
		}
		const result = await qb.setParameters(params).execute();
		return result.affected === 1;
	}

	async moveTimelineToBlob(
		executionId: string,
		storedAt: Exclude<AgentExecution['storedAt'], 'db'>,
		ctx: OperationContext = {},
	): Promise<void> {
		await this.managerFor(ctx).update(
			AgentExecution,
			{ id: executionId, storedAt: 'db' },
			{ storedAt, timeline: null },
		);
	}

	async findTimelineStorageLocation(
		executionId: string,
	): Promise<AgentExecution['storedAt'] | null> {
		const execution = await this.findOne({ select: ['storedAt'], where: { id: executionId } });
		return execution?.storedAt ?? null;
	}

	/**
	 * The first visible input in each session supplies its preview text.
	 * Use canonical messages when available. Keep legacy execution inputs.
	 */
	async findFirstUserMessageByThreadIds(threadIds: string[]): Promise<Map<string, string>> {
		if (threadIds.length === 0) return new Map();
		const isPostgres = this.manager.connection.options.type === 'postgres';
		const originalText = isPostgres
			? "message.content->'content'->0->>'text'"
			: "json_extract(message.content, '$.content[0].text')";
		const hidden = isPostgres
			? "message.origin->>'hidden'"
			: "json_extract(message.origin, '$.hidden')";
		const input = `CASE WHEN input.messageId IS NULL THEN e.userMessage WHEN CAST(${hidden} AS TEXT) IN ('true', '1') THEN NULL ELSE ${originalText} END`;
		const candidates = this.createQueryBuilder('e')
			.leftJoin(
				AgentExecutionMessageLink,
				'input',
				"input.executionId = e.id AND input.direction = 'input' AND input.position = 0",
			)
			.leftJoin(AgentMessageEntity, 'message', 'message.id = input.messageId')
			.select('e.threadId', 'threadId')
			.addSelect(input, 'userMessage')
			.addSelect(
				'ROW_NUMBER() OVER (PARTITION BY e.threadId ORDER BY e.createdAt, e.id)',
				'rowNumber',
			)
			.where('e.threadId IN (:...threadIds)', { threadIds })
			.andWhere(`${input} IS NOT NULL AND TRIM(${input}) != ''`);
		const rows = await this.manager
			.createQueryBuilder()
			.select('preview."threadId"', 'threadId')
			.addSelect('preview."userMessage"', 'userMessage')
			.from(`(${candidates.getQuery()})`, 'preview')
			.where('preview."rowNumber" = 1')
			.setParameters(candidates.getParameters())
			.getRawMany<{ threadId: string; userMessage: string }>();

		return new Map(rows.map((r) => [r.threadId, r.userMessage]));
	}

	/**
	 * The earliest non-null `source` for each of the given threads. Used by the
	 * sessions list to show channel origin (e.g. slack, telegram) on each row.
	 *
	 * Returns one row per thread from that thread's earliest matching run.
	 */
	async findFirstSourceByThreadIds(
		threadIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, string>> {
		if (threadIds.length === 0) return new Map();

		// Correlated subquery: for each thread, pick the row with the smallest
		// createdAt that has a non-null source. Identifiers are double-quoted
		// so Postgres preserves their camelCase (it lowercases unquoted names),
		// and the table name is read from metadata so DB_TABLE_PREFIX is respected.
		const tableName = this.metadata.tablePath;
		const rows = await this.managerFor(ctx)
			.getRepository(AgentExecution)
			.createQueryBuilder('e')
			.select(['e."threadId" AS "threadId"', 'e."source" AS "source"'])
			.where('e."threadId" IN (:...threadIds)', { threadIds })
			.andWhere('e."source" IS NOT NULL')
			.andWhere(
				`e.id = (SELECT e2.id FROM ${tableName} e2 ` +
					'WHERE e2."threadId" = e."threadId" AND e2."source" IS NOT NULL ' +
					'ORDER BY e2."createdAt" ASC, e2.id ASC LIMIT 1)',
			)
			.getRawMany<{ threadId: string; source: string }>();

		const sources = new Map(rows.map((r) => [r.threadId, r.source]));
		const unrecorded = threadIds.filter((id) => !sources.has(id));
		if (unrecorded.length === 0) return sources;
		// Accepted input keeps its origin after removal from the queue. It names the surface before any execution.
		const inputs = await this.managerFor(ctx).find(AgentMessageEntity, {
			where: { threadId: In(unrecorded), origin: Not(IsNull()) },
			order: { createdAt: 'ASC', id: 'ASC' },
		});
		for (const input of inputs) {
			const source = input.origin?.source;
			if (source && !sources.has(input.threadId)) sources.set(input.threadId, source);
		}
		return sources;
	}

	/**
	 * Include the latest timeline only while its execution is running.
	 * Set `includeTimeline` to false to load the status only.
	 */
	async findLatestStatusesByThreadIds(
		threadIds: string[],
		{ includeTimeline = true }: { includeTimeline?: boolean } = {},
	): Promise<Map<string, Pick<AgentExecution, 'status' | 'timeline'>>> {
		if (threadIds.length === 0) return new Map();

		const tableName = this.metadata.tablePath;
		const query = this.createQueryBuilder('e').select([
			'e."threadId" AS "threadId"',
			'e."status" AS "status"',
		]);
		if (includeTimeline) {
			query
				.addSelect('CASE WHEN e."status" = :running THEN e."timeline" ELSE NULL END', 'timeline')
				.setParameter('running', 'running');
		}
		const rows = await query
			.where('e."threadId" IN (:...threadIds)', { threadIds })
			.andWhere(
				`e.id = (SELECT e2.id FROM ${tableName} e2 ` +
					'WHERE e2."threadId" = e."threadId" ' +
					'ORDER BY e2."createdAt" DESC, e2.id DESC LIMIT 1)',
			)
			.getRawMany<{
				threadId: string;
				status: AgentExecutionStatus;
				timeline?: AgentExecution['timeline'] | string;
			}>();

		return new Map(
			rows.map((row) => {
				/** SQLite returns stored JSON as text. Postgres returns parsed JSON. */
				const timeline: AgentExecution['timeline'] =
					typeof row.timeline === 'string'
						? jsonParse<AgentExecution['timeline']>(row.timeline)
						: (row.timeline ?? null);
				return [row.threadId, { status: row.status, timeline }];
			}),
		);
	}

	async findFailureSummariesByThreadIds(
		threadIds: string[],
	): Promise<Map<string, ThreadFailureSummary>> {
		if (threadIds.length === 0) return new Map();

		const executions = await this.createQueryBuilder('e')
			.select(['e.id', 'e.threadId', 'e.failureSummary'])
			.where('e."threadId" IN (:...threadIds)', { threadIds })
			.andWhere('e."failureSummary" IS NOT NULL')
			.getMany();
		const summaries = new Map<string, ThreadFailureSummary>();

		for (const execution of executions) {
			const summary = execution.failureSummary;
			if (!summary) continue;

			const latest = { ...summary.latest, executionId: execution.id };
			const current = summaries.get(execution.threadId);
			if (!current) {
				summaries.set(execution.threadId, { count: summary.count, latest });
				continue;
			}

			current.count += summary.count;
			if (latest.occurredAt >= current.latest.occurredAt) current.latest = latest;
		}

		return summaries;
	}

	/**
	 * Suspended runs in a thread that don't yet have a `model` recorded.
	 * Used by the resume-completion path to backfill model info, which only
	 * arrives once the resumed run finishes.
	 */
	async findSuspendedWithoutModel(threadId: string): Promise<AgentExecution[]> {
		return await this.find({
			where: { threadId, hitlStatus: 'suspended', model: IsNull() },
		});
	}

	/**
	 * The most recently suspended execution in a thread — used to recover the
	 * original run's `source` when resuming a HITL tool call. A resume request
	 * carries no `source` of its own; it belongs to the suspended run being
	 * resumed.
	 */
	async findLatestSuspendedByThreadId(threadId: string): Promise<AgentExecution | null> {
		return await this.findOne({
			where: { threadId, hitlStatus: 'suspended' },
			order: { createdAt: 'DESC' },
		});
	}

	/** Backfill model on a set of executions in a single statement. */
	async backfillModel(executionIds: string[], model: string): Promise<void> {
		if (executionIds.length === 0) return;
		await this.createQueryBuilder()
			.update(AgentExecution)
			.set({ model })
			.whereInIds(executionIds)
			.execute();
	}

	/**
	 * Atomically add a side-call model cost (title generation, observation-log
	 * observer/reflector, episodic-memory model calls) onto an execution row.
	 * Side calls can settle before or after the terminal row write, so this is
	 * an unconditional increment — not gated on `status = 'running'`. `cost` is
	 * nullable (an execution may have no priced main-turn usage yet), so
	 * `COALESCE` keeps the increment from collapsing to `NULL + :cost = NULL`.
	 * Pass the `ctx` from `TransactionRunner.run` to apply the increment inside
	 * the same transaction as the matching thread-total update.
	 */
	async incrementCost(
		executionId: string,
		cost: number,
		ctx: OperationContext = {},
	): Promise<void> {
		if (cost <= 0) return;
		await this.managerFor(ctx)
			.createQueryBuilder()
			.update(AgentExecution)
			.set({ cost: () => 'COALESCE(cost, 0) + :cost' })
			.where('id = :executionId', { executionId })
			.setParameters({ cost })
			.execute();
	}

	/**
	 * Close task approvals whose checkpoint the TTL prune just expired.
	 * Session status follows the latest execution, so this is the expiry notice.
	 * A waiting run can already list failed tool calls. Keep those in the count.
	 */
	async failExpiredWaitingApprovals(
		threadIds: string[],
		ctx: OperationContext = {},
	): Promise<void> {
		if (threadIds.length === 0) return;
		const message = 'This approval expired.';
		const expiry = {
			kind: 'execution' as const,
			name: null,
			message,
			occurredAt: Date.now(),
		};
		const awaiting = await this.managerFor(ctx).find(AgentExecution, {
			select: ['id', 'threadId', 'failureSummary'],
			where: { threadId: In(threadIds), status: 'awaiting' },
		});
		for (const execution of awaiting) {
			const existing = execution.failureSummary;
			const failureSummary: AgentExecutionFailureSummary = existing
				? {
						count: existing.count + 1,
						latest: expiry.occurredAt >= existing.latest.occurredAt ? expiry : existing.latest,
					}
				: { count: 1, latest: expiry };
			await this.runInTransaction(ctx, async (manager, writeCtx) => {
				const result = await manager.update(
					AgentExecution,
					{ id: execution.id, status: 'awaiting' },
					{ status: 'error', error: message, failureSummary },
				);
				if (result.affected === 1) {
					await this.attentionFlags.flagSession(execution.threadId, 'session-error', writeCtx);
				}
			});
		}
	}

	/** Delete every run in a thread. Caller must verify ownership first. */
	async deleteByThreadId(threadId: string): Promise<void> {
		await this.delete({ threadId });
	}

	/** Find log handles before the project cascade removes its execution threads. */
	async findBlobRefsByProjectId(
		projectId: string,
	): Promise<(Pick<AgentExecution, 'id' | 'threadId' | 'storedAt'> & { agentId: string })[]> {
		const executions = await this.find({
			select: { id: true, threadId: true, storedAt: true, thread: { agentId: true } },
			relations: { thread: true },
			where: { thread: { projectId }, storedAt: Not('db') },
		});
		return executions.map((execution) => ({
			id: execution.id,
			threadId: execution.threadId,
			storedAt: execution.storedAt,
			agentId: execution.thread.agentId,
		}));
	}

	/** Blob-stored log refs across all of an agent's threads — for log cleanup on agent delete. */
	async findBlobRefsByAgentId(
		agentId: string,
	): Promise<Array<Pick<AgentExecution, 'id' | 'threadId' | 'storedAt'>>> {
		return await this.find({
			select: ['id', 'threadId', 'storedAt'],
			where: { thread: { agentId }, storedAt: Not('db') },
		});
	}
}
