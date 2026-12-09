import { createComponentRenderer } from '@/__tests__/render';
import { createEvent, fireEvent, screen, waitFor } from '@testing-library/vue';
import { vi } from 'vitest';
import ResourceLocatorDropdown from './ResourceLocatorDropdown.vue';
import type { INodeParameterResourceLocator } from 'n8n-workflow';
import type { IResourceLocatorResultExpanded } from '@/Interface';

const mockResources: IResourceLocatorResultExpanded[] = [
	{
		name: 'Workflow 1',
		value: 'workflow-1',
		url: '/workflow/workflow-1',
	},
	{
		name: 'Workflow 2',
		value: 'workflow-2',
		url: '/workflow/workflow-2',
	},
];

const mockModelValue: INodeParameterResourceLocator = {
	__rl: true,
	value: 'workflow-1',
	mode: 'list',
	cachedResultName: 'Workflow 1',
	cachedResultUrl: '/workflow/workflow-1',
};

const renderComponent = createComponentRenderer(ResourceLocatorDropdown, {
	props: {
		show: true,
		resources: mockResources,
		modelValue: mockModelValue,
	},
});

describe('ResourceLocatorDropdown', () => {
	beforeEach(() => {
		vi.useRealTimers();
	});

	it('should show search required message even when loading', () => {
		renderComponent({
			props: {
				show: true,
				filterRequired: true,
				filter: '',
				loading: true,
				resources: [],
			},
		});

		expect(screen.getByText('Enter a search term to show results')).toBeInTheDocument();
	});

	it('prevents the default Enter action when adding a resource from the search field', async () => {
		const { emitted } = renderComponent({
			props: { filterable: true, allowNewResources: { label: 'Add resource' } },
		});
		const search = screen.getByTestId('rlc-search');
		const event = createEvent.keyDown(search, { key: 'Enter' });

		await fireEvent(search, event);

		expect(event.defaultPrevented).toBe(true);
		expect(emitted('addResourceClick')).toEqual([[]]);
	});

	describe('slow loading hint', () => {
		it('should show slow loading hint when loading and showSlowLoadNotice is true', () => {
			const slowLoadNotice = 'This is taking longer than expected. Please wait...';

			renderComponent({
				props: {
					show: true,
					loading: true,
					resources: [],
					slowLoadNotice,
					showSlowLoadNotice: true,
				},
			});

			expect(screen.getByText(slowLoadNotice)).toBeInTheDocument();
		});

		it('should not show slow loading hint when loading but showSlowLoadNotice is false', () => {
			const slowLoadNotice = 'This is taking longer than expected. Please wait...';

			renderComponent({
				props: {
					show: true,
					loading: true,
					resources: [],
					slowLoadNotice,
					showSlowLoadNotice: false,
				},
			});

			expect(screen.queryByText(slowLoadNotice)).not.toBeInTheDocument();
		});

		it('should not show slow loading hint when not loading', () => {
			const slowLoadNotice = 'This is taking longer than expected. Please wait...';

			renderComponent({
				props: {
					show: true,
					loading: false,
					resources: mockResources,
					slowLoadNotice,
					showSlowLoadNotice: true,
				},
			});

			expect(screen.queryByText(slowLoadNotice)).not.toBeInTheDocument();
		});

		it('should not show slow loading hint when slowLoadNotice is not provided', () => {
			renderComponent({
				props: {
					show: true,
					loading: true,
					resources: [],
					showSlowLoadNotice: true,
				},
			});

			// Just verify there's no hint text (we can't test for specific text since none is provided)
			const hintContainer = document.querySelector('[class*="slowLoadNoticeContainer"]');
			expect(hintContainer).not.toBeInTheDocument();
		});
	});

	describe('cached result display', () => {
		it('should show cached result when selected item is not in resources list', async () => {
			vi.useFakeTimers();

			const cachedModelValue: INodeParameterResourceLocator = {
				__rl: true,
				value: 'workflow-cached',
				mode: 'list',
				cachedResultName: 'Cached Workflow',
				cachedResultUrl: '/workflow/workflow-cached',
			};

			renderComponent({
				props: {
					show: true,
					resources: mockResources, // doesn't contain workflow-cached
					modelValue: cachedModelValue,
				},
			});

			expect(screen.getByText('Cached Workflow')).toBeInTheDocument();

			// Find the cached workflow item and hover to show the link icon
			const cachedItem = screen.getByText('Cached Workflow').closest('[data-test-id="rlc-item"]');
			expect(cachedItem).toBeInTheDocument();

			if (cachedItem) {
				await fireEvent.mouseEnter(cachedItem);

				// Fast-forward time by 250ms to trigger the hover timeout
				await vi.advanceTimersByTimeAsync(250);

				// Verify the external link icon is present after hover
				const linkIcon = cachedItem.querySelector('svg[data-icon="external-link"]');
				expect(linkIcon).toBeInTheDocument();
			}
		});

		it('should prioritize actual resource over cached when both exist', () => {
			const modelValue: INodeParameterResourceLocator = {
				__rl: true,
				value: 'workflow-1',
				mode: 'list',
				cachedResultName: 'Cached Name',
				cachedResultUrl: '/cached-url',
			};

			renderComponent({
				props: {
					show: true,
					resources: mockResources,
					modelValue,
				},
			});

			// Should show the actual resource name, not cached
			expect(screen.getByText('Workflow 1')).toBeInTheDocument();
			expect(screen.queryByText('Cached Name')).not.toBeInTheDocument();
		});
	});

	describe('opening a result link', () => {
		async function clickCachedResultLink(cachedResultUrl: string) {
			vi.useFakeTimers();

			const cachedModelValue: INodeParameterResourceLocator = {
				__rl: true,
				value: 'workflow-cached',
				mode: 'list',
				cachedResultName: 'Cached Workflow',
				cachedResultUrl,
			};

			renderComponent({
				props: {
					show: true,
					resources: mockResources, // doesn't contain workflow-cached
					modelValue: cachedModelValue,
				},
			});

			const cachedItem = screen.getByText('Cached Workflow').closest('[data-test-id="rlc-item"]');

			await fireEvent.mouseEnter(cachedItem as Element);
			await vi.advanceTimersByTimeAsync(250);

			const linkIcon = cachedItem?.querySelector('svg[data-icon="external-link"]');
			expect(linkIcon).toBeInTheDocument();

			await fireEvent.click(linkIcon as Element);
		}

		it('should open an http(s) result url with noopener,noreferrer', async () => {
			const windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

			await clickCachedResultLink('https://example.com/resource');

			expect(windowOpenSpy).toHaveBeenCalledWith(
				'https://example.com/resource',
				'_blank',
				'noopener,noreferrer',
			);

			windowOpenSpy.mockRestore();
		});

		it('should not open a result url with a disallowed scheme', async () => {
			const windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

			await clickCachedResultLink('javascript:alert(document.domain)');

			expect(windowOpenSpy).not.toHaveBeenCalled();

			windowOpenSpy.mockRestore();
		});
	});

	describe('model value handling', () => {
		it('should compare values correctly for selection highlighting', () => {
			const modelValue: INodeParameterResourceLocator = {
				__rl: true,
				value: 'workflow-2',
				mode: 'list',
			};

			renderComponent({
				props: {
					show: true,
					resources: mockResources,
					modelValue,
				},
			});

			// Find the item containing "Workflow 2" and check that it's selected
			const selectedItem = screen.getByText('Workflow 2').closest('[data-test-id="rlc-item"]');
			expect(selectedItem).toHaveClass('selected');

			// Find the item containing "Workflow 1" and check that it's not selected
			const unselectedItem = screen.getByText('Workflow 1').closest('[data-test-id="rlc-item"]');
			expect(unselectedItem).not.toHaveClass('selected');
		});
	});

	describe('filtering behavior', () => {
		it('should emit filter event when filter input changes', async () => {
			const wrapper = renderComponent({
				props: {
					show: true,
					resources: mockResources,
					filterable: true,
				},
			});

			const filterInput = screen.getByTestId('rlc-search');
			await fireEvent.update(filterInput, 'test search');

			expect(wrapper.emitted().filter).toEqual([['test search']]);
		});
	});

	describe('resource selection', () => {
		it('should emit update:modelValue with correct value when resource is clicked', async () => {
			const wrapper = renderComponent({
				props: {
					show: true,
					resources: mockResources,
				},
			});

			const secondItem = screen.getByText('Workflow 2').closest('[data-test-id="rlc-item"]');
			if (secondItem) {
				await fireEvent.click(secondItem);
			}

			expect(wrapper.emitted()['update:modelValue']).toEqual([['workflow-2']]);
		});
	});

	describe('pagination', () => {
		it('should trigger onResultsEnd handler when scrolling to bottom with pagination', async () => {
			// Generate multiple pages of mock data (enough to require scrolling)
			const manyResources: IResourceLocatorResultExpanded[] = Array.from(
				{ length: 50 },
				(_, i) => ({
					name: `Workflow ${i + 1}`,
					value: `workflow-${i + 1}`,
					url: `/workflow/workflow-${i + 1}`,
				}),
			);

			const wrapper = renderComponent({
				props: {
					show: true,
					resources: manyResources,
					hasMore: true, // Indicates there are more items to load
					loading: false,
				},
			});

			const resultsContainer = screen
				.getByTestId('resource-locator-dropdown')
				.querySelector('[class*="container"]') as HTMLDivElement;
			expect(resultsContainer).toBeInTheDocument();

			// Mock scroll to bottom - simulate scrolling to the end
			Object.defineProperty(resultsContainer, 'scrollTop', {
				writable: true,
				value: resultsContainer.scrollHeight - resultsContainer.offsetHeight,
			});

			// Trigger scroll event
			await fireEvent.scroll(resultsContainer);

			// Verify loadMore event was emitted
			expect(wrapper.emitted().loadMore).toHaveLength(1);
		});

		it('should not trigger loadMore when already loading', async () => {
			const wrapper = renderComponent({
				props: {
					show: true,
					resources: [],
					hasMore: true,
					loading: true, // Currently loading
				},
			});

			const resultsContainer = screen
				.getByTestId('resource-locator-dropdown')
				.querySelector('[class*="container"]') as HTMLDivElement;

			// Mock scroll to bottom
			Object.defineProperty(resultsContainer, 'scrollTop', {
				writable: true,
				value: resultsContainer.scrollHeight - resultsContainer.offsetHeight,
			});

			await fireEvent.scroll(resultsContainer);

			// Should not emit loadMore when loading
			expect(wrapper.emitted().loadMore).toBeUndefined();
		});

		it('should not trigger loadMore when no more items available', async () => {
			const wrapper = renderComponent({
				props: {
					show: true,
					resources: [],
					hasMore: false, // No more items to load
					loading: false,
				},
			});

			const resultsContainer = screen
				.getByTestId('resource-locator-dropdown')
				.querySelector('[class*="container"]') as HTMLDivElement;

			// Mock scroll to bottom
			Object.defineProperty(resultsContainer, 'scrollTop', {
				writable: true,
				value: resultsContainer.scrollHeight - resultsContainer.offsetHeight,
			});

			await fireEvent.scroll(resultsContainer);

			// Should not emit loadMore when hasMore is false
			expect(wrapper.emitted().loadMore).toBeUndefined();
		});

		describe('auto-loading when list is not scrollable', () => {
			it('should emit loadMore when list is not scrollable but hasMore is true', async () => {
				vi.useFakeTimers();

				const fewResources: IResourceLocatorResultExpanded[] = [
					{
						name: 'Workflow 1',
						value: 'workflow-1',
						url: '/workflow/workflow-1',
					},
					{
						name: 'Workflow 2',
						value: 'workflow-2',
						url: '/workflow/workflow-2',
					},
				];

				const props = {
					show: true,
					resources: fewResources,
					hasMore: false,
					loading: false,
					filter: '',
				};

				const wrapper = renderComponent({ props });

				const resultsContainer = await waitFor(
					() =>
						wrapper.container
							.querySelector('[data-test-id="resource-locator-dropdown"]')
							?.querySelector('[class*="container"]') as HTMLDivElement,
				);

				Object.defineProperty(resultsContainer, 'scrollHeight', {
					value: 100,
					writable: true,
				});
				Object.defineProperty(resultsContainer, 'clientHeight', {
					value: 100,
					writable: true,
				});

				await wrapper.rerender({ ...props, hasMore: true });

				await vi.advanceTimersByTimeAsync(500);
				expect(wrapper.emitted().loadMore).toBeDefined();
				expect(wrapper.emitted().loadMore).toHaveLength(1);

				vi.useRealTimers();
			});

			it('should not emit loadMore when list is scrollable even if hasMore is true', async () => {
				vi.useFakeTimers();

				const fewResources: IResourceLocatorResultExpanded[] = [
					{
						name: 'Workflow 1',
						value: 'workflow-1',
						url: '/workflow/workflow-1',
					},
					{
						name: 'Workflow 2',
						value: 'workflow-2',
						url: '/workflow/workflow-2',
					},
				];

				const props = {
					show: true,
					resources: fewResources,
					hasMore: false,
					loading: false,
					filter: '',
				};

				const wrapper = renderComponent({ props });

				const resultsContainer = await waitFor(
					() =>
						wrapper.container
							.querySelector('[data-test-id="resource-locator-dropdown"]')
							?.querySelector('[class*="container"]') as HTMLDivElement,
				);

				Object.defineProperty(resultsContainer, 'scrollHeight', {
					value: 150,
					writable: true,
				});
				Object.defineProperty(resultsContainer, 'clientHeight', {
					value: 100,
					writable: true,
				});

				await wrapper.rerender({ ...props, hasMore: true });

				await vi.advanceTimersByTimeAsync(500);

				expect(wrapper.emitted().loadMore).toBeUndefined();

				vi.useRealTimers();
			});

			it('should not emit loadMore when filter is present', async () => {
				vi.useFakeTimers();

				const fewResources: IResourceLocatorResultExpanded[] = [
					{
						name: 'Workflow 1',
						value: 'workflow-1',
						url: '/workflow/workflow-1',
					},
					{
						name: 'Workflow 2',
						value: 'workflow-2',
						url: '/workflow/workflow-2',
					},
				];

				const props = {
					show: true,
					resources: fewResources,
					hasMore: false,
					loading: false,
					filter: 'search',
				};

				const wrapper = renderComponent({ props });

				const resultsContainer = await waitFor(
					() =>
						wrapper.container
							.querySelector('[data-test-id="resource-locator-dropdown"]')
							?.querySelector('[class*="container"]') as HTMLDivElement,
				);

				Object.defineProperty(resultsContainer, 'scrollHeight', {
					value: 100,
					writable: true,
				});
				Object.defineProperty(resultsContainer, 'clientHeight', {
					value: 100,
					writable: true,
				});

				await wrapper.rerender({ ...props, hasMore: true });

				await vi.advanceTimersByTimeAsync(500);
				expect(wrapper.emitted().loadMore).toBeUndefined();

				vi.useRealTimers();
			});

			it('should not emit loadMore when loading', async () => {
				vi.useFakeTimers();

				const fewResources: IResourceLocatorResultExpanded[] = [
					{
						name: 'Workflow 1',
						value: 'workflow-1',
						url: '/workflow/workflow-1',
					},
					{
						name: 'Workflow 2',
						value: 'workflow-2',
						url: '/workflow/workflow-2',
					},
				];

				const props = {
					show: true,
					resources: fewResources,
					hasMore: false,
					loading: true,
				};

				const wrapper = renderComponent({ props });

				const resultsContainer = await waitFor(
					() =>
						wrapper.container
							.querySelector('[data-test-id="resource-locator-dropdown"]')
							?.querySelector('[class*="container"]') as HTMLDivElement,
				);

				Object.defineProperty(resultsContainer, 'scrollHeight', {
					value: 100,
					writable: true,
				});
				Object.defineProperty(resultsContainer, 'clientHeight', {
					value: 100,
					writable: true,
				});

				await wrapper.rerender({ ...props, hasMore: true });

				await vi.advanceTimersByTimeAsync(500);
				expect(wrapper.emitted().loadMore).toBeUndefined();

				vi.useRealTimers();
			});
		});
	});
});
