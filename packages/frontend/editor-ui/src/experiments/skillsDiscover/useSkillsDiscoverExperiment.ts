import { computed } from 'vue';
import { SKILLS_DISCOVER_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { useSkillSyncEnabled } from '@/features/settings/context/composables/useSkillSyncEnabled';
import { getSkillCatalogTargets } from '@/features/settings/context/context.utils';

export function useSkillsDiscoverExperiment() {
	const posthog = usePostHog();
	const isEnabled = computed(
		() =>
			posthog.getVariant(SKILLS_DISCOVER_EXPERIMENT.name) === SKILLS_DISCOVER_EXPERIMENT.variant,
	);
	const skillSyncEnabled = useSkillSyncEnabled();
	const catalogTargets = computed(getSkillCatalogTargets);
	const catalogEnabled = computed(
		() => skillSyncEnabled.value && isEnabled.value && catalogTargets.value.length > 0,
	);

	return { skillSyncEnabled, catalogEnabled, catalogTargets };
}
