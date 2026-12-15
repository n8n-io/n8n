<script lang="ts">
export type TableHeader<T> = {
	title?: string;
	key?: DeepKeys<T> | string;
	value?: DeepKeys<T> | AccessorFn<T>;
	disableSort?: boolean;
	minWidth?: number;
	width?: number;
	align?: 'end' | 'start' | 'center';
	resize?: boolean;
} & (
	| { title: string; key?: never; value?: never } // Ensures an object with only `title` is valid
	| { key: DeepKeys<T> }
	| { value: DeepKeys<T>; key?: string }
	| { key: string; value: AccessorFn<T> }
);
export type TableSortBy = SortingState;
export type TableOptions = {
	page: number;
	itemsPerPage: number;
	sortBy: Array<{ id: string; desc: boolean }>;
};
</script>

<script setup lang="ts" generic="T extends Record<string, any>">
import type {
	AccessorFn,
	Cell,
	CellContext,
	Column,
	ColumnDef,
	ColumnPinningState,
	CoreColumn,
	CoreOptions,
	DeepKeys,
	HeaderContext,
	PaginationState,
	Row,
	RowSelectionState,
	SortingState,
	Updater,
} from '@tanstack/vue-table';
import { createColumnHelper, FlexRender, getCoreRowModel, useVueTable } from '@tanstack/vue-table';
import { useThrottleFn } from '@vueuse/core';
import { ElSkeletonItem } from 'element-plus';

// `.js` on purpose, unlike the extensionless form used elsewhere in the repo:
// `lodash` is CJS with no `exports` map, so Node cannot resolve the extensionless
// subpath once a consumer loads our `dist` as native ESM. Bundlers accept both.
import get from 'lodash/get.js';
import { computed, h, nextTick, shallowRef, useSlots, useTemplateRef, watch } from 'vue';

import { useI18n } from '../../composables/useI18n';
import { useScrollEdges } from '../../composables/useScrollEdges';
import N8nCheckbox from '../../v2/components/Checkbox/Checkbox.vue';
import N8nPagination, { PAGINATION_ALL_ITEMS_PER_PAGE } from '../N8nPagination';

type VueClass = string | string[] | Record<string, boolean> | undefined;

const props = withDefaults(
	defineProps<{
		items: T[];
		headers: Array<TableHeader<T>>;
		itemsLength: number;
		/** Server page count when groups make pages differ in size. */
		pageCount?: number;
		loading?: boolean;
		multiSort?: boolean;

		showSelect?: boolean;
		/**
		 * For the selection feature to work, the data table must be able to differentiate each row in the data set. This is done using the item-value prop. It designates a property on the item that should contain a unique value. By default the property it looks for is id.
		 * You can also supply a function, if for example the unique value needs to be a composite of several properties. The function receives each item as its first argument
		 */
		itemValue?: CoreOptions<T>['getRowId'] | string;
		returnObject?: boolean;

		itemSelectable?: boolean | DeepKeys<T> | ((row: T) => boolean);
		/**
		 * What the select column shows for a row that `itemSelectable` excludes: a disabled
		 * checkbox, or nothing. Use `hidden` when the row can never be selected, such as a row
		 * with nothing to act on.
		 * @default 'disabled'
		 */
		unselectableCheckbox?: 'disabled' | 'hidden';
		/**
		 * The name of a row, for the accessible name of its checkbox: "Select {name}".
		 * Without it, each row checkbox is named "Select row".
		 */
		rowLabel?: (row: T) => string;
		/**
		 * How many rows the user can select on all pages together. When it is set, a row under
		 * the header offers to select all of them once every row of the page is selected. Then
		 * it offers to clear the selection. The table emits `selectAll`, and the screen adds the
		 * rows of the other pages to the selection. Count the same rows that the screen puts in
		 * the selection: the table shows "all selected" when the selection reaches this count.
		 */
		selectAllCount?: number;
		/**
		 * Whether every row of every page is selected. Give it when the selection can hold rows
		 * that `selectAllCount` does not count, such as rows that a search hides. Without it, the
		 * table compares the size of the selection with `selectAllCount`.
		 */
		allSelected?: boolean;
		/** The noun for the rows in the select-all row, such as "node" and "nodes". */
		itemNoun?: { one: string; other: string };
		/**
		 * The `data-attr` of the select-all button, so analytics can identify it. While the button
		 * clears the selection, it gets the same name with `-clear`.
		 */
		selectAllDataAttr?: string;
		pageSizes?: number[];
		/**
		 * Render the pager. Set this to false when the screen loads more rows itself.
		 * @default true
		 */
		pagination?: boolean;
		/**
		 * Show an All option in the page size selector.
		 * Selecting it sets items per page to `PAGINATION_ALL_ITEMS_PER_PAGE`.
		 * @default false
		 */
		showAll?: boolean;
		rowProps?: { class?: VueClass } | ((row: T, index: number) => { class?: VueClass });
		/**
		 * How many leading columns stay in place while the table scrolls horizontally.
		 * The selection column is pinned in front of these when it is shown.
		 * @default 0
		 */
		pinColumns?: number;
		/**
		 * How many trailing columns stay visible while the table scrolls horizontally.
		 * Leading pinned columns take precedence if the counts overlap.
		 * @default 0
		 */
		pinEndColumns?: number;
		/**
		 * The group of a row. The table shows a group row before the first row of each group,
		 * with one cell for each column, filled by the `group.<column>` slots. A row without a
		 * group gets no group row. The rows must arrive sorted by group.
		 */
		groupBy?: (row: T) => string | undefined;
		/**
		 * Group rows with no rows of their own on this page, such as an empty group or a group
		 * that the server folded. Each shows before the row at `index`, or after the last row
		 * when `index` is past it.
		 */
		extraGroups?: Array<{ group: string; index: number }>;
		/** Groups that the user folded. Their group rows stay, and their rows are not rendered. */
		collapsedGroups?: string[];
		/** Props of the group row of a group, such as a class. */
		groupRowProps?: (group: string) => { class?: VueClass };
	}>(),
	{
		itemSelectable: undefined,
		unselectableCheckbox: 'disabled',
		// Undefined, not false: without the prop, the table uses the size of the selection.
		allSelected: undefined,
		itemValue: 'id',
		pageSizes: () => [10, 25, 50, 100],
		pagination: true,
		showAll: false,
		rowProps: undefined,
		pinColumns: 0,
		pinEndColumns: 0,
		groupBy: undefined,
		extraGroups: () => [],
		collapsedGroups: () => [],
		groupRowProps: undefined,
	},
);

const slots = useSlots();
defineSlots<{
	[key: `item.${string}`]: (props: { value: unknown; item: T }) => void;
	/** The content of a column header, in place of its title. */
	[key: `header.${string}`]: () => void;
	item: (props: { item: T; cells: Array<Cell<T, unknown>> }) => void;
	cover?: () => void;
	/** One cell of a group row. `item` is the first row of the group, or undefined for an extra group. */
	[key: `group.${string}`]: (props: { item: T | undefined; group: string }) => void;
}>();

const emit = defineEmits<{
	// eslint-disable-next-line @typescript-eslint/naming-convention
	'update:options': [payload: TableOptions];
	// eslint-disable-next-line @typescript-eslint/naming-convention
	'click:row': [event: MouseEvent, payload: { item: T }];
	'click:group': [event: MouseEvent, payload: { group: string }];
	/** The user asks to select the rows of every page. The screen updates the selection. */
	selectAll: [];
}>();

const { t } = useI18n();

const data = shallowRef<T[]>(props.items.concat());
watch(
	() => props.items,
	() => {
		data.value = props.items.concat();
	},
	// the sync will NOT work without the deep watcher
	{ deep: true },
);

/** The group whose group row shows before the row at `index`, if that row starts a group. */
function groupStartingAt(rows: Array<Row<T>>, index: number): string | undefined {
	if (!props.groupBy) return undefined;
	const group = props.groupBy(rows[index].original);
	if (group === undefined) return undefined;
	return index > 0 && props.groupBy(rows[index - 1].original) === group ? undefined : group;
}

type BodyEntry =
	| { kind: 'group'; key: string; group: string; item: T | undefined }
	| { kind: 'row'; key: string; row: Row<T> };

/** The rows of the body in order: the data rows, with each group row before its first row. */
function bodyEntries(): BodyEntry[] {
	const rows = table.getRowModel().rows;
	const entries: BodyEntry[] = [];
	const extrasAt = (index: number, last: boolean) =>
		props.extraGroups
			.filter((extra) => (last ? extra.index >= index : extra.index === index))
			.map(
				({ group }): BodyEntry => ({
					kind: 'group',
					key: `group-${group}`,
					group,
					item: undefined,
				}),
			);
	rows.forEach((row, index) => {
		entries.push(...extrasAt(index, false));
		const group = groupStartingAt(rows, index);
		if (group !== undefined) {
			entries.push({ kind: 'group', key: `group-${group}-${row.id}`, group, item: row.original });
		}
		entries.push({ kind: 'row', key: row.id, row });
	});
	entries.push(...extrasAt(rows.length, true));
	return entries;
}

function isRowCollapsed(row: T): boolean {
	const group = props.groupBy?.(row);
	return group !== undefined && props.collapsedGroups.includes(group);
}

function groupCellAlign(column: CoreColumn<T, unknown>) {
	const align = getColumnMeta(column).cellProps.align;
	return align ? `cell-align--${align}` : undefined;
}

function itemKeySlot(info: CellContext<T, unknown>) {
	const slotName = `item.${info.column.id}` as const;
	return slots[slotName]
		? slots[slotName]({ item: info.row.original, value: info.getValue() })
		: info.getValue();
}

/** Renders the `header.<column>` slot when the page gives one, or else the title. */
function headerSlot(column: TableHeader<T>) {
	return (context: HeaderContext<T, unknown>) => {
		const slot = slots[`header.${context.column.id}`];
		return slot ? slot() : getHeaderTitle(column);
	};
}

function isValueAccessor(column: TableHeader<T>): column is Required<TableHeader<T>> {
	return !!column.value;
}

function getHeaderTitle(column: TableHeader<T>) {
	const value = typeof column.value === 'function' ? '' : column.value;

	return column.title ?? column.key ?? value;
}

function isAccessorColumn(
	column: TableHeader<T>,
): column is Omit<TableHeader<T>, 'key' | 'value'> & { key: string; value: AccessorFn<T> } {
	return typeof column.value === 'function';
}

type ColumnMeta = {
	cellProps: {
		align?: 'end' | 'start' | 'center';
	};
};

const getColumnMeta = (column: CoreColumn<T, unknown>) => {
	return (column.columnDef.meta ?? { cellProps: { align: 'start' } }) as ColumnMeta;
};

function getRowProps(row: T, index: number) {
	if (typeof props.rowProps === 'function') {
		return props.rowProps(row, index);
	}
	return props.rowProps;
}

const MIN_COLUMN_WIDTH = 75;

function getValueAccessor(column: Required<TableHeader<T>>) {
	if (isAccessorColumn(column)) {
		return columnHelper.accessor(column.value, {
			id: column.key,
			cell: itemKeySlot,
			header: headerSlot(column),
			enableSorting: !column.disableSort,
			enableResizing: column.resize ?? true,
			minSize: column.minWidth ?? MIN_COLUMN_WIDTH,
			size: column.width,
			meta: {
				cellProps: {
					align: column.align ?? 'start',
				},
			},
		});
	} else {
		return columnHelper.accessor(column.value, {
			id: column.key ?? column.value,
			cell: itemKeySlot,
			header: headerSlot(column),
			enableSorting: !column.disableSort,
			enableResizing: column.resize ?? true,
			minSize: column.minWidth ?? MIN_COLUMN_WIDTH,
			size: column.width,
			meta: {
				cellProps: {
					align: column.align ?? 'start',
				},
			},
		});
	}
}

function mapHeaders(columns: Array<TableHeader<T>>) {
	return columns.map((column, index) => {
		if (isValueAccessor(column)) {
			return getValueAccessor(column);
		}

		if (column.key) {
			const accessor = column.key;
			//@ts-expect-error key is marked as a string
			return columnHelper.accessor(column.key, {
				id: accessor,
				cell: itemKeySlot,
				header: headerSlot(column),
				enableSorting: !column.disableSort,
				enableResizing: column.resize ?? true,
				minSize: column.minWidth ?? MIN_COLUMN_WIDTH,
				size: column.width,
				meta: {
					cellProps: {
						align: column.align ?? 'start',
					},
				},
			});
		}

		return columnHelper.display({
			id: `display_column_${index}`,
			header: headerSlot(column),
			size: column.width,
			meta: {
				cellProps: {
					align: column.align ?? 'start',
				},
			},
		});
	});
}

const columnsDefinition = computed(() => {
	return [...(props.showSelect ? [selectColumn] : []), ...mapHeaders(props.headers)];
});

const columnPinning = computed<ColumnPinningState>(() => {
	const ids = columnsDefinition.value
		.map((column) => column.id)
		.filter((id): id is string => id !== undefined);
	const pinnedCount = props.pinColumns > 0 ? props.pinColumns + (props.showSelect ? 1 : 0) : 0;
	const left = ids.slice(0, pinnedCount);
	const right =
		props.pinEndColumns > 0
			? ids.slice(-props.pinEndColumns).filter((id) => !left.includes(id))
			: [];
	return { left, right };
});

// Only the sorted header gets aria-sort, as in the WAI-ARIA sortable table pattern.
function getAriaSort(column: Column<T, unknown>) {
	const direction = column.getIsSorted();
	if (!direction) return undefined;
	return direction === 'asc' ? 'ascending' : 'descending';
}

function getPinnedCellBindings(column: Column<T, unknown>) {
	const side = column.getIsPinned();
	if (!side) return undefined;
	if (side === 'right') {
		return {
			class: column.getIsFirstColumn('right') ? 'is-pinned is-pinned-end-edge' : 'is-pinned',
			style: { right: `${column.getAfter('right')}px` },
		};
	}

	return {
		class: column.getIsLastColumn('left') ? 'is-pinned is-pinned-edge' : 'is-pinned',
		style: { left: `${column.getStart('left')}px` },
	};
}

const scrollContainer = useTemplateRef<HTMLElement>('scrollContainer');
const tableElement = useTemplateRef<HTMLTableElement>('tableElement');
const { canScrollLeft, canScrollRight } = useScrollEdges(scrollContainer, {
	axis: 'horizontal',
	content: tableElement,
});

// The browser scrolls a focused element into view only when it is fully hidden, and it counts a
// cell under the sticky header or a pinned column as visible. So keyboard focus moves the cell
// clear of them here. A scroll padding would also make a focused header or pinned cell scroll
// the table away. A pointer focus does not scroll: the table would move under the pointer.
let isPointerFocus = false;

// The browser moves the focus in the same task as pointerdown, so the flag covers only that focus.
function markPointerFocus() {
	isPointerFocus = true;
	setTimeout(() => (isPointerFocus = false));
}

function revealKeyboardFocus(event: FocusEvent) {
	const container = scrollContainer.value;
	if (isPointerFocus || !container || !(event.target instanceof Element)) return;
	event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });

	const cell = event.target.closest('td, th');
	if (!cell || !container.contains(cell)) return;
	const cellRect = cell.getBoundingClientRect();

	if (!cell.classList.contains('is-pinned')) {
		const viewLeft = container.getBoundingClientRect().left + container.clientLeft;
		const clearLeft = viewLeft + table.getLeftTotalSize();
		const clearRight = viewLeft + container.clientWidth - table.getRightTotalSize();
		if (cellRect.left < clearLeft) {
			container.scrollLeft -= clearLeft - cellRect.left;
		} else if (cellRect.right > clearRight) {
			// A cell wider than the clear area keeps its start in view.
			container.scrollLeft += Math.min(cellRect.right - clearRight, cellRect.left - clearLeft);
		}
	}

	const header = tableElement.value?.tHead;
	if (header && !header.contains(cell)) {
		const covered = header.getBoundingClientRect().bottom - cellRect.top;
		if (covered > 0) container.scrollTop -= covered;
	}
}

const page = defineModel<number>('page', { default: 0 });
watch(page, () => table.setPageIndex(page.value));

const itemsPerPage = defineModel<number>('items-per-page', { default: 10 });

const ALL_PAGE_SKELETON_ROWS = 10;

const skeletonRowCount = computed(() =>
	itemsPerPage.value === PAGINATION_ALL_ITEMS_PER_PAGE
		? ALL_PAGE_SKELETON_ROWS
		: itemsPerPage.value,
);

watch(itemsPerPage, (value) => {
	if (value === PAGINATION_ALL_ITEMS_PER_PAGE) {
		void emitUpdateOptions({
			page: page.value,
			itemsPerPage: value,
			sortBy: sortBy.value,
		});
		return;
	}

	table.setPageSize(value);
});

const paginationState = computed<PaginationState>(() => ({
	pageIndex: page.value,
	pageSize: itemsPerPage.value,
}));

const showPagination = computed(
	() =>
		props.pagination &&
		(props.itemsLength > Math.min(...props.pageSizes) || (props.pageCount ?? 0) > 1),
);

const sortBy = defineModel<SortingState>('sort-by', { default: () => [], required: false });

function handleSortingChange(updaterOrValue: Updater<SortingState>) {
	const newValue =
		typeof updaterOrValue === 'function' ? updaterOrValue(sortBy.value) : updaterOrValue;
	sortBy.value = newValue;

	// Use newValue instead of sortBy.value to ensure the latest value is used
	// This is because of the async nature of the Vue reactivity system
	emit('update:options', {
		page: page.value,
		itemsPerPage: itemsPerPage.value,
		sortBy: newValue,
	});
}

// Other pages exist when the table has more rows than it shows.
const pageCheckboxLabel = computed(() =>
	props.itemsLength > props.items.length ? t('dataTable.select.page') : t('dataTable.select.all'),
);

const SELECT_COLUMN_ID = 'data-table-select';
const selectColumn: ColumnDef<T> = {
	id: SELECT_COLUMN_ID,
	enableResizing: false,
	// 16px leading inset, 16px checkbox, 8px trailing padding.
	size: 40,
	enablePinning: true,
	// The selection can hold rows of other pages, so the header checkbox shows and changes the
	// rows of this page only.
	header: ({ table }) => {
		return h(N8nCheckbox, {
			modelValue: table.getIsAllPageRowsSelected(),
			indeterminate: table.getIsSomePageRowsSelected(),
			disabled: !table.getRowModel().rows.some((row) => row.getCanSelect()),
			'aria-label': pageCheckboxLabel.value,
			'data-test-id': 'data-table-select-page',
			'onUpdate:modelValue': (value: boolean) => {
				table.toggleAllPageRowsSelected(value);
			},
		});
	},
	cell: ({ row }) => {
		if (!row.getCanSelect() && props.unselectableCheckbox === 'hidden') return null;
		return h(N8nCheckbox, {
			modelValue: row.getIsSelected(),
			disabled: !row.getCanSelect(),
			'aria-label': props.rowLabel
				? t('dataTable.select.row', { name: props.rowLabel(row.original) })
				: t('dataTable.select.rowUnnamed'),
			'onUpdate:modelValue': (value: boolean) => {
				row.toggleSelected(value);
			},
		});
	},
	meta: {
		cellProps: {
			align: 'start',
		},
	},
};

function getRowId(originalRow: T, index: number, parent?: Row<T>): string {
	if (typeof props.itemValue === 'function') {
		return props.itemValue(originalRow, index, parent);
	}

	return String(get(originalRow, props.itemValue));
}

function handleRowSelectionChange(updaterOrValue: Updater<RowSelectionState>) {
	const newValue =
		typeof updaterOrValue === 'function' ? updaterOrValue(rowSelection.value) : updaterOrValue;

	if (props.returnObject) {
		// A selected item of another page has no row here, so it keeps the object that the parent gave.
		const { rowsById } = table.getRowModel();
		selection.value = Object.keys(newValue).flatMap((id) => {
			const item = rowsById[id]?.original ?? selectedById.value.get(id);
			return item === undefined || typeof item === 'string' ? [] : [item];
		});
	} else {
		selection.value = Object.keys(newValue);
	}
}

const selection = defineModel<string[] | T[]>('selection');

/** The selected ids or items, by row id. */
const selectedById = computed(
	() =>
		new Map(
			(selection.value ?? []).map((item, index) => [
				typeof item === 'string' ? item : getRowId(item, index),
				item,
			]),
		),
);

// Derived from the selection model so external writes (e.g. a parent
// clearing it) reach the row checkboxes
const rowSelection = computed(() =>
	Object.fromEntries([...selectedById.value.keys()].map((id): [string, boolean] => [id, true])),
);

const emitUpdateOptions = useThrottleFn(
	(payload: TableOptions) => emit('update:options', payload),
	100,
);

const columnHelper = createColumnHelper<T>();
const table = useVueTable({
	// A getter, not the ref: the table copies a ref into a plain value, so the header checkbox and
	// the select-all row would keep the state of the previous page.
	get data() {
		return data.value;
	},
	// A getter keeps the column set reactive, so tables can add/remove columns
	// after mount (e.g. contextual columns that depend on the active tab).
	get columns() {
		return columnsDefinition.value;
	},
	get pageCount() {
		return props.pageCount;
	},
	get rowCount() {
		return props.itemsLength;
	},
	state: {
		get sorting() {
			return sortBy.value;
		},
		get pagination() {
			return paginationState.value;
		},
		get rowSelection() {
			return rowSelection.value;
		},
		get columnPinning() {
			return columnPinning.value;
		},
	},
	getCoreRowModel: getCoreRowModel(),
	onSortingChange: handleSortingChange,
	onPaginationChange(updaterOrValue) {
		const newValue =
			typeof updaterOrValue === 'function' ? updaterOrValue(paginationState.value) : updaterOrValue;

		// prevent duplicate events from being fired
		void emitUpdateOptions({
			page: newValue.pageIndex,
			itemsPerPage: newValue.pageSize,
			sortBy: sortBy.value,
		});
	},
	manualSorting: true,
	enableMultiSort: props.multiSort,
	manualPagination: true,
	columnResizeMode: 'onChange',
	columnResizeDirection: 'ltr',
	getRowId,
	enableRowSelection: (row) => {
		if (typeof props.itemSelectable === 'undefined') {
			return true;
		}
		if (typeof props.itemSelectable === 'boolean') {
			return props.itemSelectable;
		}

		if (typeof props.itemSelectable === 'function') {
			return props.itemSelectable(row.original);
		}

		return Boolean(get(row.original, props.itemSelectable));
	},
	onRowSelectionChange: handleRowSelectionChange,
});

function nounFor(count: number) {
	return count === 1
		? (props.itemNoun?.one ?? t('dataTable.selectAll.itemNoun.one'))
		: (props.itemNoun?.other ?? t('dataTable.selectAll.itemNoun.other'));
}

/** The text and the action of the select-all row, or undefined when the row is hidden. */
const selectAllRow = computed(() => {
	const total = props.selectAllCount;
	if (!props.showSelect || total === undefined || !table.getIsAllPageRowsSelected()) {
		return undefined;
	}

	const pageCount = table.getRowModel().rows.filter((row) => row.getCanSelect()).length;
	// With every row on this page, the header checkbox already selects them all.
	if (total <= pageCount) return undefined;

	if (props.allSelected ?? (selection.value?.length ?? 0) >= total) {
		return {
			allSelected: true,
			status: t('dataTable.selectAll.allSelected', { count: total, noun: nounFor(total) }),
			action: t('selectedItemsInfo.clearSelection'),
			dataAttr: props.selectAllDataAttr ? `${props.selectAllDataAttr}-clear` : undefined,
		};
	}

	return {
		allSelected: false,
		status: t(
			pageCount === 1
				? 'dataTable.selectAll.pageSelected.one'
				: 'dataTable.selectAll.pageSelected.other',
			{ count: pageCount, noun: nounFor(pageCount) },
		),
		action: t('dataTable.selectAll.selectAll', { count: total, noun: nounFor(total) }),
		dataAttr: props.selectAllDataAttr,
	};
});

// A click in the select cell of a row with a checkbox is for the selection, so it does not also act
// on the row. A cell without a checkbox (`unselectableCheckbox: 'hidden'`) is part of the row.
function onRowClick(event: MouseEvent, item: T) {
	const selectCell =
		event.target instanceof Element ? event.target.closest('td.cell-select') : null;
	if (selectCell?.querySelector('[role="checkbox"]')) return;
	emit('click:row', event, { item });
}

async function onSelectAllAction() {
	if (!selectAllRow.value?.allSelected) {
		emit('selectAll');
		return;
	}

	selection.value = [];
	// The row and its focused button go away, so the focus moves to the header checkbox.
	await nextTick();
	focusPageCheckbox();
}

/**
 * Moves the focus to the header checkbox. Returns false when the checkbox is not there or is
 * disabled, so that the screen can move the focus to a different control.
 */
function focusPageCheckbox(): boolean {
	const checkbox = tableElement.value?.tHead?.querySelector<HTMLButtonElement>('[role="checkbox"]');
	if (!checkbox || checkbox.disabled) return false;
	checkbox.focus();
	return true;
}

defineExpose({ focusPageCheckbox });
</script>

<template>
	<div>
		<div
			class="n8n-data-table-server-wrapper"
			:class="{
				'is-scrolled-left': canScrollLeft,
				'can-scroll-right': canScrollRight,
				'has-pinned-end': pinEndColumns > 0,
			}"
		>
			<div
				ref="scrollContainer"
				class="table-scroll"
				@focusin="revealKeyboardFocus"
				@pointerdown.capture="markPointerFocus"
			>
				<table
					ref="tableElement"
					class="n8n-data-table-server"
					:class="{ 'table--loading': loading }"
					:style="{
						width: `${table.getTotalSize()}px`,
						borderSpacing: 0,
						minWidth: '100%',
						tableLayout: 'fixed',
					}"
				>
					<thead
						:style="{ position: 'sticky', top: 0, zIndex: 2 }"
						:class="{
							loading,
							'is-resizing': Boolean(table.getState().columnSizingInfo.isResizingColumn),
						}"
					>
						<tr v-for="headerGroup in table.getHeaderGroups()" :key="headerGroup.id">
							<template v-for="header in headerGroup.headers" :key="header.id">
								<th
									v-bind="getPinnedCellBindings(header.column)"
									:style="{
										width: `${header.getSize()}px`,
										maxWidth: `${header.getSize()}px`,
									}"
									:class="{
										'cell-select': header.column.id === SELECT_COLUMN_ID,
										[`cell-align--${getColumnMeta(header.column).cellProps.align}`]: true,
									}"
									:aria-sort="getAriaSort(header.column)"
								>
									<div class="cell-content">
										<!-- A resize drag that ends on the title sends its click to the th, so it does not sort. -->
										<button
											v-if="header.column.getCanSort()"
											type="button"
											class="sort-button"
											@click="header.column.getToggleSortingHandler()?.($event)"
										>
											<FlexRender
												v-if="!header.isPlaceholder"
												:render="header.column.columnDef.header"
												:props="header.getContext()"
											/>
											<!-- aria-sort on the th already tells the direction. -->
											<span
												v-if="header.column.getIsSorted()"
												class="sort-indicator"
												aria-hidden="true"
											>
												{{ { asc: '↑', desc: '↓' }[header.column.getIsSorted() as string] }}
											</span>
										</button>
										<FlexRender
											v-else-if="!header.isPlaceholder"
											:render="header.column.columnDef.header"
											:props="header.getContext()"
										/>
									</div>

									<div
										v-if="header.column.getCanResize()"
										:class="{ resizer: true, ['is-resizing']: header.column.getIsResizing() }"
										@mousedown.stop="header.getResizeHandler()?.($event)"
										@touchstart="header.getResizeHandler()?.($event)"
										@dblclick="header.column.resetSize()"
									></div>
								</th>
							</template>
						</tr>
						<tr v-if="loading">
							<th :colspan="table.getVisibleFlatColumns().length" class="loading-row">
								<div class="progress-bar">
									<div class="progress-bar-value"></div>
								</div>
							</th>
						</tr>
					</thead>
					<tbody>
						<tr v-if="selectAllRow" class="select-all-row">
							<td :colspan="table.getVisibleFlatColumns().length">
								<div class="select-all" data-test-id="data-table-select-all">
									{{ selectAllRow.status }}
									<!-- One button for both actions keeps the focus when the action changes. -->
									<button
										type="button"
										class="select-all-action"
										data-test-id="data-table-select-all-action"
										:data-attr="selectAllRow.dataAttr"
										@click="onSelectAllAction"
									>
										{{ selectAllRow.action }}
									</button>
								</div>
							</td>
						</tr>
						<template v-if="slots.cover">
							<tr>
								<td class="cover" :colspan="table.getVisibleFlatColumns().length">
									<slot name="cover" />
								</td>
							</tr>
						</template>
						<template v-if="loading && !table.getRowModel().rows.length">
							<tr v-for="item in skeletonRowCount" :key="item">
								<td
									v-for="coll in table.getVisibleFlatColumns()"
									:key="coll.id"
									v-bind="getPinnedCellBindings(coll)"
									class="el-skeleton is-animated"
								>
									<ElSkeletonItem />
								</td>
							</tr>
						</template>
						<!-- Extra groups show with no rows too, such as a group with no rows of its own. -->
						<template v-else>
							<template v-for="entry in bodyEntries()" :key="entry.key">
								<tr
									v-if="entry.kind === 'group'"
									class="group-row"
									v-bind="groupRowProps?.(entry.group)"
									data-test-id="data-table-group-row"
									@click="emit('click:group', $event, { group: entry.group })"
								>
									<td
										v-for="column in table.getVisibleFlatColumns()"
										:key="column.id"
										v-bind="getPinnedCellBindings(column)"
										:style="{
											width: `${column.getSize()}px`,
											maxWidth: `${column.getSize()}px`,
										}"
										:class="groupCellAlign(column)"
									>
										<slot
											:name="`group.${column.id}`"
											v-bind="{ item: entry.item, group: entry.group }"
										/>
									</td>
								</tr>
								<template v-else-if="!isRowCollapsed(entry.row.original)">
									<slot
										name="item"
										v-bind="{ item: entry.row.original, cells: entry.row.getVisibleCells() }"
									>
										<tr
											v-bind="getRowProps(entry.row.original, entry.row.index)"
											@click="onRowClick($event, entry.row.original)"
										>
											<template v-for="cell in entry.row.getVisibleCells()" :key="cell.id">
												<td
													v-bind="getPinnedCellBindings(cell.column)"
													:style="{
														width: `${cell.column.getSize()}px`,
														maxWidth: `${cell.column.getSize()}px`,
													}"
													:class="{
														'cell-select': cell.column.id === SELECT_COLUMN_ID,
														[`cell-align--${getColumnMeta(cell.column).cellProps.align}`]: Boolean(
															getColumnMeta(cell.column).cellProps.align,
														),
													}"
												>
													<div class="cell-content">
														<FlexRender
															:render="cell.column.columnDef.cell"
															:props="cell.getContext()"
														/>
													</div>
												</td>
											</template>
										</tr>
									</slot>
								</template>
							</template>
						</template>
					</tbody>
				</table>
			</div>
		</div>
		<!-- Screen readers often skip a live region that is added with its text, so this one stays
		     in the page while the select-all row comes and goes. -->
		<div
			v-if="showSelect && selectAllCount !== undefined"
			role="status"
			class="select-all-status"
			data-test-id="data-table-select-all-status"
		>
			{{ selectAllRow?.status }}
		</div>
		<div v-if="showPagination" class="table-pagination">
			<N8nPagination
				:page="page + 1"
				:items-per-page="itemsPerPage"
				:total="
					pageCount !== undefined && itemsPerPage > 0 ? pageCount * itemsPerPage : itemsLength
				"
				:page-sizes="pageSizes"
				:show-all="showAll"
				:show-total="false"
				@update:page="page = $event - 1"
				@update:items-per-page="itemsPerPage = $event"
			/>
		</div>
	</div>
</template>

<style lang="scss" scoped>
@use '../../css/mixins/motion';
@use '../../css/mixins/focus';
@use '../../css/mixins/utils';

/* Not `N8nVisuallyHidden`: it sets aria-hidden, so screen readers would not read the region. */
.select-all-status {
	@include utils.utils-sr-only;
}

.n8n-data-table-server {
	height: 100%;
	font-size: var(--font-size--sm);

	.sort-indicator {
		display: inline;
		margin-inline-start: var(--spacing--4xs);
	}

	.sort-button {
		/* A button is an atomic inline box, so it truncates the title itself. */
		display: block;
		width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		padding: 0;
		border: none;
		background: none;
		color: inherit;
		font: inherit;
		text-align: inherit;
		cursor: pointer;

		/* Clicks anywhere in the header cell sort, as before the button. The resizer stays on top. */
		&::after {
			content: '';
			position: absolute;
			inset: 0;
			border-radius: var(--radius);
		}

		/* The ring outlines the whole cell, which is the click target. */
		&:focus-visible {
			outline: none;
		}

		&:focus-visible::after {
			@include focus.focus-ring;
			/* Inset, so a neighbouring sticky cell cannot cover the ring. */
			outline-offset: calc(-1 * var(--focus--border-width));
		}
	}

	table {
		width: 100%;
		border-collapse: separate;
		border-spacing: 0;
		white-space: nowrap;

		> thead {
			position: sticky;
			top: 0;
			z-index: 2;
		}
	}

	th {
		position: relative;
		isolation: isolate;
		color: var(--color--text);
		font-weight: var(--font-weight--medium);
		font-size: 12px;
		padding: 0 8px;
		height: 36px;
		white-space: nowrap;

		&:first-child {
			padding-left: 16px;
		}

		&:last-child {
			padding-right: 16px;
		}
	}

	thead {
		background-color: var(--color--background--light-1);
		border-bottom: 1px solid var(--color--foreground);
	}

	th.is-pinned,
	td.is-pinned {
		position: sticky;
		z-index: 1;
	}

	th.is-pinned {
		background-color: var(--color--background--light-1);
	}

	td.is-pinned {
		background-color: inherit;
	}

	tbody > tr {
		&:hover {
			background-color: var(--color--background--light-2);
		}

		&:last-child > td {
			border-bottom: 0;
		}
	}

	tbody tr {
		background-color: var(--color--background--light-3);
		border-bottom: 1px solid var(--color--foreground);
		// No border at all: a transparent one still takes 1px and shows the darker
		// background behind the table in dark mode.
		&:last-child {
			border-bottom: none;
		}
	}

	/* A group row heads the rows below it, and the select-all row tells about the selection.
	   Neither is a data row: a quiet colour and no hover. */
	tbody > tr.group-row,
	tbody > tr.group-row:hover,
	tbody > tr.select-all-row,
	tbody > tr.select-all-row:hover {
		background-color: var(--color--background--light-2);
	}

	tr.select-all-row > td {
		height: auto;
		padding: var(--spacing--3xs) var(--spacing--sm);
		text-align: center;
		white-space: normal;
	}

	.select-all {
		color: var(--color--text);
		font-size: var(--font-size--2xs);
	}

	.select-all-action {
		padding: 0;
		border: none;
		background: none;
		color: var(--color--text--shade-1);
		font: inherit;
		font-weight: var(--font-weight--medium);
		cursor: pointer;

		&:hover {
			text-decoration: underline;
		}

		@include focus.focus-visible-ring;
	}

	td {
		color: var(--color--text--shade-1);
		padding: 0 8px;
		height: 48px;
		overflow: hidden;

		&:first-child {
			padding-left: 16px;
		}
		&:last-child {
			padding-right: 16px;
		}

		&.cover {
			width: 0;
			height: 0;
			padding: 0;
			border: 0;
			overflow: visible;
		}
	}

	th.cell-select,
	td.cell-select {
		overflow: visible;

		.cell-content {
			overflow: visible;
		}
	}
}

.n8n-data-table-server-wrapper {
	position: relative;
	border-radius: 8px;
	border: 1px solid var(--color--foreground);
	overflow: hidden;

	// border-right on a sticky cell scrolls away. This line stays with the cell, under the scrollbar.
	&.is-scrolled-left .is-pinned-edge::after {
		content: '';
		position: absolute;
		top: 0;
		right: 0;
		bottom: 0;
		width: 1px;
		background-color: var(--color--foreground);
		pointer-events: none;
	}

	// A shadow fades in over the right edge while columns are still hidden past it.
	&::after {
		content: '';
		position: absolute;
		top: 0;
		right: 0;
		bottom: 0;
		width: var(--spacing--xl);
		z-index: 3;
		pointer-events: none;
		opacity: 0;
		background: linear-gradient(to left, var(--shadow-color), transparent);
		transition: opacity var(--duration--snappy) var(--easing--ease-out);

		@include motion.reduced-motion;
	}

	&.can-scroll-right::after {
		opacity: 1;
	}

	&.has-pinned-end::after {
		display: none;
	}

	&.can-scroll-right .is-pinned-end-edge {
		border-left: var(--border);
	}
}

.table-scroll {
	max-height: 100%;
	// No reserved scrollbar gutter: the header and the row dividers run the full width, and a
	// scrollbar shows only while the rows overflow.
	overflow: auto;
	position: relative;
}

th.loading-row {
	background-color: transparent;
	padding: 0 !important;
	border: 0 !important;
	height: 0;
	position: relative;
}

.progress-bar {
	position: absolute;
	height: 2px;
	width: 100%;
	overflow: hidden;
}

.progress-bar-value {
	width: 100%;
	height: 100%;
	background-color: var(--color--primary);
	animation: indeterminateAnimation 1s infinite linear;
	transform-origin: 0% 50%;
	position: absolute;
}

@keyframes indeterminateAnimation {
	0% {
		transform: translateX(0) scaleX(0);
	}
	40% {
		transform: translateX(0) scaleX(0.4);
	}
	100% {
		transform: translateX(100%) scaleX(0.5);
	}
}

.table--loading {
	td {
		opacity: 0.38;
	}
}

.table-pagination {
	margin-top: var(--spacing--xs);
	display: flex;
	justify-content: flex-end;
	align-items: center;
}

.resizer {
	position: absolute;
	top: 0;
	height: 100%;
	width: 3px;
	background: var(--color--primary);
	cursor: col-resize;
	user-select: none;
	touch-action: none;
	right: 0;
	display: none;
	z-index: 1;
	&:hover {
		display: block;
	}
}

.resizer.is-resizing {
	display: block;
}

/* During a drag, show only the bar of the column that the user resizes. */
thead:not(.is-resizing) th:hover:not(:last-child) > .resizer {
	display: block;
}

.cell-content {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	min-width: 0;
}

.cell-align {
	&--start {
		text-align: start;
	}

	&--end {
		text-align: end;
	}

	&--center {
		text-align: center;
	}
}
</style>
