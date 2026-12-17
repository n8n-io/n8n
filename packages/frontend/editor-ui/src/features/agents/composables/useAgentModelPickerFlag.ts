import { computed } from 'vue';

import { AGENT_MODEL_PICKER_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';

/**
 * Gates the new model picker of the agent builder. While the flag is off, the
 * builder shows the current model selector.
 */
export const useAgentModelPickerFlag = () => {
	const posthog = usePostHog();
	return computed(() => posthog.isFeatureEnabled(AGENT_MODEL_PICKER_EXPERIMENT.name));
};
