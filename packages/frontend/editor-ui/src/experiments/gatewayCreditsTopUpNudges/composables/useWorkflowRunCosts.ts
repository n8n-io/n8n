import { useRootStore } from '@n8n/stores/useRootStore';
import { getGatewayUsage } from '@/features/ai/assistant/assistant.api';
import {
	summarizeRunCosts,
	type RunCostSummary,
} from '@/experiments/gatewayCreditsTopUpNudges/utils/runCosts';

// Enough recent usage to average the last few runs of an active workflow.
const USAGE_SAMPLE_SIZE = 100;

export function useWorkflowRunCosts() {
	const rootStore = useRootStore();

	/**
	 * Reads the recent Gateway usage and sums it per run of the workflow. Returns
	 * an empty summary when the request fails, because each nudge also works
	 * without costs.
	 */
	async function fetchRunCosts(run: {
		workflowId: string;
		executionId?: string;
	}): Promise<RunCostSummary> {
		try {
			const usage = await getGatewayUsage(rootStore.restApiContext, 0, USAGE_SAMPLE_SIZE);
			return summarizeRunCosts(usage.entries, run);
		} catch {
			return {};
		}
	}

	return { fetchRunCosts };
}
