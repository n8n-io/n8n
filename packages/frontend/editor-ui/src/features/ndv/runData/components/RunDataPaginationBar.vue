<script setup lang="ts">
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { N8nPagination, N8nSelect2, type SelectValue } from '@n8n/design-system';

const { pageSize, total, currentPage } = defineProps<{
	pageSize: number;
	total: number;
	currentPage: number;
}>();

const emit = defineEmits<{ 'update:current-page': [number]; 'update:page-size': [number] }>();

const i18n = useI18n();
const pageSizes = [1, 10, 25, 50, 100];

const pageSizeItems = computed(() => [
	...pageSizes.map((size) => ({ value: size, label: String(size) })),
	{ value: total, label: i18n.baseText('ndv.output.all') },
]);

function onPageSizeChange(value: SelectValue | undefined) {
	if (typeof value === 'number') {
		emit('update:page-size', value);
	}
}
</script>

<template>
	<div :class="$style.pagination" data-test-id="ndv-data-pagination">
		<N8nPagination
			hide-on-single-page
			:page="currentPage"
			:items-per-page="pageSize"
			:total="total"
			:show-total="false"
			:show-sizes="false"
			@update:page="(value: number) => emit('update:current-page', value)"
		/>

		<div :class="$style.pageSizeSelector">
			<span :class="$style.pageSizePrefix">{{ i18n.baseText('ndv.output.pageSize') }}</span>
			<N8nSelect2
				size="mini"
				:model-value="pageSize"
				:items="pageSizeItems"
				menu-width="content"
				:class="$style.pageSizeSelect"
				@update:model-value="onPageSizeChange"
			/>
		</div>
	</div>
</template>

<style lang="scss" module>
.pagination {
	width: 100%;
	display: flex;
	justify-content: space-between;
	align-items: center;
	padding: 5px;
	overflow-y: hidden;
	flex-shrink: 0;
	flex-grow: 0;
}

.pageSizeSelector {
	display: flex;
	align-items: stretch;
	text-transform: capitalize;
	max-width: 150px;
	flex: 0 1 auto;
}

.pageSizePrefix {
	flex-shrink: 0;
	font-size: var(--font-size--2xs);
	border: var(--border);
	border-right: none;
	display: flex;
	align-items: center;
	padding: 0 var(--spacing--3xs);
	background-color: var(--input--color--background);
	border-bottom-left-radius: var(--input--radius, var(--radius));
	border-top-left-radius: var(--input--radius, var(--radius));
	color: var(--color--text);
	white-space: nowrap;
}

.pageSizeSelector .pageSizeSelect {
	min-width: 0;
	flex: 1 1 auto;
	border-top-left-radius: 0;
	border-bottom-left-radius: 0;
}
</style>
