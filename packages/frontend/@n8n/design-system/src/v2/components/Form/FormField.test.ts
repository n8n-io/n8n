import { render } from '@testing-library/vue';
import { h } from 'vue';

import type { FormFieldSlotProps } from './Form.types';
import FormField from './FormField.vue';
import { expectFormFieldControl } from '../../../__tests__/formField';
import N8nSwitch from '../../../components/N8nSwitch';

function renderField(props: Record<string, unknown>, slots: Record<string, unknown> = {}) {
	return render(FormField, {
		props: { label: 'Name', ...props },
		slots: {
			default: ({ controlProps }: FormFieldSlotProps) => h('input', controlProps),
			...slots,
		},
	});
}

describe('v2/components/FormField', () => {
	it.each([false, true])('should update a conditional hint slot from %s', async (showHint) => {
		const { getByRole, queryByText, rerender } = render(
			{
				components: { FormField },
				props: { showHint: Boolean },
				template: `
				<FormField label="Name">
					<template v-if="showHint" #hint>Dynamic hint</template>
					<template #default="{ controlProps }"><input v-bind="controlProps" /></template>
				</FormField>
			`,
			},
			{ props: { showHint } },
		);
		const control = getByRole('textbox');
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

	it('should connect the label, hint, error, and required state to a native input', async () => {
		await expectFormFieldControl('input', { type: 'text' });
	});

	it('should name a switch with the field label', () => {
		const { getByRole } = render(FormField, {
			props: { label: 'Block execution' },
			slots: {
				default: ({ controlProps }: FormFieldSlotProps) => h(N8nSwitch, controlProps),
			},
		});
		expect(getByRole('switch')).toHaveAccessibleName('Block execution');
	});

	it('should connect to a native select', async () => {
		await expectFormFieldControl(
			{ render: () => h('select', [h('option', { value: 'a' }, 'A')]) },
			{},
		);
	});

	it('should connect the label to the control so a click focuses it', () => {
		const { getByText, getByRole } = renderField({});
		expect(getByText('Name').closest('label')?.control).toBe(getByRole('textbox'));
	});

	it('should describe the control with the hint', () => {
		const { getByRole } = renderField({ hint: 'Shown to your team' });
		const input = getByRole('textbox', { name: 'Name' });
		expect(input).toHaveAccessibleDescription('Shown to your team');
		expect(input).not.toHaveAttribute('aria-invalid');
		expect(input).not.toHaveAttribute('aria-required');
	});

	it('should not set aria-describedby when there is no hint and no error', () => {
		const { getByRole } = renderField({});
		expect(getByRole('textbox')).not.toHaveAttribute('aria-describedby');
	});

	it('should replace the hint with the error', () => {
		const { getByRole, queryByText } = renderField({ hint: 'A hint', error: 'Name is required' });
		const input = getByRole('textbox', { name: 'Name' });
		expect(input).toHaveAttribute('aria-invalid', 'true');
		expect(input).toHaveAccessibleDescription('Name is required');
		expect(queryByText('A hint')).not.toBeInTheDocument();
	});

	it('should describe the error without a second live announcement', () => {
		const { getByText, getByRole } = renderField({ error: 'Name is required' });
		expect(getByRole('textbox')).toHaveAccessibleDescription('Name is required');
		expect(getByText('Name is required').closest('[aria-live]')).toBeNull();
	});

	it('should prefer the hint slot over the hint prop', () => {
		const { getByRole, queryByText } = renderField(
			{ hint: 'Prop hint' },
			{ hint: () => 'Slot hint' },
		);
		expect(queryByText('Prop hint')).not.toBeInTheDocument();
		expect(getByRole('textbox')).toHaveAccessibleDescription('Slot hint');
	});

	it('should prefer the error slot over the error prop text', () => {
		const { getByRole, queryByText } = renderField(
			{ error: 'Prop error' },
			{ error: () => 'Slot error' },
		);
		expect(queryByText('Prop error')).not.toBeInTheDocument();
		expect(getByRole('textbox')).toHaveAccessibleDescription('Slot error');
	});

	it('should not show the error slot when the error prop is not set', () => {
		const { queryByText } = renderField({}, { error: () => 'Slot error' });
		expect(queryByText('Slot error')).not.toBeInTheDocument();
	});

	it('should set aria-required and keep the required mark out of the name', () => {
		const { getByRole } = renderField({ required: true });
		const input = getByRole('textbox', { name: 'Name' });
		expect(input).toHaveAttribute('aria-required', 'true');
	});

	it('should keep the accessible name when the label is visually hidden', () => {
		const { getByRole, getByText } = renderField({ labelVisibility: 'visually-hidden' });
		expect(getByRole('textbox', { name: 'Name' })).toBeInTheDocument();
		expect(getByText('Name').closest('[aria-hidden="true"]')).toBeNull();
	});

	it('should render the label slots without changing the accessible name', () => {
		const { getByRole, getByText } = renderField(
			{},
			{ 'label-leading': () => 'Icon', 'label-trailing': () => '42' },
		);
		expect(getByText('Icon')).toBeInTheDocument();
		expect(getByText('42')).toBeInTheDocument();
		expect(getByRole('textbox')).toHaveAccessibleName('Name');
	});

	it('should hide only the label and required mark while keeping label slots visible', () => {
		const { getByText, getByRole } = renderField(
			{ labelVisibility: 'visually-hidden', required: true },
			{
				'label-leading': () => h('span', 'Icon'),
				'label-trailing': () => h('button', 'Reset'),
			},
		);
		const hiddenLabel = getByText('Name').closest('[style]');
		expect(hiddenLabel).toHaveStyle({ position: 'absolute', overflow: 'hidden' });
		expect(hiddenLabel).toContainElement(getByText('*'));
		expect(hiddenLabel).not.toContainElement(getByText('Icon'));
		expect(hiddenLabel).not.toContainElement(getByRole('button', { name: 'Reset' }));
	});

	it('should give each field a unique control id', () => {
		const { getAllByRole } = render({
			components: { FormField },
			template: `
				<div>
					<FormField label="First" v-slot="{ controlProps }"><input v-bind="controlProps" /></FormField>
					<FormField label="Second" v-slot="{ controlProps }"><input v-bind="controlProps" /></FormField>
				</div>
			`,
		});
		const [first, second] = getAllByRole('textbox');
		expect(first.id).not.toBe(second.id);
		expect(first).toHaveAccessibleName('First');
		expect(second).toHaveAccessibleName('Second');
	});
});
