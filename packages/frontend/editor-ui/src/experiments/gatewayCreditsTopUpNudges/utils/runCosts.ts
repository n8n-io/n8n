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
	{ executionId, workflowId }: { executionId: string; workflowId: string },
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
		runCost: costByExecution.get(executionId),
		averageRunCost: costs.length > 0 && total > 0 ? total / costs.length : undefined,
	};
}
