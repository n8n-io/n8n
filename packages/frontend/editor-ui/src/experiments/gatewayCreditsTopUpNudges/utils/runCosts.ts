import type { AiGatewayUsageEntry } from '@n8n/api-types';

export type RunCostSummary = {
	/** Cost of the given execution. Undefined when the Gateway has not recorded it yet. */
	runCost?: number;
	/** Average cost of one execution of the workflow, over the entries given. */
	averageRunCost?: number;
};

/** Sums Gateway usage per execution of one workflow. */
export function summarizeRunCosts(
	entries: AiGatewayUsageEntry[],
	{ executionId, workflowId }: { executionId?: string; workflowId: string },
): RunCostSummary {
	const costByExecution = new Map<string, number>();
	for (const { cost, metadata } of entries) {
		if (metadata?.workflowId !== workflowId || !metadata.executionId) continue;
		costByExecution.set(
			metadata.executionId,
			(costByExecution.get(metadata.executionId) ?? 0) + cost,
		);
	}

	const costs = [...costByExecution.values()];
	const total = costs.reduce((sum, cost) => sum + cost, 0);

	return {
		runCost: executionId === undefined ? undefined : costByExecution.get(executionId),
		averageRunCost: costs.length > 0 && total > 0 ? total / costs.length : undefined,
	};
}

/** Whole runs that the balance still pays for. 0 when there is no average. */
export function estimateRunsLeft(
	balance: number | undefined,
	averageRunCost: number | undefined,
): number {
	if (!averageRunCost || balance === undefined || balance <= 0) return 0;
	// Floating-point division can land just below a whole number, for example 0.3 / 0.1.
	return Math.floor(balance / averageRunCost + 1e-9);
}

/** Total Gateway cost of the given executions. Undefined when none has usage. */
export function sumExecutionCosts(
	entries: AiGatewayUsageEntry[],
	executionIds: string[],
): number | undefined {
	const ids = new Set(executionIds);
	const costs = entries
		.filter(({ metadata }) => metadata?.executionId && ids.has(metadata.executionId))
		.map(({ cost }) => cost);
	return costs.length > 0 ? costs.reduce((sum, cost) => sum + cost, 0) : undefined;
}
