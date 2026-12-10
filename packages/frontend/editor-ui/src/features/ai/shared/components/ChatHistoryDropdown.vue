<script setup lang="ts">
import { getRelativeDate } from '@/features/ai/chatHub/chat.utils';
import { N8nActionDropdown, N8nDropdownMenu, N8nIconButton, N8nText } from '@n8n/design-system';
import type { ActionDropdownItem, DropdownMenuItemProps } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useEventListener } from '@vueuse/core';
import { computed, onBeforeUnmount, ref, useId } from 'vue';

export interface ChatHistoryItemData {
	updatedAt?: string;
	actions?: Array<ActionDropdownItem<string>>;
}

export type ChatHistoryItem = DropdownMenuItemProps<string, ChatHistoryItemData>;

const DOUBLE_CLICK_DELAY = 300;

const props = withDefaults(
	defineProps<{
		items: ChatHistoryItem[];
		searchPlaceholder: string;
		contentTestId: string;
		contentId?: string;
		actionButtonLabel: string;
		modelValue?: boolean;
		dataTestId?: string;
		maxHeight?: string | number;
		loading?: boolean;
		emptyText?: string;
		editingItemId?: string;
		actionsDisabled?: boolean;
		itemDoubleClickEnabled?: boolean;
		/** Pinned above every date group, e.g. a "New chat" entry — never grouped, filtered, or hidden by the empty/loading state. */
		leadingItem?: ChatHistoryItem;
		trailingItems?: ChatHistoryItem[];
	}>(),
	{
		modelValue: undefined,
		contentId: undefined,
		dataTestId: undefined,
		maxHeight: undefined,
		loading: false,
		emptyText: undefined,
		editingItemId: undefined,
		actionsDisabled: false,
		itemDoubleClickEnabled: false,
		leadingItem: undefined,
		trailingItems: () => [],
	},
);

const emit = defineEmits<{
	'update:modelValue': [open: boolean];
	search: [query: string];
	select: [itemId: string];
	action: [actionId: string, itemId: string];
	'item-dblclick': [itemId: string];
}>();

const slots = defineSlots<{
	trigger?: () => unknown;
	loading?: () => unknown;
	empty?: () => unknown;
	footer?: () => unknown;
	'item-leading'?: (props: { item: ChatHistoryItem; ui: { class: string } }) => unknown;
	'item-edit'?: (props: { item: ChatHistoryItem; ui: { class: string } }) => unknown;
	'item-trailing'?: (props: { item: ChatHistoryItem }) => unknown;
}>();

const i18n = useI18n();
const generatedContentId = useId();
const contentId = computed(() => props.contentId ?? generatedContentId);
const dropdownRef = ref<{
	close: () => void;
	highlightFirstItem: () => void;
	focusTrigger: () => void;
} | null>(null);
let pendingItemClick: ReturnType<typeof setTimeout> | undefined;
const groupOrder = ['Today', 'Yesterday', 'This week', 'Older'] as const;
const groupLabels = {
	Today: i18n.baseText('userActivity.today'),
	Yesterday: i18n.baseText('userActivity.yesterday'),
	'This week': i18n.baseText('instanceAi.sidebar.group.thisWeek'),
	Older: i18n.baseText('instanceAi.sidebar.group.older'),
};

const groupedItems = computed<ChatHistoryItem[]>(() => {
	// With a leading item, `loading` is never forwarded to `N8nDropdownMenu` (see the
	// template below) — its own loading state would otherwise replace every row, including
	// the pinned one, with skeletons. Show a non-interactive row here instead, before doing
	// any grouping work.
	if (props.leadingItem && props.loading) {
		return [
			props.leadingItem,
			{
				id: '__chat-history-loading__',
				label: i18n.baseText('generic.loadingEllipsis'),
				header: true,
			},
		];
	}

	const groups = new Map<(typeof groupOrder)[number], ChatHistoryItem[]>();
	const undated: ChatHistoryItem[] = [];
	const now = new Date();

	for (const item of props.items) {
		if (!item.data?.updatedAt) {
			undated.push(item);
			continue;
		}

		const relativeDate = getRelativeDate(now, item.data.updatedAt);
		const group = groupOrder.find((name) => name === relativeDate) ?? 'Older';
		const items = groups.get(group) ?? [];
		items.push(item);
		groups.set(group, items);
	}

	const dated = [
		...groupOrder.flatMap((group) => {
			const items = (groups.get(group) ?? []).sort(
				(a, b) => Date.parse(b.data?.updatedAt ?? '') - Date.parse(a.data?.updatedAt ?? ''),
			);
			return items.length > 0
				? [{ id: `group-${group}`, label: groupLabels[group], header: true }, ...items]
				: [];
		}),
		...undated,
	];

	if (!props.leadingItem) return [...dated, ...props.trailingItems];
	// With a leading item, the list is never truly empty, so `N8nDropdownMenu`'s own
	// `items.length === 0` → `emptyText` fallback never fires. Reproduce it here as a
	// non-interactive row, so "no items" still reads as empty instead of just missing.
	// A blank `emptyText` (e.g. the caller's own message lives elsewhere, such as a
	// footer error) skips the row rather than rendering an empty line.
	const body =
		dated.length === 0 && props.emptyText
			? [{ id: '__chat-history-empty__', label: props.emptyText, header: true }]
			: dated;
	return [props.leadingItem, ...body, ...props.trailingItems];
});

const cancelPendingItemClick = () => {
	if (pendingItemClick) clearTimeout(pendingItemClick);
	pendingItemClick = undefined;
};

const handleItemClick = (event: MouseEvent, item: ChatHistoryItem) => {
	if (!props.itemDoubleClickEnabled || item.disabled || !item.data) return;

	event.stopPropagation();
	cancelPendingItemClick();
	if (event.detail > 1) return;

	pendingItemClick = setTimeout(() => {
		pendingItemClick = undefined;
		emit('select', item.id);
		dropdownRef.value?.close();
	}, DOUBLE_CLICK_DELAY);
};

const handleItemDoubleClick = (item: ChatHistoryItem) => {
	if (item.disabled || !item.data) return;
	cancelPendingItemClick();
	emit('item-dblclick', item.id);
};

onBeforeUnmount(cancelPendingItemClick);

useEventListener(
	document,
	'keydown',
	(event: KeyboardEvent) => {
		if (!(event.target instanceof HTMLElement)) return;
		const menu = event.target.closest<HTMLElement>('[data-menu-content]');
		if (menu?.id !== contentId.value) return;

		if (event.key === 'Tab') {
			const focusableElements = [...menu.querySelectorAll<HTMLElement>('*')].filter(
				(element) => element.tabIndex >= 0 && !element.matches(':disabled, [aria-disabled="true"]'),
			);
			const currentIndex = focusableElements.indexOf(event.target);
			const nextIndex = currentIndex + (event.shiftKey ? -1 : 1);

			if (currentIndex >= 0 && focusableElements[nextIndex]) event.stopPropagation();
			return;
		}

		if (event.key === 'Enter' && event.target.closest('button')) event.stopPropagation();
	},
	{ capture: true },
);

// Hovering a row, the edited one too, moves focus to that row or to the search input.
// That blurs the rename input and ends the rename, so rows get no hover while editing.
function keepEditFocus(event: PointerEvent) {
	if (!props.editingItemId || !(event.target instanceof Element)) return;
	if (event.target.closest('[data-menu-content]')?.id !== contentId.value) return;
	event.stopPropagation();
}
useEventListener(document, 'pointermove', keepEditFocus, { capture: true });
useEventListener(document, 'pointerleave', keepEditFocus, { capture: true });

const highlightFirstItem = () => {
	dropdownRef.value?.highlightFirstItem();
};

const focusTrigger = () => {
	dropdownRef.value?.focusTrigger();
};

defineExpose({ highlightFirstItem, focusTrigger });
</script>

<template>
	<N8nDropdownMenu
		ref="dropdownRef"
		:id="contentId"
		:model-value="props.modelValue"
		:items="groupedItems"
		:loading="!props.leadingItem && props.loading"
		:max-height="props.maxHeight"
		:data-test-id="props.dataTestId"
		:content-test-id="props.contentTestId"
		:search-placeholder="props.searchPlaceholder"
		:empty-text="props.emptyText"
		:extra-popper-class="$style.menuContent"
		width="calc(var(--spacing--5xl) + var(--spacing--3xl) + var(--spacing--xl))"
		placement="bottom-start"
		searchable
		@update:model-value="emit('update:modelValue', $event)"
		@search="emit('search', $event)"
		@select="emit('select', $event)"
	>
		<template v-if="slots.trigger" #trigger>
			<slot name="trigger" />
		</template>
		<template v-if="slots.loading" #loading>
			<slot name="loading" />
		</template>
		<template v-if="slots.empty" #empty>
			<slot name="empty" />
		</template>

		<template v-if="slots['item-leading']" #item-leading="slotProps">
			<slot name="item-leading" v-bind="slotProps" />
		</template>

		<template #item-label="{ item, ui }">
			<!-- Events in the edit row stay there. On the menu, a click, Space or Enter selects the row, and letters jump between rows. -->
			<div
				v-if="item.data && props.editingItemId === item.id"
				:class="$style.itemEdit"
				@pointerdown.stop
				@click.stop
				@keydown.stop
			>
				<slot name="item-edit" :item="item" :ui="ui" />
			</div>
			<N8nText
				v-else
				:class="[ui.class, $style.itemLabel]"
				:title="item.label"
				size="medium"
				:color="item.disabled ? 'text-xlight' : 'text-dark'"
				@click="handleItemClick($event, item)"
				@dblclick.stop="handleItemDoubleClick(item)"
			>
				{{ item.label }}
			</N8nText>
		</template>

		<template #item-trailing="{ item, ui }">
			<div
				v-if="item.data && (slots['item-trailing'] || item.data.actions?.length)"
				:class="[ui.class, $style.itemTrailing]"
				@click.stop
			>
				<slot name="item-trailing" :item="item" />
				<N8nActionDropdown
					v-if="item.data.actions?.length"
					:items="item.data.actions"
					:class="$style.actionDropdown"
					placement="bottom-start"
					:disabled="props.actionsDisabled || item.disabled"
					suppress-close-auto-focus
					@select="emit('action', $event, item.id)"
				>
					<template #activator>
						<N8nIconButton
							variant="ghost"
							icon="ellipsis"
							:disabled="props.actionsDisabled || item.disabled"
							:aria-label="props.actionButtonLabel"
						/>
					</template>
				</N8nActionDropdown>
			</div>
		</template>

		<template v-if="slots.footer" #footer>
			<slot name="footer" />
		</template>
	</N8nDropdownMenu>
</template>

<style lang="scss" module>
.itemEdit {
	display: contents;
}

.menuContent {
	width: var(--n8n--dropdown-menu-width);
}

.itemLabel {
	display: block;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.itemTrailing {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
}

.actionDropdown {
	margin-block: calc(var(--spacing--2xs) * -1);
}

@media (hover: hover) {
	.actionDropdown {
		width: 0;
		overflow: hidden;
		opacity: 0;
	}

	:global([role='menuitem']:hover) .actionDropdown,
	:global([role='menuitem'][aria-selected='true']) .actionDropdown,
	:global([role='menuitem']:focus-within) .actionDropdown,
	.actionDropdown:has([aria-expanded='true']) {
		width: auto;
		opacity: 1;
	}
}
</style>
