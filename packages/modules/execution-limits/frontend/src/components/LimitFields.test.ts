import { EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import LimitFields, { type LimitDraft } from './LimitFields.vue';

const renderFields = createComponentRenderer(LimitFields);

const monthlyLimit: LimitDraft = { periodUnit: 'month', maxExecutions: 100 };

function render(props: Partial<InstanceType<typeof LimitFields>['$props']> = {}) {
	return renderFields({ props: { modelValue: monthlyLimit, ...props } });
}

describe('LimitFields', () => {
	it.each([
		[
			'rounds a monthly limit to a weekly limit',
			{ periodUnit: 'month', maxExecutions: 20000 },
			'Weekly',
			{ periodUnit: 'week', maxExecutions: 4667 },
		],
		[
			'rounds a monthly limit to a daily limit',
			{ periodUnit: 'month', maxExecutions: 20000 },
			'Daily',
			{ periodUnit: 'day', maxExecutions: 667 },
		],
		[
			'scales a daily limit up to a monthly limit',
			{ periodUnit: 'day', maxExecutions: 100 },
			'Monthly',
			{ periodUnit: 'month', maxExecutions: 3000 },
		],
		[
			'keeps no limit',
			{ periodUnit: 'month', maxExecutions: null },
			'Daily',
			{ periodUnit: 'day', maxExecutions: null },
		],
		[
			'keeps a converted limit at the minimum of 1',
			{ periodUnit: 'month', maxExecutions: 1 },
			'Daily',
			{ periodUnit: 'day', maxExecutions: 1 },
		],
		[
			'does not convert a limit that is not valid',
			{ periodUnit: 'month', maxExecutions: 0 },
			'Daily',
			{ periodUnit: 'day', maxExecutions: 0 },
		],
		[
			'keeps a converted limit at the ceiling',
			{ periodUnit: 'day', maxExecutions: EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING },
			'Weekly',
			{ periodUnit: 'week', maxExecutions: EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING },
		],
	] satisfies Array<[string, LimitDraft, string, LimitDraft]>)(
		'%s when the period changes',
		async (_case, modelValue, period, expected) => {
			const { getByRole, emitted } = render({ modelValue });

			await userEvent.click(getByRole('radio', { name: period }));

			expect(emitted('update:modelValue')).toEqual([[expected]]);
		},
	);

	it.each([
		['day', 'per day'],
		['week', 'per week'],
		['month', 'per month'],
	] as const)('shows the suffix of the %s period', (periodUnit, suffix) => {
		const { getByText } = render({ modelValue: { periodUnit, maxExecutions: 100 } });

		expect(getByText(suffix)).toBeInTheDocument();
	});

	it.each([
		['an empty input as no limit', '', null],
		['the maximum for an input above it', '3000000000', EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING],
		['the minimum for zero', '0', 1],
		['the minimum for a negative number', '-5', 1],
		['the next lower integer for a fraction', '12.9', 12],
		['the minimum for a fraction below one', '0.5', 1],
	])('emits %s with the same period', async (_case, typed, expected) => {
		const { getByRole, emitted } = render();
		const input = getByRole('spinbutton', { name: 'Hard limit' });

		await userEvent.clear(input);
		if (typed) await userEvent.type(input, typed);
		await userEvent.tab();

		expect(emitted<[LimitDraft]>('update:modelValue').at(-1)).toEqual([
			{ periodUnit: 'month', maxExecutions: expected },
		]);
	});

	it('emits no limit when the user clicks the remove button', async () => {
		const { getByRole, emitted } = render();

		await userEvent.click(getByRole('button', { name: 'Remove limit' }));

		expect(emitted('update:modelValue')).toEqual([[{ periodUnit: 'month', maxExecutions: null }]]);
	});

	it('marks a pending edit while the user types, and commits it on blur', async () => {
		const { getByRole, emitted } = render();
		const input = getByRole('spinbutton', { name: 'Hard limit' });

		await userEvent.clear(input);
		await userEvent.type(input, '250');

		expect(emitted('update:pendingEdit')?.at(-1)).toEqual([true]);
		expect(emitted('update:modelValue')).toBeUndefined();

		await userEvent.tab();

		expect(emitted('update:pendingEdit')?.at(-1)).toEqual([false]);
	});

	it('clears a typed limit and keeps the focus when the user removes it', async () => {
		const { getByRole, emitted } = render({
			modelValue: { periodUnit: 'month', maxExecutions: null },
		});

		await userEvent.type(getByRole('spinbutton', { name: 'Hard limit' }), '250');
		await userEvent.click(getByRole('button', { name: 'Remove limit' }));

		const input = getByRole('spinbutton', { name: 'Hard limit' });
		expect(input).toHaveValue('');
		expect(input).toHaveFocus();
		expect(emitted('update:pendingEdit')?.at(-1)).toEqual([false]);
	});

	it('shows an empty input with the no limit placeholder, and the suffix only on focus, for no limit', async () => {
		const { getByRole, queryByRole, queryByText } = render({
			modelValue: { periodUnit: 'month', maxExecutions: null },
		});

		const input = getByRole('spinbutton', { name: 'Hard limit' });
		expect(input).toHaveValue('');
		expect(input).toHaveAttribute('placeholder', 'No limit');
		expect(queryByRole('button', { name: 'Remove limit' })).not.toBeInTheDocument();
		expect(queryByText('per month')).not.toBeInTheDocument();

		await userEvent.click(input);

		expect(queryByText('per month')).toBeInTheDocument();
	});

	it('shows each error under its field', () => {
		const { getByRole } = render({
			errors: { periodUnit: 'Bad period', maxExecutions: 'Too high' },
		});

		const input = getByRole('spinbutton', { name: 'Hard limit' });
		expect(input).toHaveAccessibleDescription('Too high');
		expect(input).toHaveAttribute('aria-invalid', 'true');
		const period = getByRole('radiogroup', { name: 'Period' });
		expect(period).toHaveAccessibleDescription('Bad period');
		expect(period).toHaveAttribute('aria-invalid', 'true');
	});

	it('does not let the user change the fields when disabled', async () => {
		const { getByRole, queryByRole, emitted } = render({ disabled: true });

		expect(getByRole('spinbutton', { name: 'Hard limit' })).toBeDisabled();
		expect(queryByRole('button', { name: 'Remove limit' })).not.toBeInTheDocument();

		await userEvent.click(getByRole('radio', { name: 'Weekly' }));

		expect(getByRole('radio', { name: 'Weekly' })).toBeDisabled();
		expect(emitted('update:modelValue')).toBeUndefined();
	});
});
