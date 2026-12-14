import { useTelemetry } from '@n8n/composables/useTelemetry';
import { STORES } from '@n8n/stores';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { defineStore } from 'pinia';
import { computed } from 'vue';

import { GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT } from '@/app/constants/experiments';
import { useGatewayCreditsAdoptionNudgesStore } from '@/experiments/gatewayCreditsAdoptionNudges/stores/gatewayCreditsAdoptionNudges.store';
import { getExperimentTelemetryPayload } from '@/experiments/utils';

export interface BackupContext {
	nodeType: string;
	credentialType: string;
}

/**
 * BYOK backup, part of the Gateway credits adoption experiment: on nodes that
 * Gateway credits support, a user's own credential gets a "Use Gateway credits
 * as backup" option, which is on by default.
 */
export const useGatewayCreditsByokFallbackStore = defineStore(
	STORES.EXPERIMENT_GATEWAY_CREDITS_BYOK_FALLBACK,
	() => {
		const adoptionNudgesStore = useGatewayCreditsAdoptionNudgesStore();
		const telemetry = useTelemetry();

		const shouldShowBackupOption = computed(() => adoptionNudgesStore.shouldShowNudges);

		/**
		 * Call when the backup option applies, before the variant decides whether to
		 * show it, so that the control group is counted too.
		 */
		function trackExposure() {
			adoptionNudgesStore.trackExposure('node_credential_backup');
		}

		function trackToggled(context: BackupContext, enabled: boolean) {
			if (!adoptionNudgesStore.isInExperiment) return;
			telemetry.track(
				TELEMETRY_EVENT.CREDENTIALS.USER_TOGGLED_GATEWAY_CREDITS_BACKUP,
				getExperimentTelemetryPayload(
					GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT,
					adoptionNudgesStore.shouldShowNudges
						? GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT.variant
						: GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT.control,
					{
						node_type: context.nodeType,
						credential_type: context.credentialType,
						enabled,
					},
				),
			);
		}

		return {
			shouldShowBackupOption,
			trackExposure,
			trackToggled,
		};
	},
);
