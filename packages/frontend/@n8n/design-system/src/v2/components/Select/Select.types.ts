import type { SelectContentProps, SelectRootProps } from 'reka-ui';

import type { IconOrEmoji } from '../../../components/N8nIconPicker/types';
import type { IconSize } from '../../../types/icon';

/** A single option value. `0` is valid. An empty string is skipped. */
export type SelectValue = string | number;

/** One selectable option. */
export type SelectOptionBase<TValue extends SelectValue = SelectValue> = {
	/**
	 * Entry kind.
	 * Omit this for a selectable option.
	 * @default 'item'
	 */
	type?: 'item';
	/** Value stored when the user selects this option. */
	value: TValue;
	/** Text shown for this option. An empty string is skipped. */
	label: string;
	/** Leading visual. `#item-leading` replaces it. */
	icon?: IconOrEmoji;
	/**
	 * When `true`, the user cannot select this option.
	 * @default false
	 */
	disabled?: boolean;
	/**
	 * String used for typeahead.
	 * Set this when the typeahead text should differ from the displayed label
	 * (for example a slot-rendered label).
	 * @default label
	 */
	textValue?: string;
	/**
	 * Called when the item is chosen.
	 * Call `event.preventDefault()` to keep the selection from updating
	 * (for example a trailing action that opens a modal).
	 */
	onSelect?: (event: Event) => void;
};

/** A labeled or unlabeled section of options. */
export type SelectGroupItem<TValue extends SelectValue = SelectValue> = {
	/** Entry kind. */
	type: 'group';
	/** Heading shown above the group. Omit it for an unlabeled group. */
	label?: string;
	/** Options in this group. */
	items: Array<SelectOptionBase<TValue>>;
};

/** A divider between top-level entries. Do not place it inside a group. */
export type SelectSeparatorItem = {
	/** Entry kind. */
	type: 'separator';
};

/** A group or a separator. These entries are not selectable. */
export type SelectStructuralItem<TValue extends SelectValue = SelectValue> =
	| SelectGroupItem<TValue>
	| SelectSeparatorItem;

/** One entry in `items`: an option, a group, or a separator. */
export type SelectItem<TValue extends SelectValue = SelectValue> =
	| SelectOptionBase<TValue>
	| SelectStructuralItem<TValue>;

/** Visual style of the trigger. */
export type SelectVariants = 'default' | 'ghost' | 'flush';

/** Height and type scale of the trigger. Matches `N8nInput` sizes. */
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

/**
 * Selected value.
 * A single select stores one value. A multiple select stores an array.
 */
export type SelectModelValue<M extends boolean = false> = M extends true
	? SelectValue[]
	: SelectValue;

/** Props for `N8nSelect2`. */
export type SelectProps<M extends boolean = false> = {
	/** Id of the trigger. Use it to associate a `<label>`. */
	id?: string;
	/**
	 * Text shown in the trigger when nothing is selected.
	 * When omitted, the trigger shows the translated `nds.select.placeholder` text.
	 * This text is not the accessible name. Pass `aria-label` or `aria-labelledby`.
	 * @default 'Select an option'
	 */
	placeholder?: string;
	/**
	 * Height and type scale of the trigger.
	 * @default 'small'
	 */
	size?: SelectSizes;
	/** Options, groups, and separators to show in the menu. */
	items?: SelectItem[];
	/**
	 * Value used on the first render when the parent does not bind `modelValue`.
	 * Ignored while the parent controls the value.
	 */
	defaultValue?: SelectModelValue<M>;
	/**
	 * Selected value. The parent owns this value.
	 * Bind it with `v-model`.
	 * An array when `multiple` is `true`.
	 */
	modelValue?: SelectModelValue<M>;
	/**
	 * When `true`, the user can select more than one option.
	 * The value is then an array.
	 * @default false
	 */
	multiple?: M & boolean;
	/**
	 * Visual style of the trigger.
	 * `ghost` hides the border. `flush` also removes the padding.
	 * @default 'default'
	 */
	variant?: SelectVariants;
	/**
	 * Leading visual on the trigger when nothing is selected, or the selected
	 * item has no leading visual.
	 * In single select, the selected item's `#item-leading` or `icon` replaces this.
	 */
	icon?: IconOrEmoji;
	/**
	 * When `true`, the trigger shows a clear button while a value is selected.
	 * The button stays hidden when the select is disabled or the value is empty.
	 * @default false
	 */
	clearable?: boolean;
	/**
	 * Controlled open state of the menu.
	 * Bind it with `v-model:open`.
	 * Omit it to let the select own the open state.
	 */
	open?: SelectRootProps['open'];
	/**
	 * Open state on the first render when the parent does not bind `open`.
	 * @default false
	 */
	defaultOpen?: SelectRootProps['defaultOpen'];
	/**
	 * When `true`, the user cannot open the menu or change the value.
	 * @default false
	 */
	disabled?: SelectRootProps['disabled'];
	/**
	 * When `true`, the owning form requires a selected option before submit.
	 * @default false
	 */
	required?: SelectRootProps['required'];
	/** Name of the native field submitted with the owning form. */
	name?: SelectRootProps['name'];
	/** Native `autocomplete` attribute on the field. */
	autocomplete?: SelectRootProps['autocomplete'];
	/**
	 * Reading direction of the menu.
	 * When omitted, the menu inherits the direction from `ConfigProvider`, or uses left to right.
	 */
	dir?: SelectRootProps['dir'];

	/**
	 * Distance in pixels between the trigger and the menu.
	 * The menu always opens below the trigger.
	 * @default 4
	 */
	sideOffset?: number;

	/**
	 * Preferred alignment of the dropdown against the trigger.
	 * Use `end` to line the menu up with the trigger's end edge (the right edge in LTR).
	 * @default 'start'
	 */
	align?: SelectContentProps['align'];

	/** Extra CSS classes on the portaled menu container. */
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

/** Events emitted by `N8nSelect2`. */
export type SelectEmits<M extends boolean = false> = {
	/**
	 * Emitted when the selected value changes.
	 * Clearing a single select emits `undefined`. Clearing a multiple select emits `[]`.
	 */
	'update:modelValue': [value: SelectModelValue<M> | undefined];
	/** Emitted when the menu opens or closes. */
	'update:open': [value: boolean];
	/** Emitted after the user clears the value. */
	clear: [];
};

/** Classes and icon settings for a leading visual. Bind `ui` onto a custom icon. */
export type SelectItemUi = {
	/** CSS class for the leading visual. */
	class: string;
	/** Icon stroke width for the current field size. */
	strokeWidth?: number;
	/**
	 * Icon size for this row.
	 * The select sets this from the field size.
	 */
	size?: IconSize;
};

/**
 * Classes and icon stroke for a trailing visual.
 * Bind `ui` onto custom trailing content.
 * Trailing content does not receive `size`. The select sets a glyph size only on the leading visual.
 */
export type SelectItemTrailingUi = Omit<SelectItemUi, 'size'>;

/** Slot props for a custom leading visual. */
export type SelectItemSlotProps = (props: { item: SelectOptionBase; ui: SelectItemUi }) => unknown;

/** Slot props for a custom trailing visual. */
export type SelectItemTrailingSlotProps = (props: {
	item: SelectOptionBase;
	ui: SelectItemTrailingUi;
}) => unknown;

/** Slots that replace parts of one menu row. */
export type SelectItemSlots = {
	/**
	 * Leading visual for one option.
	 * In single select, the same slot is shown on the trigger for the selected value.
	 */
	'item-leading'?: SelectItemSlotProps;
	/** Label for one menu row. This does not change the trigger text. */
	'item-label'?: (props: { item: SelectOptionBase }) => unknown;
	/** Trailing visual for one menu row. */
	'item-trailing'?: SelectItemTrailingSlotProps;
};

/** Slots for `N8nSelect2`. */
export type SelectSlots<M extends boolean = false> = SelectItemSlots & {
	/**
	 * Trigger content.
	 * The default is the selected label, or labels joined with a comma in multiple mode.
	 */
	default?: (props: { modelValue?: SelectModelValue<M>; open: boolean }) => unknown;
	/** Replaces one whole menu row. Use `N8nSelect2Item` to keep selection behavior. */
	item?: (props: { item: SelectOptionBase }) => unknown;
	/** Heading for a group that has a `label`. */
	label?: (props: { item: SelectGroupItem }) => unknown;
	/** Content rendered above the list. */
	header?: () => unknown;
	/** Content rendered below the list. */
	footer?: () => unknown;
	/**
	 * Content shown when the menu has no selectable items.
	 * When omitted, the menu shows the translated `nds.select.noResults` text.
	 * @default 'No results found'
	 */
	empty?: () => unknown;
};
