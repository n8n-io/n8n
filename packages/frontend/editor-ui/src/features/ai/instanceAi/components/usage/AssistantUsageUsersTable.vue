<script setup lang="ts">
import { ASSISTANT_USAGE_USERS_SORT_OPTIONS, type AssistantUsageUser } from '@n8n/api-types';
import { N8nText, N8nUserInfo } from '@n8n/design-system';
import type { TableHeader } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';

import {
	fetchAssistantUsageUsers,
	type AssistantUsageFilter,
	type AssistantUsageUsersQuery,
} from '@/features/ai/instanceAi/assistantUsage.api';
import AssistantUsageTable from './AssistantUsageTable.vue';

defineProps<{
	/** The range and the project. */
	filter: AssistantUsageFilter;
}>();

const i18n = useI18n();
const rootStore = useRootStore();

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

const lastUsedHeader: Array<TableHeader<AssistantUsageUser>> = [
	{
		title: i18n.baseText('instanceAi.usage.users.lastUsed'),
		key: 'lastUsedAt',
		value: (user) => formatDateTime(user.lastUsedAt),
		width: 170,
	},
];

async function fetchPage(
	filter: AssistantUsageFilter,
	page: Omit<AssistantUsageUsersQuery, keyof AssistantUsageFilter>,
) {
	return await fetchAssistantUsageUsers(rootStore.restApiContext, { ...filter, ...page });
}
</script>

<template>
	<AssistantUsageTable
		:filter="filter"
		:fetch-page="fetchPage"
		:sort-options="ASSISTANT_USAGE_USERS_SORT_OPTIONS"
		default-sort="messages"
		:name-title="i18n.baseText('instanceAi.usage.users.user')"
		:name-value="userLabel"
		:extra-headers="lastUsedHeader"
		:row-key="(user) => user.userId ?? 'deleted'"
		test-id="assistant-usage-users"
	>
		<template #name="{ item }">
			<N8nUserInfo
				v-if="item.email"
				:first-name="item.firstName"
				:last-name="item.lastName"
				:email="item.email"
			/>
			<N8nText v-else color="text-light">{{ userLabel(item) }}</N8nText>
		</template>
	</AssistantUsageTable>
</template>
