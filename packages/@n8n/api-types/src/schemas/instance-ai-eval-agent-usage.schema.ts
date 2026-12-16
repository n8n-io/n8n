import { z } from 'zod';

import { isoDateTime } from './iso-date-time.schema';

const tokenCount = z.number().int().nonnegative();

/** The model usage of an eval Agent run: the Agent's own model calls, not side calls. */
export const instanceAiEvalAgentUsageSchema = z.object({
	inputTokens: tokenCount,
	outputTokens: tokenCount,
	cacheReadTokens: tokenCount.optional(),
	cacheWriteTokens: tokenCount.optional(),
	reasoningTokens: tokenCount.optional(),
	/** USD, the runtime's own price. Absent when the model has no known price. */
	costUsd: z.number().nonnegative().optional(),
});

export type InstanceAiEvalAgentUsage = z.infer<typeof instanceAiEvalAgentUsageSchema>;

/**
 * The usage of one model call of a sub-agent during an eval Agent run: the
 * sub-agent's own run, or one of its side calls. The parent's `usage` does
 * not include it.
 */
export const instanceAiEvalAgentSubAgentUsageSchema = z.object({
	/** The sub-agent's id. */
	agent: z.string(),
	agentName: z.string(),
	/** Background when a background job ran it, else delegated in the turn. */
	mode: z.enum(['delegated', 'background']),
	/** The side call's task (title, observer, ...). Absent for the sub-agent's own run. */
	task: z.string().optional(),
	model: z.string().optional(),
	usage: instanceAiEvalAgentUsageSchema,
	/** The side call's stable id. */
	reportId: z.string().optional(),
});

export type InstanceAiEvalAgentSubAgentUsage = z.infer<
	typeof instanceAiEvalAgentSubAgentUsageSchema
>;

const durationMs = z.number().nonnegative();

/**
 * The timing of one user turn that the Agent answered. Agent time only: the
 * memory settle and the simulated user are outside it. The offsets count from
 * `startedAt`.
 */
export const instanceAiEvalAgentTurnTimingSchema = z.object({
	/** When the Agent call started. */
	startedAt: isoDateTime(),
	/** The first streamed text, reasoning or tool-call chunk. Set only when the turn streamed. */
	firstTokenMs: durationMs.optional(),
	/** The start of the first tool execution. */
	firstToolCallMs: durationMs.optional(),
	/** The end of the Agent's reply. */
	endMs: durationMs,
	usage: instanceAiEvalAgentUsageSchema.optional(),
	/** The model calls of the sub-agents the turn started, background ones included. */
	subAgentUsage: z.array(instanceAiEvalAgentSubAgentUsageSchema).optional(),
});

export type InstanceAiEvalAgentTurnTiming = z.infer<typeof instanceAiEvalAgentTurnTimingSchema>;

type OptionalCount = 'cacheReadTokens' | 'cacheWriteTokens' | 'reasoningTokens';
const OPTIONAL_COUNTS: OptionalCount[] = ['cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'];

function addOptionalCounts(a: InstanceAiEvalAgentUsage, b: InstanceAiEvalAgentUsage) {
	const counts: Partial<Record<OptionalCount, number>> = {};
	for (const key of OPTIONAL_COUNTS) {
		if (a[key] !== undefined || b[key] !== undefined) counts[key] = (a[key] ?? 0) + (b[key] ?? 0);
	}
	return counts;
}

/**
 * The usage of two runs together. The cost is kept only when both have one:
 * a sum with an unpriced part would read as the full price.
 */
export function addInstanceAiEvalAgentUsage(
	a: InstanceAiEvalAgentUsage | undefined,
	b: InstanceAiEvalAgentUsage | undefined,
): InstanceAiEvalAgentUsage | undefined {
	if (!a || !b) return a ?? b;
	return {
		inputTokens: a.inputTokens + b.inputTokens,
		outputTokens: a.outputTokens + b.outputTokens,
		...addOptionalCounts(a, b),
		...(a.costUsd !== undefined && b.costUsd !== undefined
			? { costUsd: a.costUsd + b.costUsd }
			: {}),
	};
}
