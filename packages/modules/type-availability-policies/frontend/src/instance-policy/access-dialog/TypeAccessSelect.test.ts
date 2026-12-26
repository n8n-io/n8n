import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { waitFor, within } from '@testing-library/vue';

import TypeAccessSelect from './TypeAccessSelect.vue';
import {
	INSTANCE_ACCESS_OPTIONS,
	OPT_IN_ACCESS_OPTIONS,
	PROJECT_ACCESS_OPTIONS,
} from '../../policy-access/accessOptions';

const render = createComponentRenderer(TypeAccessSelect);
const renderSelect = ({ props }: { props: Record<string, unknown> }) =>
	render({ props: { options: INSTANCE_ACCESS_OPTIONS, ...props } });

const optionText = (option: Element) => option.textContent?.replace(/\s+/g, ' ').trim();

async function openMenu(view: ReturnType<typeof renderSelect>) {
	await userEvent.click(view.getByRole('combobox', { name: 'Access of Notion' }));
	return await waitFor(() => {
		const listbox = document.querySelector('[role="listbox"]');
		if (!(listbox instanceof HTMLElement)) throw new Error('Menu did not open');
		return listbox;
	});
}

describe('TypeAccessSelect', () => {
	it('offers the three instance options, each with its help line', async () => {
		const view = renderSelect({ props: { modelValue: 'allow', label: 'Notion' } });

		const listbox = await openMenu(view);
		expect(within(listbox).getAllByRole('option').map(optionText)).toEqual([
			'Allowed Projects can restrict it',
			'Projects decide Restricted until a project allows it',
			"Restricted Projects can't allow it",
		]);
	});

	it.each([
		['a project', PROJECT_ACCESS_OPTIONS, ['Allowed', 'Restricted']],
		[
			'a type that the instance leaves to the project',
			OPT_IN_ACCESS_OPTIONS,
			['Allowed', 'Restricted by default'],
		],
	])('offers only the options of %s', async (_, options, expected) => {
		const view = renderSelect({
			props: { modelValue: 'deny', options, label: 'Notion' },
		});

		const listbox = await openMenu(view);
		expect(within(listbox).getAllByRole('option').map(optionText)).toEqual(expected);
	});

	it('is disabled until the access of the type loads', () => {
		const { getByRole } = renderSelect({ props: { modelValue: undefined, label: 'Notion' } });

		expect(getByRole('combobox', { name: 'Access of Notion' })).toBeDisabled();
	});

	it('is disabled when the caller disables it', () => {
		const { getByRole } = renderSelect({
			props: { modelValue: 'delegate', label: 'Notion', disabled: true },
		});

		expect(getByRole('combobox', { name: 'Access of Notion' })).toBeDisabled();
	});

	it('shows a spinner and stays enabled while it loads', () => {
		const { getByRole, getByTestId } = renderSelect({
			props: { modelValue: 'allow', label: 'Notion', loading: true },
		});

		expect(getByTestId('type-access-select-loading')).toBeInTheDocument();
		expect(getByRole('combobox', { name: 'Access of Notion' })).toBeEnabled();
	});

	it('emits a new access, and nothing for the current one', async () => {
		const view = renderSelect({
			props: { modelValue: 'allow', label: 'Notion' },
		});

		const current = await openMenu(view);
		await userEvent.click(
			within(current).getByRole('option', { name: 'Allowed Projects can restrict it' }),
		);
		expect(view.emitted('update:modelValue')).toBeUndefined();

		const next = await openMenu(view);
		await userEvent.click(
			within(next).getByRole('option', { name: "Restricted Projects can't allow it" }),
		);
		expect(view.emitted('update:modelValue')).toEqual([['deny']]);
	});

	it.each([
		['allow', 'check'],
		['deny', 'lock'],
		['delegate', 'lock-unlocked'],
	] as const)('shows the %s access with the %s icon', (access, icon) => {
		const { getByRole } = renderSelect({ props: { modelValue: access, label: 'Notion' } });

		expect(
			getByRole('combobox', { name: 'Access of Notion' }).querySelector(`[data-icon="${icon}"]`),
		).toBeInTheDocument();
	});
});
