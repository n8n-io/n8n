import { setActivePinia } from 'pinia';
import { createTestingPinia } from '@pinia/testing';
import { createComponentRenderer } from '@/__tests__/render';
import ResourcesListLayout from '@/app/components/layouts/ResourcesListLayout.vue';
import type { Resource } from '@/Interface';
import type router from 'vue-router';
import { waitAllPromises } from '@/__tests__/utils';
import userEvent from '@testing-library/user-event';
import type { ProjectSharingData } from '@/features/collaboration/projects/projects.types';

const TEST_HOME_PROJECT: ProjectSharingData = vi.hoisted(() => ({
	id: '1',
	type: 'team',
	name: 'Test Project 1',
	icon: {
		type: 'emoji',
		value: '🗂️',
	},
	createdAt: new Date().toISOString(),
	updatedAt: new Date().toISOString(),
}));

const TEST_LOCAL_STORAGE_VALUES = vi.hoisted(() => ({
	sort: 'name',
	pageSize: 50,
}));

const TEST_WORKFLOWS: Resource[] = vi.hoisted(() => [
	{
		resourceType: 'workflow',
		id: '1',
		name: 'Test Workflow 1',
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		active: true,
		activeVersionId: 'v1',
		isArchived: false,
		readOnly: false,
		homeProject: TEST_HOME_PROJECT,
	},
	{
		resourceType: 'workflow',
		id: '2',
		name: 'Test Workflow 2',
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		active: true,
		activeVersionId: 'v1',
		isArchived: false,
		readOnly: false,
		homeProject: TEST_HOME_PROJECT,
	},
]);

vi.mock('@/app/composables/useGlobalEntityCreation', () => ({
	useGlobalEntityCreation: () => ({
		menu: [],
	}),
}));

vi.mock('@/app/composables/useN8nLocalStorage', () => {
	const loadProjectPreferencesFromLocalStorage = vi.fn().mockReturnValue(TEST_LOCAL_STORAGE_VALUES);
	const getProjectKey = vi.fn(() => TEST_HOME_PROJECT.id);

	return {
		useN8nLocalStorage: () => ({
			loadProjectPreferencesFromLocalStorage,
			getProjectKey,
		}),
	};
});

vi.mock('vue-router', async (importOriginal) => {
	const { RouterLink } = await importOriginal<typeof router>();
	return {
		RouterLink,
		useRoute: () => ({
			params: {
				projectId: TEST_HOME_PROJECT.id,
			},
			path: `/projects/${TEST_HOME_PROJECT.id}/workflows`,
			query: {},
		}),
		useRouter: vi.fn(),
	};
});

const renderComponent = createComponentRenderer(ResourcesListLayout, {
	props: {
		resourceKey: 'workflows',
		resources: [],
		disabled: false,
		typeProps: { itemSize: 80 },
		loading: false,
	},
});

describe('ResourcesListLayout', () => {
	beforeEach(() => {
		const pinia = createTestingPinia();
		setActivePinia(pinia);
	});

	it('should render loading skeleton', () => {
		const { getByTestId } = renderComponent({
			props: {
				loading: true,
			},
		});

		const skeleton = getByTestId('resources-list-skeleton');
		expect(skeleton.querySelectorAll('[data-column="name"]')).toHaveLength(10);
	});

	it('should render loading skeleton instead of list chrome while refreshing an empty list', () => {
		const { getByTestId, queryByTestId } = renderComponent({
			props: {
				resourcesRefreshing: true,
			},
		});

		expect(getByTestId('resources-list-skeleton')).toBeInTheDocument();
		expect(queryByTestId('resources-list-search')).not.toBeInTheDocument();
	});

	it('shows the unavailable state instead of the list and leaves the browser search shortcut available', async () => {
		const { queryByTestId, getByText } = renderComponent({
			props: { resources: TEST_WORKFLOWS, loading: true },
			slots: { unavailable: () => 'No access to this list' },
		});
		await waitAllPromises();

		expect(getByText('No access to this list')).toBeInTheDocument();
		expect(queryByTestId('resources-list-search')).not.toBeInTheDocument();
		const shortcut = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, cancelable: true });
		window.dispatchEvent(shortcut);
		expect(shortcut.defaultPrevented).toBe(false);
	});

	it('should render the list chrome while refreshing an empty list without an empty state', () => {
		const { getByTestId } = renderComponent({
			props: {
				resourcesRefreshing: true,
				hasEmptyState: false,
			},
		});

		expect(getByTestId('resources-list-search')).toBeInTheDocument();
	});

	it('should render the list chrome while refreshing when resources are already known', () => {
		const { getByTestId } = renderComponent({
			props: {
				resources: TEST_WORKFLOWS,
				type: 'list-paginated',
				resourcesRefreshing: true,
			},
		});

		expect(getByTestId('resources-list-search')).toBeInTheDocument();
	});

	it('keeps the rows on screen during a refresh, however long it takes', async () => {
		vi.useFakeTimers();
		try {
			const { getByTestId, queryByTestId, rerender } = renderComponent({
				props: {
					resources: TEST_WORKFLOWS,
					type: 'list-paginated',
				},
				slots: { item: '<div data-test-id="row">Row</div>' },
			});

			await rerender({ resourcesRefreshing: true });
			await vi.advanceTimersByTimeAsync(5000);
			expect(getByTestId('paginated-list')).toBeInTheDocument();
			expect(queryByTestId('resources-list-skeleton')).not.toBeInTheDocument();
		} finally {
			vi.useRealTimers();
		}
	});

	it('shows the skeleton at once when a refresh starts with no rows to keep', async () => {
		vi.useFakeTimers();
		try {
			const { getByTestId, queryByTestId, rerender } = renderComponent({
				props: {
					resources: [],
					type: 'list-paginated',
					filters: { search: 'no match', homeProject: '' },
				},
			});
			expect(getByTestId('resources-list-empty')).toBeInTheDocument();

			await rerender({ resourcesRefreshing: true });

			expect(getByTestId('resources-list-skeleton')).toBeInTheDocument();
			expect(queryByTestId('resources-list-empty')).not.toBeInTheDocument();
		} finally {
			vi.useRealTimers();
		}
	});

	it('should render scrollable list based on `type` prop', () => {
		const { getByTestId } = renderComponent({
			props: {
				resources: TEST_WORKFLOWS,
				type: 'list-full',
			},
		});
		expect(getByTestId('resources-list-wrapper')).toBeTruthy();
		expect(getByTestId('resources-list')).toBeTruthy();
	});

	it('should render paginated list based on `type` prop', () => {
		const { getByTestId } = renderComponent({
			props: {
				resources: TEST_WORKFLOWS,
				type: 'list-paginated',
			},
		});
		expect(getByTestId('resources-list-wrapper')).toBeTruthy();
		expect(getByTestId('paginated-list')).toBeTruthy();
	});

	it('should render paginated table list based on `type` prop', () => {
		const { getByTestId } = renderComponent({
			props: {
				resources: TEST_WORKFLOWS,
				type: 'datatable',
			},
		});
		expect(getByTestId('resources-list-wrapper')).toBeTruthy();
		expect(getByTestId('resources-table')).toBeTruthy();
	});

	it('keeps folder content in the scrolling list when there are no other resources', () => {
		const { getByTestId, queryByTestId } = renderComponent({
			props: {
				type: 'list-paginated',
				hasEmptyState: false,
			},
			slots: {
				'list-prepend': '<div data-test-id="folder-list">Support</div>',
			},
		});

		expect(getByTestId('paginated-list')).toContainElement(getByTestId('folder-list'));
		expect(getByTestId('resources-list-search')).toBeInTheDocument();
		expect(queryByTestId('resources-list-load-more')).not.toBeInTheDocument();
	});

	it('keeps folder content before resources', () => {
		const { getByTestId } = renderComponent({
			props: {
				type: 'list-paginated',
				resources: TEST_WORKFLOWS,
				totalItems: TEST_WORKFLOWS.length,
			},
			slots: {
				'list-prepend': '<div data-test-id="folder-list">Support</div>',
				item: '<div data-test-id="resource-card">Resource</div>',
			},
		});

		expect(getByTestId('folder-list').nextElementSibling).toContainElement(
			getByTestId('paginated-list').querySelector('[data-test-id="resource-card"]'),
		);
	});

	it('should load the sort from local storage', async () => {
		const { emitted } = renderComponent({
			props: {
				resources: TEST_WORKFLOWS,
				type: 'list-paginated',
			},
		});
		await waitAllPromises();
		expect(emitted()['update:pagination-and-sort']).toBeTruthy();
		// The list loads more on scroll, so a saved page size does not apply
		expect(emitted()['update:pagination-and-sort'].pop()).toEqual([
			{ sort: TEST_LOCAL_STORAGE_VALUES.sort },
		]);
	});

	it('should change the sort from the sort menu', async () => {
		const { getByTestId, findAllByTestId, emitted } = renderComponent({
			props: {
				resources: TEST_WORKFLOWS,
				// A full list does not save the sort to the URL, which needs a real router
				type: 'list-full',
			},
		});
		await waitAllPromises();

		await userEvent.click(getByTestId('resources-list-sort'));
		const items = await findAllByTestId('resources-list-sort-item');
		expect(items.map((item) => item.textContent?.trim())).toEqual([
			'Sort by last updated',
			'Sort by last created',
			'Sort by name (A-Z)',
			'Sort by name (Z-A)',
		]);

		await userEvent.click(items[2]);
		await waitAllPromises();

		expect(emitted()['update:pagination-and-sort'].pop()).toEqual([{ sort: 'nameAsc' }]);
	});

	describe('load more', () => {
		let observerCallback: IntersectionObserverCallback | undefined;
		const observe = vi.fn();

		beforeEach(() => {
			observerCallback = undefined;
			observe.mockClear();
			vi.stubGlobal(
				'IntersectionObserver',
				vi.fn(function (callback: IntersectionObserverCallback) {
					observerCallback = callback;
					return { observe, disconnect: vi.fn(), unobserve: vi.fn() };
				}),
			);
		});

		afterEach(() => {
			vi.unstubAllGlobals();
		});

		it('should show a placeholder instead of pagination while more resources exist', async () => {
			const { queryByTestId, getByTestId } = renderComponent({
				props: {
					resources: TEST_WORKFLOWS,
					type: 'list-paginated',
					totalItems: TEST_WORKFLOWS.length + 10,
				},
			});
			await waitAllPromises();

			expect(queryByTestId('resources-list-pagination')).not.toBeInTheDocument();
			expect(getByTestId('resources-list-load-more')).toBeInTheDocument();
		});

		it('should not show the placeholder when all resources are loaded', async () => {
			const { queryByTestId } = renderComponent({
				props: {
					resources: TEST_WORKFLOWS,
					type: 'list-paginated',
					totalItems: TEST_WORKFLOWS.length,
				},
			});
			await waitAllPromises();

			expect(queryByTestId('resources-list-load-more')).not.toBeInTheDocument();
		});

		describe('end of list', () => {
			// jsdom has no layout: give the scroll container a scroll height, then report a resize.
			const setPageScrollHeight = (scrollHeight: number) => {
				vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(scrollHeight);
				vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
				window.dispatchEvent(new Event('resize'));
			};

			// jsdom has no document scroller. In a browser, the list scrolls with the page.
			beforeEach(() => {
				Object.defineProperty(document, 'scrollingElement', {
					configurable: true,
					get: () => document.documentElement,
				});
			});

			afterEach(() => {
				vi.restoreAllMocks();
				Reflect.deleteProperty(document, 'scrollingElement');
			});

			it('shows the end of the list when all resources are loaded and the page scrolls', async () => {
				const { findByTestId } = renderComponent({
					props: {
						resources: TEST_WORKFLOWS,
						type: 'list-paginated',
						totalItems: TEST_WORKFLOWS.length,
					},
				});
				await waitAllPromises();
				setPageScrollHeight(2000);

				expect(await findByTestId('resources-list-end')).toHaveTextContent('End of list');
			});

			it('does not show the end of the list when the list fits on the screen', async () => {
				const { queryByTestId } = renderComponent({
					props: {
						resources: TEST_WORKFLOWS,
						type: 'list-paginated',
						totalItems: TEST_WORKFLOWS.length,
					},
				});
				await waitAllPromises();
				setPageScrollHeight(600);
				await waitAllPromises();

				expect(queryByTestId('resources-list-end')).not.toBeInTheDocument();
			});

			it('does not show the end of the list while more resources exist', async () => {
				const { queryByTestId } = renderComponent({
					props: {
						resources: TEST_WORKFLOWS,
						type: 'list-paginated',
						totalItems: TEST_WORKFLOWS.length + 10,
					},
				});
				await waitAllPromises();
				setPageScrollHeight(2000);
				await waitAllPromises();

				expect(queryByTestId('resources-list-end')).not.toBeInTheDocument();
			});
		});

		it('should emit load-more when the end of the list is near', async () => {
			const { emitted, getByTestId } = renderComponent({
				props: {
					resources: TEST_WORKFLOWS,
					type: 'list-paginated',
					totalItems: TEST_WORKFLOWS.length + 10,
				},
			});
			await waitAllPromises();

			expect(observe).toHaveBeenCalledWith(getByTestId('resources-list-load-more'));
			expect(emitted()['load-more']).toBeUndefined();

			observerCallback?.(
				[{ isIntersecting: true } as IntersectionObserverEntry],
				{} as IntersectionObserver,
			);

			expect(emitted()['load-more']).toHaveLength(1);
		});

		it('observes the end again after a batch that adds no rows', async () => {
			const { rerender } = renderComponent({
				props: {
					resources: TEST_WORKFLOWS,
					type: 'list-paginated',
					totalItems: TEST_WORKFLOWS.length + 10,
				},
			});
			await waitAllPromises();

			await rerender({ resourcesLoadingMore: true });
			observe.mockClear();
			await rerender({ resourcesLoadingMore: false });
			await waitAllPromises();

			expect(observe).toHaveBeenCalledTimes(1);
		});

		it('waits for a scroll before it loads more after a failed batch', async () => {
			const { rerender } = renderComponent({
				props: {
					resources: TEST_WORKFLOWS,
					type: 'list-paginated',
					totalItems: TEST_WORKFLOWS.length + 10,
				},
			});
			await waitAllPromises();

			await rerender({ resourcesLoadingMore: true });
			observe.mockClear();
			await rerender({ resourcesLoadingMore: false, resourcesLoadMoreFailed: true });
			await waitAllPromises();
			expect(observe).not.toHaveBeenCalled();

			window.dispatchEvent(new Event('scroll'));
			await waitAllPromises();
			expect(observe).toHaveBeenCalledTimes(1);
		});

		it('loads more again when the failure clears without a scroll', async () => {
			const { rerender } = renderComponent({
				props: {
					resources: TEST_WORKFLOWS,
					type: 'list-paginated',
					totalItems: TEST_WORKFLOWS.length + 10,
				},
			});
			await waitAllPromises();

			await rerender({ resourcesLoadMoreFailed: true });
			observe.mockClear();
			await rerender({ resourcesLoadMoreFailed: false });
			await waitAllPromises();

			expect(observe).toHaveBeenCalledTimes(1);
		});

		it('should show the total count in the column header', async () => {
			const { getByTestId } = renderComponent({
				props: {
					resources: TEST_WORKFLOWS,
					type: 'list-paginated',
					totalItems: 123,
					listColumns: [{ key: 'name', label: 'Name' }],
				},
			});
			await waitAllPromises();

			expect(getByTestId('resources-list-count')).toHaveTextContent('123');
		});

		describe('column sorting', () => {
			const sortableColumns = [
				{
					key: 'name',
					label: 'Name',
					sorts: [
						{ key: 'nameAsc', direction: 'ascending' as const },
						{ key: 'nameDesc', direction: 'descending' as const },
					],
				},
				{
					key: 'updated',
					label: 'Last updated',
					sorts: [
						{ key: 'lastUpdated', direction: 'descending' as const },
						{ key: 'updatedAsc', direction: 'ascending' as const },
					],
				},
			];

			it('sorts the list when the user clicks a column heading, and toggles the direction', async () => {
				const { getByTestId, emitted } = renderComponent({
					props: {
						resources: TEST_WORKFLOWS,
						type: 'list-full',
						listColumns: sortableColumns,
						sortOptions: ['lastUpdated', 'updatedAsc', 'nameAsc', 'nameDesc'],
					},
				});
				await waitAllPromises();

				await userEvent.click(getByTestId('resources-list-sort-name'));
				await waitAllPromises();
				expect(emitted()['update:pagination-and-sort'].pop()).toEqual([{ sort: 'nameAsc' }]);
				expect(getByTestId('resources-list-sort-name')).toHaveAttribute(
					'aria-label',
					'Name, sorted ascending',
				);

				await userEvent.click(getByTestId('resources-list-sort-name'));
				await waitAllPromises();
				expect(emitted()['update:pagination-and-sort'].pop()).toEqual([{ sort: 'nameDesc' }]);

				await userEvent.click(getByTestId('resources-list-sort-updated'));
				await waitAllPromises();
				expect(emitted()['update:pagination-and-sort'].pop()).toEqual([{ sort: 'lastUpdated' }]);

				await userEvent.click(getByTestId('resources-list-sort-updated'));
				await waitAllPromises();
				expect(emitted()['update:pagination-and-sort'].pop()).toEqual([{ sort: 'updatedAsc' }]);
			});

			it('sorts a date column oldest first', async () => {
				const { getAllByTestId, getByTestId } = renderComponent({
					props: {
						resources: [
							{
								...TEST_WORKFLOWS[0],
								name: 'Older',
								updatedAt: '2024-01-01T00:00:00.000Z',
							} as Resource,
							{
								...TEST_WORKFLOWS[1],
								name: 'Newer',
								updatedAt: '2025-01-01T00:00:00.000Z',
							} as Resource,
						],
						type: 'list-full',
						listColumns: sortableColumns,
						sortOptions: ['lastUpdated', 'updatedAsc', 'nameAsc', 'nameDesc'],
					},
					slots: {
						default:
							'<template #default="{ data }"><div data-test-id="row">{{ data.name }}</div></template>',
					},
				});
				await waitAllPromises();
				const names = () => getAllByTestId('row').map((row) => row.textContent?.trim());

				expect(names()).toEqual(['Newer', 'Older']);

				await userEvent.click(getByTestId('resources-list-sort-updated'));
				await waitAllPromises();
				expect(names()).toEqual(['Older', 'Newer']);
			});

			it('shows plain headings when the list cannot be sorted', async () => {
				const { queryByTestId } = renderComponent({
					props: {
						resources: TEST_WORKFLOWS,
						type: 'list-full',
						listColumns: sortableColumns,
						uiConfig: { searchEnabled: true, showFiltersDropdown: true, sortEnabled: false },
					},
				});
				await waitAllPromises();

				expect(queryByTestId('resources-list-sort-name')).not.toBeInTheDocument();
			});
		});

		it.each([
			{ name: 'prepended rows only', loadedCount: 2, shown: true },
			{ name: 'no rows', loadedCount: 0, shown: false },
		])('should show the column header for $name', async ({ loadedCount, shown }) => {
			const { queryByTestId } = renderComponent({
				props: {
					resources: [],
					type: 'list-paginated',
					totalItems: loadedCount,
					loadedCount,
					hasEmptyState: false,
					listColumns: [{ key: 'name', label: 'Name' }],
				},
			});
			await waitAllPromises();

			expect(queryByTestId('resources-list-header') !== null).toBe(shown);
		});
	});

	it('should display info text if filters are applied', async () => {
		const { getByTestId } = renderComponent({
			props: {
				resources: TEST_WORKFLOWS,
				type: 'list-paginated',
				uiConfig: {
					searchEnabled: true,
					showFiltersDropdown: true,
					sortEnabled: true,
				},
				filters: {
					search: '',
					homeProject: '',
					showArchived: true,
					testFilter: true,
				},
			},
		});

		await waitAllPromises();
		expect(getByTestId('resources-list-filters-applied-info')).toBeInTheDocument();
		expect(getByTestId('workflows-filter-reset')).toBeInTheDocument();
		expect(getByTestId('resources-list-filters-applied-info').textContent).toContain(
			'Some workflows may be hidden since filters are applied.',
		);
	});

	it('should display different info text if all applied filters display more results', async () => {
		const { getByTestId } = renderComponent({
			props: {
				resources: TEST_WORKFLOWS,
				type: 'list-paginated',
				uiConfig: {
					searchEnabled: true,
					showFiltersDropdown: true,
					sortEnabled: true,
				},
				filters: {
					search: '',
					homeProject: '',
					tags: [],
					showArchived: true,
				},
			},
		});

		await waitAllPromises();
		expect(getByTestId('resources-list-filters-applied-info')).toBeInTheDocument();
		expect(getByTestId('workflows-filter-reset')).toBeInTheDocument();
		expect(getByTestId('resources-list-filters-applied-info').textContent).toContain(
			'Filters are applied.',
		);
	});

	describe('with filters that a callout explains', () => {
		const renderWithFilters = (filters: Record<string, boolean | string | string[]>) =>
			renderComponent({
				props: {
					resources: TEST_WORKFLOWS,
					type: 'list-paginated',
					filters: { search: '', homeProject: '', ...filters },
					filtersExplainedByCallout: ['executionBlockedBy'],
				},
			});

		it('hides the info text when they are the only applied filters', async () => {
			const { getByTestId } = renderWithFilters({ executionBlockedBy: ['restrictedNode'] });

			await waitAllPromises();
			expect(getByTestId('resources-list-filters-applied-info')).not.toBeVisible();
		});

		it('shows the info text when another filter is applied too', async () => {
			const { getByTestId } = renderWithFilters({
				executionBlockedBy: ['restrictedNode'],
				tags: ['tag-1'],
			});

			await waitAllPromises();
			expect(getByTestId('resources-list-filters-applied-info')).toBeVisible();
		});
	});

	describe('uiConfig prop', () => {
		it('should not render search input when searchEnabled is false', () => {
			const { queryByTestId } = renderComponent({
				props: {
					resources: TEST_WORKFLOWS,
					type: 'list-paginated',
					uiConfig: {
						searchEnabled: false,
						showFiltersDropdown: true,
						sortEnabled: true,
					},
				},
			});

			expect(queryByTestId('resources-list-search')).not.toBeInTheDocument();
		});

		it('should render search input when searchEnabled is true', () => {
			const { getByTestId } = renderComponent({
				props: {
					resources: TEST_WORKFLOWS,
					type: 'list-paginated',
					uiConfig: {
						searchEnabled: true,
						showFiltersDropdown: true,
						sortEnabled: true,
					},
				},
			});

			expect(getByTestId('resources-list-search')).toBeInTheDocument();
		});

		it('should not render sort dropdown when sortEnabled is false', () => {
			const { queryByTestId } = renderComponent({
				props: {
					resources: TEST_WORKFLOWS,
					type: 'list-paginated',
					uiConfig: {
						searchEnabled: true,
						showFiltersDropdown: true,
						sortEnabled: false,
					},
				},
			});

			expect(queryByTestId('resources-list-sort')).not.toBeInTheDocument();
		});

		it('should render sort dropdown when sortEnabled is true', () => {
			const { getByTestId } = renderComponent({
				props: {
					resources: TEST_WORKFLOWS,
					type: 'list-paginated',
					uiConfig: {
						searchEnabled: true,
						showFiltersDropdown: true,
						sortEnabled: true,
					},
				},
			});

			expect(getByTestId('resources-list-sort')).toBeInTheDocument();
		});

		it('should render filters dropdown trigger when showFiltersDropdown is true', () => {
			const { getByTestId } = renderComponent({
				props: {
					resources: TEST_WORKFLOWS,
					type: 'list-paginated',
					uiConfig: {
						searchEnabled: true,
						showFiltersDropdown: true,
						sortEnabled: true,
					},
				},
			});

			// Check if filters dropdown trigger is rendered
			expect(getByTestId('resources-list-filters-trigger')).toBeInTheDocument();
		});

		it('should not render filters dropdown section when showFiltersDropdown is false', () => {
			const { queryByTestId } = renderComponent({
				props: {
					resources: TEST_WORKFLOWS,
					type: 'list-paginated',
					uiConfig: {
						searchEnabled: true,
						showFiltersDropdown: false,
						sortEnabled: true,
					},
				},
			});

			// The filters dropdown trigger should not be rendered
			expect(queryByTestId('resources-list-filters-trigger')).not.toBeInTheDocument();
		});

		it('should respect all uiConfig options when all are disabled', () => {
			const { queryByTestId } = renderComponent({
				props: {
					resources: TEST_WORKFLOWS,
					type: 'list-paginated',
					uiConfig: {
						searchEnabled: false,
						showFiltersDropdown: false,
						sortEnabled: false,
					},
				},
			});

			expect(queryByTestId('resources-list-search')).not.toBeInTheDocument();
			expect(queryByTestId('resources-list-sort')).not.toBeInTheDocument();
		});

		it('should respect all uiConfig options when all are enabled', () => {
			const { getByTestId } = renderComponent({
				props: {
					resources: TEST_WORKFLOWS,
					type: 'list-paginated',
					uiConfig: {
						searchEnabled: true,
						showFiltersDropdown: true,
						sortEnabled: true,
					},
				},
			});

			expect(getByTestId('resources-list-search')).toBeInTheDocument();
			expect(getByTestId('resources-list-sort')).toBeInTheDocument();
			expect(getByTestId('resources-list-filters-trigger')).toBeInTheDocument();
		});
	});
});
