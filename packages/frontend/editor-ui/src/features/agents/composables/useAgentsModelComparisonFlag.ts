import { AGENTS_MODEL_COMPARISON_FLAG } from '@n8n/api-types';
import { computed } from 'vue';

import { usePostHog } from '@/app/stores/posthog.store';

function isAgentsModelComparisonFlagEnabled(): boolean {
	return usePostHog().isFeatureEnabled(AGENTS_MODEL_COMPARISON_FLAG) === true;
}

/**
 * Gates gold cases and model comparisons. Matches the backend
 * `ModelComparisonFlagGate`: only an explicit `true` enables it.
 */
export const useAgentsModelComparisonFlag = () => computed(isAgentsModelComparisonFlagEnabled);
