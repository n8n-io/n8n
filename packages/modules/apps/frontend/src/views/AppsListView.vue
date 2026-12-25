<script setup lang="ts">
import type { AppResponse } from '@n8n/api-types';
import { getDebounceTime, useDebounce } from '@n8n/composables/useDebounce';
import {
	joinRanges,
	useLoadMoreBatches,
	type BatchRange,
} from '@n8n/composables/useLoadMoreBatches';
import { useToast } from '@n8n/composables/useToast';
import { N8nEmptyState } from '@n8n/design-system';
import { DEBOUNCE_TIME } from '@n8n/frontend-constants/durations';
import { capabilities, capabilityRegistry, componentRegistry } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';

import { listApps } from '../apps.api';
import { getAppPermissions } from '../apps.permissions';
import { APPS_PAGE_SIZE, APPS_SORT_MAP, type AppsSortBy } from '../apps.constants';
import AppCard from '../components/AppCard.vue';
import { useCreateApp } from '../composables/useCreateApp';

const i18n = useI18n();
const route = useRoute();
const rootStore = useRootStore();
const toast = useToast();
const { debounce } = useDebounce();
const { createApp } = useCreateApp();
const projectPermissions = capabilityRegistry.use(capabilities.projectPermissions);

const ResourcesListLayout = computed(() => componentRegistry.get('resources-list-layout'));
const ProjectHeader = computed(() => componentRegistry.get('project-header'));

const projectId = computed(() =>
	typeof route.params.projectId === 'string' ? route.params.projectId : undefined,
);
const createProjectId = computed(() => projectId.value ?? projectPermissions.defaultProjectId?.());
const canCreateApp = computed(() => {
	const id = createProjectId.value;
	return id !== undefined && getAppPermissions(id).canCreate;
});

function onCreateApp() {
	if (createProjectId.value) createApp(createProjectId.value);
}

const apps = ref<AppResponse[]>([]);
const totalApps = ref(0);
const loading = ref(true);
const hasApps = ref(false);
const filters = ref({ search: '', homeProject: '' });
// The list loads in batches as the user scrolls. A reload fetches every loaded batch again.
const batches = useLoadMoreBatches(APPS_PAGE_SIZE);
const currentSort = ref<AppsSortBy>('updatedAt:desc');

function isSortKey(key: string): key is keyof typeof APPS_SORT_MAP {
	return Object.hasOwn(APPS_SORT_MAP, key);
}

async function fetchAppsRange(range: BatchRange) {
	return await listApps(rootStore.restApiContext, projectId.value, {
		...range,
		sortBy: currentSort.value,
		name: filters.value.search || undefined,
	});
}

async function fetchApps() {
	const search = filters.value.search;
	// Keep the shown list during a fast reload; the loading rows would only flicker.
	let loadingTimer: ReturnType<typeof setTimeout> | undefined;
	if (apps.value.length > 0) {
		loadingTimer = setTimeout(() => {
			loading.value = true;
		}, getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));
	} else {
		loading.value = true;
	}
	const stopLoading = () => {
		clearTimeout(loadingTimer);
		loading.value = false;
	};
	try {
		const current = await batches.refresh(fetchAppsRange, (pages) => {
			const { data, count } = joinRanges(pages);
			apps.value = data;
			totalApps.value = count;
			// A search without matches does not tell if the project has apps.
			if (!search || count > 0) hasApps.value = count > 0;
			stopLoading();
		});
		// A newer reload owns the loading state now.
		if (!current) clearTimeout(loadingTimer);
	} catch (error) {
		stopLoading();
		toast.showError(error, i18n.baseText('apps.list.error'));
	}
}

const fetchAppsDebounced = debounce(fetchApps, {
	debounceTime: DEBOUNCE_TIME.INPUT.SEARCH,
	trailing: true,
});

// Invalidate now, not when the debounced fetch starts: a response that is still in flight
// must not overwrite the list while the new request waits.
async function scheduleFetch() {
	batches.cancel();
	await fetchAppsDebounced();
}

// The layout emits `update:pagination-and-sort` right before it calls `initialize`.
async function initialize() {
	fetchAppsDebounced.cancel();
	// A new list, for example of another project, starts from its first batch.
	batches.reset();
	await fetchApps();
}

async function loadMoreApps() {
	if (loading.value || apps.value.length >= totalApps.value) return;
	try {
		await batches.loadMore(apps.value.length, fetchAppsRange, ({ data, count }) => {
			totalApps.value = count;
			// An app can move between batches if it changed since the last request.
			const loadedIds = new Set(apps.value.map(({ id }) => id));
			const newApps = data.filter(({ id }) => !loadedIds.has(id));
			if (newApps.length > 0) apps.value = [...apps.value, ...newApps];
			return newApps.length > 0;
		});
	} catch (error) {
		toast.showError(error, i18n.baseText('apps.list.error'));
	}
}

async function onSearchUpdated(value: string) {
	filters.value = { ...filters.value, search: value };
	batches.reset();
	await scheduleFetch();
}

async function onPaginationAndSortUpdated(payload: { sort?: string }) {
	if (payload.sort && isSortKey(payload.sort)) {
		currentSort.value = APPS_SORT_MAP[payload.sort];
		batches.reset();
	}
	await scheduleFetch();
}

function removeApp(appId: string) {
	if (!apps.value.some((app) => app.id === appId)) return;
	apps.value = apps.value.filter((app) => app.id !== appId);
	totalApps.value = Math.max(0, totalApps.value - 1);
}

async function onAppDeleted(appId: string) {
	removeApp(appId);
	await fetchApps();
}
</script>

<template>
	<component
		:is="ResourcesListLayout"
		v-if="ResourcesListLayout"
		v-model:filters="filters"
		resource-key="apps"
		type="list-paginated"
		tab-key="apps"
		:resources="apps"
		:initialize="initialize"
		:loading="false"
		:resources-refreshing="loading"
		:resources-loading-more="batches.isLoadingMore.value"
		:resources-load-more-failed="batches.loadMoreFailed.value"
		:disabled="false"
		:sort-options="Object.keys(APPS_SORT_MAP)"
		:type-props="{ itemSize: 80 }"
		:custom-page-size="APPS_PAGE_SIZE"
		:total-items="totalApps"
		:dont-perform-sorting-and-filtering="true"
		:has-empty-state="!hasApps"
		:shareable="false"
		:ui-config="{ searchEnabled: true, showFiltersDropdown: false, sortEnabled: true }"
		@update:search="onSearchUpdated"
		@update:pagination-and-sort="onPaginationAndSortUpdated"
		@load-more="loadMoreApps"
	>
		<template #header>
			<component :is="ProjectHeader" v-if="ProjectHeader" main-button="app" />
		</template>
		<template #empty>
			<N8nEmptyState
				:icon="{ type: 'icon', value: 'app-window' }"
				:heading="i18n.baseText('apps.empty.heading')"
				:description="i18n.baseText('apps.empty.description')"
				:button-text="i18n.baseText('apps.create')"
				:button-disabled="!canCreateApp"
				data-test-id="apps-empty-state"
				@click:button="onCreateApp"
			/>
		</template>
		<template #item="{ item }">
			<AppCard :app="item" @deleted="onAppDeleted" />
		</template>
	</component>
</template>
