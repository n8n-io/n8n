import { reactive } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { fireEvent } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import WorkflowSettingsVue from '@/features/workflows/components/WorkflowSettings/WorkflowSettings.vue';
import {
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

describe('WorkflowSettings save flow', () => {
	let context: WorkflowSettingsTestContext;

	beforeEach(() => {
		context = setupWorkflowSettingsTest();
		context.settingsStore.getTimezones = vi
			.fn()
			.mockResolvedValue({ 'Europe/Berlin': 'Europe/Berlin', 'Asia/Tokyo': 'Asia/Tokyo' });
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	async function renderSettings() {
		const rendered = renderComponent({ pinia: context.pinia });
		await flushPromises();
		return rendered;
	}

	describe('when the save request succeeds', () => {
		it('shows a success message and closes the modal', async () => {
			const rendered = await renderSettings();

			await saveSettings(rendered);

			expect(toast.showMessage).toHaveBeenCalledWith({
				title: 'Workflow settings saved',
				type: 'success',
			});
			expect(toast.showError).not.toHaveBeenCalled();
			expect(isWorkflowSettingsModalOpen(context.uiStore)).toBe(false);
		});

		it('sends the request for the open workflow with its version and checksum', async () => {
			context.workflowDocumentStore.setVersionData({
				versionId: 'version-7',
				name: null,
				description: null,
			});
			context.workflowDocumentStore.setChecksum('checksum-7');
			const rendered = await renderSettings();

			await saveSettings(rendered);

			expect(context.workflowsStore.updateWorkflow).toHaveBeenCalledTimes(1);
			const [workflowId, payload] = vi.mocked(context.workflowsStore.updateWorkflow).mock.calls[0];
			expect(workflowId).toBe(TEST_WORKFLOW_ID);
			expect(payload.versionId).toBe('version-7');
			expect(payload.expectedChecksum).toBe('checksum-7');
		});

		it('stores the changed setting in the workflow document without the "DEFAULT" markers', async () => {
			const rendered = await renderSettings();

			await selectOption(rendered.getByTestId('workflow-settings-timezone'), 'Europe/Berlin');
			await saveSettings(rendered);

			const stored = context.workflowDocumentStore.getSettingsSnapshot();
			expect(stored.timezone).toBe('Europe/Berlin');
			expect(stored).not.toHaveProperty('errorWorkflow');
			expect(stored).not.toHaveProperty('saveDataErrorExecution');
			expect(Object.values(stored)).not.toContain('DEFAULT');
		});

		it('stores the timeout in seconds in the workflow document without the instance maximum', async () => {
			context.rootStore.setMaxExecutionTimeout(3600);
			const rendered = await renderSettings();

			await userEvent.click(rendered.getByTestId('workflow-settings-timeout-workflow'));
			await fireEvent.update(rendered.getByTestId('workflow-settings-timeout-minutes'), '30');
			await saveSettings(rendered);

			const stored = context.workflowDocumentStore.getSettingsSnapshot();
			expect(stored.executionTimeout).toBe(1800);
			expect(stored).not.toHaveProperty('maxExecutionTimeout');
		});

		it('reports the save to telemetry and to the external hook with the old settings', async () => {
			context.workflowDocumentStore.setSettings({
				executionOrder: 'v1',
				timezone: 'Asia/Tokyo',
				timeSavedPerExecution: 12,
			});
			const rendered = await renderSettings();

			await selectOption(rendered.getByTestId('workflow-settings-timezone'), 'Europe/Berlin');
			await saveSettings(rendered);

			expect(track).toHaveBeenCalledWith('User updated workflow settings', {
				workflow_id: TEST_WORKFLOW_ID,
				time_saved: 12,
				time_saved_mode: 'fixed',
				error_workflow: 'DEFAULT',
			});
			expect(runExternalHook).toHaveBeenCalledWith('workflowSettings.saveSettings', {
				oldSettings: expect.objectContaining({ timezone: 'Asia/Tokyo' }),
			});
			expect(runExternalHook).toHaveBeenCalledWith('workflowSettings.dialogVisibleChanged', {
				dialogVisible: false,
			});
		});
	});

	describe('when the save request fails', () => {
		const saveError = new Error('Conflict');

		beforeEach(() => {
			vi.mocked(context.workflowsStore.updateWorkflow).mockRejectedValueOnce(saveError);
		});

		it('shows the error and keeps the modal open', async () => {
			const rendered = await renderSettings();

			await saveSettings(rendered);

			expect(toast.showError).toHaveBeenCalledWith(saveError, 'Problem saving settings');
			expect(toast.showMessage).not.toHaveBeenCalled();
			expect(isWorkflowSettingsModalOpen(context.uiStore)).toBe(true);
			expect(track).not.toHaveBeenCalledWith('User updated workflow settings', expect.anything());
		});

		it('does not change the workflow document', async () => {
			context.workflowDocumentStore.setSettings({ executionOrder: 'v1', timezone: 'Asia/Tokyo' });
			const rendered = await renderSettings();

			await selectOption(rendered.getByTestId('workflow-settings-timezone'), 'Europe/Berlin');
			await saveSettings(rendered);

			expect(context.workflowDocumentStore.getSettingsSnapshot().timezone).toBe('Asia/Tokyo');
		});

		it('keeps the edited values and saves them on the next try', async () => {
			const rendered = await renderSettings();

			await selectOption(rendered.getByTestId('workflow-settings-timezone'), 'Europe/Berlin');
			await saveSettings(rendered);
			await saveSettings(rendered);

			expect(context.workflowsStore.updateWorkflow).toHaveBeenCalledTimes(2);
			expect(getSavedSettings(context.workflowsStore).timezone).toBe('Europe/Berlin');
			expect(toast.showMessage).toHaveBeenCalledWith({
				title: 'Workflow settings saved',
				type: 'success',
			});
			expect(isWorkflowSettingsModalOpen(context.uiStore)).toBe(false);
		});

		it('checks the maximum timeout again on the next try', async () => {
			context.rootStore.setMaxExecutionTimeout(3600);
			const rendered = await renderSettings();

			await saveSettings(rendered);
			await userEvent.click(rendered.getByTestId('workflow-settings-timeout-workflow'));
			await fireEvent.update(rendered.getByTestId('workflow-settings-timeout-hours'), '5');
			await saveSettings(rendered);

			expect(toast.showError).toHaveBeenCalledTimes(2);
			expect(toast.showError).toHaveBeenLastCalledWith(
				new Error('Maximum timeout is: 1 hours, 0 minutes, 0 seconds'),
				'Problem saving settings',
				{ message: 'The timeout is longer than allowed:' },
			);
			expect(context.workflowsStore.updateWorkflow).toHaveBeenCalledTimes(1);
			expect(isWorkflowSettingsModalOpen(context.uiStore)).toBe(true);
		});
	});
});
