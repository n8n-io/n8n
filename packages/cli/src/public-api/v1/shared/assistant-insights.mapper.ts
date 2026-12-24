import type { AssistantSummaryPublicDto } from '@n8n/api-types';

type Summary = Record<keyof Omit<AssistantSummaryPublicDto, 'uncachedInputTokens'>, number>;
const count = (value: number) => ({ value, unit: 'count' as const });
const tokens = (value: number) => ({ value, unit: 'token' as const });

export function toAssistantMetrics(row: Omit<Summary, 'activeUsers'>) {
	return {
		conversations: count(row.conversations),
		messages: count(row.messages),
		workflowsCreated: count(row.workflowsCreated),
		agentsCreated: count(row.agentsCreated),
		dataTablesCreated: count(row.dataTablesCreated),
		inputTokens: tokens(row.inputTokens),
		uncachedInputTokens: tokens(row.inputTokens - row.cacheReadTokens - row.cacheWriteTokens),
		cacheReadTokens: tokens(row.cacheReadTokens),
		cacheWriteTokens: tokens(row.cacheWriteTokens),
		outputTokens: tokens(row.outputTokens),
	};
}

export function toAssistantSummary(row: Summary): AssistantSummaryPublicDto {
	return { ...toAssistantMetrics(row), activeUsers: count(row.activeUsers) };
}
