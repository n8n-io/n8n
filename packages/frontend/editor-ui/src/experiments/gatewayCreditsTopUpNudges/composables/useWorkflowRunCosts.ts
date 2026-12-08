import type { AiGatewayUsageEntry } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { getGatewayUsage } from '@/features/ai/assistant/assistant.api';
import {
	summarizeRunCosts,
	sumExecutionCosts,
	type RunCostSummary,
} from '@/experiments/gatewayCreditsTopUpNudges/utils/runCosts';

// Enough recent usage to average the last few runs of an active workflow.
const USAGE_SAMPLE_SIZE = 100;
// An evaluation runs many executions at once. 250 is the largest page the API allows.
const EVALUATION_USAGE_PAGE_SIZE = 250;
// Stops a very large evaluation from reading the whole usage history.
const EVALUATION_USAGE_MAX_PAGES = 4;

/**
 * Reads the recent Gateway usage for the nudges. Each function returns no costs
 * when the request fails, because each nudge also works without them.
 */
export function useWorkflowRunCosts() {
	const rootStore = useRootStore();

	async function fetchUsageEntries(limit: number) {
		try {
			return (await getGatewayUsage(rootStore.restApiContext, 0, limit)).entries;
		} catch {
			return [];
		}
	}

	/** Sums the usage per run of the workflow. */
	async function fetchRunCosts(run: {
		workflowId: string;
		executionId?: string;
	}): Promise<RunCostSummary> {
		return summarizeRunCosts(await fetchUsageEntries(USAGE_SAMPLE_SIZE), run);
	}

	/**
	 * Total cost of the executions of one evaluation run. The usage is newest
	 * first, so the next page can only hold more of the run when the current page
	 * ends inside it. Undefined when the cost is not complete or not known.
	 */
	async function fetchEvaluationRunCost(executionIds: string[]): Promise<number | undefined> {
		const ids = new Set(executionIds);
		const entries: AiGatewayUsageEntry[] = [];
		try {
			for (let page = 0; page < EVALUATION_USAGE_MAX_PAGES; page++) {
				const { entries: pageEntries, total } = await getGatewayUsage(
					rootStore.restApiContext,
					entries.length,
					EVALUATION_USAGE_PAGE_SIZE,
				);
				entries.push(...pageEntries);

				const lastExecutionId = pageEntries.at(-1)?.metadata?.executionId;
				const runContinues = lastExecutionId !== undefined && ids.has(lastExecutionId);
				if (!runContinues || pageEntries.length === 0 || entries.length >= total) {
					return sumExecutionCosts(entries, executionIds);
				}
			}
		} catch {
			return undefined;
		}
		return undefined;
	}

	return { fetchRunCosts, fetchEvaluationRunCost };
}
