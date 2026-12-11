import { computed } from 'vue';

import { AI_ACTIVITY_TRACE_V2_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';

/**
 * True for the variant of the activity trace v2 experiment: real order, a
 * collapsed "Worked for" step after the turn, and the simple thinking label.
 */
export function useActivityTraceV2Enabled() {
	const posthog = usePostHog();
	return computed(
		() =>
			posthog.getVariant(AI_ACTIVITY_TRACE_V2_EXPERIMENT.name) ===
			AI_ACTIVITY_TRACE_V2_EXPERIMENT.variant,
	);
}
