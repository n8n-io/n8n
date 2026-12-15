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
	 * first. Other workflows can use credits during the run, so the next page can
	 * hold more of the run while the current page holds any of it. Undefined when
	 * the cost is not complete or not known.
	 */
	async function fetchEvaluationRunCost(executionIds: string[]): Promise<number | undefined> {
		const ids = new Set(executionIds);
		const entries: AiGatewayUsageEntry[] = [];
		let offset = 0;
		try {
			for (let page = 0; page < EVALUATION_USAGE_MAX_PAGES; page++) {
				const { entries: pageEntries, total } = await getGatewayUsage(
					rootStore.restApiContext,
					offset,
					EVALUATION_USAGE_PAGE_SIZE,
				);
				offset += pageEntries.length;
				// New usage moves older entries to the next page. Skip the ones already read.
				const oldestRead = entries.at(-1)?.timestamp ?? Number.POSITIVE_INFINITY;
				entries.push(...pageEntries.filter(({ timestamp }) => timestamp < oldestRead));

				const pageHasRun = pageEntries.some(
					({ metadata }) => metadata?.executionId !== undefined && ids.has(metadata.executionId),
				);
				if (!pageHasRun || pageEntries.length === 0 || offset >= total) {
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
