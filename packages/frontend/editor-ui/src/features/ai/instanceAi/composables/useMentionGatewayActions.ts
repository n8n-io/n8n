import { computed, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { useGatewayCreditsAdoptionNudgesStore } from '@/experiments/gatewayCreditsAdoptionNudges/stores/gatewayCreditsAdoptionNudges.store';
import { useGatewayActionChips } from './useGatewayActionChips';

/**
 * The Gateway credits actions for the @ menu. They load when the menu first
 * opens, show only while Gateway credits can pay for them (as the offer does),
 * and leave out the actions that are already in the input. They show only in
 * the variant group of the adoption experiment.
 */
export function useMentionGatewayActions(options: {
	menuOpen: MaybeRefOrGetter<boolean>;
	attachedSlugs: MaybeRefOrGetter<readonly string[]>;
}) {
	const settingsStore = useSettingsStore();
	const aiGatewayStore = useAiGatewayStore();
	const adoptionNudgesStore = useGatewayCreditsAdoptionNudgesStore();
	const { actions, load } = useGatewayActionChips();

	const eligible = computed(
		() =>
			adoptionNudgesStore.isInExperiment &&
			toValue(options.menuOpen) &&
			settingsStore.isAiGatewayEnabled,
	);

	watch(
		eligible,
		(open) => {
			if (!open) return;
			if (adoptionNudgesStore.shouldShowNudges) void load();
			void aiGatewayStore.fetchWallet();
		},
		{ immediate: true },
	);

	const applicableActions = computed(() => {
		const balance = aiGatewayStore.balance;
		if (!settingsStore.isAiGatewayEnabled || balance === undefined || balance <= 0) return [];
		const attached = new Set(toValue(options.attachedSlugs));
		return actions.value.filter((action) => !attached.has(action.slug));
	});

	// The control group does not load the actions. Apply the same balance check to both groups.
	watch(
		() => eligible.value && (aiGatewayStore.balance ?? 0) > 0,
		(applies) => {
			if (applies) adoptionNudgesStore.trackExposure('assistant_mention_picker');
		},
		{ immediate: true },
	);

	return computed(() => (adoptionNudgesStore.shouldShowNudges ? applicableActions.value : []));
}
