import type { AgentSessionOrigin, AgentSessionQueryFilters } from '@n8n/api-types';
import type { SerializableAgentState } from '@n8n/agents';
import {
	BaseRepository,
	escapeLike,
	LIKE_ESCAPE_CLAUSE,
	TransactionRunner,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import {
	DataSource,
	In,
	IsNull,
	Not,
	type EntityManager,
	type SelectQueryBuilder,
	type FindOptionsWhere,
} from '@n8n/typeorm';
import chunk from 'lodash/chunk';
import { jsonParse } from 'n8n-workflow';
import { UserError, OperationalError } from '@n8n/errors';

import { AgentProjectDeletionRepository } from './agent-project-deletion.repository';
import { AgentUserDeletionRepository } from './agent-user-deletion.repository';

import { AgentBackgroundJob } from '../entities/agent-background-job.entity';
import { AgentChatAttachment } from '../entities/agent-chat-attachment.entity';
import { AgentCheckpoint } from '../entities/agent-checkpoint.entity';
import { AgentExecution } from '../entities/agent-execution.entity';
import { AgentWakeupTimer } from '../entities/agent-wakeup-timer.entity';
import {
	AgentExecutionThread,
	type AgentThreadAccess,
} from '../entities/agent-execution-thread.entity';
import type { AgentTaskStop } from '../types/agent-task-stop';
import type { TestChatSimulatorChoice } from '../types/test-chat-simulator';
import {
	getDelegatedChildCheckpoints,
	type DelegatedChildCheckpoint,
} from '../utils/delegated-child-checkpoints';
import {
	N8N_CHAT_PRODUCTION_SOURCE,
	PREVIEW_THREAD_SOURCES,
	type AgentSessionMode,
} from '../utils/agent-thread-access';

const CHECKPOINT_BATCH_SIZE = 400;

type TaskStopScope = AgentTaskStop & { threadId: string };

export interface AgentExecutionThreadMetadata {
	parentThreadId?: string;
	parentAgentId?: string;
	/** Marks a new Preview session as a test of this task. See `AgentExecutionThread.testTaskId`. */
	testTaskId?: string;
}

export interface TestChatState {
	testChat: boolean;
	simulator: TestChatSimulatorChoice | null;
	/** The chat had a simulated world. See `AgentExecutionThread.testChatHadWorld`. */
	hadWorld: boolean;
}

export interface TestChatMark {
	/** The simulator that the thread holds after the update. */
	simulator: TestChatSimulatorChoice;
	/** True only for the one call, on all mains, that made the thread a test chat. */
	started: boolean;
}

export interface AgentExecutionThreadPage {
	threads: AgentExecutionThread[];
	nextCursor: string | null;
}

/** Position of the last thread on a keyset page: `updatedAt`, then `id` breaks ties. */
export interface AgentExecutionThreadKeyset {
	updatedAt: Date;
	id: string;
}

export interface AgentExecutionThreadKeysetPage {
	threads: AgentExecutionThread[];
	hasMore: boolean;
}

function ownedSessionWhere(agentId: string, ownerId: string, threadId: string) {
	return {
		id: threadId,
		agentId,
		ownerId,
		accessScope: 'user' as const,
		parentThreadId: IsNull(),
	};
}

function accessibleSessionWhere(
	projectId: string,
	agentId: string,
	threadId: string,
	userId: string,
): Array<FindOptionsWhere<AgentExecutionThread>> {
	return [
		{ id: threadId, projectId, agentId, accessScope: 'project' },
		{ id: threadId, projectId, agentId, accessScope: 'user', ownerId: userId },
	];
}

interface AgentSessionDeletionRefs {
	agentId: string;
	threadId: string;
	attachmentBinaryDataIds: string[];
	executionLogs: Array<Pick<AgentExecution, 'id' | 'storedAt'>>;
}

@Service()
export class AgentExecutionThreadRepository extends BaseRepository<AgentExecutionThread> {
	constructor(
		dataSource: DataSource,
		private readonly txRunner: TransactionRunner,
		private readonly projectDeletion: AgentProjectDeletionRepository,
		private readonly userDeletion: AgentUserDeletionRepository,
	) {
		super(AgentExecutionThread, dataSource.manager, txRunner);
	}

	/** Keep project-agent sessions readable after their user is removed. */
	async shareUserSessionHistory(userId: string, ctx: OperationContext = {}): Promise<void> {
		const threads = await this.managerFor(ctx).find(AgentExecutionThread, {
			select: { id: true },
			where: { ownerId: userId, accessScope: 'user', agent: { scope: 'project' } },
		});
		for (const batch of chunk(threads, CHECKPOINT_BATCH_SIZE)) {
			await this.managerFor(ctx).update(
				AgentExecutionThread,
				{ id: In(batch.map(({ id }) => id)) },
				{ accessScope: 'project' },
			);
		}
	}

	async deleteCheckpointsForThreads(threadIds: string[]): Promise<void> {
		if (threadIds.length === 0) return;
		for (const threadId of threadIds) {
			await this.txRunner.run({}, async (ctx) => {
				if (!(await this.lockById(threadId, ctx))) return;
				const manager = this.managerFor(ctx);
				if (await manager.existsBy(AgentExecution, { threadId, status: 'running' }))
					throw new OperationalError('Stop the Agent session before deleting its checkpoints');
				await manager.delete(AgentCheckpoint, { threadId });
			});
		}
	}

	async lockById(threadId: string, ctx: OperationContext): Promise<AgentExecutionThread | null> {
		const manager = this.managerFor(ctx);
		return await manager.findOne(AgentExecutionThread, {
			where: { id: threadId },
			lock:
				manager.connection.options.type === 'postgres' ? { mode: 'pessimistic_write' } : undefined,
		});
	}

	async findAccessibleById(
		threadId: string,
		projectId: string,
		agentId: string,
		userId: string,
	): Promise<AgentExecutionThread | null> {
		return await this.findOneBy(accessibleSessionWhere(projectId, agentId, threadId, userId));
	}

	/**
	 * Find an existing thread or create a new one.
	 * Assign a display number on creation. Concurrent sessions can share a number.
	 */
	async findOrCreate(
		threadId: string,
		agentId: string,
		agentName: string,
		projectId: string,
		access: AgentThreadAccess,
		ctx: OperationContext,
		metadata?: AgentExecutionThreadMetadata,
		taskId?: string | null,
		taskVersionId?: string | null,
		sessionMode: AgentSessionMode = 'new',
	): Promise<{ thread: AgentExecutionThread; created: boolean }> {
		return await this.projectDeletion.withWritableProject(
			projectId,
			async (ctx) =>
				await this.findOrCreateWritable(
					threadId,
					agentId,
					agentName,
					projectId,
					access,
					ctx,
					metadata,
					taskId,
					taskVersionId,
					sessionMode,
				),
			ctx,
		);
	}

	async assertOwnerActive(access: AgentThreadAccess, ctx: OperationContext): Promise<void> {
		if (access.accessScope === 'user' && access.ownerId) {
			await this.userDeletion.assertActiveUser(access.ownerId, ctx);
		}
	}

	private async findOrCreateWritable(
		threadId: string,
		agentId: string,
		agentName: string,
		projectId: string,
		access: AgentThreadAccess,
		ctx: OperationContext,
		metadata?: AgentExecutionThreadMetadata,
		taskId?: string | null,
		taskVersionId?: string | null,
		sessionMode: AgentSessionMode = 'new',
	): Promise<{ thread: AgentExecutionThread; created: boolean }> {
		const manager = this.managerFor(ctx);
		const repository = manager.getRepository(AgentExecutionThread);
		if (metadata?.parentThreadId) {
			const parent = await repository.findOneBy({
				id: metadata.parentThreadId,
				projectId,
				agentId: metadata.parentAgentId ?? IsNull(),
			});
			if (parent) {
				access = { accessScope: parent.accessScope, ownerId: parent.ownerId };
			} else if (await repository.existsBy({ id: metadata.parentThreadId })) {
				throw new UserError('Session not found');
			}
		}
		if (access.accessScope === 'user' && !access.ownerId) throw new UserError('Session not found');
		await this.assertOwnerActive(access, ctx);

		const isPostgres = manager.connection.options.type === 'postgres';
		const findSession = async () =>
			await repository.findOne({
				where: {
					id: threadId,
					agentId,
					projectId,
					...access,
					ownerId: access.ownerId ?? IsNull(),
				},
				lock: isPostgres ? { mode: 'pessimistic_write' } : undefined,
			});
		const existing = await findSession();
		if (existing) return { thread: existing, created: false };
		if (sessionMode === 'existing') throw new UserError('Session not found');

		// ponytail: display numbers can repeat; add allocation coordination only if labels need uniqueness.
		const maxResult = await repository
			.createQueryBuilder('t')
			.select('MAX(t.sessionNumber)', 'max')
			.where('t.projectId = :projectId', { projectId })
			.getRawOne<{ max: number | null }>();
		const thread = {
			id: threadId,
			agentId,
			agentName,
			projectId,
			...access,
			taskId: taskId ?? null,
			taskVersionId: taskVersionId ?? null,
			sessionNumber: (maxResult?.max ?? 0) + 1,
			parentThreadId: metadata?.parentThreadId ?? null,
			parentAgentId: metadata?.parentAgentId ?? null,
			testTaskId: metadata?.testTaskId ?? null,
		};
		const insert = repository
			.createQueryBuilder()
			.insert()
			.values(thread)
			.orIgnore()
			.updateEntity(false);
		if (isPostgres) insert.returning('id');
		const result = await insert.execute();
		const persisted = await findSession();
		if (!persisted) throw new UserError('Session not found');
		return {
			thread: persisted,
			created: !isPostgres || (Array.isArray(result.raw) && result.raw.length > 0),
		};
	}

	/**
	 * Lists threads by update time, with the thread ID as a tie-breaker.
	 * Pass the previous page's cursor to continue the listing.
	 */
	async findByProjectIdPaginated(
		projectId: string,
		agentId: string,
		userId: string,
		limit: number,
		cursor?: string,
		filters: AgentSessionQueryFilters = {},
	): Promise<AgentExecutionThreadPage> {
		const query = this.createQueryBuilder('thread')
			.where('thread.projectId = :projectId', { projectId })
			.andWhere('thread.agentId = :agentId', { agentId })
			.andWhere(
				"(thread.accessScope = 'project' OR (thread.accessScope = 'user' AND thread.ownerId = :userId))",
				{ userId },
			);
		this.applyListFilters(query, filters, userId, this.updatedAtExpression());
		return await this.paginateByUpdatedAt(query, limit, cursor);
	}

	/**
	 * The owner's own top-level n8n Chat threads across the given `agentIds`
	 * (the agents the caller already resolved as currently reachable), newest
	 * `updatedAt` first.
	 *
	 * Selects only the columns the cross-agent thread list renders.
	 * `activeVersion.schema` loads in full — it is read for the published
	 * personalisation — but the draft schema, tools and skills never load.
	 *
	 * `options.search` matches the title case-insensitively. A thread without
	 * a title never matches: `LOWER(NULL) LIKE ...` is `NULL`, not true.
	 */
	async findN8nChatThreadsForOwner(
		userId: string,
		agentIds: string[],
		options: { limit: number; cursor?: string; search?: string },
	): Promise<AgentExecutionThreadPage> {
		const query = this.n8nChatThreadsQuery(userId, agentIds, options.search);
		if (!query) return { threads: [], nextCursor: null };

		return await this.paginateByUpdatedAt(query, options.limit, options.cursor);
	}

	/**
	 * One of the owner's own n8n Chat threads, by id. Same reachability
	 * filters as {@link findN8nChatThreadsForOwner}, for the chat page to read
	 * a single thread's title outside the recent-threads page.
	 */
	async findN8nChatThreadForOwner(
		userId: string,
		agentIds: string[],
		threadId: string,
	): Promise<AgentExecutionThread | null> {
		const query = this.n8nChatThreadsQuery(userId, agentIds);
		if (!query) return null;

		return await query.andWhere('thread.id = :threadId', { threadId }).getOne();
	}

	/** Shared base query for {@link findN8nChatThreadsForOwner} and
	 *  {@link findN8nChatThreadForOwner}. `null` when `agentIds` is empty, so
	 *  callers skip the query instead of running one that can match nothing. */
	private n8nChatThreadsQuery(
		userId: string,
		agentIds: string[],
		search?: string,
	): SelectQueryBuilder<AgentExecutionThread> | null {
		if (agentIds.length === 0) return null;

		const query = this.createQueryBuilder('thread')
			.leftJoinAndSelect('thread.agent', 'agent')
			.leftJoinAndSelect('agent.activeVersion', 'activeVersion')
			.select([
				'thread.id',
				'thread.title',
				'thread.updatedAt',
				'agent.id',
				'agent.name',
				'agent.projectId',
				'activeVersion.versionId',
				'activeVersion.schema',
			])
			.where('thread.ownerId = :userId', { userId })
			.andWhere("thread.accessScope = 'user'")
			.andWhere('thread.agentId IN (:...agentIds)', { agentIds });
		if (search) {
			query.andWhere(`LOWER(thread.title) LIKE :search ${LIKE_ESCAPE_CLAUSE}`, {
				search: `%${escapeLike(search.toLowerCase())}%`,
			});
		}
		// ponytail: the origin rule re-runs a correlated first-source subquery per
		// thread row; fine for one user's threads, add a stored thread origin
		// column if profiling shows it.
		this.applyOriginFilter(query, N8N_CHAT_PRODUCTION_SOURCE);

		return query;
	}

	/**
	 * How many of `userId`'s own n8n Chat threads reference each agent, for
	 * ranking an agent list by usage. `projectIds: null` means no restriction.
	 */
	async countN8nChatThreadsByAgent(
		userId: string,
		projectIds: string[] | null,
	): Promise<Map<string, number>> {
		if (projectIds?.length === 0) return new Map();

		const query = this.createQueryBuilder('thread')
			.select('thread.agentId', 'agentId')
			.addSelect('COUNT(*)', 'count')
			.where('thread.ownerId = :userId', { userId })
			.andWhere("thread.accessScope = 'user'")
			.groupBy('thread.agentId');
		// ponytail: the origin rule re-runs a correlated first-source subquery per
		// thread row; fine for one user's threads, add a stored thread origin
		// column if profiling shows it.
		this.applyOriginFilter(query, N8N_CHAT_PRODUCTION_SOURCE);

		if (projectIds !== null) {
			query.andWhere('thread.projectId IN (:...projectIds)', { projectIds });
		}

		const rows = await query.getRawMany<{ agentId: string; count: string }>();
		return new Map(rows.map((row) => [row.agentId, Number(row.count)]));
	}

	/** SQLite timestamps can omit milliseconds, so compare them in one format. */
	private updatedAtExpression(): string {
		return this.manager.connection.options.type === 'postgres'
			? 'thread.updatedAt'
			: "STRFTIME('%Y-%m-%d %H:%M:%f', thread.updatedAt)";
	}

	/** Cursor pagination shared by every `thread.updatedAt DESC` listing. */
	private async paginateByUpdatedAt(
		query: SelectQueryBuilder<AgentExecutionThread>,
		limit: number,
		cursor?: string,
	): Promise<AgentExecutionThreadPage> {
		const updatedAt = this.updatedAtExpression();
		if (updatedAt === 'thread.updatedAt') {
			query.orderBy(updatedAt, 'DESC');
		} else {
			// TypeORM needs a selected alias for the SQLite expression when paginating joins.
			query.addSelect(updatedAt, 'page_updated_at').orderBy('page_updated_at', 'DESC');
		}
		query.addOrderBy('thread.id', 'DESC').take(limit + 1);
		if (cursor) {
			// Timestamp-only cursors from older clients still work.
			const [timestamp, ...idParts] = cursor.split('|');
			const id = idParts.join('|');
			const date = new Date(timestamp);
			if (Number.isNaN(date.getTime()) || cursor.includes('\0') || (idParts.length && !id)) {
				throw new UserError('Invalid session cursor');
			}
			query.andWhere(
				id
					? `(${updatedAt} < :cursor OR (${updatedAt} = :cursor AND thread.id < :cursorId))`
					: `${updatedAt} < :cursor`,
				{ cursor: date, cursorId: id },
			);
		}
		const threads = await query.getMany();
		const hasMore = threads.length > limit;
		if (hasMore) threads.pop();

		const last = threads.at(-1);
		return {
			threads,
			nextCursor: hasMore && last ? `${last.updatedAt.toISOString()}|${last.id}` : null,
		};
	}

	private applyListFilters(
		query: SelectQueryBuilder<AgentExecutionThread>,
		filters: AgentSessionQueryFilters,
		userId: string,
		updatedAt: string,
	) {
		if (filters.sessionIds !== undefined) {
			query.andWhere(filters.sessionIds.length ? 'thread.id IN (:...sessionIds)' : '1 = 0', {
				sessionIds: filters.sessionIds,
			});
		}
		if (filters.scope === 'mine') {
			query.andWhere('thread.ownerId = :userId', { userId });
		}
		if (filters.updatedAfter) {
			query.andWhere(`${updatedAt} >= :updatedAfter`, {
				updatedAfter: filters.updatedAfter,
			});
		}
		if (filters.updatedBefore) {
			query.andWhere(`${updatedAt} <= :updatedBefore`, {
				updatedBefore: filters.updatedBefore,
			});
		}
		if (filters.status) {
			this.applyStatusFilter(query, filters.status);
		}
		if (filters.origin) {
			this.applyOriginFilter(query, filters.origin);
		}
		if (filters.previewOnly) this.applyPreviewFilter(query);
		if (filters.excludeReplays) query.andWhere('thread.isReplay = :isReplay', { isReplay: false });
	}

	async findExistingIds(ids: string[]): Promise<Set<string>> {
		if (ids.length === 0) return new Set();
		const rows = await this.find({
			where: { id: In(ids) },
			select: { id: true },
		});
		return new Set(rows.map((row) => row.id));
	}

	private applyStatusFilter(
		query: SelectQueryBuilder<AgentExecutionThread>,
		status: NonNullable<AgentSessionQueryFilters['status']>,
	) {
		const latestStatus = this.latestExecutionStatusSubquery(query);
		const pendingWakeup = this.pendingWakeupExistsSubquery(query);
		if (status === 'awaiting') {
			query.andWhere(
				`((${latestStatus}) = 'awaiting' OR (EXISTS ${pendingWakeup} AND COALESCE((${latestStatus}), '') NOT IN ('running', 'error')))`,
			);
		} else if (status === 'running' || status === 'error') {
			query.andWhere(`(${latestStatus}) = :sessionStatus`, { sessionStatus: status });
		} else if (status === 'succeeded') {
			query.andWhere(`(${latestStatus}) = 'success' AND NOT EXISTS ${pendingWakeup}`);
		} else {
			query.andWhere(`(${latestStatus}) = :sessionStatus AND NOT EXISTS ${pendingWakeup}`, {
				sessionStatus: status,
			});
		}
	}

	private pendingWakeupExistsSubquery(query: SelectQueryBuilder<AgentExecutionThread>): string {
		return query
			.subQuery()
			.select('1')
			.from(AgentWakeupTimer, 'pendingWakeup')
			.where('pendingWakeup.threadId = thread.id')
			.andWhere("pendingWakeup.status = 'pending'")
			.getQuery();
	}

	private applyPreviewFilter(query: SelectQueryBuilder<AgentExecutionThread>) {
		query
			.andWhere("thread.accessScope = 'user'")
			.andWhere('thread.parentThreadId IS NULL')
			.andWhere('thread.taskId IS NULL')
			.andWhere(`${this.normalizedFirstSource(query)} IN (:...previewThreadSources)`, {
				previewThreadSources: [...PREVIEW_THREAD_SOURCES],
			});
	}

	private latestExecutionStatusSubquery(query: SelectQueryBuilder<AgentExecutionThread>): string {
		return query
			.subQuery()
			.select('latestExecution.status')
			.from(AgentExecution, 'latestExecution')
			.where('latestExecution.threadId = thread.id')
			.orderBy('latestExecution.createdAt', 'DESC')
			.addOrderBy('latestExecution.id', 'DESC')
			.limit(1)
			.getQuery();
	}

	private normalizedFirstSource(query: SelectQueryBuilder<AgentExecutionThread>): string {
		const firstSource = query
			.subQuery()
			.select('sourceExecution.source')
			.from(AgentExecution, 'sourceExecution')
			.where('sourceExecution.threadId = thread.id')
			.andWhere('sourceExecution.source IS NOT NULL')
			.orderBy('sourceExecution.createdAt', 'ASC')
			.addOrderBy('sourceExecution.id', 'ASC')
			.limit(1)
			.getQuery();
		return `LOWER(TRIM(COALESCE((${firstSource}), '')))`;
	}

	private applyOriginFilter(
		query: SelectQueryBuilder<AgentExecutionThread>,
		origin: AgentSessionOrigin,
	): void {
		const normalizedSource = this.normalizedFirstSource(query);
		const isSubAgent =
			'(thread."parentThreadId" IS NOT NULL OR ' +
			`${normalizedSource} IN ('subagent', 'sub-agent'))`;
		const isSchedule =
			`(NOT ${isSubAgent} AND ` + `(thread."taskId" IS NOT NULL OR ${normalizedSource} = 'task'))`;
		const isDirect = `(NOT ${isSubAgent} AND NOT ${isSchedule})`;

		if (origin === 'sub-agent') {
			query.andWhere(isSubAgent);
		} else if (origin === 'schedule') {
			query.andWhere(isSchedule);
		} else if (origin === 'preview') {
			query.andWhere(`${isDirect} AND ${normalizedSource} IN (:...previewThreadSources)`, {
				previewThreadSources: [...PREVIEW_THREAD_SOURCES],
			});
		} else {
			query.andWhere(`${isDirect} AND ${normalizedSource} = :sessionOrigin`, {
				sessionOrigin: origin,
			});
		}
	}

	async findMemoryThreadsForProject(
		projectId: string,
	): Promise<Array<Pick<AgentExecutionThread, 'id' | 'agentId'>>> {
		return await this.find({ select: ['id', 'agentId'], where: { projectId } });
	}

	async findManyByIds(ids: string[]): Promise<AgentExecutionThread[]> {
		if (ids.length === 0) return [];
		return await this.findBy({ id: In(ids) });
	}

	/**
	 * Top-level private sessions of one user with any instance (system) agent,
	 * in every project, oldest first. It does not check that a provider is
	 * registered for the agent, so user deletion finds every session.
	 */
	async findOwnedSystemAgentSessions(
		ownerId: string,
	): Promise<Array<Pick<AgentExecutionThread, 'id' | 'agentId' | 'projectId'>>> {
		return await this.find({
			select: ['id', 'agentId', 'projectId'],
			where: {
				ownerId,
				accessScope: 'user',
				parentThreadId: IsNull(),
				agent: { scope: 'instance' },
			},
			order: { createdAt: 'ASC', id: 'ASC' },
		});
	}

	/** Include private child sessions and agents whose provider is no longer registered. */
	async findPrivateSystemAgentSessionsForDeletion(
		ownerId: string,
	): Promise<Array<Pick<AgentExecutionThread, 'id' | 'agentId' | 'projectId'>>> {
		return await this.find({
			select: ['id', 'agentId', 'projectId'],
			where: { ownerId, accessScope: 'user', agent: { scope: 'instance' } },
			order: { createdAt: 'DESC', id: 'DESC' },
		});
	}

	/** One top-level private session of a user with an agent. */
	async findOwnedById(
		agentId: string,
		ownerId: string,
		threadId: string,
	): Promise<AgentExecutionThread | null> {
		return await this.findOneBy(ownedSessionWhere(agentId, ownerId, threadId));
	}

	/**
	 * Rename a top-level private session of a user with an agent. Returns false
	 * when no such session exists.
	 */
	async renameOwned(
		agentId: string,
		ownerId: string,
		threadId: string,
		title: string,
		ctx: OperationContext,
	): Promise<boolean> {
		const result = await this.managerFor(ctx).update(
			AgentExecutionThread,
			ownedSessionWhere(agentId, ownerId, threadId),
			{ title },
		);
		return result.affected === 1;
	}

	/**
	 * Store a generated title and emoji on a thread that has no title yet. A
	 * title that the user set before the generated one arrived stays. Returns
	 * whether the thread got the title.
	 */
	async setGeneratedTitle(threadId: string, title: string, emoji: string | null): Promise<boolean> {
		const result = await this.update(
			{ id: threadId, title: IsNull() },
			{ title, ...(emoji && { emoji }) },
		);
		return result.affected === 1;
	}

	/**
	 * Move a top-level private session of a user with an agent to another
	 * project, with its chat attachments. Returns false when no such session
	 * exists. The caller must check that the user can use the target project,
	 * and run this in a transaction.
	 */
	async moveOwned(
		agentId: string,
		ownerId: string,
		threadId: string,
		projectId: string,
		ctx: OperationContext,
	): Promise<boolean> {
		const manager = this.managerFor(ctx);
		const result = await manager.update(
			AgentExecutionThread,
			ownedSessionWhere(agentId, ownerId, threadId),
			{ projectId },
		);
		if (result.affected !== 1) return false;
		// Attachment lookups and session deletion filter on the project of the thread.
		await manager.update(AgentChatAttachment, { agentId, threadId }, { projectId });
		return true;
	}

	/**
	 * One page of the top-level private sessions of a user with an agent,
	 * newest first. `before` is the last session of the previous page. The
	 * `id` breaks ties between sessions with the same `updatedAt`, so no
	 * session is skipped or repeated across pages.
	 */
	async findOwnedHistoryPage(
		agentId: string,
		ownerId: string,
		limit: number,
		search?: string,
		before?: AgentExecutionThreadKeyset,
	): Promise<AgentExecutionThreadKeysetPage> {
		const updatedAt = this.updatedAtExpression();
		const query = this.createQueryBuilder('thread')
			.where('thread.agentId = :agentId', { agentId })
			.andWhere('thread.ownerId = :ownerId', { ownerId })
			.andWhere("thread.accessScope = 'user'")
			.andWhere('thread.parentThreadId IS NULL');
		const term = search?.trim().toLowerCase();
		if (term) {
			query.andWhere(`LOWER(thread.title) LIKE :search ${LIKE_ESCAPE_CLAUSE}`, {
				search: `%${escapeLike(term)}%`,
			});
		}
		if (before) {
			query.andWhere(
				`(${updatedAt} < :beforeAt OR (${updatedAt} = :beforeAt AND thread.id < :beforeId))`,
				{ beforeAt: before.updatedAt, beforeId: before.id },
			);
		}
		// Order by the same expression as the keyset, so ties stored in another format stay together.
		const threads = await query
			.orderBy(updatedAt, 'DESC')
			.addOrderBy('thread.id', 'DESC')
			.limit(limit + 1)
			.getMany();
		const hasMore = threads.length > limit;
		if (hasMore) threads.pop();
		return { threads, hasMore };
	}

	async findIdsByAgentId(agentId: string): Promise<string[]> {
		const threads = await this.find({ select: { id: true }, where: { agentId } });
		return threads.map((thread) => thread.id);
	}

	/** Sessions of an agent last updated before `cutoff`, oldest first, for pruning. */
	async findByAgentUpdatedBefore(
		agentId: string,
		cutoff: Date,
		limit: number,
	): Promise<AgentExecutionThread[]> {
		const updatedAt = this.updatedAtExpression();
		return await this.createQueryBuilder('thread')
			.where('thread.agentId = :agentId', { agentId })
			.andWhere(`${updatedAt} < :cutoff`, { cutoff })
			.orderBy(updatedAt, 'ASC')
			.addOrderBy('thread.id', 'ASC')
			.limit(limit)
			.getMany();
	}

	async findByParentThreadId(
		parentThreadId: string,
		projectId: string,
	): Promise<AgentExecutionThread[]> {
		return await this.find({
			where: { parentThreadId, projectId },
			order: { createdAt: 'ASC' },
		});
	}

	/**
	 * The thread and the threads that delegated to it, from `threadId` up to
	 * the root. A thread without a row (an inline agent, or a thread that is
	 * not created yet) ends the chain with `agentId: null`.
	 */
	async findDelegationChain(
		threadId: string,
	): Promise<Array<{ id: string; agentId: string | null }>> {
		const chain: Array<{ id: string; agentId: string | null }> = [];
		const seen = new Set<string>();
		let id: string | null = threadId;
		// ponytail: one query per level; use a recursive CTE if delegation trees get deep.
		while (id !== null && !seen.has(id)) {
			seen.add(id);
			const thread: Pick<AgentExecutionThread, 'agentId' | 'parentThreadId'> | null =
				await this.findOne({ select: ['agentId', 'parentThreadId'], where: { id } });
			chain.push({ id, agentId: thread?.agentId ?? null });
			id = thread?.parentThreadId ?? null;
		}
		return chain;
	}

	/** `undefined` when the thread does not exist yet: its first turn creates it. */
	async findTestChatState(threadId: string): Promise<TestChatState | undefined> {
		const thread = await this.findOne({
			select: ['testChat', 'testChatSimulator', 'testChatHadWorld'],
			where: { id: threadId },
		});
		return thread
			? {
					testChat: thread.testChat,
					simulator: thread.testChatSimulator ?? null,
					hadWorld: thread.testChatHadWorld,
				}
			: undefined;
	}

	/**
	 * Marks the thread and, in the same statement, saves the simulator of the chat if it has
	 * none. `hadWorld` also marks that the chat had a simulated world. The update never clears
	 * that mark. The returned simulator is the earlier one when another turn saved first.
	 * `undefined` when the thread does not exist.
	 */
	async markTestChat(
		threadId: string,
		simulator: TestChatSimulatorChoice,
		hadWorld = false,
	): Promise<TestChatMark | undefined> {
		const isPostgres = this.manager.connection.options.type === 'postgres';
		const mark = this.createQueryBuilder()
			.update()
			.set({
				testChat: true,
				...(hadWorld ? { testChatHadWorld: true } : {}),
				testChatSimulator: () =>
					isPostgres
						? 'COALESCE("testChatSimulator", CAST(:simulator AS json))'
						: 'COALESCE("testChatSimulator", :simulator)',
			})
			.setParameter('simulator', JSON.stringify(simulator));
		// The database lets only one update find the thread without the marker.
		const first = await mark.where({ id: threadId, testChat: false }).execute();
		if ((first.affected ?? 0) > 0) return { simulator, started: true };
		const again = await mark.where({ id: threadId }).execute();
		if ((again.affected ?? 0) === 0) return undefined;
		const saved = (await this.findTestChatState(threadId))?.simulator;
		return saved ? { simulator: saved, started: false } : undefined;
	}

	/** Marks a session of a model comparison. `false` when the session does not exist yet. */
	async markReplay(threadId: string): Promise<boolean> {
		const result = await this.update({ id: threadId }, { isReplay: true });
		return (result.affected ?? 0) > 0;
	}

	async findProjectId(threadId: string): Promise<string | null> {
		const thread = await this.findOne({ select: ['projectId'], where: { id: threadId } });
		return thread?.projectId ?? null;
	}

	/** A schedule test runs one turn, like the scheduled run, and no background work. */
	async isScheduleTest(threadId: string): Promise<boolean> {
		return await this.existsBy({ id: threadId, testTaskId: Not(IsNull()) });
	}

	/** Bump updatedAt to now so the thread sorts to top of the list. */
	async bumpUpdatedAt(threadId: string, ctx: OperationContext = {}): Promise<void> {
		await this.managerFor(ctx).update(AgentExecutionThread, threadId, { updatedAt: new Date() });
	}

	/** Atomically increment token and cost counters on a thread in a single UPDATE.
	 * Pass the `ctx` from `TransactionRunner.run` to apply the increment inside
	 * the same transaction as the matching execution-cost update. */
	async incrementUsage(
		threadId: string,
		promptTokens: number,
		completionTokens: number,
		cost: number,
		duration: number,
		ctx: OperationContext = {},
	): Promise<void> {
		const set: Record<string, () => string> = {
			totalPromptTokens: () => '"totalPromptTokens" + :promptTokens',
			totalCompletionTokens: () => '"totalCompletionTokens" + :completionTokens',
		};
		if (cost > 0) {
			set.totalCost = () => '"totalCost" + :cost';
		}
		if (duration > 0) {
			set.totalDuration = () => '"totalDuration" + :duration';
		}

		await this.managerFor(ctx)
			.createQueryBuilder()
			.update(AgentExecutionThread)
			.set(set)
			.where('id = :threadId', { threadId })
			.setParameters({ promptTokens, completionTokens, cost, duration })
			.execute();
	}

	async deleteSession(
		projectId: string,
		agentId: string,
		threadId: string,
		userId: string,
		ctx: OperationContext,
		options: { allowRunningDescendants?: boolean } = {},
	): Promise<{ status: 'deleted'; refs: AgentSessionDeletionRefs[] } | { status: 'busy' } | null> {
		const manager = this.managerFor(ctx);
		const thread = await manager.findOne(AgentExecutionThread, {
			where: accessibleSessionWhere(projectId, agentId, threadId, userId),
			lock:
				manager.connection.options.type === 'postgres' ? { mode: 'pessimistic_write' } : undefined,
		});
		if (!thread) return null;

		const sessions = await this.findSessionTree(manager, thread);
		const threadIds = sessions.map((session) => session.id);
		// A finished parent turn can still have a running background child. Deleting
		// the tree would drop that child's rows while the run keeps calling tools.
		const runningThreadIds = options.allowRunningDescendants ? [threadId] : threadIds;
		const hasRunningWork = await manager.exists(AgentExecution, {
			where: { threadId: In(runningThreadIds), status: 'running' },
		});
		if (hasRunningWork) return { status: 'busy' };
		if (!options.allowRunningDescendants) {
			const hasRunningJob = await manager.exists(AgentBackgroundJob, {
				where: { parentThreadId: In(threadIds), status: 'running' },
			});
			if (hasRunningJob) return { status: 'busy' };
		}

		const refs: AgentSessionDeletionRefs[] = [];
		for (const session of sessions) {
			refs.push(await this.deleteSessionData(manager, projectId, session.agentId, session.id));
		}
		return { status: 'deleted', refs };
	}

	private async findSessionTree(
		manager: EntityManager,
		root: AgentExecutionThread,
	): Promise<Pick<AgentExecutionThread, 'id' | 'agentId'>[]> {
		const sessions: Pick<AgentExecutionThread, 'id' | 'agentId'>[] = [root];
		const visited = new Set([root.id]);
		let parents = [root.id];
		while (parents.length > 0) {
			const next: string[] = [];
			for (const batch of chunk(parents, CHECKPOINT_BATCH_SIZE)) {
				const children = await manager.find(AgentExecutionThread, {
					select: ['id', 'agentId'],
					where: { projectId: root.projectId, parentThreadId: In(batch) },
				});
				for (const child of children) {
					if (visited.has(child.id)) continue;
					visited.add(child.id);
					sessions.push(child);
					next.push(child.id);
				}
			}
			parents = next;
		}
		return sessions;
	}

	private async deleteSessionData(
		manager: EntityManager,
		projectId: string,
		agentId: string,
		threadId: string,
	): Promise<AgentSessionDeletionRefs> {
		const { attachments, executionLogs } = await this.findExternalRefs(
			manager,
			projectId,
			threadId,
		);
		const checkpointRunIds = await this.findSessionCheckpointRunIds(manager, agentId, threadId);
		for (const batch of chunk(checkpointRunIds, CHECKPOINT_BATCH_SIZE)) {
			await manager.delete(AgentCheckpoint, batch);
		}
		if (attachments.length > 0) {
			await manager.delete(
				AgentChatAttachment,
				attachments.map(({ id }) => id),
			);
		}
		await manager.delete(AgentExecutionThread, { id: threadId });

		return {
			agentId,
			threadId,
			executionLogs,
			attachmentBinaryDataIds: attachments.map(({ binaryDataId }) => binaryDataId),
		};
	}

	private async findSessionCheckpointRunIds(
		manager: EntityManager,
		agentId: string,
		threadId: string,
	): Promise<string[]> {
		const parents = await manager.find(AgentCheckpoint, {
			select: ['runId', 'agentId', 'state'],
			where: { agentId, threadId },
		});
		const checkpoints = parents.map((row) => ({ row, agentId }));
		const visited = new Set(checkpoints.map(({ row }) => checkpointKey(agentId, row.runId)));
		let currentLevel = checkpoints;

		while (currentLevel.length > 0) {
			const children = collectUnvisitedChildCheckpoints(currentLevel, visited);
			if (children.length === 0) break;
			const childRows = await this.findCheckpointRows(manager, children);
			currentLevel = childRows.flatMap((row) =>
				row.agentId ? [{ row, agentId: row.agentId }] : [],
			);
			checkpoints.push(...currentLevel);
		}

		return checkpoints.map(({ row }) => row.runId);
	}

	private async findCheckpointRows(
		manager: EntityManager,
		checkpoints: DelegatedChildCheckpoint[],
	): Promise<AgentCheckpoint[]> {
		const rows: AgentCheckpoint[] = [];
		for (const batch of chunk(checkpoints, CHECKPOINT_BATCH_SIZE)) {
			rows.push(
				...(await manager.find(AgentCheckpoint, {
					select: ['runId', 'agentId', 'state'],
					where: batch,
				})),
			);
		}

		return rows;
	}

	private async findExternalRefs(
		manager: EntityManager,
		projectId: string,
		threadId: string,
	): Promise<{
		executionLogs: AgentSessionDeletionRefs['executionLogs'];
		attachments: Array<Pick<AgentChatAttachment, 'id' | 'binaryDataId'>>;
	}> {
		const executionLogs = await manager.find(AgentExecution, {
			select: ['id', 'storedAt'],
			where: { threadId, storedAt: Not('db') },
		});

		const attachments = await manager.find(AgentChatAttachment, {
			select: ['id', 'binaryDataId'],
			where: { projectId, threadId },
		});

		return { executionLogs, attachments };
	}

	async findTaskStop(threadId: string, ctx: OperationContext = {}): Promise<TaskStopScope | null> {
		const thread = await this.managerFor(ctx).findOneBy(AgentExecutionThread, { id: threadId });
		return this.readStop(thread);
	}

	async saveStop(stop: TaskStopScope, ctx: OperationContext) {
		const { threadId, ...taskStop } = stop;
		await this.managerFor(ctx).update(AgentExecutionThread, { id: threadId }, { taskStop });
		return stop;
	}

	/**
	 * Collect unfinished work for the Stop request. A settled job without a
	 * delivered result is unfinished, because the stop report delivers it.
	 */
	async captureStopTargets(threadId: string, ctx: OperationContext) {
		const manager = this.managerFor(ctx);

		const threads = new Set([threadId]);
		let parents = [threadId];

		while (parents.length) {
			const children = await manager.find(AgentExecutionThread, {
				where: { parentThreadId: In(parents) },
				select: ['id'],
			});

			parents = children.filter((child) => !threads.has(child.id)).map((child) => child.id);
			for (const id of parents) threads.add(id);
		}

		const ids = [...threads];
		const [executions, jobs] = await Promise.all([
			manager.find(AgentExecution, {
				where: [
					{ threadId: In(ids), status: 'running' },
					{ threadId: In(ids), hitlStatus: 'suspended' },
				],
				select: ['id'],
			}),
			manager.find(AgentBackgroundJob, {
				where: [
					{ parentThreadId: In(ids), status: In(['running', 'suspended']) },
					{ parentThreadId: In(ids), notifiedAt: IsNull() },
				],
				select: ['id'],
			}),
		]);

		return {
			executionIds: executions.map(({ id }) => id),
			jobIds: jobs.map(({ id }) => id),
			threadIds: ids.filter((id) => id !== threadId),
		};
	}

	async findJobsCapturedByStop(request: TaskStopScope, ctx: OperationContext = {}) {
		return await this.managerFor(ctx).findBy(AgentBackgroundJob, {
			id: In(request.generation.jobIds),
		});
	}

	async findStopTargetsStillActive(request: TaskStopScope, ctx: OperationContext = {}) {
		const executions = await this.managerFor(ctx).find(AgentExecution, {
			where: [
				{ id: In(request.generation.executionIds), status: 'running' },
				{ id: In(request.generation.executionIds), hitlStatus: 'suspended' },
			],
			select: ['id'],
		});

		const jobs = await this.findJobsCapturedByStop(request, ctx);

		return [
			...jobs
				.filter((job) => ['running', 'suspended'].includes(job.status))
				.map((job) => ({ jobId: job.id, title: job.title })),
			...executions
				.filter((execution) => !jobs.some((job) => job.childExecutionId === execution.id))
				.map((execution) => ({ jobId: execution.id, title: 'Current response' })),
		];
	}

	/** A queued report owns these job notifications, including on another main. */
	async hasTaskStopWithId(stopId: string) {
		const expression =
			this.manager.connection.options.type === 'postgres'
				? "thread.\"taskStop\"->'pause'->>'id'"
				: "json_extract(thread.taskStop, '$.pause.id')";

		return await this.createQueryBuilder('thread')
			.where(`${expression} = :stopId`, { stopId })
			.getExists();
	}

	/** Stops on this thread and its ancestors whose report has not run yet. */
	async findPendingStopReports(threadId: string): Promise<TaskStopScope[]> {
		const stops: TaskStopScope[] = [];
		const seen = new Set<string>();
		let id: string | null = threadId;

		while (id && !seen.has(id)) {
			seen.add(id);
			const thread: AgentExecutionThread | null = await this.findOneBy({ id });
			const stop = this.readStop(thread);

			if (stop && !stop.pause.reportedAt) stops.push(stop);

			id = thread?.parentThreadId ?? null;
		}

		return stops;
	}

	async markChatResumedAfterStop(threadId: string, userInitiated: boolean, ctx: OperationContext) {
		if (!userInitiated) return;

		const stop = await this.findTaskStop(threadId, ctx);
		if (!stop?.pause.reportedAt || stop.pause.resumedAt) return;

		stop.pause.resumedAt = new Date().toISOString();

		await this.saveStop(stop, ctx);
	}

	async finalizeStopReport(
		threadId: string,
		stopId: string,
		executionId: string,
		ctx: OperationContext,
	) {
		const stop = await this.findTaskStop(threadId, ctx);
		if (!stop || stop.pause.id !== stopId || stop.pause.reportedAt) return;

		const execution = await this.managerFor(ctx).findOneBy(AgentExecution, { id: executionId });
		stop.pause.reportedAt = new Date().toISOString();
		stop.pause.reportFailed = !execution || execution.status !== 'success';
		await this.saveStop(stop, ctx);

		await this.managerFor(ctx).update(
			AgentBackgroundJob,
			{
				id: In(stop.generation.jobIds),
				pauseRequestId: stopId,
				status: In(['paused', 'completed', 'failed', 'cancelled']),
			},
			{ notifiedAt: new Date(stop.pause.reportedAt), wakeAttemptId: null },
		);
	}

	private readStop(thread: AgentExecutionThread | null): TaskStopScope | null {
		if (!thread?.taskStop) return null;
		const stop = thread.taskStop;

		return {
			...stop,
			threadId: thread.id,
			pause: stop.pause ?? {
				id: `legacy:${thread.id}:${stop.requestedAt}`,
				reportedAt: stop.requestedAt,
				resumedAt: stop.requestedAt,
			},
		};
	}
}

function parseChildCheckpoints(
	state: string | null,
	parentAgentId: string,
): DelegatedChildCheckpoint[] {
	if (!state) return [];

	try {
		return getDelegatedChildCheckpoints(jsonParse<SerializableAgentState>(state), parentAgentId);
	} catch {
		return [];
	}
}

function collectUnvisitedChildCheckpoints(
	checkpoints: Array<{ row: AgentCheckpoint; agentId: string }>,
	visited: Set<string>,
): DelegatedChildCheckpoint[] {
	const children: DelegatedChildCheckpoint[] = [];
	for (const { row, agentId } of checkpoints) {
		for (const child of parseChildCheckpoints(row.state, agentId)) {
			const key = checkpointKey(child.agentId, child.runId);
			if (visited.has(key)) continue;

			visited.add(key);
			children.push(child);
		}
	}

	return children;
}

function checkpointKey(agentId: string, runId: string): string {
	return `${agentId}\0${runId}`;
}
