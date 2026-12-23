<script setup lang="ts" generic="T = string, D = never">
import {
	DropdownMenuCheckboxItem,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubTrigger,
	DropdownMenuSubContent,
	DropdownMenuPortal,
} from 'reka-ui';
import { computed, inject, nextTick, onBeforeUnmount, ref, useCssModule, watch } from 'vue';

import { useI18n } from '../../composables/useI18n';
import { useScrollEdges } from '../../composables/useScrollEdges';
import Icon from '../N8nIcon/Icon.vue';
import N8nLoading from '../N8nLoading';
import {
	DropdownMenuPortalTargetKey,
	DropdownMenuSubMaxHeightKey,
	DropdownMenuWidthKey,
	DropdownMenuExtraPopperClassKey,
	DropdownMenuExternalNavigationKey,
	type DropdownMenuItemProps,
	type DropdownMenuItemSlots,
	type DropdownMenuSearchMode,
} from './DropdownMenu.types';
import DropdownMenuItemTooltip from './DropdownMenuItemTooltip.vue';
import N8nDropdownMenuLoadMore from './DropdownMenuLoadMore.vue';
import DropdownMenuSearchableContent from './DropdownMenuSearchableContent.vue';
import N8nText from '../N8nText/Text.vue';

defineOptions({ name: 'N8nDropdownMenuItem', inheritAttrs: false });

const { t } = useI18n();

const props = withDefaults(
	defineProps<
		DropdownMenuItemProps<T, D> & {
			htmlId?: string;
			disablePointerFocus?: boolean;
			closeOnSelect?: boolean;
			searchMode?: DropdownMenuSearchMode;
		}
	>(),
	{
		loadingItemCount: 3,
		disablePointerFocus: false,
		checkbox: false,
		closeOnSelect: true,
		searchMode: 'internal',
		iconSize: 'large',
	},
);
const slots = defineSlots<DropdownMenuItemSlots<T, D>>();

const emit = defineEmits<{
	select: [value: T];
	search: [searchTerm: string, itemId: T];
	'update:subMenuOpen': [open: boolean];
	pointermove: [event: PointerEvent];
	'load-more': [itemId: T];
}>();

const $style = useCssModule();
const portalTarget = inject(DropdownMenuPortalTargetKey, ref(undefined));
const subMenuMaxHeight = inject(DropdownMenuSubMaxHeightKey, ref(undefined));
const menuWidth = inject(DropdownMenuWidthKey, ref('24rem'));
const extraPopperClass = inject(DropdownMenuExtraPopperClassKey, ref(undefined));
const externalNavigation = inject(DropdownMenuExternalNavigationKey, null);

const internalSubMenuOpen = ref(false);
// True when the parent menu opened this sub-menu (keyboard: ArrowRight or Enter).
// Pointer and chevron opens start inside this item and set internalSubMenuOpen first,
// so the parent's prop never finds it closed.
const subMenuOpenedByParent = ref(false);
const childrenContainerRef = ref<HTMLElement | null>(null);
const { scrollMaskAttrs } = useScrollEdges(childrenContainerRef, { axis: 'vertical' });
const subContentMaxHeight = ref<string>();

const SUB_MENU_ITEM_GLIMPSE_RATIO = 0.5;
const SUB_MENU_ITEM_ALIGNMENT_TOLERANCE = 2;

const waitForLayout = async () => {
	await nextTick();
	await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
};

const handleChildSearch = (term: string, itemId: T) => {
	emit('search', term, itemId);
};

const handleLoadMore = () => {
	emit('load-more', props.id);
};

const handleChildLoadMore = (itemId: T) => {
	emit('load-more', itemId);
};

const hasChildren = computed(() => props.children && props.children.length > 0);
const hasSubMenu = computed(() => hasChildren.value || props.loading || props.searchable);

const handleSubMenuOpenChange = (open: boolean) => {
	if (internalSubMenuOpen.value === open) return;
	internalSubMenuOpen.value = open;
	emit('update:subMenuOpen', open);
};

const closeSubMenu = () => {
	handleSubMenuOpenChange(false);
};

const leadingProps = computed(() => ({
	class: $style['item-leading'],
}));

const labelProps = computed(() => ({
	class: $style['item-label'],
}));

const trailingProps = computed(() => ({
	class: $style['item-trailing'],
}));

const titleAttr = computed(() => (props.label.length >= 20 ? props.label : undefined));

const handleSelect = (value: T) => {
	emit('select', value);
};

const handleItemSelect = (event: Event) => {
	if (props.disabled || hasSubMenu.value) return;
	// Keep the menu open for toggle-style rows (keepOpen) or items opting out of close-on-select.
	if (props.keepOpen || !props.closeOnSelect) event.preventDefault();
	emit('select', props.id);
};

const handlePointerMove = (event: PointerEvent) => {
	if (props.disablePointerFocus && props.searchMode === 'external') event.preventDefault();
	emit('pointermove', event);
};

const openSubMenu = () => {
	if (props.disabled || internalSubMenuOpen.value) return;
	handleSubMenuOpenChange(true);
};

const handleSelectableParentKeydown = (event: KeyboardEvent) => {
	if (
		!props.selectable ||
		props.disabled ||
		event.key !== 'Enter' ||
		event.isComposing ||
		event.keyCode === 229
	) {
		return;
	}

	event.preventDefault();
	event.stopPropagation();
	emit('select', props.id);
};

const handleSelectableParentClick = (event: MouseEvent) => {
	if (props.disabled) return;
	event.preventDefault();
	emit('select', props.id);
};

const handleSubMenuIndicatorClick = (event: MouseEvent) => {
	event.preventDefault();
	openSubMenu();
	if (props.searchMode === 'external') externalNavigation?.focusTarget();
};

const handleSubMenuTriggerClick = (event: MouseEvent) => {
	if (!props.disablePointerFocus || props.searchMode !== 'external') return;

	const action = (event.target as HTMLElement | null)?.closest?.('[data-sub-menu-action]');
	if (props.selectable && action) return;

	event.preventDefault();
	openSubMenu();
	if (props.searchMode === 'external') externalNavigation?.focusTarget();
};

const handleSubContentFocusOutside = (event: Event) => {
	if (props.disablePointerFocus) {
		event.preventDefault();
	}
};

const handleSubContentOpenAutoFocus = (event: Event) => {
	if (props.searchMode !== 'external') return;
	event.preventDefault();
	externalNavigation?.focusTarget();
};

const handleSubContentCloseAutoFocus = (event: Event) => {
	if (props.searchMode === 'external') event.preventDefault();
};

const updateSubContentMaxHeight = async () => {
	subContentMaxHeight.value = undefined;
	await waitForLayout();

	const container = childrenContainerRef.value;
	if (!container || container.scrollHeight <= container.clientHeight) return;

	const items = [...container.querySelectorAll<HTMLElement>('[role="menuitem"]')];
	const containerTop = container.getBoundingClientRect().top;
	const viewportBottom = container.clientHeight;
	const itemRects = items.map((item) => {
		const rect = item.getBoundingClientRect();
		return {
			top: rect.top - containerTop,
			bottom: rect.bottom - containerTop,
			height: rect.height,
		};
	});
	const hasPartialItem = itemRects.some(
		({ top, bottom }) =>
			top < viewportBottom - SUB_MENU_ITEM_ALIGNMENT_TOLERANCE &&
			bottom > viewportBottom + SUB_MENU_ITEM_ALIGNMENT_TOLERANCE,
	);
	if (hasPartialItem) return;

	const lastFullItemIndex = itemRects.findLastIndex(
		({ bottom }) => bottom <= viewportBottom + SUB_MENU_ITEM_ALIGNMENT_TOLERANCE,
	);
	const lastFullItem = itemRects[lastFullItemIndex];
	const nextItem = itemRects[lastFullItemIndex + 1];
	if (!lastFullItem || !nextItem) return;

	subContentMaxHeight.value = `${Math.floor(
		lastFullItem.bottom + nextItem.height * SUB_MENU_ITEM_GLIMPSE_RATIO,
	)}px`;
};

const handleResize = () => {
	void updateSubContentMaxHeight();
};

// Sync internal state with prop when prop changes (controlled mode)
watch(
	() => props.subMenuOpen,
	(newValue) => {
		if (newValue === undefined) return;
		subMenuOpenedByParent.value = newValue && !internalSubMenuOpen.value;
		internalSubMenuOpen.value = newValue;
	},
	{ immediate: true },
);

watch(internalSubMenuOpen, (open) => {
	if (open) {
		void updateSubContentMaxHeight();
		window.addEventListener('resize', handleResize);
	} else {
		window.removeEventListener('resize', handleResize);
		subContentMaxHeight.value = undefined;
	}
});

onBeforeUnmount(() => {
	window.removeEventListener('resize', handleResize);
});
</script>

<template>
	<div ref="itemRef" :class="$style.wrapper">
		<DropdownMenuSeparator v-if="divided" :class="$style.separator" />

		<DropdownMenuLabel v-if="header" :class="$style['section-header']">
			<N8nText size="small" color="text-light" bold>{{ label }}</N8nText>
		</DropdownMenuLabel>

		<DropdownMenuSub
			v-else-if="hasSubMenu"
			:open="internalSubMenuOpen"
			@update:open="handleSubMenuOpenChange"
		>
			<DropdownMenuSubTrigger
				:data-searchable-item-id="htmlId"
				:data-virtual-highlighted="highlighted ? '' : undefined"
				:disabled="disabled"
				:data-test-id="testId"
				:class="[
					$style.item,
					$style['sub-trigger'],
					props.class,
					{ 'is-disabled': !!disabled, [$style.destructive]: destructive },
				]"
				@keydown.capture="handleSelectableParentKeydown"
				@click.capture="handleSubMenuTriggerClick"
				@pointermove.capture="handlePointerMove"
			>
				<slot name="item-leading" :item="props" :ui="leadingProps">
					<Icon
						v-if="icon?.type === 'icon'"
						:icon="icon.value"
						:class="[$style['item-leading'], $style.icon]"
						:color="disabled ? 'text-xlight' : 'text-light'"
						:size="iconSize"
					/>
					<span v-else-if="icon?.type === 'emoji'" :class="[$style['item-leading'], $style.emoji]">
						{{ icon.value }}
					</span>
				</slot>
				<span
					v-if="selectable"
					:class="$style['selectable-label']"
					data-sub-menu-action="select"
					@click.stop="handleSelectableParentClick"
				>
					<slot name="item-label" :item="props" :ui="labelProps">
						<N8nText
							:class="$style['item-label']"
							:title="titleAttr"
							size="medium"
							:color="disabled ? 'text-xlight' : 'text-dark'"
						>
							{{ label }}
						</N8nText>
					</slot>
				</span>
				<slot v-else name="item-label" :item="props" :ui="labelProps">
					<N8nText
						:class="$style['item-label']"
						:title="titleAttr"
						size="medium"
						:color="disabled ? 'text-xlight' : 'text-dark'"
					>
						{{ label }}
					</N8nText>
				</slot>
				<span
					v-if="selectable"
					:class="$style['sub-indicator-action']"
					data-sub-menu-action="open"
					@click.stop="handleSubMenuIndicatorClick"
				>
					<slot
						v-if="slots['item-trailing']"
						name="item-trailing"
						:item="props"
						:ui="trailingProps"
					/>
					<Icon
						icon="chevron-right-12"
						:class="$style['sub-indicator']"
						:color="disabled ? 'text-xlight' : 'text-light'"
						:size="12"
					/>
				</span>
				<span v-else-if="slots['item-trailing']" :class="$style['sub-indicator-action']">
					<slot name="item-trailing" :item="props" :ui="trailingProps" />
					<Icon
						icon="chevron-right-12"
						:class="$style['sub-indicator']"
						:color="disabled ? 'text-xlight' : 'text-light'"
						:size="12"
					/>
				</span>
				<Icon
					v-else
					icon="chevron-right-12"
					:class="$style['sub-indicator']"
					:color="disabled ? 'text-xlight' : 'text-light'"
					:size="12"
				/>
			</DropdownMenuSubTrigger>

			<DropdownMenuPortal v-bind="portalTarget ? { to: portalTarget } : {}">
				<DropdownMenuSubContent
					:class="[$style['sub-content'], extraPopperClass]"
					:style="[
						subContentMaxHeight ? { maxHeight: subContentMaxHeight } : {},
						subMenuMaxHeight ? { '--n8n-dropdown-sub-max-height': subMenuMaxHeight } : {},
						{ '--n8n--dropdown-menu-width': menuWidth },
					]"
					:side-offset="1"
					:prioritize-position="true"
					sticky="partial"
					@open-auto-focus="handleSubContentOpenAutoFocus"
					@close-auto-focus="handleSubContentCloseAutoFocus"
					@focus-outside="handleSubContentFocusOutside"
				>
					<DropdownMenuSearchableContent
						v-if="searchable || searchMode === 'external'"
						:open="internalSubMenuOpen"
						:items="children ?? []"
						:search-placeholder="searchPlaceholder"
						:search-mode="searchMode"
						:is-sub-menu="true"
						:highlight-first-item-on-open="searchMode === 'external' && subMenuOpenedByParent"
						@select="handleSelect"
						@search="(term: string, itemId?: T) => emit('search', term, itemId ?? props.id)"
						@close="closeSubMenu"
						@back="closeSubMenu"
					>
						<template #default="searchableContent">
							<div v-if="loading" :class="$style['loading-container']">
								<N8nLoading
									v-for="i in loadingItemCount"
									:key="i"
									:rows="1"
									:class="$style['loading-item']"
									variant="p"
								/>
							</div>
							<template v-else-if="hasChildren">
								<div
									ref="childrenContainerRef"
									:class="$style['children-container']"
									data-menu-items
									v-bind="scrollMaskAttrs"
								>
									<!-- @vue-expect-error The item id type has no bound, but Vue types `key` as `PropertyKey`. -->
									<template v-for="(child, childIndex) in props.children" :key="child.id">
										<N8nDropdownMenuItem
											v-bind="child"
											:html-id="searchableContent.getItemDomId(childIndex)"
											:highlighted="searchableContent.highlightedIndex === childIndex"
											:sub-menu-open="searchableContent.openSubMenuIndex === childIndex"
											:disable-pointer-focus="true"
											:search-mode="searchMode"
											:divided="child.divided && childIndex > 0"
											@select="handleSelect"
											@search="handleChildSearch"
											@load-more="handleChildLoadMore"
											@update:sub-menu-open="
												searchableContent.onSubMenuOpenChange(childIndex, $event)
											"
											@pointermove="searchableContent.onItemHover(childIndex)"
										>
											<template #item-leading="leadingProps">
												<slot name="item-leading" v-bind="leadingProps" />
											</template>
											<template #item-label="bodyProps">
												<slot name="item-label" v-bind="bodyProps" />
											</template>
											<template #item-trailing="trailingProps">
												<slot name="item-trailing" v-bind="trailingProps" />
											</template>
										</N8nDropdownMenuItem>
									</template>
									<N8nDropdownMenuLoadMore
										v-if="hasMore"
										:item-count="props.children?.length ?? 0"
										:loading="!!loadingMore"
										@load-more="handleLoadMore"
									/>
								</div>
							</template>
							<div v-else :class="$style['empty-state']">{{ t('dropdownMenu.noItems') }}</div>
						</template>
					</DropdownMenuSearchableContent>

					<template v-else>
						<div v-if="loading" :class="$style['loading-container']">
							<N8nLoading
								v-for="i in loadingItemCount"
								:key="i"
								:rows="1"
								:class="$style['loading-item']"
								variant="p"
							/>
						</div>
						<template v-else-if="hasChildren">
							<div
								ref="childrenContainerRef"
								:class="$style['children-container']"
								data-menu-items
								v-bind="scrollMaskAttrs"
							>
								<!-- @vue-expect-error The item id type has no bound, but Vue types `key` as `PropertyKey`. -->
								<template v-for="(child, childIndex) in props.children" :key="child.id">
									<N8nDropdownMenuItem
										v-bind="child"
										:divided="child.divided && childIndex > 0"
										:search-mode="searchMode"
										@select="handleSelect"
										@search="handleChildSearch"
										@load-more="handleChildLoadMore"
									>
										<template #item-leading="leadingProps">
											<slot name="item-leading" v-bind="leadingProps" />
										</template>
										<template #item-label="bodyProps">
											<slot name="item-label" v-bind="bodyProps" />
										</template>
										<template #item-trailing="trailingProps">
											<slot name="item-trailing" v-bind="trailingProps" />
										</template>
									</N8nDropdownMenuItem>
								</template>
								<N8nDropdownMenuLoadMore
									v-if="hasMore"
									:item-count="props.children?.length ?? 0"
									:loading="!!loadingMore"
									@load-more="handleLoadMore"
								/>
							</div>
						</template>
					</template>
				</DropdownMenuSubContent>
			</DropdownMenuPortal>
		</DropdownMenuSub>

		<!-- Checkbox item without children -->
		<DropdownMenuCheckboxItem
			v-else-if="checkbox"
			:id="htmlId"
			:model-value="checked"
			:data-virtual-highlighted="highlighted ? '' : undefined"
			:disabled="disabled"
			:data-test-id="testId"
			:class="[
				$style.item,
				props.class,
				{ 'is-disabled': !!disabled, [$style.destructive]: destructive },
			]"
			@pointermove.capture="handlePointerMove"
			@select="handleItemSelect"
		>
			<slot name="item-leading" :item="props" :ui="leadingProps">
				<Icon
					v-if="icon?.type === 'icon'"
					:icon="icon.value"
					:class="[$style['item-leading'], $style.icon]"
					:color="disabled ? 'text-xlight' : 'text-light'"
					:size="iconSize"
				/>
				<span v-else-if="icon?.type === 'emoji'" :class="[$style['item-leading'], $style.emoji]">
					{{ icon.value }}
				</span>
			</slot>
			<slot name="item-label" :item="props" :ui="labelProps">
				<N8nText
					:class="$style['item-label']"
					:title="titleAttr"
					size="medium"
					:color="disabled ? 'text-xlight' : 'text-dark'"
				>
					{{ label }}
				</N8nText>
			</slot>
			<!-- A consumer's trailing content, such as a switch, replaces the check. -->
			<slot name="item-trailing" :item="props" :ui="trailingProps">
				<Icon
					v-if="checked"
					icon="check"
					:class="$style['item-check']"
					size="large"
					:color="disabled ? 'text-xlight' : 'text-dark'"
					data-test-id="dropdown-menu-item-check"
				/>
			</slot>
		</DropdownMenuCheckboxItem>

		<!-- Regular item without children -->
		<DropdownMenuItemTooltip v-else :content="hoverTooltip">
			<DropdownMenuItem
				:id="htmlId"
				:data-virtual-highlighted="highlighted ? '' : undefined"
				:disabled="disabled"
				:data-test-id="testId"
				:class="[
					$style.item,
					props.class,
					{ 'is-disabled': !!disabled, [$style.destructive]: destructive },
				]"
				@pointermove.capture="handlePointerMove"
				@select="handleItemSelect"
			>
				<slot name="item-leading" :item="props" :ui="leadingProps">
					<Icon
						v-if="icon?.type === 'icon'"
						:icon="icon.value"
						:class="[$style['item-leading'], $style.icon]"
						:color="disabled ? 'text-xlight' : 'text-light'"
						:size="iconSize"
					/>
					<span v-else-if="icon?.type === 'emoji'" :class="[$style['item-leading'], $style.emoji]">
						{{ icon.value }}
					</span>
				</slot>
				<slot name="item-label" :item="props" :ui="labelProps">
					<N8nText
						:class="$style['item-label']"
						:title="titleAttr"
						size="medium"
						:color="disabled ? 'text-xlight' : 'text-dark'"
					>
						{{ label }}
					</N8nText>
				</slot>
				<slot name="item-trailing" :item="props" :ui="trailingProps" />
				<Icon
					v-if="checked"
					icon="check"
					:class="$style['item-check']"
					size="large"
					:color="disabled ? 'text-xlight' : 'text-light'"
				/>
			</DropdownMenuItem>
		</DropdownMenuItemTooltip>
	</div>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/floating-item' as floating-item;
@use '../../css/common/var';
@use '../../css/mixins/mixins' as scrollbar-mixins;

.wrapper {
	display: contents;
}

.children-container {
	padding: var(--spacing--4xs);
	max-height: inherit;
	overflow-y: auto;
	@include scrollbar-mixins.hoverable-scroll-bar;
	@include scrollbar-mixins.scroll-mask-when-y;
}

.section-header {
	display: flex;
	align-items: center;
	padding: var(--spacing--2xs) var(--spacing--2xs) var(--spacing--3xs);
	user-select: none;
}

.item {
	@include floating-item.floating-item;

	color: var(--text-color);

	&:not([data-disabled]) {
		cursor: pointer;

		&[data-highlighted],
		&[data-virtual-highlighted] {
			background-color: var(--background--hover);
		}
	}

	&[data-disabled] {
		color: var(--text-color--disabled);
		cursor: not-allowed;
	}

	&.destructive.destructive:not([data-disabled]) {
		&[data-highlighted],
		&[data-virtual-highlighted] {
			.item-label.item-label {
				color: var(--text-color--danger);
			}

			.icon.icon,
			.item-check.item-check,
			.sub-indicator.sub-indicator {
				color: var(--icon-color--danger) !important;
			}
		}
	}

	// Searchable menus keep Reka focus on the row under the pointer.
	// Hide that highlight when keyboard focus is on a different row.
	:global([data-menu-items]:has([data-virtual-highlighted])) &:not([data-virtual-highlighted]),
	:global([data-footer-highlighted]) &:not([data-virtual-highlighted]) {
		&[data-highlighted] {
			background-color: transparent;

			&.destructive.destructive {
				.item-label.item-label {
					color: var(--text-color);
				}

				.icon.icon,
				.item-check.item-check,
				.sub-indicator.sub-indicator {
					color: var(--color--text--tint-1) !important;
				}
			}
		}
	}
}

.sub-trigger {
	&:not([data-disabled]) {
		&[data-virtual-highlighted],
		&[data-state='open'] {
			background-color: var(--background--hover);
			cursor: pointer;
		}
	}
}

.sub-indicator {
	margin-left: auto;
	flex-shrink: 0;
	color: var(--color--text--tint-1);
}

.selectable-label {
	display: flex;
	flex-grow: 1;
	min-width: 0;
}

.sub-indicator-action {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	flex-shrink: 0;
	margin-left: auto;
}

.sub-indicator-action .item-trailing,
.sub-indicator-action .sub-indicator {
	margin-left: 0;
}

.sub-content {
	border-radius: var(--radius--xs);
	box-shadow: var(--shadow--md), var(--shadow--outline);
	background-color: var(--background--surface);
	z-index: var.$index-popper;
	width: fit-content;
	min-width: calc(var(--n8n--dropdown-menu-width, 24rem) / 4);
	max-width: var(--n8n--dropdown-menu-width, 24rem);
	max-height: min(
		var(--reka-dropdown-menu-content-available-height),
		var(--n8n-dropdown-sub-max-height, 75vh)
	);
	transform-origin: var(--n8n--dropdown--offset--origin-x) var(--n8n--dropdown--offset--origin-y);
	overflow: hidden;
	scrollbar-width: none;

	&::-webkit-scrollbar {
		display: none;
	}
}

.item-leading {
	flex-shrink: 0;
}

.emoji {
	font-size: var(--font-size--sm);
	line-height: 1;
}

.item-label {
	flex-grow: 1;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.item-check,
.item-trailing {
	margin-left: auto;
	flex-shrink: 0;
}

.separator {
	height: 1px;
	background-color: var(--border-color);
	margin: var(--spacing--5xs) calc(var(--spacing--4xs) * -1);
}

.loading-container {
	padding: var(--spacing--4xs);
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
}

.loading-item div {
	height: var(--spacing--xl);
}

.empty-state {
	padding: var(--spacing--2xs) var(--spacing--xs);
	color: var(--text-color--subtle);
	font-size: var(--font-size--sm);
	text-align: center;
}
</style>
