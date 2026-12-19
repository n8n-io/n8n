import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { fireEvent } from '@testing-library/vue';
import { describe, expect, it, vi } from 'vitest';

import TypeAccessSelect from './TypeAccessSelect.vue';
import {
	INSTANCE_ACCESS_OPTIONS,
	OPT_IN_ACCESS_OPTIONS,
	PROJECT_ACCESS_OPTIONS,
} from '../../policy-access/accessOptions';

// The menu does not open in jsdom, so a native select stands in for it.
// The stub draws #item-leading for the selected value, as N8nSelect2 does on the trigger.
vi.mock('@n8n/design-system', async (importOriginal) => ({
	...(await importOriginal<object>()),
	N8nSelect2: {
		name: 'N8nSelect2',
		inheritAttrs: false,
		props: ['modelValue', 'disabled', 'items', 'size'],
		emits: ['update:modelValue'],
		computed: {
			selectedItem(this: { items?: unknown[]; modelValue?: string | number }) {
				const items = this.items;
				if (!items) return undefined;
				return items.find((item) => {
					if (typeof item !== 'object' || item === null || !('value' in item)) return false;
					const { value } = item;
					return (
						(typeof value === 'string' || typeof value === 'number') && value === this.modelValue
					);
				});
			},
		},
		template: [
			'<div>',
			'<slot v-if="selectedItem" name="item-leading" :item="selectedItem" :ui="{}" />',
			'<slot />',
			'<select v-bind="$attrs" :value="modelValue ?? \'\'" :disabled="disabled" @change="$emit(\'update:modelValue\', $event.target.value)">',
			'<option v-for="item in items" :key="item.value" :value="item.value" :label="item.label">',
			'<slot name="item-label" :item="item">{{ item.label }}</slot>',
			'</option>',
			'</select>',
			'</div>',
		].join(''),
	},
}));

const render = createComponentRenderer(TypeAccessSelect);
const renderSelect = ({ props }: { props: Record<string, unknown> }) =>
	render({ props: { options: INSTANCE_ACCESS_OPTIONS, ...props } });

const labels = (options: HTMLElement[]) => options.map((option) => option.getAttribute('label'));

describe('TypeAccessSelect', () => {
	it('offers the three instance options, each with its help line', () => {
		const { getAllByRole } = renderSelect({ props: { modelValue: 'allow', label: 'Notion' } });

		const options = getAllByRole('option');
		expect(labels(options)).toEqual(['Allowed', 'Projects decide', 'Restricted']);
		expect(options.map((option) => option.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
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
	])('offers only the options of %s', (_, options, expected) => {
		const { getAllByRole } = renderSelect({
			props: { modelValue: 'deny', options, label: 'Notion' },
		});

		expect(labels(getAllByRole('option'))).toEqual(expected);
	});

	it('is disabled until the access of the type loads', () => {
		const { getByTestId } = renderSelect({ props: { modelValue: undefined, label: 'Notion' } });

		expect(getByTestId('type-access-select')).toBeDisabled();
		expect(getByTestId('type-access-select')).not.toHaveClass('disabled');
	});

	it('is disabled and greyed out when the caller disables it', () => {
		const { getByTestId } = renderSelect({
			props: { modelValue: 'delegate', label: 'Notion', disabled: true },
		});

		expect(getByTestId('type-access-select')).toBeDisabled();
		expect(getByTestId('type-access-select')).toHaveClass('disabled');
	});

	it('shows a spinner and stays enabled while it loads', () => {
		const { getByTestId } = renderSelect({
			props: { modelValue: 'allow', label: 'Notion', loading: true },
		});

		expect(getByTestId('type-access-select-loading')).toBeInTheDocument();
		expect(getByTestId('type-access-select')).toBeEnabled();
	});

	it('emits a new access, and nothing for the current one', async () => {
		const { getByTestId, emitted } = renderSelect({
			props: { modelValue: 'allow', label: 'Notion' },
		});

		await fireEvent.update(getByTestId('type-access-select'), 'allow');
		await fireEvent.update(getByTestId('type-access-select'), 'deny');

		expect(emitted('update:modelValue')).toEqual([['deny']]);
	});

	it.each([
		['allow', 'check'],
		['deny', 'lock'],
		['delegate', 'lock-unlocked'],
	] as const)('shows the %s access with the %s icon', (access, icon) => {
		const { getByTestId } = renderSelect({ props: { modelValue: access, label: 'Notion' } });

		expect(getByTestId('type-access-select-icon')).toHaveAttribute('data-icon', icon);
	});
});
