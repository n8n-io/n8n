<script setup lang="ts" generic="T = string, D = never">
import { useCssModule } from 'vue';

import N8nLoading from '../N8nLoading';
import type {
	DropdownMenuItemProps,
	DropdownMenuSearchMode,
	DropdownMenuSlots,
} from './DropdownMenu.types';
import N8nDropdownMenuItem from './DropdownMenuItem.vue';
import N8nDropdownMenuLoadMore from './DropdownMenuLoadMore.vue';

defineOptions({ name: 'N8nDropdownMenuItems' });

withDefaults(
	defineProps<{
		items: Array<DropdownMenuItemProps<T, D>>;
		loading?: boolean;
		loadingItemCount?: number;
		hasMore?: boolean;
		loadingMore?: boolean;
		emptyText?: string;
		highlightedIndex?: number;
		openSubMenuIndex?: number;
		getItemDomId?: (index: number) => string;
		onItemHover?: (index: number) => void;
		disablePointerFocus?: boolean;
		searchMode?: DropdownMenuSearchMode;
	}>(),
	{
		loading: false,
		loadingItemCount: 3,
		hasMore: false,
		loadingMore: false,
		emptyText: 'No items',
		highlightedIndex: -1,
		openSubMenuIndex: -1,
		searchMode: 'internal',
	},
);

const emit = defineEmits<{
	select: [value: T];
	search: [searchTerm: string, itemId: T];
	'submenu:toggle': [index: number, open: boolean];
	'item-mouseup': [item: DropdownMenuItemProps<T, D>];
	'load-more': [itemId?: T];
}>();

const slots =
	defineSlots<
		Pick<
			DropdownMenuSlots<T, D>,
			'loading' | 'empty' | 'item' | 'item-leading' | 'item-label' | 'item-trailing'
		>
	>();

const $style = useCssModule();
</script>

<template>
	<div :class="$style['items-container']" data-menu-items>
		<template v-if="loading">
			<slot name="loading">
				<N8nLoading
					v-for="i in loadingItemCount"
					:key="i"
					:rows="1"
					:class="$style['loading-item']"
					variant="p"
				/>
			</slot>
		</template>
		<template v-else-if="items.length === 0">
			<slot name="empty">
				<div :class="$style['empty-state']">{{ emptyText }}</div>
			</slot>
		</template>
		<template v-else>
			<!-- @vue-expect-error The item id type has no bound, but Vue types `key` as `PropertyKey`. -->
			<template v-for="(item, index) in items" :key="item.id">
				<slot name="item" :item="item">
					<N8nDropdownMenuItem
						v-bind="item"
						:html-id="getItemDomId?.(index)"
						:highlighted="highlightedIndex === index"
						:sub-menu-open="openSubMenuIndex === index"
						:disable-pointer-focus="disablePointerFocus"
						:search-mode="searchMode"
						:divided="item.divided && index > 0"
						@select="emit('select', $event)"
						@search="(term: string, itemId: T) => emit('search', term, itemId)"
						@load-more="(itemId: T) => emit('load-more', itemId)"
						@update:sub-menu-open="(open: boolean) => emit('submenu:toggle', index, open)"
						@pointermove="onItemHover?.(index)"
						@mouseup="emit('item-mouseup', item)"
					>
						<template v-if="slots['item-leading']" #item-leading="slotProps">
							<slot name="item-leading" v-bind="slotProps" />
						</template>
						<template v-if="slots['item-label']" #item-label="slotProps">
							<slot name="item-label" v-bind="slotProps" />
						</template>
						<template v-if="slots['item-trailing']" #item-trailing="slotProps">
							<slot name="item-trailing" v-bind="slotProps" />
						</template>
					</N8nDropdownMenuItem>
				</slot>
			</template>
			<N8nDropdownMenuLoadMore
				v-if="hasMore"
				:item-count="items.length"
				:loading="loadingMore"
				@load-more="emit('load-more')"
			/>
		</template>
	</div>
</template>

<style module lang="scss">
.items-container {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	padding: var(--spacing--4xs);
}

.loading-item div {
	height: var(--spacing--xl);
}

.empty-state {
	padding: var(--spacing--2xs) var(--spacing--xs);
	color: var(--color--text--tint-1);
	font-size: var(--font-size--sm);
	text-align: center;
}
</style>
