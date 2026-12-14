import { useStorage } from '@n8n/composables/useStorage';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { STORES } from '@n8n/stores';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { defineStore } from 'pinia';
import { computed, watch } from 'vue';

import { BYOK_MODEL_SUGGESTIONS_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { getExperimentTelemetryPayload } from '@/experiments/utils';

const DISMISSED_STORAGE_KEY = 'N8N_BYOK_MODEL_SUGGESTIONS_DISMISSED';

type ExperimentVariant =
	| typeof BYOK_MODEL_SUGGESTIONS_EXPERIMENT.control
	| typeof BYOK_MODEL_SUGGESTIONS_EXPERIMENT.variant;

export type ModelSuggestionAction = 'try_model' | 'compare_models' | 'dismiss';

export interface SuggestionContext {
	nodeType: string;
	credentialType: string;
}

/**
 * BYOK model suggestion experiment: a chat model node that uses the user's own
 * credential suggests a lower-cost model (Kimi or Qwen) on Gateway credits.
 */
export const useByokModelSuggestionsStore = defineStore(
	STORES.EXPERIMENT_BYOK_MODEL_SUGGESTIONS,
	() => {
		const posthogStore = usePostHog();
		const telemetry = useTelemetry();
		const dismissedStorage = useStorage(DISMISSED_STORAGE_KEY);

		// One exposure per node type per page load is enough for the analysis.
		const exposedNodeTypes = new Set<string>();
		// Contexts that applied before PostHog returned the variant.
		const pending = new Map<string, SuggestionContext>();

		const experimentVariant = computed<ExperimentVariant | null>(() => {
			const variant = posthogStore.getVariant(BYOK_MODEL_SUGGESTIONS_EXPERIMENT.name);
			return variant === BYOK_MODEL_SUGGESTIONS_EXPERIMENT.control ||
				variant === BYOK_MODEL_SUGGESTIONS_EXPERIMENT.variant
				? variant
				: null;
		});

		const isVariant = computed(
			() => experimentVariant.value === BYOK_MODEL_SUGGESTIONS_EXPERIMENT.variant,
		);
		const hasDismissed = computed(() => dismissedStorage.value === 'true');
		const shouldShowSuggestion = computed(() => isVariant.value && !hasDismissed.value);

		/**
		 * Call when the suggestion applies, before the variant decides whether to
		 * show it, so that the control group is counted too.
		 */
		function trackExposure(context: SuggestionContext) {
			if (exposedNodeTypes.has(context.nodeType)) return;
			const variant = experimentVariant.value;
			if (!variant) {
				pending.set(context.nodeType, context);
				return;
			}

			exposedNodeTypes.add(context.nodeType);
			telemetry.track(
				TELEMETRY_EVENT.CREDENTIALS.BYOK_MODEL_SUGGESTION_EXPOSED,
				getExperimentTelemetryPayload(BYOK_MODEL_SUGGESTIONS_EXPERIMENT, variant, {
					node_type: context.nodeType,
					credential_type: context.credentialType,
				}),
			);
		}

		function trackClicked(
			nodeType: string,
			action: ModelSuggestionAction,
			suggestedNodeType?: string,
		) {
			const variant = experimentVariant.value;
			if (!variant) return;
			telemetry.track(
				TELEMETRY_EVENT.CREDENTIALS.USER_CLICKED_BYOK_MODEL_SUGGESTION,
				getExperimentTelemetryPayload(BYOK_MODEL_SUGGESTIONS_EXPERIMENT, variant, {
					node_type: nodeType,
					action,
					...(suggestedNodeType ? { suggested_node_type: suggestedNodeType } : {}),
				}),
			);
		}

		function dismiss(nodeType: string) {
			trackClicked(nodeType, 'dismiss');
			dismissedStorage.value = 'true';
		}

		watch(experimentVariant, () => {
			const contexts = [...pending.values()];
			pending.clear();
			contexts.forEach(trackExposure);
		});

		return {
			shouldShowSuggestion,
			trackExposure,
			trackClicked,
			dismiss,
		};
	},
);
