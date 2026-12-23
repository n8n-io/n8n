/** Element of an item group. `ul` gives the group list semantics. */
export type ItemGroupElement = 'div' | 'ul';

/** Divider style between the items of a group. */
export type ItemGroupDivider = 'between' | 'none';

/** Surface of a group. `plain` has no border, radius, background or shadow. */
export type ItemGroupVariant = 'card' | 'plain';

/** Placement of the actions relative to the content. */
export type ItemOrientation = 'horizontal' | 'vertical' | 'auto';

/** Width threshold at which `orientation="auto"` stacks the actions below the content. */
export type ItemStackBelow = 'default' | 'compact';

/** Min-height and padding of an item. */
export type ItemSize = 'small' | 'medium';

/** When the actions of an item are visible. */
export type ItemActionsVisibility = 'always' | 'hover';

/** Props for the container that stacks items and draws the dividers between them. */
export interface ItemGroupProps {
	/**
	 * Element of the group. Use `ul` for a list of records. Each `N8nItem` in a `ul` group renders as `li`.
	 * @default 'div'
	 */
	as?: ItemGroupElement;
	/**
	 * Draws a divider between adjacent items. The group owns the dividers, not the items.
	 * @default 'between'
	 */
	divider?: ItemGroupDivider;
	/**
	 * Surface of the group. Use `plain` for items in a container that already draws a surface.
	 * @default 'card'
	 */
	variant?: ItemGroupVariant;
}

/** Slots of the item group. */
export interface ItemGroupSlots {
	/** `N8nItem` children, or any row content. */
	default?: () => unknown;
}

/** Props for one row: a visual, a title and description, and actions. */
export interface ItemProps {
	/** Plain-text title. The `title` slot replaces it. */
	title?: string;
	/** Plain-text description. The `description` slot replaces it. */
	description?: string;
	/**
	 * Maximum visible lines of the description. Text that is longer gets an ellipsis and a tooltip.
	 * @default 2
	 */
	descriptionLines?: 1 | 2 | 3;
	/**
	 * Places the actions beside the content (`horizontal`) or below it at full width (`vertical`).
	 * `auto` is horizontal, and stacks the actions below the content when the item is narrower
	 * than the `stackBelow` threshold.
	 * @default 'horizontal'
	 */
	orientation?: ItemOrientation;
	/**
	 * Container width threshold at which `orientation="auto"` stacks the actions onto a new line.
	 * `default` stacks below 34.5rem (for wide controls); `compact` stacks below 25rem (for compact actions).
	 * @default 'default'
	 */
	stackBelow?: ItemStackBelow;
	/**
	 * Sets the min-height and the padding. `medium` matches the current settings row.
	 * @default 'medium'
	 */
	size?: ItemSize;
	/**
	 * `hover` hides the actions until the item is hovered or contains focus. Use it for secondary actions.
	 * @default 'always'
	 */
	actionsVisibility?: ItemActionsVisibility;
}

/** Slots of one row. Each slot renders only when the caller fills it. */
export interface ItemSlots {
	/** Leading visual, for example an icon, an avatar or a logo. The caller supplies any frame. */
	media?: () => unknown;
	/**
	 * Custom title markup. Replaces the `title` prop and its default text style, so the caller
	 * sets the type style. The item keeps the one-line ellipsis.
	 * A link or a button in this slot makes the whole item interactive.
	 */
	title?: () => unknown;
	/**
	 * Custom description markup. Replaces the `description` prop and its default text style, so
	 * the caller sets the type style. The item keeps the line clamp and the tooltip.
	 */
	description?: () => unknown;
	/**
	 * Fully custom content between the media and the actions. Replaces the title and the
	 * description, with their slots and props. The item adds no ellipsis, no line clamp and no
	 * stretched target, so links and buttons here stay ordinary controls.
	 */
	content?: () => unknown;
	/** Trailing controls, for example a switch, a select, buttons or a chevron. */
	actions?: () => unknown;
	/**
	 * Fully custom row content. When filled, the item renders it in place of
	 * the media, the title, the description and the actions.
	 */
	default?: () => unknown;
}
