import type { GatewayCreditsBackupUnavailableReason } from '@n8n/api-types';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { STORES } from '@n8n/stores';
import { useRootStore } from '@n8n/stores/useRootStore';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

import { GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT } from '@/app/constants/experiments';
import { useGatewayCreditsAdoptionNudgesStore } from '@/experiments/gatewayCreditsAdoptionNudges/stores/gatewayCreditsAdoptionNudges.store';
import { getExperimentTelemetryPayload } from '@/experiments/utils';
import { getGatewayCreditsBackupAvailability } from '@/features/credentials/credentials.api';

export interface BackupContext {
	nodeType: string;
	credentialType: string;
}

/** `updatedAt` is part of the key, so an edited credential is checked again. */
type CredentialVersion = { id: string; updatedAt: string };
const toKey = ({ id, updatedAt }: CredentialVersion) => `${id}:${updatedAt}`;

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
		const rootStore = useRootStore();

		/** `undefined` means that the server did not answer yet. */
		const unavailableReasons = ref<
			Record<string, GatewayCreditsBackupUnavailableReason | null | undefined>
		>({});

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

		/** Asks the server, because the editor does not have the URL and headers of the credential. */
		async function checkAvailability(credential: CredentialVersion) {
			const key = toKey(credential);
			if (key in unavailableReasons.value) return;
			unavailableReasons.value[key] = undefined;
			try {
				const { unavailableReason } = await getGatewayCreditsBackupAvailability(
					rootStore.restApiContext,
					credential.id,
				);
				unavailableReasons.value[key] = unavailableReason;
			} catch {
				// Keep the option usable. The server checks again when the workflow runs.
				delete unavailableReasons.value[key];
			}
		}

		function getUnavailableReason(credential: CredentialVersion) {
			return unavailableReasons.value[toKey(credential)] ?? null;
		}

		/** Whether the server confirmed that the credential has no custom URL. */
		function usesDefaultUrl(credential: CredentialVersion) {
			const reason = unavailableReasons.value[toKey(credential)];
			return reason !== undefined && reason !== 'customUrl';
		}

		return {
			shouldShowBackupOption,
			usesDefaultUrl,
			checkAvailability,
			getUnavailableReason,
			trackExposure,
			trackToggled,
		};
	},
);
