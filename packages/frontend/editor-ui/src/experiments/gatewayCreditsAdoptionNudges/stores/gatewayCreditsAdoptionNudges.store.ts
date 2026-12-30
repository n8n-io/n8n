import { useTelemetry } from '@n8n/composables/useTelemetry';
import { STORES } from '@n8n/stores';
import { useUsersStore } from '@n8n/stores/users.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { defineStore } from 'pinia';
import { computed, watch } from 'vue';

import { GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { getExperimentTelemetryPayload } from '@/experiments/utils';

type ExperimentVariant =
	| typeof GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT.control
	| typeof GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT.variant;

export type AdoptionNudgePlacement =
	| 'assistant_offer'
	| 'assistant_mention_picker'
	| 'agent_tools_modal'
	| 'blank_agent'
	| 'node_credential_backup'
	| 'chat_model_suggestion';

export const useGatewayCreditsAdoptionNudgesStore = defineStore(
	STORES.EXPERIMENT_GATEWAY_CREDITS_ADOPTION_NUDGES,
	() => {
		const posthogStore = usePostHog();
		const telemetry = useTelemetry();
		const usersStore = useUsersStore();

		// One exposure per placement per page load is enough for the analysis.
		const exposedPlacements = new Set<AdoptionNudgePlacement>();
		// Placements that applied before PostHog returned the variant.
		const pendingPlacements = new Set<AdoptionNudgePlacement>();

		const experimentVariant = computed<ExperimentVariant | null>(() => {
			const variant = posthogStore.getVariant(GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT.name);
			return variant === GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT.control ||
				variant === GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT.variant
				? variant
				: null;
		});

		/** True only in the variant group. The control group and users outside the experiment see no actions. */
		const shouldShowNudges = computed(
			() => experimentVariant.value === GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT.variant,
		);

		/**
		 * Call when Gateway credits actions apply, before the variant decides whether
		 * to show them, so that the control group is counted too.
		 */
		function trackExposure(placement: AdoptionNudgePlacement) {
			const variant = experimentVariant.value;
			if (exposedPlacements.has(placement)) return;
			if (!variant) {
				pendingPlacements.add(placement);
				return;
			}

			exposedPlacements.add(placement);
			telemetry.track(
				TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED,
				getExperimentTelemetryPayload(GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT, variant, {
					placement,
				}),
			);
		}

		// Another user in the same tab is a new exposure. Drop what the previous user queued or sent.
		watch(
			() => usersStore.currentUserId,
			() => {
				exposedPlacements.clear();
				pendingPlacements.clear();
			},
		);

		watch(experimentVariant, () => {
			const placements = [...pendingPlacements];
			pendingPlacements.clear();
			placements.forEach(trackExposure);
		});

		/** False when the flag is off for the user or not loaded yet. */
		const isInExperiment = computed(() => experimentVariant.value !== null);

		return {
			isInExperiment,
			shouldShowNudges,
			trackExposure,
		};
	},
);
