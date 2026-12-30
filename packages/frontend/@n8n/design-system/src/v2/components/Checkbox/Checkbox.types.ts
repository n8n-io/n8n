import type { CheckboxRootProps } from 'reka-ui';

export type CheckboxProps = Pick<
	CheckboxRootProps,
	'disabled' | 'required' | 'name' | 'value' | 'id' | 'defaultValue' | 'as'
> & {
	label?: string;
	indeterminate?: boolean;
	/** Checked state. Bind it with `v-model`. Without it, the checkbox uses `defaultValue`. */
	modelValue?: boolean;
};

export type CheckboxSlots = {
	label(props: { label?: string }): unknown;
};

export type CheckboxEmits = {
	change: [event: Event];
	/** Emitted when the user checks or clears the checkbox. */
	'update:modelValue': [value: boolean];
};
