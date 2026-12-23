<script setup lang="ts" generic="T = string, D = never">
import { useDebounceFn } from '@vueuse/core';
import {
	computed,
	inject,
	nextTick,
	onBeforeUnmount,
	ref,
	useId,
	watch,
	watchPostEffect,
} from 'vue';

import { useDeferredLoading } from '../../composables/useDeferredLoading';
import { useScrollEdges } from '../../composables/useScrollEdges';
import { useI18n } from '../../composables/useI18n';
import {
	DropdownMenuExternalNavigationKey,
	type DropdownMenuExternalNavigationController,
	type DropdownMenuItemProps,
	type DropdownMenuSearchMode,
	type DropdownMenuSlots,
} from './DropdownMenu.types';
import {
	getItemDomId as getSearchableItemDomId,
	getNextValidIndex,
	hasSubMenu,
	isInputCursorAtEnd,
	isInputCursorAtStart,
	isNavigableItem,
	scrollHighlightedItemIntoView,
} from './DropdownMenu.utils';
import N8nDropdownMenuSearch from './DropdownMenuSearch.vue';
import { useDropdownFooterNavigation } from './composables/useDropdownFooterNavigation';

defineOptions({ name: 'N8nDropdownMenuSearchableContent' });

const props = withDefaults(
	defineProps<{
		open: boolean;
		loading?: boolean;
		items: Array<DropdownMenuItemProps<T, D>>;
		searchPlaceholder?: string;
		searchDebounce?: number;
		searchMode?: DropdownMenuSearchMode;
		menuId?: string;
		isSubMenu?: boolean;
		/**
		 * Highlights the first navigable item when the content opens, as a keyboard-opened
		 * sub-menu must. The intent survives until an item can take it, so children that
		 * arrive after opening (async loading) still get the highlight.
		 */
		highlightFirstItemOnOpen?: boolean;
	}>(),
	{
		loading: false,
		searchDebounce: 0,
		searchMode: 'internal',
		menuId: undefined,
		isSubMenu: false,
		highlightFirstItemOnOpen: false,
	},
);

const { t } = useI18n();
const searchPlaceholder = computed(
	() => props.searchPlaceholder ?? t('dropdownMenu.searchPlaceholder'),
);

const emit = defineEmits<{
	select: [value: T];
	search: [searchTerm: string, itemId?: T];
	close: [];
	back: [];
	'submenu:toggle': [itemId: T, open: boolean];
}>();

const slots = defineSlots<
	Pick<DropdownMenuSlots<T, D>, 'search-prefix' | 'search-suffix' | 'footer'> & {
		default?: (props: {
			showLoading: boolean;
			highlightedIndex: number;
			openSubMenuIndex: number;
			onSubMenuOpenChange: (index: number, open: boolean) => void;
			onItemHover: (index: number) => void;
			resetNavigation: () => void;
			getItemDomId: (index: number) => string;
		}) => void;
	}
>();

const itemsContainerRef = ref<HTMLElement | null>(null);
const { scrollMaskAttrs } = useScrollEdges(itemsContainerRef, { axis: 'vertical' });
const searchRef = ref<{ focus: (options?: FocusOptions) => void } | null>(null);
const searchTerm = ref('');
const openSubMenuIndex = ref(-1);
const instanceId = useId();
const externalNavigation = inject(DropdownMenuExternalNavigationKey, null);
let searchSequence = 0;
let unregisterExternalNavigation: (() => void) | undefined;

const { showLoading } = useDeferredLoading({
	loading: () => props.loading,
	hasItems: () => props.items.length > 0,
});
// Only visible rows can take the highlight. The footer stays available during loading.
const navigableItems = computed(() => (showLoading.value ? [] : props.items));
const highlightedIndex = ref(-1);
const {
	footer: footerRef,
	actions: footerActions,
	activeAction: activeFooterAction,
	activeId: activeFooterId,
} = useDropdownFooterNavigation();
// A first-item highlight that found no navigable item yet; applied when items change.
let firstItemHighlightPending = false;

const refocusNavigationTarget = () => {
	if (props.searchMode === 'external') {
		externalNavigation?.focusTarget();
	} else {
		searchRef.value?.focus({ preventScroll: true });
	}
};

const scrollHighlightedItem = () => {
	scrollHighlightedItemIntoView(itemsContainerRef.value);
	// Reka/browser focus work can reset the scroll after Vue's update,
	// so re-apply it on the next frame.
	requestAnimationFrame(() => {
		if (!props.open) return;
		scrollHighlightedItemIntoView(itemsContainerRef.value);
		refocusNavigationTarget();
	});
};

const navigate = async (direction: 'up' | 'down') => {
	closeOpenSubMenu();
	firstItemHighlightPending = false;

	const step = direction === 'down' ? 1 : -1;
	if (activeFooterAction.value) {
		const index = footerActions.value.indexOf(activeFooterAction.value);
		const nextAction = footerActions.value[index + step];
		if (nextAction) {
			activeFooterAction.value = nextAction;
		} else if (direction === 'up') {
			const lastItem = navigableItems.value.findLastIndex(isNavigableItem);
			if (lastItem >= 0) {
				activeFooterAction.value = undefined;
				highlightedIndex.value = lastItem;
			}
		}
	} else {
		const nextIndex = getNextValidIndex(navigableItems.value, highlightedIndex.value, step);
		if (direction === 'down' && nextIndex === highlightedIndex.value && footerActions.value[0]) {
			highlightedIndex.value = -1;
			activeFooterAction.value = footerActions.value[0];
		} else {
			highlightedIndex.value = nextIndex;
		}
	}

	await nextTick();
	scrollHighlightedItem();
};

const openHighlightedSubMenu = (): boolean => {
	if (highlightedIndex.value < 0) return false;

	const item = navigableItems.value[highlightedIndex.value];
	if (item && !item.disabled && hasSubMenu(item)) {
		handleSubMenuOpenChange(highlightedIndex.value, true);
		return true;
	}

	return false;
};

const resetHighlightedItem = () => {
	highlightedIndex.value = -1;
	activeFooterAction.value = undefined;
};

const updateHighlightedItem = (
	newItems: Array<DropdownMenuItemProps<T, D>>,
	oldItems: Array<DropdownMenuItemProps<T, D>>,
) => {
	if (highlightedIndex.value < 0) return;

	const highlightedItem = oldItems[highlightedIndex.value];
	const newIndex = newItems.findIndex((item) => item.id === highlightedItem?.id);
	highlightedIndex.value = isNavigableItem(newItems[newIndex]) ? newIndex : -1;
};

const debouncedEmitSearch = useDebounceFn((term: string, sequence: number) => {
	if (sequence === searchSequence) {
		emit('search', term);
	}
}, props.searchDebounce);

const handleSearchUpdate = async (value: string) => {
	searchTerm.value = value;
	searchSequence++;
	await debouncedEmitSearch(value, searchSequence);
};

const resetSearch = () => {
	searchSequence++;

	if (searchTerm.value === '') return;

	searchTerm.value = '';
	emit('search', '');
};

const resetNavigation = () => {
	resetHighlightedItem();
	firstItemHighlightPending = false;
	openSubMenuIndex.value = -1;
};

const highlightFirstItem = () => {
	highlightedIndex.value = getNextValidIndex(navigableItems.value, -1, 1);
	activeFooterAction.value = highlightedIndex.value < 0 ? footerActions.value[0] : undefined;
};

const highlightFirstItemWhenAvailable = () => {
	highlightFirstItem();
	firstItemHighlightPending = highlightedIndex.value < 0;
};

const handleSubMenuOpenChange = (index: number, open: boolean) => {
	const item = navigableItems.value[index];
	if (item) {
		emit('submenu:toggle', item.id, open);
	}

	if (open) {
		openSubMenuIndex.value = index;
		resetHighlightedItem();
	} else if (openSubMenuIndex.value === index) {
		openSubMenuIndex.value = -1;
		void nextTick(() => {
			activeFooterAction.value = undefined;
			highlightedIndex.value = index;
			refocusNavigationTarget();
		});
	}
};

const selectHighlightedItem = (): boolean => {
	if (activeFooterAction.value) {
		activeFooterAction.value.click();
		return true;
	}

	if (highlightedIndex.value < 0) return false;

	const item = navigableItems.value[highlightedIndex.value];
	if (!isNavigableItem(item)) return false;

	if (hasSubMenu(item) && !item.selectable) {
		return openHighlightedSubMenu();
	} else {
		emit('select', item.id);
		// Toggle-style rows (keepOpen) stay open on keyboard select, matching click.
		if (!item.keepOpen) emit('close');
		return true;
	}
};

const closeOpenSubMenu = () => {
	if (openSubMenuIndex.value >= 0) {
		handleSubMenuOpenChange(openSubMenuIndex.value, false);
	}
};

const handleItemHover = (index: number) => {
	const item = navigableItems.value[index];
	if (!isNavigableItem(item)) return;

	firstItemHighlightPending = false;
	activeFooterAction.value = undefined;
	highlightedIndex.value = index;
	externalNavigation?.activate(externalNavigationController);

	requestAnimationFrame(() => {
		refocusNavigationTarget();
	});
};

const handleFooterPointerMove = (event: PointerEvent) => {
	if (event.pointerType !== 'mouse') return;
	const path = event.composedPath();
	const action = footerActions.value.find((item) => path.includes(item));
	if (!action) return;

	event.preventDefault();
	firstItemHighlightPending = false;
	highlightedIndex.value = -1;
	activeFooterAction.value = action;
	externalNavigation?.activate(externalNavigationController);

	// Leaving a result can move focus to the menu content in Reka.
	requestAnimationFrame(() => {
		if (props.open && activeFooterAction.value === action) refocusNavigationTarget();
	});
};

const getItemDomId = (index: number) => getSearchableItemDomId(instanceId, index);

const activeDescendantId = ref<string>();

watchPostEffect(() => {
	const index = highlightedIndex.value;
	if (index < 0) {
		activeDescendantId.value = activeFooterId.value;
		return;
	}

	const item = navigableItems.value[index];
	const id = getItemDomId(index);
	if (!item || !hasSubMenu(item)) {
		activeDescendantId.value = item ? id : undefined;
		return;
	}

	// Read Reka's trigger ID after the rows update. Filtering can move the trigger.
	activeDescendantId.value = itemsContainerRef.value?.querySelector(
		`[data-searchable-item-id="${CSS.escape(id)}"]`,
	)?.id;
});

const handleSearchKeydown = (event: KeyboardEvent) => {
	if (event.isComposing || event.keyCode === 229) return;
	if (footerRef.value && event.composedPath().includes(footerRef.value)) return;

	switch (event.key) {
		case 'Escape':
			event.preventDefault();
			emit('close');
			break;

		case 'Tab':
			emit('close');
			break;

		case 'ArrowDown':
			event.preventDefault();
			void navigate('down');
			break;

		case 'ArrowUp':
			event.preventDefault();
			if (highlightedIndex.value > 0 || activeFooterAction.value) {
				void navigate('up');
			}
			break;

		case 'ArrowRight':
			if (!(event.target instanceof HTMLInputElement) || isInputCursorAtEnd(event)) {
				event.preventDefault();
				openHighlightedSubMenu();
			}
			break;

		case 'ArrowLeft':
			if (!(event.target instanceof HTMLInputElement) || isInputCursorAtStart(event)) {
				event.preventDefault();
				closeOpenSubMenu();
			}
			break;

		case 'Enter':
			event.preventDefault();
			selectHighlightedItem();
			break;
	}
};

const handleExternalKeydown = (event: KeyboardEvent): boolean => {
	if (props.searchMode !== 'external' || !props.open) return false;
	if (event.isComposing || event.keyCode === 229) return false;

	switch (event.key) {
		case 'ArrowDown':
			if (!footerActions.value.length && !navigableItems.value.some(isNavigableItem)) return false;
			event.preventDefault();
			void navigate('down');
			return true;

		case 'ArrowUp':
			if (highlightedIndex.value < 0 && !activeFooterAction.value) return false;
			event.preventDefault();
			if (highlightedIndex.value > 0 || activeFooterAction.value) void navigate('up');
			return true;

		case 'ArrowRight':
			if (!openHighlightedSubMenu()) return false;
			event.preventDefault();
			return true;

		case 'ArrowLeft':
			if (!props.isSubMenu) return false;
			event.preventDefault();
			emit('back');
			return true;

		case 'Enter':
			if (!selectHighlightedItem()) return false;
			event.preventDefault();
			return true;

		default:
			return false;
	}
};

const externalNavigationController: DropdownMenuExternalNavigationController = {
	handleExternalKeydown,
	highlightFirstItem,
	getActiveDescendantId: () => activeDescendantId.value,
};

const registerExternalNavigation = () => {
	if (unregisterExternalNavigation || !externalNavigation) return;
	unregisterExternalNavigation = externalNavigation.register(externalNavigationController);
};

const unregisterNavigation = () => {
	unregisterExternalNavigation?.();
	unregisterExternalNavigation = undefined;
};

watch(
	() => props.open,
	(open) => {
		if (open) {
			if (props.highlightFirstItemOnOpen) highlightFirstItemWhenAvailable();
			void nextTick(() => {
				refocusNavigationTarget();
			});
		} else {
			resetNavigation();
			resetSearch();
		}
	},
	{ immediate: true },
);

watch(
	[() => props.open, () => props.searchMode],
	([open, searchMode]) => {
		if (open && searchMode === 'external') {
			registerExternalNavigation();
		} else {
			unregisterNavigation();
		}
	},
	{ immediate: true },
);

watch(activeDescendantId, () => {
	if (props.searchMode === 'external' && props.open) {
		externalNavigation?.syncActiveDescendant();
	}
});

watch(navigableItems, (newItems, oldItems) => {
	updateHighlightedItem(newItems, oldItems);
	if (firstItemHighlightPending && highlightedIndex.value < 0) highlightFirstItemWhenAvailable();
});

onBeforeUnmount(unregisterNavigation);

defineExpose({ resetNavigation, highlightFirstItem });
</script>

<template>
	<div
		:class="$style.content"
		:data-footer-highlighted="activeFooterAction ? '' : undefined"
		@keydown.capture="handleSearchKeydown"
	>
		<N8nDropdownMenuSearch
			v-if="searchMode === 'internal'"
			ref="searchRef"
			:model-value="searchTerm"
			:placeholder="searchPlaceholder"
			:aria-active-descendant="activeDescendantId"
			:aria-controls="menuId"
			@update:model-value="handleSearchUpdate"
		>
			<template v-if="slots['search-prefix']" #search-prefix>
				<slot name="search-prefix" />
			</template>
			<template v-if="slots['search-suffix']" #search-suffix>
				<slot name="search-suffix" />
			</template>
		</N8nDropdownMenuSearch>

		<div ref="itemsContainerRef" :class="$style.items" v-bind="scrollMaskAttrs">
			<slot
				:show-loading="showLoading"
				:highlighted-index="highlightedIndex"
				:open-sub-menu-index="openSubMenuIndex"
				:on-sub-menu-open-change="handleSubMenuOpenChange"
				:on-item-hover="handleItemHover"
				:reset-navigation="resetHighlightedItem"
				:get-item-dom-id="getItemDomId"
			/>
		</div>
		<div
			v-if="slots.footer"
			ref="footerRef"
			:class="$style.footer"
			@pointermove.capture="handleFooterPointerMove"
		>
			<slot name="footer" />
		</div>
	</div>
</template>

<style module lang="scss">
@use '../../css/mixins/mixins' as scrollbar-mixins;

.content {
	display: flex;
	flex-direction: column;
	min-height: 0;
	max-height: inherit;

	// The first row is empty when the search input is external.
	&:has(> .footer) {
		display: grid;
		grid-template-rows: auto minmax(var(--height--2xl), 1fr) auto;
	}
}

/** Match the items inset, and divide the footer from the list across the full width **/
.footer {
	grid-row: 3;
	padding: var(--spacing--4xs);
	overflow-y: auto;
	overscroll-behavior: contain;
	border-top: var(--border);
	@include scrollbar-mixins.hoverable-scroll-bar;
}

.items {
	grid-row: 2;
	min-height: 0;
	overflow-y: auto;
	scrollbar-width: none;
	@include scrollbar-mixins.scroll-mask-when-y;

	&::-webkit-scrollbar {
		display: none;
	}
}
</style>
