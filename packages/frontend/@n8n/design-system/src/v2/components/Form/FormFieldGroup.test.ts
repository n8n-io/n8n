import userEvent from '@testing-library/user-event';
import { render } from '@testing-library/vue';
import { h } from 'vue';

import type { FormFieldGroupSlotProps } from './Form.types';
import FormFieldGroup from './FormFieldGroup.vue';
import { expectFormFieldGroupControl } from '../../../__tests__/formField';

const NativeRadioGroup = {
	render: () =>
		h('div', { role: 'radiogroup' }, [
			h('label', [h('input', { type: 'radio', name: 'frequency', value: 'daily' }), 'Daily']),
			h('label', [h('input', { type: 'radio', name: 'frequency', value: 'weekly' }), 'Weekly']),
		]),
};

function renderGroup(props: Record<string, unknown>, slots: Record<string, unknown> = {}) {
	return render(FormFieldGroup, {
		props: { label: 'Frequency', ...props },
		slots: {
			default: ({ controlProps }: FormFieldGroupSlotProps) => h(NativeRadioGroup, controlProps),
			...slots,
		},
	});
}

describe('v2/components/FormFieldGroup', () => {
	it.each([false, true])('should update a conditional hint slot from %s', async (showHint) => {
		const { getByRole, queryByText, rerender } = render(
			{
				components: { FormFieldGroup },
				props: { showHint: Boolean },
				template: `
				<FormFieldGroup label="Name">
					<template v-if="showHint" #hint>Dynamic hint</template>
					<template #default="{ controlProps }"><div role="radiogroup" v-bind="controlProps" /></template>
				</FormFieldGroup>
			`,
			},
			{ props: { showHint } },
		);
		const control = getByRole('group');
		for (const visible of [showHint, !showHint, showHint]) {
			await rerender({ showHint: visible });
			if (visible) {
				expect(queryByText('Dynamic hint')).toBeInTheDocument();
				expect(control).toHaveAccessibleDescription('Dynamic hint');
			} else {
				expect(queryByText('Dynamic hint')).not.toBeInTheDocument();
				expect(control).not.toHaveAttribute('aria-describedby');
			}
		}
	});

	it('should name the group and set aria attributes on a native radio group', () => {
		expectFormFieldGroupControl(NativeRadioGroup);
	});

	it('should render as a group named by the label', () => {
		const { getByRole } = renderGroup({});
		expect(getByRole('group', { name: 'Frequency' })).toBeInTheDocument();
	});

	it('should not include label slot content in the group name', () => {
		const { getByRole } = renderGroup(
			{},
			{ 'label-leading': () => 'Icon', 'label-trailing': () => 'Reset' },
		);
		expect(getByRole('group')).toHaveAccessibleName('Frequency');
	});

	it('should describe the group with the hint', () => {
		const { getByRole } = renderGroup({ hint: 'How often we send updates' });
		expect(getByRole('group')).toHaveAccessibleDescription('How often we send updates');
	});

	it('should describe the group with the error and set aria-invalid on the control', () => {
		const { getByRole, queryByText } = renderGroup({ hint: 'A hint', error: 'Pick one' });
		expect(getByRole('group')).toHaveAccessibleDescription('Pick one');
		expect(getByRole('radiogroup')).toHaveAttribute('aria-invalid', 'true');
		expect(queryByText('A hint')).not.toBeInTheDocument();
	});

	it('should set aria-required on the control', () => {
		const { getByRole } = renderGroup({ required: true });
		expect(getByRole('radiogroup')).toHaveAttribute('aria-required', 'true');
	});

	it('should not give an id to the control', () => {
		const { getByRole } = renderGroup({});
		expect(getByRole('radiogroup')).not.toHaveAttribute('id');
	});

	it('should not move focus when the user clicks the label', async () => {
		const { getByText } = renderGroup({});
		await userEvent.setup().click(getByText('Frequency'));
		expect(document.body).toHaveFocus();
	});

	it('should keep the group name when the label is visually hidden', () => {
		const { getByRole } = renderGroup({ labelVisibility: 'visually-hidden' });
		expect(getByRole('group', { name: 'Frequency' })).toBeInTheDocument();
	});
});
