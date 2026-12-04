<script setup lang="ts">
import type { PolicyAction, PolicyProject, TypeUsage } from '@n8n/api-types';
import {
	N8nButton,
	N8nCheckbox,
	N8nDropdownMenu,
	N8nEmptyState,
	N8nIcon,
	N8nInput,
	N8nNodeIcon,
	N8nPagination,
	N8nText,
	N8nTooltip,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { N8nDataTableServer, type TableHeader, type TableOptions } from '@n8n/design-system/legacy';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';

import { ACCESS_ICON, ACCESS_LABEL_KEY } from './accessDisplay';
import ProjectPoliciesCell from './ProjectPoliciesCell.vue';
import { accessLabelKey, RESTRICTED_BY_DEFAULT_KEY, type AccessOption } from './accessOptions';
import type { TypeAccessRow, TypeIcon } from './typeAccessTable.types';
import PolicySelectionBar from '../components/PolicySelectionBar.vue';
import { SET_BY_LABEL_KEY, type TypeAccessSetBy } from '../type-availability-policies.constants';

export type TypeAccessTableRow = TypeAccessRow & {
	displayName: string;
	icon: TypeIcon;
	/** Null when the counts are not known, so the usage cells show no value. */
	usage?: TypeUsage | null;
	/** Who decides the access. Rows that show the Set by column carry it. */
	setBy?: TypeAccessSetBy;
	/** A locked row that a project `allow` rule cannot open. */
	blockedAllow?: boolean;
	/** The team projects whose own policy restricts the type. Null when the lists are not known. */
	restrictedBy?: PolicyProject[] | null;
};

/** The usage counts that the table shows. The Projects column shows project policies instead. */
type UsageColumnKey = Exclude<keyof TypeUsage, 'projects'>;

/** The filters by who sets the access. A row that the instance sets and allows has none. */
type SetByFilter = Exclude<TypeAccessSetBy, 'instance'>;
/** The rows that the instance leaves to projects and the project does not allow. */
type ByDefaultFilter = 'byDefault';
type AccessFilter = 'all' | PolicyAction | SetByFilter | ByDefaultFilter;

type SourceFilter = 'all' | 'builtIn' | 'community';

const props = withDefaults(
	defineProps<{
		rows: TypeAccessTableRow[];
		loading: boolean;
		searchPlaceholder: string;
		noMatchText: string;
		/** A bulk change of the selection is in progress. */
		bulkBusy?: boolean;
		/** Shows the checkboxes and the bulk bar. */
		selectable?: boolean;
		/** Adds the Source section to the filter, for the rows that carry `community`. */
		showSource?: boolean;
		/** The usage columns to show, in table order. An empty list shows none. */
		usageColumns?: UsageColumnKey[];
		/** Shows the Set by column, and the filters by who sets the access. */
		showSetBy?: boolean;
		/** Shows the Projects column, from `restrictedBy` of each row. */
		showProjectPolicies?: boolean;
		/** Every team project, so a cell can say that all of them restrict the type. */
		projectCount?: number;
	}>(),
	{
		bulkBusy: false,
		selectable: true,
		usageColumns: () => ['uses', 'workflows', 'activeWorkflows'],
		showSetBy: false,
		showProjectPolicies: false,
		projectCount: 0,
	},
);

const emit = defineEmits<{
	change: [name: string, access: PolicyAction, label: string];
	/** The admin gives the selected types the same access. */
	bulkChange: [types: Array<{ name: string; label: string }>, access: PolicyAction];
	open: [name: string];
	/** The admin asks which projects restrict the type. */
	openProjects: [name: string, label: string];
}>();

/**
 * The names of the selected types. It is kept when the page, the search or the filter changes, so
 * the bar counts the selected rows that are hidden too.
 */
const selection = defineModel<string[]>('selection', { default: () => [] });

const i18n = useI18n();

const USAGE_COLUMNS: Array<{ key: UsageColumnKey; title: BaseTextKey }> = [
	{ key: 'uses', title: 'typeAvailabilityPolicies.instancePolicy.table.uses' },
	{ key: 'workflows', title: 'typeAvailabilityPolicies.instancePolicy.table.workflows' },
	{
		key: 'activeWorkflows',
		title: 'typeAvailabilityPolicies.instancePolicy.table.activeWorkflows',
	},
];

const ACCESS_ORDER: PolicyAction[] = ['allow', 'delegate', 'deny'];

const SET_BY_ORDER: TypeAccessSetBy[] = ['instance', 'project', 'lockedByInstance'];
const SET_BY_FILTERS = SET_BY_ORDER.filter((setBy): setBy is SetByFilter => setBy !== 'instance');

const SET_BY_FILTER_LABEL_KEY: Record<SetByFilter, BaseTextKey> = {
	project: 'typeAvailabilityPolicies.policyAccess.table.filter.project',
	lockedByInstance: 'typeAvailabilityPolicies.policyAccess.table.filter.lockedByInstance',
};

const search = ref('');
const accessFilter = ref<AccessFilter>('all');
const sourceFilter = ref<SourceFilter>('all');
const sortBy = ref<TableOptions['sortBy']>([{ id: 'displayName', desc: false }]);
const page = ref(0);
const PAGE_SIZES = [10, 25, 50, 100];
const itemsPerPage = ref(25);

const selectHeader: TableHeader<TypeAccessTableRow> = {
	// The table's own select column has no accessible names, and its header checkbox counts the
	// rows of every page, so this column renders the checkboxes.
	title: '',
	key: 'select',
	value: () => undefined,
	width: 40,
	disableSort: true,
	resize: false,
};

const projectsHeader = (): TableHeader<TypeAccessTableRow> => ({
	title: i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.projects'),
	key: 'restrictedBy',
	width: 230,
	disableSort: true,
});

// The name column is pinned, and the select column too when it shows.
const pinnedColumns = computed(() => (props.selectable ? 2 : 1));

const shownUsageColumns = computed(() =>
	USAGE_COLUMNS.filter((column) => props.usageColumns.includes(column.key)),
);

const headers = computed<Array<TableHeader<TypeAccessTableRow>>>(() => [
	...(props.selectable ? [selectHeader] : []),
	{
		title: i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.name'),
		key: 'displayName',
		minWidth: 200,
	},
	{
		title: i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.access'),
		key: 'access',
		// A project row can show "Restricted by default", the longest access label.
		width: props.showSetBy ? 200 : 136,
	},
	...(props.showSetBy
		? [
				{
					title: i18n.baseText('typeAvailabilityPolicies.policyAccess.table.setBy'),
					key: 'setBy',
					value: (row: TypeAccessTableRow) =>
						row.setBy ? i18n.baseText(SET_BY_LABEL_KEY[row.setBy]) : undefined,
					width: 160,
				},
			]
		: []),
	...(props.showProjectPolicies ? [projectsHeader()] : []),
	...shownUsageColumns.value.map((column) => ({
		title: i18n.baseText(column.title),
		key: column.key,
		// A string value makes the first click sort low to high. With a number, the table starts high
		// to low, but only when the first visible row has a count.
		value: (row: TypeAccessTableRow) =>
			row.usage?.[column.key].toString() ??
			i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.noValue'),
		width: 92,
	})),
]);

/**
 * A type that is not allowed outright in the scope of the table shows muted, as in the design. On
 * the instance page, that is a type that is restricted or that projects decide. On a project page,
 * it is a type that is restricted in that project, by the project or by the instance.
 */
function isMuted(row: TypeAccessTableRow): boolean {
	return row.access !== 'allow';
}

function isUsageKey(id: string | undefined): id is UsageColumnKey {
	return USAGE_COLUMNS.some((column) => column.key === id);
}

type CompareRows = (a: TypeAccessTableRow, b: TypeAccessTableRow) => number;

const collator = new Intl.Collator();
const byName: CompareRows = (a, b) => collator.compare(a.displayName, b.displayName);

// The direction flips only the sorted column. Rows with the same value keep A to Z.
function compareRows(id: string | undefined, direction: number): CompareRows {
	if (id === 'access') {
		return (a, b) =>
			direction * (ACCESS_ORDER.indexOf(a.access) - ACCESS_ORDER.indexOf(b.access)) || byName(a, b);
	}
	if (id === 'setBy') {
		const rank = (row: TypeAccessTableRow) => (row.setBy ? SET_BY_ORDER.indexOf(row.setBy) : -1);
		return (a, b) => direction * (rank(a) - rank(b)) || byName(a, b);
	}
	if (isUsageKey(id)) {
		return (a, b) => {
			const aCount = a.usage?.[id];
			const bCount = b.usage?.[id];
			// Rows with no known usage stay last in both directions.
			return (
				Number(aCount === undefined) - Number(bCount === undefined) ||
				direction * ((aCount ?? 0) - (bCount ?? 0)) ||
				byName(a, b)
			);
		};
	}
	return (a, b) => direction * byName(a, b);
}

// Sorting first means a search or a filter only removes rows from a list that is already in order.
const sortedRows = computed(() => {
	const [sort] = sortBy.value;
	return [...props.rows].sort(compareRows(sort?.id, sort?.desc ? -1 : 1));
});

const searchedRows = computed(() => {
	const query = search.value.trim().toLowerCase();
	if (!query) return sortedRows.value;
	return sortedRows.value.filter(
		(row) =>
			row.displayName.toLowerCase().includes(query) || row.name.toLowerCase().includes(query),
	);
});

// The catalog lists thousands of community nodes that are not installed, so one shows only when a
// search names it.
const listedRows = computed(() =>
	search.value.trim()
		? searchedRows.value
		: searchedRows.value.filter((row) => row.community?.installed !== false),
);

const SOURCE_ORDER: SourceFilter[] = ['all', 'builtIn', 'community'];

const SOURCE_LABEL_KEY: Record<Exclude<SourceFilter, 'all'>, BaseTextKey> = {
	builtIn: 'typeAvailabilityPolicies.instancePolicy.table.filter.source.builtIn',
	community: 'typeAvailabilityPolicies.instancePolicy.table.filter.source.community',
};

// A project page sets no Projects decide: what the instance leaves to it is restricted by default.
const PROJECT_ACCESS_FILTERS: AccessFilter[] = ['allow', 'deny', 'byDefault'];

// Every option shows also with no row, so the admin sees that no type has it.
const filterOptions = computed<AccessFilter[]>(() => [
	'all',
	...(props.showSetBy ? [...PROJECT_ACCESS_FILTERS, ...SET_BY_FILTERS] : ACCESS_ORDER),
]);

const allLabel = () => i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.filter.all');

function filterLabel(filter: AccessFilter): string {
	if (filter === 'all') return allLabel();
	if (filter === 'project' || filter === 'lockedByInstance') {
		return i18n.baseText(SET_BY_FILTER_LABEL_KEY[filter]);
	}
	if (filter === 'byDefault') return i18n.baseText(RESTRICTED_BY_DEFAULT_KEY);
	return i18n.baseText(ACCESS_LABEL_KEY[filter]);
}

const isRestrictedByDefault = (row: TypeAccessTableRow) =>
	accessLabelKey(row.options, row.access) === RESTRICTED_BY_DEFAULT_KEY;

// The access values and the Set by values do not overlap, so one filter value covers both. A row
// restricted by default shows under its own filter only, as its label does.
const matchesAccess = (row: TypeAccessTableRow, filter: AccessFilter) =>
	filter === 'all' ||
	row.setBy === filter ||
	(filter === 'byDefault'
		? isRestrictedByDefault(row)
		: row.access === filter && !isRestrictedByDefault(row));

const matchesSource = (row: TypeAccessTableRow, source: SourceFilter) =>
	source === 'all' || (source === 'community') === (row.community !== undefined);

// Each option counts the rows that it shows together with the choice in the other section.
const countRows = (access: AccessFilter, source: SourceFilter) =>
	listedRows.value.filter((row) => matchesAccess(row, access) && matchesSource(row, source)).length;

const filteredRows = computed(() =>
	listedRows.value.filter(
		(row) => matchesAccess(row, accessFilter.value) && matchesSource(row, sourceFilter.value),
	),
);

function optionLabel(label: string, count: number) {
	return i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.filter.option', {
		interpolate: { label, count },
	});
}

const filterItems = computed<Array<DropdownMenuItemProps<string>>>(() => {
	const accessItems: Array<DropdownMenuItemProps<string>> = [];
	for (const access of filterOptions.value) {
		const count = countRows(access, sourceFilter.value);
		accessItems.push({
			id: `access:${access}`,
			label: optionLabel(filterLabel(access), count),
			checked: accessFilter.value === access,
		});
	}
	if (!props.showSource) return accessItems;

	return [
		{
			id: 'header:access',
			label: i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.filter.section.access'),
			header: true,
		},
		...accessItems,
		{
			id: 'header:source',
			label: i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.filter.section.source'),
			header: true,
			divided: true,
		},
		...SOURCE_ORDER.map((source) => ({
			id: `source:${source}`,
			label: optionLabel(
				source === 'all' ? allLabel() : i18n.baseText(SOURCE_LABEL_KEY[source]),
				countRows(accessFilter.value, source),
			),
			checked: sourceFilter.value === source,
		})),
	];
});

const filterSummary = computed(() => {
	const choices = [
		accessFilter.value === 'all' ? undefined : filterLabel(accessFilter.value),
		sourceFilter.value === 'all' ? undefined : i18n.baseText(SOURCE_LABEL_KEY[sourceFilter.value]),
	].filter((choice) => choice !== undefined);
	return optionLabel(
		choices.length > 0 ? choices.join(' · ') : allLabel(),
		filteredRows.value.length,
	);
});

function isAccessFilter(value: string): value is AccessFilter {
	return filterOptions.value.some((option) => option === value);
}

function isSourceFilter(value: string): value is SourceFilter {
	return SOURCE_ORDER.some((source) => source === value);
}

function onFilterSelect(id: string) {
	const [section, value] = id.split(':');
	if (section === 'access' && isAccessFilter(value)) accessFilter.value = value;
	if (section === 'source' && props.showSource && isSourceFilter(value)) {
		sourceFilter.value = value;
	}
}

// With rows to show, an empty result means that the search or the filter removed all of them. The
// first load has no rows, so the message never replaces it.
const noMatch = computed(() => props.rows.length > 0 && filteredRows.value.length === 0);

const searchInput = useTemplateRef<InstanceType<typeof N8nInput>>('searchInput');

// The click removes the clear button, so the focus moves to the search box.
function clearSearchAndFilter() {
	search.value = '';
	accessFilter.value = 'all';
	sourceFilter.value = 'all';
	searchInput.value?.focus();
}

const pageRows = computed(() =>
	filteredRows.value.slice(page.value * itemsPerPage.value, (page.value + 1) * itemsPerPage.value),
);

watch([search, accessFilter, sourceFilter, sortBy, itemsPerPage], () => {
	page.value = 0;
});

// A change of access can move the last row of the last page out of the filter.
watch(
	() => filteredRows.value.length,
	(count) => {
		page.value = Math.min(page.value, Math.max(0, Math.ceil(count / itemsPerPage.value) - 1));
	},
);

const root = useTemplateRef<HTMLElement>('root');

/**
 * Puts the focus on the name button of a type. When its row is not on the page, the focus goes to the
 * access filter, which decides which rows the table shows.
 */
function returnFocus(name: string | undefined) {
	const buttons = root.value?.querySelectorAll<HTMLElement>('[data-type-name]') ?? [];
	const button = [...buttons].find((element) => element.dataset.typeName === name);
	if (button) button.focus();
	else focusFilter();
}

function focusFilter() {
	root.value?.querySelector<HTMLElement>('[data-filter-trigger]')?.focus();
}

// A change of access can take the focused row out of the table, or move it when the table is sorted
// by access. Both lose the focus to the body. A restriction applies after its usage check, so the
// focus can be on the Access button of the row by then.
watch(
	pageRows,
	async () => {
		const focused = document.activeElement;
		const focusedRow =
			focused instanceof HTMLElement
				? (focused.dataset.typeName ?? focused.dataset.accessOf)
				: undefined;
		if (focusedRow === undefined) return;
		await nextTick();
		if (document.activeElement === document.body) returnFocus(focusedRow);
	},
	{ flush: 'pre' },
);

defineExpose({ returnFocus });

const rowsByName = computed(() => new Map(props.rows.map((row) => [row.name, row])));
const selectedRows = computed(() =>
	selection.value.flatMap((name) => rowsByName.value.get(name) ?? []),
);

// A reload can remove a type, or a rule can make it read-only, so the selection keeps only the
// rows that the admin can still change.
watch(rowsByName, (rows) => {
	if (rows.size === 0) return;
	const kept = selection.value.filter((name) => rows.get(name)?.editable === true);
	if (kept.length !== selection.value.length) selection.value = kept;
});

const selectedNames = computed(() => new Set(selection.value));

/** Adds the names to the selection, or takes them out. The other selected names stay. */
function setSelected(names: string[], selected: boolean) {
	if (selected) {
		selection.value = [...new Set([...selection.value, ...names])];
	} else {
		const removed = new Set(names);
		selection.value = selection.value.filter((name) => !removed.has(name));
	}
}

// The page checkbox shows the state of this page only, so rows selected on other pages do not
// make it look checked.
const pageSelectableNames = computed(() =>
	pageRows.value.filter((row) => row.editable).map((row) => row.name),
);
const pageSelectedCount = computed(
	() => pageSelectableNames.value.filter((name) => selectedNames.value.has(name)).length,
);
const pageAllSelected = computed(
	() =>
		pageSelectableNames.value.length > 0 &&
		pageSelectedCount.value === pageSelectableNames.value.length,
);
const pageSomeSelected = computed(() => pageSelectedCount.value > 0 && !pageAllSelected.value);

// This selects the rows of every page that the search and the filter show, so with neither it
// selects all the types.
const selectableRows = computed(() => filteredRows.value.filter((row) => row.editable));
const allSelected = computed(() =>
	selectableRows.value.every((row) => selectedNames.value.has(row.name)),
);

function selectAll() {
	setSelected(
		selectableRows.value.map((row) => row.name),
		true,
	);
}

const canRestrict = computed(() => selectedRows.value.some((row) => row.access !== 'deny'));
const canAllow = computed(() => selectedRows.value.some((row) => row.access !== 'allow'));
const offersDelegate = (row: TypeAccessTableRow) =>
	row.options.some((option) => option.access === 'delegate');
const showDelegate = computed(() => props.rows.some(offersDelegate));
const canDelegate = computed(() =>
	selectedRows.value.some((row) => offersDelegate(row) && row.access !== 'delegate'),
);

const lockedTooltip = (row: TypeAccessTableRow) =>
	i18n.baseText(
		row.blockedAllow
			? 'typeAvailabilityPolicies.policyAccess.table.lockedTooltip.blockedAllow'
			: 'typeAvailabilityPolicies.policyAccess.table.lockedTooltip',
	);

const selectRowLabel = (row: TypeAccessTableRow) =>
	i18n.baseText('typeAvailabilityPolicies.instancePolicy.bulk.selectRow', {
		interpolate: { name: row.displayName },
	});

function onBulkChange(access: PolicyAction) {
	emit(
		'bulkChange',
		selectedRows.value.map((row) => ({ name: row.name, label: row.displayName })),
		access,
	);
}

/**
 * The bar leaves the DOM with the selection, so the focus goes to the checkbox of the page. A
 * disabled checkbox cannot take the focus, so then it goes to the filter.
 */
function focusSelectAll() {
	const selectPage = root.value?.querySelector<HTMLButtonElement>(
		'[data-test-id="instance-policy-select-page"]',
	);
	if (selectPage && !selectPage.disabled) selectPage.focus();
	else focusFilter();
}

watch(
	() => selection.value.length,
	async (count) => {
		if (count > 0 || !root.value?.contains(document.activeElement)) return;
		const focused = document.activeElement;
		await nextTick();
		if (focused && !focused.isConnected) focusSelectAll();
	},
	{ flush: 'pre' },
);

type AccessMenuItem = DropdownMenuItemProps<PolicyAction, { description?: string }>;

// One list for each set of options and current access keeps the menus' props stable.
const accessMenus = new WeakMap<readonly AccessOption[], Map<PolicyAction, AccessMenuItem[]>>();

function accessMenuItems(
	options: readonly AccessOption[],
	current: PolicyAction,
): AccessMenuItem[] {
	const byCurrent = accessMenus.get(options) ?? new Map<PolicyAction, AccessMenuItem[]>();
	accessMenus.set(options, byCurrent);
	const cached = byCurrent.get(current);
	if (cached) return cached;

	const items = options.map(({ access, label, description }) => ({
		id: access,
		label: i18n.baseText(label),
		checked: access === current,
		data: { description: description && i18n.baseText(description) },
	}));
	byCurrent.set(current, items);
	return items;
}

function onRowClick(_event: MouseEvent, { item }: { item: TypeAccessTableRow }) {
	emit('open', item.name);
}

async function onAccessChange(row: TypeAccessTableRow, access: PolicyAction) {
	// A restriction that waits for its review still shows the old access, and this pick replaces it.
	if (access === row.access && !row.checking) return;
	emit('change', row.name, access, row.displayName);
	await nextTick();
	// The menu returns the focus to its trigger, which a row that left the filter took with it.
	if (!pageRows.value.some(({ name }) => name === row.name)) focusFilter();
}
</script>

<template>
	<div ref="root" :class="$style.table">
		<div :class="$style.controls">
			<slot name="toolbar-start" />
			<N8nInput
				ref="searchInput"
				v-model="search"
				:placeholder="searchPlaceholder"
				:class="$style.search"
				size="large"
				clearable
				data-test-id="instance-policy-search"
			>
				<template #prefix>
					<N8nIcon icon="search" />
				</template>
			</N8nInput>
			<!-- The menu renders no element of its own, so this one takes the layout. -->
			<div :class="$style.filter">
				<N8nDropdownMenu
					:items="filterItems"
					placement="bottom-end"
					:extra-popper-class="$style.filterMenu"
					@select="onFilterSelect"
				>
					<template #trigger>
						<!-- A button looks like a pill, so the trigger takes the look of the select instead. -->
						<button
							type="button"
							:class="$style.filterTrigger"
							:aria-label="
								i18n.baseText(
									showSource
										? 'typeAvailabilityPolicies.instancePolicy.table.filter.labelWithSource'
										: 'typeAvailabilityPolicies.instancePolicy.table.filter.label',
								)
							"
							data-filter-trigger
							data-test-id="instance-policy-access-filter"
						>
							<N8nIcon icon="funnel" size="small" />
							<span :class="$style.filterSummary">{{ filterSummary }}</span>
							<N8nIcon icon="chevron-down" size="small" />
						</button>
					</template>
				</N8nDropdownMenu>
			</div>
		</div>
		<!-- Focusable when disabled: a click that selects everything must not lose the focus. -->
		<N8nButton
			v-if="selectable && selectableRows.length > 0"
			:class="$style.selectAllButton"
			variant="ghost"
			size="small"
			:disabled="allSelected"
			focusable-when-disabled
			data-test-id="instance-policy-select-all"
			data-attr="instance-policy-select-all"
			:label="
				i18n.baseText('typeAvailabilityPolicies.instancePolicy.bulk.selectAllPages', {
					adjustToNumber: selectableRows.length,
					interpolate: { count: String(selectableRows.length) },
				})
			"
			@click="selectAll"
		/>
		<!-- The reload after a save must not swap the message, and its clear button, for skeleton rows. -->
		<N8nDataTableServer
			v-model:sort-by="sortBy"
			:headers="headers"
			:items="pageRows"
			:items-length="filteredRows.length"
			:loading="loading && !noMatch"
			item-value="name"
			:pin-columns="pinnedColumns"
			:pagination="false"
			data-test-id="instance-policy-table"
			:row-props="{ class: $style.row }"
			@click:row="onRowClick"
		>
			<template v-if="noMatch" #cover>
				<N8nEmptyState
					size="small"
					:description="noMatchText"
					:button-text="
						i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.noMatch.clear')
					"
					data-test-id="instance-policy-no-match"
					@click:button="clearSearchAndFilter"
				/>
			</template>
			<template #[`header.select`]>
				<N8nCheckbox
					:model-value="pageAllSelected"
					:indeterminate="pageSomeSelected"
					:disabled="pageSelectableNames.length === 0"
					:aria-label="i18n.baseText('typeAvailabilityPolicies.instancePolicy.bulk.selectPage')"
					data-test-id="instance-policy-select-page"
					@update:model-value="(value: boolean) => setSelected(pageSelectableNames, value)"
				/>
			</template>
			<template #[`item.select`]="{ item }">
				<!-- A click on the checkbox selects the row and does not also open it. -->
				<div :class="$style.select" @click.stop>
					<N8nCheckbox
						:model-value="selectedNames.has(item.name)"
						:disabled="!item.editable"
						:aria-label="selectRowLabel(item)"
						@update:model-value="(value: boolean) => setSelected([item.name], value)"
					/>
				</div>
			</template>
			<template #[`item.displayName`]="{ item }">
				<!-- A row is not focusable, so the name is the button that keyboard users reach. -->
				<button
					type="button"
					:class="$style.name"
					:data-test-id="`instance-policy-open-${item.name}`"
					:data-type-name="item.name"
					@click.stop="emit('open', item.name)"
				>
					<!-- Only the name and the icon show muted. The Access cell keeps its colour. -->
					<N8nNodeIcon
						v-bind="item.icon"
						:size="20"
						:class="[$style.nameIcon, { [$style.nameIconMuted]: isMuted(item) }]"
					/>
					<span :class="$style.nameLabel">
						<N8nText
							:color="isMuted(item) ? 'text-light' : 'text-dark'"
							bold
							:class="$style.nameText"
							:data-test-id="`instance-policy-name-${item.name}`"
							>{{ item.displayName }}</N8nText
						>
						<N8nText
							v-if="item.community"
							size="xsmall"
							color="text-light"
							:class="$style.nameText"
							:data-test-id="`instance-policy-community-${item.name}`"
						>
							{{
								i18n.baseText(
									item.community.installed
										? 'typeAvailabilityPolicies.instancePolicy.table.communityNode'
										: 'typeAvailabilityPolicies.instancePolicy.table.communityNode.notInstalled',
								)
							}}
						</N8nText>
					</span>
				</button>
			</template>
			<template #[`item.access`]="{ item }">
				<N8nDropdownMenu
					v-if="item.editable"
					:items="accessMenuItems(item.options, item.access)"
					placement="bottom-start"
					:data-test-id="`instance-policy-access-${item.name}`"
					@select="(access: PolicyAction) => onAccessChange(item, access)"
				>
					<template #trigger>
						<!-- The menu opens on its own, so the click must not also open the row. -->
						<N8nButton
							variant="ghost"
							size="small"
							:data-access-of="item.name"
							:aria-label="
								i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.access.ariaLabel', {
									interpolate: { name: item.displayName },
								})
							"
							@click.stop
						>
							<!-- A spinner and not a disabled button: a disabled button loses the focus. -->
							<N8nIcon
								v-if="item.checking"
								icon="loader-circle"
								size="small"
								spin
								:data-test-id="`instance-policy-access-checking-${item.name}`"
							/>
							<N8nIcon v-else v-bind="ACCESS_ICON[item.access]" size="small" />
							{{ i18n.baseText(accessLabelKey(item.options, item.access)) }}
							<N8nIcon icon="chevron-down" size="small" />
						</N8nButton>
					</template>
					<template #item-leading="{ item: menuItem, ui }">
						<N8nIcon v-bind="ACCESS_ICON[menuItem.id]" :class="ui.class" />
					</template>
					<template #item-label="{ item: menuItem, ui }">
						<span :class="[ui.class, $style.accessOption]">
							<N8nText size="medium" color="text-dark" data-test-id="access-menu-label">
								{{ menuItem.label }}
							</N8nText>
							<N8nText v-if="menuItem.data?.description" size="small" color="text-light">
								{{ menuItem.data.description }}
							</N8nText>
						</span>
					</template>
				</N8nDropdownMenu>
				<!-- Focusable, so that a keyboard user can read why the row is locked. -->
				<N8nTooltip v-else as-child :disabled="item.setBy !== 'lockedByInstance'">
					<template #content>
						{{ lockedTooltip(item) }}
					</template>
					<div
						:class="$style.readOnly"
						:tabindex="item.setBy === 'lockedByInstance' ? 0 : undefined"
						:data-test-id="`instance-policy-access-${item.name}`"
					>
						<N8nIcon v-bind="ACCESS_ICON[item.access]" size="small" />
						<N8nText>{{ i18n.baseText(accessLabelKey(item.options, item.access)) }}</N8nText>
					</div>
				</N8nTooltip>
			</template>
			<template #[`item.setBy`]="{ item }">
				<N8nText v-if="item.setBy" color="text-base">
					{{ i18n.baseText(SET_BY_LABEL_KEY[item.setBy]) }}
				</N8nText>
			</template>
			<template #[`item.restrictedBy`]="{ item }">
				<ProjectPoliciesCell
					:type-name="item.name"
					:type-label="item.displayName"
					:access="item.access"
					:restricted-by="item.restrictedBy"
					:project-count="projectCount"
					@open="emit('openProjects', item.name, item.displayName)"
				/>
			</template>
		</N8nDataTableServer>
		<div v-if="filteredRows.length > PAGE_SIZES[0]" :class="$style.footer">
			<N8nPagination
				v-model:items-per-page="itemsPerPage"
				:page="page + 1"
				:page-sizes="PAGE_SIZES"
				:total="filteredRows.length"
				:show-total="false"
				@update:page="(value: number) => (page = value - 1)"
			/>
		</div>
		<PolicySelectionBar
			v-if="selectable"
			:count="selectedRows.length"
			:can-restrict="canRestrict"
			:can-allow="canAllow"
			:show-delegate="showDelegate"
			:can-delegate="canDelegate"
			:busy="bulkBusy"
			@restrict="onBulkChange('deny')"
			@delegate="onBulkChange('delegate')"
			@allow="onBulkChange('allow')"
			@clear="selection = []"
		/>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/_focus.scss' as focus;
@use '@n8n/design-system/css/mixins/_input.scss' as input;

.table {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.controls {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
}

.search {
	/* No width token fits; this matches the search box of the design. */
	width: 292px;
	flex-shrink: 0;
}

.filter {
	margin-inline-start: auto;
}

.filterTrigger {
	@include input.theme-variables;
	@include input.size-variables('large');
	@include focus.focus-visible-ring;

	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	/* No width token fits; this matches the filter of the design. */
	width: 232px;
	height: var(--input--height);
	padding: 0 var(--input--padding);
	border: var(--border-width) var(--border-style) var(--input--border-color);
	border-radius: var(--input--radius);
	background-color: var(--input--color--background);
	color: var(--input--color--text);
	font-family: inherit;
	font-size: var(--input--font-size);
	cursor: pointer;

	&:hover {
		border-color: var(--input--border-color--hover);
	}

	&:focus-visible {
		border-color: var(--input--border-color--focus);
	}
}

/* Two classes win over the content width of the menu, whatever the order of the style sheets. */
.filterMenu.filterMenu {
	width: var(--reka-dropdown-menu-trigger-width);
	max-width: none;
}

.filterSummary {
	flex: 1;
	min-width: 0;
	overflow: hidden;
	text-align: start;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.selectAllButton {
	align-self: flex-start;
}

.row {
	cursor: pointer;
}

.select {
	display: flex;
	align-items: center;
	cursor: default;
}

.name,
.readOnly {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.accessOption {
	display: flex;
	flex-direction: column;
}

.readOnly {
	/* The padding of the Access button, so that a read-only access lines up with an editable one. */
	padding-inline: var(--spacing--xs);
}

.name {
	/* The cell clips a wider button, and the focus ring with it, so a long name truncates instead. */
	max-width: 100%;
	padding: var(--spacing--5xs);
	border: none;
	border-radius: var(--radius);
	background: none;
	font: inherit;
	text-align: start;
	cursor: pointer;

	&:focus-visible {
		@include focus.focus-ring;
		/* The table cell clips what lies outside the button, so the ring sits inside the padding. */
		outline-offset: calc(-1 * var(--focus--border-width));
	}
}

.nameIcon {
	flex-shrink: 0;
}

.nameIconMuted {
	opacity: 0.6;
	filter: grayscale(1);
}

.nameLabel {
	display: flex;
	flex-direction: column;
	min-width: 0;
}

.nameText {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
}

.footer {
	display: flex;
	justify-content: flex-end;
}
</style>
