import { useStorage } from '@n8n/composables/useStorage';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { STORES } from '@n8n/stores';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { defineStore } from 'pinia';
import { computed } from 'vue';

import { GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT } from '@/app/constants/experiments';
import { useGatewayCreditsAdoptionNudgesStore } from '@/experiments/gatewayCreditsAdoptionNudges/stores/gatewayCreditsAdoptionNudges.store';
import { getExperimentTelemetryPayload } from '@/experiments/utils';

const DISMISSED_STORAGE_KEY = 'N8N_BYOK_MODEL_SUGGESTIONS_DISMISSED';

export type ModelSuggestionAction = 'try_model' | 'compare_models' | 'dismiss' | 'switch_back';

/**
 * BYOK model suggestion, part of the Gateway credits adoption experiment: a chat
 * model node that uses the user's own credential suggests a lower-cost model
 * (Kimi or Qwen) on Gateway credits.
 */
export const useByokModelSuggestionsStore = defineStore(
	STORES.EXPERIMENT_BYOK_MODEL_SUGGESTIONS,
	() => {
		const adoptionNudgesStore = useGatewayCreditsAdoptionNudgesStore();
		const telemetry = useTelemetry();
		const dismissedStorage = useStorage(DISMISSED_STORAGE_KEY);

		const hasDismissed = computed(() => dismissedStorage.value === 'true');
		const shouldShowSuggestion = computed(
			() => adoptionNudgesStore.shouldShowNudges && !hasDismissed.value,
		);

		/**
		 * Call when the suggestion applies, before the variant decides whether to
		 * show it, so that the control group is counted too.
		 */
		function trackExposure() {
			adoptionNudgesStore.trackExposure('chat_model_suggestion');
		}

		function trackClicked(
			nodeType: string,
			action: ModelSuggestionAction,
			suggestedNodeType?: string,
		) {
			if (!adoptionNudgesStore.isInExperiment) return;
			telemetry.track(
				TELEMETRY_EVENT.CREDENTIALS.USER_CLICKED_BYOK_MODEL_SUGGESTION,
				getExperimentTelemetryPayload(
					GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT,
					adoptionNudgesStore.shouldShowNudges
						? GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT.variant
						: GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT.control,
					{
						node_type: nodeType,
						action,
						...(suggestedNodeType ? { suggested_node_type: suggestedNodeType } : {}),
					},
				),
			);
		}

		function dismiss(nodeType: string) {
			trackClicked(nodeType, 'dismiss');
			dismissedStorage.value = 'true';
		}

		return {
			shouldShowSuggestion,
			trackExposure,
			trackClicked,
			dismiss,
		};
	},
);
