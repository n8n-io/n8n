import type {
	AgentAttentionFlag,
	AgentAttentionFlagType,
	AgentMessageAuthor,
	AgentPersistedMessageDto,
	AgentSessionPreviewAccess,
	AgentSessionLangSmithExportResponse,
	AgentSessionOrigin,
	AgentSessionStatus,
	AgentSessionStopResponse,
	AgentThreadMemoryDto,
	AgentSessionLatestActivity,
	AgentWakeupTimerDto,
} from '@n8n/api-types';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import type { IRestApiContext } from '@n8n/rest-api-client';

import type { AgentChatChannel } from './useAgentApi';

export interface AgentExecutionThread extends AgentSessionPreviewAccess {
	id: string;
	agentId: string;
	agentName: string;
	parentThreadId: string | null;
	parentAgentId: string | null;
	projectId: string;
	/** Set when the session was invoked by a scheduled task; null for agent runs. */
	taskId: string | null;
	sessionNumber: number;
	title: string | null;
	emoji: string | null;
	totalPromptTokens: number;
	totalCompletionTokens: number;
	totalCost: number;
	totalDuration: number;
	createdAt: string;
	updatedAt: string;
	firstMessage?: string | null;
	/** Earliest non-null execution source for the thread (e.g. slack, telegram). */
	source?: string | null;
	failureSummary?: ThreadFailureSummary | null;
	status?: AgentSessionStatus | null;
	nextWakeAt?: string | null;
	latestActivity?: AgentSessionLatestActivity | null;
	/** A session that a model comparison replayed. */
	isReplay?: boolean;
}

export type AgentExecutionStatus =
	| 'running'
	| 'success'
	| 'error'
	| 'cancelled'
	| 'interrupted'
	| 'awaiting';
export type AgentExecutionHitlStatus = 'suspended' | 'resumed';
export type AgentExecutionFailureKind = 'execution' | 'tool' | 'node' | 'workflow';
export type { AgentSessionOrigin, AgentSessionStatus, AgentWakeupTimerDto };

export interface AgentSessionFilters {
	status: AgentSessionStatus | 'all';
	origin: AgentSessionOrigin | 'all';
	startDate: string | Date;
	endDate: string | Date;
	/** Limits the list to these sessions. An empty list matches no sessions. */
	sessionIds?: string[];
	/** Lists the sessions that model comparisons replayed too. The list leaves them out by default. */
	showReplays?: boolean;
}

export function defaultAgentSessionFilters(): AgentSessionFilters {
	return { status: 'all', origin: 'all', startDate: '', endDate: '' };
}

export interface AgentExecutionFailure {
	kind: AgentExecutionFailureKind;
	name: string | null;
	message: string | null;
	occurredAt: number;
}

export interface AgentExecutionFailureSummary {
	count: number;
	latest: AgentExecutionFailure;
}

export interface ThreadFailureSummary extends AgentExecutionFailureSummary {
	latest: AgentExecutionFailure & { executionId: string };
}

/**
 * Raw timeline event shape as persisted on the agent_execution row.
 * The display-side parser in `session-timeline.utils.ts` is the source of
 * truth for the discriminated union; this is intentionally loose so the
 * API surface doesn't need to track every event field.
 */
export type AgentExecutionTimelineEvent = Record<string, unknown> & { type: string };

/** Metadata of a file attached to the user turn; bytes come from the chat attachment download route. */
export interface AgentExecutionAttachment {
	id: string;
	fileName: string;
	mimeType: string;
	sizeBytes: number;
}

export interface AgentExecution {
	id: string;
	threadId: string;
	agentId: string;
	status: AgentExecutionStatus;
	createdAt: string;
	startedAt: string | null;
	stoppedAt: string | null;
	duration: number;
	userMessage: string | null;
	inputMessages?: AgentPersistedMessageDto[];
	/** Chat platform user who wrote the turn; null outside chat integrations. */
	author: AgentMessageAuthor | null;
	attachments: AgentExecutionAttachment[] | null;
	model: string | null;
	/** Input tokens of the turn, cached input included. */
	promptTokens: number | null;
	/** Input tokens read from the provider prompt cache. A subset of `promptTokens`. */
	cacheReadTokens?: number | null;
	/** Input tokens written to the provider prompt cache. A subset of `promptTokens`. */
	cacheWriteTokens?: number | null;
	completionTokens: number | null;
	totalTokens: number | null;
	cost: number | null;
	timeline: AgentExecutionTimelineEvent[] | null;
	error: string | null;
	failureSummary: AgentExecutionFailureSummary | null;
	hitlStatus: AgentExecutionHitlStatus | null;
	source: string | null;
	finishReason: string | null;
	guardrailCode: string | null;
}

export interface ThreadDetail {
	thread: AgentExecutionThread;
	executions: AgentExecution[];
	memory?: AgentThreadMemoryDto;
	pendingWakeups?: AgentWakeupTimerDto[];
	firedWakeups?: AgentWakeupTimerDto[];
}

export interface ThreadsPage {
	threads: AgentExecutionThread[];
	nextCursor: string | null;
}

/** `/projects/:projectId/agents/v2/:agentId`, with both segments percent-encoded. */
const agentBasePath = (projectId: string, agentId: string): string =>
	`/projects/${encodeURIComponent(projectId)}/agents/v2/${encodeURIComponent(agentId)}`;

export const listThreads = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	options: {
		limit: number;
		cursor?: string;
		filters?: AgentSessionFilters;
		previewOnly?: boolean;
		/** Limits the list to these sessions. An empty list matches no sessions. */
		sessionIds?: string[];
	},
): Promise<ThreadsPage> => {
	const params = new URLSearchParams({ limit: String(options.limit) });
	if (options.cursor) params.set('cursor', options.cursor);
	if (options.previewOnly) params.set('previewOnly', 'true');
	const { filters } = options;
	const sessionIds = options.sessionIds ?? filters?.sessionIds;
	if (sessionIds) params.set('sessionIds', sessionIds.join(','));
	if (filters?.status && filters.status !== 'all') params.set('status', filters.status);
	if (filters?.origin && filters.origin !== 'all') params.set('origin', filters.origin);
	if (filters?.startDate) {
		params.set('updatedAfter', new Date(filters.startDate).toISOString());
	}
	if (filters?.endDate) {
		params.set('updatedBefore', new Date(filters.endDate).toISOString());
	}
	if (!options.previewOnly && !filters?.showReplays) params.set('excludeReplays', 'true');
	return await makeRestApiRequest<ThreadsPage>(
		context,
		'GET',
		`${agentBasePath(projectId, agentId)}/threads?${params.toString()}`,
	);
};

/**
 * A system agent thread loads through the system agent routes, which find its
 * project from the thread. The project route loads project agents only.
 */
export const listAttentionFlags = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	type?: AgentAttentionFlagType,
): Promise<AgentAttentionFlag[]> => {
	const query = type ? `?${new URLSearchParams({ type }).toString()}` : '';
	return await makeRestApiRequest<AgentAttentionFlag[]>(
		context,
		'GET',
		`${agentBasePath(projectId, agentId)}/attention-flags${query}`,
	);
};

/** Send only flag IDs from a list response. A new error on the same session gets a new ID. */
export const dismissAttentionFlags = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	body: { type: AgentAttentionFlagType; flagIds: string[] },
): Promise<{ success: boolean }> => {
	return await makeRestApiRequest<{ success: boolean }>(
		context,
		'POST',
		`${agentBasePath(projectId, agentId)}/attention-flags/dismiss`,
		body,
	);
};

export const getThreadDetail = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	channel: AgentChatChannel = 'chat',
): Promise<ThreadDetail> => {
	const path =
		channel === 'system'
			? `/agents/system/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(threadId)}/detail`
			: `${agentBasePath(projectId, agentId)}/threads/${encodeURIComponent(threadId)}`;
	return await makeRestApiRequest<ThreadDetail>(context, 'GET', path);
};

export const deleteThread = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
): Promise<{ success: boolean }> => {
	return await makeRestApiRequest<{ success: boolean }>(
		context,
		'DELETE',
		`${agentBasePath(projectId, agentId)}/threads/${encodeURIComponent(threadId)}`,
	);
};

export const resumeTaskApproval = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	body: { toolCallId: string; resumeData: unknown },
): Promise<{ success: boolean }> => {
	return await makeRestApiRequest<{ success: boolean }>(
		context,
		'POST',
		`${agentBasePath(projectId, agentId)}/threads/${encodeURIComponent(threadId)}/approval`,
		body,
	);
};

export const stopSession = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
): Promise<AgentSessionStopResponse> => {
	return await makeRestApiRequest<AgentSessionStopResponse>(
		context,
		'POST',
		`${agentBasePath(projectId, agentId)}/threads/${encodeURIComponent(threadId)}/stop`,
	);
};

export const exportThreadToLangSmith = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
): Promise<AgentSessionLangSmithExportResponse> => {
	return await makeRestApiRequest<AgentSessionLangSmithExportResponse>(
		context,
		'POST',
		`${agentBasePath(projectId, agentId)}/threads/${encodeURIComponent(threadId)}/langsmith-export`,
	);
};
