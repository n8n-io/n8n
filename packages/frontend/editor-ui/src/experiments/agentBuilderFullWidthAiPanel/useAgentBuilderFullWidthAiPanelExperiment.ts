import { computed } from 'vue';
import { AGENT_BUILDER_FULL_WIDTH_AI_PANEL_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';

export function useAgentBuilderFullWidthAiPanelExperiment() {
	const posthog = usePostHog();
	const isEnabled = computed(() =>
		posthog.isVariantEnabled(
			AGENT_BUILDER_FULL_WIDTH_AI_PANEL_EXPERIMENT.name,
			AGENT_BUILDER_FULL_WIDTH_AI_PANEL_EXPERIMENT.variant,
		),
	);

	return { isEnabled };
}
