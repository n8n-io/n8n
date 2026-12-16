import userEvent from '@testing-library/user-event';
import { fireEvent, waitFor } from '@testing-library/vue';

import N8nInlineTextareaEdit from './InlineTextareaEdit.vue';
import { createComponentRenderer } from '../../__tests__/render';

const renderComponent = createComponentRenderer(N8nInlineTextareaEdit);

async function startEdit(modelValue = 'Refunds and pricing', props = {}) {
	const wrapper = renderComponent({
		props: {
			modelValue,
			placeholder: 'Add a description',
			label: 'Description',
			...props,
		},
	});
	await userEvent.click(wrapper.getByTestId('inline-textarea-edit-preview'));
	const input = wrapper.getByTestId('inline-textarea-edit-input');
	await waitFor(() => expect(input).toHaveFocus());
	return { wrapper, input };
}

describe('N8nInlineTextareaEdit', () => {
	it('emits the trimmed text once when the user presses Enter and then clicks outside', async () => {
		const { wrapper, input } = await startEdit();

		await userEvent.clear(input);
		await userEvent.type(input, ' Refunds only {Enter}');
		await userEvent.click(document.body);

		expect(wrapper.emitted('update:model-value')).toEqual([['Refunds only']]);
	});

	it('puts the caret after the text when the edit starts, so a key adds to the text', async () => {
		const { wrapper } = await startEdit();

		await userEvent.keyboard(' and returns{Enter}');

		expect(wrapper.emitted('update:model-value')).toEqual([['Refunds and pricing and returns']]);
	});

	it('adds a line break with Shift+Enter and keeps it in the preview', async () => {
		const { wrapper, input } = await startEdit('');

		await userEvent.type(input, 'Refunds{Shift>}{Enter}{/Shift}Pricing{Enter}');

		expect(wrapper.emitted('update:model-value')).toEqual([['Refunds\nPricing']]);
		expect(wrapper.getByTestId('inline-textarea-edit-preview').textContent).toContain(
			'Refunds\nPricing',
		);
	});

	it.each([
		['cancels with Esc', 'Refunds only{Escape}'],
		['empties the text', '{Enter}'],
		['types the saved text again', 'Refunds and pricing{Enter}'],
	])('emits nothing and keeps the saved text when the user %s', async (_case, keys) => {
		const { wrapper, input } = await startEdit();

		await userEvent.clear(input);
		await userEvent.type(input, keys);

		expect(wrapper.emitted('update:model-value')).toBeUndefined();
		expect(wrapper.getByTestId('inline-textarea-edit-preview')).toHaveTextContent(
			'Refunds and pricing',
		);
	});

	it.each([
		['isComposing', { isComposing: true }],
		['keyCode 229', { keyCode: 229 }],
	])(
		'does not save or cancel on the Enter or Esc of an IME word (%s)',
		async (_case, composition) => {
			const { wrapper, input } = await startEdit();

			await fireEvent.keyDown(input, { key: 'Enter', ...composition });
			await fireEvent.keyDown(input, { key: 'Escape', ...composition });

			expect(wrapper.emitted('update:model-value')).toBeUndefined();
			expect(input).toHaveFocus();
		},
	);

	it('shows the placeholder for an empty text, and the hint only while editing', async () => {
		const wrapper = renderComponent({
			props: {
				modelValue: '',
				placeholder: 'Add a description',
				label: 'Description',
				hint: 'Agents read this.',
			},
		});

		expect(wrapper.getByTestId('inline-textarea-edit-preview')).toHaveTextContent(
			'Add a description',
		);
		expect(wrapper.getByTestId('inline-textarea-edit-hint')).not.toBeVisible();

		await userEvent.click(wrapper.getByTestId('inline-textarea-edit-preview'));

		expect(wrapper.getByTestId('inline-textarea-edit-hint')).toHaveTextContent('Agents read this.');
	});

	it('names the text box and points it to the hint for screen readers', async () => {
		const { wrapper } = await startEdit('Refunds', { hint: 'Agents read this.' });

		const textbox = wrapper.getByRole('textbox', { name: 'Description' });
		const hintId = textbox.getAttribute('aria-describedby');
		expect(hintId).toBeTruthy();
		expect(document.getElementById(hintId!)).toHaveTextContent('Agents read this.');
	});

	it('does not open the edit or the hint while disabled', async () => {
		const wrapper = renderComponent({
			props: {
				modelValue: 'Refunds',
				placeholder: 'Add a description',
				label: 'Description',
				hint: 'Agents read this.',
				disabled: true,
			},
		});

		await userEvent.click(wrapper.getByTestId('inline-textarea-edit-preview'));

		expect(wrapper.getByTestId('inline-textarea-edit-input')).not.toBeVisible();
		expect(wrapper.getByTestId('inline-textarea-edit-hint')).not.toBeVisible();
	});

	it('cuts the preview to previewLines and shows all of the text in the edit', async () => {
		const text = 'Refunds\nPricing\nShipping\nReturns';
		const { wrapper, input } = await startEdit(text, { previewLines: 2 });
		const preview = wrapper.getByTestId('inline-textarea-edit-preview');

		expect(preview).toHaveStyle({ '--preview-lines': '2' });
		expect(preview).toHaveAttribute('title', text);
		expect(input).toHaveValue(text);
	});

	it('counts the characters against maxLength while the user edits', async () => {
		const { wrapper, input } = await startEdit('Refunds', { maxLength: 512 });
		const counter = wrapper.getByTestId('inline-textarea-edit-counter');

		expect(counter).toHaveTextContent('7 / 512');
		await userEvent.type(input, '{End} and pricing');
		expect(counter).toHaveTextContent('19 / 512');

		await userEvent.keyboard('{Escape}');
		expect(counter).not.toBeVisible();
	});
});
