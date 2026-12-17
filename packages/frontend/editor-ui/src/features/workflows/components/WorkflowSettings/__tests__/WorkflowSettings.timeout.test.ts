import { reactive } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { fireEvent } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import WorkflowSettingsVue from '@/features/workflows/components/WorkflowSettings/WorkflowSettings.vue';
import {
	getSavedSettings,
	saveSettings,
	setupWorkflowSettingsTest,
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

const renderComponent = createComponentRenderer(WorkflowSettingsVue, {
	global: { stubs: workflowSettingsStubs },
});

const ONE_HOUR = 3600;

describe('WorkflowSettings timeout', () => {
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

	async function setTimeoutField(
		rendered: Awaited<ReturnType<typeof renderSettings>>,
		field: 'hours' | 'minutes' | 'seconds',
		value: string,
	) {
		await fireEvent.update(rendered.getByTestId(`workflow-settings-timeout-${field}`), value);
	}

	it('hides the timeout fields when the workflow has no timeout', async () => {
		const rendered = await renderSettings();

		expect(rendered.getByTestId('workflow-settings-timeout-workflow')).toHaveAttribute(
			'aria-checked',
			'false',
		);
		expect(rendered.queryByTestId('workflow-settings-timeout-form')).not.toBeInTheDocument();
	});

	it('shows the stored timeout as hours, minutes and seconds', async () => {
		context.workflowDocumentStore.setSettings({ executionOrder: 'v1', executionTimeout: 3747 });

		const rendered = await renderSettings();

		expect(rendered.getByTestId('workflow-settings-timeout-workflow')).toHaveAttribute(
			'aria-checked',
			'true',
		);
		expect(rendered.getByTestId('workflow-settings-timeout-hours')).toHaveValue('1');
		expect(rendered.getByTestId('workflow-settings-timeout-minutes')).toHaveValue('2');
		expect(rendered.getByTestId('workflow-settings-timeout-seconds')).toHaveValue('27');
	});

	it('uses the instance timeout when the workflow has none stored', async () => {
		context.rootStore.setExecutionTimeout(120);

		const rendered = await renderSettings();

		expect(rendered.getByTestId('workflow-settings-timeout-minutes')).toHaveValue('2');
	});

	it('shows the timeout fields when the user turns the timeout on', async () => {
		const rendered = await renderSettings();

		await userEvent.click(rendered.getByTestId('workflow-settings-timeout-workflow'));

		expect(rendered.getByTestId('workflow-settings-timeout-form')).toBeVisible();
		expect(rendered.getByTestId('workflow-settings-timeout-hours')).toHaveValue('0');
	});

	it('saves the timeout as a total number of seconds', async () => {
		const rendered = await renderSettings();

		await userEvent.click(rendered.getByTestId('workflow-settings-timeout-workflow'));
		await setTimeoutField(rendered, 'hours', '1');
		await setTimeoutField(rendered, 'minutes', '1');
		await setTimeoutField(rendered, 'seconds', '30');
		await saveSettings(rendered);

		expect(getSavedSettings(context.workflowsStore).executionTimeout).toBe(3690);
	});

	it('saves -1 when the user turns a stored timeout off', async () => {
		context.workflowDocumentStore.setSettings({ executionOrder: 'v1', executionTimeout: 600 });
		const rendered = await renderSettings();

		await userEvent.click(rendered.getByTestId('workflow-settings-timeout-workflow'));
		await saveSettings(rendered);

		expect(rendered.queryByTestId('workflow-settings-timeout-form')).not.toBeInTheDocument();
		expect(getSavedSettings(context.workflowsStore).executionTimeout).toBe(-1);
	});

	it('does not send the instance maximum timeout with the settings', async () => {
		context.rootStore.setMaxExecutionTimeout(ONE_HOUR);
		const rendered = await renderSettings();

		await saveSettings(rendered);

		expect(getSavedSettings(context.workflowsStore)).not.toHaveProperty('maxExecutionTimeout');
	});

	it('refuses to save a timeout that is on and set to 0', async () => {
		const rendered = await renderSettings();

		await userEvent.click(rendered.getByTestId('workflow-settings-timeout-workflow'));
		await saveSettings(rendered);

		expect(context.workflowsStore.updateWorkflow).not.toHaveBeenCalled();
		expect(toast.showError).toHaveBeenCalledWith(
			new Error('Timeout is activated but set to 0'),
			'Problem saving settings',
			{ message: 'There was a problem saving the settings:' },
		);
		expect(toast.showMessage).not.toHaveBeenCalled();
	});

	it('refuses to save a timeout above the instance maximum', async () => {
		context.rootStore.setMaxExecutionTimeout(ONE_HOUR);
		const rendered = await renderSettings();

		await userEvent.click(rendered.getByTestId('workflow-settings-timeout-workflow'));
		await setTimeoutField(rendered, 'hours', '1');
		await setTimeoutField(rendered, 'seconds', '1');
		await saveSettings(rendered);

		expect(context.workflowsStore.updateWorkflow).not.toHaveBeenCalled();
		expect(toast.showError).toHaveBeenCalledWith(
			new Error('Maximum timeout is: 1 hours, 0 minutes, 0 seconds'),
			'Problem saving settings',
			{ message: 'The timeout is longer than allowed:' },
		);
	});

	it('saves a timeout equal to the instance maximum', async () => {
		context.rootStore.setMaxExecutionTimeout(ONE_HOUR);
		const rendered = await renderSettings();

		await userEvent.click(rendered.getByTestId('workflow-settings-timeout-workflow'));
		await setTimeoutField(rendered, 'hours', '1');
		await saveSettings(rendered);

		expect(getSavedSettings(context.workflowsStore).executionTimeout).toBe(ONE_HOUR);
		expect(toast.showError).not.toHaveBeenCalled();
	});

	it('counts an emptied field as 0', async () => {
		context.workflowDocumentStore.setSettings({ executionOrder: 'v1', executionTimeout: 3747 });
		const rendered = await renderSettings();

		await setTimeoutField(rendered, 'hours', '');
		await saveSettings(rendered);

		expect(getSavedSettings(context.workflowsStore).executionTimeout).toBe(147);
	});

	// Current behaviour, not the wanted one: text that is not a number becomes NaN, and NaN
	// passes the "set to 0" check and the maximum check.
	// Change this test with the fix: https://linear.app/n8n/issue/CAP-843
	it('sends NaN when a timeout field holds text that is not a number', async () => {
		context.rootStore.setMaxExecutionTimeout(ONE_HOUR);
		const rendered = await renderSettings();

		await userEvent.click(rendered.getByTestId('workflow-settings-timeout-workflow'));
		await setTimeoutField(rendered, 'minutes', 'abc');
		await saveSettings(rendered);

		expect(toast.showError).not.toHaveBeenCalled();
		expect(getSavedSettings(context.workflowsStore).executionTimeout).toBeNaN();
	});
});
