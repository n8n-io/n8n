<script setup lang="ts">
import { EXECUTION_LIMIT_POLICY_NAME_MAX_LENGTH } from '@n8n/api-types';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nInput,
	N8nInputLabel,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { TELEMETRY_EVENT, type InferTelemetryProps } from '@n8n/telemetry';
import { computed, ref, useId, useTemplateRef, watch } from 'vue';

type SaveAction = InferTelemetryProps<
	typeof TELEMETRY_EVENT.EXECUTION_LIMITS.USER_SAW_EXECUTION_LIMIT_POLICY_ERROR
>['action'];

const props = defineProps<{
	title: string;
	description?: string;
	submitLabel: string;
	initialName: string;
	action: SaveAction;
	errorTitle: string;
	submit: (name: string) => Promise<void>;
}>();

const open = defineModel<boolean>('open', { required: true });

const i18n = useI18n();
const toast = useToast();
const telemetry = useTelemetry();
const nameErrorId = useId();
const nameInput = useTemplateRef<{ focus: () => void; select: () => void }>('nameInput');

const name = ref('');
const trimmedName = computed(() => name.value.trim());
const nameError = ref<string | null>(null);
const saving = ref(false);

watch(
	open,
	(isOpen) => {
		if (!isOpen) return;
		name.value = props.initialName.slice(0, EXECUTION_LIMIT_POLICY_NAME_MAX_LENGTH);
		nameError.value = null;
	},
	{ immediate: true },
);

watch(name, () => {
	nameError.value = null;
});

function onOpenAutoFocus(event: Event) {
	event.preventDefault();
	nameInput.value?.focus();
	nameInput.value?.select();
}

async function onSubmit() {
	if (saving.value || trimmedName.value === '') return;
	saving.value = true;
	try {
		await props.submit(trimmedName.value);
		open.value = false;
	} catch (error) {
		if (error instanceof ResponseError && error.httpStatusCode === 409) {
			nameError.value = i18n.baseText('executionLimits.policyName.nameTaken');
			telemetry.track(TELEMETRY_EVENT.EXECUTION_LIMITS.USER_SAW_EXECUTION_LIMIT_POLICY_ERROR, {
				error: 'name_taken',
				action: props.action,
			});
			return;
		}
		toast.showError(error, props.errorTitle);
	} finally {
		saving.value = false;
	}
}
</script>

<template>
	<N8nDialog
		:open="open"
		size="medium"
		data-test-id="limit-policy-name-dialog"
		@update:open="(value: boolean) => !saving && (open = value)"
		@open-auto-focus="onOpenAutoFocus"
	>
		<N8nDialogHeader>
			<N8nDialogTitle>{{ title }}</N8nDialogTitle>
			<N8nDialogDescription v-if="description">{{ description }}</N8nDialogDescription>
		</N8nDialogHeader>
		<N8nDialogBody :class="$style.form">
			<N8nInputLabel
				:label="i18n.baseText('generic.name')"
				size="small"
				input-name="limit-policy-name"
			>
				<N8nInput
					id="limit-policy-name"
					ref="nameInput"
					v-model="name"
					size="medium"
					:placeholder="i18n.baseText('executionLimits.policyName.placeholder')"
					:maxlength="EXECUTION_LIMIT_POLICY_NAME_MAX_LENGTH"
					:aria-invalid="nameError ? 'true' : undefined"
					:aria-describedby="nameError ? nameErrorId : undefined"
					data-test-id="limit-policy-name-input"
					@keydown.enter="onSubmit"
				/>
			</N8nInputLabel>
			<N8nText
				v-if="nameError"
				:id="nameErrorId"
				size="small"
				color="danger"
				:class="$style.helper"
				data-test-id="limit-policy-name-error"
			>
				{{ nameError }}
			</N8nText>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				variant="outline"
				:label="i18n.baseText('generic.cancel')"
				:disabled="saving"
				@click="open = false"
			/>
			<N8nButton
				variant="solid"
				:label="submitLabel"
				:disabled="trimmedName === ''"
				:loading="saving"
				data-test-id="limit-policy-name-submit"
				@click="onSubmit"
			/>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.form {
	display: flex;
	flex-direction: column;
	// With a footer, the dialog sets the body's bottom padding to the focus width. This token adds space.
	--n8n-dialog-body--padding-block-end: var(--spacing--md);
}

.helper {
	margin-top: var(--spacing--4xs);
}
</style>
