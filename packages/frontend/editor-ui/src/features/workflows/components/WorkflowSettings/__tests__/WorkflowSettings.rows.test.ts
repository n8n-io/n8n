import { reactive } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { waitFor, within, type RenderResult } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { WorkflowHistory } from '@n8n/rest-api-client';
import { mock } from 'vitest-mock-extended';
import { createTestNode, createTestWorkflow } from '@/__tests__/mocks';
import type { IWorkflowDb } from '@/Interface';
import { createComponentRenderer } from '@/__tests__/render';
import { getDropdownItems, getTooltip, hoverTooltipTrigger, mockedStore } from '@/__tests__/utils';
import { EnterpriseEditionFeature, TIME_SAVED_NODE_TYPE } from '@/app/constants';
import { DEBOUNCE_TIME } from '@n8n/frontend-constants/durations';
import { usePostHog } from '@/app/stores/posthog.store';
import { useNodeCreatorStore } from '@/features/shared/nodeCreator/nodeCreator.store';
import WorkflowSettingsVue from '@/features/workflows/components/WorkflowSettings/WorkflowSettings.vue';
import {
	getOptionLabels,
	getSavedSettings,
	isWorkflowSettingsModalOpen,
	saveSettings,
	selectOption,
	setupWorkflowSettingsTest,
	TEST_WORKFLOW_ID,
	workflowSettingsStubs,
	type WorkflowSettingsTestContext,
} from './utils';

const toast = {
	showMessage: vi.fn(),
	showError: vi.fn(),
};

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => toast,
}));

vi.mock('vue-router', async () => ({
	useRouter: vi.fn(),
	useRoute: () => reactive({ params: {}, query: {} }),
	RouterLink: { template: '<a><slot /></a>' },
}));

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/rest-api-client')>()),
	getCredentialResolvers: vi.fn().mockResolvedValue([]),
	getCredentialResolverTypes: vi.fn().mockResolvedValue([]),
}));

vi.mock('@n8n/rest-api-client/api/security-settings', () => ({
	getSecuritySettings: vi.fn().mockResolvedValue({ redactionEnforcement: { floor: 'off' } }),
	updateSecuritySettings: vi.fn(),
}));

const renderComponent = createComponentRenderer(WorkflowSettingsVue, {
	global: { stubs: workflowSettingsStubs },
});

describe('WorkflowSettings rows', () => {
	let context: WorkflowSettingsTestContext;

	beforeEach(() => {
		context = setupWorkflowSettingsTest();
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	async function renderSettings() {
		const rendered = renderComponent({ pinia: context.pinia });
		await flushPromises();
		return rendered;
	}

	describe('sections', () => {
		type SectionFlags = { sharing?: boolean; mcp?: boolean; otel?: boolean };

		// Turns on the flags that show the optional rows. Every flag is on by default.
		function setupSections({ sharing = true, mcp = true, otel = true }: SectionFlags = {}) {
			const activeModules = ['engine-v2', 'dynamic-credentials', 'redaction'];
			if (mcp) activeModules.push('mcp');
			if (otel) activeModules.push('otel');
			context = setupWorkflowSettingsTest({ activeModules });
			context.settingsStore.settings.envFeatureFlags = { N8N_ENV_FEAT_DYNAMIC_CREDENTIALS: true };
			context.settingsStore.settings.enterprise[EnterpriseEditionFeature.Sharing] = sharing;
			context.settingsStore.settings.enterprise.otelCustomSpanAttributes = otel;
			context.settingsStore.moduleSettings = {
				mcp: {
					mcpAccessEnabled: true,
					mcpManagedByEnv: false,
					autoExposeNewWorkflows: false,
					preferencesEnabled: false,
					skillsEnabled: false,
				},
				otel: { enabled: true },
			};
			// The resolver turns on production redaction, which shows the caller redaction row.
			context.workflowDocumentStore.setSettings({
				executionOrder: 'v1',
				engineType: 'v1',
				callerPolicy: 'workflowsFromAList',
				credentialResolverId: 'resolver-1',
				executionTimeout: 60,
				timeSavedMode: 'fixed',
			});
		}

		// The test ids of the controls in each section, in the order that the user sees them.
		const sectionRows: Record<string, string[]> = {
			Executions: [
				'workflow-settings-engine-type-select',
				'workflow-settings-execution-order',
				'workflow-settings-error-workflow',
				'workflow-settings-credential-resolver',
				'workflow-settings-timezone',
				'workflow-settings-timeout-workflow',
				'workflow-settings-timeout-hours',
				'workflow-settings-timeout-minutes',
				'workflow-settings-timeout-seconds',
			],
			Access: [
				'workflow-caller-policy-select',
				'workflow-caller-policy-workflow-ids',
				// The MCP row and its switch share one test id.
				'workflow-settings-available-in-mcp',
				'workflow-settings-available-in-mcp',
			],
			'Execution data': [
				'workflow-settings-save-failed-executions',
				'workflow-settings-save-success-executions',
				'workflow-settings-save-manual-executions',
				'workflow-settings-save-execution-progress',
				'workflow-settings-redact-production-select',
				'workflow-settings-redact-manual-select',
				'workflow-settings-redact-caller-executions',
			],
			Insights: ['workflow-settings-time-saved-mode', 'workflow-settings-time-saved-per-execution'],
			Observability: ['workflow-settings-custom-telemetry-tags'],
		};
		const knownRowTestIds = new Set(Object.values(sectionRows).flat());

		function getSection(rendered: RenderResult, title: string): HTMLElement {
			const section = rendered.getByRole('heading', { name: title }).closest('section');
			if (!section) throw new Error(`Section "${title}" not found`);
			return section;
		}

		function rowTestIdsIn(section: HTMLElement): string[] {
			return Array.from(section.querySelectorAll('[data-test-id]'))
				.map((element) => element.getAttribute('data-test-id') ?? '')
				.filter((testId) => knownRowTestIds.has(testId));
		}

		it.each(Object.entries(sectionRows))(
			'shows the rows of "%s" in order',
			async (title, expectedRows) => {
				setupSections();

				const rendered = await renderSettings();

				expect(rowTestIdsIn(getSection(rendered, title))).toEqual(expectedRows);
			},
		);

		// With the row order above, this keeps the engine row as the first row of the dialog.
		it('shows the sections in order', async () => {
			setupSections();

			const rendered = await renderSettings();

			const headings = within(rendered.getByTestId('workflow-settings-dialog')).getAllByRole(
				'heading',
			);
			expect(headings.map((heading) => heading.textContent?.trim())).toEqual([
				'Executions',
				'Access',
				'Execution data',
				'Insights',
				'Observability',
			]);
		});

		// Each setting is a row in the group. Returns the row that holds the element.
		function rowOf(element: HTMLElement): HTMLElement {
			let row = element;
			while (row.parentElement?.getAttribute('data-test-id') !== 'settings-row-group') {
				if (!row.parentElement) throw new Error('The element is not in a settings row group');
				row = row.parentElement;
			}
			return row;
		}

		// The group draws the divider below a row, unless the row sets `data-divider="none"`.
		function hasDivider(row: HTMLElement): boolean {
			return row.getAttribute('data-divider') !== 'none';
		}

		it.each([
			['workflow-caller-policy-select', 'workflow-caller-policy-workflow-ids'],
			['workflow-settings-timeout-workflow', 'workflow-settings-timeout-hours'],
			['workflow-settings-time-saved-mode', 'workflow-settings-time-saved-per-execution'],
		])('shows no divider between %s and its dependent row %s', async (parent, dependent) => {
			setupSections();

			const rendered = await renderSettings();

			const parentRow = rowOf(rendered.getByTestId(parent));
			expect(parentRow.nextElementSibling).toBe(rowOf(rendered.getByTestId(dependent)));
			expect(hasDivider(parentRow)).toBe(false);
		});

		it.each([
			['workflow-settings-timeout-workflow', 'workflow-settings-timeout-hours'],
			['workflow-caller-policy-select', 'workflow-caller-policy-workflow-ids'],
		])('shows the divider below %s when %s is hidden', async (parent, dependent) => {
			setupSections();
			context.workflowDocumentStore.setSettings({
				executionOrder: 'v1',
				callerPolicy: 'workflowsFromSameOwner',
				executionTimeout: -1,
			});

			const rendered = await renderSettings();

			expect(rendered.queryByTestId(dependent)).not.toBeInTheDocument();
			expect(hasDivider(rowOf(rendered.getByTestId(parent)))).toBe(true);
		});

		it.each([
			['workflow-settings-timezone', 'workflow-settings-timeout-workflow'],
			['workflow-caller-policy-workflow-ids', 'workflow-settings-available-in-mcp'],
			['workflow-settings-redact-manual-select', 'workflow-settings-redact-caller-executions'],
		])('shows a divider between %s and %s', async (first, second) => {
			setupSections();

			const rendered = await renderSettings();

			const [firstControl] = rendered.getAllByTestId(first);
			const [secondControl] = rendered.getAllByTestId(second);
			const firstRow = rowOf(firstControl);
			expect(firstRow.nextElementSibling).toBe(rowOf(secondControl));
			expect(hasDivider(firstRow)).toBe(true);
		});

		it.each([
			{ flags: { sharing: true, mcp: false }, shown: true },
			{ flags: { sharing: false, mcp: true }, shown: true },
			{ flags: { sharing: false, mcp: false }, shown: false },
		])('shows the Access section: $shown, with $flags', async ({ flags, shown }) => {
			setupSections(flags);

			const rendered = await renderSettings();

			expect(rendered.queryByRole('heading', { name: 'Access' }) !== null).toBe(shown);
		});

		it.each([
			{ otel: true, shown: true },
			{ otel: false, shown: false },
		])(
			'shows the Observability section: $shown, with the licence: $otel',
			async ({ otel, shown }) => {
				setupSections({ otel });

				const rendered = await renderSettings();

				expect(rendered.queryByRole('heading', { name: 'Observability' }) !== null).toBe(shown);
			},
		);
	});

	describe('execution data', () => {
		it.each([
			{
				testId: 'workflow-settings-save-failed-executions',
				option: 'Do not save',
				setting: 'saveDataErrorExecution',
				saved: 'none',
			},
			{
				testId: 'workflow-settings-save-failed-executions',
				option: 'Save',
				setting: 'saveDataErrorExecution',
				saved: 'all',
			},
			{
				testId: 'workflow-settings-save-success-executions',
				option: 'Do not save',
				setting: 'saveDataSuccessExecution',
				saved: 'none',
			},
			{
				testId: 'workflow-settings-save-success-executions',
				option: 'Save',
				setting: 'saveDataSuccessExecution',
				saved: 'all',
			},
			{
				testId: 'workflow-settings-save-manual-executions',
				option: 'Do not save',
				setting: 'saveManualExecutions',
				saved: false,
			},
			{
				testId: 'workflow-settings-save-manual-executions',
				option: 'Save',
				setting: 'saveManualExecutions',
				saved: true,
			},
			{
				testId: 'workflow-settings-save-execution-progress',
				option: 'Do not save',
				setting: 'saveExecutionProgress',
				saved: false,
			},
			{
				testId: 'workflow-settings-save-execution-progress',
				option: 'Save',
				setting: 'saveExecutionProgress',
				saved: true,
			},
		])('saves $setting as $saved for "$option"', async ({ testId, option, setting, saved }) => {
			const rendered = await renderSettings();

			await selectOption(rendered.getByTestId(testId), option);
			await saveSettings(rendered);

			expect(getSavedSettings(context.workflowsStore)[setting]).toBe(saved);
		});

		it('offers the instance default, Save and Do not save for each execution setting', async () => {
			context.settingsStore.saveDataErrorExecution = 'none';
			context.settingsStore.saveDataSuccessExecution = 'all';
			context.settingsStore.saveManualExecutions = true;
			context.settingsStore.saveDataProgressExecution = false;

			const rendered = await renderSettings();

			const options = (testId: string) => getOptionLabels(rendered.getByTestId(testId));
			const defaultSave = ['Default - Save', 'Save', 'Do not save'];
			const defaultDoNotSave = ['Default - Do not save', 'Save', 'Do not save'];
			expect(await options('workflow-settings-save-failed-executions')).toEqual(defaultDoNotSave);
			expect(await options('workflow-settings-save-success-executions')).toEqual(defaultSave);
			expect(await options('workflow-settings-save-manual-executions')).toEqual(defaultSave);
			expect(await options('workflow-settings-save-execution-progress')).toEqual(defaultDoNotSave);
		});
	});

	describe('timezone', () => {
		beforeEach(() => {
			context.settingsStore.getTimezones = vi.fn().mockResolvedValue({
				'Europe/Berlin': 'Europe/Berlin (GMT+1)',
				'Asia/Tokyo': 'Asia/Tokyo (GMT+9)',
			});
		});

		it('lists the instance default first, then each timezone', async () => {
			context.rootStore.setTimezone('Asia/Tokyo');

			const rendered = await renderSettings();

			expect(await getOptionLabels(rendered.getByTestId('workflow-settings-timezone'))).toEqual([
				'Default - Asia/Tokyo (GMT+9)',
				'Europe/Berlin (GMT+1)',
				'Asia/Tokyo (GMT+9)',
			]);
		});

		it('marks an instance default that is not a known timezone', async () => {
			context.rootStore.setTimezone('Mars/Olympus');

			const rendered = await renderSettings();

			expect((await getOptionLabels(rendered.getByTestId('workflow-settings-timezone')))[0]).toBe(
				'Default - Default timezone not valid',
			);
		});

		it('saves the selected timezone', async () => {
			const rendered = await renderSettings();

			await selectOption(rendered.getByTestId('workflow-settings-timezone'), 'Asia/Tokyo (GMT+9)');
			await saveSettings(rendered);

			expect(getSavedSettings(context.workflowsStore).timezone).toBe('Asia/Tokyo');
		});
	});

	function setErrorWorkflowQuery(input: HTMLInputElement, query: string) {
		input.value = query;
		input.dispatchEvent(new InputEvent('input', { bubbles: true, data: query }));
	}

	describe('error workflow', () => {
		it('asks only for workflows that are not archived and have an error trigger', async () => {
			await renderSettings();

			expect(context.workflowsListStore.searchWorkflows).toHaveBeenCalledWith({
				query: undefined,
				isArchived: false,
				triggerNodeTypes: ['n8n-nodes-base.errorTrigger'],
			});
		});

		it('shows an error when the list fails to load, and loads it again on the next search', async () => {
			const error = new Error('Network error');
			context.workflowsListStore.searchWorkflows.mockRejectedValueOnce(error);
			const rendered = await renderSettings();

			expect(toast.showError).toHaveBeenCalledTimes(1);
			expect(toast.showError).toHaveBeenCalledWith(error, "Couldn't load error workflows", {
				message: 'Type in the field to try again.',
			});
			// The rest of the dialog still loads.
			expect(rendered.getByTestId('workflow-settings-timezone')).toBeInTheDocument();

			const row = rendered.getByTestId('error-workflow');
			const input = within(row).getByRole('combobox');
			context.workflowsListStore.searchWorkflows.mockResolvedValue([
				createTestWorkflow({ id: 'wf-a', name: 'alpha alerts' }),
			]);

			// The dialog locks the body. Restore pointer events so the field accepts typing.
			const previousPointerEvents = document.body.style.pointerEvents;
			document.body.style.pointerEvents = 'auto';
			try {
				await userEvent.type(input, 'alpha');
			} finally {
				document.body.style.pointerEvents = previousPointerEvents;
			}

			await waitFor(() => {
				expect(context.workflowsListStore.searchWorkflows).toHaveBeenLastCalledWith({
					query: 'alpha',
					isArchived: false,
					triggerNodeTypes: ['n8n-nodes-base.errorTrigger'],
				});
			});
			await flushPromises();

			expect(await getOptionLabels(row)).toEqual(['alpha alerts']);
			expect(toast.showError).toHaveBeenCalledTimes(1);
		});

		it('lists the workflows by name without regard to case', async () => {
			context.workflowsListStore.searchWorkflows.mockResolvedValue([
				createTestWorkflow({ id: 'wf-z', name: 'Zebra alerts' }),
				createTestWorkflow({ id: 'wf-a', name: 'alpha alerts' }),
				createTestWorkflow({ id: 'wf-m', name: 'Monitor' }),
			]);

			const rendered = await renderSettings();

			expect(await getOptionLabels(rendered.getByTestId('error-workflow'))).toEqual([
				'alpha alerts',
				'Monitor',
				'Zebra alerts',
			]);
		});

		it('searches for the typed name and shows the matching workflows', async () => {
			context.workflowsListStore.searchWorkflows.mockResolvedValue([
				createTestWorkflow({ id: 'wf-z', name: 'Zebra alerts' }),
				createTestWorkflow({ id: 'wf-a', name: 'alpha alerts' }),
				createTestWorkflow({ id: 'wf-m', name: 'Monitor' }),
			]);
			const rendered = await renderSettings();
			const row = rendered.getByTestId('error-workflow');
			const input = within(row).getByRole('combobox');
			if (!(input instanceof HTMLInputElement)) {
				throw new Error('Error workflow field is not an input');
			}

			context.workflowsListStore.searchWorkflows.mockResolvedValue([
				createTestWorkflow({ id: 'wf-a', name: 'alpha alerts' }),
			]);

			// The dialog locks the body. Restore pointer events so the field accepts typing.
			const previousPointerEvents = document.body.style.pointerEvents;
			document.body.style.pointerEvents = 'auto';
			try {
				await userEvent.type(input, 'alpha', {
					initialSelectionStart: 0,
					initialSelectionEnd: input.value.length,
				});
			} finally {
				document.body.style.pointerEvents = previousPointerEvents;
			}

			await waitFor(() => {
				expect(context.workflowsListStore.searchWorkflows).toHaveBeenLastCalledWith({
					query: 'alpha',
					isArchived: false,
					triggerNodeTypes: ['n8n-nodes-base.errorTrigger'],
				});
			});
			await flushPromises();

			expect(await getOptionLabels(row)).toEqual(['alpha alerts']);
		});

		it('shows that the error workflow search is running', async () => {
			const rendered = await renderSettings();
			const row = rendered.getByTestId('error-workflow');
			const input = row.querySelector('input');
			if (!(input instanceof HTMLInputElement)) {
				throw new Error('Error workflow input was not found');
			}

			vi.useFakeTimers();
			try {
				let resolveSearch: (workflows: IWorkflowDb[]) => void = () => {};
				context.workflowsListStore.searchWorkflows.mockImplementationOnce(
					() =>
						new Promise((resolve) => {
							resolveSearch = resolve;
						}),
				);

				setErrorWorkflowQuery(input, 'alpha');
				await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH);
				await flushPromises();

				expect(within(row).getByRole('status', { name: 'Searching' })).toBeInTheDocument();

				resolveSearch([createTestWorkflow({ id: 'wf-a', name: 'Alpha alerts' })]);
				await flushPromises();

				expect(within(row).queryByRole('status', { name: 'Searching' })).not.toBeInTheDocument();
			} finally {
				vi.useRealTimers();
			}
		});

		it('shows the id of a stored workflow that the lookup does not find and does not search for it', async () => {
			context.workflowDocumentStore.setSettings({
				executionOrder: 'v1',
				errorWorkflow: 'wf-missing',
			});
			context.workflowsListStore.searchWorkflows.mockResolvedValue([
				createTestWorkflow({ id: 'wf-a', name: 'Alpha alerts' }),
			]);

			const rendered = await renderSettings();
			const row = rendered.getByTestId('error-workflow');

			expect(within(row).getByRole('combobox')).toHaveValue('wf-missing');
			expect(await getOptionLabels(row)).toEqual(['Alpha alerts']);
			// Wait longer than the search debounce, so a search started on mount has run.
			await new Promise((resolve) => setTimeout(resolve, DEBOUNCE_TIME.INPUT.SEARCH + 50));
			await flushPromises();

			expect(context.workflowsListStore.searchWorkflows.mock.calls).toEqual([
				[
					{
						query: undefined,
						isArchived: false,
						triggerNodeTypes: ['n8n-nodes-base.errorTrigger'],
					},
				],
				[{ ids: ['wf-missing'], select: ['id', 'name', 'active'] }],
			]);
		});

		it('shows the selected search result and the full list on the next open', async () => {
			context.workflowsListStore.searchWorkflows.mockImplementation(async ({ query }) =>
				query === 'alpha'
					? [createTestWorkflow({ id: 'wf-a', name: 'alpha alerts', active: true })]
					: [
							createTestWorkflow({ id: 'wf-a', name: 'alpha alerts', active: true }),
							createTestWorkflow({ id: 'wf-m', name: 'Monitor', active: true }),
						],
			);
			const rendered = await renderSettings();
			const row = rendered.getByTestId('error-workflow');
			const input = within(row).getByRole('combobox');

			// The dialog locks the body. Restore pointer events so the field accepts typing.
			const previousPointerEvents = document.body.style.pointerEvents;
			document.body.style.pointerEvents = 'auto';
			try {
				await userEvent.type(input, 'alpha');
			} finally {
				document.body.style.pointerEvents = previousPointerEvents;
			}
			await waitFor(() => {
				expect(context.workflowsListStore.searchWorkflows).toHaveBeenCalledTimes(2);
			});
			await flushPromises();

			expect(context.workflowsListStore.searchWorkflows).toHaveBeenLastCalledWith({
				query: 'alpha',
				isArchived: false,
				triggerNodeTypes: ['n8n-nodes-base.errorTrigger'],
			});
			const contentId = input.getAttribute('aria-controls');
			const content = contentId ? document.getElementById(contentId) : null;
			if (!content) throw new Error('Error workflow menu is not open');
			const options = within(content).getAllByRole('option');
			expect(options.map((option) => option.textContent?.trim())).toEqual(['alpha alerts']);

			content.style.pointerEvents = 'auto';
			await userEvent.click(options[0]);
			expect(input).toHaveValue('alpha alerts');

			// The closed menu ends the search. The field loads the full list again.
			await waitFor(() => {
				expect(context.workflowsListStore.searchWorkflows).toHaveBeenCalledTimes(3);
			});
			expect(context.workflowsListStore.searchWorkflows).toHaveBeenLastCalledWith({
				query: undefined,
				isArchived: false,
				triggerNodeTypes: ['n8n-nodes-base.errorTrigger'],
			});
			await flushPromises();
			// Move focus away, as the user does before the next open.
			input.blur();

			expect(await getOptionLabels(row)).toEqual(['alpha alerts', 'Monitor']);
			expect(input).toHaveValue('alpha alerts');
		});

		// The combobox emits the selected name on mount. That name is not a search.
		it('shows the name of a stored workflow and loads the list once', async () => {
			context.workflowDocumentStore.setSettings({
				executionOrder: 'v1',
				errorWorkflow: 'wf-a',
			});
			context.workflowsListStore.searchWorkflows.mockResolvedValue([
				createTestWorkflow({ id: 'wf-a', name: 'Alpha alerts' }),
				createTestWorkflow({ id: 'wf-m', name: 'Monitor' }),
			]);

			const rendered = await renderSettings();
			const row = rendered.getByTestId('error-workflow');
			// Wait longer than the search debounce, so a search started on mount has run.
			await new Promise((resolve) => setTimeout(resolve, DEBOUNCE_TIME.INPUT.SEARCH + 50));
			await flushPromises();

			expect(within(row).getByRole('combobox')).toHaveValue('Alpha alerts');
			expect(context.workflowsListStore.searchWorkflows.mock.calls).toEqual([
				[
					{
						query: undefined,
						isArchived: false,
						triggerNodeTypes: ['n8n-nodes-base.errorTrigger'],
					},
				],
				[{ ids: ['wf-a'], select: ['id', 'name', 'active'] }],
			]);
		});

		// A search result without the selected workflow must not turn its name into the id.
		it('keeps the name of the selected workflow when a search does not return it', async () => {
			context.workflowsListStore.searchWorkflows.mockImplementation(async ({ query }) =>
				query === 'mon'
					? [createTestWorkflow({ id: 'wf-m', name: 'Monitor', active: true })]
					: [
							createTestWorkflow({ id: 'wf-a', name: 'Alpha alerts', active: true }),
							createTestWorkflow({ id: 'wf-m', name: 'Monitor', active: true }),
						],
			);
			const rendered = await renderSettings();
			const row = rendered.getByTestId('error-workflow');
			const input = within(row).getByRole('combobox');
			if (!(input instanceof HTMLInputElement)) {
				throw new Error('Error workflow field is not an input');
			}

			// The dialog locks the body. Restore pointer events so the field accepts typing.
			const previousPointerEvents = document.body.style.pointerEvents;
			document.body.style.pointerEvents = 'auto';
			try {
				await selectOption(row, 'Alpha alerts');
				expect(input).toHaveValue('Alpha alerts');

				await userEvent.type(input, 'mon', {
					initialSelectionStart: 0,
					initialSelectionEnd: input.value.length,
				});
				await waitFor(() => {
					expect(context.workflowsListStore.searchWorkflows).toHaveBeenLastCalledWith({
						query: 'mon',
						isArchived: false,
						triggerNodeTypes: ['n8n-nodes-base.errorTrigger'],
					});
				});
				await flushPromises();
				await userEvent.keyboard('{Escape}');
			} finally {
				document.body.style.pointerEvents = previousPointerEvents;
			}
			await flushPromises();

			expect(input).toHaveValue('Alpha alerts');
		});

		it('warns about a workflow that is not published and does not select it', async () => {
			context.workflowsListStore.searchWorkflows.mockResolvedValue([
				createTestWorkflow({ id: 'wf-off', name: 'Draft handler', active: false }),
				createTestWorkflow({ id: 'wf-on', name: 'Live handler', active: true }),
			]);
			const rendered = await renderSettings();
			const row = rendered.getByTestId('error-workflow');

			const options = Array.from(await getDropdownItems(row));
			const draft = options.find((option) => option.textContent?.includes('Draft handler'));
			const live = options.find((option) => option.textContent?.includes('Live handler'));
			if (!(draft instanceof HTMLElement) || !(live instanceof HTMLElement)) {
				throw new Error('Expected both workflows in the error workflow list');
			}

			expect(draft).toHaveAttribute('data-disabled');
			expect(live).not.toHaveAttribute('data-disabled');

			const warning = within(draft).getByTestId('error-workflow-disabled');
			expect(within(live).queryByTestId('error-workflow-disabled')).not.toBeInTheDocument();
			await hoverTooltipTrigger(warning);
			await waitFor(() => {
				expect(getTooltip()).toHaveTextContent(
					'Not published. Can be used for manual testing, but must be published before running in production.',
				);
			});

			const input = within(row).getByRole('combobox');
			await userEvent.click(draft);
			expect(input).toHaveValue('');

			// A click on the unpublished row leaves the menu open. Close it before the next open.
			if (input.getAttribute('aria-expanded') === 'true') {
				await userEvent.click(input);
			}
			await selectOption(row, 'Live handler');
			expect(input).toHaveValue('Live handler');
		});
	});

	describe('execution logic', () => {
		function enableV2Experiment() {
			mockedStore(usePostHog).isVariantEnabled = vi.fn().mockReturnValue(true);
		}

		it('offers v0 and v1 only when the v2 experiment is off', async () => {
			const rendered = await renderSettings();

			expect(
				await getOptionLabels(rendered.getByTestId('workflow-settings-execution-order')),
			).toEqual(['v0 (legacy)', 'v1 (recommended)']);
		});

		it('offers v2 when the v2 experiment is on', async () => {
			enableV2Experiment();

			const rendered = await renderSettings();

			expect(
				await getOptionLabels(rendered.getByTestId('workflow-settings-execution-order')),
			).toEqual(['v0 (legacy)', 'v1 (recommended)', 'v2 (experimental)']);
		});

		it('offers v2 for a workflow that already uses it, with the experiment off', async () => {
			context.workflowDocumentStore.setSettings({ executionOrder: 'v1', binaryMode: 'combined' });

			const rendered = await renderSettings();

			expect(
				await getOptionLabels(rendered.getByTestId('workflow-settings-execution-order')),
			).toContain('v2 (experimental)');
		});

		it('saves v2 as execution order v1 with combined binary data and warns the user', async () => {
			enableV2Experiment();
			context.workflowDocumentStore.setSettings({ executionOrder: 'v0' });
			const rendered = await renderSettings();

			await selectOption(
				rendered.getByTestId('workflow-settings-execution-order'),
				'v2 (experimental)',
			);
			await saveSettings(rendered);

			expect(getSavedSettings(context.workflowsStore)).toMatchObject({
				executionOrder: 'v1',
				binaryMode: 'combined',
			});
			expect(toast.showMessage).toHaveBeenCalledWith(
				expect.objectContaining({ title: 'Execution logic changed', type: 'warning' }),
			);
		});

		it('saves a change from v2 to v0 with separate binary data', async () => {
			context.workflowDocumentStore.setSettings({ executionOrder: 'v1', binaryMode: 'combined' });
			const rendered = await renderSettings();

			await selectOption(rendered.getByTestId('workflow-settings-execution-order'), 'v0 (legacy)');
			await saveSettings(rendered);

			expect(getSavedSettings(context.workflowsStore)).toMatchObject({
				executionOrder: 'v0',
				binaryMode: 'separate',
			});
		});
	});

	describe('engine type', () => {
		const publishedWith = (engineType: 'v1' | 'v2') =>
			mock<WorkflowHistory>({ settings: { engineType } });

		beforeEach(() => {
			context = setupWorkflowSettingsTest({ activeModules: ['engine-v2'] });
		});

		it('marks the engine as "applies on publish" when it differs from the published one', async () => {
			context.workflowDocumentStore.setActiveVersion(publishedWith('v1'));
			context.workflowDocumentStore.setSettings({ executionOrder: 'v1', engineType: 'v2' });

			const rendered = await renderSettings();

			expect(
				rendered.getByTestId('workflow-settings-engine-type-pending-publish'),
			).toHaveTextContent('Applies on publish');
		});

		it('shows no mark when the engine equals the published one', async () => {
			context.workflowDocumentStore.setActiveVersion(publishedWith('v2'));
			context.workflowDocumentStore.setSettings({ executionOrder: 'v1', engineType: 'v2' });

			const rendered = await renderSettings();

			expect(rendered.queryByTestId('workflow-settings-engine-type-pending-publish')).toBeNull();
		});

		it('shows no mark for a workflow that is not published', async () => {
			context.workflowDocumentStore.setSettings({ executionOrder: 'v1', engineType: 'v2' });

			const rendered = await renderSettings();

			expect(rendered.queryByTestId('workflow-settings-engine-type-pending-publish')).toBeNull();
		});
	});

	describe('time saved', () => {
		const timeSavedNode = (name: string, disabled = false) =>
			createTestNode({ name, type: TIME_SAVED_NODE_TYPE, disabled });

		function setupWithNodes(nodes: Array<ReturnType<typeof createTestNode>>) {
			context = setupWorkflowSettingsTest({ workflow: { nodes } });
		}

		it('saves the dynamic mode', async () => {
			const rendered = await renderSettings();

			await selectOption(
				rendered.getByTestId('workflow-settings-time-saved-mode'),
				'Dynamic (uses time saved nodes)',
			);
			await saveSettings(rendered);

			expect(getSavedSettings(context.workflowsStore).timeSavedMode).toBe('dynamic');
			expect(rendered.queryByTestId('workflow-settings-time-saved-per-execution')).toBeNull();
		});

		it('counts the enabled time saved nodes in dynamic mode', async () => {
			setupWithNodes([
				timeSavedNode('Saved 1'),
				timeSavedNode('Saved 2'),
				timeSavedNode('Saved off', true),
				createTestNode({ name: 'Other node' }),
			]);
			context.workflowDocumentStore.setSettings({ executionOrder: 'v1', timeSavedMode: 'dynamic' });

			const rendered = await renderSettings();

			expect(rendered.getByText('Active - 2 time saved nodes currently setup')).toBeVisible();
			expect(rendered.queryByText('No time saved nodes detected')).toBeNull();
		});

		it('tells the user to add nodes when dynamic mode has no enabled time saved node', async () => {
			setupWithNodes([timeSavedNode('Saved off', true)]);
			context.workflowDocumentStore.setSettings({ executionOrder: 'v1', timeSavedMode: 'dynamic' });

			const rendered = await renderSettings();

			expect(rendered.getByText('No time saved nodes detected')).toBeVisible();
		});

		it('warns in fixed mode that the time saved nodes are ignored', async () => {
			setupWithNodes([timeSavedNode('Saved 1')]);

			const rendered = await renderSettings();

			expect(
				rendered.getByText(/Time saved for this workflow is tracked using a fixed value/),
			).toBeVisible();
		});

		it('shows no warning in fixed mode for a workflow with no time saved node', async () => {
			const rendered = await renderSettings();

			expect(
				rendered.queryByText(/Time saved for this workflow is tracked using a fixed value/),
			).toBeNull();
		});

		it('closes the modal and opens the node creator from the "add more" link', async () => {
			setupWithNodes([timeSavedNode('Saved 1')]);
			context.workflowDocumentStore.setSettings({ executionOrder: 'v1', timeSavedMode: 'dynamic' });
			const nodeCreatorStore = mockedStore(useNodeCreatorStore);
			nodeCreatorStore.openNodeCreatorForRegularNodes = vi.fn();
			const rendered = await renderSettings();

			await userEvent.click(rendered.getByText('Add more time saved nodes'));

			expect(isWorkflowSettingsModalOpen(context.uiStore)).toBe(false);
			expect(nodeCreatorStore.openNodeCreatorForRegularNodes).toHaveBeenCalledWith(
				TEST_WORKFLOW_ID,
				expect.any(String),
			);
		});

		function getMinutesInput(rendered: RenderResult) {
			const input = rendered
				.getByTestId('workflow-settings-time-saved-per-execution')
				.querySelector('input');
			if (!input) throw new Error('Time saved input not found');
			return input;
		}

		// The field accepts digits only, so a minus sign and a decimal point are dropped.
		it.each([
			{ typed: '12', saved: 12 },
			{ typed: '-5', saved: 5 },
			{ typed: '7.9', saved: 79 },
		])('saves $saved minutes when the user types "$typed"', async ({ typed, saved }) => {
			const rendered = await renderSettings();

			await userEvent.type(getMinutesInput(rendered), typed);
			await userEvent.tab();
			await saveSettings(rendered);

			expect(getSavedSettings(context.workflowsStore).timeSavedPerExecution).toBe(saved);
		});
	});
});
