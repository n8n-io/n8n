import type { SwitchRootProps } from 'reka-ui';

export type SwitchSize = 'small' | 'large';

export type SwitchProps = Pick<
	SwitchRootProps,
	'disabled' | 'required' | 'name' | 'value' | 'id' | 'defaultValue' | 'as'
> & {
	label?: string;
	size?: SwitchSize;
	/** Checked state. Bind it with `v-model`. Without it, the switch uses `defaultValue`. */
	modelValue?: boolean;
};

export type SwitchSlots = {
	label(props: { label?: string }): unknown;
};

export type SwitchEmits = {
	/** Emitted when the user toggles the switch. */
	'update:modelValue': [value: boolean];
};
