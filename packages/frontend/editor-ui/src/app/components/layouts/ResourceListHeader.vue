<script lang="ts" setup>
import { computed, inject } from 'vue';
import { N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import ResourceListRow from './ResourceListRow.vue';
import {
	type ResourceListColumn,
	type ResourceListColumnSort,
	ResourceListColumnsKey,
	ResourceListSortKey,
	nextColumnSort,
} from './resourceListColumns';

defineProps<{
	/** Number of resources in the list. It shows next to the first column heading */
	count?: number;
}>();

const i18n = useI18n();
const injectedColumns = inject(ResourceListColumnsKey, undefined);
const columns = computed(() => injectedColumns?.value ?? []);
const sort = inject(ResourceListSortKey, undefined);

/** The sorts of a column that the list offers */
function columnSorts(column: ResourceListColumn): ResourceListColumnSort[] {
	const options = sort?.options.value ?? [];
	return column.sorts?.filter(({ key }) => options.includes(key)) ?? [];
}

function activeSort(column: ResourceListColumn): ResourceListColumnSort | undefined {
	return columnSorts(column).find(({ key }) => key === sort?.current.value);
}

function sortLabel(column: ResourceListColumn): string {
	const interpolate = { column: column.label ?? '' };
	const direction = activeSort(column)?.direction;
	if (direction === 'ascending') {
		return i18n.baseText('resourcesList.column.sortedAscending', { interpolate });
	}
	if (direction === 'descending') {
		return i18n.baseText('resourcesList.column.sortedDescending', { interpolate });
	}
	return i18n.baseText('resourcesList.column.sortBy', { interpolate });
}

function onSort(column: ResourceListColumn) {
	const next = nextColumnSort(columnSorts(column), sort?.current.value ?? '');
	if (next && next.key !== sort?.current.value) sort?.select(next.key);
}
</script>

<template>
	<div v-if="columns.length" :class="$style.header" data-test-id="resources-list-header">
		<ResourceListRow>
			<template v-for="(column, index) in columns" :key="column.key" #[column.key]>
				<button
					v-if="column.label && columnSorts(column).length"
					type="button"
					:class="[$style.sortButton, { [$style.sortButtonActive]: activeSort(column) }]"
					:aria-label="sortLabel(column)"
					:data-test-id="`resources-list-sort-${column.key}`"
					@click="onSort(column)"
				>
					<N8nText size="small" :class="$style.label">{{ column.label }}</N8nText>
					<N8nIcon
						v-if="activeSort(column)"
						:icon="activeSort(column)?.direction === 'ascending' ? 'arrow-up' : 'arrow-down'"
						size="xsmall"
						:class="$style.sortIcon"
					/>
				</button>
				<N8nText v-else-if="column.label" size="small" color="text-light" :class="$style.label">
					{{ column.label }}
				</N8nText>
				<N8nText
					v-if="index === 0 && count !== undefined"
					size="small"
					color="text-xlight"
					:class="$style.count"
					data-test-id="resources-list-count"
				>
					{{ count }}
				</N8nText>
			</template>
		</ResourceListRow>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';
@use '@n8n/design-system/css/mixins/utils';

.header {
	// Rows have a transparent border, so add it to line the cells up.
	padding: var(--spacing--3xs) calc(var(--spacing--sm) + var(--border-width, 1px));
	border-bottom: var(--border-width, 1px) solid var(--border-color--subtle);
}

.label {
	@include utils.utils-ellipsis;
}

.sortButton {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	min-width: 0;
	padding: 0;
	border: none;
	border-radius: var(--radius--sm);
	background: none;
	color: var(--text-color--subtle);
	font: inherit;
	cursor: pointer;

	&:hover,
	&.sortButtonActive {
		color: var(--text-color);
	}

	@include focus.focus-visible-ring-offset;
}

.sortIcon {
	flex-shrink: 0;
}

.count {
	font-variant-numeric: tabular-nums;
}
</style>
