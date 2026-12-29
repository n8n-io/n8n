import type { AiGatewayModelPricesResponse } from '@n8n/api-types';
import { useStorage } from '@n8n/composables/useStorage';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { STORES } from '@n8n/stores';
import { useRootStore } from '@n8n/stores/useRootStore';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

import { GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT } from '@/app/constants/experiments';
import { useGatewayCreditsAdoptionNudgesStore } from '@/experiments/gatewayCreditsAdoptionNudges/stores/gatewayCreditsAdoptionNudges.store';
import { getExperimentTelemetryPayload } from '@/experiments/utils';
import { getGatewayModelPrices } from '@/features/ai/assistant/assistant.api';

const DISMISSED_STORAGE_KEY = 'N8N_BYOK_MODEL_SUGGESTIONS_DISMISSED';

export type ModelSuggestionAction = 'try_model' | 'compare_models' | 'dismiss' | 'switch_back';

/**
 * BYOK model suggestion, part of the Gateway credits adoption experiment: a chat
 * model node that uses the user's own credential suggests a lower-cost model
 * (Kimi or Qwen) on Gateway credits, when it costs at least 20% less at list prices.
 */
export const useByokModelSuggestionsStore = defineStore(
	STORES.EXPERIMENT_BYOK_MODEL_SUGGESTIONS,
	() => {
		const adoptionNudgesStore = useGatewayCreditsAdoptionNudgesStore();
		const rootStore = useRootStore();
		const telemetry = useTelemetry();
		const dismissedStorage = useStorage(DISMISSED_STORAGE_KEY);

		const isInExperiment = computed(() => adoptionNudgesStore.isInExperiment);
		const hasDismissed = computed(() => dismissedStorage.value === 'true');
		const shouldShowSuggestion = computed(
			() => adoptionNudgesStore.shouldShowNudges && !hasDismissed.value,
		);

		/** List prices by models.dev id. `null` means the catalog has no price for the model. */
		const prices = ref<AiGatewayModelPricesResponse>({});
		const pendingPriceIds = new Set<string>();

		/** Loads the prices that are not loaded yet. Without prices, no model is suggested. */
		async function loadPrices(modelIds: string[]) {
			const missing = modelIds.filter((id) => !(id in prices.value) && !pendingPriceIds.has(id));
			if (missing.length === 0) return;
			for (const id of missing) pendingPriceIds.add(id);
			try {
				const loaded = await getGatewayModelPrices(rootStore.restApiContext, missing);
				prices.value = { ...prices.value, ...loaded };
			} catch {
				// Show no suggestion. The next time the node opens, it tries again.
			} finally {
				for (const id of missing) pendingPriceIds.delete(id);
			}
		}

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
			suggested?: { nodeType: string; model: string; savingsPercent: number },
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
						...(suggested && {
							suggested_node_type: suggested.nodeType,
							suggested_model: suggested.model,
							savings_percent: suggested.savingsPercent,
						}),
					},
				),
			);
		}

		function dismiss(nodeType: string) {
			trackClicked(nodeType, 'dismiss');
			dismissedStorage.value = 'true';
		}

		return {
			prices,
			loadPrices,
			isInExperiment,
			shouldShowSuggestion,
			trackExposure,
			trackClicked,
			dismiss,
		};
	},
);
