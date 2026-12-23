import { useTelemetry } from '@n8n/composables/useTelemetry';
import { STORES } from '@n8n/stores';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';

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

/** A low-balance card for one chat. `runsLeft` is 0 when there is no estimate. */
export type ChatNudge = { level: 'low' | 'empty'; balance: number; runsLeft: number };

/** A chat card and the chat that it belongs to. */
export type StoredChatNudge = ChatNudge & { chatKey: string };

export const useGatewayCreditsTopUpNudgesStore = defineStore(
	STORES.EXPERIMENT_GATEWAY_CREDITS_TOP_UP_NUDGES,
	() => {
		const posthogStore = usePostHog();
		const telemetry = useTelemetry();

		// One exposure per placement per page load is enough for the analysis.
		const exposedPlacements = new Set<TopUpNudgePlacement>();
		// Placements that applied before PostHog returned the variant.
		const pendingPlacements = new Set<TopUpNudgePlacement>();

		/** The chat card of each chat placement. */
		const chatNudges = ref<Partial<Record<ChatNudgePlacement, StoredChatNudge>>>({});
		// A chat shows its card once per page load, so that each reply does not repeat it.
		const nudgedChats = new Set<string>();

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

		function isChatNudgeClaimed(placement: ChatNudgePlacement, chatKey: string): boolean {
			return nudgedChats.has(`${placement}:${chatKey}`);
		}

		/** Marks the chat as nudged. Returns false when it already was. */
		function claimChatNudge(placement: ChatNudgePlacement, chatKey: string): boolean {
			if (isChatNudgeClaimed(placement, chatKey)) return false;
			nudgedChats.add(`${placement}:${chatKey}`);
			return true;
		}

		function setChatNudge(placement: ChatNudgePlacement, nudge: StoredChatNudge | undefined) {
			chatNudges.value = { ...chatNudges.value, [placement]: nudge };
		}

		return {
			isInExperiment,
			shouldShowNudges,
			trackExposure,
			chatNudges,
			isChatNudgeClaimed,
			claimChatNudge,
			setChatNudge,
		};
	},
);
