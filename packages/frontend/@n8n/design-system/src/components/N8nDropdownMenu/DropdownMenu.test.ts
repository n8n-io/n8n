import userEvent from '@testing-library/user-event';
import { fireEvent, render, waitFor } from '@testing-library/vue';
import { shallowMount } from '@vue/test-utils';
import { DropdownMenuContent } from 'reka-ui';
import { computed, defineComponent, nextTick, ref, shallowRef, type Ref } from 'vue';

import type {
	DropdownMenuExposed,
	DropdownMenuItemProps,
	DropdownMenuPlacement,
} from './DropdownMenu.types';
import DropdownMenu from './DropdownMenu.vue';
import DropdownMenuItem from './DropdownMenuItem.vue';
import Tooltip from '../N8nTooltip/Tooltip.vue';

const createItems = (count: number): DropdownMenuItemProps[] => {
	return Array.from({ length: count }, (_, i) => ({
		id: `item-${i}`,
		label: `Item ${i}`,
	}));
};

async function getDropdownContent() {
	const dropdown = await waitFor(() => {
		const el = document.querySelector('[role="menu"]');
		if (!el) throw new Error('Dropdown not found');
		return el as HTMLElement;
	});

	return { dropdown };
}

function renderExternalDropdown(
	items: DropdownMenuItemProps[] | Ref<DropdownMenuItemProps[]> = createItems(3),
	footerAction?: Ref<DropdownMenuItemProps>,
) {
	const dropdownRef = ref<DropdownMenuExposed | null>(null);
	const textareaRef = ref<HTMLTextAreaElement | null>(null);
	const isOpen = ref(true);
	const selected: string[] = [];
	const submenuToggles: Array<[string, boolean]> = [];

	const Host = defineComponent({
		components: { DropdownMenu, DropdownMenuItem },
		setup() {
			const handleKeydown = (event: KeyboardEvent) => {
				dropdownRef.value?.handleExternalKeydown(event);
			};
			const handleSubmenuToggle = (itemId: string, open: boolean) => {
				submenuToggles.push([itemId, open]);
			};

			return {
				dropdownRef,
				textareaRef,
				isOpen,
				items,
				footerAction,
				selected,
				handleKeydown,
				handleSubmenuToggle,
			};
		},
		template: `
			<div>
				<textarea ref="textareaRef" @keydown="handleKeydown" />
				<DropdownMenu
					ref="dropdownRef"
					v-model="isOpen"
					:items="items"
					:external-focus-target="textareaRef"
					searchable
					search-mode="external"
					@select="selected.push($event)"
					@submenu:toggle="handleSubmenuToggle"
				>
					<template v-if="footerAction" #footer>
						<DropdownMenuItem v-bind="footerAction" @select="selected.push($event)" />
					</template>
				</DropdownMenu>
				<button>After menu</button>
			</div>
		`,
	});

	return { ...render(Host), dropdownRef, textareaRef, isOpen, selected, submenuToggles };
}

describe('N8nDropdownMenu', () => {
	describe('rendering', () => {
		it('should render default trigger button', () => {
			const { container } = render(DropdownMenu, {
				props: {
					items: createItems(3),
				},
			});

			const trigger = container.querySelector('button');
			expect(trigger).toMatchSnapshot();
		});

		it('should render and open from a custom trigger via slot', async () => {
			const wrapper = render(DropdownMenu, {
				props: {
					items: createItems(3),
				},
				slots: {
					trigger: '<button data-test-id="custom-trigger">Custom Trigger</button>',
				},
			});

			const trigger = wrapper.getByTestId('custom-trigger');
			expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
			await userEvent.click(trigger);

			expect((await getDropdownContent()).dropdown).toBeVisible();
		});

		it('should render with emoji activator', () => {
			const { container } = render(DropdownMenu, {
				props: {
					items: createItems(3),
					activatorIcon: { type: 'emoji', value: '🎉' },
				},
			});

			const trigger = container.querySelector('button');
			expect(trigger).toMatchSnapshot();
		});

		it('should not show dropdown content initially', () => {
			render(DropdownMenu, {
				props: {
					items: createItems(3),
				},
			});

			expect(document.querySelector('[role="menu"]')).not.toBeInTheDocument();
		});
	});

	describe('opening and closing', () => {
		it('locks scrollable ancestors while the modal menu is open', async () => {
			const { getByRole } = render({
				components: { DropdownMenu },
				template: `
					<main style="overflow-y: scroll">
						<section aria-label="Form" style="overflow-y: auto">
							<DropdownMenu :items="[]" />
						</section>
					</main>
				`,
			});
			const outer = getByRole('main');
			const form = getByRole('region');
			for (const element of [outer, form]) {
				Object.defineProperty(element, 'scrollHeight', { value: 500 });
			}
			form.scrollTop = 100;
			form.scrollLeft = 40;

			await userEvent.click(getByRole('button'));
			expect(form).toHaveStyle({ overflowY: 'hidden' });
			expect(outer).toHaveStyle({ overflowY: 'hidden' });

			// The browser can clamp both offsets when the scrollbars disappear.
			form.scrollTop = 85;
			form.scrollLeft = 25;

			await userEvent.keyboard('{Escape}');
			expect(form).toHaveStyle({ overflowY: 'auto' });
			expect(outer).toHaveStyle({ overflowY: 'scroll' });
			expect(form.scrollTop).toBe(100);
			expect(form.scrollLeft).toBe(40);
		});

		it('reserves only the horizontal scrollbar height while the menu is open', async () => {
			const { container, getByRole } = render(DropdownMenu, {
				props: { items: createItems(3) },
			});
			container.setAttribute('style', 'overflow-x: auto; padding-bottom: 4px; border: 2px solid');
			Object.defineProperties(container, {
				scrollWidth: { value: 500 },
				offsetHeight: { value: 64 },
				clientHeight: { value: 50 },
			});

			await userEvent.click(getByRole('button'));
			expect(container).toHaveStyle({ overflowX: 'hidden', paddingBottom: '14px' });

			await userEvent.keyboard('{Escape}');
			expect(container).toHaveStyle({ overflowX: 'auto', paddingBottom: '4px' });
		});

		it.each([{ modal: false }, { searchable: true, searchMode: 'external' as const }])(
			'keeps the parent scrollable with %o',
			async (props) => {
				const { container, getByRole, findByRole } = render(DropdownMenu, {
					props: { items: createItems(3), ...props },
				});
				container.setAttribute('style', 'overflow-y: auto');
				Object.defineProperty(container, 'scrollHeight', { value: 500 });

				await userEvent.click(getByRole('button'));
				expect(await findByRole('menu')).toBeVisible();
				expect(container).toHaveStyle({ overflowY: 'auto' });
			},
		);

		it('should open dropdown on trigger click', async () => {
			const { container } = render(DropdownMenu, {
				props: {
					items: createItems(3),
				},
			});

			const trigger = container.querySelector('button')!;
			await userEvent.click(trigger);

			const { dropdown } = await getDropdownContent();
			expect(dropdown).toBeInTheDocument();
		});

		it('should close dropdown when pressing Escape', async () => {
			const { container } = render(DropdownMenu, {
				props: {
					items: createItems(3),
				},
			});

			const trigger = container.querySelector('button')!;

			await userEvent.click(trigger);
			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
			});

			await userEvent.keyboard('{Escape}');
			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).not.toBeInTheDocument();
			});
		});

		it('should emit update:modelValue when opening', async () => {
			const wrapper = render(DropdownMenu, {
				props: {
					items: createItems(3),
				},
			});

			const trigger = wrapper.container.querySelector('button')!;
			await userEvent.click(trigger);

			await waitFor(() => {
				expect(wrapper.emitted('update:modelValue')).toBeTruthy();
				expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([true]);
			});
		});

		it('should emit update:modelValue false when closing', async () => {
			const wrapper = render(DropdownMenu, {
				props: {
					items: createItems(3),
				},
			});

			const trigger = wrapper.container.querySelector('button')!;
			await userEvent.click(trigger);

			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
			});

			await userEvent.keyboard('{Escape}');

			await waitFor(() => {
				const emits = wrapper.emitted('update:modelValue');
				expect(emits).toBeTruthy();
				expect(emits?.[emits.length - 1]).toEqual([false]);
			});
		});

		it('should keep hover dropdown open after leaving the trigger', async () => {
			const { container } = render(DropdownMenu, {
				props: {
					items: createItems(3),
					trigger: 'hover',
				},
			});

			const trigger = container.querySelector('button')!;
			await userEvent.hover(trigger);

			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
			});

			await fireEvent.pointerLeave(trigger);

			expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
		});
	});

	describe('controlled state (v-model)', () => {
		it('should show dropdown when modelValue is true', async () => {
			render(DropdownMenu, {
				props: {
					items: createItems(3),
					modelValue: true,
				},
			});

			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
			});
		});

		it('should hide dropdown when modelValue is false', () => {
			render(DropdownMenu, {
				props: {
					items: createItems(3),
					modelValue: false,
				},
			});

			expect(document.querySelector('[role="menu"]')).not.toBeInTheDocument();
		});

		it('should update visibility when modelValue prop changes', async () => {
			const wrapper = render(DropdownMenu, {
				props: {
					items: createItems(3),
					modelValue: false,
				},
			});

			expect(document.querySelector('[role="menu"]')).not.toBeInTheDocument();

			await wrapper.rerender({ items: createItems(3), modelValue: true });

			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
			});
		});
	});

	describe('items rendering', () => {
		it('should render all items when opened', async () => {
			const items = createItems(3);
			const { container } = render(DropdownMenu, {
				props: {
					items,
				},
			});

			const trigger = container.querySelector('button')!;
			await userEvent.click(trigger);

			await waitFor(() => {
				const menuItems = document.querySelectorAll('[role="menuitem"]');
				expect(menuItems).toHaveLength(3);
			});
		});

		it('should render item labels', async () => {
			const items: DropdownMenuItemProps[] = [
				{ id: '1', label: 'First Option' },
				{ id: '2', label: 'Second Option' },
			];

			const { container } = render(DropdownMenu, {
				props: {
					items,
				},
			});

			const trigger = container.querySelector('button')!;
			await userEvent.click(trigger);

			const { dropdown } = await getDropdownContent();
			expect(dropdown.textContent).toContain('First Option');
			expect(dropdown.textContent).toContain('Second Option');
		});

		it('should render disabled items', async () => {
			const items: DropdownMenuItemProps[] = [
				{ id: '1', label: 'Enabled', disabled: false },
				{ id: '2', label: 'Disabled', disabled: true },
			];

			const { container } = render(DropdownMenu, {
				props: {
					items,
				},
			});

			const trigger = container.querySelector('button')!;
			await userEvent.click(trigger);

			await waitFor(() => {
				const menuItems = document.querySelectorAll('[role="menuitem"]');
				expect(menuItems[1]).toHaveAttribute('data-disabled');
			});
		});
	});

	describe('select event', () => {
		it('should emit select event when item is clicked', async () => {
			const items: DropdownMenuItemProps[] = [
				{ id: 'option-1', label: 'Option 1' },
				{ id: 'option-2', label: 'Option 2' },
			];

			const wrapper = render(DropdownMenu, {
				props: {
					items,
				},
			});

			const trigger = wrapper.container.querySelector('button')!;
			await userEvent.click(trigger);

			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
			});

			const menuItems = document.querySelectorAll('[role="menuitem"]');
			await userEvent.click(menuItems[0]);

			await waitFor(() => {
				expect(wrapper.emitted('select')).toBeTruthy();
				expect(wrapper.emitted('select')?.[0]).toEqual(['option-1']);
			});
		});

		it('should close dropdown after selection', async () => {
			const items: DropdownMenuItemProps[] = [{ id: 'option-1', label: 'Option 1' }];

			const { container } = render(DropdownMenu, {
				props: {
					items,
				},
			});

			const trigger = container.querySelector('button')!;
			await userEvent.click(trigger);

			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
			});

			const menuItem = document.querySelector('[role="menuitem"]')!;
			await userEvent.click(menuItem);

			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).not.toBeInTheDocument();
			});
		});

		it('should keep the dropdown open after selecting a keepOpen item', async () => {
			const items: DropdownMenuItemProps[] = [{ id: 'toggle', label: 'Toggle', keepOpen: true }];

			const wrapper = render(DropdownMenu, {
				props: {
					items,
				},
			});

			const trigger = wrapper.container.querySelector('button')!;
			await userEvent.click(trigger);

			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
			});

			const menuItem = document.querySelector('[role="menuitem"]')!;
			await userEvent.click(menuItem);

			await waitFor(() => {
				expect(wrapper.emitted('select')?.[0]).toEqual(['toggle']);
			});
			// Still open — the selection did not close the menu.
			expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
		});

		it('should render a header item as a non-interactive label', async () => {
			const items: DropdownMenuItemProps[] = [
				{ id: 'section', label: 'Section title', header: true },
				{ id: 'option-1', label: 'Option 1' },
			];

			const wrapper = render(DropdownMenu, {
				props: {
					items,
				},
			});

			await userEvent.click(wrapper.container.querySelector('button')!);

			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
			});

			// The header text renders...
			expect(document.body.textContent).toContain('Section title');
			// ...but it is not a selectable menu item (only the real option is).
			expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(1);
		});

		it('should focus the trigger of a closed sub-menu that follows a checkbox and a header', async () => {
			const items: DropdownMenuItemProps[] = [
				{ id: 'all', label: 'All', checkbox: true, checked: true },
				{ id: 'section', label: 'Section title', header: true },
				...['First', 'Second', 'Third'].map((label) => ({
					id: label,
					label,
					children: [{ id: `${label}-child`, label: `${label} child` }],
				})),
			];

			const wrapper = render(DropdownMenu, { props: { items } });
			await userEvent.click(wrapper.container.querySelector('button')!);
			await getDropdownContent();

			const first = wrapper.getByText('First').closest<HTMLElement>('[role="menuitem"]')!;
			first.focus();
			await userEvent.keyboard('{ArrowRight}');
			await waitFor(() => expect(document.querySelectorAll('[role="menu"]')).toHaveLength(2));
			await userEvent.keyboard('{ArrowLeft}');
			await waitFor(() => expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1));
			await nextTick();

			expect(document.activeElement).toBe(first);
		});

		it('should not emit select event for disabled items', async () => {
			const items: DropdownMenuItemProps[] = [
				{ id: 'disabled-item', label: 'Disabled', disabled: true },
			];

			const wrapper = render(DropdownMenu, {
				props: {
					items,
				},
			});

			const trigger = wrapper.container.querySelector('button')!;
			await userEvent.click(trigger);

			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
			});

			const menuItem = document.querySelector('[role="menuitem"]')!;
			await userEvent.click(menuItem);

			await waitFor(() => {
				expect(wrapper.emitted('select')).toBeFalsy();
			});
		});
	});

	describe('loading state', () => {
		afterEach(() => {
			vi.useRealTimers();
		});

		it('shows the configured skeletons immediately in a non-searchable menu', async () => {
			const menu = render(DropdownMenu, {
				props: { items: createItems(1), loading: true, loadingItemCount: 5, modelValue: true },
			});

			const dropdown = await menu.findByRole('menu');
			expect(dropdown.querySelectorAll('.n8n-loading')).toHaveLength(5);
		});

		it('keeps results navigable for one second during search', async () => {
			const menu = render(DropdownMenu, {
				props: { items: [], modelValue: true, searchable: true, loading: true },
				slots: { loading: 'Loading results' },
			});
			expect(await menu.findByText('Loading results')).toBeVisible();
			await menu.rerender({ items: createItems(1), loading: false });
			const search = menu.getByRole('textbox');
			search.focus();
			await userEvent.keyboard('{ArrowDown}');

			vi.useFakeTimers();
			await menu.rerender({ loading: true });
			await vi.advanceTimersByTimeAsync(999);
			const result = menu.getByRole('menuitem', { name: 'Item 0' });
			expect(search).toHaveAttribute('aria-activedescendant', result.id);
			expect(menu.queryByText('Loading results')).not.toBeInTheDocument();

			await vi.advanceTimersByTimeAsync(1);
			expect(menu.getByText('Loading results')).toBeVisible();
			expect(result).not.toBeInTheDocument();
			expect(search).not.toHaveAttribute('aria-activedescendant');

			await menu.rerender({ items: [], loading: false });
			expect(menu.getByText('No items')).toBeVisible();
		});

		it('cancels the loading state after a quick submenu search', async () => {
			const parent = { id: 'parent', label: 'Parent', searchable: true, hasMore: true };
			const item = { ...parent, children: createItems(1) };
			const menu = render(DropdownMenu, { props: { items: [item], modelValue: true } });
			await userEvent.hover(await menu.findByRole('menuitem', { name: 'Parent' }));
			await menu.findByText('Item 0');

			vi.useFakeTimers();
			await menu.rerender({ items: [{ ...item, loading: true }] });
			expect(menu.getByText('Item 0')).toBeVisible();
			expect(menu.queryByTestId('dropdown-menu-load-more')).not.toBeInTheDocument();

			await menu.rerender({
				items: [{ ...parent, children: [{ id: 'new', label: 'New result' }] }],
			});
			await vi.advanceTimersByTimeAsync(1_000);
			expect(menu.getByText('New result')).toBeVisible();
			expect(menu.queryByText('Item 0')).not.toBeInTheDocument();
		});

		it('should preserve the configured width in a portaled loading sub-menu', async () => {
			const wrapper = render(DropdownMenu, {
				props: {
					items: [
						{
							id: 'loading-parent',
							label: 'Loading parent',
							loading: true,
							loadingItemCount: 4,
						},
					],
					modelValue: true,
					width: '20rem',
				},
			});
			const parent = await wrapper.findByRole('menuitem', { name: 'Loading parent' });

			await userEvent.hover(parent);

			const subMenu = await waitFor(() => {
				const menus = document.querySelectorAll<HTMLElement>('[role="menu"]');
				if (menus.length < 2) throw new Error('Sub-menu not found');
				return menus[1];
			});
			expect(subMenu.style.getPropertyValue('--n8n--dropdown-menu-width')).toBe('20rem');
			expect(subMenu.querySelectorAll('.n8n-loading')).toHaveLength(4);
		});
	});

	describe('empty state', () => {
		it('should show empty state when items array is empty', async () => {
			render(DropdownMenu, {
				props: {
					items: [],
					modelValue: true,
				},
			});

			await waitFor(() => {
				const dropdown = document.querySelector('[role="menu"]');
				expect(dropdown?.textContent).toContain('No items');
			});
		});

		it('should render custom empty slot', async () => {
			render(DropdownMenu, {
				props: {
					items: [],
					modelValue: true,
				},
				slots: {
					empty: '<div data-test-id="custom-empty">Custom empty message</div>',
				},
			});

			await waitFor(() => {
				const customEmpty = document.querySelector('[data-test-id="custom-empty"]');
				expect(customEmpty).toBeInTheDocument();
			});
		});
	});

	describe('disabled state', () => {
		it('should not open when disabled', async () => {
			const { container } = render(DropdownMenu, {
				props: {
					items: createItems(3),
					disabled: true,
				},
			});

			const trigger = container.querySelector('button')!;
			await userEvent.click(trigger);

			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).not.toBeInTheDocument();
			});
		});

		it('should render trigger with disabled attribute', () => {
			const { container } = render(DropdownMenu, {
				props: {
					items: createItems(3),
					disabled: true,
				},
			});

			const trigger = container.querySelector('button');
			expect(trigger).toMatchSnapshot();
		});
	});

	describe('content props', function () {
		it('should use the fixed positioning props', function () {
			const wrapper = shallowMount(DropdownMenu, {
				props: {
					items: createItems(3),
					modelValue: true,
					teleported: false,
				},
				global: {
					renderStubDefaultSlot: true,
				},
			});

			expect(wrapper.findComponent(DropdownMenuContent).props()).toMatchObject({
				sideOffset: 4,
				prioritizePosition: false,
			});
		});

		it('should position the menu relative to a custom reference', function () {
			const reference = document.createElement('div');
			const wrapper = shallowMount(DropdownMenu, {
				props: {
					items: createItems(3),
					modelValue: true,
					teleported: false,
					reference,
				},
				global: {
					renderStubDefaultSlot: true,
				},
			});

			expect(wrapper.findComponent(DropdownMenuContent).props('reference')).toBe(reference);
		});
	});

	describe('placements', () => {
		const placements: DropdownMenuPlacement[] = [
			'top',
			'top-start',
			'top-end',
			'bottom',
			'bottom-start',
			'bottom-end',
			'left',
			'left-start',
			'left-end',
			'right',
			'right-start',
			'right-end',
		];

		placements.forEach((placement) => {
			it(`should render with placement=${placement}`, async () => {
				const { container } = render(DropdownMenu, {
					props: {
						items: createItems(3),
						placement,
					},
				});

				const trigger = container.querySelector('button')!;
				await userEvent.click(trigger);

				const { dropdown } = await getDropdownContent();
				expect(dropdown).toBeInTheDocument();

				const [expectedSide] = placement.split('-');
				expect(dropdown).toHaveAttribute('data-side', expectedSide);
			});
		});
	});

	describe('maxHeight prop', () => {
		it('should apply maxHeight as number (pixels)', async () => {
			render(DropdownMenu, {
				props: {
					items: createItems(3),
					modelValue: true,
					maxHeight: 200,
				},
			});

			const { dropdown } = await getDropdownContent();
			expect(dropdown).toHaveStyle({ maxHeight: '200px' });
		});

		it('should apply maxHeight as string', async () => {
			render(DropdownMenu, {
				props: {
					items: createItems(3),
					modelValue: true,
					maxHeight: '50vh',
				},
			});

			const { dropdown } = await getDropdownContent();
			expect(dropdown).toHaveStyle({ maxHeight: '50vh' });
		});
	});

	describe('width prop', () => {
		it('should default the content width to 24rem', async () => {
			render(DropdownMenu, {
				props: {
					items: createItems(3),
					modelValue: true,
				},
			});

			const { dropdown } = await getDropdownContent();
			expect(dropdown).toHaveStyle({ '--n8n--dropdown-menu-width': '24rem' });
		});

		it('should apply a custom width value', async () => {
			render(DropdownMenu, {
				props: {
					items: createItems(3),
					modelValue: true,
					width: '10rem',
				},
			});

			const { dropdown } = await getDropdownContent();
			expect(dropdown).toHaveStyle({ '--n8n--dropdown-menu-width': '10rem' });
		});
	});

	describe('teleported prop', () => {
		it('should render a teleported tooltip outside the dropdown content', async () => {
			render({
				components: { DropdownMenu, Tooltip },
				setup() {
					return {
						items: [{ id: 'item', label: 'Item' }],
					};
				},
				template: `
					<DropdownMenu :items="items" :model-value="true">
						<template #item-label="{ item }">
							<Tooltip content="Item details" :visible="true" teleported>
								<span>{{ item.label }}</span>
							</Tooltip>
						</template>
					</DropdownMenu>
				`,
			});

			const { dropdown } = await getDropdownContent();
			const tooltip = await waitFor(() => {
				const element = document.querySelector('[data-test-id="tooltip-content"]');
				expect(element).toBeInTheDocument();
				return element as HTMLElement;
			});

			expect(dropdown).not.toContainElement(tooltip);
			expect(document.body).toContainElement(tooltip);
		});

		it('should teleport to body by default', async () => {
			const { container } = render(DropdownMenu, {
				props: {
					items: createItems(3),
					modelValue: true,
				},
			});

			await waitFor(() => {
				const dropdown = document.querySelector('[role="menu"]');
				expect(dropdown).toBeInTheDocument();
				expect(container.querySelector('[role="menu"]')).toBeNull();
			});
		});

		it('should not teleport when teleported is false', async () => {
			const { container } = render(DropdownMenu, {
				props: {
					items: createItems(3),
					modelValue: true,
					teleported: false,
				},
			});

			await waitFor(() => {
				const dropdown = document.querySelector('[role="menu"]');
				expect(dropdown).toBeInTheDocument();
				expect(container.querySelector('[role="menu"]')).not.toBeNull();
			});
		});
	});

	describe('paged async search', () => {
		type IntersectionCallback = (
			entries: Array<Pick<IntersectionObserverEntry, 'isIntersecting'>>,
		) => void;

		/** Reports the shared near-end state on observe(), like the browser API. */
		class MockIntersectionObserver {
			static instances: MockIntersectionObserver[] = [];
			static nearEnd = false;

			disconnected = false;

			constructor(private readonly onIntersection: IntersectionCallback) {
				MockIntersectionObserver.instances.push(this);
			}

			observe() {
				this.report();
			}

			disconnect() {
				this.disconnected = true;
			}

			report() {
				this.onIntersection([{ isIntersecting: MockIntersectionObserver.nearEnd }]);
			}
		}

		function setNearEnd(nearEnd: boolean) {
			MockIntersectionObserver.nearEnd = nearEnd;
			for (const observer of MockIntersectionObserver.instances) {
				if (!observer.disconnected) observer.report();
			}
		}

		const allUsers: DropdownMenuItemProps[] = Array.from({ length: 21 }, (_, index) => ({
			id: `user-${index + 1}`,
			label: `User ${index + 1}`,
		}));

		/** Host that loads one page of 20 matches for each request, like a server. */
		function renderPagedSubMenu() {
			const users = shallowRef<DropdownMenuItemProps[]>([]);
			const hasMore = ref(false);
			const loadMoreEvents: Array<string | undefined> = [];

			function loadPage(term: string, offset: number) {
				const matches = allUsers.filter((user) => user.label.includes(term));
				return { items: matches.slice(offset, offset + 20), hasMore: offset + 20 < matches.length };
			}

			let term = '';
			function handleSearch(searchTerm: string) {
				term = searchTerm;
				const page = loadPage(term, 0);
				users.value = page.items;
				hasMore.value = page.hasMore;
			}

			function handleLoadMore(itemId?: string) {
				loadMoreEvents.push(itemId);
				const page = loadPage(term, users.value.length);
				users.value = [...users.value, ...page.items];
				hasMore.value = page.hasMore;
			}

			const Host = defineComponent({
				components: { DropdownMenu },
				setup() {
					const items = computed<DropdownMenuItemProps[]>(() => [
						{
							id: 'assign',
							label: 'Assign to',
							searchable: true,
							hasMore: hasMore.value,
							children: users.value,
						},
					]);
					return { items, handleSearch, handleLoadMore };
				},
				template: `
					<DropdownMenu
						:items="items"
						:model-value="true"
						@search="handleSearch"
						@load-more="handleLoadMore"
					/>
				`,
			});

			handleSearch('');
			return { ...render(Host), loadMoreEvents };
		}

		beforeEach(() => {
			MockIntersectionObserver.instances = [];
			MockIntersectionObserver.nearEnd = false;
			vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
		});

		afterEach(() => {
			vi.unstubAllGlobals();
		});

		it('should show a decorative loading row after the current items when hasMore is true', async () => {
			const wrapper = render(DropdownMenu, {
				props: { items: createItems(3), modelValue: true, searchable: true, hasMore: true },
			});

			const loadMore = await wrapper.findByTestId('dropdown-menu-load-more');
			expect(loadMore).toHaveAttribute('aria-hidden', 'true');
			expect(wrapper.getAllByRole('menuitem')).toHaveLength(3);
			expect(wrapper.getAllByRole('menuitem').at(-1)?.compareDocumentPosition(loadMore)).toBe(
				Node.DOCUMENT_POSITION_FOLLOWING,
			);
		});

		it('should not show a loading row when hasMore is false or the first page is loading', async () => {
			const wrapper = render(DropdownMenu, {
				props: { items: createItems(3), modelValue: true, searchable: true },
			});
			await wrapper.findAllByRole('menuitem');
			expect(wrapper.queryByTestId('dropdown-menu-load-more')).not.toBeInTheDocument();

			await wrapper.rerender({ items: [], hasMore: true, loading: true });
			expect(wrapper.queryByTestId('dropdown-menu-load-more')).not.toBeInTheDocument();
		});

		it('should emit load-more only when the end of the root list comes near', async () => {
			const wrapper = render(DropdownMenu, {
				props: { items: createItems(3), modelValue: true, searchable: true, hasMore: true },
			});
			await wrapper.findByTestId('dropdown-menu-load-more');
			expect(wrapper.emitted('load-more')).toBeUndefined();

			setNearEnd(true);
			expect(wrapper.emitted('load-more')).toEqual([[undefined]]);
		});

		it('should request the next page when the end stays visible after a page is appended', async () => {
			const wrapper = render(DropdownMenu, {
				props: { items: createItems(3), modelValue: true, hasMore: true },
			});
			await wrapper.findByTestId('dropdown-menu-load-more');
			setNearEnd(true);

			await wrapper.rerender({ loadingMore: true });
			await wrapper.rerender({ items: createItems(6) });

			expect(wrapper.getAllByRole('menuitem')).toHaveLength(6);
			expect(wrapper.emitted('load-more')).toEqual([[undefined]]);

			await wrapper.rerender({ loadingMore: false });
			expect(wrapper.emitted('load-more')).toEqual([[undefined], [undefined]]);
		});

		it('should retry a page that adds no items only after the end comes back into view', async () => {
			const wrapper = render(DropdownMenu, {
				props: { items: createItems(3), modelValue: true, hasMore: true },
			});
			await wrapper.findByTestId('dropdown-menu-load-more');

			setNearEnd(true);
			expect(wrapper.emitted('load-more')).toEqual([[undefined]]);

			await wrapper.rerender({ loadingMore: true });
			setNearEnd(false);
			setNearEnd(true);
			expect(wrapper.emitted('load-more')).toEqual([[undefined]]);

			await wrapper.rerender({ loadingMore: false });
			expect(wrapper.emitted('load-more')).toEqual([[undefined]]);

			setNearEnd(false);
			setNearEnd(true);
			expect(wrapper.emitted('load-more')).toEqual([[undefined], [undefined]]);
		});

		it('should let the user reach every async search result in a searchable sub-menu', async () => {
			const wrapper = renderPagedSubMenu();

			await userEvent.hover(await wrapper.findByRole('menuitem', { name: 'Assign to' }));
			await wrapper.findByRole('menuitem', { name: 'User 20' });
			expect(wrapper.queryByRole('menuitem', { name: 'User 21' })).not.toBeInTheDocument();

			setNearEnd(true);

			expect(await wrapper.findByRole('menuitem', { name: 'User 21' })).toBeInTheDocument();
			expect(wrapper.getByRole('menuitem', { name: 'User 1' })).toBeInTheDocument();
			expect(wrapper.loadMoreEvents).toEqual(['assign']);
			await waitFor(() => {
				expect(wrapper.queryByTestId('dropdown-menu-load-more')).not.toBeInTheDocument();
			});
		});

		it('should emit load-more with the item ID from a sub-menu that is not searchable', async () => {
			const wrapper = render(DropdownMenu, {
				props: {
					items: [{ id: 'parent', label: 'Parent', hasMore: true, children: createItems(2) }],
					modelValue: true,
				},
			});

			await userEvent.hover(await wrapper.findByRole('menuitem', { name: 'Parent' }));
			await wrapper.findByRole('menuitem', { name: 'Item 1' });
			setNearEnd(true);

			expect(wrapper.emitted('load-more')).toEqual([['parent']]);
		});

		it('should emit load-more with the ID of a nested sub-menu item', async () => {
			const wrapper = render(DropdownMenu, {
				props: {
					items: [
						{
							id: 'parent',
							label: 'Parent',
							children: [{ id: 'child', label: 'Child', hasMore: true, children: createItems(2) }],
						},
					],
					modelValue: true,
				},
			});

			await userEvent.hover(await wrapper.findByRole('menuitem', { name: 'Parent' }));
			await userEvent.hover(await wrapper.findByRole('menuitem', { name: 'Child' }));
			await wrapper.findByRole('menuitem', { name: 'Item 1' });
			setNearEnd(true);

			expect(wrapper.emitted('load-more')).toEqual([['child']]);
		});
	});

	describe('searchable', () => {
		it('should render search input when searchable is true', async () => {
			render(DropdownMenu, {
				props: {
					items: createItems(3),
					modelValue: true,
					searchable: true,
				},
			});

			await waitFor(() => {
				const searchInput = document.querySelector('input[type="text"]');
				expect(searchInput).toBeInTheDocument();
			});
		});

		it('should emit search event when typing in search', async () => {
			vi.useFakeTimers();

			const wrapper = render(DropdownMenu, {
				props: {
					items: createItems(3),
					modelValue: true,
					searchable: true,
					searchDebounce: 100,
				},
			});

			await waitFor(() => {
				expect(document.querySelector('input[type="text"]')).toBeInTheDocument();
			});

			const searchInput = document.querySelector('input[type="text"]')!;
			await userEvent.type(searchInput, 'test', { delay: null });

			await vi.advanceTimersByTimeAsync(150);

			await waitFor(() => {
				expect(wrapper.emitted('search')).toBeTruthy();
			});

			vi.useRealTimers();
		});

		it('should render the footer slot', async () => {
			const { findByTestId } = render(DropdownMenu, {
				props: {
					items: createItems(3),
					modelValue: true,
					searchable: true,
				},
				slots: {
					footer: '<p data-test-id="dropdown-footer">Some results are hidden</p>',
				},
			});

			expect(await findByTestId('dropdown-footer')).toBeInTheDocument();
		});

		it('moves between results and enabled footer actions and selects the highlighted footer action', async () => {
			const select = vi.fn();
			const user = userEvent.setup();
			const { findByRole } = render(DropdownMenu, {
				props: { items: createItems(1), modelValue: true, searchable: true },
				global: { components: { DropdownMenuItem } },
				slots: {
					footer: {
						setup: () => ({ select }),
						template: `
							<div>
								<p>Some results are hidden</p>
								<DropdownMenuItem id="disabled" label="Unavailable" disabled />
								<DropdownMenuItem id="create" label="Create" @select="select" />
							</div>
						`,
					},
				},
			});

			const search = await findByRole('textbox');
			const result = await findByRole('menuitem', { name: 'Item 0' });
			const action = await findByRole('menuitem', { name: 'Create' });
			search.focus();

			await user.keyboard('{ArrowDown}{ArrowDown}');
			expect(action.id).not.toBe('');
			expect(search).toHaveAttribute('aria-activedescendant', action.id);
			await user.keyboard('{ArrowUp}');
			expect(search).toHaveAttribute('aria-activedescendant', result.id);
			await user.keyboard('{ArrowDown}{Enter}');

			expect(select).toHaveBeenCalledExactlyOnceWith('create');
			await waitFor(() => {
				expect(action).not.toBeInTheDocument();
			});
		});

		it('selects a footer action with Enter after moving the pointer from a result', async () => {
			const select = vi.fn();
			const user = userEvent.setup();
			const { findByRole, queryByRole } = render(DropdownMenu, {
				props: { items: createItems(1), modelValue: true, searchable: true },
				global: { components: { DropdownMenuItem } },
				slots: {
					footer: {
						setup: () => ({ select }),
						template: '<DropdownMenuItem id="create" label="Create" @select="select" />',
					},
				},
			});

			const search = await findByRole('textbox');
			const result = await findByRole('menuitem', { name: 'Item 0' });
			const action = await findByRole('menuitem', { name: 'Create' });
			await user.hover(result);
			await waitFor(() => expect(search).toHaveFocus());
			await user.hover(action);

			await waitFor(() => expect(search).toHaveFocus());
			expect(search).toHaveAttribute('aria-activedescendant', action.id);
			await user.keyboard('{Enter}');
			expect(select).toHaveBeenCalledExactlyOnceWith('create');
			expect(queryByRole('menu')).not.toBeInTheDocument();
		});

		it('keeps the highlighted submenu as the active descendant after filtering', async () => {
			const user = userEvent.setup();
			const beta = {
				id: 'beta',
				label: 'Beta',
				children: [{ id: 'child', label: 'Child' }],
			};
			const { findByRole, queryByRole, rerender } = render(DropdownMenu, {
				props: {
					items: [{ id: 'alpha', label: 'Alpha' }, beta],
					modelValue: true,
					searchable: true,
				},
			});

			const search = await findByRole('textbox');
			search.focus();
			await user.keyboard('{ArrowDown}{ArrowDown}');
			const submenu = await findByRole('menuitem', { name: 'Beta' });
			expect(submenu.id).not.toBe('');
			expect(search).toHaveAttribute('aria-activedescendant', submenu.id);

			await user.keyboard('b');
			await rerender({ items: [beta] });

			expect(queryByRole('menuitem', { name: 'Alpha' })).not.toBeInTheDocument();
			const filteredSubmenu = await findByRole('menuitem', { name: 'Beta' });
			expect(search).toHaveAttribute('aria-activedescendant', filteredSubmenu.id);
		});

		it('should render search placeholder', async () => {
			render(DropdownMenu, {
				props: {
					items: createItems(3),
					modelValue: true,
					searchable: true,
					searchPlaceholder: 'Search items...',
				},
			});

			await waitFor(() => {
				const searchInput = document.querySelector('input[type="text"]');
				expect(searchInput).toHaveAttribute('placeholder', 'Search items...');
			});
		});

		it('should keep the dropdown open when a keepOpen item is selected with the keyboard', async () => {
			const items: DropdownMenuItemProps[] = [{ id: 'toggle', label: 'Toggle', keepOpen: true }];

			const wrapper = render(DropdownMenu, {
				props: { items, modelValue: true, searchable: true },
			});

			await waitFor(() => {
				expect(document.querySelector('input[type="text"]')).toBeInTheDocument();
			});

			(document.querySelector('input[type="text"]') as HTMLElement).focus();
			await userEvent.keyboard('{ArrowDown}'); // highlight the item
			await userEvent.keyboard('{Enter}'); // select via keyboard

			await waitFor(() => {
				expect(wrapper.emitted('select')?.[0]).toEqual(['toggle']);
			});
			// Still open — keyboard select honors keepOpen, matching click.
			expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
		});

		it('should close the dropdown when a normal item is selected with the keyboard', async () => {
			const items: DropdownMenuItemProps[] = [{ id: 'plain', label: 'Plain' }];

			const wrapper = render(DropdownMenu, {
				props: { items, modelValue: true, searchable: true },
			});

			await waitFor(() => {
				expect(document.querySelector('input[type="text"]')).toBeInTheDocument();
			});

			(document.querySelector('input[type="text"]') as HTMLElement).focus();
			await userEvent.keyboard('{ArrowDown}');
			await userEvent.keyboard('{Enter}');

			await waitFor(() => {
				expect(wrapper.emitted('select')?.[0]).toEqual(['plain']);
			});
			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).not.toBeInTheDocument();
			});
		});

		it('should reach an action in the last item with ArrowDown and select it with Enter', async () => {
			const items: DropdownMenuItemProps[] = [
				...createItems(2),
				{ id: 'create', label: 'Create', divided: true },
			];

			const wrapper = render(DropdownMenu, {
				props: { items, modelValue: true, searchable: true },
			});

			const searchInput = await waitFor(() => {
				const input = document.querySelector<HTMLInputElement>('input[type="text"]');
				if (!input) throw new Error('Search input not found');
				return input;
			});

			searchInput.focus();
			await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');

			const action = await wrapper.findByRole('menuitem', { name: 'Create' });
			await waitFor(() => {
				expect(searchInput).toHaveAttribute('aria-activedescendant', action.id);
			});

			await userEvent.keyboard('{ArrowDown}');
			expect(searchInput).toHaveAttribute('aria-activedescendant', action.id);

			await userEvent.keyboard('{Enter}');

			await waitFor(() => {
				expect(wrapper.emitted('select')).toEqual([['create']]);
			});
		});

		it('should skip section headers during keyboard navigation and never select them', async () => {
			const items: DropdownMenuItemProps[] = [
				{ id: 'section', label: 'Section', header: true },
				{ id: 'option', label: 'Option' },
			];

			const wrapper = render(DropdownMenu, {
				props: { items, modelValue: true, searchable: true },
			});

			await waitFor(() => {
				expect(document.querySelector('input[type="text"]')).toBeInTheDocument();
			});

			(document.querySelector('input[type="text"]') as HTMLElement).focus();
			// First ArrowDown skips the header and lands on the real option.
			await userEvent.keyboard('{ArrowDown}');
			await userEvent.keyboard('{Enter}');

			await waitFor(() => {
				expect(wrapper.emitted('select')?.[0]).toEqual(['option']);
			});
			// The header id is never emitted as a selection.
			expect(wrapper.emitted('select')?.flat()).not.toContain('section');
		});

		describe('controls in item slots', () => {
			function renderWithTrailingButtons() {
				const onAction = vi.fn();
				const onSelect = vi.fn();
				render(
					defineComponent({
						components: { DropdownMenu },
						setup: () => ({ items: createItems(2), onAction, onSelect }),
						template: `
							<DropdownMenu :items="items" :model-value="true" searchable @select="onSelect">
								<template #item-trailing="{ item }">
									<button type="button" @click.stop="onAction(item.id)">Action {{ item.id }}</button>
								</template>
							</DropdownMenu>
						`,
					}),
				);
				return { onAction, onSelect };
			}

			async function focusSearch() {
				const search = await waitFor(() => {
					const input = document.querySelector<HTMLElement>('input[type="text"]');
					if (!input) throw new Error('Search input not found');
					return input;
				});
				search.focus();
				return search;
			}

			function getButton(name: string) {
				const button = [...document.querySelectorAll('button')].find(
					(element) => element.textContent === name,
				);
				if (!button) throw new Error(`${name} not found`);
				return button;
			}

			it('moves focus between the search input and the controls with Tab and Shift+Tab', async () => {
				renderWithTrailingButtons();
				const search = await focusSearch();

				await userEvent.tab();
				expect(getButton('Action item-0')).toHaveFocus();
				await userEvent.tab();
				expect(getButton('Action item-1')).toHaveFocus();
				await userEvent.tab({ shift: true });
				await userEvent.tab({ shift: true });
				expect(search).toHaveFocus();
				expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
			});

			it('activates the focused control with Enter and does not select the item', async () => {
				const { onAction, onSelect } = renderWithTrailingButtons();
				await focusSearch();

				await userEvent.tab();
				await userEvent.keyboard('{Enter}');

				expect(onAction).toHaveBeenCalledWith('item-0');
				expect(onSelect).not.toHaveBeenCalled();
			});

			it('closes the menu on Tab from the last control', async () => {
				renderWithTrailingButtons();
				await focusSearch();

				await userEvent.tab();
				await userEvent.tab();
				await userEvent.tab();

				await waitFor(() => {
					expect(document.querySelector('[role="menu"]')).not.toBeInTheDocument();
				});
			});
		});
	});

	describe('external search mode', () => {
		it('selects a footer action from the external input and clears the highlight when disabled', async () => {
			const footerAction = shallowRef<DropdownMenuItemProps>({
				id: 'retry',
				label: 'Retry',
				keepOpen: true,
			});
			const { findByRole, selected, isOpen } = renderExternalDropdown([], footerAction);
			const search = await findByRole('combobox');
			const action = await findByRole('menuitem', { name: 'Retry' });
			const user = userEvent.setup();
			search.focus();

			await user.keyboard('{ArrowDown}{ArrowUp}{Enter}');

			expect(action.id).not.toBe('');
			expect(search).toHaveAttribute('aria-activedescendant', action.id);
			expect(search).toHaveFocus();
			expect(selected).toEqual(['retry']);
			expect(isOpen.value).toBe(true);

			footerAction.value = { ...footerAction.value, disabled: true };
			await waitFor(() => {
				expect(search).not.toHaveAttribute('aria-activedescendant');
			});
			await user.keyboard('{Enter}');
			expect(selected).toEqual(['retry']);
		});

		it('should manage and restore the external target ARIA attributes', async () => {
			const wrapper = renderExternalDropdown();
			const textarea = wrapper.container.querySelector('textarea')!;
			const { dropdown } = await getDropdownContent();

			await waitFor(() => expect(textarea).toHaveAttribute('aria-controls', dropdown.id));
			expect(textarea).toHaveAttribute('role', 'combobox');
			expect(textarea).toHaveAttribute('aria-expanded', 'true');
			expect(textarea).toHaveAttribute('aria-haspopup', 'menu');

			wrapper.isOpen.value = false;

			await waitFor(() => expect(textarea).not.toHaveAttribute('role'));
			expect(textarea).not.toHaveAttribute('aria-expanded');
			expect(textarea).not.toHaveAttribute('aria-haspopup');
			expect(textarea).not.toHaveAttribute('aria-controls');
		});

		it('should focus the real control inside a custom trigger wrapper', async () => {
			const dropdownRef = ref<DropdownMenuExposed | null>(null);
			const wrapper = render({
				components: { DropdownMenu, Tooltip },
				setup: () => ({ dropdownRef, items: createItems(1) }),
				template: `
					<DropdownMenu ref="dropdownRef" :items="items">
						<template #trigger>
							<Tooltip as-child content="History">
								<button data-test-id="focus-target">Open</button>
							</Tooltip>
						</template>
					</DropdownMenu>
				`,
			});

			dropdownRef.value?.focusTrigger();

			expect(document.activeElement).toBe(wrapper.getByTestId('focus-target'));
		});
		it('should keep focus in the external textarea without rendering an internal search input', async () => {
			const wrapper = renderExternalDropdown();
			const textarea = wrapper.container.querySelector('textarea')!;

			await getDropdownContent();
			await waitFor(() => expect(textarea).toHaveAttribute('role', 'combobox'));
			await waitFor(() => expect(document.activeElement).toBe(textarea));
			expect(document.querySelector('input[type="text"]')).not.toBeInTheDocument();

			const firstItem = document.querySelector('[role="menuitem"]')!;
			await fireEvent.pointerMove(firstItem);
			await waitFor(() => expect(document.activeElement).toBe(textarea));

			await userEvent.click(textarea);
			expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
		});

		it('keeps the menu open when ArrowUp is pressed on the first item below a header', async () => {
			const wrapper = renderExternalDropdown([
				{ id: 'section', label: 'Workflows', header: true },
				{ id: 'orders', label: 'Orders' },
				{ id: 'invoices', label: 'Invoices' },
			]);
			const textarea = wrapper.container.querySelector('textarea')!;
			await waitFor(() => expect(document.activeElement).toBe(textarea));

			await userEvent.keyboard('{ArrowDown}');
			const orders = await waitFor(() => {
				const item = wrapper.getByRole('menuitem', { name: 'Orders' });
				expect(item).toHaveAttribute('data-virtual-highlighted');
				return item;
			});

			await userEvent.keyboard('{ArrowUp}{ArrowUp}');

			await waitFor(() => {
				expect(orders).toHaveAttribute('data-virtual-highlighted');
			});
			expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
		});

		it('should navigate and select from the external textarea', async () => {
			const wrapper = renderExternalDropdown();
			const textarea = wrapper.container.querySelector('textarea')!;
			await waitFor(() => expect(document.activeElement).toBe(textarea));

			await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}');

			const firstItem = document.querySelectorAll('[role="menuitem"]')[0];
			expect(firstItem).toHaveAttribute('data-virtual-highlighted');
			expect(textarea).toHaveAttribute('aria-activedescendant', firstItem.id);
			expect(document.activeElement).toBe(textarea);

			await userEvent.keyboard('{Enter}');

			expect(wrapper.selected).toEqual(['item-0']);
			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).not.toBeInTheDocument();
				expect(document.activeElement).toBe(textarea);
			});
		});

		it('should leave unhandled editing keys available to the textarea', async () => {
			const wrapper = renderExternalDropdown();
			await waitFor(() => expect(wrapper.dropdownRef.value).not.toBeNull());

			const enterEvent = new KeyboardEvent('keydown', {
				key: 'Enter',
				cancelable: true,
			});
			expect(wrapper.dropdownRef.value?.handleExternalKeydown(enterEvent)).toBe(false);
			expect(enterEvent.defaultPrevented).toBe(false);

			wrapper.dropdownRef.value?.highlightFirstItem();
			const shiftEnterEvent = new KeyboardEvent('keydown', {
				key: 'Enter',
				shiftKey: true,
				cancelable: true,
			});
			expect(wrapper.dropdownRef.value?.handleExternalKeydown(shiftEnterEvent)).toBe(false);
			expect(wrapper.selected).toEqual([]);

			const consumedEvent = new KeyboardEvent('keydown', {
				key: 'ArrowDown',
				cancelable: true,
			});
			consumedEvent.preventDefault();
			expect(wrapper.dropdownRef.value?.handleExternalKeydown(consumedEvent)).toBe(false);
		});

		it('should leave arrow keys available when the menu has no navigable items', async () => {
			const wrapper = renderExternalDropdown([]);
			await waitFor(() => expect(wrapper.dropdownRef.value).not.toBeNull());
			const arrowDownEvent = new KeyboardEvent('keydown', {
				key: 'ArrowDown',
				cancelable: true,
			});

			expect(wrapper.dropdownRef.value?.handleExternalKeydown(arrowDownEvent)).toBe(false);
			expect(arrowDownEvent.defaultPrevented).toBe(false);
		});

		it('should stop handled keys from reaching the chat input', async () => {
			const wrapper = renderExternalDropdown();
			await waitFor(() => expect(wrapper.dropdownRef.value).not.toBeNull());
			const arrowDownEvent = new KeyboardEvent('keydown', {
				key: 'ArrowDown',
				cancelable: true,
			});
			const stopPropagation = vi.spyOn(arrowDownEvent, 'stopPropagation');

			expect(wrapper.dropdownRef.value?.handleExternalKeydown(arrowDownEvent)).toBe(true);
			expect(stopPropagation).toHaveBeenCalled();
		});

		it('should open and close a selectable parent sub-menu with external arrow keys', async () => {
			const wrapper = renderExternalDropdown([
				{
					id: 'parent',
					label: 'Parent',
					selectable: true,
					children: [{ id: 'child', label: 'Child' }],
				},
			]);
			const textarea = wrapper.container.querySelector('textarea')!;
			await waitFor(() => expect(document.activeElement).toBe(textarea));

			await userEvent.keyboard('{ArrowDown}{ArrowRight}');
			await waitFor(() => expect(document.querySelectorAll('[role="menu"]')).toHaveLength(2));

			// Opening from the keyboard moves the highlight to the first child.
			const child = wrapper.getByText('Child').closest('[role="menuitem"]');
			expect(child).toHaveAttribute('data-virtual-highlighted');
			expect(wrapper.getByText('Parent').closest('[role="menuitem"]')).not.toHaveAttribute(
				'data-virtual-highlighted',
			);
			expect(textarea).toHaveAttribute('aria-activedescendant', child?.id);
			expect(document.activeElement).toBe(textarea);

			await userEvent.keyboard('{ArrowLeft}');
			await waitFor(() => expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1));
			expect(wrapper.getByText('Parent').closest('[role="menuitem"]')).toHaveAttribute(
				'data-virtual-highlighted',
			);

			await userEvent.keyboard('{Enter}');
			expect(wrapper.selected).toEqual(['parent']);
		});

		it('restores only the parent highlight when navigation closes a submenu after hovering the footer', async () => {
			const user = userEvent.setup();
			const { findByRole, queryByRole, textareaRef, selected } = renderExternalDropdown(
				[
					{
						id: 'parent',
						label: 'Parent',
						selectable: true,
						children: [{ id: 'child', label: 'Child' }],
					},
				],
				shallowRef({ id: 'create', label: 'Create' }),
			);
			const parent = await findByRole('menuitem', { name: 'Parent' });
			const action = await findByRole('menuitem', { name: 'Create' });
			await waitFor(() => expect(textareaRef.value).toHaveFocus());
			await user.keyboard('{ArrowDown}{ArrowRight}');
			await findByRole('menuitem', { name: 'Child' });
			await user.hover(action);
			expect(textareaRef.value).toHaveAttribute('aria-activedescendant', action.id);

			await user.keyboard('{ArrowDown}');
			await waitFor(() =>
				expect(queryByRole('menuitem', { name: 'Child' })).not.toBeInTheDocument(),
			);
			expect(textareaRef.value).toHaveAttribute('aria-activedescendant', parent.id);
			expect(parent).toHaveAttribute('data-virtual-highlighted');
			expect(action).not.toHaveAttribute('data-virtual-highlighted');
			await user.keyboard('{Enter}');
			expect(selected).toEqual(['parent']);
		});

		it('should highlight the first child that arrives after opening a sub-menu with ArrowRight', async () => {
			const items = shallowRef<DropdownMenuItemProps[]>([
				{
					id: 'parent',
					label: 'Parent',
					selectable: true,
					children: [{ id: 'loading', label: 'Loading…', disabled: true }],
				},
			]);
			const wrapper = renderExternalDropdown(items);
			const textarea = wrapper.container.querySelector('textarea')!;
			await waitFor(() => expect(document.activeElement).toBe(textarea));

			await userEvent.keyboard('{ArrowDown}{ArrowRight}');
			await waitFor(() => expect(document.querySelectorAll('[role="menu"]')).toHaveLength(2));
			expect(document.querySelector('[data-virtual-highlighted]')).toBeNull();

			items.value = [
				{
					id: 'parent',
					label: 'Parent',
					selectable: true,
					children: [
						{ id: 'child-1', label: 'Child 1' },
						{ id: 'child-2', label: 'Child 2' },
					],
				},
			];

			const child = await wrapper.findByText('Child 1');
			await waitFor(() =>
				expect(child.closest('[role="menuitem"]')).toHaveAttribute('data-virtual-highlighted'),
			);
			expect(document.activeElement).toBe(textarea);
		});

		it('should not highlight a child when a sub-menu opens from the chevron', async () => {
			const wrapper = renderExternalDropdown([
				{
					id: 'parent',
					label: 'Parent',
					selectable: true,
					children: [{ id: 'child', label: 'Child' }],
				},
			]);
			const textarea = wrapper.container.querySelector('textarea')!;
			await waitFor(() => expect(document.activeElement).toBe(textarea));

			await userEvent.click(document.querySelector('[data-sub-menu-action="open"]')!);
			await waitFor(() => expect(document.querySelectorAll('[role="menu"]')).toHaveLength(2));

			expect(wrapper.getByText('Child').closest('[role="menuitem"]')).not.toHaveAttribute(
				'data-virtual-highlighted',
			);
		});

		it('should report one submenu:toggle for one chevron click', async () => {
			const { submenuToggles } = renderExternalDropdown([
				{
					id: 'parent',
					label: 'Parent',
					selectable: true,
					children: [{ id: 'child', label: 'Child' }],
				},
			]);
			await waitFor(() => expect(document.activeElement).toBe(document.querySelector('textarea')));

			await userEvent.click(document.querySelector('[data-sub-menu-action="open"]')!);
			await waitFor(() => expect(document.querySelectorAll('[role="menu"]')).toHaveLength(2));
			// The pointer crossed the row on its way to the chevron, and Reka's
			// sub-trigger schedules its own open 100ms after that without checking
			// whether the item opened itself in the meantime. Outlast that timer.
			await new Promise((resolve) => setTimeout(resolve, 200));

			expect(submenuToggles).toEqual([['parent', true]]);
		});

		it('should close on Escape and restore textarea focus', async () => {
			const wrapper = renderExternalDropdown();
			const textarea = wrapper.container.querySelector('textarea')!;
			await waitFor(() => expect(document.activeElement).toBe(textarea));

			await userEvent.keyboard('{Escape}');

			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).not.toBeInTheDocument();
				expect(document.activeElement).toBe(textarea);
			});
		});

		it('should close on Tab without keeping focus in the textarea', async () => {
			const wrapper = renderExternalDropdown();
			const textarea = wrapper.container.querySelector('textarea')!;
			await waitFor(() => expect(document.activeElement).toBe(textarea));

			await userEvent.tab();

			await waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeInTheDocument());
			expect(document.activeElement).not.toBe(textarea);
		});

		it('should not restore textarea focus from a pending frame after Tab', async () => {
			const wrapper = renderExternalDropdown();
			const textarea = wrapper.container.querySelector('textarea')!;
			await waitFor(() => expect(document.activeElement).toBe(textarea));

			const pendingFrames: FrameRequestCallback[] = [];
			const requestAnimationFrame = vi
				.spyOn(window, 'requestAnimationFrame')
				.mockImplementation((frameHandler) => {
					pendingFrames.push(frameHandler);
					return pendingFrames.length;
				});

			try {
				const firstItem = document.querySelector('[role="menuitem"]')!;
				await fireEvent.pointerMove(firstItem);
				expect(pendingFrames).not.toHaveLength(0);

				await userEvent.tab();
				await waitFor(() =>
					expect(document.querySelector('[role="menu"]')).not.toBeInTheDocument(),
				);
				expect(document.activeElement).not.toBe(textarea);

				const capturedFrames = pendingFrames.slice();
				for (const frameHandler of capturedFrames) frameHandler(performance.now());
				expect(document.activeElement).not.toBe(textarea);
			} finally {
				requestAnimationFrame.mockRestore();
			}
		});

		it('should ignore keys during IME composition', async () => {
			const wrapper = renderExternalDropdown();
			const textarea = wrapper.container.querySelector('textarea')!;
			await waitFor(() => expect(document.activeElement).toBe(textarea));

			textarea.dispatchEvent(
				new KeyboardEvent('keydown', {
					key: 'Enter',
					isComposing: true,
					bubbles: true,
					cancelable: true,
				}),
			);

			expect(wrapper.selected).toEqual([]);
			expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
		});
	});

	describe('custom content slot', () => {
		it('should render custom content via slot', async () => {
			render(DropdownMenu, {
				props: {
					items: createItems(3),
					modelValue: true,
				},
				slots: {
					content: '<div data-test-id="custom-content">Custom dropdown content</div>',
				},
			});

			await waitFor(() => {
				const customContent = document.querySelector('[data-test-id="custom-content"]');
				expect(customContent).toBeInTheDocument();
			});
		});
	});

	describe('extraPopperClass prop', () => {
		it('preserves the shortcut boundary across teleported submenu levels', async () => {
			const user = userEvent.setup();
			const view = render(DropdownMenu, {
				props: {
					items: [
						{
							id: 'import',
							label: 'Import',
							children: [
								{
									id: 'source',
									label: 'Source',
									children: [{ id: 'file', label: 'From file' }],
								},
							],
						},
					],
					modelValue: true,
					extraPopperClass: 'ignore-key-press-canvas',
				},
			});
			const rootMenu = (await getDropdownContent()).dropdown;
			const parent = await view.findByRole('menuitem', { name: 'Import' });
			parent.focus();
			await user.keyboard('{ArrowRight}');

			const source = await view.findByRole('menuitem', { name: 'Source' });
			await waitFor(() => expect(source).toHaveFocus());
			expect(rootMenu).not.toContainElement(source);
			expect(source.closest('[role="menu"]')).toHaveClass('ignore-key-press-canvas');

			await user.keyboard('{ArrowRight}');
			const file = await view.findByRole('menuitem', { name: 'From file' });
			await waitFor(() => expect(file).toHaveFocus());
			expect(file.closest('[role="menu"]')).toHaveClass('ignore-key-press-canvas');
		});

		it('should apply extra class to dropdown content', async () => {
			render(DropdownMenu, {
				props: {
					items: createItems(3),
					modelValue: true,
					extraPopperClass: 'custom-dropdown-class',
				},
			});

			const { dropdown } = await getDropdownContent();
			expect(dropdown).toHaveClass('custom-dropdown-class');
		});
	});

	describe('expose methods', () => {
		it('should expose open method', async () => {
			const dropdownRef = ref<{ open: () => void; close: () => void } | null>(null);

			render({
				components: { DropdownMenu },
				setup() {
					return { dropdownRef, items: createItems(3) };
				},
				template: '<DropdownMenu ref="dropdownRef" :items="items" />',
			});

			dropdownRef.value?.open();

			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
			});
		});

		it('should expose close method', async () => {
			const dropdownRef = ref<{ open: () => void; close: () => void } | null>(null);
			const modelValue = ref(true);

			render({
				components: { DropdownMenu },
				setup() {
					return { dropdownRef, items: createItems(3), modelValue };
				},
				template:
					'<DropdownMenu ref="dropdownRef" :items="items" v-model="modelValue" @update:modelValue="$emit(\'update:modelValue\', $event)" />',
			});

			await waitFor(() => {
				expect(document.querySelector('[role="menu"]')).toBeInTheDocument();
			});

			dropdownRef.value?.close();

			await waitFor(() => {
				expect(modelValue.value).toBe(false);
			});
		});
	});
});
