import { computed } from 'vue';

import { AGENT_CAPABILITIES_SUBSECTIONS_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';

/**
 * Gates the capabilities redesign: tools, sub-agents, and skills show as
 * sub-sections of one Capabilities panel, and skills lose their own panel.
 */
export function useAgentCapabilitiesSubSectionsFlag() {
	const posthogStore = usePostHog();

	return computed(() =>
		posthogStore.isVariantEnabled(
			AGENT_CAPABILITIES_SUBSECTIONS_EXPERIMENT.name,
			AGENT_CAPABILITIES_SUBSECTIONS_EXPERIMENT.variant,
		),
	);
}
