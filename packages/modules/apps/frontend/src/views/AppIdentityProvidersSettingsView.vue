<script setup lang="ts">
import type { AppIdentityProviderListResponse, AppIdentityProviderResponse } from '@n8n/api-types';
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nCopyInput,
	N8nEmptyState,
	N8nLoading2,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nSettingsSection,
	useMessage,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { onMounted, ref } from 'vue';

import { deleteAppIdentityProvider, listAppIdentityProviders } from '../apps.api';
import AppIdentityProviderDialog from '../components/identity-providers/AppIdentityProviderDialog.vue';

const i18n = useI18n();
const toast = useToast();
const message = useMessage();
const rootStore = useRootStore();
const documentTitle = useDocumentTitle({
	releaseChannel: useSettingsStore().settings.releaseChannel,
});

const list = ref<AppIdentityProviderListResponse>();
const dialogOpen = ref(false);
/** The provider that the dialog edits. Unset when the dialog adds a provider. */
const editing = ref<AppIdentityProviderResponse>();

async function load() {
	try {
		list.value = await listAppIdentityProviders(rootStore.restApiContext);
	} catch (error) {
		toast.showError(error, i18n.baseText('apps.identityProviders.loadError'));
	}
}

function openDialog(provider?: AppIdentityProviderResponse) {
	editing.value = provider;
	dialogOpen.value = true;
}

async function remove(provider: AppIdentityProviderResponse) {
	const answer = await message.confirm(
		i18n.baseText('apps.identityProviders.delete.confirm.message'),
		i18n.baseText('apps.identityProviders.delete.confirm.title', {
			interpolate: { name: provider.name },
		}),
		{
			confirmButtonText: i18n.baseText('apps.identityProviders.delete.confirm.button'),
			cancelButtonText: i18n.baseText('generic.cancel'),
			customClass: 'el-message-box--destructive',
		},
	);
	if (answer !== 'confirm') return;
	try {
		await deleteAppIdentityProvider(rootStore.restApiContext, provider.id);
		await load();
	} catch (error) {
		toast.showError(error, i18n.baseText('apps.identityProviders.deleteError'));
	}
}

onMounted(async () => {
	documentTitle.set(i18n.baseText('apps.identityProviders.title'));
	await load();
});
</script>

<template>
	<N8nSettingsLayout data-test-id="app-identity-providers-settings">
		<N8nSettingsPageHeader
			:title="i18n.baseText('apps.identityProviders.title')"
			:description="i18n.baseText('apps.identityProviders.description')"
			:show-docs-link="false"
		/>
		<N8nLoading2 v-if="!list" :rows="2" />
		<template v-else>
			<N8nSettingsSection>
				<N8nSettingsRowGroup>
					<N8nSettingsRow
						:title="i18n.baseText('apps.identityProviders.redirectUrl')"
						:description="i18n.baseText('apps.identityProviders.redirectUrlDescription')"
						layout="vertical"
					>
						<template #action>
							<N8nCopyInput
								:value="list.redirectUrl"
								:label="i18n.baseText('apps.identityProviders.redirectUrl')"
								size="medium"
								data-test-id="app-identity-providers-redirect-url"
							/>
						</template>
					</N8nSettingsRow>
				</N8nSettingsRowGroup>
			</N8nSettingsSection>
			<N8nSettingsSection :title="i18n.baseText('apps.identityProviders.providers')">
				<N8nEmptyState
					v-if="list.data.length === 0"
					:icon="{ type: 'icon', value: 'key-round' }"
					:heading="i18n.baseText('apps.identityProviders.empty.heading')"
					:description="i18n.baseText('apps.identityProviders.empty.description')"
					:button-text="i18n.baseText('apps.identityProviders.add')"
					data-test-id="app-identity-providers-empty"
					@click:button="openDialog()"
				/>
				<template v-else>
					<N8nSettingsRowGroup>
						<N8nSettingsRow
							v-for="provider in list.data"
							:key="provider.id"
							:title="provider.name"
							:description="`${provider.issuer} · ${i18n.baseText('apps.identityProviders.usedBy', {
								adjustToNumber: provider.usedByAppCount,
								interpolate: { count: String(provider.usedByAppCount) },
							})}`"
							:data-test-id="`app-identity-provider-${provider.id}`"
						>
							<template #action>
								<div :class="$style.actions">
									<N8nButton
										variant="outline"
										size="small"
										:label="i18n.baseText('apps.identityProviders.edit')"
										data-test-id="app-identity-provider-edit"
										@click="openDialog(provider)"
									/>
									<N8nButton
										variant="outline"
										size="small"
										:label="i18n.baseText('apps.identityProviders.delete')"
										data-test-id="app-identity-provider-delete"
										@click="remove(provider)"
									/>
								</div>
							</template>
						</N8nSettingsRow>
					</N8nSettingsRowGroup>
					<div :class="$style.footer">
						<N8nButton
							:label="i18n.baseText('apps.identityProviders.add')"
							data-test-id="app-identity-providers-add"
							@click="openDialog()"
						/>
					</div>
				</template>
			</N8nSettingsSection>
		</template>
		<AppIdentityProviderDialog v-model:open="dialogOpen" :provider="editing" @saved="load" />
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
.actions {
	display: flex;
	gap: var(--spacing--2xs);
}

.footer {
	display: flex;
	justify-content: flex-end;
	margin-top: var(--spacing--sm);
}
</style>
