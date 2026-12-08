import { useRootStore } from '@n8n/stores/useRootStore';
import { getGatewayUsage } from '@/features/ai/assistant/assistant.api';
import {
	summarizeRunCosts,
	type RunCostSummary,
} from '@/experiments/gatewayCreditsTopUpNudges/utils/runCosts';

// Enough recent usage to average the last few runs of an active workflow.
const USAGE_SAMPLE_SIZE = 100;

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

	return { fetchRunCosts };
}
