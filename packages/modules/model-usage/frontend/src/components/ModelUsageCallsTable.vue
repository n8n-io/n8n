<script setup lang="ts">
import {
	MODEL_USAGE_CALL_SORT_KEYS,
	type ModelUsageCallItem,
	type ModelUsageCallsResponse,
} from '@n8n/api-types';
import { N8nText } from '@n8n/design-system';
// The server table has no replacement outside the legacy entry yet. Assistant usage uses it too.
import { N8nDataTableServer, type TableHeader, type TableOptions } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { CALLS_PAGE_SIZES } from '../model-usage.constants';
import { formatCount, formatDateTime, formatSeconds, formatUsd } from '../model-usage.format';
import type { CallsPage } from '../model-usage.store';
import ModelUsageCallSource from './ModelUsageCallSource.vue';

/** One page of calls. The store owns the page and the order; the table only asks to change them. */
const props = defineProps<{
	calls: ModelUsageCallsResponse;
	page: CallsPage;
	loading: boolean;
}>();

const emit = defineEmits<{
	/** The user asked for another page, page size or order. */
	'update:page': [change: Partial<CallsPage>];
}>();

const i18n = useI18n();

const headers: Array<TableHeader<ModelUsageCallItem>> = [
	{
		title: i18n.baseText('modelUsage.calls.time'),
		key: 'finishedAt',
		// Numbers, so a first click sorts from the highest, as on every numeric column. The
		// `item.<key>` slots show the formatted text.
		value: (call) => Date.parse(call.finishedAt),
		width: 190,
	},
	{
		title: i18n.baseText('modelUsage.calls.source'),
		key: 'source',
		// The `item.source` slot shows the cell. A key that is no field of the row needs a value.
		value: (call) => call.workflowName ?? '',
		minWidth: 200,
		disableSort: true,
	},
	{
		title: i18n.baseText('modelUsage.calls.model'),
		key: 'model',
		value: (call) => `${call.provider}/${call.model}`,
		minWidth: 180,
	},
	{
		title: i18n.baseText('modelUsage.calls.user'),
		key: 'user',
		// The `item.user` slot shows the cell. A key that is no field of the row needs a value.
		value: (call) => call.userEmail ?? call.accountableUserEmail ?? '',
		minWidth: 160,
		disableSort: true,
	},
	{
		title: i18n.baseText('modelUsage.calls.inputTokens'),
		key: 'inputTokens',
		value: (call) => call.inputTokens,
		width: 120,
		align: 'end',
	},
	{
		title: i18n.baseText('modelUsage.calls.outputTokens'),
		key: 'outputTokens',
		value: (call) => call.outputTokens,
		width: 120,
		align: 'end',
	},
	{
		title: i18n.baseText('modelUsage.calls.duration'),
		key: 'durationMs',
		value: (call) => call.durationMs ?? 0,
		width: 100,
		align: 'end',
	},
	{
		title: i18n.baseText('modelUsage.calls.cost'),
		key: 'estimatedCostUsd',
		width: 110,
		align: 'end',
	},
];

type SortKey = CallsPage['sortBy'];

function isSortKey(value: string): value is SortKey {
	return MODEL_USAGE_CALL_SORT_KEYS.some((key) => key === value);
}

const sortBy = computed<TableOptions['sortBy']>(() => [
	{ id: props.page.sortBy, desc: props.page.sortOrder === 'desc' },
]);

function onSortBy(value: TableOptions['sortBy']) {
	const [sort] = value;
	// A third click on a header clears the sort. The newest calls come first again.
	if (!sort || !isSortKey(sort.id)) {
		emit('update:page', { skip: 0, sortBy: 'finishedAt', sortOrder: 'desc' });
		return;
	}
	emit('update:page', { skip: 0, sortBy: sort.id, sortOrder: sort.desc ? 'desc' : 'asc' });
}

function onPage(page: number) {
	emit('update:page', { skip: page * props.page.take });
}

function onItemsPerPage(take: number) {
	emit('update:page', { skip: 0, take });
}
</script>

<template>
	<N8nDataTableServer
		:sort-by="sortBy"
		:page="page.skip / page.take"
		:items-per-page="page.take"
		:page-sizes="[...CALLS_PAGE_SIZES]"
		:headers="headers"
		:items="calls.items"
		:items-length="calls.count"
		item-value="callId"
		:loading="loading"
		:class="$style.table"
		data-test-id="model-usage-calls"
		@update:sort-by="onSortBy"
		@update:page="onPage"
		@update:items-per-page="onItemsPerPage"
	>
		<template #[`item.finishedAt`]="{ item }">{{ formatDateTime(item.finishedAt) }}</template>
		<template #[`item.inputTokens`]="{ item }">{{ formatCount(item.inputTokens) }}</template>
		<template #[`item.outputTokens`]="{ item }">{{ formatCount(item.outputTokens) }}</template>
		<template #[`item.durationMs`]="{ item }">
			<template v-if="item.durationMs !== null">{{ formatSeconds(item.durationMs) }}</template>
		</template>
		<template #[`item.source`]="{ item }">
			<ModelUsageCallSource :call="item" />
		</template>
		<!-- A production run has no user. The publisher of its workflow pays for it. -->
		<template #[`item.user`]="{ item }">
			<div v-if="!item.userEmail && item.accountableUserEmail" :class="$style.stack">
				<N8nText step="sm">{{ item.accountableUserEmail }}</N8nText>
				<N8nText step="xs" color="text-light">
					{{ i18n.baseText('modelUsage.calls.publisher') }}
				</N8nText>
			</div>
			<template v-else>{{ item.userEmail }}</template>
		</template>
		<template #[`item.estimatedCostUsd`]="{ item }">
			<N8nText v-if="item.estimatedCostUsd === null" step="sm" color="text-light">
				{{ i18n.baseText('modelUsage.cost.unknown') }}
			</N8nText>
			<template v-else>{{ formatUsd(item.estimatedCostUsd) }}</template>
		</template>
	</N8nDataTableServer>
</template>

<style lang="scss" module>
/* Each digit keeps one width, so the numeric columns do not shift between pages. */
.table {
	font-variant-numeric: tabular-nums;
}

.stack {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
}
</style>
