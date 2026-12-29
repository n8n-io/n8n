import { BaseRepository, escapeLike, LIKE_ESCAPE_CLAUSE, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { DataSource, type ObjectLiteral, type SelectQueryBuilder } from '@n8n/typeorm';

import { AgentExecution } from '../entities/agent-execution.entity';
import { AgentMessageQueue } from '../entities/agent-message-queue.entity';
import { AgentExecutionThread } from '../entities/agent-execution-thread.entity';
import { AgentMessageEntity } from '../entities/agent-message.entity';
import type {
	SystemAgentConversationMessage,
	SystemAgentConversationScope,
	SystemAgentConversationThread,
	SystemAgentMessageFilter,
	SystemAgentMessageQuery,
	SystemAgentThreadListScope,
} from '../system-agents/system-agent-conversation.service';

/**
 * The position of a row in the conversation. A row enters the conversation
 * when the runtime consumes it, not when it is queued. The runtime orders its
 * history by this time, so a message sent during a turn comes after the
 * replies of that turn.
 */
const MESSAGE_AT = 'COALESCE(m.modelContextAt, m.createdAt)';

/** Postgres cannot match a JSON column with `LIKE`, so cast it to text first. */
const MESSAGE_TEXT = 'CAST(m.content AS TEXT)';

const contains = (text: string) => `%${escapeLike(text)}%`;

class AgentSessionTable extends BaseRepository<AgentExecutionThread> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentExecutionThread, dataSource.manager, transactionRunner);
	}
}

/**
 * Reads of the conversations that users had with a system agent. Each read is
 * limited to the top-level private sessions of one user in one project.
 */
@Service()
export class SystemAgentConversationRepository {
	private readonly table: AgentSessionTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new AgentSessionTable(dataSource, transactionRunner);
	}

	/** A claim starts an execution in the same transaction. A terminal execution can
	 * still have a queue row until the next drain, but it has no work left. */
	async hasActiveTurn(agentId: string, threadId: string): Promise<boolean> {
		if (!this.hasTables()) {
			throw new UnexpectedError(
				'Cannot check system agent turn status because the Agents module is not loaded.',
			);
		}
		return await this.table
			.createQueryBuilder('t')
			.leftJoin(AgentMessageQueue, 'q', 'q.threadId = t.id AND q.executionId IS NULL')
			.leftJoin(AgentExecution, 'e', 'e.threadId = t.id AND e.status = :status', {
				status: 'running',
			})
			.where('t.agentId = :agentId AND t.id = :threadId', { agentId, threadId })
			.andWhere('(q.id IS NOT NULL OR e.id IS NOT NULL)')
			.getExists();
	}

	/** Sessions with a title or a shown message that matches, newest first. */
	async searchThreads(
		scope: SystemAgentThreadListScope,
		search: { query: string; match: SystemAgentMessageFilter[]; limit: number },
	): Promise<SystemAgentConversationThread[]> {
		if (!this.hasTables()) return [];
		const qb = this.startedThreads(scope);
		const params: ObjectLiteral = {};
		const messageMatch = qb
			.subQuery()
			.select('1')
			.from(AgentMessageEntity, 'm')
			.where('m.threadId = t.id')
			.andWhere(this.shownRowCondition(params))
			.andWhere(this.filtersCondition(search.match, params, 'match'))
			.getQuery();
		params.titlePattern = contains(search.query.toLowerCase());
		qb.andWhere(
			`(LOWER(t.title) LIKE :titlePattern ${LIKE_ESCAPE_CLAUSE} OR EXISTS ${messageMatch})`,
		).setParameters(params);
		return await this.newestThreads(qb, search.limit);
	}

	/** Sessions that hold a message, newest first. */
	async listThreads(
		scope: SystemAgentThreadListScope,
		limit: number,
	): Promise<SystemAgentConversationThread[]> {
		if (!this.hasTables()) return [];
		return await this.newestThreads(this.startedThreads(scope), limit);
	}

	/** The number of sessions that {@link listThreads} pages over. */
	async countThreads(scope: SystemAgentThreadListScope): Promise<number> {
		if (!this.hasTables()) return 0;
		return await this.startedThreads(scope).getCount();
	}

	async findThread(
		scope: SystemAgentConversationScope,
		threadId: string,
	): Promise<{ id: string; title: string } | null> {
		if (!this.hasTables()) return null;
		const thread = await this.ownedThreads(scope)
			.select(['t.id', 't.title'])
			.andWhere('t.id = :threadId', { threadId })
			.getOne();
		return thread ? { id: thread.id, title: thread.title ?? '' } : null;
	}

	/**
	 * Shown messages of one owned session, ordered by {@link MESSAGE_AT}, then
	 * by id. A session of another user, project or agent gives no rows.
	 */
	async readMessages(
		scope: SystemAgentConversationScope,
		threadId: string,
		query: SystemAgentMessageQuery,
	): Promise<SystemAgentConversationMessage[]> {
		if (!this.hasTables() || query.limit <= 0) return [];
		const params: ObjectLiteral = { threadId };
		const qb = this.table.manager
			.createQueryBuilder(AgentMessageEntity, 'm')
			// `modelContent` holds the enriched model input, which can be much
			// larger than what the user wrote.
			.select(['m.id', 'm.role', 'm.createdAt', 'm.modelContextAt', 'm.content'])
			.where('m.threadId = :threadId');
		const owned = this.applyOwnership(
			qb.subQuery().select('1').from(AgentExecutionThread, 't').where('t.id = m.threadId'),
			scope,
		);
		qb.andWhere(`EXISTS ${owned.getQuery()}`).setParameters(owned.getParameters());
		qb.andWhere(this.shownRowCondition(params));
		if (query.match?.length) qb.andWhere(this.filtersCondition(query.match, params, 'match'));
		if (query.messageId !== undefined) {
			params.messageId = query.messageId;
			qb.andWhere('m.id = :messageId');
		}
		if (query.boundary) {
			const { createdAt, id, side, inclusive } = query.boundary;
			const timeOp = side === 'before' ? '<' : '>';
			const idOp = `${timeOp}${inclusive ? '=' : ''}`;
			params.boundaryAt = createdAt;
			params.boundaryId = id;
			qb.andWhere(
				`(${MESSAGE_AT} ${timeOp} :boundaryAt OR (${MESSAGE_AT} = :boundaryAt AND m.id ${idOp} :boundaryId))`,
			);
		}
		const order = query.order === 'newest-first' ? 'DESC' : 'ASC';
		const rows = await qb
			.setParameters(params)
			.orderBy(MESSAGE_AT, order)
			.addOrderBy('m.id', order)
			.take(query.limit)
			.getMany();
		return rows.map((row) => ({
			id: row.id,
			role: row.role,
			createdAt: row.modelContextAt ?? row.createdAt,
			content: JSON.stringify(row.content),
		}));
	}

	/**
	 * The sessions that the user sees in the sidebar: private top-level sessions
	 * with the agent. Delegated child sessions (`parentThreadId`) are not
	 * conversations of the user.
	 */
	private ownedThreads(
		scope: SystemAgentConversationScope,
	): SelectQueryBuilder<AgentExecutionThread> {
		return this.applyOwnership(this.table.createQueryBuilder('t'), scope);
	}

	private applyOwnership<E extends ObjectLiteral>(
		qb: SelectQueryBuilder<E>,
		scope: SystemAgentConversationScope,
	): SelectQueryBuilder<E> {
		return qb
			.andWhere('t.agentId = :agentId', { agentId: scope.agentId })
			.andWhere('t.ownerId = :userId', { userId: scope.userId })
			.andWhere("t.accessScope = 'user'")
			.andWhere('t.parentThreadId IS NULL')
			.andWhere('t.projectId = :projectId', { projectId: scope.projectId });
	}

	/**
	 * Owned sessions other than the current one that hold a shown message. The
	 * chat creates the session before the first send, and a session that holds
	 * only hidden or unconsumed rows has nothing to recall.
	 */
	private startedThreads(
		scope: SystemAgentThreadListScope,
	): SelectQueryBuilder<AgentExecutionThread> {
		const qb = this.ownedThreads(scope);
		const params: ObjectLiteral = {};
		const hasMessages = qb
			.subQuery()
			.select('1')
			.from(AgentMessageEntity, 'm')
			.where('m.threadId = t.id')
			.andWhere(this.shownRowCondition(params))
			.getQuery();
		return qb
			.andWhere('t.id != :excludeThreadId', { excludeThreadId: scope.excludeThreadId })
			.andWhere(`EXISTS ${hasMessages}`)
			.setParameters(params);
	}

	private async newestThreads(
		qb: SelectQueryBuilder<AgentExecutionThread>,
		limit: number,
	): Promise<SystemAgentConversationThread[]> {
		const threads = await qb
			// Only what the caller returns, not the session counters and task data.
			.select(['t.id', 't.title', 't.updatedAt'])
			.orderBy(this.updatedAtExpression(), 'DESC')
			// Tiebreak so equal timestamps still page deterministically.
			.addOrderBy('t.id', 'DESC')
			.limit(limit)
			.getMany();
		return threads.map((thread) => ({
			id: thread.id,
			title: thread.title ?? '',
			updatedAt: thread.updatedAt,
		}));
	}

	/**
	 * Rows that are part of the conversation. Machine turns, such as stop
	 * reports and hidden system messages, carry `origin.hidden`. An input with
	 * an origin and no `modelContextAt` is still queued, was discarded or was
	 * rejected: the runtime history leaves it out.
	 */
	private shownRowCondition(params: ObjectLiteral): string {
		params.hiddenOrigin = '%"hidden":true%';
		return (
			'((m.origin IS NULL OR CAST(m.origin AS TEXT) NOT LIKE :hiddenOrigin)' +
			' AND (m.modelContextAt IS NOT NULL OR m.origin IS NULL))'
		);
	}

	/** A row matches when it matches one of the filters. */
	private filtersCondition(
		filters: SystemAgentMessageFilter[],
		params: ObjectLiteral,
		prefix: string,
	): string {
		if (filters.length === 0) return '1 = 1';
		const conditions = filters.map((filter, index) => {
			const key = `${prefix}${index}`;
			const parts: string[] = [];
			if (filter.roles) {
				params[`${key}Roles`] = filter.roles;
				parts.push(`m.role IN (:...${key}Roles)`);
			}
			if (filter.text !== undefined) {
				params[`${key}Text`] = contains(filter.text.toLowerCase());
				parts.push(`LOWER(${MESSAGE_TEXT}) LIKE :${key}Text ${LIKE_ESCAPE_CLAUSE}`);
			}
			if (filter.containsAny) {
				const alternatives = filter.containsAny.map((text, i) => {
					params[`${key}Any${i}`] = contains(text);
					return `${MESSAGE_TEXT} LIKE :${key}Any${i} ${LIKE_ESCAPE_CLAUSE}`;
				});
				parts.push(alternatives.length > 0 ? `(${alternatives.join(' OR ')})` : '1 = 0');
			}
			for (const [i, text] of (filter.containsNone ?? []).entries()) {
				params[`${key}None${i}`] = contains(text);
				parts.push(`${MESSAGE_TEXT} NOT LIKE :${key}None${i} ${LIKE_ESCAPE_CLAUSE}`);
			}
			return parts.length > 0 ? `(${parts.join(' AND ')})` : '1 = 1';
		});
		return `(${conditions.join(' OR ')})`;
	}

	/**
	 * `updatedAt` as a sortable value. SQLite can hold these timestamps in more
	 * than one text format, so it sorts a normalized form, as
	 * `AgentExecutionThreadRepository` does.
	 */
	private updatedAtExpression(): string {
		return this.table.manager.connection.options.type === 'postgres'
			? 't.updatedAt'
			: "STRFTIME('%Y-%m-%d %H:%M:%f', t.updatedAt)";
	}

	/** False when the `agents` module is off, so its tables are not mapped. */
	private hasTables(): boolean {
		return this.table.manager.connection.hasMetadata(AgentExecutionThread);
	}
}
