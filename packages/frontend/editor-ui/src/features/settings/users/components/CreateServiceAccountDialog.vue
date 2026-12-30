<script lang="ts" setup>
import { ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ROLE } from '@n8n/api-types';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nInput,
	N8nInputLabel,
	N8nSelect2,
	N8nText,
} from '@n8n/design-system';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import { createServiceAccount } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { SERVICE_ACCOUNT_ROUTE_PARAM } from '@/features/settings/users/users.constants';
import { useServiceAccountRoles } from '@/features/settings/users/composables/useServiceAccountRoles';

const open = defineModel<boolean>('open', { required: true });

const emit = defineEmits<{
	created: [];
}>();

const i18n = useI18n();
const router = useRouter();
const rootStore = useRootStore();
const { showToast, showError } = useToast();
const { roleOptions } = useServiceAccountRoles();

const name = ref('');
const description = ref('');
const role = ref<string>(ROLE.Member);
const submitting = ref(false);
/** Shown after a submit without a name. The form validates on submit, not by disabling it. */
const nameError = ref<string | null>(null);
const nameInput = ref<{ focus: () => void } | null>(null);

watch(open, (isOpen) => {
	if (!isOpen) return;
	name.value = '';
	description.value = '';
	role.value = ROLE.Member;
	nameError.value = null;
});

watch(name, () => {
	nameError.value = null;
});

/** Creates the account, then opens its page, where the admin generates a client secret. */
async function onSubmit() {
	if (submitting.value) return;
	if (!name.value.trim()) {
		nameError.value = i18n.baseText('settings.serviceAccounts.createDialog.name.required');
		nameInput.value?.focus();
		return;
	}
	submitting.value = true;
	try {
		const account = await createServiceAccount(rootStore.restApiContext, {
			name: name.value.trim(),
			description: description.value.trim() || undefined,
			role: role.value,
		});
		open.value = false;
		emit('created');
		showToast({
			type: 'success',
			title: i18n.baseText('settings.serviceAccounts.createDialog.created'),
			message: account.name,
		});
		// A new account needs a client secret first, so its page opens on that tab.
		await router.push({
			name: VIEWS.SERVICE_ACCOUNT_SETTINGS,
			params: { [SERVICE_ACCOUNT_ROUTE_PARAM]: account.id },
			query: { tab: 'secrets' },
		});
	} catch (error) {
		showError(error, i18n.baseText('settings.serviceAccounts.createDialog.error'));
	} finally {
		submitting.value = false;
	}
}
</script>

<template>
	<N8nDialog
		:open="open"
		size="medium"
		data-test-id="create-service-account-dialog"
		@update:open="open = $event"
	>
		<N8nDialogHeader>
			<N8nDialogTitle>
				{{ i18n.baseText('settings.serviceAccounts.createDialog.title') }}
			</N8nDialogTitle>
		</N8nDialogHeader>

		<N8nDialogBody :class="$style.body">
			<N8nText color="text-base">
				{{ i18n.baseText('settings.serviceAccounts.createDialog.setupHint') }}
			</N8nText>
			<form :class="$style.form" @submit.prevent="onSubmit">
				<N8nInputLabel
					:label="i18n.baseText('settings.serviceAccounts.createDialog.name.label')"
					input-name="service-account-name"
					required
				>
					<N8nInput
						id="service-account-name"
						ref="nameInput"
						v-model="name"
						:placeholder="i18n.baseText('settings.serviceAccounts.createDialog.name.placeholder')"
						:maxlength="128"
						:aria-invalid="nameError !== null"
						:aria-describedby="nameError ? 'service-account-name-error' : undefined"
						autofocus
						data-test-id="service-account-name-input"
					/>
					<N8nText
						v-if="nameError"
						id="service-account-name-error"
						step="xs"
						color="danger"
						tag="div"
						data-test-id="service-account-name-error"
					>
						{{ nameError }}
					</N8nText>
				</N8nInputLabel>
				<N8nInputLabel
					:label="i18n.baseText('settings.serviceAccounts.createDialog.description.label')"
					input-name="service-account-description"
				>
					<N8nInput
						id="service-account-description"
						v-model="description"
						type="textarea"
						:rows="2"
						:placeholder="
							i18n.baseText('settings.serviceAccounts.createDialog.description.placeholder')
						"
						:maxlength="512"
						data-test-id="service-account-description-input"
					/>
				</N8nInputLabel>
				<div :class="$style.field">
					<N8nInputLabel
						:label="i18n.baseText('settings.serviceAccounts.createDialog.role.label')"
						input-name="service-account-role"
					>
						<N8nSelect2
							v-model="role"
							:items="roleOptions"
							size="large"
							:aria-label="i18n.baseText('settings.serviceAccounts.createDialog.role.label')"
							data-test-id="service-account-role-select"
						/>
					</N8nInputLabel>
					<N8nText step="xs" color="text-light">
						{{ i18n.baseText('settings.serviceAccounts.createDialog.role.hint') }}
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
				:label="i18n.baseText('settings.serviceAccounts.createDialog.submit')"
				:loading="submitting"
				data-test-id="create-service-account-submit"
				@click="onSubmit"
			/>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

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
</style>
