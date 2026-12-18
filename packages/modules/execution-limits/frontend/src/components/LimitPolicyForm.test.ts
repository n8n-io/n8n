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

	it.each([
		['30000000000000', '2,147,483,647', 'Adjusted to the maximum.'],
		['-500', '1', 'Adjusted to the minimum.'],
		['0', '1', 'Adjusted to the minimum.'],
		['0.5', '1', 'Adjusted to the minimum.'],
		['1.5', '1', 'Rounded down to a whole number.'],
		['12.99', '12', 'Rounded down to a whole number.'],
		['12.9999999999999999', '12', 'Rounded down to a whole number.'],
		['12.0', '12', 'Limits must be whole numbers.'],
	])(
		'adjusts %s while typing, keeps the explanation on blur and clears it on discard',
		async (typed, shown, note) => {
			const { getByRole, submit } = render();
			const input = getByRole('spinbutton', { name: 'Hard limit' });
			await userEvent.clear(input);
			await userEvent.type(input, typed);
			expect(input).toHaveFocus();
			expect(input).toHaveValue(shown);
			expect(input).toHaveAccessibleDescription(note);
			await userEvent.tab();

			expect(input).toHaveValue(shown);
			expect(input).toHaveAccessibleDescription(note);
			expect(input).not.toHaveAttribute('aria-invalid');
			await userEvent.click(getByRole('button', { name: 'Discard' }));
			expect(input).toHaveValue('300');
			expect(input).not.toHaveAccessibleDescription();
			expect(submit).not.toHaveBeenCalled();
		},
	);

	it('adjusts on the first excess digit and lets the user edit the result', async () => {
		const { getByRole, submit } = render();
		const input = getByRole('spinbutton', { name: 'Hard limit' });
		await userEvent.clear(input);
		await userEvent.type(input, '300000000');
		expect(input).toHaveValue('300000000');
		expect(input).not.toHaveAccessibleDescription();
		await userEvent.keyboard('0');
		expect(input).toHaveValue('2,147,483,647');
		expect(input).toHaveAccessibleDescription('Adjusted to the maximum.');
		await userEvent.keyboard('00');
		expect(input).toHaveValue('2,147,483,647');
		expect(input).toHaveAccessibleDescription('Adjusted to the maximum.');
		await userEvent.keyboard('{Backspace}');
		expect(input).not.toHaveAccessibleDescription();
		await userEvent.tab();
		expect(input).toHaveValue('214,748,364');
		expect(submit).not.toHaveBeenCalled();
	});

	it('keeps the note and input in sync when a replacement reaches the same maximum', async () => {
		const { getByRole } = render();
		const input = getByRole('spinbutton', { name: 'Hard limit' });
		await userEvent.clear(input);
		await userEvent.paste('30000000000000');
		expect(input).toHaveValue('2,147,483,647');

		await userEvent.clear(input);
		await userEvent.type(input, '2000000000');
		expect(input).not.toHaveAccessibleDescription();
		await userEvent.keyboard('0');
		expect(input).toHaveValue('2,147,483,647');
		expect(input).toHaveAccessibleDescription('Adjusted to the maximum.');
	});

	it.each(['click', 'shortcut'])(
		'adjusts a paste immediately and saves only on explicit %s',
		async (action) => {
			const { getByRole, submit, rerender } = render();
			const input = getByRole('spinbutton', { name: 'Hard limit' });
			await userEvent.clear(input);
			await userEvent.paste('30,000,000,000,000');
			const save = async () => {
				if (action === 'click') await userEvent.click(getByRole('button', { name: 'Save limits' }));
				else await userEvent.keyboard('{Meta>}s{/Meta}');
			};

			expect(input).toHaveFocus();
			expect(submit).not.toHaveBeenCalled();
			expect(input).toHaveValue('2,147,483,647');
			expect(input).toHaveAccessibleDescription('Adjusted to the maximum.');
			expect(getByRole('region', { name: 'Review the limit' })).toBeVisible();

			await save();
			const value = { periodUnit: 'month', maxExecutions: 2_147_483_647 };
			expect(submit).toHaveBeenCalledExactlyOnceWith(value);
			await rerender({ value });
			expect(input).not.toHaveAccessibleDescription();
		},
	);

	it('replaces the minus sign on every negative entry, even when the limit is already 1', async () => {
		const { getByRole, submit } = render({ value: { ...monthlyLimit, maxExecutions: 1 } });
		const input = getByRole('spinbutton', { name: 'Hard limit' });
		for (const digit of ['1', '6', '7']) {
			await userEvent.clear(input);
			await userEvent.type(input, '-');
			expect(input).toHaveValue('-');
			expect(input).not.toHaveAccessibleDescription();
			await userEvent.keyboard(digit);
			expect(input).toHaveFocus();
			expect(input).toHaveValue('1');
			expect(input).toHaveAccessibleDescription('Adjusted to the minimum.');
		}
		expect(submit).not.toHaveBeenCalled();
	});

	it('waits for the first fractional digit, then keeps further digits out of the whole part', async () => {
		const { getByRole, submit } = render();
		const input = getByRole('spinbutton', { name: 'Hard limit' });
		await userEvent.clear(input);
		await userEvent.type(input, '12.');
		expect(input).toHaveValue('12.');
		expect(input).not.toHaveAccessibleDescription();
		await userEvent.keyboard('9');
		expect(input).toHaveValue('12');
		expect(input).toHaveAccessibleDescription('Rounded down to a whole number.');
		await userEvent.keyboard('99');
		expect(input).toHaveFocus();
		expect(input).toHaveValue('12');
		expect(submit).not.toHaveBeenCalled();
		await userEvent.click(getByRole('button', { name: 'Save limits' }));
		expect(submit).toHaveBeenCalledExactlyOnceWith({ ...monthlyLimit, maxExecutions: 12 });
	});

	it('rounds a pasted decimal immediately and lets the user edit the corrected value', async () => {
		const { getByRole, submit } = render();
		const input = getByRole('spinbutton', { name: 'Hard limit' });
		await userEvent.clear(input);
		await userEvent.paste('1,234.89');
		expect(input).toHaveValue('1,234');
		expect(input).toHaveAccessibleDescription('Rounded down to a whole number.');
		await userEvent.keyboard('{Backspace}');
		expect(input).not.toHaveAccessibleDescription();
		await userEvent.tab();
		expect(input).toHaveValue('123');
		expect(submit).not.toHaveBeenCalled();
	});

	it('allows one explicit save after the user reviews an adjustment on Enter', async () => {
		const { getByRole, submit } = render();
		const input = getByRole('spinbutton', { name: 'Hard limit' });
		await userEvent.clear(input);
		await userEvent.type(input, '1.5{Enter}');
		expect(input).toHaveValue('1');
		expect(input).toHaveAccessibleDescription(/Rounded down/);
		expect(submit).not.toHaveBeenCalled();
		await userEvent.click(getByRole('button', { name: 'Save limits' }));
		expect(submit).toHaveBeenCalledExactlyOnceWith({ ...monthlyLimit, maxExecutions: 1 });
	});

	it('explains an adjustment back to the saved value without offering to save it', async () => {
		const { getByRole, queryByTestId, submit } = render();
		const input = getByRole('spinbutton', { name: 'Hard limit' });
		await userEvent.clear(input);
		await userEvent.type(input, '300.9');

		expect(input).toHaveValue('300');
		expect(input).toHaveAccessibleDescription(/Rounded down/);
		await waitFor(() => expect(queryByTestId('settings-save-bar')).not.toBeInTheDocument());
		expect(submit).not.toHaveBeenCalled();

		await userEvent.clear(input);
		expect(input).not.toHaveAccessibleDescription();
		await userEvent.click(getByRole('button', { name: 'Save limits' }));
		expect(submit).toHaveBeenCalledExactlyOnceWith({ ...monthlyLimit, maxExecutions: null });
	});

	it('does not save incomplete input as no limit, even after a period change', async () => {
		const { getByRole, submit } = render();
		const input = getByRole('spinbutton', { name: 'Hard limit' });
		await userEvent.clear(input);
		await userEvent.type(input, '-');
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
