import type { DropdownMenuContentProps } from 'reka-ui';
import type { InjectionKey, Ref } from 'vue';

import type { IconSize } from '../../types';
import type { IconOrEmoji } from '../../utils/iconOrEmoji';

/** Injection key for passing portalTarget to nested DropdownMenuItem sub-menus */
export const DropdownMenuPortalTargetKey: InjectionKey<Ref<string | HTMLElement | undefined>> =
	Symbol('DropdownMenuPortalTarget');

/**
 * Injection key overriding the max-height cap of nested sub-menu content, per
 * dropdown. Default (unset) keeps the shared cap — only opted-in dropdowns pass it.
 */
export const DropdownMenuSubMaxHeightKey: InjectionKey<Ref<string | undefined>> = Symbol(
	'DropdownMenuSubMaxHeight',
);

/** Injection key for preserving the root menu width across portaled sub-menus. */
export const DropdownMenuWidthKey: InjectionKey<Ref<string>> = Symbol('DropdownMenuWidth');

/** Keeps content classes on nested submenus that render in separate portals. */
export const DropdownMenuExtraPopperClassKey: InjectionKey<Ref<string | undefined>> = Symbol(
	'DropdownMenuExtraPopperClass',
);

export interface DropdownMenuExternalNavigationController {
	/** Handles a key for one visible menu level. */
	handleExternalKeydown: (event: KeyboardEvent) => boolean;
	/** Highlights the first enabled item in this menu level. */
	highlightFirstItem: () => void;
	/** Returns the DOM ID of this menu level's highlighted item. */
	getActiveDescendantId: () => string | undefined;
}

export interface DropdownMenuExternalNavigationContext {
	/** Registers a visible menu level and returns its cleanup function. */
	register: (controller: DropdownMenuExternalNavigationController) => () => void;
	/** Makes a visible menu level the external keyboard target. */
	activate: (controller: DropdownMenuExternalNavigationController) => void;
	/** Restores focus to the external text control. */
	focusTarget: () => void;
	/** Synchronizes the external text control's active descendant. */
	syncActiveDescendant: () => void;
}

/** Injection key for coordinating virtual focus across external-search submenus. */
export const DropdownMenuExternalNavigationKey: InjectionKey<DropdownMenuExternalNavigationContext> =
	Symbol('DropdownMenuExternalNavigation');

type VueCssClass = undefined | string | Record<string, boolean> | Array<string | VueCssClass>;

export type DropdownMenuPlacement =
	| 'top'
	| 'top-start'
	| 'top-end'
	| 'bottom'
	| 'bottom-start'
	| 'bottom-end'
	| 'left'
	| 'left-start'
	| 'left-end'
	| 'right'
	| 'right-start'
	| 'right-end';

export type DropdownMenuSide = 'top' | 'bottom' | 'left' | 'right';
export type DropdownMenuAlign = 'start' | 'end' | 'center';

export type DropdownMenuTrigger = 'click' | 'hover';

/** Selects whether the menu or an external text control owns search focus. */
export type DropdownMenuSearchMode = 'internal' | 'external';

/** Methods exposed by N8nDropdownMenu. */
export interface DropdownMenuExposed {
	/** Opens the menu. */
	open: () => void;
	/** Closes the menu. */
	close: () => void;
	/** Clears the highlight and closes any open sub-menu in a searchable menu. */
	resetNavigation: () => void;
	/** Highlights the first enabled item in a searchable menu. */
	highlightFirstItem: () => void;
	/** Handles menu navigation from an external text control. */
	handleExternalKeydown: (event: KeyboardEvent) => boolean;
	/** Moves focus to the rendered trigger element. */
	focusTrigger: () => void;
}

export type DropdownMenuItemProps<T = string, D = never> = {
	/** Unique identifier for the item */
	id: T;
	/** Test id rendered on the menu item element */
	testId?: string;
	/** Display text for the item */
	label: string;
	/** Icon or emoji displayed before the label */
	icon?: IconOrEmoji;
	/** Size of the leading icon. */
	iconSize?: IconSize;
	/** Whether the item is disabled */
	disabled?: boolean;
	/** Whether to show a separator above the item */
	divided?: boolean;
	/** Whether to show a checkmark indicator */
	checked?: boolean;
	/** Keep the menu open after this item is selected (e.g. toggle rows). */
	keepOpen?: boolean;
	/** Prevent the menu from returning focus to its trigger after this item closes it. */
	suppressCloseAutoFocus?: boolean;
	/** Render as a non-interactive section header label instead of a selectable item. */
	header?: boolean;
	/** Whether to expose the item as a menu item checkbox */
	checkbox?: boolean;
	/** Additional CSS classes */
	class?: VueCssClass;
	/** Nested menu items (creates a sub-menu) */
	children?: Array<DropdownMenuItemProps<T, D>>;
	/** Whether to show loading state in sub-menu */
	loading?: boolean;
	/** Number of skeleton items to show when loading */
	loadingItemCount?: number;
	/** More children exist than the sub-menu shows. The sub-menu emits `load-more` with this item's ID near the end of its list. */
	hasMore?: boolean;
	/** A request for the next page of children is in progress. The current children stay visible. */
	loadingMore?: boolean;
	/** Enable search functionality for this item's children */
	searchable?: boolean;
	/** Allow selecting an item that also opens a sub-menu. */
	selectable?: boolean;
	/** Search input placeholder */
	searchPlaceholder?: string;
	/** Whether this item is currently highlighted via keyboard navigation */
	highlighted?: boolean;
	/** Whether this item's sub-menu should be open (controlled by parent for keyboard nav) */
	subMenuOpen?: boolean;
	/** extra data useful for rendering leading/trailing slot */
	data?: D;
	/** Whether this item should be rendered as a destructive action (e.g. delete) */
	destructive?: boolean;
	/** Tooltip shown while the pointer is over a regular item (not section headers, checkboxes, or sub-menu triggers), such as the reason it is disabled. */
	hoverTooltip?: string;
};

export interface DropdownMenuProps<T = string, D = never> {
	/** Unique identifier for the dropdown */
	id?: string;
	/** Test id rendered on the dropdown content element */
	contentTestId?: string;
	/** Portal target element (e.g. pop-out window's document.body). When set, portals content to the specified element. Use with `modal: false` in cross-window contexts. */
	portalTarget?: string | HTMLElement;
	/** Element or virtual element used to position the menu instead of its trigger. */
	reference?: DropdownMenuContentProps['reference'];
	/** When true (default), blocks interaction with the rest of the page while open (reka-ui sets pointer-events:none on body and locks scroll). */
	modal?: boolean;
	/** Prevents the menu from returning focus to its trigger when it closes. */
	suppressCloseAutoFocus?: boolean;
	/** Array of menu items to display */
	items: Array<DropdownMenuItemProps<T, D>>;
	/** The controlled open state of the dropdown. Can be bind as `v-model` */
	modelValue?: boolean;
	/** The open state of the dropdown when initially rendered */
	defaultOpen?: boolean;
	/** Dropdown placement relative to trigger */
	placement?: DropdownMenuPlacement;
	/** How the dropdown is triggered */
	trigger?: DropdownMenuTrigger;
	/** Icon or emoji for the default trigger button */
	activatorIcon?: IconOrEmoji;
	/** When true, prevents the user from interacting with dropdown */
	disabled?: boolean;
	/** Whether to teleport the dropdown to body */
	teleported?: boolean;
	/** Maximum height of the dropdown menu */
	maxHeight?: string | number;
	/** Maximum width of the dropdown menu. */
	width?: string;
	/** Overrides the max-height cap of nested sub-menu content (CSS length). */
	subMenuMaxHeight?: string | number;
	/** Whether to show loading state */
	loading?: boolean;
	/** Number of skeleton items to show when loading */
	loadingItemCount?: number;
	/** More items exist than the menu shows. The menu emits `load-more` near the end of its list. */
	hasMore?: boolean;
	/** A request for the next page is in progress. The current items stay visible. */
	loadingMore?: boolean;
	/** Additional CSS class for the dropdown popper and its submenu poppers. */
	extraPopperClass?: string;
	/** Test id rendered on the dropdown trigger element */
	dataTestId?: string;
	/** Enable search functionality */
	searchable?: boolean;
	/** Select whether search focus stays inside the menu or in an external text control. */
	searchMode?: DropdownMenuSearchMode;
	/** Text control that owns focus when searchMode is external: an input, a textarea or a rich editor. */
	externalFocusTarget?: HTMLElement | null;
	/** Search input placeholder */
	searchPlaceholder?: string;
	/** Debounce delay in ms for search event */
	searchDebounce?: number;
	/** Text to be shown when no menu item exists */
	emptyText?: string;
}

export interface DropdownMenuEmits<T = string, D = never> {
	/** Emitted when dropdown open state changes */
	(e: 'update:modelValue', open: boolean): void;
	/** Emitted when a menu item is selected */
	(e: 'select', value: T): void;
	/** Emitted when search input value changes (debounced). itemId is undefined for root-level search, or the item's ID for sub-menu search */
	(e: 'search', searchTerm: string, itemId?: T): void;
	/** Emitted when a sub-menu opens or closes */
	(e: 'submenu:toggle', itemId: T, open: boolean): void;
	/** Emitted near the end of a list that has more items. itemId is undefined for the root list, or the item's ID for a sub-menu. It does not fire while loadingMore is true. */
	(e: 'load-more', itemId?: T): void;
	/** Emitted on mouseup event for an item (for wrapper compatibility) */
	(e: 'item-mouseup', item: DropdownMenuItemProps<T, D>): void;
}

type SlotUiProps = { class: string };

export interface DropdownMenuSlots<T = string, D = never> {
	/** Replaces the default button with one focusable root that forwards attributes and listeners. */
	trigger?: () => void;
	/** Complete custom dropdown content (replaces item list) */
	content?: () => void;
	/** Custom item rendering (replaces default N8nDropdownMenuItem) */
	item?: (props: { item: DropdownMenuItemProps<T, D> }) => void;
	/** Pass-through to N8nDropdownMenuItem */
	'item-leading'?: (props: { item: DropdownMenuItemProps<T, D>; ui: SlotUiProps }) => void;
	/** Pass-through to N8nDropdownMenuItem - replaces the label text */
	'item-label'?: (props: { item: DropdownMenuItemProps<T, D>; ui: SlotUiProps }) => void;
	/** Pass-through to N8nDropdownMenuItem */
	'item-trailing'?: (props: { item: DropdownMenuItemProps<T, D>; ui: SlotUiProps }) => void;
	/** Custom loading state */
	loading?: () => void;
	/** Custom empty state when no items */
	empty?: () => void;
	/**
	 * Content below the item list. Use N8nDropdownMenuItem for actions so keyboard
	 * users can highlight and select them in a searchable menu.
	 */
	footer?: () => void;
	/** Icon or content before the search input (default: search icon) */
	'search-prefix'?: () => void;
	/** Icon or content after the search input */
	'search-suffix'?: () => void;
}

export interface DropdownMenuItemSlots<T = string, D = never> {
	/** Content before the label (default: icon if provided) */
	'item-leading'?: (props: { item: DropdownMenuItemProps<T, D>; ui: SlotUiProps }) => void;
	/** Content that replaces the label text (default: label string) */
	'item-label'?: (props: { item: DropdownMenuItemProps<T, D>; ui: SlotUiProps }) => void;
	/** Content after the label (badges, shortcuts, etc.) */
	'item-trailing'?: (props: { item: DropdownMenuItemProps<T, D>; ui: SlotUiProps }) => void;
}
