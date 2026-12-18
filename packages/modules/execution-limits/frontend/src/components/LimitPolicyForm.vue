<script setup lang="ts" generic="T extends LimitDraft">
import { N8nSettingsRowGroup, N8nSettingsSaveBar, N8nSettingsSection } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import isEqual from 'lodash/isEqual';
import { computed, ref, shallowRef, useTemplateRef, watch } from 'vue';

import LimitFields, { type LimitDraft } from './LimitFields.vue';

const props = withDefaults(
	defineProps<{
		value: T;
		submit: (draft: T) => Promise<void>;
		errors?: Partial<Record<keyof T, string>>;
		disabled?: boolean;
	}>(),
	{ errors: () => ({}), disabled: false },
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

const fields = useTemplateRef('fields');
const draft = shallowRef<T>(props.value);
const hasPendingEdit = ref(false);
const isSaving = ref(false);
function isSameLimit(limit: T, other: T) {
	const hasNoLimit = limit.maxExecutions === null && other.maxExecutions === null;
	return isEqual(hasNoLimit ? { ...limit, periodUnit: other.periodUnit } : limit, other);
}

const hasUnsavedChanges = computed(
	() => hasPendingEdit.value || !isSameLimit(draft.value, props.value),
);

watch(
	() => props.value,
	(value, previousValue) => {
		if (isSameLimit(draft.value, previousValue) || isSameLimit(draft.value, value)) {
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
	fields.value?.commit();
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
				<slot
					name="fields"
					:draft="draft"
					:update="update"
					:errors="errors"
					:disabled="disabled || isSaving"
				>
					<LimitFields
						ref="fields"
						v-model:pending-edit="hasPendingEdit"
						:model-value="draft"
						:errors="errors"
						:disabled="disabled || isSaving"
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
