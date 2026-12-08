import userEvent from '@testing-library/user-event';
import { render, waitFor } from '@testing-library/vue';
import { defineComponent } from 'vue';
import { createRouter, createWebHistory } from 'vue-router';

import Breadcrumbs from '.';
import type { PathItem } from './Breadcrumbs.vue';

// Simple mock for the N8nDropdownMenu component to test hidden items and events
const N8nDropdownMenuMock = defineComponent({
	name: 'N8nDropdownMenu',
	props: {
		items: {
			type: Array as () => Array<{ id: string; label: string; testId?: string }>,
			required: true,
		},
		loading: {
			type: Boolean,
			default: false,
		},
	},
	emits: ['update:modelValue', 'select'],
	data() {
		return {
			showContent: false,
		};
	},
	methods: {
		handleClick() {
			this.showContent = !this.showContent;
			this.$emit('update:modelValue', this.showContent);
		},
	},
	template: `
    <div data-test-id="dropdown-menu-mock" class="mock-dropdown-menu">
      <button
        data-test-id="mock-dropdown-button"
        @click="handleClick"
      >
        Toggle Dropdown
      </button>
      <div class="dropdown-content" v-if="showContent">
        <div v-if="loading" data-test-id="loading-state">
          Loading...
        </div>
	      <template v-else>
	          <div
	            v-for="item in items"
	            :key="item.id"
	            :data-test-id="item.testId"
	            class="dropdown-item"
	            @click="$emit('select', item.id)"
	          >
	            {{ item.label }}
	          </div>
        </template>
      </div>
    </div>
  `,
});

const router = createRouter({
	history: createWebHistory(),
	routes: [{ path: '/', component: { template: '<div>Home</div>' } }],
});

describe('Breadcrumbs', async () => {
	it('renders default version correctly', () => {
		const wrapper = render(Breadcrumbs, {
			props: {
				items: [
					{ id: '1', label: 'Folder 1', href: '/folder1' },
					{ id: '2', label: 'Folder 2', href: '/folder2' },
					{ id: '3', label: 'Folder 3', href: '/folder3' },
					{ id: '4', label: 'Current' },
				],
			},
			global: {
				plugins: [router],
			},
		});
		expect(wrapper.html()).toMatchSnapshot();
	});

	it('keeps the icon and label in the same link', async () => {
		const item: PathItem = {
			id: 'project',
			label: 'My project',
			href: '/project',
			icon: { type: 'icon', value: 'folder', color: '--color--primary' },
		};
		const { getByRole, emitted } = render(Breadcrumbs, {
			props: { items: [item] },
			global: { plugins: [router] },
		});
		const link = getByRole('link', { name: 'My project' });
		const icon = getByRole('img', { hidden: true });

		expect(link).toContainElement(icon);
		expect(icon).toHaveAttribute('aria-hidden', 'true');
		expect(icon).toHaveStyle({ color: 'var(--color--primary)' });
		await userEvent.click(icon);
		expect(emitted().itemSelected).toEqual([[item]]);
	});

	it.each(['small', 'medium'] as const)('renders a decorative emoji in the %s theme', (theme) => {
		const { getByText, getByTestId } = render(Breadcrumbs, {
			props: {
				items: [{ id: 'project', label: 'My project', icon: { type: 'emoji', value: '🚀' } }],
				theme,
			},
		});

		expect(getByText('🚀')).toHaveAttribute('aria-hidden', 'true');
		expect(getByTestId('breadcrumbs-item')).toHaveTextContent('My project');
	});

	it('renders small version correctly', () => {
		const wrapper = render(Breadcrumbs, {
			props: {
				items: [
					{ id: '1', label: 'Folder 1', href: '/folder1' },
					{ id: '2', label: 'Folder 2', href: '/folder2' },
					{ id: '3', label: 'Folder 3', href: '/folder3' },
					{ id: '4', label: 'Current' },
				],
				theme: 'small',
			},
			global: {
				plugins: [router],
			},
		});
		expect(wrapper.html()).toMatchSnapshot();
	});

	it('renders custom separator correctly', () => {
		const wrapper = render(Breadcrumbs, {
			props: {
				items: [
					{ id: '1', label: 'Folder 1', href: '/folder1' },
					{ id: '2', label: 'Folder 2', href: '/folder2' },
					{ id: '3', label: 'Folder 3', href: '/folder3' },
					{ id: '4', label: 'Current' },
				],
				separator: '➮',
			},
			global: {
				plugins: [router],
			},
		});
		expect(wrapper.html()).toMatchSnapshot();
	});

	it('renders slots correctly', () => {
		const wrapper = render(Breadcrumbs, {
			props: {
				items: [
					{ id: '1', label: 'Folder 1', href: '/folder1' },
					{ id: '2', label: 'Folder 2', href: '/folder2' },
					{ id: '3', label: 'Folder 3', href: '/folder3' },
					{ id: '4', label: 'Current' },
				],
			},
			global: {
				plugins: [router],
			},
			slots: {
				prepend: '<div>[PRE] Custom content</div>',
				append: '<div>[POST] Custom content</div>',
			},
		});
		expect(wrapper.html()).toMatchSnapshot();
	});

	it('renders ellipsis when for "pathTruncated = true"', () => {
		const { getByTestId } = render(Breadcrumbs, {
			props: {
				items: [
					{ id: '1', label: 'Folder 1', href: '/folder1' },
					{ id: '2', label: 'Folder 2', href: '/folder2' },
					{ id: '3', label: 'Folder 3', href: '/folder3' },
					{ id: '4', label: 'Current' },
				],
				pathTruncated: true,
			},
			global: {
				plugins: [router],
			},
		});
		expect(getByTestId('ellipsis')).toBeTruthy();
		expect(getByTestId('hidden-items-menu')).toBeTruthy();
		expect(getByTestId('ellipsis')).toHaveClass('disabled');
	});

	it('does not highlight last item for "highlightLastItem = false" ', () => {
		const wrapper = render(Breadcrumbs, {
			props: {
				items: [
					{ id: '1', label: 'Folder 1', href: '/folder1' },
					{ id: '2', label: 'Folder 2', href: '/folder2' },
					{ id: '3', label: 'Folder 3', href: '/folder3' },
					{ id: '4', label: 'Current' },
				],
				highlightLastItem: false,
			},
			global: {
				plugins: [router],
			},
		});
		expect(wrapper.html()).toMatchSnapshot();
	});

	it('renders hidden items correctly', async () => {
		const hiddenItems = [
			{ id: '3', label: 'Parent 1', href: '/hidden1' },
			{ id: '4', label: 'Parent 2', href: '/hidden2' },
		];

		const { container, getByTestId, queryByTestId } = render(Breadcrumbs, {
			props: {
				items: [
					{ id: '1', label: 'Folder 1', href: '/folder1' },
					{ id: '2', label: 'Folder 2', href: '/folder2' },
					{ id: '3', label: 'Folder 3', href: '/folder3' },
					{ id: '4', label: 'Current' },
				],
				hiddenItems,
			},
			global: {
				stubs: {
					N8nDropdownMenu: N8nDropdownMenuMock,
				},
				plugins: [router],
			},
		});
		await userEvent.click(getByTestId('mock-dropdown-button'));
		// Should not show the loading state
		expect(queryByTestId('loading-state')).toBeFalsy();
		const dropdownItems = container.querySelectorAll('.dropdown-item');

		// Check if the number of rendered items matches the hidden items
		expect(dropdownItems.length).toBe(hiddenItems.length);
		hiddenItems.forEach((item, index) => {
			const dropdownItem = dropdownItems[index];
			expect(dropdownItem).toBeTruthy();
			expect(dropdownItem.textContent?.trim()).toBe(item.label);
			expect(dropdownItem.getAttribute('data-test-id')).toBe(`action-${item.id}`);
		});
	});

	it('renders async hidden items correctly', async () => {
		const FETCH_TIMEOUT = 1000;
		const hiddenItems = [
			{ id: 'home', label: 'Home' },
			{ id: 'projects', label: 'Projects' },
			{ id: 'folder1', label: 'Folder 1' },
		];
		const fetchHiddenItems = async (): Promise<PathItem[]> => {
			await new Promise((resolve) => setTimeout(resolve, FETCH_TIMEOUT));
			return hiddenItems;
		};
		const hiddenItemsPromise = fetchHiddenItems();
		const { container, getByTestId, queryByTestId } = render(Breadcrumbs, {
			props: {
				items: [
					{ id: '1', label: 'Folder 1', href: '/folder1' },
					{ id: '2', label: 'Folder 2', href: '/folder2' },
					{ id: '3', label: 'Folder 3', href: '/folder3' },
					{ id: '4', label: 'Current' },
				],
				hiddenItems: hiddenItemsPromise,
			},
			global: {
				stubs: {
					N8nDropdownMenu: N8nDropdownMenuMock,
				},
				plugins: [router],
			},
		});
		await userEvent.click(getByTestId('mock-dropdown-button'));
		// Should show loading state at first
		expect(container.querySelector('.dropdown-item')).toBeFalsy();
		expect(getByTestId('loading-state')).toBeTruthy();
		// Wait for the hidden items to be fetched
		await new Promise((resolve) => setTimeout(resolve, FETCH_TIMEOUT));
		// Should not show the loading state
		expect(queryByTestId('loading-state')).toBeFalsy();
		const dropdownItems = container.querySelectorAll('.dropdown-item');
		// Check if the number of rendered items matches the hidden items
		expect(dropdownItems.length).toBe(hiddenItems.length);
		hiddenItems.forEach((item, index) => {
			const dropdownItem = dropdownItems[index];
			expect(dropdownItem).toBeTruthy();
			expect(dropdownItem.textContent?.trim()).toBe(item.label);
			expect(dropdownItem.getAttribute('data-test-id')).toBe(`action-${item.id}`);
		});
	});

	it('emits event when item is clicked', async () => {
		const items = [
			{ id: '1', label: 'Folder 1', href: '/folder1' },
			{ id: '2', label: 'Folder 2', href: '/folder2' },
			{ id: '3', label: 'Folder 3', href: '/folder3' },
			{ id: '4', label: 'Current' },
		];
		const hiddenItems = [
			{ id: '5', label: 'Parent 1', href: '/hidden1' },
			{ id: '6', label: 'Parent 2', href: '/hidden2' },
		];

		const { container, emitted, getByTestId, getAllByTestId } = render(Breadcrumbs, {
			props: {
				items,
				hiddenItems,
			},
			global: {
				stubs: {
					N8nDropdownMenu: N8nDropdownMenuMock,
				},
				plugins: [router],
			},
		});
		const visibleItems = getAllByTestId('breadcrumbs-item');
		await userEvent.click(visibleItems[0]);
		expect(emitted()).toHaveProperty('itemSelected');
		expect(emitted().itemSelected[0]).toEqual([items[0]]);
		// Click on the hidden item, should fire the same event
		await userEvent.click(getByTestId('mock-dropdown-button'));
		const dropdownItems = container.querySelectorAll('.dropdown-item');
		await userEvent.click(dropdownItems[0]);
		expect(emitted()).toHaveProperty('itemSelected');
		expect(emitted().itemSelected[1]).toEqual([hiddenItems[0]]);
	});

	it('emits tooltipOpened and tooltipClosed events', async () => {
		const { emitted, getByTestId } = render(Breadcrumbs, {
			props: {
				items: [
					{ id: '1', label: 'Folder 1', href: '/folder1' },
					{ id: '2', label: 'Folder 2', href: '/folder2' },
					{ id: '3', label: 'Folder 3', href: '/folder3' },
					{ id: '4', label: 'Current' },
				],
				hiddenItems: [
					{ id: '3', label: 'Parent 1', href: '/hidden1' },
					{ id: '4', label: 'Parent 2', href: '/hidden2' },
				],
			},
			global: {
				stubs: {
					N8nDropdownMenu: N8nDropdownMenuMock,
				},
				plugins: [router],
			},
		});
		await userEvent.click(getByTestId('mock-dropdown-button'));
		expect(emitted()).toHaveProperty('tooltipOpened');
		// close the tooltip
		await userEvent.click(getByTestId('mock-dropdown-button'));
		expect(emitted()).toHaveProperty('tooltipClosed');
	});

	// KNO-224: the small theme uses the real N8nTooltip. Hovering the ellipsis must
	// load the hidden items, otherwise the tooltip renders empty.
	it('loads hidden items into the small theme tooltip on hover', async () => {
		const hiddenItems = [
			{ id: 'parent-1', label: 'Parent 1' },
			{ id: 'parent-2', label: 'Parent 2' },
		];

		const { emitted, getByTestId } = render(Breadcrumbs, {
			props: {
				items: [
					{ id: '1', label: 'Personal' },
					{ id: '2', label: 'Productivity' },
				],
				hiddenItems: Promise.resolve(hiddenItems),
				pathTruncated: true,
				hiddenItemsTrigger: 'hover',
				theme: 'small',
			},
			global: {
				plugins: [router],
			},
		});

		const ellipsis = getByTestId('ellipsis').querySelector('[data-grace-area-trigger]');
		expect(ellipsis).toBeTruthy();
		// Reka UI opens tooltips on pointermove with a mouse pointer
		ellipsis!.dispatchEvent(
			new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerType: 'mouse' }),
		);

		await waitFor(() => {
			expect(document.querySelector('[data-dismissable-layer]')).toBeInTheDocument();
		});

		await waitFor(() => {
			expect(emitted()).toHaveProperty('tooltipOpened');
			expect(document.querySelector('[data-test-id="hidden-items-tooltip"]')).toHaveTextContent(
				'Parent 1 / Parent 2',
			);
		});
	});

	it('stops clicks on the hidden items menu from propagating to ancestor elements', async () => {
		const onParentClick = vi.fn();
		const { getByTestId, container } = render(Breadcrumbs, {
			props: {
				items: [
					{ id: '1', label: 'Folder 1', href: '/folder1' },
					{ id: '2', label: 'Current' },
				],
				hiddenItems: [{ id: '0', label: 'Parent 1', href: '/hidden1' }],
			},
			global: {
				stubs: {
					N8nDropdownMenu: N8nDropdownMenuMock,
				},
				plugins: [router],
			},
		});

		container.addEventListener('click', onParentClick);
		await userEvent.click(getByTestId('mock-dropdown-button'));
		expect(onParentClick).not.toHaveBeenCalled();
	});
});
