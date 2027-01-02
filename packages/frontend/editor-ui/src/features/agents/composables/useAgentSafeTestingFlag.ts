import { isAgentSafeTestingEnabled } from '@n8n/api-types';
import { computed } from 'vue';

import { AGENT_SAFE_TESTING_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';

/**
 * Per-user safe testing flag for the agent builder panel. Uses the same check as the backend
 * `SafeTestingFlagGate`: boolean `true` or the `test` variant turns it on.
 */
export function useAgentSafeTestingFlag() {
	const posthog = usePostHog();
	return computed(() =>
		isAgentSafeTestingEnabled(posthog.getVariant(AGENT_SAFE_TESTING_EXPERIMENT.name)),
	);
}
