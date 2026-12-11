import type { InsightsByWorkflow } from '@n8n/api-types';
import { createComponentRenderer, useEmitters } from '@n8n/frontend-test-utils';
import { loadLanguage, setLanguage, type LocaleMessages } from '@n8n/i18n';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { screen, within } from '@testing-library/vue';
import { vi } from 'vitest';

import InsightsTableWorkflows from './InsightsTableWorkflows.vue';

const { emitters, addEmitter } = useEmitters<'n8nDataTableServer'>();

const mockTelemetry = {
	track: vi.fn(),
};
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => mockTelemetry,
}));

vi.mock('@n8n/design-system/legacy', async (importOriginal) => {
	const original = await importOriginal<object>();
	return {
		...original,
		// A plain options object, not `defineComponent`. This factory is hoisted above the
		// imports and runs while `@n8n/frontend-test-utils` is still initialising — it reaches
		// design-system through its renderer — so calling anything imported from `vue` here
		// throws a TDZ error on an import that has not been evaluated yet.
		N8nDataTableServer: {
			props: {
				headers: { type: Array, required: true },
				items: { type: Array, required: true },
				itemsLength: { type: Number, required: true },
				sortBy: { type: Array },
				page: { type: Number },
				itemsPerPage: { type: Number },
			},
			setup(_: unknown, { emit }: { emit: (event: string, ...args: unknown[]) => void }) {
				addEmitter('n8nDataTableServer', emit);
			},
			template: `
				<div data-test-id="insights-table">
					<div class="table-header">
						<div v-for="header in headers" :key="header.key">
							<button
								v-if="!header.disableSort"
								:data-test-id="'sort-' + header.key"
								@click="$emit('update:sortBy', [{ id: header.key, desc: false }])"
							>
								{{ header.title }}
							</button>
							<span v-else :data-test-id="'header-' + header.key">
								{{ header.title }}
							</span>
						</div>
					</div>
					<div v-for="item in items" :key="item.workflowId"
							 :data-test-id="'workflow-row-' + item.workflowId">
						<div v-for="header in headers" :key="header.key">
							<slot :name="'item.' + header.key" :item="item"
										:value="header.value ? header.value(item) : item[header.key]">
								<span v-if="header.value">{{ header.value(item) }}</span>
								<span v-else>{{ item[header.key] }}</span>
							</slot>
						</div>
					</div>
					<slot name="cover" />
				</div>`,
		},
	};
});

const mockInsightsData: InsightsByWorkflow = {
	count: 2,
	data: [
		{
			workflowId: 'workflow-1',
			workflowName: 'Test Workflow 1',
			hasReadAccess: true,
			total: 100,
			failed: 5,
			failureRate: 0.05,
			timeSaved: 3600,
			averageRunTime: 1200,
			projectName: 'Test Project 1',
			projectId: 'project-1',
			succeeded: 95,
			runTime: 114000,
		},
		{
			workflowId: 'workflow-2',
			workflowName: 'Test Workflow 2 With Very Long Name That Should Be Truncated',
			hasReadAccess: true,
			total: 50,
			failed: 0,
			failureRate: 0,
			timeSaved: 0,
			averageRunTime: 800,
			projectName: '',
			projectId: 'project-2',
			succeeded: 50,
			runTime: 40000,
		},
	],
};

let renderComponent: ReturnType<typeof createComponentRenderer>;

describe('InsightsTableWorkflows', () => {
	// The paywall is a `defineAsyncComponent`, and its module pulls `@n8n/stores` in
	// from source. Resolving that inside the assertion made the test a race against a
	// wall clock: ~1.3s locally, over the 3s budget on a CI runner. Loading it here
	// puts the cost in a hook and leaves the loader hitting the module cache, so the
	// assertion no longer depends on how fast the machine is.
	beforeAll(async () => {
		await import('../InsightsPaywall.vue');
	}, 60000);

	beforeEach(() => {
		renderComponent = createComponentRenderer(InsightsTableWorkflows, {
			pinia: createTestingPinia(),
			props: {
				data: mockInsightsData,
				loading: false,
				isDashboardEnabled: true, // Default to true for basic tests
			},
			global: {
				stubs: {
					RouterLink: {
						template: '<a><slot /></a>',
					},
				},
			},
		});
	});

	afterEach(() => {
		vi.clearAllMocks();
		setLanguage('en');
	});

	describe('basic rendering', () => {
		it('should show the workflow name header in the active locale', () => {
			loadLanguage('fr', { 'insights.dashboard.table.name': 'Nom' } as unknown as LocaleMessages);

			renderComponent();

			expect(screen.getByTestId('sort-workflowName')).toHaveTextContent('Nom');
		});

		it('should display the correct heading', () => {
			renderComponent();

			expect(screen.getByRole('heading', { name: 'Breakdown by workflow' })).toBeInTheDocument();
		});

		it('should render workflow data in table rows', () => {
			renderComponent();

			expect(screen.getByTestId('workflow-row-workflow-1')).toBeInTheDocument();
			expect(screen.getByTestId('workflow-row-workflow-2')).toBeInTheDocument();
		});
	});

	describe('data display', () => {
		it('should display formatted numbers for total and failed columns', () => {
			renderComponent();

			const row1 = screen.getByTestId('workflow-row-workflow-1');
			expect(within(row1).getByText('100')).toBeInTheDocument();
			expect(within(row1).getByText('5')).toBeInTheDocument();

			const row2 = screen.getByTestId('workflow-row-workflow-2');
			expect(within(row2).getByText('50')).toBeInTheDocument();
			expect(within(row2).getByText('0')).toBeInTheDocument();
		});

		it('should handle large numbers with locale formatting', () => {
			const largeNumberData = {
				...mockInsightsData,
				data: [
					{
						...mockInsightsData.data[0],
						total: 1000000,
						failed: 50000,
					},
				],
			};

			renderComponent({
				props: {
					data: largeNumberData,
					loading: false,
					isDashboardEnabled: true,
				},
			});

			const row = screen.getByTestId('workflow-row-workflow-1');
			expect(within(row).getByText('1,000,000')).toBeInTheDocument();
			expect(within(row).getByText('50,000')).toBeInTheDocument();
		});
	});

	describe('template slots', () => {
		describe('workflowName slot', () => {
			it('should render workflow name with tooltip', () => {
				renderComponent();

				const row1 = screen.getByTestId('workflow-row-workflow-1');
				expect(within(row1).getByText('Test Workflow 1')).toBeInTheDocument();
			});

			it('should track telemetry on workflow name click', async () => {
				const user = userEvent.setup();
				renderComponent();

				const row1 = screen.getByTestId('workflow-row-workflow-1');
				const workflowLink = within(row1).getByText('Test Workflow 1');
				await user.click(workflowLink);

				expect(mockTelemetry.track).toHaveBeenCalledWith(
					'User clicked on workflow from insights table',
					{
						workflow_id: 'workflow-1',
					},
				);
			});

			it('should render workflow name as a link when the user has access', () => {
				renderComponent();

				const row1 = screen.getByTestId('workflow-row-workflow-1');
				expect(within(row1).getByText('Test Workflow 1').closest('a')).not.toBeNull();
			});

			it('should render workflow name as static text without a link when the user has no access', () => {
				const noAccessData: InsightsByWorkflow = {
					count: 1,
					data: [{ ...mockInsightsData.data[0], hasReadAccess: false }],
				};

				renderComponent({
					props: { data: noAccessData, loading: false, isDashboardEnabled: true },
				});

				const row1 = screen.getByTestId('workflow-row-workflow-1');
				const name = within(row1).getByText('Test Workflow 1');
				expect(name).toBeInTheDocument();
				expect(name.closest('a')).toBeNull();
			});

			it('should not track telemetry when clicking a workflow the user cannot access', async () => {
				const user = userEvent.setup();
				const noAccessData: InsightsByWorkflow = {
					count: 1,
					data: [{ ...mockInsightsData.data[0], hasReadAccess: false }],
				};

				renderComponent({
					props: { data: noAccessData, loading: false, isDashboardEnabled: true },
				});

				const row1 = screen.getByTestId('workflow-row-workflow-1');
				await user.click(within(row1).getByText('Test Workflow 1'));

				expect(mockTelemetry.track).not.toHaveBeenCalledWith(
					'User clicked on workflow from insights table',
					expect.anything(),
				);
			});
		});

		describe('timeSaved slot', () => {
			it('should show estimate link when timeSaved is 0', () => {
				renderComponent();

				const row2 = screen.getByTestId('workflow-row-workflow-2');
				expect(within(row2).getByText('Estimate')).toBeInTheDocument();
			});

			it('should show formatted value when timeSaved exists', () => {
				renderComponent();

				// The actual formatted value will be processed by the utility functions
				// We just verify the slot is rendered with the item that has timeSaved
				const row1 = screen.getByTestId('workflow-row-workflow-1');
				expect(row1).toBeInTheDocument();
			});
		});

		describe('projectName slot', () => {
			it('should render project name with tooltip when projectName exists', () => {
				renderComponent();

				const row1 = screen.getByTestId('workflow-row-workflow-1');
				expect(within(row1).getByText('Test Project 1')).toBeInTheDocument();
			});

			it('should render dash when projectName is null', () => {
				renderComponent();

				const row2 = screen.getByTestId('workflow-row-workflow-2');
				expect(within(row2).getByText('-')).toBeInTheDocument();
			});
		});
	});

	describe('event delegation', () => {
		it('should delegate update:options event from N8nDataTableServer', () => {
			const { emitted } = renderComponent();

			const updateOptions = {
				page: 1,
				itemsPerPage: 20,
				sortBy: [{ id: 'workflowName', desc: false }],
			};

			emitters.n8nDataTableServer.emit('update:options', updateOptions);

			expect(emitted()).toHaveProperty('update:options');
			expect(emitted()['update:options'][0]).toEqual([updateOptions]);
		});
	});

	describe('telemetry tracking', () => {
		it('should track sort changes with correct payload', async () => {
			const { rerender } = renderComponent();

			// Simulate sortBy change
			await rerender({
				sortBy: [{ id: 'total', desc: true }],
			});

			expect(mockTelemetry.track).toHaveBeenCalledWith('User sorted insights table', {
				sorted_by: [
					{
						id: 'total',
						desc: true,
						label: 'Prod. executions',
					},
				],
			});
		});

		it('should handle empty sortBy array', async () => {
			const { rerender } = renderComponent();

			// Simulate sortBy change to empty array
			await rerender({
				sortBy: [],
			});

			expect(mockTelemetry.track).toHaveBeenCalledWith('User sorted insights table', {
				sorted_by: [],
			});
		});
	});

	describe('edge cases', () => {
		it('should handle empty data array', () => {
			const emptyData = { count: 0, data: [] };

			renderComponent = createComponentRenderer(InsightsTableWorkflows, {
				pinia: createTestingPinia(),
				props: {
					data: emptyData,
					loading: false,
				},
			});

			renderComponent();

			expect(screen.getByTestId('insights-table')).toBeInTheDocument();
			expect(screen.queryByTestId('workflow-row-workflow-1')).not.toBeInTheDocument();
		});

		it('should handle loading state', () => {
			renderComponent = createComponentRenderer(InsightsTableWorkflows, {
				pinia: createTestingPinia(),
				props: {
					data: mockInsightsData,
					loading: true,
				},
			});

			renderComponent();

			expect(screen.getByTestId('insights-table')).toBeInTheDocument();
		});

		it('should handle missing optional props', () => {
			renderComponent = createComponentRenderer(InsightsTableWorkflows, {
				pinia: createTestingPinia(),
				props: {
					data: mockInsightsData,
					// loading prop omitted
				},
			});

			renderComponent();

			expect(screen.getByTestId('insights-table')).toBeInTheDocument();
		});
	});

	describe('paywall functionality', () => {
		it('should not display paywall when dashboard is enabled', () => {
			renderComponent = createComponentRenderer(InsightsTableWorkflows, {
				pinia: createTestingPinia(),
				props: {
					data: mockInsightsData,
					loading: false,
					isDashboardEnabled: true,
				},
			});

			renderComponent();

			expect(
				screen.queryByRole('heading', { name: 'Upgrade to access more detailed insights' }),
			).not.toBeInTheDocument();
		});

		it('should render paywall cover when dashboard is not enabled', async () => {
			const { container } = renderComponent({
				props: {
					data: mockInsightsData,
					loading: false,
					isDashboardEnabled: false,
				},
			});

			// Verify sample data is used instead of real data
			expect(screen.getByTestId('workflow-row-sample-workflow-1')).toBeInTheDocument();
			expect(screen.queryByTestId('workflow-row-workflow-1')).not.toBeInTheDocument();

			// Wait for the blurryCover div that contains the paywall to be present
			await screen.findByTestId('insights-table');
			const blurryCover = container.querySelector('[class*="blurryCover"]');
			expect(blurryCover).toBeInTheDocument();

			// Wait for the async paywall component to load and render
			// The paywall text should appear once the component loads
			// The module is already loaded (see `beforeAll`), so this waits only for the
			// async component to swap in — a tick, not a transform.
			const paywallText = await screen.findByText('Upgrade to access more detailed insights');
			expect(paywallText).toBeInTheDocument();
		});

		it('should use sample data when dashboard is not enabled', () => {
			renderComponent({
				props: {
					data: mockInsightsData,
					loading: false,
					isDashboardEnabled: false,
				},
			});

			// Should render sample workflows instead of actual data
			expect(screen.getByTestId('workflow-row-sample-workflow-1')).toBeInTheDocument();
			expect(screen.getByTestId('workflow-row-sample-workflow-2')).toBeInTheDocument();
			// Should not render the original test data
			expect(screen.queryByTestId('workflow-row-workflow-1')).not.toBeInTheDocument();
			expect(screen.queryByTestId('workflow-row-workflow-2')).not.toBeInTheDocument();
		});

		it('should disable sorting when dashboard is not enabled', () => {
			renderComponent({
				props: {
					data: mockInsightsData,
					loading: false,
					isDashboardEnabled: false,
				},
			});

			// When sorting is disabled, columns should not have clickable sort buttons
			expect(screen.queryByTestId('sort-workflowName')).not.toBeInTheDocument();
			expect(screen.queryByTestId('sort-total')).not.toBeInTheDocument();
			expect(screen.queryByTestId('sort-failed')).not.toBeInTheDocument();
			expect(screen.queryByTestId('sort-failureRate')).not.toBeInTheDocument();
			expect(screen.queryByTestId('sort-timeSaved')).not.toBeInTheDocument();
			expect(screen.queryByTestId('sort-averageRunTime')).not.toBeInTheDocument();

			// Headers should be present as non-clickable elements
			expect(screen.getByTestId('header-workflowName')).toBeInTheDocument();
			expect(screen.getByTestId('header-total')).toBeInTheDocument();
			expect(screen.getByTestId('header-failed')).toBeInTheDocument();
			expect(screen.getByTestId('header-failureRate')).toBeInTheDocument();
			expect(screen.getByTestId('header-timeSaved')).toBeInTheDocument();
			expect(screen.getByTestId('header-averageRunTime')).toBeInTheDocument();
			// projectName is always disabled
			expect(screen.getByTestId('header-projectName')).toBeInTheDocument();
		});

		it('should enable sorting when dashboard is enabled', () => {
			renderComponent();

			// When sorting is enabled, most columns should have clickable sort buttons
			expect(screen.getByTestId('sort-workflowName')).toBeInTheDocument();
			expect(screen.getByTestId('sort-total')).toBeInTheDocument();
			expect(screen.getByTestId('sort-failed')).toBeInTheDocument();
			expect(screen.getByTestId('sort-failureRate')).toBeInTheDocument();
			expect(screen.getByTestId('sort-timeSaved')).toBeInTheDocument();
			expect(screen.getByTestId('sort-averageRunTime')).toBeInTheDocument();

			// projectName is always disabled (non-clickable)
			expect(screen.getByTestId('header-projectName')).toBeInTheDocument();
			expect(screen.queryByTestId('sort-projectName')).not.toBeInTheDocument();
		});

		it('should trigger sort when clicking on sortable column header', async () => {
			const { emitted } = renderComponent();

			const sortButton = screen.getByTestId('sort-workflowName');
			await userEvent.click(sortButton);

			expect(emitted()['update:sortBy']).toEqual([[[{ id: 'workflowName', desc: false }]]]);
		});
	});
});
