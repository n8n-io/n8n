<script setup lang="ts">
import { computed, defineComponent, nextTick, onMounted, ref, useTemplateRef, watch } from 'vue';
import {
	N8nSpinner,
	N8nDialog,
	N8nDialogBody,
	N8nIcon,
	N8nInput,
	N8nRecycleScroller,
	N8nTabs,
	N8nText,
} from '@n8n/design-system';
import type { DialogSize, TabOptions } from '@n8n/design-system';
import { type BaseTextKey, useI18n } from '@n8n/i18n';
import { useDebounceFn } from '@vueuse/core';
import { partitionLast } from '@n8n/utils/sort/partition-last';
import { getDebounceTime } from '@n8n/composables/useDebounce';
import { DEBOUNCE_TIME } from '@/app/constants/durations';
import ToolRow from './ToolRow.vue';
import ToolDetailView from './ToolDetailView.vue';
import ToolSettingsView from './ToolSettingsView.vue';
import {
	CATEGORY_BY_KIND,
	hasToolConnection,
	type FlattenedRow,
	type ToolCategoryKey,
	type ToolConnectionItem,
	type ToolConnectionSettings,
} from './types';

type PickerCreateAction = {
	category?: ToolCategoryKey;
	label: string;
	description?: string;
	testId?: string;
};

const props = withDefaults(
	defineProps<{
		open?: boolean;
		items: ToolConnectionItem[];
		/** Tabs to render, in order. Declared categories show even while empty, unless `hideEmptyCategories`. */
		categories: ToolCategoryKey[];
		/**
		 * Hide every tab except "All" while it has no items, and hide the tab strip
		 * when only "All" is left. For pickers whose categories never fill in late.
		 */
		hideEmptyCategories?: boolean;
		/** The rows have no leading icon, so the create row drops its icon slot to match. */
		iconlessRows?: boolean;
		/**
		 * Keep "All" in the order of `items`. Without it, connected rows move to the top, so a row
		 * that the user adds leaves its place and the list looks unchanged.
		 */
		keepItemOrder?: boolean;
		title?: string;
		searchPlaceholder?: string;
		detailItem?: ToolConnectionItem | null;
		detailMode?: 'detail' | 'settings';
		hideBackButton?: boolean;
		/** Dialog width. Consumers with more tabs (e.g. the n8n Connect section) can widen it. */
		size?: DialogSize;
		showSuggestionFooter?: boolean;
		createAction?: PickerCreateAction;
		createActionLoading?: boolean;
		/** Replace the body with a loading screen, e.g. until the consumer has credentials to match rows against. */
		loading?: boolean;
		emptyMessage?: string;
		noResultsMessage?: string;
		/** Render only the modal body when an owning feature supplies the dialog shell. */
		embedded?: boolean;
		showConnectActions?: boolean;
		/** Show matches from all categories under category headings while searching. */
		groupSearchResults?: boolean;
		/** Keep the list scrollbar visible instead of revealing it on hover. */
		persistentScrollbar?: boolean;
		connectLabel?: (item: ToolConnectionItem) => string;
		connectAriaLabel?: (item: ToolConnectionItem) => string;
		connectedLabel?: (item: ToolConnectionItem) => string;
		categoryLabels?: Partial<Record<ToolCategoryKey, string>>;
	}>(),
	{
		open: false,
		detailItem: null,
		detailMode: 'detail',
		size: 'xlarge',
		showSuggestionFooter: false,
		createAction: undefined,
		createActionLoading: false,
		loading: false,
		emptyMessage: undefined,
		noResultsMessage: undefined,
		embedded: false,
		showConnectActions: false,
		groupSearchResults: false,
		persistentScrollbar: false,
		hideEmptyCategories: false,
		iconlessRows: false,
		keepItemOrder: false,
	},
);

const emit = defineEmits<{
	'update:open': [value: boolean];
	'update:searchQuery': [value: string];
	'update:detailItem': [value: ToolConnectionItem | null];
	disconnect: [item: ToolConnectionItem];
	save: [item: ToolConnectionItem, settings?: ToolConnectionSettings];
	'select-credential': [item: ToolConnectionItem, authType: string, credentialId: string];
	'credential-dropdown-open': [item: ToolConnectionItem];
	'first-credential-connect': [item: ToolConnectionItem];
	'new-credential-connect': [item: ToolConnectionItem];
	'open-detail': [item: ToolConnectionItem];
	connect: [item: ToolConnectionItem];
	create: [category: ToolCategoryKey];
}>();

const i18n = useI18n();
const modalTitle = computed(() => props.title ?? i18n.baseText('tools.connection.title'));
const containerComponent = computed(() => (props.embedded ? 'div' : N8nDialog));
// Embedded mode is not a dialog. Skip N8nDialogBody so the panel has no dialog padding.
const SlotOnly = defineComponent({
	name: 'SlotOnly',
	setup(_, { slots }) {
		return () => slots.default?.();
	},
});
const bodyComponent = computed(() => (props.embedded ? SlotOnly : N8nDialogBody));
const containerProps = computed(() =>
	props.embedded
		? {}
		: {
				open: props.open,
				size: props.size,
				header: props.detailItem ? '' : modalTitle.value,
				showCloseButton: !props.detailItem,
				'aria-label': modalTitle.value,
			},
);
const searchPlaceholder = computed(
	() => props.searchPlaceholder ?? i18n.baseText('tools.connection.search.placeholder'),
);

const ITEM_HEIGHT = 58;

const searchQuery = ref('');
const debouncedSearchQuery = ref('');
const setDebouncedSearch = useDebounceFn((value: string) => {
	debouncedSearchQuery.value = value;
	emit('update:searchQuery', value);
}, getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));
watch(searchQuery, (value) => {
	void setDebouncedSearch(value);
});

const activeCategory = ref<ToolCategoryKey>(props.categories[0] ?? 'connected');
const isMcpCategory = computed(() => activeCategory.value === 'mcp');

const searchInputRef = useTemplateRef('searchInputRef');
const scrollerRef = useTemplateRef('scrollerRef');

function focusSearchInput() {
	void nextTick(() => {
		searchInputRef.value?.focus();
	});
}

/**
 * Search text and active tab live as long as this component, which a consumer
 * mounts for exactly one modal session — so stepping aside for a follow-up
 * dialog leaves them intact. The scroll offset does not survive on its own:
 * the dialog content unmounts while hidden, so carry it across by hand.
 */
const savedScrollTop = ref(0);

watch(
	() => props.open,
	async (isOpen) => {
		if (!isOpen) {
			savedScrollTop.value = scrollerRef.value?.scrollTop ?? 0;
			return;
		}
		focusSearchInput();
		await nextTick();
		scrollerRef.value?.scrollTo(savedScrollTop.value);
	},
);

onMounted(() => {
	if (props.open) {
		focusSearchInput();
	}
});

watch(
	() => props.loading,
	(isLoading) => {
		// The search input is not rendered while loading.
		if (!isLoading && props.open) focusSearchInput();
	},
);

const normalizedSearchQuery = computed(() => debouncedSearchQuery.value.trim());
const hasActiveSearch = computed(() => normalizedSearchQuery.value.length > 0);
const isGroupedSearch = computed(() => props.groupSearchResults && hasActiveSearch.value);

function matchesQuery(item: ToolConnectionItem): boolean {
	if (!normalizedSearchQuery.value) return true;
	const query = normalizedSearchQuery.value.toLowerCase();
	return (
		item.title.toLowerCase().includes(query) ||
		(item.description ?? '').toLowerCase().includes(query)
	);
}

const hasConnectedTab = computed(() => props.categories.includes('connected'));

function categoryOf(item: ToolConnectionItem): ToolCategoryKey {
	return item.category ?? CATEGORY_BY_KIND[item.kind];
}

/**
 * "All" ranks connected tools first, then those backed by n8n credits, then the
 * rest — so the most immediately usable tools sit on top. Lower rank sorts first.
 */
function allSortRank(item: ToolConnectionItem): number {
	if (hasToolConnection(item.status)) return 0;
	if (item.freeCredits) return 1;
	return 2;
}

function isRestrictedItem(item: ToolConnectionItem): boolean {
	return item.kind === 'node' && item.restriction !== undefined;
}

/** Node types that also have a row in the Gateway credits tab. */
const gatewayNodeTypeNames = computed(
	() =>
		new Set(
			props.items.flatMap((item) =>
				item.kind === 'node' && categoryOf(item) === 'n8n-connect' ? [item.nodeTypeName] : [],
			),
		),
);

/**
 * A gateway-eligible node has a second, plain row for users who bring their own
 * credential. Its own tab keeps that row, but "All" shows the node only once.
 */
function isGatewayDuplicate(item: ToolConnectionItem): boolean {
	return (
		item.kind === 'node' &&
		categoryOf(item) !== 'n8n-connect' &&
		!hasToolConnection(item.status) &&
		gatewayNodeTypeNames.value.has(item.nodeTypeName)
	);
}

function itemsForCategory(category: ToolCategoryKey): ToolConnectionItem[] {
	// Stable sort keeps each bucket in its original order (Array.sort is stable).
	if (category === 'all') {
		const allItems = props.items.filter(
			(item) => !isGatewayDuplicate(item) && categoryOf(item) !== 'recommended',
		);
		return props.keepItemOrder
			? allItems
			: allItems.sort((a, b) => allSortRank(a) - allSortRank(b));
	}
	if (category === 'connected') return props.items.filter((item) => hasToolConnection(item.status));
	const categoryItems = props.items.filter(
		(item) =>
			categoryOf(item) === category &&
			(hasConnectedTab.value ? !hasToolConnection(item.status) : true),
	);
	// Connectors on Gateway credits come first, as "All" ranks them, so they need no scrolling.
	return category === 'mcp'
		? partitionLast(categoryItems, (item) => !item.freeCredits)
		: categoryItems;
}

const countByCategory = computed<Record<string, number>>(() => {
	const counts: Record<string, number> = {};
	for (const category of props.categories) {
		counts[category] = itemsForCategory(category).filter(matchesQuery).length;
	}
	return counts;
});

/** Past this the exact number stops being useful and starts crowding the tab. */
const MAX_DISPLAYED_COUNT = 99;

/**
 * Every tab states its count, zero included: a bare tab would be ambiguous
 * between "nothing here" and "not loaded yet", and some categories populate
 * asynchronously (project workflows, community previews).
 */
function tabCount(category: ToolCategoryKey): string {
	const count = countByCategory.value[category] ?? 0;
	return count > MAX_DISPLAYED_COUNT ? `${MAX_DISPLAYED_COUNT}+` : String(count);
}

type CategoryListRow = {
	key: `category:${ToolCategoryKey}`;
	category: ToolCategoryKey;
};
type ListRow = FlattenedRow | CategoryListRow | { key: 'suggestion' };

const toolRows = computed<FlattenedRow[]>(() =>
	partitionLast(itemsForCategory(activeCategory.value).filter(matchesQuery), isRestrictedItem).map(
		(item) => ({ key: `item:${item.id}`, item }),
	),
);

/** Categories only worth a tab once they hold something. */
const HIDE_WHEN_EMPTY: ToolCategoryKey[] = ['community'];

/**
 * Deliberately independent of the search query, so the tab strip stays put
 * while typing and the counts alone show where the matches are.
 */
const visibleCategories = computed(() =>
	props.categories.filter((category) => {
		const hideWhenEmpty = props.hideEmptyCategories
			? category !== 'all'
			: HIDE_WHEN_EMPTY.includes(category);
		return !hideWhenEmpty || itemsForCategory(category).length > 0;
	}),
);

const tabsVisible = computed(() =>
	props.hideEmptyCategories
		? visibleCategories.value.length > 1
		: props.categories.length > 1 && visibleCategories.value.length > 0,
);

async function selectCategory(category: ToolCategoryKey) {
	activeCategory.value = category;
	// The scroller keeps its offset across a list swap, so reset to the top.
	await nextTick();
	const firstKey = flattenedRows.value[0]?.key;
	if (firstKey) scrollerRef.value?.scrollToKey(firstKey);
}

const CATEGORY_I18N: Record<ToolCategoryKey, BaseTextKey> = {
	all: 'tools.connection.categories.all',
	connected: 'tools.connection.categories.connected',
	'built-in': 'tools.connection.categories.builtIn',
	mcp: 'tools.connection.categories.mcp',
	ai: 'tools.connection.categories.ai',
	n8n: 'tools.connection.categories.n8n',
	'n8n-connect': 'tools.connection.categories.n8nConnect',
	'app-action': 'tools.connection.categories.appAction',
	community: 'tools.connection.categories.community',
	workflows: 'tools.connection.categories.workflows',
	agents: 'tools.connection.categories.agents',
	project: 'tools.connection.categories.project',
	global: 'tools.connection.categories.global',
	data: 'tools.connection.categories.data',
	recommended: 'tools.connection.categories.recommended',
};

function categoryLabel(category: ToolCategoryKey): string {
	return props.categoryLabels?.[category] ?? i18n.baseText(CATEGORY_I18N[category]);
}

const groupedSearchRows = computed<ListRow[]>(() => {
	const rows: ListRow[] = [];
	for (const category of visibleCategories.value) {
		if (category === 'all') continue;
		const matches = itemsForCategory(category).filter(matchesQuery);
		if (matches.length === 0) continue;
		rows.push({ key: `category:${category}`, category } satisfies CategoryListRow);
		rows.push(...matches.map((item) => ({ key: `item:${item.id}`, item })));
	}
	return rows;
});

const flattenedRows = computed<ListRow[]>(() => {
	if (isGroupedSearch.value) return groupedSearchRows.value;
	return isMcpCategory.value || props.showSuggestionFooter
		? [...toolRows.value, { key: 'suggestion' }]
		: toolRows.value;
});

/**
 * The count rides in the label rather than `tag`, which would render a chip per
 * tab — far louder than a muted number next to the name.
 */
const tabOptions = computed<Array<TabOptions<ToolCategoryKey>>>(() =>
	visibleCategories.value.map((category) => ({
		value: category,
		label: `${categoryLabel(category)} (${tabCount(category)})`,
	})),
);

// The active tab can still disappear — a consumer changing its declared set, or
// a hide-when-empty category losing its last item. Fall back to a tab that
// exists rather than leaving no tab selected. Runs at once too, because the
// first declared category can be hidden from the start.
watch(
	visibleCategories,
	(categories) => {
		if (categories.length > 0 && !categories.includes(activeCategory.value)) {
			activeCategory.value = categories[0];
		}
	},
	{ immediate: true },
);

const isListEmpty = computed(() =>
	isGroupedSearch.value ? groupedSearchRows.value.length === 0 : toolRows.value.length === 0,
);
const resolvedEmptyMessage = computed(() => {
	if (hasActiveSearch.value) {
		if (props.noResultsMessage) return props.noResultsMessage;
		return i18n.baseText('tools.connection.empty.noResults', {
			interpolate: { query: normalizedSearchQuery.value },
		});
	}
	return props.emptyMessage ?? i18n.baseText('tools.connection.empty.title');
});
const showCreateAction = computed(
	() =>
		props.createAction !== undefined &&
		(props.createAction.category === undefined ||
			props.createAction.category === activeCategory.value),
);
const tabsShown = computed(() => tabsVisible.value && !isGroupedSearch.value);
const createRowFollowsSearch = computed(() => showCreateAction.value && !tabsShown.value);

function openDetail(item: ToolConnectionItem) {
	emit('open-detail', item);
	emit('update:detailItem', item);
}

function closeDetail() {
	emit('update:detailItem', null);
}

function handleOpenChange(value: boolean) {
	emit('update:open', value);
	if (!value) {
		closeDetail();
	}
}
</script>

<template>
	<component
		:is="containerComponent"
		v-bind="containerProps"
		:class="props.embedded && $style.embedded"
		data-test-id="tools-connection-modal"
		@update:open="handleOpenChange"
	>
		<component :is="bodyComponent" v-if="loading">
			<div
				:class="[$style.body, $style.loading]"
				role="status"
				:aria-label="i18n.baseText('generic.loading')"
				data-test-id="tools-connection-loading"
			>
				<N8nSpinner type="dots" size="xlarge" />
				<N8nText color="text-light">{{ i18n.baseText('generic.loading') }}</N8nText>
			</div>
		</component>
		<div v-else-if="detailItem && detailMode === 'settings'" :class="$style.body">
			<ToolSettingsView
				:key="detailItem.id"
				:item="detailItem"
				:hide-back-button="hideBackButton"
				@back="closeDetail"
				@close="handleOpenChange(false)"
				@disconnect="emit('disconnect', $event)"
				@save="(item, settings) => emit('save', item, settings)"
				@select-credential="
					(item, authType, credentialId) => emit('select-credential', item, authType, credentialId)
				"
				@credential-dropdown-open="emit('credential-dropdown-open', $event)"
				@first-credential-connect="emit('first-credential-connect', $event)"
				@new-credential-connect="emit('new-credential-connect', $event)"
			>
				<template v-if="$slots['settings-body']" #body="slotProps">
					<slot name="settings-body" v-bind="slotProps" />
				</template>
			</ToolSettingsView>
		</div>
		<component v-else :is="bodyComponent">
			<div :class="$style.body">
				<ToolDetailView
					v-if="detailItem"
					:item="detailItem"
					:hide-back-button="hideBackButton"
					@back="closeDetail"
					@close="handleOpenChange(false)"
					@select-credential="
						(item, authType, credentialId) =>
							emit('select-credential', item, authType, credentialId)
					"
					@credential-dropdown-open="emit('credential-dropdown-open', $event)"
					@first-credential-connect="emit('first-credential-connect', $event)"
					@new-credential-connect="emit('new-credential-connect', $event)"
				>
					<template v-if="$slots['detail-body']" #body="slotProps">
						<slot name="detail-body" v-bind="slotProps" />
					</template>
				</ToolDetailView>
				<template v-else>
					<N8nInput
						ref="searchInputRef"
						v-model="searchQuery"
						:placeholder="searchPlaceholder"
						clearable
						data-test-id="tools-connection-search"
						:class="[$style.searchInput, createRowFollowsSearch && $style.flushBelow]"
					>
						<template #prefix>
							<N8nIcon icon="search" />
						</template>
					</N8nInput>

					<N8nTabs
						v-if="tabsShown"
						:model-value="activeCategory"
						:options="tabOptions"
						size="small"
						justified
						show-border
						:class="$style.tabs"
						data-test-id="tools-connection-tabs"
						@update:model-value="selectCategory"
					/>

					<button
						v-if="showCreateAction && createAction"
						type="button"
						:class="[
							$style.createRow,
							iconlessRows && $style.createRowIconless,
							createRowFollowsSearch && $style.flushAbove,
						]"
						:disabled="createActionLoading"
						:aria-busy="createActionLoading"
						:data-test-id="createAction.testId ?? 'tools-connection-create'"
						@click="emit('create', activeCategory)"
					>
						<span :class="$style.createIcon" aria-hidden="true">
							<N8nSpinner v-if="createActionLoading" type="dots" size="xlarge" />
							<N8nIcon v-else icon="plus" :size="20" />
						</span>
						<span :class="$style.createText">
							<N8nText tag="span" bold>
								{{ createAction.label }}
							</N8nText>
							<N8nText v-if="createAction.description" tag="span" size="small" color="text-light">
								{{ createAction.description }}
							</N8nText>
						</span>
					</button>

					<div :class="$style.listWrapper">
						<template v-if="isListEmpty">
							<slot v-if="$slots.empty && !hasActiveSearch" name="empty" />
							<div v-else :class="$style.empty" data-test-id="tools-connection-empty">
								<N8nText color="text-light">{{ resolvedEmptyMessage }}</N8nText>
							</div>
							<div v-if="isMcpCategory || showSuggestionFooter" :class="$style.suggestionRow">
								<slot name="suggestion-footer" />
							</div>
						</template>
						<N8nRecycleScroller
							v-else
							ref="scrollerRef"
							:items="flattenedRows"
							:item-size="ITEM_HEIGHT"
							item-key="key"
							:class="[$style.scroller, persistentScrollbar && $style.persistentScrollbar]"
						>
							<template #default="{ item: row }">
								<div
									v-if="'category' in row"
									:class="$style.categoryHeader"
									:data-test-id="`tools-connection-search-category-${row.category}`"
								>
									<N8nText tag="h3" size="small" bold color="text-light">
										{{ categoryLabel(row.category) }}
									</N8nText>
								</div>
								<ToolRow
									v-else-if="'item' in row"
									:item="row.item"
									:show-connect-action="props.showConnectActions"
									:connect-label="props.connectLabel?.(row.item)"
									:connect-aria-label="props.connectAriaLabel?.(row.item)"
									:connected-label="props.connectedLabel?.(row.item)"
									:iconless="props.iconlessRows"
									@open-detail="openDetail($event)"
									@connect="emit('connect', $event)"
									@disconnect="emit('disconnect', $event)"
									@select-credential="
										(item, authType, credentialId) =>
											emit('select-credential', item, authType, credentialId)
									"
									@credential-dropdown-open="emit('credential-dropdown-open', $event)"
									@first-credential-connect="emit('first-credential-connect', $event)"
									@new-credential-connect="emit('new-credential-connect', $event)"
								>
									<template v-if="$slots['row-footer']" #footer>
										<slot name="row-footer" :item="row.item" />
									</template>
								</ToolRow>
								<div v-else :class="$style.suggestionRow">
									<slot name="suggestion-footer" />
								</div>
							</template>
						</N8nRecycleScroller>
					</div>
				</template>
			</div>
		</component>
	</component>
</template>
<style lang="scss" module>
@use '@n8n/design-system/css/mixins/mixins' as scrollbar-mixins;

.body {
	display: flex;
	flex-direction: column;
	height: 70vh;
	max-height: calc(var(--height--5xl) * 6);
	min-height: 0;
}

.loading {
	align-items: center;
	justify-content: center;
	gap: var(--spacing--xs);
}

.embedded {
	height: 100%;
	min-height: 0;

	.body {
		height: min(60dvh, calc(var(--height--5xl) * 5));
		max-height: 100%;
	}

	.searchInput {
		margin-top: 0;
		margin-bottom: var(--spacing--lg);
	}

	.listWrapper {
		margin-inline: 0;
		// The body already reaches the host's bottom edge. A negative margin pushes the last row out of view.
		margin-bottom: 0;
	}

	.scroller {
		padding-inline: 0;
		padding-block-end: var(--spacing--md);
	}
}

.searchInput {
	width: 100%;
	flex-shrink: 0;
	// The dialog header already leaves a gap under the title.
	margin-block-start: 0;
	margin-block-end: var(--spacing--sm);
}

// N8nTabs owns the tab styling and divider, and the justified strip gives every
// tab an equal slot, so it cannot overflow at this tab count; this only stops
// the strip shrinking.
.tabs {
	flex-shrink: 0;
}

.createRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	width: 100%;
	min-height: 58px;
	margin-top: var(--spacing--sm);
	padding: var(--spacing--2xs);
	border: 0;
	border-radius: var(--radius--2xs);
	background: none;
	color: inherit;
	text-align: left;
	cursor: pointer;
	flex-shrink: 0;

	&:hover:not(:disabled) {
		background: var(--color--background--light-1);
	}

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--border-color);
		outline-offset: 2px;
	}

	&:disabled {
		cursor: default;
	}
}

.createIcon {
	flex-shrink: 0;
	width: 32px;
	height: 32px;
	display: flex;
	align-items: center;
	justify-content: center;
	color: var(--color--primary);
}

// Directly under the search field, the two margins together leave too large a gap.
.searchInput.flushBelow {
	margin-block-end: 0;
}

.createRow.flushAbove {
	margin-top: var(--spacing--xs);
}

.createRowIconless {
	// Iconless rows start their text at this inset, so the plus lines up with it.
	padding-inline-start: var(--spacing--xs);

	.createIcon {
		width: auto;
	}
}

.createText {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	min-width: 0;
}

.listWrapper {
	display: flex;
	flex-direction: column;
	flex: 1 1 0;
	min-height: 0;
	overflow: hidden;
	// Cancel the dialog body padding so the scrollbar sits on the dialog edge.
	margin-inline: calc(-1 * var(--n8n-dialog-region--padding, var(--spacing--md)));
	margin-bottom: calc(-1 * var(--n8n-dialog-region--padding, var(--spacing--md)));
}

.scroller {
	height: 100%;
	overflow-y: auto;
	// Put the same inset back on the rows so they line up with the search field.
	padding-inline: var(--n8n-dialog-region--padding, var(--spacing--md));
}

.categoryHeader {
	display: flex;
	align-items: center;
	height: 100%;
	padding-inline: var(--spacing--2xs);
	border-bottom: 1px solid var(--border-color--subtle);
	box-sizing: border-box;
}

.persistentScrollbar {
	@include scrollbar-mixins.scroll-bar;
}

.empty {
	flex: 1;
	display: flex;
	align-items: center;
	justify-content: center;
	padding: var(--spacing--xl);
	min-height: 200px;
}

.suggestionRow {
	width: 100%;

	&:has(*) {
		margin-top: var(--spacing--sm);
	}
}
</style>
