<script setup lang="ts" generic="T extends LimitDraft">
import {
	EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING,
	executionLimitMaxExecutionsSchema,
} from '@n8n/api-types';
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
const invalidHardLimitMessage = i18n.baseText('executionLimits.limitFields.hardLimit.invalid');
const tooBigHardLimitMessage = i18n.baseText('executionLimits.limitFields.hardLimit.tooBig', {
	interpolate: {
		max: new Intl.NumberFormat(i18n.locale).format(EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING),
	},
});
const hardLimitError = computed(() => {
	const result = executionLimitMaxExecutionsSchema.nullable().safeParse(draft.value.maxExecutions);
	if (result.success) return undefined;
	return result.error.issues.some((issue) => issue.code === 'too_big')
		? tooBigHardLimitMessage
		: invalidHardLimitMessage;
});
const fieldErrors = computed<Partial<Record<keyof T, string>>>(() =>
	hardLimitError.value ? { ...props.errors, maxExecutions: hardLimitError.value } : props.errors,
);
const hasUnsavedChanges = computed(
	() => hasPendingEdit.value || !isEqual(draft.value, props.value),
);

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
	fields.value?.commit();
	if (hardLimitError.value) {
		fields.value?.focus();
		return;
	}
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
					:errors="fieldErrors"
					:disabled="disabled || isSaving"
				>
					<LimitFields
						ref="fields"
						v-model:pending-edit="hasPendingEdit"
						:model-value="draft"
						:errors="fieldErrors"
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
