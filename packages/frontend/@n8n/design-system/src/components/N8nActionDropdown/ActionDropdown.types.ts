import type { ActionDropdownItem, ButtonSize, IconSize } from '../../types';
import type { IconName } from '../N8nIcon/icons';

/** Extracted from the SFC so the generic props are nameable in the emitted declaration (TS4082). */
export interface ActionDropdownProps<T extends string = string> {
	/** Menu items to display. */
	items: Array<ActionDropdownItem<T>>;
	/** Accessible label for the default activator button. Defaults to the translated "Actions" label. */
	ariaLabel?: string;
	/** Dropdown placement relative to the activator. */
	placement?: 'top' | 'top-start' | 'top-end' | 'bottom' | 'bottom-start' | 'bottom-end';
	/** Icon for the default activator button. */
	activatorIcon?: IconName;
	/** Size of the default activator button. */
	activatorSize?: ButtonSize;
	/** Size of the icon inside the default activator button. */
	activatorIconSize?: IconSize;
	/** Visual theme of the default activator button. */
	activatorTheme?: 'default' | 'dark';
	/** Size of leading icons in menu items. */
	iconSize?: IconSize;
	/** Interaction that opens the menu. */
	trigger?: 'click' | 'hover';
	/** Whether to teleport the menu content to the body. */
	teleported?: boolean;
	/** Disables opening the menu. */
	disabled?: boolean;
	/** Additional CSS class applied to the menu content popper. */
	extraPopperClass?: string;
	/** Maximum height of the menu content. */
	maxHeight?: string | number;
	/** Maximum width of the menu content. */
	width?: string;
	/** Whether opening the menu blocks interaction with the rest of the page. */
	modal?: boolean;
	/** Prevents the menu from returning focus to its trigger when it closes. */
	suppressCloseAutoFocus?: boolean;
}
