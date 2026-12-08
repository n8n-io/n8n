import userEvent from '@testing-library/user-event';
import { render } from '@testing-library/vue';
import { h, type Component } from 'vue';

import FormField from '../v2/components/Form/FormField.vue';
import FormFieldGroup from '../v2/components/Form/FormFieldGroup.vue';
import type { FormFieldGroupSlotProps, FormFieldSlotProps } from '../v2/components/Form/Form.types';

const LABEL = 'Field label';
const HINT = 'Field hint';
const ERROR = 'Field error';
const TRAILING = 'Trailing content';

/**
 * Renders a control inside `N8nFormField` and checks that the label, id, and aria attributes
 * reach the focusable element. Pass a component or a native element tag.
 */
export async function expectFormFieldControl(
	control: Component | string,
	props: Record<string, unknown> = {},
): Promise<void> {
	const { getByLabelText, getByText } = render(FormField, {
		props: { label: LABEL, hint: HINT, error: ERROR, required: true },
		slots: {
			default: ({ controlProps }: FormFieldSlotProps) => h(control, { ...props, ...controlProps }),
		},
	});

	const element = getByLabelText(LABEL);
	const errorElement = getByText(ERROR);

	expect(element).toHaveAttribute('aria-invalid', 'true');
	expect(element).toHaveAttribute('aria-required', 'true');
	expect(element).toHaveAttribute('aria-describedby', errorElement.id);
	expect(element).toHaveAccessibleDescription(ERROR);

	const label = getByText(LABEL).closest('label');
	expect(label?.control).toBe(element);
	await userEvent.setup().click(getByText(LABEL));
	expect(element).toHaveFocus();
}

/**
 * Renders a group control inside `N8nFormFieldGroup` and checks the group name and the aria
 * attributes on the group root. Pass a component or a native element tag. The group root must
 * have a role, for example `radiogroup`.
 */
export function expectFormFieldGroupControl(
	control: Component | string,
	props: Record<string, unknown> = {},
): void {
	const { getByRole } = render(FormFieldGroup, {
		props: { label: LABEL, hint: HINT, error: ERROR, required: true },
		slots: {
			'label-trailing': () => TRAILING,
			default: ({ controlProps }: FormFieldGroupSlotProps) =>
				h(control, { ...props, ...controlProps }),
		},
	});

	const group = getByRole('group', { name: LABEL });
	expect(group).toHaveAccessibleName(LABEL);
	expect(group).toHaveAccessibleDescription(ERROR);

	const root = group.querySelector('[aria-invalid]');
	expect(root).not.toBeNull();
	expect(root).toHaveAttribute('aria-invalid', 'true');
	expect(root).toHaveAttribute('aria-required', 'true');
}
