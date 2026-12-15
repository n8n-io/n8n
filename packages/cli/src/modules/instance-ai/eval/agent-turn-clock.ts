import { AgentEvent, type Agent as RuntimeAgent, type TokenUsage } from '@n8n/agents';
import type { InstanceAiEvalAgentTurnTiming, InstanceAiEvalAgentUsage } from '@n8n/api-types';

export interface AgentTurnClock {
	/** The turn's timing up to now. Later events do not change it. */
	finish(usage?: InstanceAiEvalAgentUsage): InstanceAiEvalAgentTurnTiming;
}

/**
 * Start timing one Agent turn: from now to `finish()`, with the start of the
 * first tool execution that the Agent reports in between.
 */
export function startAgentTurnClock(
	agent: Pick<RuntimeAgent, 'on'>,
	now: () => number = Date.now,
): AgentTurnClock {
	const startedAt = now();
	let firstToolCallAt: number | undefined;
	let finished = false;
	agent.on(AgentEvent.ToolExecutionStart, () => {
		if (!finished && firstToolCallAt === undefined) firstToolCallAt = now();
	});
	return {
		finish(usage) {
			finished = true;
			return {
				startedAt: new Date(startedAt).toISOString(),
				...(firstToolCallAt !== undefined ? { firstToolCallMs: firstToolCallAt - startedAt } : {}),
				endMs: now() - startedAt,
				...(usage ? { usage } : {}),
			};
		},
	};
}

/** The runtime's token usage in the eval result's shape, with its cache split, reasoning and cost. */
export function evalAgentUsageOf(
	usage: TokenUsage | undefined,
): InstanceAiEvalAgentUsage | undefined {
	if (!usage) return undefined;
	const { cacheRead, cacheWrite } = usage.inputTokenDetails ?? {};
	const reasoning = usage.outputTokenDetails?.reasoning;
	return {
		inputTokens: usage.promptTokens,
		outputTokens: usage.completionTokens,
		...(cacheRead !== undefined ? { cacheReadTokens: cacheRead } : {}),
		...(cacheWrite !== undefined ? { cacheWriteTokens: cacheWrite } : {}),
		...(reasoning !== undefined ? { reasoningTokens: reasoning } : {}),
		...(usage.cost !== undefined ? { costUsd: usage.cost } : {}),
	};
}
