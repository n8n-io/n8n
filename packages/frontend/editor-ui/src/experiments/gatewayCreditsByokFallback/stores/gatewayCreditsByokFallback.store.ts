import { useTelemetry } from '@n8n/composables/useTelemetry';
import { STORES } from '@n8n/stores';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { defineStore } from 'pinia';
import { computed, watch } from 'vue';

import { GATEWAY_CREDITS_BYOK_FALLBACK_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { getExperimentTelemetryPayload } from '@/experiments/utils';

type ExperimentVariant =
	| typeof GATEWAY_CREDITS_BYOK_FALLBACK_EXPERIMENT.control
	| typeof GATEWAY_CREDITS_BYOK_FALLBACK_EXPERIMENT.variant;

export interface BackupContext {
	nodeType: string;
	credentialType: string;
}

const contextKey = ({ nodeType, credentialType }: BackupContext) => `${nodeType}:${credentialType}`;

/**
 * BYOK backup experiment: on nodes that Gateway credits support, a user's own
 * credential gets a "Use Gateway credits as backup" option, which is on by default.
 */
export const useGatewayCreditsByokFallbackStore = defineStore(
	STORES.EXPERIMENT_GATEWAY_CREDITS_BYOK_FALLBACK,
	() => {
		const posthogStore = usePostHog();
		const telemetry = useTelemetry();

		// One exposure per node type and credential type per page load is enough.
		const exposed = new Set<string>();
		// Contexts that applied before PostHog returned the variant.
		const pending = new Map<string, BackupContext>();

		const experimentVariant = computed<ExperimentVariant | null>(() => {
			const variant = posthogStore.getVariant(GATEWAY_CREDITS_BYOK_FALLBACK_EXPERIMENT.name);
			return variant === GATEWAY_CREDITS_BYOK_FALLBACK_EXPERIMENT.control ||
				variant === GATEWAY_CREDITS_BYOK_FALLBACK_EXPERIMENT.variant
				? variant
				: null;
		});

		const shouldShowBackupOption = computed(
			() => experimentVariant.value === GATEWAY_CREDITS_BYOK_FALLBACK_EXPERIMENT.variant,
		);

		/**
		 * Call when the backup option applies, before the variant decides whether to
		 * show it, so that the control group is counted too.
		 */
		function trackExposure(context: BackupContext) {
			const key = contextKey(context);
			if (exposed.has(key)) return;
			const variant = experimentVariant.value;
			if (!variant) {
				pending.set(key, context);
				return;
			}

			exposed.add(key);
			telemetry.track(
				TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_BACKUP_EXPOSED,
				getExperimentTelemetryPayload(GATEWAY_CREDITS_BYOK_FALLBACK_EXPERIMENT, variant, {
					node_type: context.nodeType,
					credential_type: context.credentialType,
				}),
			);
		}

		function trackToggled(context: BackupContext, enabled: boolean) {
			const variant = experimentVariant.value;
			if (!variant) return;
			telemetry.track(
				TELEMETRY_EVENT.CREDENTIALS.USER_TOGGLED_GATEWAY_CREDITS_BACKUP,
				getExperimentTelemetryPayload(GATEWAY_CREDITS_BYOK_FALLBACK_EXPERIMENT, variant, {
					node_type: context.nodeType,
					credential_type: context.credentialType,
					enabled,
				}),
			);
		}

		watch(experimentVariant, () => {
			const contexts = [...pending.values()];
			pending.clear();
			contexts.forEach(trackExposure);
		});

		return {
			shouldShowBackupOption,
			trackExposure,
			trackToggled,
		};
	},
);
