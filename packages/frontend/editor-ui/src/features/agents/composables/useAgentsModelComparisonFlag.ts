import { AGENTS_MODEL_COMPARISON_FLAG } from '@n8n/api-types';
import { computed } from 'vue';

import { usePostHog, waitForFeatureFlagsWithTimeout } from '@/app/stores/posthog.store';

function isAgentsModelComparisonFlagEnabled(): boolean {
	return usePostHog().isFeatureEnabled(AGENTS_MODEL_COMPARISON_FLAG) === true;
}

/**
 * Gates gold cases and model comparisons. Matches the backend
 * `ModelComparisonFlagGate`: only an explicit `true` enables it.
 */
export const useAgentsModelComparisonFlag = () => computed(isAgentsModelComparisonFlagEnabled);

const FLAG_WAIT_TIMEOUT_MS = 3000;

/**
 * Waits for a pending client-side flag evaluation before a deep link fails closed.
 */
export async function isAgentsModelComparisonFlagEnabledOnceEvaluated(): Promise<boolean> {
	await waitForFeatureFlagsWithTimeout(usePostHog(), FLAG_WAIT_TIMEOUT_MS);
	return isAgentsModelComparisonFlagEnabled();
}
