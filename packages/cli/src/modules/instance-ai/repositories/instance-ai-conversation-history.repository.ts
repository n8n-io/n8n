import { LIKE_ESCAPE_CLAUSE } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, type SelectQueryBuilder } from '@n8n/typeorm';

import {
	AGENT_VISIBLE_ROW_FILTERS,
	agentMessageMatchFilters,
	ASK_USER_CONTENT_MARKERS,
	buildMessageMatchCondition,
	buildSearchLikePattern,
	buildVisibleRowCondition,
	VISIBLE_ROW_MARKERS,
} from './conversation-history-search';
import {
	SystemAgentConversationService,
	type SystemAgentConversationScope,
	type SystemAgentConversationThread,
	type SystemAgentMessageQuery,
} from '@/modules/agents/system-agents/system-agent-conversation.service';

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
 * `assistant-agent` threads ran on the Agents runtime, which the Agents
 * module reads for us.
 */
export type ConversationThreadSource = 'instance-ai' | 'assistant-agent';

/** A thread of one user in one project. Message reads check the owner again. */
export interface ConversationThreadRef {
	id: string;
	source: ConversationThreadSource;
	userId: string;
	projectId: string;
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

function toLegacyRow(row: InstanceAiMessage): ConversationHistoryRow {
	return { id: row.id, role: row.role, createdAt: row.createdAt, content: row.content };
}

function agentScope(scope: { userId: string; projectId: string }): SystemAgentConversationScope {
	return { agentId: ASSISTANT_AGENT_ID, userId: scope.userId, projectId: scope.projectId };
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
	constructor(
		private readonly dataSource: DataSource,
		private readonly agentConversations: SystemAgentConversationService,
	) {}

	/**
	 * Threads of one user in one project whose title, user messages, or ask-user
	 * answers match the query, most recently updated first. No total: the caller
	 * verifies these rows and drops the false positives, so any count taken here
	 * would be wrong by the time it is read.
	 */
	async searchProjectThreadsForUser(
		params: ConversationThreadScope & { query: string; limit: number },
	): Promise<ConversationThreadSearchRow[]> {
		const legacy = await this.newestLegacyThreads(this.buildLegacySearchQuery(params), params);
		const agent = await this.agentConversations.searchThreads(
			{ ...agentScope(params), excludeThreadId: params.excludeThreadId },
			{ query: params.query, match: agentMessageMatchFilters(params.query), limit: params.limit },
		);
		return this.mergeByRecency(legacy, agent, params);
	}

	/** The user's most recently updated threads in one project, no match filter. */
	async listRecentProjectThreadsForUser(
		params: ConversationThreadScope & { limit: number },
	): Promise<ConversationThreadSearchRow[]> {
		const legacy = await this.newestLegacyThreads(this.scopedLegacyThreads(params), params);
		const agent = await this.agentConversations.listThreads(
			{ ...agentScope(params), excludeThreadId: params.excludeThreadId },
			params.limit,
		);
		return this.mergeByRecency(legacy, agent, params);
	}

	/** Exact count of the threads `listRecentProjectThreadsForUser` pages over. */
	async countProjectThreadsForUser(scope: ConversationThreadScope): Promise<number> {
		const legacy = await this.scopedLegacyThreads(scope).getCount();
		const agent = await this.agentConversations.countThreads({
			...agentScope(scope),
			excludeThreadId: scope.excludeThreadId,
		});
		return legacy + agent;
	}

	/** Ownership is part of the query, so a foreign thread reads as missing. */
	async findOwnedThread(
		threadId: string,
		userId: string,
		projectId: string,
	): Promise<ConversationThread | null> {
		const owner = { userId, projectId };
		const legacy = await this.legacyThreads()
			.where('t.id = :threadId', { threadId })
			.andWhere('t.resourceId = :userId', { userId })
			.andWhere('t.projectId = :projectId', { projectId })
			.getOne();
		if (legacy) return { id: legacy.id, title: legacy.title, source: 'instance-ai', ...owner };

		const agent = await this.agentConversations.findThread(agentScope(owner), threadId);
		return agent ? { ...agent, source: 'assistant-agent', ...owner } : null;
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
			const rows =
				thread.source === 'assistant-agent'
					? await this.readAgentMessages(thread, {
							match: agentMessageMatchFilters(query),
							order: 'newest-first',
							limit: maxRowsPerThread,
						})
					: (
							await this.legacyThreadMessages(thread.id)
								.andWhere(buildMessageMatchCondition('m'), matchParams)
								.orderBy('m.createdAt', 'DESC')
								.addOrderBy('m.id', 'DESC')
								.take(maxRowsPerThread)
								.getMany()
						).map(toLegacyRow);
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
			const [row] =
				thread.source === 'assistant-agent'
					? await this.readAgentMessages(thread, {
							match: [{ roles: ['user'] }],
							order: 'oldest-first',
							limit: 1,
						})
					: (
							await this.legacyThreadMessages(thread.id)
								.andWhere("m.role = 'user'")
								.orderBy('m.createdAt', 'ASC')
								.addOrderBy('m.id', 'ASC')
								.take(1)
								.getMany()
						).map(toLegacyRow);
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
		if (thread.source === 'assistant-agent') {
			const [row] = await this.readAgentMessages(thread, {
				match: AGENT_VISIBLE_ROW_FILTERS,
				messageId,
				order: 'oldest-first',
				limit: 1,
			});
			return row ?? null;
		}
		const row = await this.conversationRows(this.legacyThreadMessages(thread.id))
			.andWhere('m.id = :messageId', { messageId })
			.getOne();
		return row ? toLegacyRow(row) : null;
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
	private mergeByRecency(
		legacy: ConversationThreadSearchRow[],
		agent: SystemAgentConversationThread[],
		params: ConversationThreadScope & { limit: number },
	): ConversationThreadSearchRow[] {
		const owner = { userId: params.userId, projectId: params.projectId };
		const agentRows = agent.map(
			(thread): ConversationThreadSearchRow => ({ ...thread, source: 'assistant-agent', ...owner }),
		);
		return [...legacy, ...agentRows].sort(byRecency).slice(0, params.limit);
	}

	private async newestLegacyThreads(
		qb: SelectQueryBuilder<InstanceAiThread>,
		params: ConversationThreadScope & { limit: number },
	): Promise<ConversationThreadSearchRow[]> {
		const threads = await qb
			.orderBy('t.updatedAt', 'DESC')
			// Tiebreak so equal timestamps still page deterministically.
			.addOrderBy('t.id', 'DESC')
			.limit(params.limit)
			.getMany();
		return threads.map((thread) => ({
			id: thread.id,
			title: thread.title,
			updatedAt: thread.updatedAt,
			source: 'instance-ai',
			userId: params.userId,
			projectId: params.projectId,
		}));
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

	/**
	 * One side of a window: up to `limit` visible rows older or newer than the
	 * anchor (or the thread's tail/head without one), returned oldest-first.
	 * Ordering mirrors the history read of each runtime: (createdAt, id), so
	 * rows written in the same millisecond keep a stable order. On the Agents
	 * runtime, `createdAt` is the time the runtime consumed the row. The fetch
	 * is over-sized (see {@link WINDOW_OVERFETCH_FACTOR}) so rows the projector
	 * drops do not eat window slots, and the extra row past the cap resolves
	 * `hasMore` without a second query.
	 */
	private async fetchWindowSide<T>(
		thread: ConversationThreadRef,
		direction: 'older' | 'newer',
		limit: number,
		project: (row: ConversationHistoryRow) => T | undefined,
		boundary?: { anchor: ConversationWindowAnchor; includeAnchor?: boolean },
	): Promise<{ rows: T[]; hasMore: boolean }> {
		const fetchLimit = limit * WINDOW_OVERFETCH_FACTOR + 1;
		const fetched =
			thread.source === 'assistant-agent'
				? await this.readAgentMessages(thread, {
						match: AGENT_VISIBLE_ROW_FILTERS,
						order: direction === 'older' ? 'newest-first' : 'oldest-first',
						limit: fetchLimit,
						boundary: boundary && {
							createdAt: boundary.anchor.createdAt,
							id: boundary.anchor.id,
							side: direction === 'older' ? 'before' : 'after',
							inclusive: boundary.includeAnchor,
						},
					})
				: await this.fetchLegacyWindowSide(thread.id, direction, fetchLimit, boundary);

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

	private async fetchLegacyWindowSide(
		threadId: string,
		direction: 'older' | 'newer',
		fetchLimit: number,
		boundary?: { anchor: ConversationWindowAnchor; includeAnchor?: boolean },
	): Promise<ConversationHistoryRow[]> {
		const sqlOrder = direction === 'older' ? 'DESC' : 'ASC';
		const qb = this.conversationRows(this.legacyThreadMessages(threadId));
		if (boundary) {
			const timeOp = direction === 'older' ? '<' : '>';
			const idOp = direction === 'older' ? (boundary.includeAnchor ? '<=' : '<') : '>';
			qb.andWhere(
				`(m.createdAt ${timeOp} :anchorAt OR (m.createdAt = :anchorAt AND m.id ${idOp} :anchorId))`,
				{ anchorAt: boundary.anchor.createdAt, anchorId: boundary.anchor.id },
			);
		}
		const rows = await qb
			.orderBy('m.createdAt', sqlOrder)
			.addOrderBy('m.id', sqlOrder)
			.take(fetchLimit)
			.getMany();
		return rows.map(toLegacyRow);
	}

	/** Messages of an Agents thread. The Agents module checks the owner again. */
	private async readAgentMessages(
		thread: ConversationThreadRef,
		query: SystemAgentMessageQuery,
	): Promise<ConversationHistoryRow[]> {
		return await this.agentConversations.readMessages(agentScope(thread), thread.id, query);
	}

	private conversationRows(
		qb: SelectQueryBuilder<InstanceAiMessage>,
	): SelectQueryBuilder<InstanceAiMessage> {
		return qb
			.andWhere('m.role IN (:...roles)', { roles: CONVERSATION_ROLES })
			.andWhere(buildVisibleRowCondition('m'), VISIBLE_ROW_MARKERS);
	}

	private legacyThreads(): SelectQueryBuilder<InstanceAiThread> {
		return this.dataSource.createQueryBuilder(InstanceAiThread, 't');
	}

	private legacyThreadMessages(threadId: string): SelectQueryBuilder<InstanceAiMessage> {
		return this.dataSource
			.createQueryBuilder(InstanceAiMessage, 'm')
			.where('m.threadId = :threadId', { threadId });
	}
}
