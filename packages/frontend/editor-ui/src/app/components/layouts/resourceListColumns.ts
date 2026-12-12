import dateformat from 'dateformat';
import { useI18n } from '@n8n/i18n';
import type { ComputedRef, InjectionKey } from 'vue';

/** A sort that a click on a column heading selects */
export interface ResourceListColumnSort {
	/** A sort option of the list, for example `nameAsc` */
	key: string;
	direction: 'ascending' | 'descending';
}

export interface ResourceListColumn {
	/** Matches the `column` prop of the row cells */
	key: string;
	/** Header text. Leave it empty for a column without a heading, such as row actions */
	label?: string;
	/** Fixed width as a CSS length. Omit it to let the column fill the remaining space */
	width?: string;
	align?: 'start' | 'end';
	/** A column with a higher priority hides first when the list gets narrow */
	priority?: 1 | 2 | 3;
	/**
	 * The sorts that a click on the heading goes through, in order. The heading is a button only
	 * when the list offers one of them
	 */
	sorts?: ResourceListColumnSort[];
}

export const ResourceListColumnsKey: InjectionKey<ComputedRef<ResourceListColumn[] | undefined>> =
	Symbol('ResourceListColumns');

/** The sort of a list, for the column headings */
export interface ResourceListSortContext {
	/** The selected sort option */
	current: ComputedRef<string>;
	/** The sort options of the list. Empty when the list cannot be sorted */
	options: ComputedRef<string[]>;
	select: (sort: string) => void;
}

export const ResourceListSortKey: InjectionKey<ResourceListSortContext> =
	Symbol('ResourceListSort');

/**
 * Returns the sort that a click on a column heading selects: the next sort of the column when
 * one of its sorts is selected, else its first sort.
 */
export function nextColumnSort(
	sorts: ResourceListColumnSort[],
	current: string,
): ResourceListColumnSort | undefined {
	const index = sorts.findIndex(({ key }) => key === current);
	return sorts[(index + 1) % sorts.length];
}

/**
 * The sort options of a list with column headings: each date newest and oldest first, and the
 * name A-Z and Z-A. The first one is the default.
 */
export const RESOURCE_LIST_SORT_OPTIONS = [
	'lastUpdated',
	'updatedAsc',
	'lastCreated',
	'createdAsc',
	'nameAsc',
	'nameDesc',
];

/** Formats a creation date for a list column, for example "13 October" or "5 December, 2025" */
export function formatResourceListDate(date: string | number | Date): string {
	const isCurrentYear = new Date(date).getFullYear() === new Date().getFullYear();

	return dateformat(date, `d mmmm${isCurrentYear ? '' : ', yyyy'}`);
}

/** Column widths, so the same column has the same width on every list page */
export const RESOURCE_LIST_COLUMN_WIDTH = {
	narrow: 'var(--spacing--3xl)',
	medium: 'var(--spacing--4xl)',
	wide: 'calc(var(--spacing--4xl) + var(--spacing--3xl))',
} as const;

/** Builds the columns that most resource lists share */
export function useResourceListColumns() {
	const i18n = useI18n();

	return {
		name: (): ResourceListColumn => ({
			key: 'name',
			label: i18n.baseText('resourcesList.column.name'),
			sorts: [
				{ key: 'nameAsc', direction: 'ascending' },
				{ key: 'nameDesc', direction: 'descending' },
			],
		}),
		location: (): ResourceListColumn => ({
			key: 'location',
			label: i18n.baseText('resourcesList.column.project'),
			width: RESOURCE_LIST_COLUMN_WIDTH.wide,
			priority: 2,
		}),
		updated: (): ResourceListColumn => ({
			key: 'updated',
			label: i18n.baseText('resourcesList.column.updated'),
			width: RESOURCE_LIST_COLUMN_WIDTH.medium,
			priority: 1,
			sorts: [
				{ key: 'lastUpdated', direction: 'descending' },
				{ key: 'updatedAsc', direction: 'ascending' },
			],
		}),
		created: (): ResourceListColumn => ({
			key: 'created',
			label: i18n.baseText('resourcesList.column.created'),
			width: RESOURCE_LIST_COLUMN_WIDTH.medium,
			priority: 3,
			sorts: [
				{ key: 'lastCreated', direction: 'descending' },
				{ key: 'createdAsc', direction: 'ascending' },
			],
		}),
		/** Dependency count pill, without a heading */
		dependencies: (): ResourceListColumn => ({
			key: 'dependencies',
			width: RESOURCE_LIST_COLUMN_WIDTH.narrow,
			align: 'end',
			priority: 2,
		}),
		/** Row actions, sized for the given number of icon buttons */
		actions: (buttons = 1): ResourceListColumn => ({
			key: 'actions',
			width: `calc(${buttons} * var(--spacing--xl) + ${buttons - 1} * var(--spacing--2xs))`,
			align: 'end',
		}),
	};
}
