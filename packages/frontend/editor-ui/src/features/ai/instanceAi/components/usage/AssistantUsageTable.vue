<script lang="ts">
import type { AssistantUsageUser } from '@n8n/api-types';

type MetricKey =
	| 'conversations'
	| 'messages'
	| 'workflowsCreated'
	| 'agentsCreated'
	| 'dataTablesCreated';
export type UsageRow = Pick<AssistantUsageUser, MetricKey | 'inputTokens' | 'outputTokens'>;
</script>

<script setup lang="ts" generic="Row extends UsageRow, SortBy extends string">
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { N8nTooltip } from '@n8n/design-system';
import { N8nDataTableServer, type TableHeader, type TableOptions } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';

import type { AssistantUsageFilter } from '@/features/ai/instanceAi/assistantUsage.api';
import { formatCompactNumber, formatNumber, tokenBreakdown, totalTokens } from './usageFormat';

/** One page of a usage table: the users or the projects. */
const props = defineProps<{
	/** A new filter loads the first page again. */
	filter: AssistantUsageFilter;
	/** Without a sort, the backend uses `defaultSort`. */
	fetchPage: (
		filter: AssistantUsageFilter,
		page: { skip: number; take: number; sortBy?: SortBy },
	) => Promise<{ count: number; data: Row[] }>;
	sortOptions: readonly SortBy[];
	/** The column that the backend sorts by, descending, when the query has no sort. */
	defaultSort: string;
	/** The first column names the row. The `name` slot shows its cell. */
	nameTitle: string;
	nameValue: (row: Row) => string;
	/** Columns after the tokens. */
	extraHeaders?: Array<TableHeader<Row>>;
	rowKey: (row: Row) => string;
	testId: string;
}>();

defineSlots<{
	/** The cell of the first column. */
	name(props: { item: Row }): unknown;
}>();

function isSortOption(value: string): value is SortBy {
	return props.sortOptions.some((option) => option === value);
}

const i18n = useI18n();
const toast = useToast();

const rows = shallowRef<{ count: number; data: Row[] }>({ count: 0, data: [] });
const isLoading = ref(false);
const initialSort = (): TableOptions['sortBy'] => [{ id: props.defaultSort, desc: true }];
const sortBy = ref(initialSort());
const page = ref(0);
const pageSize = ref(10);

// A newer request replaces an older one, so a slow response never overwrites newer data.
let latestRequest = 0;

const metric = (key: MetricKey, width: number): TableHeader<Row> => ({
	title: i18n.baseText(`instanceAi.usage.metric.${key}`),
	key,
	value: (row) => formatNumber(row[key]),
	width,
});

// Widths that fit the headers, so all columns fit a common laptop screen without scrolling.
const headers: Array<TableHeader<Row>> = [
	{ title: props.nameTitle, key: 'name', value: props.nameValue, minWidth: 220, disableSort: true },
	metric('conversations', 120),
	metric('messages', 100),
	metric('workflowsCreated', 140),
	metric('agentsCreated', 120),
	metric('dataTablesCreated', 150),
	{
		title: i18n.baseText('instanceAi.usage.metric.tokens'),
		key: 'tokens',
		value: totalTokens,
		width: 100,
	},
	...(props.extraHeaders ?? []),
];

async function load(): Promise<void> {
	const request = ++latestRequest;
	const [sort] = sortBy.value;
	const sortOption = sort ? `${sort.id}:${sort.desc ? 'desc' : 'asc'}` : undefined;
	isLoading.value = true;
	try {
		const result = await props.fetchPage(props.filter, {
			skip: page.value * pageSize.value,
			take: pageSize.value,
			...(sortOption && isSortOption(sortOption) ? { sortBy: sortOption } : {}),
		});
		if (request === latestRequest) rows.value = result;
	} catch (error) {
		if (request === latestRequest) {
			// The old page belongs to the old filter or sort, so it must not stay on screen.
			rows.value = { count: 0, data: [] };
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
	// A third click on a header clears the sort. The backend then uses its default sort, so the table shows it.
	if (value.length === 0) {
		sortBy.value = initialSort();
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
		:items="rows.data"
		:items-length="rows.count"
		:item-value="rowKey"
		:loading="isLoading"
		:class="$style.table"
		:data-test-id="testId"
	>
		<template #[`item.name`]="{ item }">
			<slot name="name" :item="item" />
		</template>
		<template #[`item.tokens`]="{ item }">
			<N8nTooltip placement="top">
				<template #content>
					<div v-for="line in tokenBreakdown(item)" :key="line">{{ line }}</div>
				</template>
				<span :data-test-id="`${testId}-tokens-${rowKey(item)}`">
					{{ formatCompactNumber(totalTokens(item)) }}
				</span>
			</N8nTooltip>
		</template>
	</N8nDataTableServer>
</template>

<style lang="scss" module>
/* Each digit keeps one width, so the numeric columns do not shift between pages. */
.table {
	font-variant-numeric: tabular-nums;
}
</style>
