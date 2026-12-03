import { computed, type Ref } from 'vue';

export type RedactionControlsOptions = {
	isLicensed: Ref<boolean>;
	isReadOnly: Ref<boolean>;
	isProductionLocked: Ref<boolean>;
	isManualLocked: Ref<boolean>;
	isCallerLocked: Ref<boolean>;
	hasDynamicCredentials: Ref<boolean>;
	isManualDisabledByProduction: Ref<boolean>;
};

/** One value per control drives both its `disabled` prop and the dim look of its row. */
export function useRedactionControls(options: RedactionControlsOptions) {
	const isRedactionReadOnly = computed(() => !options.isLicensed.value || options.isReadOnly.value);

	const isProductionRedactionDisabled = computed(
		() =>
			isRedactionReadOnly.value ||
			options.isProductionLocked.value ||
			options.hasDynamicCredentials.value,
	);

	const isManualRedactionDisabled = computed(
		() =>
			isRedactionReadOnly.value ||
			options.isManualLocked.value ||
			options.isManualDisabledByProduction.value,
	);

	const isCallerRedactionDisabled = computed(
		() => isRedactionReadOnly.value || options.isCallerLocked.value,
	);

	return { isProductionRedactionDisabled, isManualRedactionDisabled, isCallerRedactionDisabled };
}
