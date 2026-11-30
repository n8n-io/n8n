<script setup lang="ts">
import {
	appAuthInputSchema,
	type AppAuthProvider,
	type AppResponse,
	type UpdateAppDto,
} from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nCopyInput,
	N8nHeading,
	N8nInput,
	N8nOption,
	N8nSelect,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nText,
	useMessage,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, watch } from 'vue';

import { updateApp } from '../../apps.api';
import { getAppPermissions } from '../../apps.permissions';

const PROVIDERS: AppAuthProvider[] = ['n8n', 'oidc'];

const props = defineProps<{ app: AppResponse }>();

const emit = defineEmits<{ updated: [app: AppResponse] }>();

const i18n = useI18n();
const toast = useToast();
const message = useMessage();
const rootStore = useRootStore();

function formFrom(app: AppResponse) {
	const auth = app.auth.provider === 'oidc' ? app.auth : undefined;
	return {
		provider: app.auth.provider,
		issuer: auth?.issuer ?? '',
		clientId: auth?.clientId ?? '',
		clientSecret: '',
		displayName: auth?.displayName ?? '',
		allowedEmailDomains: auth?.allowedEmailDomains.join(', ') ?? '',
	};
}

const form = ref(formFrom(props.app));
const saving = ref(false);

const canUpdate = computed(() => getAppPermissions(props.app.projectId).canUpdate);
const hasClientSecret = computed(
	() => props.app.auth.provider === 'oidc' && props.app.auth.hasClientSecret,
);

const payload = computed((): NonNullable<UpdateAppDto['auth']> => {
	const value = form.value;
	if (value.provider === 'n8n') return { provider: 'n8n' };
	return {
		provider: 'oidc',
		issuer: value.issuer.trim(),
		clientId: value.clientId.trim(),
		...(value.clientSecret && { clientSecret: value.clientSecret }),
		...(value.displayName.trim() && { displayName: value.displayName.trim() }),
		allowedEmailDomains: value.allowedEmailDomains
			.split(',')
			.map((domain) => domain.trim())
			.filter(Boolean),
	};
});

const valid = computed(() => appAuthInputSchema.safeParse(payload.value).success);
const changed = computed(() => JSON.stringify(form.value) !== JSON.stringify(formFrom(props.app)));

async function confirmChange() {
	if (!props.app.publishedUrl) return true;
	const answer = await message.confirm(
		i18n.baseText('apps.configure.signIn.confirm.message'),
		i18n.baseText('apps.configure.signIn.confirm.title'),
		{
			confirmButtonText: i18n.baseText('apps.configure.signIn.confirm.confirm'),
			cancelButtonText: i18n.baseText('generic.cancel'),
			type: 'warning',
		},
	);
	return answer === 'confirm';
}

async function save() {
	if (!valid.value || saving.value || !(await confirmChange())) return;
	saving.value = true;
	try {
		emit(
			'updated',
			await updateApp(rootStore.restApiContext, props.app.projectId, props.app.id, {
				auth: payload.value,
			}),
		);
	} catch (error) {
		toast.showError(error, i18n.baseText('apps.configure.signIn.saveError'));
	} finally {
		saving.value = false;
	}
}

watch(
	() => props.app.auth,
	() => (form.value = formFrom(props.app)),
);
</script>

<template>
	<N8nSettingsRowGroup data-test-id="app-configure-sign-in">
		<div :class="$style.cardHeader">
			<N8nHeading tag="h2" size="medium" color="text-dark">
				{{ i18n.baseText('apps.configure.signIn.title') }}
			</N8nHeading>
			<N8nText size="small" color="text-light">
				{{ i18n.baseText('apps.configure.signIn.description') }}
			</N8nText>
		</div>
		<N8nSettingsRow :title="i18n.baseText('apps.configure.signIn.provider')" layout="vertical">
			<template #action>
				<N8nSelect
					v-model="form.provider"
					:disabled="!canUpdate || saving"
					data-test-id="app-sign-in-provider"
				>
					<N8nOption
						v-for="provider in PROVIDERS"
						:key="provider"
						:value="provider"
						:label="i18n.baseText(`apps.configure.signIn.provider.${provider}`)"
						:data-test-id="`app-sign-in-provider-${provider}`"
					/>
				</N8nSelect>
			</template>
		</N8nSettingsRow>
		<template v-if="form.provider === 'oidc'">
			<N8nSettingsRow
				:title="i18n.baseText('apps.configure.signIn.redirectUrl')"
				:description="i18n.baseText('apps.configure.signIn.redirectUrlDescription')"
				layout="vertical"
			>
				<template #action>
					<N8nCopyInput
						v-if="app.signInRedirectUrl"
						:value="app.signInRedirectUrl"
						:label="i18n.baseText('apps.configure.signIn.redirectUrl')"
						size="medium"
						data-test-id="app-sign-in-redirect-url"
					/>
				</template>
			</N8nSettingsRow>
			<N8nSettingsRow
				:title="i18n.baseText('apps.configure.signIn.issuer')"
				:description="i18n.baseText('apps.configure.signIn.issuerDescription')"
				layout="vertical"
			>
				<template #action>
					<N8nInput
						v-model="form.issuer"
						placeholder="https://accounts.google.com"
						:disabled="!canUpdate || saving"
						data-test-id="app-sign-in-issuer"
					/>
				</template>
			</N8nSettingsRow>
			<N8nSettingsRow :title="i18n.baseText('apps.configure.signIn.clientId')" layout="vertical">
				<template #action>
					<N8nInput
						v-model="form.clientId"
						:disabled="!canUpdate || saving"
						data-test-id="app-sign-in-client-id"
					/>
				</template>
			</N8nSettingsRow>
			<N8nSettingsRow
				:title="i18n.baseText('apps.configure.signIn.clientSecret')"
				layout="vertical"
			>
				<template #action>
					<N8nInput
						v-model="form.clientSecret"
						type="password"
						autocomplete="off"
						:placeholder="
							hasClientSecret ? i18n.baseText('apps.configure.signIn.clientSecretSaved') : ''
						"
						:disabled="!canUpdate || saving"
						data-test-id="app-sign-in-client-secret"
					/>
				</template>
			</N8nSettingsRow>
			<N8nSettingsRow
				:title="i18n.baseText('apps.configure.signIn.displayName')"
				:description="i18n.baseText('apps.configure.signIn.displayNameDescription')"
				layout="vertical"
			>
				<template #action>
					<N8nInput
						v-model="form.displayName"
						placeholder="Google"
						:maxlength="64"
						:disabled="!canUpdate || saving"
						data-test-id="app-sign-in-display-name"
					/>
				</template>
			</N8nSettingsRow>
			<N8nSettingsRow
				:title="i18n.baseText('apps.configure.signIn.domains')"
				:description="i18n.baseText('apps.configure.signIn.domainsDescription')"
				layout="vertical"
			>
				<template #action>
					<N8nInput
						v-model="form.allowedEmailDomains"
						placeholder="example.com, example.org"
						:disabled="!canUpdate || saving"
						data-test-id="app-sign-in-domains"
					/>
				</template>
			</N8nSettingsRow>
		</template>
		<div :class="$style.footer">
			<N8nButton
				:disabled="!canUpdate || !changed || !valid"
				:loading="saving"
				data-test-id="app-sign-in-save"
				@click="save"
			>
				{{ i18n.baseText('apps.configure.signIn.save') }}
			</N8nButton>
		</div>
	</N8nSettingsRowGroup>
</template>

<style lang="scss" module>
.cardHeader {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	padding: var(--spacing--sm) var(--spacing--sm) 0;
}

.footer {
	display: flex;
	justify-content: flex-end;
	padding: var(--spacing--sm);
}
</style>
