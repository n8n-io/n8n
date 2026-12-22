import { z } from 'zod';

import { isoDateTime } from '../../schemas/iso-date-time.schema';
import { Z } from '../../zod-class';
import { createTakeValidator, paginationSchema } from '../pagination/pagination.dto';

/**
 * A time range of finished calls: `from` included, `to` excluded. The server rejects a range
 * that does not end after it starts, or that is longer than the retention period or one year
 * (plus one day, for calendar ranges).
 */
// The pattern lets an impossible offset such as `+25:00` through, so the parse is checked too.
const dateTime = isoDateTime({ offset: true }).refine(
	(value) => !Number.isNaN(Date.parse(value)),
	'Invalid datetime',
);

const rangeShape = { from: dateTime, to: dateTime };

export const MODEL_USAGE_CALL_SORT_KEYS = [
	'finishedAt',
	'estimatedCostUsd',
	'durationMs',
	'inputTokens',
	'outputTokens',
	'provider',
	'model',
] as const;

export type ModelUsageCallSortKey = (typeof MODEL_USAGE_CALL_SORT_KEYS)[number];

/** The groups that the summary ranks by estimated cost. */
export const MODEL_USAGE_TOP_GROUPS = ['workflow', 'agent', 'user', 'credential', 'model'] as const;

export type ModelUsageTopGroup = (typeof MODEL_USAGE_TOP_GROUPS)[number];

export class ModelUsageRangeQueryDto extends Z.class(rangeShape) {}

export class ModelUsageCallsQueryDto extends Z.class({
	...rangeShape,
	...paginationSchema,
	// At least 1: a query with a limit of 0 has no limit at all, and would read every call.
	take: createTakeValidator(100, false, 25).refine((take) => take >= 1, {
		message: 'Param `take` must be at least 1',
	}),
	sortBy: z.enum(MODEL_USAGE_CALL_SORT_KEYS).default('finishedAt'),
	sortOrder: z.enum(['asc', 'desc']).default('desc'),
}) {}

export interface ModelUsageTotals {
	calls: number;
	/** Calls without an estimated cost. They are left out of `costUsd`. */
	unpricedCalls: number;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	/** Estimated, in US dollars. */
	costUsd: number;
}

export interface ModelUsageGroup extends ModelUsageTotals {
	/**
	 * The ID of the workflow, agent, user (who pays) or credential, or `provider/model`. Calls that
	 * n8n pays for have no credential, so they group as `managed:<managedBy>`.
	 */
	key: string;
	/**
	 * The name to show: the workflow name, the agent name, the user email, the credential name or
	 * `provider/model`. `''` for `managed:` keys, which have no name to show, and when the target
	 * no longer exists.
	 */
	label: string;
}

export interface ModelUsageDay extends ModelUsageTotals {
	/** The UTC day, `YYYY-MM-DD`. */
	date: string;
}

export interface ModelUsageSummaryResponse {
	totals: ModelUsageTotals;
	/** One entry for each UTC day with calls, oldest first. */
	daily: ModelUsageDay[];
	/** The five most expensive entries of each group. */
	top: Record<ModelUsageTopGroup, ModelUsageGroup[]>;
}

/** One call in the calls list. */
export interface ModelUsageCallItem {
	callId: string;
	startedAt: string | null;
	finishedAt: string;
	durationMs: number | null;
	callerType: 'node' | 'agent' | 'instance-ai' | 'unknown';
	capturedBy: 'langchain' | 'ai-sdk' | 'http' | null;
	workflowId: string | null;
	workflowName: string | null;
	executionId: string | null;
	executionMode: string | null;
	nodeName: string | null;
	agentId: string | null;
	/** The name of the agent. `null` when the agent is deleted or the agents module is off. */
	agentName: string | null;
	threadId: string | null;
	projectId: string | null;
	projectName: string | null;
	userId: string | null;
	userEmail: string | null;
	/** Who pays for the call: its user, or the publisher of the workflow for a production run. */
	accountableUserId: string | null;
	/** The email of who pays. `null` when that user is deleted or is no person. */
	accountableUserEmail: string | null;
	credentialId: string | null;
	credentialName: string | null;
	/** Set when n8n pays for the call instead of a credential. */
	managedBy: 'aiGateway' | 'assistant' | null;
	provider: string;
	model: string;
	inputTokens: number;
	outputTokens: number;
	reasoningTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	/** Whether n8n estimated the tokens because the response did not report them. */
	usageEstimated: boolean;
	/** Estimated, in US dollars. `null` when the call has no price. */
	estimatedCostUsd: number | null;
}

export interface ModelUsageCallsResponse {
	count: number;
	items: ModelUsageCallItem[];
}
