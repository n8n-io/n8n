import userEvent from '@testing-library/user-event';
import { render, waitFor, within } from '@testing-library/vue';
import { h, ref, type Component } from 'vue';

import { expectFormFieldControl } from '../../../__tests__/formField';

import type { SelectItem, SelectSizes, SelectVariants } from './Select.types';
import Select from './Select.vue';

const sizeCases: Array<[SelectSizes | undefined, string]> = [
	[undefined, 'small'],
	['mini', 'mini'],
	['small', 'small'],
	['medium', 'medium'],
	['large', 'large'],
	['xlarge', 'xlarge'],
];

const variantCases: Array<[SelectVariants | undefined, string | undefined]> = [
	[undefined, undefined],
	['default', undefined],
	['ghost', 'variantGhost'],
	['flush', 'variantFlush'],
];

async function getPopoverContainer(trigger: Element | null) {
	const popoverId = trigger?.getAttribute('aria-controls');
	if (!popoverId) {
		throw new Error('Popover id not found');
	}

	const popover = await waitFor(() => {
		const el = document.getElementById(popoverId);
		if (!el) throw new Error('Popover not found');
		return el;
	});

	expect(popover).toBeVisible();
	return { popover };
}

describe('v2/components/Select', () => {
	it.each([false, true])('should support FormField when clearable is %s', async (clearable) => {
		await expectFormFieldControl(Select as Component, {
			items: [{ value: 'team', label: 'Team' }],
			modelValue: 'team',
			clearable,
			required: true,
		});
	});

	describe('rendering', () => {
		it('should render with placeholder text', () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: 'Option 1', label: 'Option 1' },
						{ value: 'Option 2', label: 'Option 2' },
						{ value: 'Option 3', label: 'Option 3' },
					],
					placeholder: 'Choose an option',
				},
			});
			expect(wrapper.getByText('Choose an option')).toBeInTheDocument();
		});

		it('should render with icon prop', () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: 'Option 1', label: 'Option 1' },
						{ value: 'Option 2', label: 'Option 2' },
						{ value: 'Option 3', label: 'Option 3' },
					],
					icon: { type: 'icon', value: 'search' },
				},
			});
			expect(wrapper.container.querySelector('[data-icon="search"]')).toBeInTheDocument();
		});

		it('should render a fallback emoji on the trigger when nothing is selected', () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: 'Option 1', label: 'Option 1' },
						{ value: 'Option 2', label: 'Option 2' },
						{ value: 'Option 3', label: 'Option 3' },
					],
					icon: { type: 'emoji', value: '🚀' },
				},
			});
			expect(wrapper.getByTestId('select-trigger')).toHaveTextContent('🚀');
		});

		it('should render disabled state', () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: 'Option 1', label: 'Option 1' },
						{ value: 'Option 2', label: 'Option 2' },
						{ value: 'Option 3', label: 'Option 3' },
					],
					disabled: true,
				},
			});
			const trigger = wrapper.getByTestId('select-trigger');
			expect(trigger).toHaveAttribute('data-disabled');
			expect(trigger).not.toHaveAttribute('tabindex');
		});

		it('should not focus the trigger when clicked while disabled', async () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: 'Option 1', label: 'Option 1' },
						{ value: 'Option 2', label: 'Option 2' },
					],
					disabled: true,
				},
			});
			const trigger = wrapper.getByTestId('select-trigger');

			await userEvent.click(trigger);

			expect(trigger).not.toHaveFocus();
		});

		it('should not use placeholder as aria-label', () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: 'Option 1', label: 'Option 1' },
						{ value: 'Option 2', label: 'Option 2' },
					],
					placeholder: 'Choose an option',
					modelValue: 'Option 1',
				},
			});

			const trigger = wrapper.getByTestId('select-trigger');
			expect(trigger).not.toHaveAttribute('aria-label');
			expect(trigger).toHaveTextContent('Option 1');
		});

		it('should forward an explicit aria-label', () => {
			const wrapper = render(Select, {
				props: {
					items: [{ value: 'Option 1', label: 'Option 1' }],
					placeholder: 'Choose an option',
				},
				attrs: {
					'aria-label': 'Status',
				},
			});

			expect(wrapper.getByTestId('select-trigger')).toHaveAttribute('aria-label', 'Status');
		});

		it('should keep trigger attrs in sync after the first render', async () => {
			const describedBy = ref<string | undefined>();
			const invalid = ref<boolean | undefined>();
			const extraClass = ref<string | undefined>();

			const wrapper = render({
				setup() {
					return () =>
						h('div', [
							h(Select as Component, {
								items: [{ value: '1', label: 'Option 1' }],
								class: extraClass.value,
								'aria-describedby': describedBy.value,
								'aria-invalid': invalid.value,
							}),
							h(
								'button',
								{
									type: 'button',
									'data-test-id': 'start-validation',
									onClick: () => {
										describedBy.value = 'select-error';
										invalid.value = true;
										extraClass.value = 'is-invalid';
									},
								},
								'Invalidate',
							),
							h(
								'button',
								{
									type: 'button',
									'data-test-id': 'clear-validation',
									onClick: () => {
										describedBy.value = undefined;
										invalid.value = undefined;
										extraClass.value = undefined;
									},
								},
								'Validate',
							),
						]);
				},
			});
			const trigger = wrapper.getByTestId('select-trigger');

			expect(trigger).not.toHaveAttribute('aria-describedby');
			expect(trigger).not.toHaveAttribute('aria-invalid');
			expect(trigger).not.toHaveClass('is-invalid');

			await userEvent.click(wrapper.getByTestId('start-validation'));

			await waitFor(() => {
				expect(trigger).toHaveAttribute('aria-describedby', 'select-error');
				expect(trigger).toHaveAttribute('aria-invalid', 'true');
				expect(trigger).toHaveClass('is-invalid');
			});

			await userEvent.click(wrapper.getByTestId('clear-validation'));

			await waitFor(() => {
				expect(trigger).not.toHaveAttribute('aria-describedby');
				expect(trigger).not.toHaveAttribute('aria-invalid');
				expect(trigger).not.toHaveClass('is-invalid');
			});
		});
	});

	describe('sizes', () => {
		test.each(sizeCases)('size %s should apply %s class', (size, expected) => {
			const wrapper = render(Select, {
				props: {
					items: [{ value: 'Option 1', label: 'Option 1' }],
					size,
				},
			});
			const trigger = wrapper.getByTestId('select-trigger');
			expect(trigger.className).toContain(expected);
		});

		test.each([
			[undefined, '10px'],
			['mini', '10px'],
			['small', '10px'],
			['medium', '10px'],
			['large', '12px'],
			['xlarge', '12px'],
		] as const)('size %s uses a %s chevron', (size, width) => {
			const wrapper = render(Select, {
				props: {
					items: [{ value: 'Option 1', label: 'Option 1' }],
					size,
				},
			});
			const chevron = wrapper
				.getByTestId('select-trigger')
				.querySelector('[data-icon="chevron-down"]');
			expect(chevron).toHaveAttribute('width', width);
			expect(chevron).toHaveAttribute('height', width);
		});

		test.each([
			[undefined, '10px'],
			['mini', '10px'],
			['small', '10px'],
			['medium', '10px'],
			['large', '12px'],
			['xlarge', '12px'],
		] as const)('size %s uses a %s clear icon', (size, width) => {
			const wrapper = render(Select, {
				props: {
					items: [{ value: 'Option 1', label: 'Option 1' }],
					modelValue: 'Option 1',
					clearable: true,
					size,
				},
			});
			const clearIcon = wrapper
				.getByRole('button', { name: 'Clear selection' })
				.querySelector('[data-icon="x"]');
			expect(clearIcon).toHaveAttribute('width', width);
			expect(clearIcon).toHaveAttribute('height', width);
		});

		test.each([
			['mini', '12px'],
			['small', '12px'],
			['medium', '14px'],
			['large', '16px'],
			['xlarge', '20px'],
		] as const)('size %s uses a %s leading icon and emoji', async (size, width) => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: '1', label: 'Personal', icon: { type: 'icon' as const, value: 'user' } },
						{ value: '2', label: 'Team', icon: { type: 'emoji' as const, value: '🚀' } },
					],
					modelValue: '2',
					defaultOpen: true,
					size,
				},
			});

			const trigger = wrapper.getByTestId('select-trigger');
			expect(within(trigger).getByText('🚀')).toHaveStyle({
				width,
				height: width,
				fontSize: width,
			});

			const { popover } = await getPopoverContainer(trigger);
			expect(popover.querySelector('[data-icon="user"]')).toHaveAttribute('width', width);
			expect(within(popover).getByText('🚀')).toHaveStyle({
				width,
				height: width,
				fontSize: width,
			});
		});
	});

	describe('variants', () => {
		test.each(variantCases)('variant %s should apply %s class', (variant, expected) => {
			const wrapper = render(Select, {
				props: {
					items: [{ value: 'Option 1', label: 'Option 1' }],
					variant,
				},
			});
			const trigger = wrapper.getByTestId('select-trigger');
			if (expected) {
				expect(trigger.className).toContain(expected);
			} else {
				expect(trigger.className).not.toMatch(/variant(Ghost|Flush)/);
			}
		});
	});

	describe('alignment', () => {
		it.each(['start', 'center', 'end'] as const)(
			'should place the menu with align %s',
			async (align) => {
				const wrapper = render(Select, {
					props: {
						items: [{ value: '1', label: 'Option 1' }],
						align,
						defaultOpen: true,
					},
				});

				const { popover } = await getPopoverContainer(wrapper.getByTestId('select-trigger'));
				expect(popover).toHaveAttribute('data-align', align);
			},
		);

		it('should align the menu to the start of the trigger by default', async () => {
			const wrapper = render(Select, {
				props: {
					items: [{ value: '1', label: 'Option 1' }],
					defaultOpen: true,
				},
			});

			const { popover } = await getPopoverContainer(wrapper.getByTestId('select-trigger'));
			expect(popover).toHaveAttribute('data-align', 'start');
		});
	});

	describe('menu width', () => {
		const items = [{ value: '1', label: 'Option 1' }];

		it('should match the trigger width by default', async () => {
			const wrapper = render(Select, {
				props: {
					items,
					defaultOpen: true,
				},
			});

			const { popover } = await getPopoverContainer(wrapper.getByTestId('select-trigger'));

			expect(popover).toHaveAttribute('data-menu-width', 'trigger');
			expect(popover.className).not.toContain('menuWidthContent');
		});

		it('should size the menu to its content when menuWidth is content', async () => {
			const wrapper = render(Select, {
				props: {
					items,
					menuWidth: 'content',
					defaultOpen: true,
				},
			});

			const { popover } = await getPopoverContainer(wrapper.getByTestId('select-trigger'));

			expect(popover).toHaveAttribute('data-menu-width', 'content');
			expect(popover.className).toContain('menuWidthContent');
		});
	});

	describe('item overflow', () => {
		const items = [{ value: '1', label: 'A long option label' }];

		it('should truncate item labels by default', async () => {
			const wrapper = render(Select, {
				props: {
					items,
					defaultOpen: true,
				},
			});

			const { popover } = await getPopoverContainer(wrapper.getByTestId('select-trigger'));
			const label = within(popover).getByText('A long option label');

			expect(label).toHaveAttribute('data-overflow', 'truncate');
			expect(label.className).toContain('itemTextTruncate');
		});

		it('should wrap item labels when itemOverflow is wrap', async () => {
			const wrapper = render(Select, {
				props: {
					items,
					itemOverflow: 'wrap',
					defaultOpen: true,
				},
			});

			const { popover } = await getPopoverContainer(wrapper.getByTestId('select-trigger'));
			const label = within(popover).getByText('A long option label');

			expect(label).toHaveAttribute('data-overflow', 'wrap');
			expect(label.className).not.toContain('itemTextTruncate');
		});
	});

	describe('item types', () => {
		it('should render object items with value and label', async () => {
			const items = [
				{ value: '1', label: 'Option 1' },
				{ value: '2', label: 'Option 2' },
			];

			const wrapper = render(Select, {
				props: { items, defaultOpen: true },
			});

			const trigger = wrapper.getByTestId('select-trigger');

			const { popover } = await getPopoverContainer(trigger);
			expect(within(popover).getByText('Option 1')).toBeVisible();
			expect(within(popover).getByText('Option 2')).toBeVisible();
		});

		it('should render items with icons', async () => {
			const items = [
				{ value: '1', label: 'Option 1', icon: { type: 'icon' as const, value: 'check' } },
				{ value: '2', label: 'Option 2', icon: { type: 'icon' as const, value: 'users' } },
			];

			const wrapper = render(Select, {
				props: { items, defaultOpen: true },
			});

			const trigger = wrapper.getByTestId('select-trigger');

			const { popover } = await getPopoverContainer(trigger);
			expect(popover.querySelector('[data-icon="users"]')).toBeVisible();
			expect(popover.querySelector('[data-icon="check"]')).toBeVisible();
		});

		it('should render an emoji in the menu and the trigger', async () => {
			const items = [
				{ value: '1', label: 'Personal', icon: { type: 'icon' as const, value: 'user' } },
				{ value: '2', label: 'Team', icon: { type: 'emoji' as const, value: '🚀' } },
			];

			const wrapper = render(Select, {
				props: { items, modelValue: '2', defaultOpen: true },
			});

			const trigger = wrapper.getByTestId('select-trigger');
			const { popover } = await getPopoverContainer(trigger);
			const option = within(popover).getByRole('option', { name: 'Team' });
			expect(popover.querySelector('[data-icon="user"]')).toBeVisible();
			expect(option).toHaveTextContent('🚀');
			expect(within(option).getByText('🚀')).toHaveAttribute('aria-hidden', 'true');
			expect(trigger).toHaveTextContent('🚀');
			expect(within(trigger).getByText('🚀')).toHaveAttribute('aria-hidden', 'true');
		});

		it('should lower the opacity of a disabled emoji', async () => {
			const items = [
				{
					value: '1',
					label: 'Team',
					icon: { type: 'emoji' as const, value: '🚀' },
					disabled: true,
				},
			];

			const wrapper = render(Select, {
				props: { items, defaultOpen: true },
			});

			const { popover } = await getPopoverContainer(wrapper.getByTestId('select-trigger'));
			expect(within(popover).getByText('🚀')).toHaveClass('disabled');
		});

		it('should render items with disabled state', async () => {
			const items: SelectItem[] = [
				{ value: '1', label: 'Option 1' },
				{ value: '2', label: 'Option 2', disabled: true },
			];
			const wrapper = render(Select, {
				props: {
					items,
					defaultOpen: true,
				},
			});

			const trigger = wrapper.getByTestId('select-trigger');

			const { popover } = await getPopoverContainer(trigger);

			expect(within(popover).getByRole('option', { name: 'Option 1' })).not.toHaveAttribute(
				'aria-disabled',
				'true',
			);
			expect(within(popover).getByRole('option', { name: 'Option 2' })).toHaveAttribute(
				'aria-disabled',
				'true',
			);
		});

		it('should render each group label with a unique id and its own group', async () => {
			const items: SelectItem[] = [
				{
					type: 'group',
					label: 'Fruits',
					items: [{ value: 'apple', label: 'Apple' }],
				},
				{
					type: 'group',
					label: 'More Fruits',
					items: [{ value: 'mango', label: 'Mango' }],
				},
			];
			const wrapper = render(Select, {
				props: {
					items,
					defaultOpen: true,
				},
			});

			const { popover } = await getPopoverContainer(wrapper.getByTestId('select-trigger'));

			const fruits = within(popover).getByText('Fruits');
			const moreFruits = within(popover).getByText('More Fruits');
			expect(fruits).toBeVisible();
			expect(moreFruits).toBeVisible();
			expect(fruits.id).toBeTruthy();
			expect(moreFruits.id).toBeTruthy();
			expect(fruits.id).not.toBe(moreFruits.id);

			const groupElements = popover.querySelectorAll('[role="group"]');
			expect(groupElements).toHaveLength(2);
			expect(groupElements[0]).toHaveAttribute('aria-labelledby', fruits.id);
			expect(groupElements[1]).toHaveAttribute('aria-labelledby', moreFruits.id);
		});

		it('should render unlabeled groups without a heading', async () => {
			const items: SelectItem[] = [
				{
					type: 'group',
					items: [{ value: 'apple', label: 'Apple' }],
				},
				{ type: 'separator' },
				{
					type: 'group',
					label: 'Vegetables',
					items: [{ value: 'carrot', label: 'Carrot' }],
				},
			];
			const wrapper = render(Select, {
				props: {
					items,
					defaultOpen: true,
				},
			});

			const { popover } = await getPopoverContainer(wrapper.getByTestId('select-trigger'));

			const groupElements = popover.querySelectorAll('[role="group"]');
			expect(groupElements).toHaveLength(2);
			expect(within(popover).getByText('Vegetables')).toBeVisible();
			expect(within(popover).getByRole('option', { name: 'Apple' })).toBeVisible();
			expect(within(popover).getByRole('option', { name: 'Carrot' })).toBeVisible();
		});

		it('should render separator items', async () => {
			const items: SelectItem[] = [
				{ value: '1', label: 'Option 1' },
				{ type: 'separator' },
				{ value: '2', label: 'Option 2' },
			];
			const wrapper = render(Select, {
				props: {
					items,
					defaultOpen: true,
				},
			});
			const trigger = wrapper.getByTestId('select-trigger');

			const { popover } = await getPopoverContainer(trigger);
			// Decorative only (Reka sets aria-hidden); role="separator" is invalid inside listbox.
			expect(popover.querySelectorAll('[role="separator"]')).toHaveLength(0);
			expect(within(popover).getByRole('option', { name: 'Option 1' })).toBeVisible();
			expect(within(popover).getByRole('option', { name: 'Option 2' })).toBeVisible();
		});
	});

	describe('typeahead', () => {
		it('should highlight the option whose textValue prefix matches', async () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: 'us', label: 'United States' },
						{ value: 'de', label: 'Germany', textValue: 'Deutschland' },
					],
					defaultOpen: true,
				},
			});

			const { popover } = await getPopoverContainer(wrapper.getByTestId('select-trigger'));
			await userEvent.keyboard('d');

			await waitFor(() => {
				expect(within(popover).getByRole('option', { name: 'Germany' })).toHaveAttribute(
					'data-highlighted',
				);
			});
		});
	});

	describe('v-model', () => {
		it('should update modelValue on selection', async () => {
			const items = [
				{ value: '1', label: 'Option 1' },
				{ value: '2', label: 'Option 2' },
			];

			const wrapper = render(Select, {
				props: {
					items,
					defaultOpen: true,
					modelValue: '2',
				},
			});

			const trigger = wrapper.getByTestId('select-trigger');
			const { popover } = await getPopoverContainer(trigger);

			const option = within(popover).getByText('Option 1');
			await userEvent.click(option);

			await waitFor(() => {
				expect(wrapper.emitted('update:modelValue')).toHaveLength(1);
				expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['1']);
			});
		});

		it('should display selected value', async () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: 'Option 1', label: 'Option 1' },
						{ value: 'Option 2', label: 'Option 2' },
						{ value: 'Option 3', label: 'Option 3' },
					],
					modelValue: 'Option 2',
				},
			});
			const trigger = wrapper.getByTestId('select-trigger');
			await waitFor(() => {
				expect(trigger).toHaveTextContent('Option 2');
			});
		});

		it('should use defaultValue in uncontrolled mode', async () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: 'Option 1', label: 'Option 1' },
						{ value: 'Option 2', label: 'Option 2' },
						{ value: 'Option 3', label: 'Option 3' },
					],
					defaultValue: 'Option 3',
				},
			});
			const trigger = wrapper.getByTestId('select-trigger');
			await waitFor(() => {
				expect(trigger).toHaveTextContent('Option 3');
			});
		});

		describe('multiple', () => {
			it('should update modelValue on selection', async () => {
				const items = [
					{ value: '1', label: 'Option 1' },
					{ value: '2', label: 'Option 2' },
				];

				const wrapper = render(Select, {
					props: {
						items,
						defaultOpen: true,
						modelValue: ['2'],
						multiple: true,
					},
				});

				const trigger = wrapper.getByTestId('select-trigger');
				const { popover } = await getPopoverContainer(trigger);

				const option = within(popover).getByText('Option 1');
				await userEvent.click(option);

				await waitFor(() => {
					expect(wrapper.emitted('update:modelValue')).toHaveLength(1);
					expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([['2', '1']]);
				});
			});

			it('should display selected value', async () => {
				const wrapper = render(Select, {
					props: {
						items: [
							{ value: 'Option 1', label: 'Option 1' },
							{ value: 'Option 2', label: 'Option 2' },
							{ value: 'Option 3', label: 'Option 3' },
						],
						modelValue: ['Option 2', 'Option 1'],
						multiple: true,
					},
				});
				const trigger = wrapper.getByTestId('select-trigger');
				await waitFor(() => {
					expect(trigger).toHaveTextContent('Option 2, Option 1');
				});
			});
		});
	});

	describe('events', () => {
		it('should emit update:open when dropdown opens', async () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: 'Option 1', label: 'Option 1' },
						{ value: 'Option 2', label: 'Option 2' },
						{ value: 'Option 3', label: 'Option 3' },
					],
					open: false,
				},
			});

			const trigger = wrapper.getByTestId('select-trigger');
			await userEvent.click(trigger);

			await waitFor(() => {
				expect(wrapper.emitted('update:open')).toHaveLength(1);
				expect(wrapper.emitted('update:open')?.[0]).toEqual([true]);
			});
		});

		it('should emit update:open once when dropdown closes', async () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: 'Option 1', label: 'Option 1' },
						{ value: 'Option 2', label: 'Option 2' },
						{ value: 'Option 3', label: 'Option 3' },
					],
					open: true,
				},
			});

			const trigger = wrapper.getByTestId('select-trigger');
			await getPopoverContainer(trigger);
			await userEvent.keyboard('{Escape}');

			await waitFor(() => {
				expect(wrapper.emitted('update:open')).toHaveLength(1);
				expect(wrapper.emitted('update:open')?.[0]).toEqual([false]);
			});
		});

		it('should not update modelValue when onSelect calls preventDefault', async () => {
			const onSelect = vi.fn((event: Event) => {
				event.preventDefault();
			});
			const items: SelectItem[] = [
				{ value: '1', label: 'Option 1' },
				{ value: '__add_custom_role__', label: 'Add custom role', onSelect },
			];

			const wrapper = render(Select, {
				props: {
					items,
					defaultOpen: true,
					modelValue: '1',
				},
			});

			const { popover } = await getPopoverContainer(wrapper.getByTestId('select-trigger'));
			await userEvent.click(within(popover).getByRole('option', { name: 'Add custom role' }));

			await waitFor(() => {
				expect(onSelect).toHaveBeenCalled();
			});
			expect(wrapper.emitted('update:modelValue')).toBeFalsy();
		});
	});

	describe('slots', () => {
		it('should render default slot with modelValue and open state', () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: 'Option 1', label: 'Option 1' },
						{ value: 'Option 2', label: 'Option 2' },
					],
					modelValue: 'Option 1',
				},
				slots: {
					default:
						'<template #default="{ modelValue, open }">Selected: {{ modelValue }} ({{ open }})</template>',
				},
			});
			expect(wrapper.getByText(/Selected:/)).toBeInTheDocument();
		});

		it('should render item slot', async () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: '1', label: 'Option 1' },
						{ value: '2', label: 'Option 2' },
					],
					defaultOpen: true,
				},
				slots: {
					item: '<span data-test-id="custom-default">any</span>',
				},
			});

			const trigger = wrapper.getByTestId('select-trigger');
			const { popover } = await getPopoverContainer(trigger);

			await waitFor(() => {
				expect(within(popover).getAllByTestId('custom-default')).toHaveLength(2);
			});
		});

		it('should render item-leading on the trigger when the selected item has no icon', () => {
			const wrapper = render(Select, {
				props: {
					items: [{ value: 'todo', label: 'Todo' }],
					modelValue: 'todo',
				},
				slots: {
					'item-leading': '<span data-test-id="custom-leading">dot</span>',
				},
			});

			expect(
				within(wrapper.getByTestId('select-trigger')).getByTestId('custom-leading'),
			).toBeVisible();
		});

		it('should render item-leading slot', async () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: '1', label: 'Option 1' },
						{ value: '2', label: 'Option 2' },
					],
					defaultOpen: true,
				},
				slots: {
					'item-leading': '<span data-test-id="custom-leading">any</span>',
				},
			});

			const trigger = wrapper.getByTestId('select-trigger');
			const { popover } = await getPopoverContainer(trigger);

			await waitFor(() => {
				expect(within(popover).getAllByTestId('custom-leading')).toHaveLength(2);
			});
		});

		it('should render item-label slot', async () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: '1', label: 'Option 1' },
						{ value: '2', label: 'Option 2' },
					],
					defaultOpen: true,
				},
				slots: {
					'item-label': '<span data-test-id="custom-label">any</span>',
				},
			});

			const trigger = wrapper.getByTestId('select-trigger');
			const { popover } = await getPopoverContainer(trigger);

			await waitFor(() => {
				expect(within(popover).getAllByTestId('custom-label')).toHaveLength(2);
			});
		});

		it('should render item-trailing slot', async () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: '1', label: 'Option 1' },
						{ value: '2', label: 'Option 2' },
					],
					defaultOpen: true,
				},
				slots: {
					'item-trailing': '<span data-test-id="custom-trailing">any</span>',
				},
			});

			const trigger = wrapper.getByTestId('select-trigger');
			const { popover } = await getPopoverContainer(trigger);

			await waitFor(() => {
				expect(within(popover).getAllByTestId('custom-trailing')).toHaveLength(2);
			});
		});

		it('should render footer slot', async () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: '1', label: 'Option 1' },
						{ value: '2', label: 'Option 2' },
					],
					defaultOpen: true,
				},
				slots: {
					footer: '<button data-test-id="footer-button">Add custom role</button>',
				},
			});

			const trigger = wrapper.getByTestId('select-trigger');
			const { popover } = await getPopoverContainer(trigger);

			await waitFor(() => {
				expect(within(popover).getByTestId('footer-button')).toBeVisible();
			});
		});
	});

	describe('clearable', () => {
		test.each([
			[{ modelValue: 'Option 1', clearable: true }, true],
			[{ defaultValue: 'Option 1', clearable: true }, true],
			[{ clearable: true }, false],
			[{ modelValue: 'Option 1', clearable: true, disabled: true }, false],
		] as const)('clear button visibility %#', (props, visible) => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: 'Option 1', label: 'Option 1' },
						{ value: 'Option 2', label: 'Option 2' },
					],
					...props,
				},
			});

			const clearButton = wrapper.queryByRole('button', { name: 'Clear selection' });
			if (visible) {
				expect(clearButton).toBeVisible();
				expect(clearButton).toHaveAttribute('type', 'button');
				const trigger = wrapper.getByTestId('select-trigger');
				expect(trigger).toHaveAttribute('type', 'button');
				expect(trigger).not.toContainElement(clearButton);
			} else {
				expect(clearButton).not.toBeInTheDocument();
			}
		});

		it('should clear value on clear button click', async () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: 'Option 1', label: 'Option 1' },
						{ value: 'Option 2', label: 'Option 2' },
					],
					modelValue: 'Option 1',
					clearable: true,
				},
			});

			await userEvent.click(wrapper.getByRole('button', { name: 'Clear selection' }));

			await waitFor(() => {
				expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([undefined]);
				expect(wrapper.emitted('clear')).toBeTruthy();
			});
		});

		it.each(['{Enter}', ' '])('should clear with %s without opening the menu', async (key) => {
			const user = userEvent.setup();
			const wrapper = render(Select, {
				props: {
					items: [{ value: 'team', label: 'Team' }],
					defaultValue: 'team',
					clearable: true,
				},
			});
			wrapper.getByRole('button', { name: 'Clear selection' }).focus();

			await user.keyboard(key);

			expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([undefined]);
			expect(wrapper.getByRole('combobox')).toHaveAttribute('aria-expanded', 'false');
		});

		it('should clear an uncontrolled defaultValue', async () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: 'Option 1', label: 'Option 1' },
						{ value: 'Option 2', label: 'Option 2' },
					],
					defaultValue: 'Option 1',
					clearable: true,
					placeholder: 'Choose an option',
				},
			});

			const trigger = wrapper.getByTestId('select-trigger');
			expect(trigger).toHaveTextContent('Option 1');

			await userEvent.click(wrapper.getByRole('button', { name: 'Clear selection' }));

			await waitFor(() => {
				expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([undefined]);
				expect(wrapper.emitted('clear')).toBeTruthy();
				expect(trigger).toHaveTextContent('Choose an option');
				expect(wrapper.queryByRole('button', { name: 'Clear selection' })).not.toBeInTheDocument();
			});
		});

		it('should clear multiple values to empty array', async () => {
			const wrapper = render(Select, {
				props: {
					items: [
						{ value: 'Option 1', label: 'Option 1' },
						{ value: 'Option 2', label: 'Option 2' },
					],
					modelValue: ['Option 1'],
					multiple: true,
					clearable: true,
				},
			});

			await userEvent.click(wrapper.getByRole('button', { name: 'Clear selection' }));

			await waitFor(() => {
				expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([[]]);
			});
		});
	});

	describe('expose', () => {
		it('should focus the trigger', () => {
			const select = ref<{ focus: () => void } | null>(null);
			const wrapper = render({
				setup: () => () =>
					h(Select, { ref: select, items: [{ value: 'Option 1', label: 'Option 1' }] }),
			});

			select.value?.focus();

			expect(wrapper.getByTestId('select-trigger')).toHaveFocus();
		});
	});
});
