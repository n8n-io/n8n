<script setup lang="ts" generic="T extends { id: string; name: string; icon?: IconOrEmoji | null }">
import { computed } from 'vue';
import {
	N8nButton,
	N8nIcon,
	N8nInput,
	N8nSelectedItemsInfo,
	N8nText,
	type IconOrEmoji,
} from '@n8n/design-system';
import { N8nDataTableServer, type TableHeader } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';

export type LimitPolicyProjectsColumn = {
	key: string;
	label: string;
	align?: 'start' | 'end' | 'center';
};

const props = withDefaults(
	defineProps<{
		rows: T[];
		columns?: LimitPolicyProjectsColumn[];
		loading?: boolean;
		hasMore?: boolean;
	}>(),
	{ columns: () => [], loading: false, hasMore: false },
);

const selected = defineModel<string[]>('selected', { default: () => [] });
const search = defineModel<string>('search', { default: '' });

const emit = defineEmits<{ 'load-more': [] }>();

defineSlots<{
	cell?: (props: { row: T; column: LimitPolicyProjectsColumn }) => unknown;
	'bulk-actions'?: (props: { selectedIds: string[] }) => unknown;
	empty?: () => unknown;
}>();

const i18n = useI18n();

const hasAnyIcon = computed(() => props.rows.some((row) => Boolean(row.icon)));

const headers = computed<Array<TableHeader<T>>>(() => [
	{
		title: i18n.baseText('generic.project'),
		key: 'name',
		disableSort: true,
		value: (row: T) => row.name,
	},
	...props.columns.map((column) => ({
		title: column.label,
		key: column.key,
		align: column.align,
		disableSort: true,
		value: () => undefined,
	})),
]);

function slotName(key: string): string {
	return `item.${key}`;
}

function onClearSelection() {
	selected.value = [];
}
</script>

<template>
	<N8nInput
		v-model="search"
		clearable
		:placeholder="i18n.baseText('executionLimits.projectsTable.search.placeholder')"
	/>
	<div :class="$style['table-container']">
		<N8nDataTableServer
			v-model:selection="selected"
			show-select
			item-value="id"
			:pagination="false"
			:items-length="rows.length"
			:loading="loading"
			:headers="headers"
			:items="rows"
			:row-label="(row: T) => row.name"
		>
			<template #[`item.name`]="{ item }">
				<span :class="$style.project">
					<span v-if="hasAnyIcon" aria-hidden="true" :class="$style.icon">
						<template v-if="item.icon">
							<span v-if="item.icon.type === 'emoji'" :class="$style.emoji">{{
								item.icon.value
							}}</span>
							<N8nIcon
								v-else
								:icon="item.icon.value"
								:color="item.icon.color ?? 'text-base'"
								size="small"
							/>
						</template>
					</span>
					<N8nText>{{ item.name }}</N8nText>
				</span>
			</template>
			<template v-for="column in columns" :key="column.key" #[slotName(column.key)]="{ item }">
				<slot name="cell" :row="item" :column="column" />
			</template>
			<template v-if="$slots.empty && rows.length === 0 && !loading" #cover>
				<div :class="$style.empty">
					<slot name="empty" />
				</div>
			</template>
		</N8nDataTableServer>
		<N8nButton
			v-if="hasMore"
			:label="i18n.baseText('executionLimits.projectsTable.loadMore')"
			:loading="loading"
			@click="!loading && emit('load-more')"
		/>
		<N8nSelectedItemsInfo
			:class="$style['selection-bar']"
			:selected-count="selected.length"
			@clear-selection="onClearSelection"
		>
			<template #actions>
				<span :class="$style['bulk-actions']">
					<slot name="bulk-actions" :selected-ids="[...selected]" />
				</span>
			</template>
		</N8nSelectedItemsInfo>
	</div>
</template>

<style module lang="scss">
.project {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
	min-width: 0;
}

.icon {
	display: inline-flex;
	flex-shrink: 0;
	align-items: center;
	justify-content: center;
	width: var(--spacing--md);
	height: var(--spacing--md);
}

.emoji {
	font-size: var(--font-size--2xs);
	line-height: 1;
}

.empty {
	display: flex;
	align-items: center;
	min-height: var(--spacing--2xl);
	padding: 0 var(--spacing--sm);
}

.bulk-actions {
	display: contents;
}

.table-container .selection-bar {
	position: sticky;
	bottom: var(--spacing--3xl);
	left: auto;
	transform: none;
	width: fit-content;
	margin: 0 auto;
}
</style>
