// Experiment cleanup (P-GROX-1969 trigger picker schedule first)
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { STORES } from '@n8n/stores';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { defineStore } from 'pinia';
import { computed } from 'vue';

import { TRIGGER_PICKER_SCHEDULE_FIRST_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { getExperimentTelemetryPayload } from '@/experiments/utils';

type TriggerPickerScheduleFirstVariant =
	| typeof TRIGGER_PICKER_SCHEDULE_FIRST_EXPERIMENT.control
	| typeof TRIGGER_PICKER_SCHEDULE_FIRST_EXPERIMENT.variant;

export const useTriggerPickerScheduleFirstStore = defineStore(
	STORES.EXPERIMENT_TRIGGER_PICKER_SCHEDULE_FIRST,
	() => {
		const posthogStore = usePostHog();
		const telemetry = useTelemetry();

		const currentVariant = computed<TriggerPickerScheduleFirstVariant | null>(() => {
			const variant = posthogStore.getVariant(TRIGGER_PICKER_SCHEDULE_FIRST_EXPERIMENT.name);
			return variant === TRIGGER_PICKER_SCHEDULE_FIRST_EXPERIMENT.control ||
				variant === TRIGGER_PICKER_SCHEDULE_FIRST_EXPERIMENT.variant
				? variant
				: null;
		});
		const isTreatment = computed(
			() => currentVariant.value === TRIGGER_PICKER_SCHEDULE_FIRST_EXPERIMENT.variant,
		);

		let hasTrackedExposure = false;

		/**
		 * Exposure in both arms, the first time the trigger list is shown in a page load. Call it
		 * where the list is shown, not where the view is built: the node creator also builds the
		 * view to check that "Add another trigger" leads somewhere.
		 */
		function trackExposed() {
			const variant = currentVariant.value;
			if (!variant || hasTrackedExposure) return;
			hasTrackedExposure = true;
			telemetry.track(
				TELEMETRY_EVENT.WORKFLOW.TRIGGER_PICKER_SCHEDULE_FIRST_EXPOSED,
				getExperimentTelemetryPayload(TRIGGER_PICKER_SCHEDULE_FIRST_EXPERIMENT, variant),
			);
		}

		return {
			currentVariant,
			isTreatment,
			trackExposed,
		};
	},
);
// EOF Experiment cleanup
