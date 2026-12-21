<script lang="ts" setup>
import { computed, ref, watch } from 'vue';
import type { ServiceAccountCredentialCreatedResponse } from '@n8n/api-types';
import {
	N8nButton,
	N8nCallout,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nInput,
	N8nInputLabel,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import { createServiceAccountCredential } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';

const open = defineModel<boolean>('open', { required: true });

const props = defineProps<{
	serviceAccountId: string;
	/** A disabled account can get a secret, but cannot sign in until an admin enables it. */
	disabled: boolean;
}>();

const emit = defineEmits<{
	generated: [response: ServiceAccountCredentialCreatedResponse];
}>();

const i18n = useI18n();
const rootStore = useRootStore();
const { showError } = useToast();

const name = ref('');
/** The value of the date-time input: a local date and time, or empty for no expiration. */
const expiry = ref('');
const submitting = ref(false);
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

const expiryDate = computed(() => (expiry.value ? new Date(expiry.value) : null));
/**
 * The time of the last check. `Date.now()` is not reactive, so the submit sets it again:
 * a time that was in the future when the admin chose it can be in the past at submit.
 */
const now = ref(Date.now());
const expiryInPast = computed(
	() => expiryDate.value !== null && expiryDate.value.getTime() <= now.value,
);
/** Shown after a submit without a name. The form validates on submit, not by disabling it. */
const nameError = ref<string | null>(null);
const nameInput = ref<{ focus: () => void } | null>(null);
const expiryInput = ref<HTMLInputElement | null>(null);
/**
 * A date without a time leaves the native input with an empty value. Without this check, the
 * secret would get no expiry, so it would never expire although the admin meant it to.
 */
const expiryIncomplete = ref(false);
const expiryInvalid = computed(() => expiryInPast.value || expiryIncomplete.value);

watch(open, (isOpen) => {
	if (!isOpen) return;
	name.value = '';
	expiry.value = '';
	nameError.value = null;
	expiryIncomplete.value = false;
});

watch(name, () => {
	nameError.value = null;
});

watch(expiry, () => {
	now.value = Date.now();
});

async function onSubmit() {
	if (submitting.value) return;
	if (!name.value.trim()) {
		nameError.value = i18n.baseText('settings.serviceAccounts.generateDialog.name.required');
		nameInput.value?.focus();
		return;
	}
	now.value = Date.now();
	expiryIncomplete.value = expiryInput.value?.validity.badInput ?? false;
	if (expiryInvalid.value) {
		expiryInput.value?.focus();
		return;
	}
	submitting.value = true;
	try {
		const response = await createServiceAccountCredential(
			rootStore.restApiContext,
			props.serviceAccountId,
			{
				name: name.value.trim(),
				...(expiryDate.value && { expiresAt: expiryDate.value.toISOString() }),
			},
		);
		open.value = false;
		emit('generated', response);
	} catch (error) {
		showError(error, i18n.baseText('settings.serviceAccounts.generateDialog.error'));
	} finally {
		submitting.value = false;
	}
}
</script>

<template>
	<N8nDialog
		:open="open"
		size="medium"
		data-test-id="generate-client-secret-dialog"
		@update:open="open = $event"
	>
		<N8nDialogHeader>
			<N8nDialogTitle>
				{{ i18n.baseText('settings.serviceAccounts.generateDialog.title') }}
			</N8nDialogTitle>
		</N8nDialogHeader>
		<N8nDialogBody>
			<!-- The submit button is in the footer, outside the form, so it names the form. Without a
				submit button, Enter does not submit a form that has two text fields. -->
			<form id="generate-client-secret-form" :class="$style.form" @submit.prevent="onSubmit">
				<N8nCallout v-if="props.disabled" theme="info">
					{{ i18n.baseText('settings.serviceAccounts.generateDialog.disabledNotice') }}
				</N8nCallout>
				<N8nInputLabel
					:label="i18n.baseText('settings.serviceAccounts.generateDialog.name.label')"
					input-name="client-secret-name"
					required
				>
					<N8nInput
						id="client-secret-name"
						ref="nameInput"
						v-model="name"
						:placeholder="i18n.baseText('settings.serviceAccounts.generateDialog.name.placeholder')"
						:maxlength="128"
						:aria-invalid="nameError !== null"
						:aria-describedby="nameError ? 'client-secret-name-error' : undefined"
						autofocus
						data-test-id="client-secret-name"
					/>
					<N8nText
						v-if="nameError"
						id="client-secret-name-error"
						step="xs"
						color="danger"
						tag="div"
						data-test-id="client-secret-name-error"
					>
						{{ nameError }}
					</N8nText>
				</N8nInputLabel>
				<div :class="$style.field">
					<N8nInputLabel
						:label="i18n.baseText('settings.serviceAccounts.generateDialog.expiry.label')"
						input-name="client-secret-expiry"
					>
						<!-- The design system has no date-time input, so this is the native one. -->
						<input
							id="client-secret-expiry"
							ref="expiryInput"
							v-model="expiry"
							type="datetime-local"
							:class="$style.expiry"
							:aria-invalid="expiryInvalid"
							aria-describedby="client-secret-expiry-hint"
							data-test-id="client-secret-expiry"
							@input="expiryIncomplete = false"
						/>
					</N8nInputLabel>
					<N8nText
						id="client-secret-expiry-hint"
						step="xs"
						:color="expiryInvalid ? 'danger' : 'text-light'"
						aria-live="polite"
					>
						{{
							expiryIncomplete
								? i18n.baseText('settings.serviceAccounts.generateDialog.expiry.incomplete')
								: expiryInPast
									? i18n.baseText('settings.serviceAccounts.generateDialog.expiry.past')
									: i18n.baseText('settings.serviceAccounts.generateDialog.expiry.hint', {
											interpolate: { timeZone },
										})
						}}
					</N8nText>
				</div>
			</form>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				variant="ghost"
				:label="i18n.baseText('settings.serviceAccounts.createDialog.cancel')"
				@click="open = false"
			/>
			<N8nButton
				:label="i18n.baseText('settings.serviceAccounts.generateDialog.submit')"
				:loading="submitting"
				type="submit"
				form="generate-client-secret-form"
				data-test-id="generate-client-secret-submit"
			/>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
@use '@/app/css/variables' as *;

.form {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.field {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.expiry {
	width: 100%;
	padding: var(--spacing--2xs) var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius);
	background: var(--color--background--light-3);
	color: var(--color--text--shade-1);
	font-family: inherit;
	font-size: var(--font-size--sm);

	// A smaller font makes Safari on mobile zoom in when the field gets focus.
	@media (max-width: $breakpoint-sm) {
		font-size: var(--font-size--md);
	}
}
</style>
