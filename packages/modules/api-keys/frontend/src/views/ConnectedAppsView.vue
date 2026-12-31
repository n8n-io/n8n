<script lang="ts" setup>
import type { ConnectedApp } from '@n8n/api-types';
import { getDebounceTime } from '@n8n/composables/useDebounce';
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nAlertDialog,
	N8nBadge,
	N8nButton,
	N8nCount,
	N8nEmptyState,
	N8nIcon,
	N8nInput,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nTabs,
	N8nText,
	N8nTimeAgo,
} from '@n8n/design-system';
import { N8nDataTableServer } from '@n8n/design-system/legacy';
import type { TableHeader } from '@n8n/design-system/legacy';
import { DEBOUNCE_TIME } from '@n8n/frontend-constants/durations';
import { useI18n } from '@n8n/i18n';
import { getConnectedApps, revokeConnectedApp } from '@n8n/rest-api-client/api/connected-apps';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useUsersStore } from '@n8n/stores/users.store';
import { useDebounceFn } from '@vueuse/core';
import { computed, onMounted, ref } from 'vue';

import { getApiKeyOwnerDisplayName } from '../apiKeys.utils';
import ApiKeyOwnerCell from '../components/ApiKeyOwnerCell.vue';
import ApiKeyScopesModal from '../components/ApiKeyScopesModal.vue';

type Ownership = 'mine' | 'all';

const i18n = useI18n();
const { showError, showMessage } = useToast();
const rootStore = useRootStore();
const usersStore = useUsersStore();
const rbacStore = useRBACStore();
const documentTitle = useDocumentTitle({
	releaseChannel: useSettingsStore().settings.releaseChannel,
});

const apps = ref<ConnectedApp[]>([]);
const count = ref(0);
const totals = ref<{ mine: number; all?: number }>({ mine: 0 });
const ownership = ref<Ownership>('mine');
const search = ref('');
const page = ref(0);
const itemsPerPage = ref(10);
const loading = ref(false);
const loaded = ref(false);

const scopesApp = ref<ConnectedApp | null>(null);
const revokeApp = ref<ConnectedApp | null>(null);
const revoking = ref(false);

// A connected app gives the same kind of access as an API key, so one permission covers both.
const canManageAll = computed(() => rbacStore.hasScope('apiKey:manage'));
const isEmpty = computed(() => (totals.value.all ?? totals.value.mine) === 0);
const isRevokingForOther = computed(
	() => !!revokeApp.value?.owner && revokeApp.value.owner.id !== usersStore.currentUser?.id,
);

const tabOptions = computed(() => [
	{ label: i18n.baseText('settings.api.tabs.mine'), value: 'mine' as const },
	{ label: i18n.baseText('settings.api.tabs.all'), value: 'all' as const },
]);

const headers = computed<Array<TableHeader<ConnectedApp>>>(() => {
	const column = (key: string, title: string, width: number): TableHeader<ConnectedApp> => ({
		key,
		title,
		width,
		disableSort: true,
		resize: false,
		value: () => undefined,
	});
	// Together with the user column, these fit the page at a window width of 1280px.
	return [
		column('name', i18n.baseText('settings.connectedApps.columns.app'), 216),
		...(ownership.value === 'all'
			? [column('owner', i18n.baseText('settings.connectedApps.columns.user'), 192)]
			: []),
		column('scopes', i18n.baseText('settings.api.columns.scopes'), 80),
		column('grantedAt', i18n.baseText('settings.connectedApps.columns.connected'), 120),
		column('lastUsedAt', i18n.baseText('settings.api.columns.lastUsed'), 120),
		column('status', i18n.baseText('settings.connectedApps.columns.status'), 110),
		{ ...column('actions', '', 96), align: 'end' },
	];
});

let latestRequest = 0;

async function load() {
	const request = ++latestRequest;
	loading.value = true;
	try {
		const name = search.value.trim();
		const response = await getConnectedApps(rootStore.restApiContext, {
			ownership: ownership.value,
			take: itemsPerPage.value,
			skip: page.value * itemsPerPage.value,
			...(name ? { name } : {}),
		});
		// A slower answer to an earlier request must not replace this one.
		if (request !== latestRequest) return;
		apps.value = response.items;
		count.value = response.count;
		totals.value = response.totals;
		loaded.value = true;
	} catch (error) {
		if (request !== latestRequest) return;
		showError(error, i18n.baseText('settings.connectedApps.loadError'));
	} finally {
		if (request === latestRequest) loading.value = false;
	}
}

async function onTabChange(value: Ownership) {
	ownership.value = value;
	page.value = 0;
	await load();
}

const applySearch = useDebounceFn(async () => {
	page.value = 0;
	await load();
}, getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));

function onSearchInput(value: string) {
	search.value = value;
	void applySearch();
}

async function onRevokeConfirm() {
	const app = revokeApp.value;
	if (!app) return;
	revoking.value = true;
	try {
		await revokeConnectedApp(rootStore.restApiContext, app.clientId, app.owner?.id);
		showMessage({ title: i18n.baseText('settings.connectedApps.revoke.toast'), type: 'success' });
		// The last row of a page is gone, so the page is too.
		if (apps.value.length === 1 && page.value > 0) page.value--;
		await load();
	} catch (error) {
		showError(error, i18n.baseText('settings.connectedApps.revoke.error'));
	} finally {
		revoking.value = false;
		revokeApp.value = null;
	}
}

/** One client can belong to several users, so the client alone does not name a row. */
const rowId = (app: ConnectedApp) => `${app.clientId}:${app.owner?.id ?? 'mine'}`;

onMounted(async () => {
	documentTitle.set(i18n.baseText('settings.connectedApps'));
	await load();
});
</script>

<template>
	<N8nSettingsLayout :full-width="!isEmpty" :class="$style.layout">
		<N8nSettingsPageHeader
			:title="i18n.baseText('settings.connectedApps')"
			:show-docs-link="false"
			data-test-id="connected-apps-header"
		>
			<template #description>
				<N8nText size="medium" color="text-base">
					{{ i18n.baseText('settings.connectedApps.description') }}
				</N8nText>
			</template>
		</N8nSettingsPageHeader>

		<N8nEmptyState
			v-if="loaded && isEmpty"
			data-test-id="connected-apps-empty"
			:heading="i18n.baseText('settings.connectedApps.empty.title')"
			:description="i18n.baseText('settings.connectedApps.empty.description')"
		/>

		<div v-else-if="loaded" :class="$style.tableArea">
			<div :class="$style.toolbar">
				<N8nTabs
					v-if="canManageAll"
					:model-value="ownership"
					:options="tabOptions"
					:class="$style.tabs"
					style="--n8n-tabs--height: var(--height--lg); --n8n-tabs--tab--gap: var(--spacing--3xs)"
					data-test-id="connected-apps-tabs"
					@update:model-value="onTabChange"
				>
					<template #trailing="{ option }">
						<N8nCount :count="option.value === 'mine' ? totals.mine : (totals.all ?? 0)" />
					</template>
				</N8nTabs>
				<N8nInput
					:model-value="search"
					:placeholder="i18n.baseText('settings.connectedApps.search.placeholder')"
					:class="$style.search"
					size="medium"
					clearable
					data-test-id="connected-apps-search"
					@update:model-value="onSearchInput"
				>
					<template #prefix>
						<N8nIcon icon="search" />
					</template>
				</N8nInput>
			</div>

			<N8nDataTableServer
				v-if="count > 0"
				v-model:page="page"
				v-model:items-per-page="itemsPerPage"
				:headers="headers"
				:items="apps"
				:items-length="count"
				:item-value="rowId"
				:loading="loading"
				:page-sizes="[10, 25, 50]"
				data-test-id="connected-apps-table"
				@update:options="load"
			>
				<template #[`item.name`]="{ item }">
					<N8nText color="text-dark" data-test-id="connected-app-name">{{ item.name }}</N8nText>
				</template>
				<template #[`item.owner`]="{ item }">
					<ApiKeyOwnerCell
						v-if="item.owner"
						:owner="item.owner"
						:is-current-user="item.owner.id === usersStore.currentUser?.id"
					/>
				</template>
				<template #[`item.scopes`]="{ item }">
					<N8nButton
						variant="ghost"
						size="small"
						:aria-label="
							i18n.baseText('settings.connectedApps.scopes.view', {
								interpolate: { name: item.name },
							})
						"
						data-test-id="connected-app-scopes"
						@click="scopesApp = item"
					>
						{{ item.scopes.length }}
					</N8nButton>
				</template>
				<template #[`item.grantedAt`]="{ item }">
					<N8nTimeAgo
						:date="new Date(item.grantedAt).toISOString()"
						capitalize
						:locale="rootStore.defaultLocale"
					/>
				</template>
				<template #[`item.lastUsedAt`]="{ item }">
					<N8nTimeAgo
						v-if="item.lastUsedAt"
						:date="item.lastUsedAt"
						capitalize
						:locale="rootStore.defaultLocale"
					/>
					<N8nText v-else color="text-light">
						{{ i18n.baseText('settings.api.lastUsed.never') }}
					</N8nText>
				</template>
				<template #[`item.status`]="{ item }">
					<N8nBadge
						:variant="item.status === 'active' ? 'success' : 'outline'"
						data-test-id="connected-app-status"
					>
						{{
							i18n.baseText(
								item.status === 'active'
									? 'settings.connectedApps.status.active'
									: 'settings.connectedApps.status.signedOut',
							)
						}}
					</N8nBadge>
				</template>
				<template #[`item.actions`]="{ item }">
					<div :class="$style.rowActions">
						<N8nButton
							variant="outline"
							size="small"
							:aria-label="
								i18n.baseText('settings.connectedApps.revoke.for', {
									interpolate: { name: item.name },
								})
							"
							data-test-id="connected-app-revoke"
							@click="revokeApp = item"
						>
							{{ i18n.baseText('settings.connectedApps.revoke.button') }}
						</N8nButton>
					</div>
				</template>
			</N8nDataTableServer>

			<N8nText
				v-else
				color="text-light"
				:class="$style.noResults"
				data-test-id="connected-apps-no-results"
			>
				{{
					i18n.baseText(
						search.trim()
							? 'settings.connectedApps.search.noResults'
							: 'settings.connectedApps.empty.mine',
					)
				}}
			</N8nText>
		</div>

		<ApiKeyScopesModal
			:api-key="scopesApp && { label: scopesApp.name, scopes: scopesApp.scopes }"
			:open="!!scopesApp"
			@update:open="scopesApp = null"
		/>

		<N8nAlertDialog
			:open="!!revokeApp"
			:title="
				i18n.baseText('settings.connectedApps.revoke.title', {
					interpolate: { name: revokeApp?.name ?? '' },
				})
			"
			:description="
				isRevokingForOther && revokeApp?.owner
					? i18n.baseText('settings.connectedApps.revoke.description.other', {
							interpolate: { userName: getApiKeyOwnerDisplayName(revokeApp.owner) },
						})
					: i18n.baseText('settings.connectedApps.revoke.description.own')
			"
			:action-label="i18n.baseText('settings.connectedApps.revoke.button')"
			:cancel-label="i18n.baseText('generic.cancel')"
			action-variant="destructive"
			:loading="revoking"
			size="medium"
			data-test-id="connected-app-revoke-confirm"
			@action="onRevokeConfirm"
			@cancel="revokeApp = null"
			@update:open="revokeApp = null"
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

.search {
	width: 260px;
	margin-left: auto;
}

.rowActions {
	display: flex;
	justify-content: flex-end;
}

.noResults {
	display: block;
	padding: var(--spacing--lg) 0;
	text-align: center;
}
</style>
