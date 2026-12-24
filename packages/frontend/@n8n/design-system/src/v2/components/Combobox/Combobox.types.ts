import type { ComboboxContentProps, ComboboxRootEmits, ComboboxRootProps } from './reka-ui';
import type { IconOrEmoji } from '../../../utils/iconOrEmoji';
import type { InputSize } from '../../../components/N8nInput/Input.types';
import type { IconSize } from '../../../types/icon';

export type ComboboxValue = string;

/**
 * How the menu width is chosen.
 * The content width tokens override this.
 */
export type ComboboxMenuWidth = 'trigger' | 'content';

export type ComboboxOptionBase<TValue extends ComboboxValue = ComboboxValue> = {
	type?: 'item';
	value: TValue;
	label: string;
	/** Leading visual. `#item-leading` replaces it. */
	icon?: IconOrEmoji;
	disabled?: boolean;
	/**
	 * String used for typeahead filtering. Defaults to `label`.
	 * Set this when the filter text should differ from the displayed label
	 * (e.g. a slot-rendered label).
	 */
	textValue?: string;
	/**
	 * Extra strings matched during typeahead filtering (e.g. synonyms).
	 * Does not replace `textValue` — both the base filter text and these
	 * keywords are checked.
	 */
	keywords?: string[];
	/**
	 * Keep this item in the menu while the search filters the other items.
	 * Use it for actions such as Create or Manage.
	 * @default false
	 */
	alwaysVisible?: boolean;
	/**
	 * Called when the item is chosen. Call `event.preventDefault()` to keep the
	 * selection from updating (e.g. footer actions that open a modal).
	 */
	onSelect?: (event: Event) => void;
};

export type ComboboxGroupItem<TValue extends ComboboxValue = ComboboxValue> = {
	type: 'group';
	label?: string;
	items: Array<ComboboxOptionBase<TValue>>;
};

export type ComboboxSeparatorItem = {
	type: 'separator';
};

export type ComboboxStructuralItem<TValue extends ComboboxValue = ComboboxValue> =
	| ComboboxGroupItem<TValue>
	| ComboboxSeparatorItem;

export type ComboboxItem<TValue extends ComboboxValue = ComboboxValue> =
	| ComboboxOptionBase<TValue>
	| ComboboxStructuralItem<TValue>;

export type ComboboxProps = Omit<
	ComboboxRootProps<ComboboxValue>,
	'dir' | 'openOnFocus' | 'resetSearchTermOnBlur'
> & {
	/**
	 * @default 'large'
	 */
	size?: ComboboxSizes;
	/**
	 * @default 'bottom'
	 */
	side?: ComboboxContentProps['side'];
	/**
	 * The distance in pixels from the trigger.
	 * @default 4
	 */
	sideOffset?: ComboboxContentProps['sideOffset'];
	/**
	 * @default 'start'
	 */
	align?: ComboboxContentProps['align'];
	/** Leading visual when the selected item has no icon. */
	icon?: IconOrEmoji;
	/**
	 * How a menu item label fits when it is wider than the menu.
	 * `wrap` breaks the label onto more than one line.
	 * `truncate` keeps the label on one line and ends it with an ellipsis.
	 * The closed field stays on one line.
	 * @default 'truncate'
	 */
	itemOverflow?: ComboboxItemOverflow;
	/**
	 * How the menu width is chosen.
	 * `trigger` matches the input width.
	 * `content` sizes the menu to its item labels. The menu stays at least `--spacing--4xl` wide.
	 * The content width tokens override either value.
	 * @default 'trigger'
	 */
	menuWidth?: ComboboxMenuWidth;
	placeholder?: string;
	autoFocus?: boolean;
	emptyText?: string;
	/** Maximum number of characters allowed in the search input. */
	maxlength?: number;
	items?: ComboboxItem[];
	contentClass?: string;
	id?: string;
	/**
	 * @default false
	 */
	clearable?: boolean;
	/**
	 * @default false
	 */
	loading?: boolean;
	/**
	 * @default true
	 */
	teleported?: boolean;
	portalTarget?: string | HTMLElement;
	/**
	 * Reset the search text when the field loses focus.
	 * @default true
	 */
	resetSearchTermOnBlur?: boolean;
};

export type ComboboxEmits = ComboboxRootEmits<ComboboxValue | ComboboxValue[] | undefined> & {
	/**
	 * Text in the combobox input. Fires as the user types and when a selection resets that text.
	 */
	'update:searchTerm': [value: string];
	/** Escape was pressed in the combobox input. */
	escape: [];
};

export type ComboboxSizes = InputSize;

/**
 * How a menu item label fits when it is wider than the menu.
 * The closed field stays on one line.
 */
export type ComboboxItemOverflow = 'wrap' | 'truncate';

type ComboboxItemUi = { class: string; size?: IconSize; strokeWidth?: number };

type SlotProps = (props: { item: ComboboxOptionBase; ui: ComboboxItemUi }) => unknown;

export type ComboboxItemSlots = {
	['item-leading']?: SlotProps;
	['item-label']?: (props: { item: ComboboxOptionBase }) => unknown;
	['item-trailing']?: SlotProps;
};

export type ComboboxSlots = {
	item?: (props: { item: ComboboxOptionBase }) => unknown;
	label?: (props: { item: ComboboxGroupItem }) => unknown;
	['item-leading']?: SlotProps;
	['item-label']?: (props: { item: ComboboxOptionBase }) => unknown;
	['item-trailing']?: SlotProps;
};
