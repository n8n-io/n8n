import { reactive } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { within, type RenderResult } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { WorkflowHistory } from '@n8n/rest-api-client';
import { mock } from 'vitest-mock-extended';
import { createTestNode, createTestWorkflow } from '@/__tests__/mocks';
import { createComponentRenderer } from '@/__tests__/render';
import { getDropdownItems, mockedStore } from '@/__tests__/utils';
import { TIME_SAVED_NODE_TYPE } from '@/app/constants';
import { usePostHog } from '@/app/stores/posthog.store';
import { useNodeCreatorStore } from '@/features/shared/nodeCreator/nodeCreator.store';
import WorkflowSettingsVue from '@/features/workflows/components/WorkflowSettings/WorkflowSettings.vue';
import {
	createWorkflowSettingsStubs,
	getOptionLabels,
	getSavedSettings,
	saveSettings,
	selectOption,
	setupWorkflowSettingsTest,
	TEST_WORKFLOW_ID,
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

const onModalClose = vi.fn();
const renderComponent = createComponentRenderer(WorkflowSettingsVue, {
	global: { stubs: createWorkflowSettingsStubs(onModalClose) },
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

		it('names the instance default in the first option of each select', async () => {
			context.settingsStore.saveDataErrorExecution = 'none';
			context.settingsStore.saveDataSuccessExecution = 'all';
			context.settingsStore.saveManualExecutions = true;
			context.settingsStore.saveDataProgressExecution = false;

			const rendered = await renderSettings();

			const firstOption = async (testId: string) =>
				(await getOptionLabels(rendered.getByTestId(testId)))[0];
			expect(await firstOption('workflow-settings-save-failed-executions')).toBe(
				'Default - Do not save',
			);
			expect(await firstOption('workflow-settings-save-success-executions')).toBe('Default - Save');
			expect(await firstOption('workflow-settings-save-manual-executions')).toBe('Default - Save');
			expect(await firstOption('workflow-settings-save-execution-progress')).toBe(
				'Default - Do not save',
			);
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

	describe('error workflow', () => {
		it('asks only for workflows that are not archived and have an error trigger', async () => {
			await renderSettings();

			expect(context.workflowsListStore.searchWorkflows).toHaveBeenCalledWith({
				query: undefined,
				isArchived: false,
				triggerNodeTypes: ['n8n-nodes-base.errorTrigger'],
			});
		});

		it('lists "no workflow" first, then the workflows by name without regard to case', async () => {
			context.workflowsListStore.searchWorkflows.mockResolvedValue([
				createTestWorkflow({ id: 'wf-z', name: 'Zebra alerts' }),
				createTestWorkflow({ id: 'wf-a', name: 'alpha alerts' }),
				createTestWorkflow({ id: 'wf-m', name: 'Monitor' }),
			]);

			const rendered = await renderSettings();

			expect(await getOptionLabels(rendered.getByTestId('error-workflow'))).toEqual([
				'- No Workflow -',
				'alpha alerts',
				'Monitor',
				'Zebra alerts',
			]);
		});

		it('does not let the user pick a workflow that is not published', async () => {
			context.workflowsListStore.searchWorkflows.mockResolvedValue([
				createTestWorkflow({ id: 'wf-off', name: 'Draft handler', active: false }),
				createTestWorkflow({ id: 'wf-on', name: 'Live handler', active: true }),
			]);
			const rendered = await renderSettings();

			const options = Array.from(await getDropdownItems(rendered.getByTestId('error-workflow')));
			const draft = options.find((option) => option.textContent?.includes('Draft handler'));
			const live = options.find((option) => option.textContent?.includes('Live handler'));

			expect(draft).toHaveClass('is-disabled');
			expect(live).not.toHaveClass('is-disabled');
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
			).toEqual(['v0', 'v1']);
		});

		it('offers v2 when the v2 experiment is on', async () => {
			enableV2Experiment();

			const rendered = await renderSettings();

			expect(
				await getOptionLabels(rendered.getByTestId('workflow-settings-execution-order')),
			).toEqual(['v0', 'v1', 'v2']);
		});

		it('shows a status badge beside each execution logic version', async () => {
			enableV2Experiment();
			const rendered = await renderSettings();

			const dropdownItems = await getDropdownItems(
				rendered.getByTestId('workflow-settings-execution-order'),
			);
			const expectedBadges = [
				{ label: 'Legacy', variant: 'subtle' },
				{ label: 'Recommended', variant: 'success' },
				{ label: 'Experimental', variant: 'warning' },
			] as const;

			expect(dropdownItems).toHaveLength(expectedBadges.length);
			expectedBadges.forEach(({ label, variant }, index) => {
				const option = dropdownItems[index];
				if (!option) {
					throw new Error(`Missing execution logic option ${label}`);
				}
				const badge = within(option).getByText(label).closest('.n8n-badge');
				expect(badge?.className).toContain(variant);
			});
		});

		it('offers v2 for a workflow that already uses it, with the experiment off', async () => {
			context.workflowDocumentStore.setSettings({ executionOrder: 'v1', binaryMode: 'combined' });

			const rendered = await renderSettings();

			expect(
				await getOptionLabels(rendered.getByTestId('workflow-settings-execution-order')),
			).toContain('v2');
		});

		it('saves v2 as execution order v1 with combined binary data and warns the user', async () => {
			enableV2Experiment();
			context.workflowDocumentStore.setSettings({ executionOrder: 'v0' });
			const rendered = await renderSettings();

			await selectOption(rendered.getByTestId('workflow-settings-execution-order'), 'v2');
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

			await selectOption(rendered.getByTestId('workflow-settings-execution-order'), 'v0');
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

			expect(onModalClose).toHaveBeenCalledTimes(1);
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
