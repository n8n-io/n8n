import { fireEvent, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { defineComponent } from 'vue';

import N8nFormInput from '.';
import { createComponentRenderer } from '../../__tests__/render';

const renderComponent = createComponentRenderer(N8nFormInput);

describe('N8nFormInput', () => {
	it('should render correctly with label and placeholder', () => {
		const { getByRole, container } = renderComponent({
			props: {
				modelValue: 'test',
				label: 'Test Label',
				placeholder: 'Enter text',
			},
		});
		expect(getByRole('textbox')).toHaveValue('test');
		expect(getByRole('textbox')).toHaveAttribute('placeholder', 'Enter text');
		expect(container.querySelector('label')).toHaveTextContent('Test Label');
	});

	it('should validate required', async () => {
		const { getByRole, emitted, rerender } = renderComponent({
			props: {
				modelValue: '',
				label: 'Test Label',
				required: true,
			},
		});

		expect(emitted('validate')).toEqual([[false]]);

		const input = getByRole('textbox');
		expect(input).toHaveValue('');

		await userEvent.type(input, 'test');
		await userEvent.tab();
		// Re-render to comply with controlled component behavior
		await rerender({
			modelValue: 'test',
			label: 'Test Label',
			required: true,
		});

		expect(input).toHaveValue('test');
		expect(emitted('validate')).toEqual([[false], [true]]);

		await userEvent.clear(input);
		await userEvent.tab();
		// Re-render to comply with controlled component behavior
		await rerender({
			modelValue: '',
			label: 'Test Label',
			required: true,
		});

		expect(emitted('validate')).toEqual([[false], [true], [false]]);
	});

	it('should emit error even with missing or empty error message', async () => {
		const { emitted } = renderComponent({
			props: {
				modelValue: 'test',
				label: 'Test Label',
				required: true,
				showValidationWarnings: true,
				validators: {
					MY_VALIDATION: {
						validate: (value: string) => {
							if (value === 'test') {
								return { messageKey: 'key.noTestAllowed' };
							}
							return false;
						},
					},
				},
				validationRules: [{ name: 'MY_VALIDATION' }],
			},
		});

		expect(emitted('validate')).toEqual([[false]]);
	});

	it('names a toggle after its field label', () => {
		const { getByRole } = renderComponent({
			props: {
				modelValue: false,
				label: 'Enable LDAP',
				name: 'ldap',
				type: 'toggle',
			},
		});

		expect(getByRole('switch', { name: 'Enable LDAP' })).toBeInTheDocument();
	});

	it('should emit the chosen option from a select field', async () => {
		const { getByRole, findByRole, emitted } = renderComponent({
			props: {
				modelValue: '',
				label: 'Connection',
				type: 'select',
				name: 'connection',
				options: [
					{ label: 'SSH', value: 'ssh' },
					{ label: 'HTTPS', value: 'https' },
				],
			},
		});

		await userEvent.click(getByRole('combobox', { name: 'Connection' }));
		await userEvent.click(await findByRole('option', { name: 'HTTPS' }));

		expect(emitted('update:modelValue')).toContainEqual(['https']);
	});

	it('emits enter on Enter but not while the user confirms an IME composition', async () => {
		const { getByRole, emitted } = renderComponent({ props: { modelValue: '', label: 'Name' } });
		const input = getByRole('textbox');

		await fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
		await fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
		expect(emitted('enter')).toBeUndefined();

		await fireEvent.keyDown(input, { key: 'Enter' });
		expect(emitted('enter')).toHaveLength(1);
	});

	it('does not submit the form when Enter opens a select', async () => {
		const { getByRole, emitted } = renderComponent({
			props: {
				modelValue: '',
				label: 'Role',
				type: 'select',
				name: 'role',
				options: [{ label: 'Member', value: 'member' }],
			},
		});

		await fireEvent.keyDown(getByRole('combobox', { name: 'Role' }), { key: 'Enter' });

		expect(emitted('enter')).toBeUndefined();
	});

	it('picks an option on Enter when the menu stays in the field', async () => {
		const { getByRole, findByRole, emitted } = renderComponent({
			props: {
				modelValue: '',
				label: 'Role',
				type: 'select',
				name: 'role',
				teleported: false,
				options: [
					{ label: 'Member', value: 'member' },
					{ label: 'Admin', value: 'admin' },
				],
			},
		});

		await userEvent.click(getByRole('combobox', { name: 'Role' }));
		const option = await findByRole('option', { name: 'Admin' });
		option.focus();
		const parentHeard: string[] = [];
		const hearEnter = (event: KeyboardEvent) => {
			if (event.key === 'Enter') parentHeard.push(event.key);
		};
		document.body.addEventListener('keydown', hearEnter);
		await fireEvent.keyDown(option, { key: 'Enter' });
		document.body.removeEventListener('keydown', hearEnter);

		await waitFor(() => {
			expect(emitted('update:modelValue')).toContainEqual(['admin']);
		});
		expect(emitted('enter')).toBeUndefined();
		expect(parentHeard).toEqual([]);
	});

	it('closes a non-teleported select on Escape', async () => {
		const { getByRole, queryByRole } = renderComponent({
			props: {
				modelValue: '',
				label: 'Role',
				type: 'select',
				name: 'role',
				teleported: false,
				options: [{ label: 'Member', value: 'member' }],
			},
		});

		await userEvent.click(getByRole('combobox', { name: 'Role' }));
		expect(getByRole('listbox')).toBeVisible();

		await userEvent.keyboard('{Escape}');

		await waitFor(() => {
			expect(queryByRole('listbox')).not.toBeInTheDocument();
		});
	});

	it('shows a required select error after the field is left, not when the menu opens', async () => {
		const { getByRole, queryByText, queryByRole } = renderComponent({
			props: {
				modelValue: '',
				label: 'Key type',
				type: 'select',
				name: 'keyType',
				required: true,
				options: [{ label: 'ED25519', value: 'ed25519' }],
			},
		});
		const after = document.createElement('button');
		after.type = 'button';
		after.textContent = 'After';
		document.body.append(after);

		await userEvent.click(getByRole('combobox', { name: 'Key type' }));
		expect(getByRole('listbox')).toBeVisible();
		await new Promise((resolve) => {
			setTimeout(resolve, 0);
		});
		expect(queryByText('This field is required')).not.toBeInTheDocument();

		await userEvent.keyboard('{Escape}');
		await waitFor(() => {
			expect(queryByRole('listbox')).not.toBeInTheDocument();
		});
		after.focus();
		await waitFor(() => {
			expect(queryByText('This field is required')).toBeVisible();
		});
		after.remove();
	});

	it('names a select from an external label when the field label is empty', async () => {
		const field = defineComponent({
			components: { N8nFormInput },
			template: `
				<div>
					<label for="connectionType">Connection type</label>
					<N8nFormInput
						label=""
						name="connectionType"
						id="connectionType"
						type="select"
						model-value=""
						:options="[{ label: 'SSH', value: 'ssh' }]"
					/>
				</div>
			`,
		});
		const { findByRole } = createComponentRenderer(field)({});
		const trigger = await findByRole('combobox', { name: 'Connection type' });

		expect(trigger).not.toHaveAttribute('aria-label', '');
	});
});
