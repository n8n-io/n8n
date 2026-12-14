import type { NumberFieldRootProps, NumberFieldRootEmits } from 'reka-ui';

export type InputNumberSize = 'mini' | 'small' | 'medium' | 'large' | 'xlarge';
export type InputNumberControlsPosition = 'both' | 'right';
export type InputNumberAlign = 'start' | 'end';

export type InputNumberProps = Omit<NumberFieldRootProps, 'formatOptions'> & {
	size?: InputNumberSize;
	/** Maps to Reka `formatOptions` fraction digits when set. */
	precision?: number;
	/** When true, format the value with locale-specific digit grouping (e.g. 1,433). Default: false. */
	useGrouping?: boolean;
	controls?: boolean;
	controlsPosition?: InputNumberControlsPosition;
	placeholder?: string;
	/** Aligns the value and the placeholder. `end` also uses tabular digits. Default: 'start'. */
	align?: InputNumberAlign;
	/** When true, show a button that empties the field while it has a value. Default: false. */
	clearable?: boolean;
	/** Accessible name and tooltip of the clear button. Default: "Clear". */
	clearLabel?: string;
};

export type InputNumberEmits = NumberFieldRootEmits & {
	focus: [event: FocusEvent];
	blur: [event: FocusEvent];
};

export interface InputNumberExposed {
	focus: () => void;
	blur: () => void;
	select: () => void;
}

export type InputNumberControlSlotProps = {
	ui: { class: string };
};

export type InputNumberSlots = {
	/** Content shown inside the input, before the number (e.g. a currency symbol). */
	prefix?: () => unknown;
	/** Content shown inside the input, after the number (e.g. a unit). */
	suffix?: () => unknown;
	/** Fully custom increment control. Default: button with plus/chevron icon. */
	increment?: (props: InputNumberControlSlotProps) => unknown;
	/** Fully custom decrement control. Default: button with minus/chevron icon. */
	decrement?: (props: InputNumberControlSlotProps) => unknown;
};
