import userEvent from '@testing-library/user-event';
import { fireEvent } from '@testing-library/vue';
import type { ActionDropdownItem, DropdownMenuItemProps } from '@n8n/design-system';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';

import ChatHistoryDropdown from './ChatHistoryDropdown.vue';

vi.mock('@n8n/i18n', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/i18n')>()),
	useI18n: () => ({ baseText: (key: string) => key }),
}));

interface TestItemData {
	updatedAt?: string;
	actions?: Array<ActionDropdownItem<string>>;
}

type TestItem = DropdownMenuItemProps<string, TestItemData>;

const deleteAction: ActionDropdownItem<string> = {
	id: 'delete',
	label: 'Delete',
	icon: 'trash-2',
	variant: 'destructive',
};

function updatedAt(daysAgo: number, hour = 12) {
	const date = new Date();
	date.setDate(date.getDate() - daysAgo);
	date.setHours(hour, 0, 0, 0);
	return date.toISOString();
}

function item(id: string, daysAgo: number, hour?: number): TestItem {
	return {
		id,
		label: `${id} conversation`,
		testId: 'chat-history-item',
		data: { updatedAt: updatedAt(daysAgo, hour), actions: [deleteAction] },
	};
}

const dropdownStub = {
	name: 'N8nDropdownMenu',
	template:
		'<div><slot name="trigger" /><div v-for="item in items" :key="item.id" @click="!item.disabled && $emit(\'select\', item.id)"><slot v-if="!item.header" name="item-label" :item="item" :ui="{ class: \'item-label\' }" /><slot v-if="!item.header" name="item-trailing" :item="item" :ui="{ class: \'item-trailing\' }" /></div></div>',
	props: {
		items: { type: Array, default: () => [] },
		modelValue: Boolean,
		dataTestId: String,
		contentTestId: String,
		maxHeight: [String, Number],
		loading: Boolean,
		emptyText: String,
		placement: String,
		searchable: Boolean,
		searchPlaceholder: String,
		width: String,
		extraPopperClass: String,
		hasMore: Boolean,
		loadingMore: Boolean,
	},
	emits: ['update:modelValue', 'search', 'select', 'load-more'],
	methods: { close: vi.fn() },
};

const textStub = {
	name: 'N8nText',
	template: '<span><slot /></span>',
	props: ['size', 'color'],
};

function mountHistory(
	items: TestItem[],
	itemDoubleClickEnabled = false,
	extraProps: Record<string, unknown> = {},
) {
	return mount(ChatHistoryDropdown, {
		props: {
			items,
			searchPlaceholder: 'Search history',
			contentTestId: 'chat-history-list',
			actionButtonLabel: 'Conversation actions',
			itemDoubleClickEnabled,
			...extraProps,
		},
		slots: { trigger: '<button>History</button>' },
		global: {
			stubs: {
				ActionDropdown: { template: '<div />' },
				DropdownMenu: dropdownStub,
				N8nActionDropdown: { template: '<div />' },
				N8nDropdownMenu: dropdownStub,
				N8nIconButton: { template: '<button />' },
				N8nText: textStub,
				Text: textStub,
			},
		},
	});
}

describe('ChatHistoryDropdown', () => {
	it('forwards paging state and re-emits load-more', async () => {
		const wrapper = mountHistory([item('a', 0)], false, { hasMore: true, loadingMore: true });
		const dropdown = wrapper.getComponent({ name: 'N8nDropdownMenu' });

		expect(dropdown.props('hasMore')).toBe(true);
		expect(dropdown.props('loadingMore')).toBe(true);

		dropdown.vm.$emit('load-more');
		expect(wrapper.emitted('load-more')).toHaveLength(1);

		await wrapper.setProps({ loading: true });
		expect(dropdown.props('hasMore')).toBe(false);
	});

	it('sorts same-day items from newest to oldest', () => {
		const wrapper = mountHistory([item('older', 0, 9), item('newer', 0, 15)]);

		expect(
			wrapper
				.getComponent({ name: 'N8nDropdownMenu' })
				.props('items')
				.map((menuItem: TestItem) => menuItem.id),
		).toEqual(['group-Today', 'newer', 'older']);
	});

	it('uses one width and label style for four ordered date groups', async () => {
		const week = item('week', 3);
		const wrapper = mountHistory([item('today', 0), item('yesterday', 1), week, item('older', 8)]);
		const dropdown = wrapper.getComponent({ name: 'N8nDropdownMenu' });

		expect(dropdown.props()).toMatchObject({
			placement: 'bottom-start',
			searchable: true,
			width: 'calc(var(--spacing--5xl) + var(--spacing--3xl) + var(--spacing--xl))',
		});
		expect(dropdown.props('extraPopperClass')).toMatch(/menuContent/);
		expect(dropdown.props('items').map((menuItem: TestItem) => menuItem.id)).toEqual([
			'group-Today',
			'today',
			'group-Yesterday',
			'yesterday',
			'group-This week',
			'week',
			'group-Older',
			'older',
		]);
		expect(wrapper.findAllComponents({ name: 'N8nText' })).toHaveLength(4);
		expect(
			wrapper
				.findAllComponents({ name: 'N8nText' })
				.every((label) => label.props('size') === 'medium'),
		).toBe(true);

		dropdown.vm.$emit('search', 'week');
		await wrapper.setProps({ items: [week] });

		expect(wrapper.emitted('search')).toEqual([['week']]);
		expect(dropdown.props('items').map((menuItem: TestItem) => menuItem.id)).toEqual([
			'group-This week',
			'week',
		]);
	});

	it('pins a leading item above every date group, even with no items at all', () => {
		const leadingItem: TestItem = { id: 'new-chat', label: 'New chat', testId: 'new-chat' };

		const withItems = mountHistory([item('today', 0)], false, { leadingItem });
		expect(
			withItems
				.getComponent({ name: 'N8nDropdownMenu' })
				.props('items')
				.map((menuItem: TestItem) => menuItem.id),
		).toEqual(['new-chat', 'group-Today', 'today']);

		const empty = mountHistory([], false, { leadingItem, emptyText: 'No chats yet' });
		const emptyItems = empty.getComponent({ name: 'N8nDropdownMenu' }).props('items');
		expect(emptyItems.map((menuItem: TestItem) => menuItem.id)).toEqual([
			'new-chat',
			'__chat-history-empty__',
		]);
		expect(emptyItems[1]).toMatchObject({ label: 'No chats yet', header: true });
	});

	it('adds trailing items after every date group and selects them without a double-click delay', async () => {
		vi.useFakeTimers();
		try {
			const leadingItem: TestItem = { id: 'new-chat', label: 'New chat' };
			const trailingItems: TestItem[] = [{ id: 'load-more', label: 'Load more', keepOpen: true }];

			const withoutLeading = mountHistory([item('today', 0), item('older', 8)], true, {
				trailingItems,
			});
			expect(
				withoutLeading
					.getComponent({ name: 'N8nDropdownMenu' })
					.props('items')
					.map((menuItem: TestItem) => menuItem.id),
			).toEqual(['group-Today', 'today', 'group-Older', 'older', 'load-more']);

			const loadMore = withoutLeading
				.findAllComponents({ name: 'N8nText' })
				.find((label) => label.text() === 'Load more');
			await loadMore?.trigger('click');
			await loadMore?.trigger('dblclick');
			expect(withoutLeading.emitted('select')).toEqual([['load-more']]);
			expect(withoutLeading.emitted('item-dblclick')).toBeUndefined();

			const withLeading = mountHistory([item('today', 0)], false, { leadingItem, trailingItems });
			expect(
				withLeading
					.getComponent({ name: 'N8nDropdownMenu' })
					.props('items')
					.map((menuItem: TestItem) => menuItem.id),
			).toEqual(['new-chat', 'group-Today', 'today', 'load-more']);
		} finally {
			vi.useRealTimers();
		}
	});

	it('keeps the leading item clickable while loading, instead of hiding it behind skeletons', async () => {
		const leadingItem: TestItem = { id: 'new-chat', label: 'New chat', testId: 'new-chat' };

		const wrapper = mountHistory([], false, { leadingItem, loading: true });

		const dropdown = wrapper.getComponent({ name: 'N8nDropdownMenu' });
		expect(dropdown.props('loading')).toBe(false);
		const items = dropdown.props('items');
		expect(items.map((menuItem: TestItem) => menuItem.id)).toEqual([
			'new-chat',
			'__chat-history-loading__',
		]);
		expect(items[1]).toMatchObject({ header: true });

		await wrapper.getComponent({ name: 'N8nText' }).trigger('click');
		expect(wrapper.emitted('select')).toEqual([['new-chat']]);
	});

	it('delays selection only while waiting for a possible double-click', async () => {
		vi.useFakeTimers();
		try {
			const immediate = mountHistory([item('immediate', 0)]);
			await immediate.getComponent({ name: 'N8nText' }).trigger('click');
			expect(immediate.emitted('select')).toEqual([['immediate']]);

			const deferred = mountHistory([item('deferred', 0)], true);
			const label = deferred.getComponent({ name: 'N8nText' });
			await label.trigger('click');
			expect(deferred.emitted('select')).toBeUndefined();

			await vi.advanceTimersByTimeAsync(300);
			expect(deferred.emitted('select')).toEqual([['deferred']]);

			await label.trigger('click');
			await label.trigger('dblclick');
			await vi.advanceTimersByTimeAsync(300);

			expect(deferred.emitted('select')).toEqual([['deferred']]);
			expect(deferred.emitted('item-dblclick')).toEqual([['deferred']]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('keeps nested actions interactive and lets Tab leave after the last action', async () => {
		const user = userEvent.setup();
		const renderHistory = createComponentRenderer(ChatHistoryDropdown);
		const result = renderHistory({
			props: {
				items: [item('today', 0)],
				searchPlaceholder: 'Search history',
				contentTestId: 'chat-history-list',
				actionButtonLabel: 'Conversation actions',
			},
			slots: { trigger: '<button data-test-id="history-trigger">History</button>' },
		});
		await fireEvent.click(result.getByTestId('history-trigger'));
		const row = result.getByTestId('chat-history-item');
		const rowPointerDown = vi.fn();
		row.addEventListener('pointerdown', rowPointerDown);

		const actionButton = result.getByLabelText('Conversation actions');
		await user.click(actionButton);

		expect(rowPointerDown).toHaveBeenCalledOnce();
		expect(await result.findByText('Delete')).toBeInTheDocument();
		expect(result.getByTestId('chat-history-list')).toBeInTheDocument();
		expect(result.emitted().select).toBeUndefined();

		await user.click(result.getByText('Delete'));
		expect(result.emitted().action).toEqual([['delete', 'today']]);

		const search = result.getByPlaceholderText('Search history');
		search.focus();
		await user.keyboard('{ArrowDown}');
		await user.tab();
		expect(actionButton).toHaveFocus();
		await user.keyboard('{Enter}');
		expect(await result.findByText('Delete')).toBeInTheDocument();
		expect(result.emitted().select).toBeUndefined();

		await user.click(result.getByText('Delete'));
		actionButton.focus();
		await user.tab();
		expect(result.queryByTestId('chat-history-list')).not.toBeInTheDocument();
	});
	it('keeps hover events away from every row only while a row is being renamed', async () => {
		const renderHistory = createComponentRenderer(ChatHistoryDropdown);
		const result = renderHistory({
			props: {
				items: [item('today', 0), item('older', 10)],
				searchPlaceholder: 'Search history',
				contentTestId: 'chat-history-list',
				actionButtonLabel: 'Conversation actions',
				editingItemId: 'today',
			},
			slots: {
				trigger: '<button data-test-id="history-trigger">History</button>',
				'item-edit': '<input aria-label="Rename conversation" />',
			},
		});
		await fireEvent.click(result.getByTestId('history-trigger'));
		const rows = result.getAllByTestId('chat-history-item');

		// The menu moves focus from a row's own hover listeners.
		const hoveredRows = () => {
			const reached: number[] = [];
			rows.forEach((row, index) => {
				const listener = () => reached.push(index);
				for (const type of ['pointermove', 'pointerleave']) {
					row.addEventListener(type, listener);
					row.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
					row.removeEventListener(type, listener);
				}
			});
			return reached;
		};
		expect(hoveredRows()).toEqual([]);

		await result.rerender({ editingItemId: undefined });
		expect(hoveredRows()).toEqual([0, 0, 1, 1]);
	});
	it('keeps clicks and keys inside the edit row away from the row', async () => {
		const renderHistory = createComponentRenderer(ChatHistoryDropdown);
		const result = renderHistory({
			props: {
				items: [item('today', 0)],
				searchPlaceholder: 'Search history',
				contentTestId: 'chat-history-list',
				actionButtonLabel: 'Conversation actions',
				editingItemId: 'today',
			},
			slots: {
				trigger: '<button data-test-id="history-trigger">History</button>',
				'item-edit': '<input aria-label="Rename conversation" />',
			},
		});
		await fireEvent.click(result.getByTestId('history-trigger'));
		const row = result.getByTestId('chat-history-item');
		const reached: string[] = [];
		for (const type of ['pointerdown', 'click', 'keydown']) {
			row.addEventListener(type, () => reached.push(type));
		}

		const input = result.getByLabelText('Rename conversation');
		await fireEvent.pointerDown(input);
		await fireEvent.click(input);
		await fireEvent.keyDown(input, { key: ' ' });

		expect(reached).toEqual([]);
		expect(result.emitted().select).toBeUndefined();
	});
});
