<script lang="ts" setup>
import { computed, inject } from 'vue';
import { N8nButton, N8nIcon, N8nText } from '@n8n/design-system';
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
				<N8nButton
					v-if="column.label && columnSorts(column).length"
					variant="ghost"
					size="xsmall"
					:class="[$style.sortButton, { [$style.sortButtonActive]: activeSort(column) }]"
					:aria-label="sortLabel(column)"
					:data-test-id="`resources-list-sort-${column.key}`"
					@click="onSort(column)"
				>
					<span :class="$style.sortButtonContent">
						<N8nText size="small" :class="$style.label">{{ column.label }}</N8nText>
						<N8nIcon
							v-if="activeSort(column)"
							:icon="activeSort(column)?.direction === 'ascending' ? 'arrow-up' : 'arrow-down'"
							size="xsmall"
							:class="$style.sortIcon"
						/>
					</span>
				</N8nButton>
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
	--button--color: var(--text-color--subtle);

	min-width: 0;
	max-width: 100%;
	// The button padding moves the label; pull it back in line with the column below.
	margin-inline-start: calc(-1 * var(--spacing--2xs));
	// Keep the heading row as tall as the plain labels make it.
	margin-block: calc(-1 * var(--spacing--4xs));

	&:hover,
	&.sortButtonActive {
		--button--color: var(--text-color);
	}
}

.sortButtonContent {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	min-width: 0;
}

.sortIcon {
	flex-shrink: 0;
}

.count {
	font-variant-numeric: tabular-nums;
}
</style>
