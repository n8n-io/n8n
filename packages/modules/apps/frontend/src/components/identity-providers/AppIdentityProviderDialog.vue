<script setup lang="ts">
import {
	CreateAppIdentityProviderDto,
	UpdateAppIdentityProviderDto,
	type AppIdentityProviderResponse,
} from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nInput,
	N8nInputLabel,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, watch } from 'vue';

import { createAppIdentityProvider, updateAppIdentityProvider } from '../../apps.api';

/** Without a provider, the dialog adds a new one. */
const props = defineProps<{ provider?: AppIdentityProviderResponse }>();

const emit = defineEmits<{ saved: [provider: AppIdentityProviderResponse] }>();

const open = defineModel<boolean>('open', { required: true });

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();

function emptyForm() {
	return {
		name: props.provider?.name ?? '',
		issuer: props.provider?.issuer ?? '',
		clientId: props.provider?.clientId ?? '',
		clientSecret: '',
	};
}

const form = ref(emptyForm());
const saving = ref(false);

/** A blank secret keeps the stored one, so the payload leaves it out. */
const payload = computed(() => {
	const { clientSecret, ...fields } = form.value;
	return { ...fields, ...(clientSecret && { clientSecret }) };
});

const valid = computed(() =>
	props.provider
		? UpdateAppIdentityProviderDto.safeParse(payload.value).success
		: CreateAppIdentityProviderDto.safeParse({ ...payload.value, type: 'oidc' }).success,
);

async function save() {
	if (!valid.value || saving.value) return;
	saving.value = true;
	try {
		const saved = props.provider
			? await updateAppIdentityProvider(rootStore.restApiContext, props.provider.id, payload.value)
			: await createAppIdentityProvider(rootStore.restApiContext, {
					...payload.value,
					type: 'oidc',
				});
		emit('saved', saved);
		open.value = false;
	} catch (error) {
		toast.showError(error, i18n.baseText('apps.identityProviders.dialog.saveError'));
	} finally {
		saving.value = false;
	}
}

watch(open, (isOpen) => isOpen && (form.value = emptyForm()), { immediate: true });
</script>

<template>
	<N8nDialog
		v-model:open="open"
		size="medium"
		:header="
			i18n.baseText(
				provider
					? 'apps.identityProviders.dialog.editTitle'
					: 'apps.identityProviders.dialog.addTitle',
			)
		"
		data-test-id="app-identity-provider-dialog"
	>
		<N8nDialogBody :class="$style.body">
			<N8nInputLabel
				:label="i18n.baseText('apps.identityProviders.dialog.name')"
				:tooltip-text="i18n.baseText('apps.identityProviders.dialog.nameHint')"
				input-name="app-identity-provider-name"
				required
				size="small"
				color="text-dark"
			>
				<N8nInput
					id="app-identity-provider-name"
					v-model="form.name"
					placeholder="Google"
					:maxlength="64"
					:disabled="saving"
					data-test-id="app-identity-provider-name"
				/>
			</N8nInputLabel>
			<N8nInputLabel
				:label="i18n.baseText('apps.identityProviders.dialog.issuer')"
				:tooltip-text="i18n.baseText('apps.identityProviders.dialog.issuerHint')"
				input-name="app-identity-provider-issuer"
				required
				size="small"
				color="text-dark"
			>
				<N8nInput
					id="app-identity-provider-issuer"
					v-model="form.issuer"
					placeholder="https://accounts.google.com"
					:disabled="saving"
					data-test-id="app-identity-provider-issuer"
				/>
			</N8nInputLabel>
			<N8nInputLabel
				:label="i18n.baseText('apps.identityProviders.dialog.clientId')"
				input-name="app-identity-provider-client-id"
				required
				size="small"
				color="text-dark"
			>
				<N8nInput
					id="app-identity-provider-client-id"
					v-model="form.clientId"
					:disabled="saving"
					data-test-id="app-identity-provider-client-id"
				/>
			</N8nInputLabel>
			<N8nInputLabel
				:label="i18n.baseText('apps.identityProviders.dialog.clientSecret')"
				:tooltip-text="i18n.baseText('apps.identityProviders.dialog.clientSecretHint')"
				input-name="app-identity-provider-client-secret"
				size="small"
				color="text-dark"
			>
				<N8nInput
					id="app-identity-provider-client-secret"
					v-model="form.clientSecret"
					type="password"
					autocomplete="off"
					:placeholder="
						provider?.hasClientSecret
							? i18n.baseText('apps.identityProviders.dialog.clientSecretSaved')
							: ''
					"
					:disabled="saving"
					data-test-id="app-identity-provider-client-secret"
				/>
			</N8nInputLabel>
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
				:label="i18n.baseText('apps.identityProviders.dialog.save')"
				:loading="saving"
				:disabled="!valid"
				data-test-id="app-identity-provider-save"
				@click="save"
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
</style>
