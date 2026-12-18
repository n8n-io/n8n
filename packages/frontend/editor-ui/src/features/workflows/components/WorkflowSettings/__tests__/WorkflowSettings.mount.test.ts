import { reactive } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { createComponentRenderer } from '@/__tests__/render';
import WorkflowSettingsVue from '@/features/workflows/components/WorkflowSettings/WorkflowSettings.vue';
import {
	getSavedSettings,
	isWorkflowSettingsModalOpen,
	saveSettings,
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

const track = vi.fn();
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

const runExternalHook = vi.fn().mockResolvedValue(undefined);
vi.mock('@/app/composables/useExternalHooks', () => ({
	useExternalHooks: () => ({ run: runExternalHook }),
}));

const renderComponent = createComponentRenderer(WorkflowSettingsVue, {
	global: { stubs: workflowSettingsStubs },
});

describe('WorkflowSettings mount', () => {
	let context: WorkflowSettingsTestContext;

	afterEach(() => {
		vi.clearAllMocks();
	});

	async function renderSettings() {
		const rendered = renderComponent({ pinia: context.pinia });
		await flushPromises();
		return rendered;
	}

	describe('for a workflow that was never saved', () => {
		beforeEach(() => {
			context = setupWorkflowSettingsTest({ isSaved: false });
		});

		it('shows an error, closes the modal and loads nothing', async () => {
			await renderSettings();

			expect(toast.showMessage).toHaveBeenCalledWith({
				title: 'No workflow active',
				message: 'No workflow active to display settings of.',
				type: 'error',
				duration: 0,
			});
			expect(isWorkflowSettingsModalOpen(context.uiStore)).toBe(false);
			expect(context.workflowsListStore.fetchWorkflow).not.toHaveBeenCalled();
			expect(track).not.toHaveBeenCalled();
		});
	});

	describe('for a saved workflow', () => {
		beforeEach(() => {
			context = setupWorkflowSettingsTest();
		});

		it('loads the workflow and reports that the settings opened', async () => {
			await renderSettings();

			expect(context.workflowsListStore.fetchWorkflow).toHaveBeenCalledWith(TEST_WORKFLOW_ID);
			expect(isWorkflowSettingsModalOpen(context.uiStore)).toBe(true);
			expect(track).toHaveBeenCalledWith('User opened workflow settings', {
				workflow_id: TEST_WORKFLOW_ID,
			});
			expect(runExternalHook).toHaveBeenCalledWith('workflowSettings.dialogVisibleChanged', {
				dialogVisible: true,
			});
		});

		it('shows an error when the data fails to load, and still shows the stored settings', async () => {
			const loadError = new Error('Network down');
			context.workflowsListStore.fetchWorkflow = vi.fn().mockRejectedValue(loadError);
			context.workflowDocumentStore.setSettings({ executionOrder: 'v1', executionTimeout: 60 });

			const rendered = await renderSettings();

			expect(toast.showError).toHaveBeenCalledWith(loadError, 'Problem loading settings', {
				message: 'The following error occurred loading the data:',
			});
			expect(isWorkflowSettingsModalOpen(context.uiStore)).toBe(true);
			expect(rendered.getByTestId('workflow-settings-timeout-minutes')).toHaveValue('1');
		});

		// `executionOrder` and `binaryMode` come from the workflow document, which always holds
		// them (v1 and separate for a workflow that stores none). The modal never fills them.
		it('fills each unset setting with its default', async () => {
			context.settingsStore.settings.workflowCallerPolicyDefaultOption = 'any';
			const rendered = await renderSettings();

			await saveSettings(rendered);

			expect(getSavedSettings(context.workflowsStore)).toEqual({
				timeSavedMode: 'fixed',
				errorWorkflow: 'DEFAULT',
				timezone: 'DEFAULT',
				saveDataErrorExecution: 'DEFAULT',
				saveDataSuccessExecution: 'DEFAULT',
				saveExecutionProgress: 'DEFAULT',
				saveManualExecutions: 'DEFAULT',
				callerPolicy: 'any',
				executionTimeout: -1,
				executionOrder: 'v1',
				binaryMode: 'separate',
				availableInMCP: false,
				redactCallerExecutions: true,
			});
		});

		it('keeps each stored setting as it is', async () => {
			const stored = {
				timeSavedMode: 'dynamic',
				errorWorkflow: 'wf-9',
				timezone: 'Asia/Tokyo',
				saveDataErrorExecution: 'none',
				saveDataSuccessExecution: 'none',
				saveExecutionProgress: true,
				saveManualExecutions: true,
				callerPolicy: 'none',
				executionTimeout: 90,
				executionOrder: 'v1',
				binaryMode: 'combined',
				availableInMCP: true,
				redactCallerExecutions: false,
			} as const;
			context.settingsStore.settings.workflowCallerPolicyDefaultOption = 'any';
			context.workflowDocumentStore.setSettings(stored);
			const rendered = await renderSettings();

			await saveSettings(rendered);

			expect(getSavedSettings(context.workflowsStore)).toEqual(stored);
		});
	});
});
