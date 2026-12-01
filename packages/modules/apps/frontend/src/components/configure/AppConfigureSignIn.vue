<script setup lang="ts">
import {
	appAuthInputSchema,
	type AppIdentityProviderSummary,
	type AppResponse,
	type UpdateAppDto,
} from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nHeading,
	N8nIcon,
	N8nInput,
	N8nOption,
	N8nSelect,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nSwitch,
	N8nText,
	useMessage,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useUsersStore } from '@n8n/stores/users.store';
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

import { listProjectAppIdentityProviders, updateApp } from '../../apps.api';
import { APP_IDENTITY_PROVIDERS_SETTINGS_VIEW } from '../../apps.constants';
import { getAppPermissions } from '../../apps.permissions';

/** The select value for n8n sign-in. Every other value is a provider ID. */
const N8N = 'n8n';

const props = defineProps<{ app: AppResponse }>();

const emit = defineEmits<{ updated: [app: AppResponse] }>();

const i18n = useI18n();
const toast = useToast();
const message = useMessage();
const rootStore = useRootStore();
const usersStore = useUsersStore();
const router = useRouter();

function formFrom(app: AppResponse) {
	const auth = app.auth.provider === 'identityProvider' ? app.auth : undefined;
	return {
		provider: auth?.identityProvider.id ?? N8N,
		allowedEmailDomains: auth?.allowedEmailDomains.join(', ') ?? '',
		previewWithN8n: auth?.previewWithN8n ?? true,
	};
}

const form = ref(formFrom(props.app));
const saving = ref(false);
const loadedProviders = ref<AppIdentityProviderSummary[]>([]);

const canUpdate = computed(() => getAppPermissions(props.app.projectId).canUpdate);
const canManageProviders = useRBACStore().hasScope('appIdentityProvider:create');

/** The current provider stays selectable even when the list did not load. */
const providers = computed(() => {
	const current = props.app.auth.provider === 'identityProvider' && props.app.auth.identityProvider;
	return current && !loadedProviders.value.some(({ id }) => id === current.id)
		? [current, ...loadedProviders.value]
		: loadedProviders.value;
});

const payload = computed((): NonNullable<UpdateAppDto['auth']> => {
	const value = form.value;
	if (value.provider === N8N) return { provider: 'n8n' };
	return {
		provider: 'identityProvider',
		identityProviderId: value.provider,
		allowedEmailDomains: value.allowedEmailDomains
			.split(',')
			.map((domain) => domain.trim())
			.filter(Boolean),
		previewWithN8n: value.previewWithN8n,
	};
});

/** The parsed payload has lower-case domains and its defaults filled in. */
const parsed = computed(() => appAuthInputSchema.safeParse(payload.value));
const valid = computed(() => parsed.value.success);

/** With "Use n8n sign-in for previews", an editor outside the allowed domains can't preview. */
const editorEmailRefused = computed(() => {
	const auth = parsed.value.data;
	if (auth?.provider !== 'identityProvider' || !auth.previewWithN8n) return false;
	const domains = auth.allowedEmailDomains;
	const domain = usersStore.currentUser?.email?.toLowerCase().split('@')[1];
	return domains.length > 0 && (!domain || !domains.includes(domain));
});
const changed = computed(() => JSON.stringify(form.value) !== JSON.stringify(formFrom(props.app)));

async function loadProviders() {
	try {
		loadedProviders.value = await listProjectAppIdentityProviders(
			rootStore.restApiContext,
			props.app.projectId,
		);
	} catch (error) {
		toast.showError(error, i18n.baseText('apps.configure.signIn.loadError'));
	}
}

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

onMounted(async () => {
	if (canUpdate.value) await loadProviders();
});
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
		<N8nSettingsRow
			:title="i18n.baseText('apps.configure.signIn.provider')"
			layout="vertical"
			:show-divider="form.provider !== N8N"
		>
			<template #action>
				<N8nSelect
					v-model="form.provider"
					:disabled="!canUpdate || saving"
					data-test-id="app-sign-in-provider"
				>
					<N8nOption
						:value="N8N"
						:label="i18n.baseText('apps.configure.signIn.provider.n8n')"
						data-test-id="app-sign-in-provider-n8n"
					/>
					<N8nOption
						v-for="provider in providers"
						:key="provider.id"
						:value="provider.id"
						:label="provider.name"
						:data-test-id="`app-sign-in-provider-${provider.id}`"
					/>
					<template #footer>
						<button
							v-if="canManageProviders"
							type="button"
							:class="[$style.selectFooter, $style.addProvider]"
							data-test-id="app-sign-in-manage-providers"
							@click.stop="router.push({ name: APP_IDENTITY_PROVIDERS_SETTINGS_VIEW })"
						>
							<N8nIcon icon="plus" size="small" />
							<N8nText tag="span" size="small">
								{{ i18n.baseText('apps.configure.signIn.addProvider') }}
							</N8nText>
						</button>
						<N8nText
							v-else
							tag="p"
							size="small"
							color="text-light"
							:class="$style.selectFooter"
							data-test-id="app-sign-in-ask-admin"
						>
							{{ i18n.baseText('apps.configure.signIn.askAdmin') }}
						</N8nText>
					</template>
				</N8nSelect>
			</template>
		</N8nSettingsRow>
		<template v-if="form.provider !== N8N">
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
			<N8nSettingsRow
				:title="i18n.baseText('apps.configure.signIn.previewWithN8n')"
				:description="i18n.baseText('apps.configure.signIn.previewWithN8nDescription')"
				:show-divider="false"
			>
				<template #action>
					<N8nSwitch
						v-model="form.previewWithN8n"
						:aria-label="i18n.baseText('apps.configure.signIn.previewWithN8n')"
						:disabled="!canUpdate || saving"
						data-test-id="app-sign-in-preview-with-n8n"
					/>
				</template>
			</N8nSettingsRow>
			<N8nText
				v-if="editorEmailRefused"
				tag="p"
				size="small"
				color="warning"
				:class="$style.warning"
				data-test-id="app-sign-in-preview-refused"
			>
				{{ i18n.baseText('apps.configure.signIn.previewRefused') }}
			</N8nText>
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

/* Aligned with the options above it. */
.selectFooter {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	width: 100%;
	min-height: var(--height--xl);
	margin: 0;
	padding: 0 var(--spacing--xs);
}

.addProvider {
	border: none;
	background: transparent;
	cursor: pointer;
	color: var(--color--primary);

	&:hover {
		background-color: var(--color--background--light-1);
	}
}

.warning {
	padding: 0 var(--spacing--sm);
}

.footer {
	display: flex;
	justify-content: flex-end;
	padding: var(--spacing--sm);
}
</style>
