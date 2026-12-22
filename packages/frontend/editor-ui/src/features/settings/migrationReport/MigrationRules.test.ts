import { createTestingPinia } from '@pinia/testing';
import { fireEvent, screen, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore, getTooltip, hoverTooltipTrigger } from '@/__tests__/utils';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useRBACStore } from '@n8n/stores/rbac.store';
import MigrationRules from './MigrationRules.vue';
import * as breakingChangesApi from '@n8n/rest-api-client/api/breaking-changes';
import type { BreakingChangeLightReportResult } from '@n8n/api-types';

vi.mock('@n8n/api-types', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/api-types')>()),
	MIGRATION_REPORT_TARGET_VERSION: 'v3',
}));

vi.mock('@n8n/rest-api-client/api/breaking-changes', () => ({
	getReport: vi.fn(),
	refreshReport: vi.fn(),
	exportReport: vi.fn(),
}));

const { saveAs, showError } = vi.hoisted(() => ({
	saveAs: vi.fn(),
	showError: vi.fn(),
}));

vi.mock('file-saver', () => ({ saveAs }));

vi.mock('@n8n/composables/useToast', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useToast: () => ({ showError }),
}));

let rootStore: ReturnType<typeof mockedStore<typeof useRootStore>>;
let rbacStore: ReturnType<typeof mockedStore<typeof useRBACStore>>;
let renderComponent: ReturnType<typeof createComponentRenderer>;

const mockWorkflowIssue = {
	ruleId: 'rule-1',
	ruleTitle: 'Test Rule 1',
	ruleDescription: 'This is a test rule description',
	ruleImpact: 'executionsFail' as const,
	ruleDocumentationUrl: 'https://docs.example.com/rule-1',
	recommendations: [
		{
			action: 'Update the node',
			description: 'Please update to the latest version',
		},
	],
	migratable: false,
	nbAffectedWorkflows: 5,
	nbWontFixWorkflows: 0,
};

const mockInstanceIssue = {
	ruleId: 'rule-2',
	ruleTitle: 'Instance Rule 1',
	ruleDescription: 'This is an instance rule description',
	ruleImpact: 'behaviorChanges' as const,
	ruleDocumentationUrl: 'https://docs.example.com/rule-2',
	recommendations: [
		{
			action: 'Update configuration',
			description: 'Update your instance configuration',
		},
	],
	migratable: false,
	instanceIssues: [
		{
			title: 'Configuration issue',
			description: 'This is a configuration issue',
			level: 'warning' as const,
		},
	],
};

const mockReport: BreakingChangeLightReportResult = {
	report: {
		generatedAt: new Date('2024-01-01'),
		targetVersion: '2.0.0',
		currentVersion: '1.0.0',
		workflowResults: [mockWorkflowIssue],
		instanceResults: [mockInstanceIssue],
	},
	totalWorkflows: 10,
	totalAffectedWorkflows: 5,
	shouldCache: true,
};

// Helper function to create a mock report with proper structure
const createMockReport = (
	overrides: Partial<BreakingChangeLightReportResult> = {},
): BreakingChangeLightReportResult => {
	return {
		report: {
			generatedAt: new Date('2024-01-01'),
			targetVersion: '2.0.0',
			currentVersion: '1.0.0',
			workflowResults: [],
			instanceResults: [],
			...overrides.report,
		},
		totalWorkflows: 10,
		totalAffectedWorkflows: 0,
		shouldCache: true,
		...overrides,
	};
};

describe('MigrationRules', () => {
	beforeEach(() => {
		renderComponent = createComponentRenderer(MigrationRules, {
			pinia: createTestingPinia(),
		});

		rootStore = mockedStore(useRootStore);
		rootStore.restApiContext = {
			baseUrl: 'http://localhost:5678',
			pushRef: 'test-push-ref',
		};
		// By default the user can edit every workflow, so the page shows the whole instance.
		rbacStore = mockedStore(useRBACStore);
		rbacStore.hasScope.mockReturnValue(true);

		vi.mocked(breakingChangesApi.getReport).mockResolvedValue(mockReport);
		vi.mocked(breakingChangesApi.refreshReport).mockResolvedValue(mockReport);
	});

	afterEach(() => {
		vi.clearAllMocks();
		vi.useRealTimers();
	});

	describe('initial rendering and loading', () => {
		it('should set the document title', () => {
			document.title = '';
			renderComponent();

			expect(document.title).toContain('Migration report');
		});

		it('should render correctly and load data on mount', async () => {
			renderComponent();

			// Initially shows loading skeleton
			expect(document.querySelectorAll('.el-skeleton').length).toBeGreaterThan(0);

			// After loading, shows title, description, and data
			await waitFor(() => {
				expect(screen.getByText('Migration report')).toBeInTheDocument();
				expect(
					screen.getByText(/5 of your 10 workflows are already compatible/, { exact: false }),
				).toBeInTheDocument();
				expect(screen.getByText('Test Rule 1')).toBeInTheDocument();
			});

			// API called with correct context
			expect(breakingChangesApi.getReport).toHaveBeenCalledWith(rootStore.restApiContext, {
				version: 'v3',
			});

			// Loading skeletons are gone
			expect(document.querySelectorAll('.el-skeleton').length).toBe(0);
		});

		it('shows a message over the skeleton only after the report loads for 5 seconds', async () => {
			vi.useFakeTimers();
			let resolveReport: (report: BreakingChangeLightReportResult) => void = () => {};
			vi.mocked(breakingChangesApi.getReport).mockReturnValue(
				new Promise((resolve) => (resolveReport = resolve)),
			);
			renderComponent();

			await vi.advanceTimersByTimeAsync(4999);
			expect(screen.queryByTestId('migration-report-slow-loading')).not.toBeInTheDocument();

			await vi.advanceTimersByTimeAsync(1);
			expect(screen.getByTestId('migration-report-slow-loading')).toHaveTextContent(
				'Still scanning your workflows…',
			);

			resolveReport(mockReport);
			await vi.advanceTimersByTimeAsync(0);
			expect(screen.queryByTestId('migration-report-slow-loading')).not.toBeInTheDocument();
		});

		it('does not show the message when the report loads in less than 5 seconds', async () => {
			vi.useFakeTimers();
			renderComponent();

			await vi.advanceTimersByTimeAsync(0);
			expect(screen.getByText('Test Rule 1')).toBeInTheDocument();

			await vi.advanceTimersByTimeAsync(5000);
			expect(screen.queryByTestId('migration-report-slow-loading')).not.toBeInTheDocument();
		});

		it('shows the message when a refresh takes more than 5 seconds', async () => {
			vi.useFakeTimers();
			let resolveRefresh: (report: BreakingChangeLightReportResult) => void = () => {};
			vi.mocked(breakingChangesApi.refreshReport).mockReturnValue(
				new Promise((resolve) => (resolveRefresh = resolve)),
			);
			renderComponent();
			await vi.advanceTimersByTimeAsync(0);

			await fireEvent.click(screen.getByText('Refresh'));
			await vi.advanceTimersByTimeAsync(4999);
			expect(screen.queryByTestId('migration-report-slow-loading')).not.toBeInTheDocument();

			await vi.advanceTimersByTimeAsync(1);
			expect(screen.getByTestId('migration-report-slow-loading')).toBeInTheDocument();

			resolveRefresh(mockReport);
			await vi.advanceTimersByTimeAsync(0);
			expect(screen.queryByTestId('migration-report-slow-loading')).not.toBeInTheDocument();
		});
	});

	describe('tabs functionality', () => {
		it('should render tabs and switch between them', async () => {
			renderComponent();

			// Both tabs rendered, defaults to workflow issues
			await waitFor(() => {
				expect(screen.getByText('Workflow issues')).toBeInTheDocument();
				expect(screen.getByText('Instance issues')).toBeInTheDocument();
				expect(screen.getByText('Test Rule 1')).toBeInTheDocument();
			});

			// Switch to instance issues tab
			await userEvent.click(screen.getByText('Instance issues'));

			await waitFor(() => {
				expect(screen.getByText('Instance Rule 1')).toBeInTheDocument();
			});
		});

		it('should auto-switch to instance-issues tab when refreshing with no workflow issues', async () => {
			vi.mocked(breakingChangesApi.refreshReport).mockResolvedValue(
				createMockReport({
					report: {
						generatedAt: new Date('2024-01-01'),
						targetVersion: '2.0.0',
						currentVersion: '1.0.0',
						workflowResults: [],
						instanceResults: [mockInstanceIssue],
					},
				}),
			);

			renderComponent();

			await waitFor(() => {
				expect(screen.getByText('Refresh')).toBeInTheDocument();
			});

			await userEvent.click(screen.getByText('Refresh'));

			await waitFor(() => {
				expect(screen.getByText('Instance Rule 1')).toBeInTheDocument();
			});
		});
	});

	describe('workflow issues tab', () => {
		it('should display workflow issues with all elements', async () => {
			renderComponent();

			await waitFor(() => {
				// Title, description, and workflow count
				expect(screen.getByText('Test Rule 1')).toBeInTheDocument();
				expect(screen.getByText('This is a test rule description.')).toBeInTheDocument();
				expect(screen.getByText('5 Workflows')).toBeInTheDocument();

				// Impact tag
				expect(screen.getByText('Executions will fail')).toBeInTheDocument();

				// Documentation link
				expect(screen.getAllByText('Documentation').length).toBeGreaterThan(0);

				// Link to detail page exists
				const workflowLink = screen.getByText('5 Workflows');
				expect(workflowLink.closest('a')).toBeInTheDocument();
			});

			// The title links to the detail page too
			expect(screen.getByText('Test Rule 1').closest('a')).toHaveAttribute(
				'data-test-id',
				'migration-rule-title-link',
			);
		});

		it('should show empty state when no workflow issues', async () => {
			vi.mocked(breakingChangesApi.getReport).mockResolvedValue(
				createMockReport({
					report: {
						generatedAt: new Date('2024-01-01'),
						targetVersion: '2.0.0',
						currentVersion: '1.0.0',
						workflowResults: [],
						instanceResults: [mockInstanceIssue],
					},
				}),
			);

			renderComponent();

			await waitFor(() => {
				expect(screen.getByText('No workflow issues detected')).toBeInTheDocument();
				expect(
					screen.getByText(
						"Your workflows are fully compatible with version 3.0.0. You're good to go!",
					),
				).toBeInTheDocument();
			});
		});

		it('should display multiple workflow issues sorted by impact', async () => {
			const multipleIssues = createMockReport({
				report: {
					generatedAt: new Date('2024-01-01'),
					targetVersion: '2.0.0',
					currentVersion: '1.0.0',
					workflowResults: [
						{
							...mockWorkflowIssue,
							ruleId: 'rule-2',
							ruleTitle: 'Test Rule 2',
							ruleImpact: 'behaviorChanges' as const,
							nbAffectedWorkflows: 3,
						},
						// Listed between its neighbours in the input: after the behaviorChanges rule and
						// before the executionsFail rule. A tie with either one then fails the test.
						{
							...mockWorkflowIssue,
							ruleId: 'rule-5',
							ruleTitle: 'Test Rule 5',
							ruleImpact: 'executionsMightFail' as const,
							nbAffectedWorkflows: 2,
						},
						mockWorkflowIssue,
						{
							...mockWorkflowIssue,
							ruleId: 'rule-3',
							ruleTitle: 'Test Rule 3',
							ruleImpact: 'upgradeBlocked' as const,
							nbAffectedWorkflows: 1,
						},
						{
							...mockWorkflowIssue,
							ruleId: 'rule-4',
							ruleTitle: 'Test Rule 4',
							ruleImpact: 'capabilityRemoved' as const,
							nbAffectedWorkflows: 2,
						},
					],
					instanceResults: [],
				},
			});

			vi.mocked(breakingChangesApi.getReport).mockResolvedValue(multipleIssues);

			renderComponent();

			await waitFor(() => {
				expect(screen.getByText('Test Rule 1')).toBeInTheDocument();
				expect(screen.getByText('Test Rule 2')).toBeInTheDocument();
				expect(screen.getByText('Test Rule 3')).toBeInTheDocument();
				expect(screen.getByText('Executions will fail')).toBeInTheDocument();
				expect(screen.getByText('Executions might fail')).toBeInTheDocument();
				expect(screen.getByText('Behavior changes')).toBeInTheDocument();
				expect(screen.getByText('Upgrade blocked')).toBeInTheDocument();
				expect(screen.getByText('Capability removed')).toBeInTheDocument();
			});

			// Rules that block the update come first and capability removals last,
			// whatever the response order.
			const titles = screen
				.getAllByRole('heading', { level: 3 })
				.map((heading) => heading.textContent?.trim());
			expect(titles).toEqual([
				'Test Rule 3',
				'Test Rule 1',
				'Test Rule 5',
				'Test Rule 2',
				'Test Rule 4',
			]);
		});
	});

	describe('finding counts', () => {
		it("shows the open and won't fix counts of each rule, and leaves out a zero count", async () => {
			vi.mocked(breakingChangesApi.getReport).mockResolvedValue(
				createMockReport({
					report: {
						generatedAt: new Date('2024-01-01'),
						targetVersion: '2.0.0',
						currentVersion: '1.0.0',
						workflowResults: [
							{ ...mockWorkflowIssue, nbAffectedWorkflows: 9, nbWontFixWorkflows: 1 },
							{
								...mockWorkflowIssue,
								ruleId: 'rule-open-only',
								ruleTitle: 'Open Only Rule',
								nbAffectedWorkflows: 3,
								nbWontFixWorkflows: 0,
							},
							{
								...mockWorkflowIssue,
								ruleId: 'rule-wont-fix-only',
								ruleTitle: "Won't Fix Only Rule",
								nbAffectedWorkflows: 0,
								nbWontFixWorkflows: 2,
							},
						],
						instanceResults: [],
					},
				}),
			);

			renderComponent();

			await userEvent.click(await screen.findByRole('button', { name: 'Show 1 resolved rule' }));

			expect(screen.getAllByTestId('migration-rule-finding-counts')).toHaveLength(3);
			const counts = screen
				.getAllByTestId('migration-rule-finding-counts')
				.map((element) => element.textContent?.replace(/\s+/g, ' ').trim());
			expect(counts).toEqual(["9 open 1 won't fix", '3 open', "2 won't fix"]);
		});
	});

	describe('resolved workflow rules', () => {
		const resolvedRule = {
			...mockWorkflowIssue,
			ruleId: 'rule-resolved',
			ruleTitle: 'Resolved Rule',
			ruleImpact: 'upgradeBlocked' as const,
			nbAffectedWorkflows: 0,
			nbWontFixWorkflows: 2,
		};

		it('hides the rules without open findings in a collapsed section after the open rules', async () => {
			vi.mocked(breakingChangesApi.getReport).mockResolvedValue(
				createMockReport({
					report: {
						generatedAt: new Date('2024-01-01'),
						targetVersion: '2.0.0',
						currentVersion: '1.0.0',
						workflowResults: [resolvedRule, mockWorkflowIssue],
						instanceResults: [],
					},
				}),
			);

			renderComponent();

			await waitFor(() => {
				expect(screen.getByText('Test Rule 1')).toBeInTheDocument();
			});
			expect(screen.queryByText('Resolved Rule')).not.toBeInTheDocument();
			// The tab counts only the rule with open findings.
			expect(screen.getByText('Workflow issues').parentElement).toHaveTextContent('1');

			await userEvent.click(screen.getByRole('button', { name: 'Show 1 resolved rule' }));

			const titles = screen
				.getAllByRole('heading', { level: 3 })
				.map((heading) => heading.textContent?.trim());
			expect(titles).toEqual(['Test Rule 1', 'Resolved Rule']);
			expect(screen.getByText('Resolved').closest('a')).toBeInTheDocument();
			expect(screen.queryByText('0 Workflows')).not.toBeInTheDocument();
			expect(
				screen.getByText(
					"These rules have no open workflows. Select a rule to reopen a workflow marked as won't fix.",
				),
			).toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Hide resolved rules' })).toHaveAttribute(
				'aria-expanded',
				'true',
			);
		});

		it('shows the empty state above the collapsed resolved rules when no rule has open findings', async () => {
			vi.mocked(breakingChangesApi.getReport).mockResolvedValue(
				createMockReport({
					report: {
						generatedAt: new Date('2024-01-01'),
						targetVersion: '2.0.0',
						currentVersion: '1.0.0',
						workflowResults: [
							resolvedRule,
							{ ...resolvedRule, ruleId: 'rule-resolved-2', ruleTitle: 'Other Resolved Rule' },
						],
						instanceResults: [],
					},
				}),
			);

			renderComponent();

			await waitFor(() => {
				expect(screen.getByText('No workflow issues detected')).toBeInTheDocument();
			});
			expect(screen.getByRole('button', { name: 'Show 2 resolved rules' })).toHaveAttribute(
				'aria-expanded',
				'false',
			);
			expect(screen.queryByText('Resolved Rule')).not.toBeInTheDocument();
			expect(screen.getByText('Workflow issues').parentElement).not.toHaveTextContent(/\d/);
		});
	});

	describe('instance issues tab', () => {
		it('should display instance issues with all elements', async () => {
			renderComponent();

			await userEvent.click(screen.getByText('Instance issues'));

			await waitFor(() => {
				// Title and description
				expect(screen.getByText('Instance Rule 1')).toBeInTheDocument();
				expect(screen.getByText('This is an instance rule description.')).toBeInTheDocument();

				// Impact tag
				expect(screen.getByText('Behavior changes')).toBeInTheDocument();

				// Documentation link
				expect(screen.getAllByText('Documentation').length).toBeGreaterThan(0);
			});
		});

		it('should show empty state when no instance issues', async () => {
			vi.mocked(breakingChangesApi.getReport).mockResolvedValue(
				createMockReport({
					report: {
						generatedAt: new Date('2024-01-01'),
						targetVersion: '2.0.0',
						currentVersion: '1.0.0',
						workflowResults: [mockWorkflowIssue],
						instanceResults: [],
					},
				}),
			);

			renderComponent();

			await userEvent.click(screen.getByText('Instance issues'));

			await waitFor(() => {
				expect(screen.getByText('No instance issues detected')).toBeInTheDocument();
				expect(
					screen.getByText(
						"Your instance is fully compatible with version 3.0.0. You're good to go!",
					),
				).toBeInTheDocument();
			});
		});

		it('should display multiple instance issues sorted by impact', async () => {
			const multipleIssues = createMockReport({
				report: {
					generatedAt: new Date('2024-01-01'),
					targetVersion: '2.0.0',
					currentVersion: '1.0.0',
					workflowResults: [],
					instanceResults: [
						mockInstanceIssue,
						// Listed between its neighbours in the input: after the behaviorChanges rule and
						// before the executionsFail rule. A tie with either one then fails the test.
						{
							...mockInstanceIssue,
							ruleId: 'rule-6',
							ruleTitle: 'Instance Rule 5',
							ruleImpact: 'executionsMightFail' as const,
						},
						{
							...mockInstanceIssue,
							ruleId: 'rule-3',
							ruleTitle: 'Instance Rule 2',
							ruleImpact: 'executionsFail' as const,
						},
						{
							...mockInstanceIssue,
							ruleId: 'rule-4',
							ruleTitle: 'Instance Rule 3',
							ruleImpact: 'capabilityRemoved' as const,
						},
						{
							...mockInstanceIssue,
							ruleId: 'rule-5',
							ruleTitle: 'Instance Rule 4',
							ruleImpact: 'upgradeBlocked' as const,
						},
					],
				},
			});

			vi.mocked(breakingChangesApi.getReport).mockResolvedValue(multipleIssues);

			renderComponent();

			await userEvent.click(screen.getByText('Instance issues'));

			await waitFor(() => {
				expect(screen.getByText('Instance Rule 1')).toBeInTheDocument();
				expect(screen.getByText('Instance Rule 2')).toBeInTheDocument();
				expect(screen.getByText('Instance Rule 3')).toBeInTheDocument();
				expect(screen.getByText('Instance Rule 4')).toBeInTheDocument();
				expect(screen.getByText('Instance Rule 5')).toBeInTheDocument();
			});

			// Same order as the workflow tab: upgradeBlocked, executionsFail,
			// executionsMightFail, behaviorChanges, capabilityRemoved.
			const titles = screen
				.getAllByRole('heading', { level: 3 })
				.map((heading) => heading.textContent?.trim());
			expect(titles).toEqual([
				'Instance Rule 4',
				'Instance Rule 2',
				'Instance Rule 5',
				'Instance Rule 1',
				'Instance Rule 3',
			]);
		});
	});

	describe('as a user who cannot edit every workflow', () => {
		beforeEach(() => {
			rbacStore.hasScope.mockReturnValue(false);
		});

		it('shows the workflow issues with a scope note, and neither Refresh nor the instance tab', async () => {
			renderComponent();

			await waitFor(() => {
				expect(screen.getByText('Test Rule 1')).toBeInTheDocument();
			});

			expect(screen.getByTestId('migration-report-scope-note')).toBeInTheDocument();
			expect(screen.queryByText('Refresh')).not.toBeInTheDocument();
			expect(screen.queryByText('Instance issues')).not.toBeInTheDocument();
			expect(screen.getByText('Workflow issues')).toBeInTheDocument();
		});
	});

	describe('refresh functionality', () => {
		it.each([true, false])(
			'should always show the Refresh button (shouldCache: %s)',
			async (shouldCache) => {
				vi.mocked(breakingChangesApi.getReport).mockResolvedValue({ ...mockReport, shouldCache });

				renderComponent();

				await waitFor(() => {
					expect(screen.getByText('Test Rule 1')).toBeInTheDocument();
				});

				expect(screen.getByText('Refresh')).toBeInTheDocument();
			},
		);

		it('should show when the report was last updated, from generatedAt', async () => {
			// One year in the past, so the relative label is stable whatever the test date.
			const generatedAt = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
			vi.mocked(breakingChangesApi.getReport).mockResolvedValue(
				createMockReport({
					report: {
						generatedAt,
						targetVersion: '2.0.0',
						currentVersion: '1.0.0',
						workflowResults: [mockWorkflowIssue],
						instanceResults: [],
					},
				}),
			);

			renderComponent();

			await waitFor(() => {
				const lastUpdated = screen.getByTestId('migration-report-last-updated');
				expect(lastUpdated).toHaveTextContent(/Last updated\s+1 year ago/);
			});
		});

		it('should show "Never updated" when the report has no generatedAt', async () => {
			vi.mocked(breakingChangesApi.getReport).mockResolvedValue(
				createMockReport({ report: { ...mockReport.report, generatedAt: undefined } }),
			);

			renderComponent();

			await waitFor(() => {
				expect(screen.getByTestId('migration-report-last-updated')).toHaveTextContent(
					'Never updated',
				);
			});
		});

		it('should update the last updated time after Refresh', async () => {
			const oldDate = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
			const newDate = new Date(Date.now() - 60 * 1000);
			vi.mocked(breakingChangesApi.getReport).mockResolvedValue(
				createMockReport({ report: { ...mockReport.report, generatedAt: oldDate } }),
			);
			vi.mocked(breakingChangesApi.refreshReport).mockResolvedValue(
				createMockReport({ report: { ...mockReport.report, generatedAt: newDate } }),
			);

			renderComponent();

			await waitFor(() => {
				expect(screen.getByTestId('migration-report-last-updated')).toHaveTextContent(/1 year ago/);
			});

			await userEvent.click(screen.getByText('Refresh'));

			await waitFor(() => {
				expect(screen.getByTestId('migration-report-last-updated')).toHaveTextContent(
					/1 minute ago/,
				);
			});
		});

		it('should refresh and reload data when clicked', async () => {
			const updatedReport = createMockReport({
				report: {
					generatedAt: new Date('2024-01-01'),
					targetVersion: '2.0.0',
					currentVersion: '1.0.0',
					workflowResults: [
						{ ...mockWorkflowIssue, ruleTitle: 'Updated Rule', nbAffectedWorkflows: 10 },
					],
					instanceResults: [],
				},
				totalWorkflows: 15,
				totalAffectedWorkflows: 10,
			});

			vi.mocked(breakingChangesApi.refreshReport).mockResolvedValue(updatedReport);

			renderComponent();

			await waitFor(() => {
				expect(screen.getByText('Refresh')).toBeInTheDocument();
			});

			await userEvent.click(screen.getByText('Refresh'));

			// API called and data reloaded
			await waitFor(() => {
				expect(breakingChangesApi.refreshReport).toHaveBeenCalledWith(rootStore.restApiContext, {
					version: 'v3',
				});
				expect(screen.getByText('Updated Rule')).toBeInTheDocument();
				expect(screen.getByText('10 Workflows')).toBeInTheDocument();
			});
		});
	});

	it('should keep refresh button visible during refresh operation', async () => {
		// Mock a slow refresh to test that button stays visible
		let resolveRefresh: (value: BreakingChangeLightReportResult) => void;
		const refreshPromise = new Promise((resolve) => {
			resolveRefresh = resolve;
		});

		vi.mocked(breakingChangesApi.refreshReport).mockReturnValue(
			refreshPromise as Promise<BreakingChangeLightReportResult>,
		);

		renderComponent();

		await waitFor(() => {
			expect(screen.getByText('Refresh')).toBeInTheDocument();
		});

		// Click refresh
		await userEvent.click(screen.getByText('Refresh'));

		// Button should still be visible (with loading state) during refresh
		await waitFor(() => {
			const button = screen.getByText('Refresh');
			expect(button).toBeInTheDocument();
			// Button should be disabled during loading
			expect(button.closest('button')).toBeDisabled();
		});

		// Resolve the refresh
		resolveRefresh!(mockReport);

		// Button should still be visible after refresh completes
		await waitFor(() => {
			const button = screen.getByText('Refresh');
			expect(button).toBeInTheDocument();
			expect(button.closest('button')).not.toBeDisabled();
		});
	});

	describe('compatible workflows count', () => {
		it.each([
			{ affected: [5], totalAffected: 5, compatible: 5, description: 'single issue' },
			{ affected: [3, 2], totalAffected: 5, compatible: 5, description: 'multiple issues' },
			{
				affected: [5, 5, 5],
				totalAffected: 5,
				compatible: 5,
				description: 'workflows that break several rules',
			},
			{ affected: [10], totalAffected: 10, compatible: 0, description: 'all affected' },
			{ affected: [], totalAffected: 0, compatible: 10, description: 'no issues' },
		])(
			'should calculate correctly with $description',
			async ({ affected, totalAffected, compatible }) => {
				const report = createMockReport({
					report: {
						generatedAt: new Date('2024-01-01'),
						targetVersion: '2.0.0',
						currentVersion: '1.0.0',
						workflowResults: affected.map((count, idx) => ({
							...mockWorkflowIssue,
							ruleId: `rule-${idx}`,
							nbAffectedWorkflows: count,
						})),
						instanceResults: [],
					},
					totalAffectedWorkflows: totalAffected,
				});

				vi.mocked(breakingChangesApi.getReport).mockResolvedValue(report);

				renderComponent();

				await waitFor(() => {
					expect(
						screen.getByText(
							new RegExp(`${compatible} of your 10 workflows are already compatible`),
						),
					).toBeInTheDocument();
				});
			},
		);
	});

	describe('migration progress', () => {
		it('should render the progress bar with the compatible share', async () => {
			renderComponent();

			await waitFor(() => {
				expect(screen.getByTestId('migration-report-progress')).toHaveAttribute(
					'aria-valuenow',
					'50',
				);
			});
			expect(screen.getByTestId('migration-report-progress')).toHaveAttribute(
				'aria-label',
				'5 of 10 compatible',
			);
			expect(screen.getByText('5 of 10 compatible')).toBeInTheDocument();
		});

		it('should show 0% when there are no workflows', async () => {
			vi.mocked(breakingChangesApi.getReport).mockResolvedValue(
				createMockReport({ totalWorkflows: 0 }),
			);

			renderComponent();

			await waitFor(() => {
				expect(screen.getByTestId('migration-report-progress')).toHaveAttribute(
					'aria-valuenow',
					'0',
				);
			});
			expect(screen.getByText('0 of 0 compatible')).toBeInTheDocument();
		});

		it('should not show 100% while some workflows are incompatible', async () => {
			vi.mocked(breakingChangesApi.getReport).mockResolvedValue(
				createMockReport({ totalWorkflows: 1000, totalAffectedWorkflows: 5 }),
			);

			renderComponent();

			await waitFor(() => {
				expect(screen.getByTestId('migration-report-progress')).toHaveAttribute(
					'aria-valuenow',
					'99',
				);
			});
		});
	});

	describe('tooltips', () => {
		it.each([
			{
				impact: 'upgradeBlocked',
				label: 'Upgrade blocked',
				tooltipText: 'cannot proceed',
			},
			{
				impact: 'executionsFail',
				label: 'Executions will fail',
				tooltipText: 'will fail',
			},
			{
				impact: 'executionsMightFail',
				label: 'Executions might fail',
				tooltipText: 'Read the recommendation',
			},
			{
				impact: 'behaviorChanges',
				label: 'Behavior changes',
				tooltipText: 'keep running',
			},
			{
				impact: 'capabilityRemoved',
				label: 'Capability removed',
				tooltipText: 'not affected',
			},
		] as const)(
			'should show $impact impact tooltip on hover',
			async ({ impact, label, tooltipText }) => {
				const report = createMockReport({
					report: {
						generatedAt: new Date('2024-01-01'),
						targetVersion: '2.0.0',
						currentVersion: '1.0.0',
						workflowResults: [{ ...mockWorkflowIssue, ruleImpact: impact }],
						instanceResults: [],
					},
				});

				vi.mocked(breakingChangesApi.getReport).mockResolvedValue(report);

				renderComponent();

				await waitFor(() => {
					expect(screen.getByText(label)).toBeInTheDocument();
				});

				// Verify tooltip shows the impact description on hover
				const labelElement = screen.getByText(label);
				await hoverTooltipTrigger(labelElement);
				await waitFor(() => expect(getTooltip()).toHaveTextContent(tooltipText));
			},
		);

		it('should show the instance tooltip for the executionsMightFail impact on hover', async () => {
			const report = createMockReport({
				report: {
					generatedAt: new Date('2024-01-01'),
					targetVersion: '2.0.0',
					currentVersion: '1.0.0',
					workflowResults: [],
					instanceResults: [{ ...mockInstanceIssue, ruleImpact: 'executionsMightFail' }],
				},
			});

			vi.mocked(breakingChangesApi.getReport).mockResolvedValue(report);

			renderComponent();

			await userEvent.click(screen.getByText('Instance issues'));

			await waitFor(() => {
				expect(screen.getByText('Executions might fail')).toBeInTheDocument();
			});

			await hoverTooltipTrigger(screen.getByText('Executions might fail'));
			await waitFor(() =>
				expect(getTooltip()).toHaveTextContent('set the related environment variable'),
			);
		});
	});

	describe('error handling and edge cases', () => {
		it('should handle API errors gracefully', async () => {
			vi.mocked(breakingChangesApi.getReport).mockRejectedValue(
				new Error('Failed to fetch report'),
			);

			renderComponent();

			// Component still renders title
			await waitFor(() => {
				expect(screen.getByText('Migration report')).toBeInTheDocument();
			});
		});

		it('should handle refresh errors gracefully', async () => {
			renderComponent();

			await waitFor(() => {
				expect(screen.getByText('Refresh')).toBeInTheDocument();
			});

			vi.mocked(breakingChangesApi.refreshReport).mockRejectedValue(new Error('Refresh failed'));

			await userEvent.click(screen.getByText('Refresh'));

			// Component still works after error
			await waitFor(() => {
				expect(screen.getByText('Migration report')).toBeInTheDocument();
			});
		});

		it('should handle empty data correctly', async () => {
			vi.mocked(breakingChangesApi.getReport).mockResolvedValue(
				createMockReport({
					report: {
						generatedAt: new Date('2024-01-01'),
						targetVersion: '2.0.0',
						currentVersion: '1.0.0',
						workflowResults: [],
						instanceResults: [],
					},
					totalWorkflows: 0,
					totalAffectedWorkflows: 0,
					shouldCache: false,
				}),
			);

			renderComponent();

			await waitFor(() => {
				expect(
					screen.getByText(/0 of your 0 workflows are already compatible/, { exact: false }),
				).toBeInTheDocument();
			});
		});
	});

	describe('export', () => {
		it('downloads the CSV the server returns, under the name the server gives it', async () => {
			const blob = new Blob(['target_version\r\n'], { type: 'text/csv' });
			vi.mocked(breakingChangesApi.exportReport).mockResolvedValue({
				blob,
				filename: 'migration-report-v3-2026-10-20.csv',
			});
			renderComponent();
			await waitFor(() => {
				expect(screen.getByText('Test Rule 1')).toBeInTheDocument();
			});

			await userEvent.click(screen.getByTestId('migration-report-export'));

			await waitFor(() => {
				expect(saveAs).toHaveBeenCalledWith(blob, 'migration-report-v3-2026-10-20.csv');
			});
			expect(breakingChangesApi.exportReport).toHaveBeenCalledWith(rootStore.restApiContext, {
				version: 'v3',
			});
			expect(showError).not.toHaveBeenCalled();
		});

		it('shows an error toast when the export fails', async () => {
			const error = new Error('Forbidden');
			vi.mocked(breakingChangesApi.exportReport).mockRejectedValue(error);
			renderComponent();
			await waitFor(() => {
				expect(screen.getByText('Test Rule 1')).toBeInTheDocument();
			});

			await userEvent.click(screen.getByTestId('migration-report-export'));

			await waitFor(() => {
				expect(showError).toHaveBeenCalledWith(error, 'Could not export the report');
			});
			expect(saveAs).not.toHaveBeenCalled();
		});

		it('is offered to a user who cannot edit every workflow', async () => {
			rbacStore.hasScope.mockReturnValue(false);
			renderComponent();
			await waitFor(() => {
				expect(screen.getByText('Test Rule 1')).toBeInTheDocument();
			});

			expect(screen.getByTestId('migration-report-export')).toBeInTheDocument();
		});
	});
});
