<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useDebounceFn } from '@vueuse/core';
import { useToast } from '@n8n/composables/useToast';
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { getDebounceTime } from '@n8n/composables/useDebounce';
import { DEBOUNCE_TIME } from '@n8n/frontend-constants/durations';
import { DOCS_DOMAIN } from '@n8n/frontend-constants/urls';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';

import { useSettingsStore } from '@n8n/stores/settings.store';
import { useCloudPlanStore } from '@n8n/stores/cloudPlan.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { API_KEY_CREATE_OR_EDIT_MODAL_KEY } from '../apiKeys.constants';
import { useI18n } from '@n8n/i18n';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useBasePageRedirectionHelper } from '@n8n/stores/composables/useBasePageRedirectionHelper';
import { useApiKeysStore } from '../apiKeys.store';
import { storeToRefs } from 'pinia';
import { useRootStore } from '@n8n/stores/useRootStore';
import type { ApiKey } from '@n8n/api-types';
import type { IUser } from '@n8n/design-system';
import {
	N8nCount,
	N8nEmptyState,
	N8nButton,
	N8nExternalLink,
	N8nIcon,
	N8nInput,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nTabs,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { I18nT } from 'vue-i18n';
import ApiKeyOwnerFilter from '../components/ApiKeyOwnerFilter.vue';

import ApiKeyTable from '../components/ApiKeyTable.vue';
import ApiKeyScopesModal from '../components/ApiKeyScopesModal.vue';
import RevokeApiKeyConfirmModal from '../components/RevokeApiKeyConfirmModal.vue';
import RotateApiKeyConfirmModal from '../components/RotateApiKeyConfirmModal.vue';

const settingsStore = useSettingsStore();
const modalOpeners = capabilityRegistry.use(capabilities.modalOpeners);
const cloudPlanStore = useCloudPlanStore();
const usersStore = useUsersStore();
const rbacStore = useRBACStore();

const { showError, showMessage } = useToast();
const documentTitle = useDocumentTitle({ releaseChannel: settingsStore.settings.releaseChannel });
const i18n = useI18n();
const { goToUpgrade } = useBasePageRedirectionHelper();
const telemetry = useTelemetry();

capabilityRegistry.use(capabilities.modalPrefetch)([API_KEY_CREATE_OR_EDIT_MODAL_KEY], {
	enabled: () => settingsStore.isPublicApiEnabled,
});

const loading = ref(false);
const apiKeysStore = useApiKeysStore();
const {
	fetchApiKeys,
	setOwnership,
	setLabelFilter,
	setOwnerFilter,
	applyTableOptions,
	deleteApiKey,
	rotateApiKey,
	getApiKeyAvailableScopes,
} = apiKeysStore;
const {
	apiKeys,
	apiKeysCount,
	totalCountForOwnership,
	ownership,
	labelFilter,
	ownerIds,
	owners,
	totalMineCount,
	totalAllCount,
	hasAnyKeys,
	tableOptions,
} = storeToRefs(apiKeysStore);

const ownerOptions = computed<IUser[]>(() =>
	owners.value.map((owner) => ({
		id: owner.id,
		firstName: owner.firstName,
		lastName: owner.lastName,
		email: owner.email,
	})),
);

const ownerKeyCounts = computed<Record<string, number>>(() =>
	owners.value.reduce<Record<string, number>>((acc, owner) => {
		acc[owner.id] = owner.keyCount;
		return acc;
	}, {}),
);

// The store carries `null` for "all owners" (no narrowing); the picker is a
// plain multi-select, so present that as every owner being selected.
const selectedOwnerIds = computed(
	() => ownerIds.value ?? ownerOptions.value.map((owner) => owner.id),
);

async function onOwnerFilterChange(selected: string[]) {
	try {
		loading.value = true;
		await setOwnerFilter(selected);
	} catch (error) {
		showError(error, i18n.baseText('settings.api.view.error'));
	} finally {
		loading.value = false;
	}
}

const searchQuery = ref(labelFilter.value);

const onSearch = useDebounceFn(async (value: string) => {
	try {
		loading.value = true;
		await setLabelFilter(value.trim());
	} catch (error) {
		showError(error, i18n.baseText('settings.api.view.error'));
	} finally {
		loading.value = false;
	}
}, getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));

function onSearchInput(value: string) {
	searchQuery.value = value;
	void onSearch(value);
}
const { isSwaggerUIEnabled, publicApiPath, publicApiLatestVersion } = settingsStore;
const { baseUrl } = useRootStore();

const { isPublicApiEnabled } = settingsStore;

const showKeyTable = computed(() => isPublicApiEnabled && hasAnyKeys.value);

const apiDocsURL = computed(() => {
	if (!isSwaggerUIEnabled) return `https://${DOCS_DOMAIN}/api/api-reference/`;

	// Join with exactly one slash: baseUrl may or may not end in "/", and
	// publicApiPath may or may not start with "/" (its default is "api").
	const apiBase = `${baseUrl.replace(/\/+$/, '')}/${publicApiPath.replace(/^\/+/, '')}`;
	return `${apiBase}/v${publicApiLatestVersion}/docs`;
});

const scopesModalApiKey = ref<ApiKey | null>(null);
const revokeApiKey = ref<ApiKey | null>(null);
const revoking = ref(false);
const rotateConfirmApiKey = ref<ApiKey | null>(null);
const rotating = ref(false);

const canManageAllKeys = computed(() => rbacStore.hasScope('apiKey:manage'));
// Viewing and revoking own keys is available to everyone; creating and editing
// stay behind role scopes, so the section explains the restriction instead of hiding.
const canCreateKeys = computed(() => rbacStore.hasScope('apiKey:create'));
const canUpdateKeys = computed(() => rbacStore.hasScope('apiKey:update'));

// Badges show the unfiltered totals so a search-narrowed "Mine (0)" doesn't read
// as "I have no keys" when the user really has keys that just don't match.
const tabOptions = computed(() => [
	{
		label: i18n.baseText('settings.api.tabs.mine'),
		value: 'mine' as const,
	},
	{
		label: i18n.baseText('settings.api.tabs.all'),
		value: 'all' as const,
	},
]);

async function onTabChange(newOwnership: 'mine' | 'all') {
	try {
		loading.value = true;
		await setOwnership(newOwnership);
		if (newOwnership === 'all') {
			telemetry.track('User viewed all API keys');
		}
	} catch (error) {
		showError(error, i18n.baseText('settings.api.view.error'));
	} finally {
		loading.value = false;
	}
}

async function onTableUpdate() {
	try {
		loading.value = true;
		await applyTableOptions();
	} catch (error) {
		showError(error, i18n.baseText('settings.api.view.error'));
	} finally {
		loading.value = false;
	}
}

const onCreateApiKey = () => {
	telemetry.track('User clicked create API key button');

	modalOpeners.openModalWithData({
		name: API_KEY_CREATE_OR_EDIT_MODAL_KEY,
		data: { mode: 'new' },
	});
};

onMounted(async () => {
	documentTitle.set(i18n.baseText('settings.api'));

	if (!isPublicApiEnabled) return;

	// Reset the Pinia store so a stale page/filter/sort from a prior visit can't
	// drive the first fetch into an empty page or wrong tab.
	apiKeysStore.$reset();
	searchQuery.value = '';
	await getApiKeysAndScopes();
});

onBeforeUnmount(() => {
	apiKeysStore.$reset();
});

function onUpgrade() {
	void goToUpgrade('settings-n8n-api', 'upgrade-api', 'redirect');
}

async function getApiKeysAndScopes() {
	try {
		loading.value = true;
		await Promise.all([fetchApiKeys(), getApiKeyAvailableScopes()]);
	} catch (error) {
		showError(error, i18n.baseText('settings.api.view.error'));
	} finally {
		loading.value = false;
	}
}

function onEdit(apiKey: ApiKey) {
	modalOpeners.openModalWithData({
		name: API_KEY_CREATE_OR_EDIT_MODAL_KEY,
		data: { mode: 'edit', activeId: apiKey.id },
	});
}

function onRevokeRequest(apiKey: ApiKey) {
	revokeApiKey.value = apiKey;
}

async function onRevokeConfirm() {
	if (!revokeApiKey.value) return;
	const apiKey = revokeApiKey.value;
	revoking.value = true;
	try {
		await deleteApiKey(apiKey.id);
		showMessage({ title: i18n.baseText('settings.api.revoke.toast'), type: 'success' });
		revokeApiKey.value = null;
	} catch (e) {
		showError(e, i18n.baseText('settings.api.delete.error'));
	} finally {
		revoking.value = false;
		telemetry.track('User clicked delete API key button', {
			is_own: apiKey.owner?.id === usersStore.currentUser?.id,
		});
	}
}

function onRotateRequest(apiKey: ApiKey) {
	rotateConfirmApiKey.value = apiKey;
}

async function onRotateConfirm() {
	if (!rotateConfirmApiKey.value) return;
	const apiKey = rotateConfirmApiKey.value;
	rotating.value = true;
	try {
		const rotated = await rotateApiKey(apiKey.id);
		rotateConfirmApiKey.value = null;
		showMessage({ title: i18n.baseText('settings.api.rotate.toast'), type: 'success' });
		// Reuse the create modal's "created" view so a rotated key is presented identically.
		modalOpeners.openModalWithData({
			name: API_KEY_CREATE_OR_EDIT_MODAL_KEY,
			data: { mode: 'new', rotatedApiKey: rotated },
		});
		telemetry.track('User clicked rotate API key button', { is_own: true });
	} catch (e) {
		showError(e, i18n.baseText('settings.api.rotate.error'));
	} finally {
		rotating.value = false;
	}
}

function onOpenScopes(apiKey: ApiKey) {
	scopesModalApiKey.value = apiKey;
	telemetry.track('User clicked view API key scopes', {
		is_own: apiKey.owner?.id === usersStore.currentUser?.id,
	});
}
</script>

<template>
	<N8nSettingsLayout :full-width="showKeyTable" :class="$style.layout">
		<!-- Three links in one sentence, so the built-in docs link is off and the sentence is composed in the slot. -->
		<N8nSettingsPageHeader
			:title="i18n.baseText('settings.api')"
			:show-docs-link="false"
			data-test-id="api-keys-header"
		>
			<template #description>
				<N8nText size="medium" color="text-base">
					<I18nT keypath="settings.api.view.info" tag="span" scope="global">
						<template #apiPlayground>
							<N8nExternalLink
								inline
								size="small"
								data-test-id="api-playground-link"
								:href="apiDocsURL"
								>{{ i18n.baseText('settings.api.view.info.apiPlayground') }}</N8nExternalLink
							>
						</template>
						<template #webhook>
							<N8nExternalLink
								inline
								size="small"
								data-test-id="webhook-docs-link"
								href="https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook/"
								>{{ i18n.baseText('settings.api.view.info.webhook') }}</N8nExternalLink
							>
						</template>
						<template #documentation>
							<N8nExternalLink
								inline
								size="small"
								data-test-id="api-docs-link"
								href="https://docs.n8n.io/api"
								>{{ i18n.baseText('settings.api.view.info.documentation') }}</N8nExternalLink
							>
						</template>
					</I18nT>
				</N8nText>
			</template>
		</N8nSettingsPageHeader>

		<div v-if="showKeyTable" :class="$style.tableArea">
			<div :class="$style.toolbar">
				<N8nTabs
					v-if="canManageAllKeys"
					:model-value="ownership"
					:options="tabOptions"
					data-test-id="api-keys-tabs"
					:class="$style.tabs"
					style="--n8n-tabs--height: var(--height--lg); --n8n-tabs--tab--gap: var(--spacing--3xs)"
					@update:model-value="onTabChange"
				>
					<template #trailing="{ option }">
						<N8nCount :count="option.value === 'mine' ? totalMineCount : totalAllCount" />
					</template>
				</N8nTabs>
				<div :class="$style.controls">
					<N8nInput
						:model-value="searchQuery"
						:placeholder="i18n.baseText('settings.api.search.placeholder')"
						:class="$style.search"
						size="medium"
						clearable
						data-test-id="api-keys-search"
						@update:model-value="onSearchInput"
					>
						<template #prefix>
							<N8nIcon icon="search" />
						</template>
					</N8nInput>
					<div v-if="canManageAllKeys && ownership === 'all'" :class="$style.ownerFilter">
						<ApiKeyOwnerFilter
							:model-value="selectedOwnerIds"
							:users="ownerOptions"
							:counts="ownerKeyCounts"
							:total-count="totalAllCount"
							:current-user-id="usersStore.currentUser?.id"
							data-test-id="api-keys-owner-filter"
							@update:model-value="onOwnerFilterChange"
						/>
					</div>
					<N8nTooltip
						:disabled="canCreateKeys"
						as-child
						:content="i18n.baseText('settings.api.create.disabledTooltip')"
					>
						<template #content>{{ i18n.baseText('settings.api.create.disabledTooltip') }}</template>
						<N8nButton
							size="medium"
							:disabled="!canCreateKeys"
							focusable-when-disabled
							data-test-id="api-key-create-button"
							@click="onCreateApiKey"
						>
							{{ i18n.baseText('settings.api.create.button') }}
						</N8nButton>
					</N8nTooltip>
				</div>
			</div>

			<ApiKeyTable
				v-if="totalCountForOwnership > 0 && apiKeysCount > 0"
				v-model:table-options="tableOptions"
				:api-keys="apiKeys"
				:items-length="apiKeysCount"
				:loading="loading"
				:current-user-id="usersStore.currentUser?.id"
				:show-owner="canManageAllKeys && ownership === 'all'"
				:can-update="canUpdateKeys"
				:class="$style.table"
				@edit="onEdit"
				@revoke="onRevokeRequest"
				@rotate="onRotateRequest"
				@open-scopes="onOpenScopes"
				@update:options="onTableUpdate"
			/>

			<N8nText
				v-else-if="labelFilter.trim()"
				color="text-light"
				:class="$style.noResults"
				data-test-id="api-keys-no-results"
			>
				{{ i18n.baseText('settings.api.search.noResults') }}
			</N8nText>

			<N8nText
				v-else-if="ownership === 'mine'"
				color="text-light"
				:class="$style.noResults"
				data-test-id="api-keys-empty-mine"
			>
				{{ i18n.baseText('settings.api.empty.mine') }}
			</N8nText>
		</div>

		<N8nEmptyState
			v-if="!isPublicApiEnabled && cloudPlanStore.userIsTrialing"
			data-test-id="public-api-upgrade-cta"
			:heading="i18n.baseText('settings.api.trial.upgradePlan.title')"
			:description="i18n.baseText('settings.api.trial.upgradePlan.description')"
			:button-text="i18n.baseText('settings.api.trial.upgradePlan.cta')"
			@click:button="onUpgrade"
		/>

		<N8nEmptyState
			v-if="isPublicApiEnabled && !hasAnyKeys"
			:button-text="
				i18n.baseText(loading ? 'settings.api.create.button.loading' : 'settings.api.create.button')
			"
			:button-disabled="!canCreateKeys"
			:description="i18n.baseText('settings.api.create.description')"
			@click:button="onCreateApiKey"
		>
			<template #disabledButtonTooltip>
				{{ i18n.baseText('settings.api.create.disabledTooltip') }}
			</template>
		</N8nEmptyState>

		<ApiKeyScopesModal
			:api-key="scopesModalApiKey"
			:open="!!scopesModalApiKey"
			@update:open="scopesModalApiKey = null"
		/>

		<RevokeApiKeyConfirmModal
			:api-key="revokeApiKey"
			:open="!!revokeApiKey"
			:loading="revoking"
			:revoking-for-other="
				!!revokeApiKey?.owner && revokeApiKey.owner.id !== usersStore.currentUser?.id
			"
			@confirm="onRevokeConfirm"
			@cancel="revokeApiKey = null"
			@update:open="revokeApiKey = null"
		/>

		<RotateApiKeyConfirmModal
			:api-key="rotateConfirmApiKey"
			:open="!!rotateConfirmApiKey"
			:loading="rotating"
			@confirm="onRotateConfirm"
			@cancel="rotateConfirmApiKey = null"
			@update:open="rotateConfirmApiKey = null"
		/>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
/* Collapse the layout's own top inset; the settings shell already pads the page top. */
.layout {
	padding-top: 0;
}

.tableArea {
	display: flex;
	flex-direction: column;
	width: 100%;
}

/*
 * Tabs sit flush-left against the table with the filter/create controls on the
 * right; the underline of the active tab aligns with the bottom of the controls.
 */
.toolbar {
	display: flex;
	align-items: flex-end;
	gap: var(--spacing--sm);
	margin-bottom: var(--spacing--sm);
}

.tabs {
	flex: 1 1 auto;
	min-width: 0;
}

.controls {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
	flex: 0 0 auto;
	margin-left: auto;
}

.search {
	width: 260px;
}

.ownerFilter {
	width: 240px;
	flex: 0 0 auto;
}

.table {
	width: 100%;
}

.noResults {
	display: block;
	padding: var(--spacing--lg) 0;
	text-align: center;
}
</style>
