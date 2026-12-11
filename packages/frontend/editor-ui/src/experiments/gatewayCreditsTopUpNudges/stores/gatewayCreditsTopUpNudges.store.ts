import { useTelemetry } from '@n8n/composables/useTelemetry';
import { STORES } from '@n8n/stores';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { defineStore } from 'pinia';
import { computed, watch } from 'vue';

import { GATEWAY_CREDITS_TOP_UP_NUDGES_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { getExperimentTelemetryPayload } from '@/experiments/utils';

type ExperimentVariant =
	| typeof GATEWAY_CREDITS_TOP_UP_NUDGES_EXPERIMENT.control
	| typeof GATEWAY_CREDITS_TOP_UP_NUDGES_EXPERIMENT.variant;

export type TopUpNudgePlacement =
	| 'canvas_run_toast'
	| 'settings_badge'
	| 'editor_header'
	| 'evaluation_run'
	| 'production_checklist'
	| ChatNudgePlacement;

export type ChatNudgePlacement = 'canvas_chat' | 'n8n_chat' | 'agent_chat';

export const useGatewayCreditsTopUpNudgesStore = defineStore(
	STORES.EXPERIMENT_GATEWAY_CREDITS_TOP_UP_NUDGES,
	() => {
		const posthogStore = usePostHog();
		const telemetry = useTelemetry();

		// One exposure per placement per page load is enough for the analysis.
		const exposedPlacements = new Set<TopUpNudgePlacement>();
		// Placements that applied before PostHog returned the variant.
		const pendingPlacements = new Set<TopUpNudgePlacement>();

		const experimentVariant = computed<ExperimentVariant | null>(() => {
			const variant = posthogStore.getVariant(GATEWAY_CREDITS_TOP_UP_NUDGES_EXPERIMENT.name);
			return variant === GATEWAY_CREDITS_TOP_UP_NUDGES_EXPERIMENT.control ||
				variant === GATEWAY_CREDITS_TOP_UP_NUDGES_EXPERIMENT.variant
				? variant
				: null;
		});

		const shouldShowNudges = computed(
			() => experimentVariant.value === GATEWAY_CREDITS_TOP_UP_NUDGES_EXPERIMENT.variant,
		);

		/**
		 * Call when a nudge applies, before the variant decides whether to show it,
		 * so that the control group is counted too.
		 */
		function trackExposure(placement: TopUpNudgePlacement) {
			const variant = experimentVariant.value;
			if (exposedPlacements.has(placement)) return;
			if (!variant) {
				pendingPlacements.add(placement);
				return;
			}

			exposedPlacements.add(placement);
			telemetry.track(
				TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
				getExperimentTelemetryPayload(GATEWAY_CREDITS_TOP_UP_NUDGES_EXPERIMENT, variant, {
					placement,
				}),
			);
		}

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
