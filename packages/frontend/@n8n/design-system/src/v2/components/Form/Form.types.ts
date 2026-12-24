/** Props for `N8nForm`. It has no props. */
export type FormProps = Record<string, never>;

/** Slots for `N8nForm`. */
export interface FormSlots {
	/** `N8nFormSection` items, or `N8nFormField` and `N8nFormFieldGroup` items for simple forms. */
	default?: () => unknown;
}

/** Field layout in a section. */
export type FormSectionLayout = 'stacked' | 'column';

/** Sets if text is visible, or only available to screen readers. */
export type FormTextVisibility = 'visible' | 'visually-hidden';

/** Props for `N8nFormSection`. */
export interface FormSectionProps {
	/** Names the section. Always required, because it is the accessible name of the group. */
	title: string;
	/** Text below the title. When not set, the section does not render it. */
	description?: string;
	/** Sets if the title and description are visible. `visually-hidden` keeps the text in the DOM for screen readers. @default 'visible' */
	headerVisibility?: FormTextVisibility;
	/** Field layout. `stacked` puts one field on each row. `column` puts fields in two columns. @default 'stacked' */
	layout?: FormSectionLayout;
}

/** Slots for `N8nFormSection`. */
export interface FormSectionSlots {
	/** `N8nFormField` and `N8nFormFieldGroup` items. */
	default?: () => unknown;
}

/** Layout of a field. */
export type FormFieldOrientation = 'vertical' | 'horizontal';

/** Props that `N8nFormField` and `N8nFormFieldGroup` share. */
export interface FormFieldBaseProps {
	/** Shows a required mark next to the label. @default false */
	required?: boolean;
	/** Label text. */
	label: string;
	/** Hint below the control in subtle text. The `hint` slot wins over this prop. */
	hint?: string;
	/** Sets if the label is visible. `visually-hidden` keeps the label in the DOM for screen readers. @default 'visible' */
	labelVisibility?: FormTextVisibility;
	/** Replaces the hint with error text, and sets the invalid state. The `error` slot wins over the prop text. */
	error?: string;
}

/** Props for `N8nFormField`. */
export interface FormFieldProps extends FormFieldBaseProps {
	/** Defines the layout. @default 'vertical' */
	orientation?: FormFieldOrientation;
}

/** Props for `N8nFormFieldGroup`. */
export type FormFieldGroupProps = FormFieldBaseProps;

/** Attributes that `N8nFormField` gives to its control. */
export interface FormFieldControlProps {
	/** Id for the control. The label `for` attribute points to it. */
	id: string;
	/** Id of the label. It names the control, also when the control sets its own default `aria-label`. */
	'aria-labelledby': string;
	/** `true` when `error` is set, otherwise not set. */
	'aria-invalid'?: true;
	/** Id of the error text when invalid, otherwise id of the hint. Not set when there is no hint and no error. */
	'aria-describedby'?: string;
	/** `true` when `required` is set, otherwise not set. */
	'aria-required'?: true;
}

/** Attributes that `N8nFormFieldGroup` gives to its group control. */
export interface FormFieldGroupControlProps {
	/** `true` when `error` is set, otherwise not set. */
	'aria-invalid'?: true;
	/** `true` when `required` is set, otherwise not set. */
	'aria-required'?: true;
}

/** Slot props for the default slot of `N8nFormField`. */
export interface FormFieldSlotProps {
	/** Bind to the control with `v-bind="controlProps"`. */
	controlProps: FormFieldControlProps;
}

/** Slot props for the default slot of `N8nFormFieldGroup`. */
export interface FormFieldGroupSlotProps {
	/** Bind to the group control root with `v-bind="controlProps"`. */
	controlProps: FormFieldGroupControlProps;
}

/** Slots that `N8nFormField` and `N8nFormFieldGroup` share. */
export interface FormFieldBaseSlots {
	/** Content before the label, for example an icon. */
	'label-leading'?: () => unknown;
	/** Content on the right side of the label row, for example a value or a "Reset" link. */
	'label-trailing'?: () => unknown;
	/** Replaces the `hint` prop content. Shows only when `error` is not set. */
	hint?: () => unknown;
	/** Replaces the `error` prop content. Shows only when the `error` prop is set. */
	error?: () => unknown;
}

/** Slots for `N8nFormField`. */
export interface FormFieldSlots extends FormFieldBaseSlots {
	/** The control. */
	default?: (props: FormFieldSlotProps) => unknown;
}

/** Slots for `N8nFormFieldGroup`. */
export interface FormFieldGroupSlots extends FormFieldBaseSlots {
	/** The group control. */
	default?: (props: FormFieldGroupSlotProps) => unknown;
}
