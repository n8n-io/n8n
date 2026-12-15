<script setup lang="ts" generic="T extends LimitDraft">
import { N8nSettingsRowGroup, N8nSettingsSaveBar, N8nSettingsSection } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import isEqual from 'lodash/isEqual';
import { computed, ref, shallowRef, watch } from 'vue';

import LimitFields, { type LimitDraft } from './LimitFields.vue';

const props = withDefaults(
	defineProps<{
		value: T;
		submit: (draft: T) => Promise<void>;
		errors?: Partial<Record<keyof T, string>>;
	}>(),
	{ errors: () => ({}) },
);

defineSlots<{
	fields?: (props: {
		draft: Readonly<T>;
		update: (patch: Partial<T>) => void;
		errors: Partial<Record<keyof T, string>>;
		disabled: boolean;
	}) => unknown;
}>();

const i18n = useI18n();

const draft = shallowRef<T>(props.value);
const isSaving = ref(false);
const hasUnsavedChanges = computed(() => !isEqual(draft.value, props.value));

watch(
	() => props.value,
	(value, previousValue) => {
		if (isEqual(draft.value, previousValue)) {
			draft.value = value;
		}
	},
);

function update(patch: Partial<T> | LimitDraft) {
	draft.value = { ...draft.value, ...patch };
}

function discard() {
	draft.value = props.value;
}

async function save() {
	isSaving.value = true;
	try {
		await props.submit(draft.value);
	} catch {
	} finally {
		isSaving.value = false;
	}
}
</script>

<template>
	<div>
		<N8nSettingsSection :title="i18n.baseText('executionLimits.limitPolicyForm.section')">
			<N8nSettingsRowGroup>
				<slot name="fields" :draft="draft" :update="update" :errors="errors" :disabled="isSaving">
					<LimitFields
						:model-value="draft"
						:errors="errors"
						:disabled="isSaving"
						@update:model-value="update"
					/>
				</slot>
			</N8nSettingsRowGroup>
		</N8nSettingsSection>
		<N8nSettingsSaveBar
			:class="$style.saveBar"
			:visible="hasUnsavedChanges"
			:saving="isSaving"
			:message="i18n.baseText('executionLimits.limitPolicyForm.unsavedChanges')"
			:save-label="i18n.baseText('executionLimits.limitPolicyForm.save')"
			:discard-label="i18n.baseText('executionLimits.limitPolicyForm.discard')"
			floating
			@save="save"
			@discard="discard"
		/>
	</div>
</template>

<style lang="scss" module>
.saveBar {
	margin-block-start: var(--spacing--xl);
}
</style>
