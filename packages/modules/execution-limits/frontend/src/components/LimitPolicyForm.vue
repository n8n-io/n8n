<script setup lang="ts" generic="T extends LimitDraft">
import { N8nSettingsRowGroup, N8nSettingsSaveBar, N8nSettingsSection } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import isEqual from 'lodash/isEqual';
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue';

import type { WholeNumberAdjustment } from '../utils/wholeNumber';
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
const adjustment = ref<WholeNumberAdjustment>();
const isSaving = ref(false);
const rejectedDraft = shallowRef<T>();

function isSameLimit(limit: T, other: T) {
	const hasNoLimit = limit.maxExecutions === null && other.maxExecutions === null;
	return isEqual(hasNoLimit ? { ...limit, periodUnit: other.periodUnit } : limit, other);
}

const isReviewing = computed(() => adjustment.value !== undefined);
const hasUnsavedChanges = computed(
	() => hasPendingEdit.value || isReviewing.value || !isSameLimit(draft.value, props.value),
);

const hasInvalidLimit = computed(() => Number.isNaN(draft.value.maxExecutions));
const fieldErrors = computed<Partial<Record<keyof T, string>>>(() => {
	const serverErrors =
		rejectedDraft.value && isSameLimit(draft.value, rejectedDraft.value) ? props.errors : {};
	if (hasPendingEdit.value || !hasInvalidLimit.value) return serverErrors;
	return {
		...serverErrors,
		maxExecutions: i18n.baseText('executionLimits.limitFields.hardLimit.invalid'),
	};
});

watch(
	() => props.value,
	(value, previousValue) => {
		if (isSameLimit(draft.value, previousValue) || isSameLimit(draft.value, value)) {
			adjustment.value = undefined;
			draft.value = value;
		}
	},
);

function update(patch: Partial<T> | LimitDraft) {
	draft.value = { ...draft.value, ...patch };
}

function discard() {
	adjustment.value = undefined;
	draft.value = props.value;
}

async function save() {
	fields.value?.commit();
	if (hasInvalidLimit.value) {
		fields.value?.focus();
		return;
	}
	if (isSameLimit(draft.value, props.value)) {
		adjustment.value = undefined;
		return;
	}
	isSaving.value = true;
	try {
		await props.submit(draft.value);
	} catch {
	} finally {
		isSaving.value = false;
	}
	if (Object.keys(props.errors).length === 0) return;
	rejectedDraft.value = draft.value;
	await nextTick();
	fields.value?.focus();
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
						v-model:adjustment="adjustment"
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
			:message="
				i18n.baseText(
					isReviewing
						? 'executionLimits.limitPolicyForm.review'
						: 'executionLimits.limitPolicyForm.unsavedChanges',
				)
			"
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
