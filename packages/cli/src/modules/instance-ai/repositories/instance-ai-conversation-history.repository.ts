import { LIKE_ESCAPE_CLAUSE } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, type ObjectLiteral, type SelectQueryBuilder } from '@n8n/typeorm';

import {
	ASK_USER_CONTENT_MARKERS,
	buildMessageMatchCondition,
	buildSearchLikePattern,
	buildShownAgentRowCondition,
	buildVisibleRowCondition,
	contentText,
	HIDDEN_ORIGIN_MARKERS,
	VISIBLE_ROW_MARKERS,
} from './conversation-history-search';
import { AgentExecutionThread } from '@/modules/agents/entities/agent-execution-thread.entity';
import { AgentMessageEntity } from '@/modules/agents/entities/agent-message.entity';

import { ASSISTANT_AGENT_ID } from '../assistant-agent/assistant-turn-options';
import { InstanceAiMessage } from '../entities/instance-ai-message.entity';
import { InstanceAiThread } from '../entities/instance-ai-thread.entity';

/** The rows a human reads back: tool/system rows carry no conversation text. */
const CONVERSATION_ROLES = ['user', 'assistant'];

/**
 * Rows that pass the SQL pre-filter can still be invisible to the reader
 * (internal auto-follow-ups, unreadable content), so each side of a window
 * fetches a multiple of what it needs. The window under-fills only when fewer
 * than `limit` of the fetched rows are visible, and `hasMore` then
 * over-reports (one wasted follow-up read) — it never under-reports.
 */
const WINDOW_OVERFETCH_FACTOR = 4;

/**
 * Where a conversation is stored. `instance-ai` threads ran on the current
 * Assistant runtime (`instance_ai_threads`, `instance_ai_messages`).
 * `assistant-agent` threads ran on the Agents runtime: ownership, project and
 * title are in `agent_execution_threads`, the messages in `agents_messages`.
 */
export type ConversationThreadSource = 'instance-ai' | 'assistant-agent';

export interface ConversationThreadRef {
	id: string;
	source: ConversationThreadSource;
}

export interface ConversationThreadSearchRow extends ConversationThreadRef {
	title: string;
	updatedAt: Date;
}

export interface ConversationThread extends ConversationThreadRef {
	title: string;
}

/**
 * One stored message, in the same shape for both sources. `content` is the
 * serialized `AgentMessage` (`{ role, content: parts[] }`), as legacy rows
 * store it.
 */
export interface ConversationHistoryRow {
	id: string;
	role: string;
	createdAt: Date;
	content: string;
}

export interface ConversationThreadScope {
	userId: string;
	projectId: string;
	/** The thread the user is in right now — never a search result. */
	excludeThreadId: string;
}

/** Anchor position of a conversation window, ordered by (createdAt, id). */
export interface ConversationWindowAnchor {
	createdAt: Date;
	id: string;
}

export interface ConversationWindowParams<T> {
	thread: ConversationThreadRef;
	/** Absent for a head/tail read. */
	anchor?: ConversationWindowAnchor;
	before: number;
	after: number;
	/**
	 * Maps a fetched row to what the window returns, or `undefined` to drop it.
	 * The SQL filter is only a coarse pre-filter.
	 */
	project: (row: ConversationHistoryRow) => T | undefined;
}

export interface ConversationWindow<T> {
	/** Oldest-first, including the anchor row when anchored. */
	rows: T[];
	hasMoreBefore: boolean;
	hasMoreAfter: boolean;
}

/** SQL expressions of the message columns that differ between the two sources. */
interface MessageColumns {
	/** The serialized message. */
	content: string;
	/** The position of the row in the conversation. */
	createdAt: string;
}

const LEGACY_COLUMNS: MessageColumns = { content: contentText('m'), createdAt: 'm.createdAt' };

/**
 * Agents rows enter the conversation when the runtime consumes them, not when
 * they are queued. The runtime orders its history by this time, so a message
 * sent during a turn comes after the replies of that turn.
 */
const AGENT_COLUMNS: MessageColumns = {
	content: contentText('m', 'json'),
	createdAt: 'COALESCE(m.modelContextAt, m.createdAt)',
};

/** Narrows a message query of either source. */
type RefineMessages = <E extends ObjectLiteral>(
	qb: SelectQueryBuilder<E>,
	columns: MessageColumns,
) => SelectQueryBuilder<E>;

function toLegacyRow(row: InstanceAiMessage): ConversationHistoryRow {
	return { id: row.id, role: row.role, createdAt: row.createdAt, content: row.content };
}

function toAgentRow(row: AgentMessageEntity): ConversationHistoryRow {
	return {
		id: row.id,
		role: row.role,
		createdAt: row.modelContextAt ?? row.createdAt,
		content: JSON.stringify(row.content),
	};
}

/** Most recently updated first; the id breaks ties, as in each source's own query. */
function byRecency(a: ConversationThreadSearchRow, b: ConversationThreadSearchRow): number {
	const diff = b.updatedAt.getTime() - a.updatedAt.getTime();
	if (diff !== 0) return diff;
	return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * Reads backing the `conversation-history` tool, over the threads and
 * messages of both Assistant runtimes. Thread reads merge the two sources.
 * Message reads go to the source of the thread they are given.
 */
@Service()
export class InstanceAiConversationHistoryRepository {
	constructor(private readonly dataSource: DataSource) {}

	/**
	 * Threads of one user in one project whose title, user messages, or ask-user
	 * answers match the query, most recently updated first. No total: the caller
	 * verifies these rows and drops the false positives, so any count taken here
	 * would be wrong by the time it is read.
	 */
	async searchProjectThreadsForUser(
		params: ConversationThreadScope & { query: string; limit: number },
	): Promise<ConversationThreadSearchRow[]> {
		return await this.pageByRecency(
			() => this.buildLegacySearchQuery(params),
			() => this.buildAgentSearchQuery(params),
			params.limit,
		);
	}

	/** The user's most recently updated threads in one project, no match filter. */
	async listRecentProjectThreadsForUser(
		params: ConversationThreadScope & { limit: number },
	): Promise<ConversationThreadSearchRow[]> {
		return await this.pageByRecency(
			() => this.scopedLegacyThreads(params),
			() => this.scopedAgentThreads(params),
			params.limit,
		);
	}

	/** Exact count of the threads `listRecentProjectThreadsForUser` pages over. */
	async countProjectThreadsForUser(scope: ConversationThreadScope): Promise<number> {
		const legacy = await this.scopedLegacyThreads(scope).getCount();
		const agent = this.hasAgentTables() ? await this.scopedAgentThreads(scope).getCount() : 0;
		return legacy + agent;
	}

	/** Ownership is part of the query, so a foreign thread reads as missing. */
	async findOwnedThread(
		threadId: string,
		userId: string,
		projectId: string,
	): Promise<ConversationThread | null> {
		const legacy = await this.legacyThreads()
			.where('t.id = :threadId', { threadId })
			.andWhere('t.resourceId = :userId', { userId })
			.andWhere('t.projectId = :projectId', { projectId })
			.getOne();
		if (legacy) return { id: legacy.id, title: legacy.title, source: 'instance-ai' };

		if (!this.hasAgentTables()) return null;
		const agent = await this.ownedAgentThreads(userId, projectId)
			.andWhere('t.id = :threadId', { threadId })
			.getOne();
		return agent ? { id: agent.id, title: agent.title ?? '', source: 'assistant-agent' } : null;
	}

	/**
	 * Candidate rows for excerpt extraction, newest-first within each thread.
	 *
	 * One capped query per thread, so no thread can crowd another out of its
	 * candidate budget. The thread count is bounded by the tool's search limit,
	 * so this is at most a handful of small indexed queries, each stopping at
	 * `maxRowsPerThread` matches. They run one at a time: the default Postgres
	 * pool holds two connections, and a concurrent burst would occupy both.
	 */
	async findSearchMatchRows(
		threads: ConversationThreadRef[],
		query: string,
		maxRowsPerThread: number,
	): Promise<Map<string, ConversationHistoryRow[]>> {
		const byThread = new Map<string, ConversationHistoryRow[]>();
		if (maxRowsPerThread <= 0) return byThread;

		const matchParams = { pattern: buildSearchLikePattern(query), ...ASK_USER_CONTENT_MARKERS };
		for (const thread of threads) {
			const rows = await this.readMessages(thread, (qb, columns) =>
				this.orderMessages(qb, 'DESC', columns)
					.andWhere(buildMessageMatchCondition('m', columns.content), matchParams)
					.take(maxRowsPerThread),
			);
			byThread.set(thread.id, rows);
		}
		return byThread;
	}

	/**
	 * The opening user message of each thread, by the `(createdAt, id)` order the
	 * per-thread reads use. One `take(1)` query per thread, sequential like
	 * {@link findSearchMatchRows}: a correlated `MIN` goes quadratic on long threads.
	 */
	async findFirstUserMessages(
		threads: ConversationThreadRef[],
	): Promise<Map<string, ConversationHistoryRow>> {
		const byThread = new Map<string, ConversationHistoryRow>();
		for (const thread of threads) {
			const [row] = await this.readMessages(thread, (qb, columns) =>
				this.orderMessages(qb, 'ASC', columns).andWhere("m.role = 'user'").take(1),
			);
			if (row) byThread.set(thread.id, row);
		}
		return byThread;
	}

	/**
	 * Anchor lookup for a windowed read. Restricted to the rows a window can
	 * show, so an id that exists but can never appear in one reads as "not
	 * found" instead of yielding an anchor the window then drops.
	 */
	async findMessageInThread(
		thread: ConversationThreadRef,
		messageId: string,
	): Promise<ConversationHistoryRow | null> {
		const [row] = await this.readMessages(thread, (qb, columns) =>
			this.conversationRows(qb, columns.content)
				.andWhere('m.id = :messageId', { messageId })
				.take(1),
		);
		return row ?? null;
	}

	/**
	 * A window of conversation rows, oldest-first.
	 *
	 * Without an anchor this is a tail read (`before` newest rows) or, when only
	 * `after` is asked for, a head read. With an anchor it is the anchor row plus
	 * up to `before` older and `after` newer rows.
	 */
	async getConversationWindow<T>(
		params: ConversationWindowParams<T>,
	): Promise<ConversationWindow<T>> {
		const { thread, anchor, before, after, project } = params;

		if (!anchor) {
			// The tool rejects `before` + `after` without an anchor, so a tail read
			// wins here if both ever arrive together.
			if (before > 0) {
				const tail = await this.fetchWindowSide(thread, 'older', before, project);
				return { rows: tail.rows, hasMoreBefore: tail.hasMore, hasMoreAfter: false };
			}

			const head = await this.fetchWindowSide(thread, 'newer', after, project);
			return { rows: head.rows, hasMoreBefore: false, hasMoreAfter: head.hasMore };
		}

		// The older half also carries the anchor row itself (hence `before + 1`),
		// so the anchor is fetched with the same visibility filter as the rest. An
		// anchor the projector drops simply frees its slot for one more older row.
		const [anchorAndOlder, newer] = await Promise.all([
			this.fetchWindowSide(thread, 'older', before + 1, project, {
				anchor,
				includeAnchor: true,
			}),
			this.fetchWindowSide(thread, 'newer', after, project, { anchor }),
		]);

		return {
			rows: [...anchorAndOlder.rows, ...newer.rows],
			hasMoreBefore: anchorAndOlder.hasMore,
			hasMoreAfter: newer.hasMore,
		};
	}

	/**
	 * One page of threads from both sources, most recently updated first. Each
	 * source returns its own newest `limit`, so the merged page is exact.
	 */
	private async pageByRecency(
		legacyScope: () => SelectQueryBuilder<InstanceAiThread>,
		agentScope: () => SelectQueryBuilder<AgentExecutionThread>,
		limit: number,
	): Promise<ConversationThreadSearchRow[]> {
		const legacy = await legacyScope()
			.orderBy('t.updatedAt', 'DESC')
			// Tiebreak so equal timestamps still page deterministically.
			.addOrderBy('t.id', 'DESC')
			.limit(limit)
			.getMany();
		const rows: ConversationThreadSearchRow[] = legacy.map((thread) => ({
			id: thread.id,
			title: thread.title,
			updatedAt: thread.updatedAt,
			source: 'instance-ai',
		}));

		if (this.hasAgentTables()) {
			const agent = await agentScope()
				.orderBy(this.agentThreadUpdatedAt(), 'DESC')
				.addOrderBy('t.id', 'DESC')
				.limit(limit)
				.getMany();
			for (const thread of agent) {
				rows.push({
					id: thread.id,
					title: thread.title ?? '',
					updatedAt: thread.updatedAt,
					source: 'assistant-agent',
				});
			}
		}

		return rows.sort(byRecency).slice(0, limit);
	}

	/**
	 * One user, one project, never the current thread, and only threads that
	 * hold a message (the client creates the thread row before the first send).
	 * Sub-agent threads drop out implicitly: their synthetic
	 * `instance-ai-subagent:*` resource id never equals a user id.
	 */
	private scopedLegacyThreads(
		scope: ConversationThreadScope,
	): SelectQueryBuilder<InstanceAiThread> {
		const qb = this.legacyThreads();
		const hasMessages = qb
			.subQuery()
			.select('1')
			.from(InstanceAiMessage, 'started')
			.where('started.threadId = t.id')
			.getQuery();

		return qb
			.where('t.resourceId = :userId', { userId: scope.userId })
			.andWhere('t.projectId = :projectId', { projectId: scope.projectId })
			.andWhere('t.id != :excludeThreadId', { excludeThreadId: scope.excludeThreadId })
			.andWhere(`EXISTS ${hasMessages}`);
	}

	/** The Agents runtime counterpart of {@link scopedLegacyThreads}. */
	private scopedAgentThreads(
		scope: ConversationThreadScope,
	): SelectQueryBuilder<AgentExecutionThread> {
		const qb = this.ownedAgentThreads(scope.userId, scope.projectId);
		const hasMessages = qb
			.subQuery()
			.select('1')
			.from(AgentMessageEntity, 'started')
			.where('started.threadId = t.id')
			.getQuery();

		return qb
			.andWhere('t.id != :excludeThreadId', { excludeThreadId: scope.excludeThreadId })
			.andWhere(`EXISTS ${hasMessages}`);
	}

	/**
	 * The Assistant sessions that the user sees in the sidebar: private
	 * top-level sessions with the Assistant agent. Delegated child sessions
	 * (`parentThreadId`) and builder sub-agent memory threads, which have no
	 * session row, are not conversations of the user.
	 */
	private ownedAgentThreads(
		userId: string,
		projectId: string,
	): SelectQueryBuilder<AgentExecutionThread> {
		return this.dataSource
			.createQueryBuilder(AgentExecutionThread, 't')
			.where('t.agentId = :agentId', { agentId: ASSISTANT_AGENT_ID })
			.andWhere('t.ownerId = :userId', { userId })
			.andWhere("t.accessScope = 'user'")
			.andWhere('t.parentThreadId IS NULL')
			.andWhere('t.projectId = :projectId', { projectId });
	}

	/**
	 * Scoping + match filter. The correlated `EXISTS` keeps this a single round
	 * trip, and reuses `buildMessageMatchCondition` so what counts as a matching
	 * message stays identical across thread search and excerpt fetching.
	 */
	private buildLegacySearchQuery(
		params: ConversationThreadScope & { query: string },
	): SelectQueryBuilder<InstanceAiThread> {
		const qb = this.scopedLegacyThreads(params);

		const messageMatch = qb
			.subQuery()
			.select('1')
			.from(InstanceAiMessage, 'm')
			.where('m.threadId = t.id')
			.andWhere(buildMessageMatchCondition('m'))
			.getQuery();

		return qb
			.andWhere(`(LOWER(t.title) LIKE :pattern ${LIKE_ESCAPE_CLAUSE} OR EXISTS ${messageMatch})`)
			.setParameters({
				pattern: buildSearchLikePattern(params.query),
				...ASK_USER_CONTENT_MARKERS,
			});
	}

	/** The Agents runtime counterpart of {@link buildLegacySearchQuery}. */
	private buildAgentSearchQuery(
		params: ConversationThreadScope & { query: string },
	): SelectQueryBuilder<AgentExecutionThread> {
		const qb = this.scopedAgentThreads(params);

		const messageMatch = qb
			.subQuery()
			.select('1')
			.from(AgentMessageEntity, 'm')
			.where('m.threadId = t.id')
			.andWhere(buildShownAgentRowCondition('m'))
			.andWhere(buildMessageMatchCondition('m', contentText('m', 'json')))
			.getQuery();

		return qb
			.andWhere(`(LOWER(t.title) LIKE :pattern ${LIKE_ESCAPE_CLAUSE} OR EXISTS ${messageMatch})`)
			.setParameters({
				pattern: buildSearchLikePattern(params.query),
				...ASK_USER_CONTENT_MARKERS,
				...HIDDEN_ORIGIN_MARKERS,
			});
	}

	/**
	 * One side of a window: up to `limit` visible rows older or newer than the
	 * anchor (or the thread's tail/head without one), returned oldest-first.
	 * Ordering mirrors the history read of each runtime: (createdAt, id), with
	 * the time the runtime consumed the row for Agents rows, so rows written in
	 * the same millisecond keep a stable order. The fetch is over-sized (see {@link WINDOW_OVERFETCH_FACTOR}) so
	 * rows the projector drops do not eat window slots, and the extra row past
	 * the cap resolves `hasMore` without a second query.
	 */
	private async fetchWindowSide<T>(
		thread: ConversationThreadRef,
		direction: 'older' | 'newer',
		limit: number,
		project: (row: ConversationHistoryRow) => T | undefined,
		boundary?: { anchor: ConversationWindowAnchor; includeAnchor?: boolean },
	): Promise<{ rows: T[]; hasMore: boolean }> {
		const sqlOrder = direction === 'older' ? 'DESC' : 'ASC';
		const fetchLimit = limit * WINDOW_OVERFETCH_FACTOR + 1;
		const fetched = await this.readMessages(thread, (qb, columns) => {
			const rows = this.conversationRows(qb, columns.content);
			if (boundary) {
				const at = columns.createdAt;
				const timeOp = direction === 'older' ? '<' : '>';
				const idOp = direction === 'older' ? (boundary.includeAnchor ? '<=' : '<') : '>';
				rows.andWhere(
					`(${at} ${timeOp} :anchorAt OR (${at} = :anchorAt AND m.id ${idOp} :anchorId))`,
					{ anchorAt: boundary.anchor.createdAt, anchorId: boundary.anchor.id },
				);
			}
			return this.orderMessages(rows, sqlOrder, columns).take(fetchLimit);
		});

		const rows: T[] = [];
		let moreVisibleFetched = false;
		for (const row of fetched) {
			const item = project(row);
			if (item === undefined) continue;
			if (rows.length < limit) rows.push(item);
			else {
				moreVisibleFetched = true;
				break;
			}
		}

		// Exact when the fetch saw the side's end; when it was truncated the
		// remainder is unknown, so report true — over-reporting costs one empty
		// follow-up read, under-reporting would hide messages.
		const hasMore = moreVisibleFetched || fetched.length === fetchLimit;
		return { rows: direction === 'older' ? rows.reverse() : rows, hasMore };
	}

	/** The messages of one thread, read from the source of the thread. */
	private async readMessages(
		thread: ConversationThreadRef,
		refine: RefineMessages,
	): Promise<ConversationHistoryRow[]> {
		if (thread.source === 'assistant-agent') {
			const rows = await refine(this.shownAgentMessages(thread.id), AGENT_COLUMNS).getMany();
			return rows.map(toAgentRow);
		}
		const rows = await refine(
			this.legacyMessages().where('m.threadId = :threadId', { threadId: thread.id }),
			LEGACY_COLUMNS,
		).getMany();
		return rows.map(toLegacyRow);
	}

	private conversationRows<E extends ObjectLiteral>(
		qb: SelectQueryBuilder<E>,
		content: string,
	): SelectQueryBuilder<E> {
		return qb
			.andWhere('m.role IN (:...roles)', { roles: CONVERSATION_ROLES })
			.andWhere(buildVisibleRowCondition('m', content), VISIBLE_ROW_MARKERS);
	}

	private orderMessages<E extends ObjectLiteral>(
		qb: SelectQueryBuilder<E>,
		order: 'ASC' | 'DESC',
		columns: MessageColumns,
	): SelectQueryBuilder<E> {
		return qb.orderBy(columns.createdAt, order).addOrderBy('m.id', order);
	}

	/**
	 * Agents rows of one thread that the transcript shows. Only the columns
	 * the reads need: `modelContent` holds the enriched model input and can be
	 * much larger than what the user wrote.
	 */
	private shownAgentMessages(threadId: string): SelectQueryBuilder<AgentMessageEntity> {
		return this.dataSource
			.createQueryBuilder(AgentMessageEntity, 'm')
			.select(['m.id', 'm.role', 'm.createdAt', 'm.modelContextAt', 'm.content'])
			.where('m.threadId = :threadId', { threadId })
			.andWhere(buildShownAgentRowCondition('m'), HIDDEN_ORIGIN_MARKERS);
	}

	/**
	 * The `updatedAt` of a session row as a sortable value. SQLite can hold
	 * these timestamps in more than one text format, so it sorts a normalized
	 * form, as `AgentExecutionThreadRepository` does.
	 */
	private agentThreadUpdatedAt(): string {
		return this.dataSource.options.type === 'postgres'
			? 't.updatedAt'
			: "STRFTIME('%Y-%m-%d %H:%M:%f', t.updatedAt)";
	}

	/** False when the `agents` module is off, so its tables are not mapped. */
	private hasAgentTables(): boolean {
		return this.dataSource.hasMetadata(AgentExecutionThread);
	}

	private legacyThreads(): SelectQueryBuilder<InstanceAiThread> {
		return this.dataSource.createQueryBuilder(InstanceAiThread, 't');
	}

	private legacyMessages(): SelectQueryBuilder<InstanceAiMessage> {
		return this.dataSource.createQueryBuilder(InstanceAiMessage, 'm');
	}
}
