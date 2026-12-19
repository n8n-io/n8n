import type { InjectionKey } from 'vue';

/**
 * A page header that shows a tab row provides a place for the list toolbar (search, sort and
 * filters) at the end of that row. The list layout calls this function with that element.
 */
export const ResourceListToolbarTargetKey: InjectionKey<(element: HTMLElement | null) => void> =
	Symbol('ResourceListToolbarTarget');

/**
 * A page header can also provide a place for the list search in its top row, next to the main
 * button. Then the search leaves the toolbar, and the toolbar keeps sort and filters.
 */
export const ResourceListSearchTargetKey: InjectionKey<(element: HTMLElement | null) => void> =
	Symbol('ResourceListSearchTarget');
