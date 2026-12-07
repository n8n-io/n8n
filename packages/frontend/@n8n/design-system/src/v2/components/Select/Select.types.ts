import type { SelectContentProps, SelectRootEmits, SelectRootProps } from 'reka-ui';

import type { IconOrEmoji } from '../../../components/N8nIconPicker/types';
import type { IconSize } from '../../../types/icon';

export type SelectValue = string | number;

export type SelectOptionBase<TValue extends SelectValue = SelectValue> = {
	type?: 'item';
	value: TValue;
	label: string;
	/** Leading visual. `#item-leading` replaces it. */
	icon?: IconOrEmoji;
	disabled?: boolean;
	/**
	 * String used for typeahead. Defaults to `label`.
	 * Set this when the typeahead text should differ from the displayed label
	 * (e.g. a slot-rendered label).
	 */
	textValue?: string;
	/**
	 * Called when the item is chosen. Call `event.preventDefault()` to keep the
	 * selection from updating (e.g. footer actions that open a modal).
	 */
	onSelect?: (event: Event) => void;
};

export type SelectGroupItem<TValue extends SelectValue = SelectValue> = {
	type: 'group';
	label?: string;
	items: Array<SelectOptionBase<TValue>>;
};

export type SelectSeparatorItem = {
	type: 'separator';
};

export type SelectStructuralItem<TValue extends SelectValue = SelectValue> =
	| SelectGroupItem<TValue>
	| SelectSeparatorItem;

export type SelectItem<TValue extends SelectValue = SelectValue> =
	| SelectOptionBase<TValue>
	| SelectStructuralItem<TValue>;

export type SelectVariants = 'default' | 'ghost' | 'flush';

export type SelectSizes = 'mini' | 'small' | 'medium' | 'large' | 'xlarge';

/**
 * How a menu item label fits when it is wider than the menu.
 * The trigger label always stays on one line.
 */
export type SelectItemOverflow = 'wrap' | 'truncate';

/**
 * How the menu width is chosen.
 * The content width tokens override this.
 */
export type SelectMenuWidth = 'trigger' | 'content';

export type SelectModelValue<M extends boolean = false> = M extends true
	? SelectValue[]
	: SelectValue;

export type SelectProps<M extends boolean = false> = Omit<
	SelectRootProps,
	'multiple' | 'modelValue' | 'defaultValue' | 'by' | 'side' | 'align' | 'position'
> & {
	id?: string;
	placeholder?: string;
	/**
	 * @default 'small'
	 */
	size?: SelectSizes;
	items?: SelectItem[];
	defaultValue?: SelectModelValue<M>;
	modelValue?: SelectModelValue<M>;
	multiple?: M & boolean;
	/**
	 * @default 'default'
	 */
	variant?: SelectVariants;
	/** Leading visual when the selected item has no icon. */
	icon?: IconOrEmoji;
	/**
	 * @default false
	 */
	clearable?: boolean;

	/** The distance in pixels from the trigger. @default 4 */
	sideOffset?: number;

	/**
	 * Preferred alignment of the dropdown against the trigger.
	 * Use `end` to line the menu up with the trigger's end edge (the right edge in LTR).
	 * @default 'start'
	 */
	align?: SelectContentProps['align'];

	/** Additional CSS class(es) applied to the dropdown content container (portaled). */
	contentClass?: string;

	/**
	 * How the menu width is chosen.
	 * `trigger` matches the trigger width.
	 * `content` sizes the menu to its labels. The menu stays at least `--spacing--4xl` wide.
	 * The content width tokens override either value.
	 * @default 'trigger'
	 */
	menuWidth?: SelectMenuWidth;

	/**
	 * How a menu item label fits when it is wider than the menu.
	 * `wrap` breaks the label onto more than one line.
	 * `truncate` keeps the label on one line and ends it with an ellipsis.
	 * The trigger label always stays on one line.
	 * @default 'truncate'
	 */
	itemOverflow?: SelectItemOverflow;
};

export type SelectEmits<M extends boolean = false> = Omit<SelectRootEmits, 'update:modelValue'> & {
	'update:modelValue': [value: SelectModelValue<M> | undefined];
	clear: [];
};

export type SelectItemUi = { class: string; strokeWidth?: number; size?: IconSize };

export type SelectItemSlotProps = (props: { item: SelectOptionBase; ui: SelectItemUi }) => unknown;

export type SelectItemSlots = {
	'item-leading'?: SelectItemSlotProps;
	'item-label'?: (props: { item: SelectOptionBase }) => unknown;
	'item-trailing'?: SelectItemSlotProps;
};

export type SelectSlots<M extends boolean = false> = SelectItemSlots & {
	default?: (props: { modelValue?: SelectModelValue<M>; open: boolean }) => unknown;
	item?: (props: { item: SelectOptionBase }) => unknown;
	label?: (props: { item: SelectGroupItem }) => unknown;
	header?: () => unknown;
	footer?: () => unknown;
	empty?: () => unknown;
};
