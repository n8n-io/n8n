import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { waitFor } from '@testing-library/vue';
import { h } from 'vue';
import type { LimitDraft } from './LimitFields.vue';
import LimitPolicyForm from './LimitPolicyForm.vue';

const renderForm = createComponentRenderer(LimitPolicyForm);

const monthlyLimit: LimitDraft = { periodUnit: 'month', maxExecutions: 300 };

function render(
	{
		submit = vi.fn().mockResolvedValue(undefined),
		...props
	}: {
		value?: LimitDraft;
		submit?: (draft: LimitDraft) => Promise<void>;
		errors?: Partial<Record<keyof LimitDraft, string>>;
		disabled?: boolean;
	} = {},
	slots?: Record<string, unknown>,
) {
	return { submit, ...renderForm({ props: { value: monthlyLimit, submit, ...props }, slots }) };
}

describe('LimitPolicyForm', () => {
	it('shows the saved limit with no save bar on the first render', () => {
		const { getByRole, queryByTestId } = render();

		expect(getByRole('spinbutton', { name: 'Hard limit' })).toHaveValue('300');
		expect(getByRole('radio', { name: 'Monthly' })).toBeChecked();
		expect(queryByTestId('settings-save-bar')).not.toBeInTheDocument();
	});

	it('shows the save bar for an unsaved change and hides it when the change is undone', async () => {
		const { getByRole, getByText, queryByTestId } = render({
			value: { periodUnit: 'month', maxExecutions: 20000 },
		});

		await userEvent.click(getByRole('radio', { name: 'Weekly' }));
		expect(getByText('Unsaved changes')).toBeInTheDocument();

		await userEvent.click(getByRole('radio', { name: 'Daily' }));
		await userEvent.click(getByRole('radio', { name: 'Monthly' }));
		expect(getByRole('spinbutton', { name: 'Hard limit' })).toHaveValue('20,000');
		await waitFor(() => expect(queryByTestId('settings-save-bar')).not.toBeInTheDocument());
	});

	it('shows no save bar when only the period changes and there is no limit', async () => {
		const { getByRole, queryByTestId } = render({
			value: { periodUnit: 'month', maxExecutions: null },
		});

		await userEvent.click(getByRole('radio', { name: 'Weekly' }));

		expect(getByRole('radio', { name: 'Weekly' })).toBeChecked();
		expect(queryByTestId('settings-save-bar')).not.toBeInTheDocument();
	});

	it('sets the fields back to the saved limit on discard', async () => {
		const { getByRole, queryByTestId, submit } = render();

		await userEvent.click(getByRole('radio', { name: 'Weekly' }));
		await userEvent.click(getByRole('button', { name: 'Discard' }));

		expect(getByRole('radio', { name: 'Monthly' })).toBeChecked();
		await waitFor(() => expect(queryByTestId('settings-save-bar')).not.toBeInTheDocument());
		expect(submit).not.toHaveBeenCalled();
	});

	it('submits the draft, blocks the buttons while it saves, and hides the bar after the saved limit arrives', async () => {
		let resolveSubmit = () => {};
		const submit = vi.fn(
			async () =>
				await new Promise<void>((resolve) => {
					resolveSubmit = resolve;
				}),
		);
		const { getByRole, queryByTestId, rerender } = render({ submit });

		await userEvent.click(getByRole('radio', { name: 'Weekly' }));
		await userEvent.click(getByRole('button', { name: 'Save limits' }));

		expect(submit).toHaveBeenCalledExactlyOnceWith({ periodUnit: 'week', maxExecutions: 70 });
		expect(getByRole('button', { name: /Save limits/ })).toBeDisabled();
		expect(getByRole('button', { name: 'Discard' })).toBeDisabled();
		expect(getByRole('radio', { name: 'Monthly' })).toBeDisabled();
		expect(getByRole('spinbutton', { name: 'Hard limit' })).toBeDisabled();

		resolveSubmit();
		await waitFor(() => expect(getByRole('button', { name: 'Save limits' })).toBeEnabled());
		expect(queryByTestId('settings-save-bar')).toBeInTheDocument();

		await rerender({ value: { periodUnit: 'week', maxExecutions: 70 } });

		await waitFor(() => expect(queryByTestId('settings-save-bar')).not.toBeInTheDocument());
		expect(getByRole('radio', { name: 'Weekly' })).toBeChecked();
	});

	it.each([
		[
			'no limit, after a period change',
			{ periodUnit: 'month', maxExecutions: null },
			'Weekly',
			'2500',
			{ periodUnit: 'week', maxExecutions: 2500 },
		],
		[
			'a saved limit, after a period change, with a digit group',
			monthlyLimit,
			'Weekly',
			'1 000',
			{ periodUnit: 'week', maxExecutions: 1000 },
		],
	] as const)(
		'shows the save bar while the user types and saves what the field commits on Cmd+S, from %s',
		async (_case, value, period, typed, saved) => {
			const { getByRole, getByText, submit } = render({ value });

			await userEvent.click(getByRole('radio', { name: period }));
			const hardLimit = getByRole('spinbutton', { name: 'Hard limit' });
			await userEvent.clear(hardLimit);
			await userEvent.type(hardLimit, typed);
			expect(getByText('Unsaved changes')).toBeInTheDocument();

			await userEvent.keyboard('{Meta>}s{/Meta}');

			expect(submit).toHaveBeenCalledExactlyOnceWith(saved);
			expect(hardLimit).toHaveFocus();
		},
	);

	describe('hard limit input', () => {
		const MINIMUM = 'Adjusted to the minimum.';
		const MAXIMUM = 'Adjusted to the maximum.';
		const ROUNDED = 'Rounded down to a whole number.';
		const WHOLE_NUMBERS = 'Limits must be whole numbers.';

		async function enterLimit(text: string, { paste = false } = {}) {
			const view = render();
			const input = view.getByRole('spinbutton', { name: 'Hard limit' });
			await userEvent.clear(input);
			if (paste) await userEvent.paste(text);
			else await userEvent.keyboard(text);
			return { ...view, input };
		}

		it.each([
			{ entry: 'type', text: '250', field: '250', note: undefined },
			{ entry: 'type', text: '0', field: '1', note: MINIMUM },
			{ entry: 'type', text: '05', field: '15', note: undefined },
			{ entry: 'type', text: '-', field: '-', note: undefined },
			{ entry: 'type', text: '-5', field: '1', note: MINIMUM },
			{ entry: 'type', text: '-16', field: '16', note: undefined },
			{ entry: 'type', text: '0.5', field: '1', note: ROUNDED },
			{ entry: 'type', text: '12.', field: '12.', note: undefined },
			{ entry: 'type', text: '12.0', field: '12', note: WHOLE_NUMBERS },
			{ entry: 'type', text: '12.05', field: '12', note: ROUNDED },
			{ entry: 'type', text: '12.9999999999999999', field: '12', note: ROUNDED },
			{ entry: 'type', text: '12.9{Backspace}', field: '1', note: undefined },
			{ entry: 'type', text: '12.9{ArrowLeft}2', field: '122', note: undefined },
			{ entry: 'type', text: '2147483648', field: '2,147,483,647', note: MAXIMUM },
			{ entry: 'type', text: '21474836480', field: '2,147,483,647', note: MAXIMUM },
			{ entry: 'type', text: '2147483648{Backspace}', field: '2,147,483,64', note: undefined },
			{ entry: 'paste', text: '30,000,000,000,000', field: '2,147,483,647', note: MAXIMUM },
			{ entry: 'paste', text: '1,234.89', field: '1,234', note: ROUNDED },
			{ entry: 'paste', text: '007', field: '7', note: undefined },
		])(
			'shows $field and note "$note" after the $entry $text',
			async ({ entry, text, field, note }) => {
				const { input, submit } = await enterLimit(text, { paste: entry === 'paste' });

				expect(input).toHaveValue(field);
				if (note) expect(input).toHaveAccessibleDescription(note);
				else expect(input).not.toHaveAccessibleDescription();
				expect(input).toHaveFocus();
				expect(submit).not.toHaveBeenCalled();
			},
		);

		it('keeps the note on blur and clears it on discard', async () => {
			const { input, getByRole, submit } = await enterLimit('0');

			await userEvent.tab();
			expect(input).toHaveValue('1');
			expect(input).toHaveAccessibleDescription(MINIMUM);
			expect(input).not.toHaveAttribute('aria-invalid');

			await userEvent.click(getByRole('button', { name: 'Discard' }));
			expect(input).toHaveValue('300');
			expect(input).not.toHaveAccessibleDescription();
			expect(submit).not.toHaveBeenCalled();
		});

		it('clears the note when the period changes', async () => {
			const { input, getByRole } = await enterLimit('0');

			await userEvent.click(getByRole('radio', { name: 'Weekly' }));

			expect(input).not.toHaveAccessibleDescription();
		});

		it('shows the note again when a new entry reaches the same maximum', async () => {
			const { input } = await enterLimit('30000000000000', { paste: true });

			await userEvent.clear(input);
			await userEvent.keyboard('2000000000');
			expect(input).not.toHaveAccessibleDescription();
			await userEvent.keyboard('0');

			expect(input).toHaveValue('2,147,483,647');
			expect(input).toHaveAccessibleDescription(MAXIMUM);
		});

		it.each(['click', 'shortcut'])(
			'saves an adjusted value only on an explicit %s',
			async (action) => {
				const { input, getByRole, submit, rerender } = await enterLimit('30,000,000,000,000', {
					paste: true,
				});
				expect(getByRole('region', { name: 'Review the limit' })).toBeVisible();
				expect(submit).not.toHaveBeenCalled();

				if (action === 'click') await userEvent.click(getByRole('button', { name: 'Save limits' }));
				else await userEvent.keyboard('{Meta>}s{/Meta}');

				const value = { periodUnit: 'month', maxExecutions: 2_147_483_647 };
				expect(submit).toHaveBeenCalledExactlyOnceWith(value);
				await rerender({ value });
				expect(input).not.toHaveAccessibleDescription();
			},
		);

		it('keeps the note after Enter and saves only on an explicit save', async () => {
			const { input, getByRole, submit } = await enterLimit('1.5{Enter}');

			expect(input).toHaveValue('1');
			expect(input).toHaveAccessibleDescription(ROUNDED);
			expect(submit).not.toHaveBeenCalled();

			await userEvent.click(getByRole('button', { name: 'Save limits' }));
			expect(submit).toHaveBeenCalledExactlyOnceWith({ ...monthlyLimit, maxExecutions: 1 });
		});

		it.each(['Save limits', 'Discard'])(
			'shows the save bar when the adjustment gives back the saved limit, and %s closes it',
			async (button) => {
				const { input, getByRole, queryByTestId, submit } = await enterLimit('300.9');
				expect(input).toHaveValue('300');
				expect(input).toHaveAccessibleDescription(ROUNDED);
				expect(getByRole('region', { name: 'Review the limit' })).toBeVisible();

				await userEvent.click(getByRole('button', { name: button }));

				expect(input).toHaveValue('300');
				expect(input).not.toHaveAccessibleDescription();
				await waitFor(() => expect(queryByTestId('settings-save-bar')).not.toBeInTheDocument());
				expect(submit).not.toHaveBeenCalled();
			},
		);

		it('does not save incomplete input as no limit, even after a period change', async () => {
			const { input, getByRole, submit } = await enterLimit('-');

			await userEvent.click(getByRole('radio', { name: 'Weekly' }));
			await userEvent.click(getByRole('button', { name: 'Save limits' }));
			expect(submit).not.toHaveBeenCalled();
			expect(input).toHaveFocus();
			expect(input).toHaveAttribute('aria-invalid', 'true');
			expect(input).toHaveAccessibleDescription('Enter a whole number of 1 or more');
			expect(input).not.toHaveAttribute('placeholder', 'No limit');

			await userEvent.type(input, '250');
			expect(input).not.toHaveAttribute('aria-invalid');
			await userEvent.click(getByRole('button', { name: 'Save limits' }));
			expect(submit).toHaveBeenCalledExactlyOnceWith({ periodUnit: 'week', maxExecutions: 250 });
		});
	});

	it('clears the adjustment when the user removes a limit during an edit', async () => {
		const { getByRole, queryByTestId } = render({
			value: { ...monthlyLimit, maxExecutions: null },
		});
		const input = getByRole('spinbutton', { name: 'Hard limit' });
		await userEvent.type(input, '0');
		await userEvent.click(getByRole('button', { name: 'Remove limit' }));
		await userEvent.tab();
		expect(input).toHaveValue('');
		expect(input).not.toHaveAccessibleDescription();
		await waitFor(() => expect(queryByTestId('settings-save-bar')).not.toBeInTheDocument());
	});

	it('converts from the saved limit after a save', async () => {
		const { getByRole, rerender } = render({ value: { periodUnit: 'month', maxExecutions: 1 } });

		await userEvent.click(getByRole('radio', { name: 'Daily' }));
		await userEvent.click(getByRole('button', { name: 'Save limits' }));
		await rerender({ value: { periodUnit: 'day', maxExecutions: 1 } });
		await userEvent.click(getByRole('radio', { name: 'Monthly' }));

		expect(getByRole('spinbutton', { name: 'Hard limit' })).toHaveValue('30');
	});

	it('keeps the draft and the save bar when the save fails', async () => {
		const submit = vi.fn().mockRejectedValue(new Error('Request failed'));
		const { getByRole, getByText } = render({ submit });

		await userEvent.click(getByRole('radio', { name: 'Weekly' }));
		await userEvent.click(getByRole('button', { name: 'Save limits' }));

		await waitFor(() => expect(getByRole('button', { name: 'Save limits' })).toBeEnabled());
		expect(getByText('Unsaved changes')).toBeInTheDocument();
		expect(getByRole('radio', { name: 'Weekly' })).toBeChecked();
	});

	it('shows a new saved limit when the draft has no unsaved change', async () => {
		const { getByRole, queryByTestId, rerender } = render();

		await rerender({ value: { periodUnit: 'day', maxExecutions: 5 } });

		expect(getByRole('radio', { name: 'Daily' })).toBeChecked();
		expect(getByRole('spinbutton', { name: 'Hard limit' })).toHaveValue('5');
		expect(queryByTestId('settings-save-bar')).not.toBeInTheDocument();
	});

	it('keeps an unsaved change when a new saved limit arrives', async () => {
		const { getByRole, getByText, rerender } = render();

		await userEvent.click(getByRole('radio', { name: 'Weekly' }));
		await rerender({ value: { periodUnit: 'day', maxExecutions: 5 } });

		expect(getByRole('radio', { name: 'Weekly' })).toBeChecked();
		expect(getByRole('spinbutton', { name: 'Hard limit' })).toHaveValue('70');
		expect(getByText('Unsaved changes')).toBeInTheDocument();
	});

	it('does not let the user change the limit when disabled', async () => {
		const { getByRole, queryByTestId } = render({ disabled: true });

		expect(getByRole('spinbutton', { name: 'Hard limit' })).toBeDisabled();
		expect(getByRole('radio', { name: 'Weekly' })).toBeDisabled();

		await userEvent.click(getByRole('radio', { name: 'Weekly' }));

		expect(getByRole('radio', { name: 'Monthly' })).toBeChecked();
		expect(queryByTestId('settings-save-bar')).not.toBeInTheDocument();
	});

	it('renders the fields slot in place of the default fields', async () => {
		const { getByRole, getByText, queryByRole, submit } = render(
			{ errors: { maxExecutions: 'Too high' } },
			{
				fields: ({
					draft,
					update,
					errors,
				}: {
					draft: LimitDraft;
					update: (patch: Partial<LimitDraft>) => void;
					errors: Partial<Record<keyof LimitDraft, string>>;
				}) =>
					h('button', { type: 'button', onClick: () => update({ maxExecutions: 7 }) }, [
						`Limit ${draft.maxExecutions}: ${errors.maxExecutions}`,
					]),
			},
		);

		expect(queryByRole('radiogroup', { name: 'Period' })).not.toBeInTheDocument();

		await userEvent.click(getByRole('button', { name: 'Limit 300: Too high' }));
		expect(getByText('Limit 7: Too high')).toBeInTheDocument();

		await userEvent.click(getByRole('button', { name: 'Save limits' }));
		expect(submit).toHaveBeenCalledExactlyOnceWith({ periodUnit: 'month', maxExecutions: 7 });
	});
});
