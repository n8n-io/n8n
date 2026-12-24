import { useSettingsStore } from '@n8n/stores/settings.store';
import { computed, watch } from 'vue';

import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { useGatewayCreditsAdoptionNudgesStore } from '@/experiments/gatewayCreditsAdoptionNudges/stores/gatewayCreditsAdoptionNudges.store';

/**
 * True when the @ menu has only Gateway credits actions to offer: the project
 * has nothing to mention, and the credits can pay for an action.
 *
 * The control group cannot open the menu then, so an exposure on open would count
 * the variant group only. The @ button already differs between the groups, so
 * both groups count from the moment that this applies.
 */
export function useGatewayActionsWithoutResources(hasNoResources: () => boolean) {
	const settingsStore = useSettingsStore();
	const aiGatewayStore = useAiGatewayStore();
	const adoptionNudgesStore = useGatewayCreditsAdoptionNudgesStore();

	const eligible = computed(
		() =>
			hasNoResources() && settingsStore.isAiGatewayEnabled && adoptionNudgesStore.isInExperiment,
	);
	watch(
		eligible,
		(isEligible) => {
			if (isEligible) void aiGatewayStore.fetchWallet();
		},
		{ immediate: true },
	);

	const applies = computed(() => eligible.value && (aiGatewayStore.balance ?? 0) > 0);
	watch(
		applies,
		(doesApply) => {
			if (doesApply) adoptionNudgesStore.trackExposure('assistant_mention_picker');
		},
		{ immediate: true },
	);

	return computed(() => applies.value && adoptionNudgesStore.shouldShowNudges);
}
