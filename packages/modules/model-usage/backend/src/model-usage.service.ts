import {
	MODEL_USAGE_TOP_GROUPS,
	type ModelUsageCallItem,
	type ModelUsageCallsQueryDto,
	type ModelUsageCallsResponse,
	type ModelUsageGroup,
	type ModelUsageRangeQueryDto,
	type ModelUsageSummaryResponse,
	type ModelUsageTopGroup,
	type ModelUsageTotals,
} from '@n8n/api-types';
import { AgentNameLookupProxy } from '@n8n/backend-services';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';

import {
	type CallWithNames,
	ModelUsageRepository,
	type TimeRange,
} from './database/repositories/model-usage.repository';
import { ModelUsageConfig } from './model-usage.config';

/**
 * The longest range, in days, also with a longer retention period. Each summary query reads the
 * whole range, so a range of many years would read too many calls. The page offers one year.
 */
const MAX_RANGE_DAYS = 365;

/** How many days a range can be longer than its limit. */
const RANGE_SLACK_DAYS = 1;

/** The number of entries in each list of top spenders. */
const TOP_GROUP_SIZE = 5;

/** Each ID once, without the empty ones. */
const uniqueIds = (ids: Array<string | null>): string[] => [
	...new Set(ids.filter((id): id is string => id !== null)),
];

const NO_USAGE: ModelUsageTotals = {
	calls: 0,
	unpricedCalls: 0,
	inputTokens: 0,
	outputTokens: 0,
	cacheReadTokens: 0,
	costUsd: 0,
};

const sumTotals = (days: ModelUsageTotals[]): ModelUsageTotals =>
	days.reduce(
		(sum, day) => ({
			calls: sum.calls + day.calls,
			unpricedCalls: sum.unpricedCalls + day.unpricedCalls,
			inputTokens: sum.inputTokens + day.inputTokens,
			outputTokens: sum.outputTokens + day.outputTokens,
			cacheReadTokens: sum.cacheReadTokens + day.cacheReadTokens,
			costUsd: sum.costUsd + day.costUsd,
		}),
		NO_USAGE,
	);

/** The fields that the API returns for a call. A new column stays internal until it is added here. */
const toCallItem = (call: CallWithNames, agentNames: Map<string, string>): ModelUsageCallItem => ({
	callId: call.callId,
	startedAt: call.startedAt?.toISOString() ?? null,
	finishedAt: call.finishedAt.toISOString(),
	durationMs: call.durationMs,
	callerType: call.callerType,
	capturedBy: call.capturedBy,
	workflowId: call.workflowId,
	workflowName: call.workflowName,
	executionId: call.executionId,
	executionMode: call.executionMode,
	nodeName: call.nodeName,
	agentId: call.agentId,
	agentName: (call.agentId && agentNames.get(call.agentId)) ?? null,
	threadId: call.threadId,
	projectId: call.projectId,
	projectName: call.projectName,
	userId: call.userId,
	userEmail: call.userEmail,
	accountableUserId: call.accountableUserId,
	accountableUserEmail: call.accountableUserEmail,
	credentialId: call.credentialId,
	credentialName: call.credentialName,
	managedBy: call.managedBy,
	provider: call.provider,
	model: call.model,
	inputTokens: call.inputTokens,
	outputTokens: call.outputTokens,
	reasoningTokens: call.reasoningTokens,
	cacheReadTokens: call.cacheReadTokens,
	cacheWriteTokens: call.cacheWriteTokens,
	usageEstimated: call.usageEstimated,
	estimatedCostUsd: call.estimatedCostUsd,
});

/** Builds the responses of the model usage API from the stored calls. */
@Service()
export class ModelUsageService {
	constructor(
		private readonly repository: ModelUsageRepository,
		private readonly config: ModelUsageConfig,
		private readonly agentNames: AgentNameLookupProxy,
	) {}

	/** One page of the calls in the range. */
	async listCalls({
		from,
		to,
		...page
	}: ModelUsageCallsQueryDto): Promise<ModelUsageCallsResponse> {
		const { count, items } = await this.repository.listCalls(
			{ ...this.rangeOf({ from, to }), ...page },
			{},
		);
		const agentNames = await this.agentNames.findNamesByIds(
			uniqueIds(items.map((call) => call.agentId)),
		);
		return { count, items: items.map((call) => toCallItem(call, agentNames)) };
	}

	/** The totals, the daily series and the top spenders of the range. */
	async getSummary(query: ModelUsageRangeQueryDto): Promise<ModelUsageSummaryResponse> {
		const range = this.rangeOf(query);
		// The total of the range is the sum of its days, so no other query reads the range again.
		const daily = await this.repository.dailyTotals(range, {});
		// One query at a time: each one reads the whole range, and together they would take
		// connections of the pool from the rest of n8n.
		const top: Array<[ModelUsageTopGroup, ModelUsageGroup[]]> = [];
		for (const groupBy of MODEL_USAGE_TOP_GROUPS) {
			const groups = await this.repository.totalsByGroup(
				{ ...range, groupBy, limit: TOP_GROUP_SIZE },
				{},
			);
			top.push([groupBy, groupBy === 'agent' ? await this.withAgentNames(groups) : groups]);
		}
		return {
			totals: sumTotals(daily),
			daily,
			top: Object.fromEntries(top) as ModelUsageSummaryResponse['top'],
		};
	}

	/**
	 * Gives the top agents their names. The agents are in a table of another module, so the
	 * group query cannot join them. A deleted agent keeps the empty label.
	 */
	private async withAgentNames(agents: ModelUsageGroup[]): Promise<ModelUsageGroup[]> {
		const names = await this.agentNames.findNamesByIds(agents.map((agent) => agent.key));
		return agents.map((agent) => ({ ...agent, label: names.get(agent.key) ?? agent.label }));
	}

	/**
	 * The range to read. It must end after it starts, and be no longer than the retention
	 * period (n8n deletes older calls, so a longer range would show less than it asks for) or
	 * `MAX_RANGE_DAYS`. One
	 * day of slack lets a calendar range through, such as a month that crosses a daylight saving
	 * change, or whole days that end at the start of tomorrow.
	 */
	private rangeOf({ from, to }: { from: string; to: string }): TimeRange {
		const range = { from: new Date(from), to: new Date(to) };
		if (range.to <= range.from) {
			throw new BadRequestError('The time range must end after it starts');
		}
		const { retentionDays } = this.config;
		const maxDays = Math.min(retentionDays, MAX_RANGE_DAYS);
		const longest = (maxDays + RANGE_SLACK_DAYS) * Time.days.toMilliseconds;
		if (range.to.getTime() - range.from.getTime() > longest) {
			throw new BadRequestError(
				maxDays === retentionDays
					? `The time range can be at most ${maxDays} days, the period that n8n keeps model calls`
					: `The time range can be at most ${maxDays} days`,
			);
		}
		return range;
	}
}
