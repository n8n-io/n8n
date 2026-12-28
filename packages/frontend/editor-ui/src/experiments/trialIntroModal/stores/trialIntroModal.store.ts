import { useTelemetry } from '@n8n/composables/useTelemetry';
import { TRIAL_INTRO_MODAL_EXPERIMENT } from '@/app/constants/experiments';
import { useCloudPlanStore } from '@n8n/stores/cloudPlan.store';
import { usePostHog } from '@/app/stores/posthog.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUIStore } from '@/app/stores/ui.store';
// Experiment cleanup (151_force_first_workflow)
import { useForceFirstWorkflowStore } from '@/experiments/forceFirstWorkflow/stores/forceFirstWorkflow.store';
// EOF Experiment cleanup
import { getExperimentTelemetryPayload } from '@/experiments/utils';
import { useUsersStore } from '@n8n/stores/users.store';
import type { Cloud } from '@n8n/rest-api-client/api/cloudPlans';
import { getUpgradeOffer } from '@n8n/rest-api-client/api/cloudPlans';
import { updateCurrentUserSettings } from '@n8n/rest-api-client/api/users';
import { STORES } from '@n8n/stores';
import { useRootStore } from '@n8n/stores/useRootStore';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import {
	TRIAL_INTRO_MODAL_KEY,
	TRIAL_INTRO_SEEN_CALLOUT,
	TRIAL_INTRO_UPGRADE_SOURCE,
} from '../constants';

function isUpgradeOffer(
	response: Cloud.UpgradeOffer | Record<string, never>,
): response is Cloud.UpgradeOffer {
	return 'slug' in response && Boolean(response.slug);
}

export const TRIAL_INTRO_INTERACTION_EVENTS = {
	upgrade_now: 'User clicked upgrade now in trial welcome modal',
	start_building: 'User clicked start building in trial welcome modal',
	back: 'User clicked back in trial welcome modal',
	close: 'User closed trial welcome modal',
	period_selected: 'User selected billing period in trial welcome modal',
} as const;

export const useTrialIntroModalStore = defineStore(STORES.EXPERIMENT_TRIAL_INTRO_MODAL, () => {
	const posthogStore = usePostHog();
	const telemetry = useTelemetry();
	const rootStore = useRootStore();
	const cloudPlanStore = useCloudPlanStore();
	const usersStore = useUsersStore();
	const settingsStore = useSettingsStore();
	const uiStore = useUIStore();
	// Experiment cleanup (151_force_first_workflow)
	const forceFirstWorkflowStore = useForceFirstWorkflowStore();
	// EOF Experiment cleanup

	const currentVariant = computed(() => posthogStore.getVariant(TRIAL_INTRO_MODAL_EXPERIMENT.name));

	const isVariantEnabled = computed(
		() => currentVariant.value === TRIAL_INTRO_MODAL_EXPERIMENT.variant,
	);

	const isEligible = computed(
		() =>
			settingsStore.isCloudDeployment &&
			cloudPlanStore.userIsTrialing &&
			!cloudPlanStore.trialExpired &&
			usersStore.isInstanceOwner &&
			!usersStore.isCalloutDismissed(TRIAL_INTRO_SEEN_CALLOUT),
	);

	// Experiment cleanup (151_force_first_workflow): no modal over the guided first-workflow flow.
	// Restore: `computed(() => isVariantEnabled.value && isEligible.value)`.
	const shouldShowModal = computed(
		() =>
			isVariantEnabled.value &&
			isEligible.value &&
			!forceFirstWorkflowStore.shouldForceFlow &&
			!forceFirstWorkflowStore.isEligibilityPending &&
			!forceFirstWorkflowStore.isFlowOpen,
	);
	// EOF Experiment cleanup
	const hasAttemptedModalOpen = ref(false);
	const isModalPresentationActive = ref(false);
	const shouldSuppressTrialBackground = computed(
		() =>
			isModalPresentationActive.value ||
			(shouldShowModal.value && !hasAttemptedModalOpen.value && !uiStore.isAnyModalOpen),
	);

	const upgradeOffer = ref<Cloud.UpgradeOffer | undefined>();
	const hasFetchedUpgradeOffer = ref(false);

	const starterOffer = computed(() => upgradeOffer.value);

	const offerCurrency = computed(() => starterOffer.value?.currency);

	const markSeen = async () => {
		usersStore.setCalloutDismissed(TRIAL_INTRO_SEEN_CALLOUT);

		try {
			await updateCurrentUserSettings(rootStore.restApiContext, {
				dismissedCallouts: {
					...usersStore.currentUser?.settings?.dismissedCallouts,
					[TRIAL_INTRO_SEEN_CALLOUT]: true,
				},
			});
		} catch {}
	};

	const fetchUpgradeOfferOnce = async (): Promise<void> => {
		if (hasFetchedUpgradeOffer.value) return;
		hasFetchedUpgradeOffer.value = true;

		try {
			const response = await getUpgradeOffer(rootStore.restApiContext);
			if (isUpgradeOffer(response)) {
				upgradeOffer.value = response;
			}
		} catch {}
	};

	function openIfEligible() {
		if (!shouldShowModal.value) return false;
		if (uiStore.isAnyModalOpen) return false;
		hasAttemptedModalOpen.value = true;
		isModalPresentationActive.value = true;
		uiStore.openModal(TRIAL_INTRO_MODAL_KEY);
		void markSeen();
		void fetchUpgradeOfferOnce();
		return true;
	}

	function completeModalPresentation() {
		isModalPresentationActive.value = false;
	}

	const trackModalViewed = (step: 1 | 2) => {
		telemetry.track(
			'User viewed trial welcome modal',
			getExperimentTelemetryPayload(TRIAL_INTRO_MODAL_EXPERIMENT, currentVariant.value, {
				step,
				trial_days_left: cloudPlanStore.trialDaysLeft,
				executions_limit: cloudPlanStore.currentPlanData?.monthlyExecutionsLimit,
				ai_credits: cloudPlanStore.currentPlanData?.licenseFeatures?.['quota:instanceAiCredits'],
			}),
		);
	};

	const trackModalInteraction = (
		action: keyof typeof TRIAL_INTRO_INTERACTION_EVENTS,
		extra: { step?: 1 | 2; period?: 'annual' | 'monthly' } = {},
	) => {
		const onPricingStep = action === 'back' || action === 'period_selected' || extra.step === 2;
		telemetry.track(
			TRIAL_INTRO_INTERACTION_EVENTS[action],
			getExperimentTelemetryPayload(TRIAL_INTRO_MODAL_EXPERIMENT, currentVariant.value, {
				...(onPricingStep ? { has_prices: Boolean(starterOffer.value?.prices) } : {}),
				...extra,
			}),
		);
	};

	const trackUpgradeCtaClicked = (period: 'annual' | 'monthly') => {
		telemetry.track(
			'User clicked upgrade CTA',
			getExperimentTelemetryPayload(TRIAL_INTRO_MODAL_EXPERIMENT, currentVariant.value, {
				source: TRIAL_INTRO_UPGRADE_SOURCE,
				isTrial: cloudPlanStore.userIsTrialing,
				deploymentType: settingsStore.deploymentType,
				trialDaysLeft: cloudPlanStore.trialDaysLeft,
				executionsLeft: cloudPlanStore.usageLeft.executionsLeft,
				workflowsLeft: cloudPlanStore.usageLeft.workflowsLeft,
				period,
				has_prices: Boolean(starterOffer.value?.prices),
			}),
		);
	};

	const buildUpgradeReturnPath = (period: 'annual' | 'monthly') =>
		`/account/change-plan?plan=starter&period=${period}&checkout=open&source=${TRIAL_INTRO_UPGRADE_SOURCE}`;

	return {
		isVariantEnabled,
		isEligible,
		shouldShowModal,
		shouldSuppressTrialBackground,
		starterOffer,
		offerCurrency,
		markSeen,
		openIfEligible,
		completeModalPresentation,
		fetchUpgradeOfferOnce,
		trackModalViewed,
		trackModalInteraction,
		trackUpgradeCtaClicked,
		buildUpgradeReturnPath,
	};
});
