<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
	ASSISTANT_USAGE_USERS_SORT_OPTIONS,
	type AssistantUsageUser,
	type AssistantUsageUsersResponse,
	type AssistantUsageUsersSortBy,
} from '@n8n/api-types';
import { N8nText, N8nTooltip, N8nUserInfo } from '@n8n/design-system';
import { N8nDataTableServer, type TableHeader, type TableOptions } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import { useRootStore } from '@n8n/stores/useRootStore';

import {
	fetchAssistantUsageUsers,
	type AssistantUsageFilter,
} from '@/features/ai/instanceAi/assistantUsage.api';
import { formatCompactNumber, formatNumber, tokenBreakdown, totalTokens } from './usageFormat';

const props = defineProps<{
	/** The range and the project. A new filter loads the first page again. */
	filter: AssistantUsageFilter;
}>();

function isSortOption(value: string): value is AssistantUsageUsersSortBy {
	return ASSISTANT_USAGE_USERS_SORT_OPTIONS.some((option) => option === value);
}

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();

const users = ref<AssistantUsageUsersResponse>({ count: 0, data: [] });
const isLoading = ref(false);
const defaultSort = (): TableOptions['sortBy'] => [{ id: 'messages', desc: true }];
const sortBy = ref(defaultSort());
const page = ref(0);
const pageSize = ref(10);

// A newer request replaces an older one, so a slow response never overwrites newer data.
let latestRequest = 0;

const timeOfDay: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
const thisYearFormat = new Intl.DateTimeFormat(undefined, {
	day: 'numeric',
	month: 'short',
	...timeOfDay,
});
const otherYearFormat = new Intl.DateTimeFormat(undefined, {
	day: 'numeric',
	month: 'short',
	year: 'numeric',
	...timeOfDay,
});

/** Shows the year only when it is not the current year, so the date fits its column. */
function formatDateTime(iso: string | null): string {
	if (!iso) return '—';
	const date = new Date(iso);
	const format = date.getFullYear() === new Date().getFullYear() ? thisYearFormat : otherYearFormat;
	return format.format(date);
}

function userLabel(user: AssistantUsageUser): string {
	const name = [user.firstName, user.lastName].filter(Boolean).join(' ');
	return name || user.email || i18n.baseText('instanceAi.usage.users.deletedUser');
}

// Widths that fit the headers, so all columns fit a common laptop screen without scrolling.
const headers: Array<TableHeader<AssistantUsageUser>> = [
	{
		title: i18n.baseText('instanceAi.usage.users.user'),
		key: 'name',
		value: (user) => userLabel(user),
		minWidth: 220,
		disableSort: true,
	},
	{
		title: i18n.baseText('instanceAi.usage.metric.conversations'),
		key: 'conversations',
		width: 120,
	},
	{ title: i18n.baseText('instanceAi.usage.metric.messages'), key: 'messages', width: 100 },
	{
		title: i18n.baseText('instanceAi.usage.metric.workflowsCreated'),
		key: 'workflowsCreated',
		width: 140,
	},
	{
		title: i18n.baseText('instanceAi.usage.metric.agentsCreated'),
		key: 'agentsCreated',
		width: 120,
	},
	{
		title: i18n.baseText('instanceAi.usage.metric.dataTablesCreated'),
		key: 'dataTablesCreated',
		width: 150,
	},
	{
		title: i18n.baseText('instanceAi.usage.metric.tokens'),
		key: 'tokens',
		value: totalTokens,
		width: 100,
	},
	{ title: i18n.baseText('instanceAi.usage.users.lastUsed'), key: 'lastUsedAt', width: 170 },
];

async function load(): Promise<void> {
	const request = ++latestRequest;
	const [sort] = sortBy.value;
	const sortOption = sort ? `${sort.id}:${sort.desc ? 'desc' : 'asc'}` : undefined;
	isLoading.value = true;
	try {
		const result = await fetchAssistantUsageUsers(rootStore.restApiContext, {
			...props.filter,
			skip: page.value * pageSize.value,
			take: pageSize.value,
			...(sortOption && isSortOption(sortOption) ? { sortBy: sortOption } : {}),
		});
		if (request === latestRequest) users.value = result;
	} catch (error) {
		if (request === latestRequest) {
			// The old page belongs to the old filter or sort, so it must not stay on screen.
			users.value = { count: 0, data: [] };
			toast.showError(error, i18n.baseText('instanceAi.usage.loadError'));
		}
	} finally {
		if (request === latestRequest) isLoading.value = false;
	}
}

/** Shows the first page. The page watcher loads it when the page changes. */
async function loadFirstPage(): Promise<void> {
	if (page.value !== 0) {
		page.value = 0;
		return;
	}
	await load();
}

watch(() => props.filter, loadFirstPage);
watch(sortBy, async (value) => {
	// A third click on a header clears the sort. The backend then sorts by messages, so the table shows that sort.
	if (value.length === 0) {
		sortBy.value = defaultSort();
		return;
	}
	await loadFirstPage();
});
// The old page can be after the last page of the new size.
watch(pageSize, loadFirstPage);
watch(page, load);

onMounted(load);
// A response that arrives after the table is gone must not show a toast.
onBeforeUnmount(() => {
	latestRequest++;
});
</script>

<template>
	<N8nDataTableServer
		v-model:sort-by="sortBy"
		v-model:page="page"
		v-model:items-per-page="pageSize"
		:headers="headers"
		:items="users.data"
		:items-length="users.count"
		:item-value="(row) => row.userId ?? 'deleted'"
		:loading="isLoading"
		:class="$style.table"
		data-test-id="assistant-usage-users"
	>
		<template #[`item.name`]="{ item }">
			<N8nUserInfo
				v-if="item.email"
				:first-name="item.firstName"
				:last-name="item.lastName"
				:email="item.email"
			/>
			<N8nText v-else color="text-light">{{ userLabel(item) }}</N8nText>
		</template>
		<template #[`item.conversations`]="{ item }">{{ formatNumber(item.conversations) }}</template>
		<template #[`item.messages`]="{ item }">{{ formatNumber(item.messages) }}</template>
		<template #[`item.workflowsCreated`]="{ item }">
			{{ formatNumber(item.workflowsCreated) }}
		</template>
		<template #[`item.agentsCreated`]="{ item }">{{ formatNumber(item.agentsCreated) }}</template>
		<template #[`item.dataTablesCreated`]="{ item }">
			{{ formatNumber(item.dataTablesCreated) }}
		</template>
		<template #[`item.tokens`]="{ item }">
			<N8nTooltip placement="top">
				<template #content>
					<div v-for="line in tokenBreakdown(item)" :key="line">{{ line }}</div>
				</template>
				<span :data-test-id="`assistant-usage-tokens-${item.userId ?? 'deleted'}`">
					{{ formatCompactNumber(totalTokens(item)) }}
				</span>
			</N8nTooltip>
		</template>
		<template #[`item.lastUsedAt`]="{ item }">{{ formatDateTime(item.lastUsedAt) }}</template>
	</N8nDataTableServer>
</template>

<style lang="scss" module>
/* Each digit keeps one width, so the numeric columns do not shift between pages. */
.table {
	font-variant-numeric: tabular-nums;
}
</style>
