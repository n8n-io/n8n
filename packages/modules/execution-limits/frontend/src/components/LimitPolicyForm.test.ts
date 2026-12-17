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
