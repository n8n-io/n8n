import { reactive } from 'vue';
import { flushPromises } from '@vue/test-utils';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import WorkflowSettingsVue from '@/features/workflows/components/WorkflowSettings/WorkflowSettings.vue';
import {
	getSavedSettings,
	getTimeoutInput,
	saveSettings,
	setTimeoutField,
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

	async function openTimeoutTooltip(rendered: Awaited<ReturnType<typeof renderSettings>>) {
		const form = rendered.getByTestId('workflow-settings-timeout-form');
		const icon = form.querySelector('svg');
		if (!icon) throw new Error('There is no timeout help icon');
		await userEvent.hover(icon);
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
		expect(getTimeoutInput(rendered, 'hours')).toHaveValue('1');
		expect(getTimeoutInput(rendered, 'minutes')).toHaveValue('2');
		expect(getTimeoutInput(rendered, 'seconds')).toHaveValue('27');
	});

	it('uses the instance timeout when the workflow has none stored', async () => {
		context.rootStore.setExecutionTimeout(120);

		const rendered = await renderSettings();

		expect(getTimeoutInput(rendered, 'minutes')).toHaveValue('2');
	});

	it('shows the timeout fields when the user turns the timeout on', async () => {
		const rendered = await renderSettings();

		await userEvent.click(rendered.getByTestId('workflow-settings-timeout-workflow'));

		expect(rendered.getByTestId('workflow-settings-timeout-form')).toBeVisible();
		expect(getTimeoutInput(rendered, 'hours')).toHaveValue('0');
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

	it('explains the instance maximum in the timeout tooltip', async () => {
		context.rootStore.setMaxExecutionTimeout(ONE_HOUR);
		context.workflowDocumentStore.setSettings({ executionOrder: 'v1', executionTimeout: 60 });
		const rendered = await renderSettings();

		await openTimeoutTooltip(rendered);

		expect(
			await rendered.findByText(
				'How long the workflow should wait before timing out. The maximum is 1 hour.',
			),
		).toBeVisible();
	});

	it('lists every unit of the instance maximum in the timeout tooltip', async () => {
		context.rootStore.setMaxExecutionTimeout(3723);
		context.workflowDocumentStore.setSettings({ executionOrder: 'v1', executionTimeout: 60 });
		const rendered = await renderSettings();

		await openTimeoutTooltip(rendered);

		expect(
			await rendered.findByText(
				'How long the workflow should wait before timing out. The maximum is 1 hour, 2 minutes, and 3 seconds.',
			),
		).toBeVisible();
	});

	it('keeps an entered timeout above the instance maximum and rejects the save', async () => {
		context.rootStore.setMaxExecutionTimeout(ONE_HOUR);
		const rendered = await renderSettings();

		await userEvent.click(rendered.getByTestId('workflow-settings-timeout-workflow'));
		await setTimeoutField(rendered, 'minutes', '30');
		await setTimeoutField(rendered, 'hours', '1');

		expect(getTimeoutInput(rendered, 'hours')).toHaveValue('1');
		expect(getTimeoutInput(rendered, 'minutes')).toHaveValue('30');
		expect(getTimeoutInput(rendered, 'seconds')).toHaveValue('0');

		await saveSettings(rendered);

		expect(context.workflowsStore.updateWorkflow).not.toHaveBeenCalled();
		expect(toast.showError).toHaveBeenCalledWith(
			new Error('Maximum Timeout is: 1 hour'),
			'Problem saving settings',
			{ message: 'The timeout is longer than allowed:' },
		);
	});

	it('keeps a stored timeout above the instance maximum and rejects the save', async () => {
		context.rootStore.setMaxExecutionTimeout(ONE_HOUR);
		context.workflowDocumentStore.setSettings({
			executionOrder: 'v1',
			executionTimeout: 7323,
		});
		const rendered = await renderSettings();

		expect(getTimeoutInput(rendered, 'hours')).toHaveValue('2');
		expect(getTimeoutInput(rendered, 'minutes')).toHaveValue('2');
		expect(getTimeoutInput(rendered, 'seconds')).toHaveValue('3');

		await userEvent.click(getTimeoutInput(rendered, 'hours'));
		await userEvent.tab();
		await userEvent.tab();

		expect(getTimeoutInput(rendered, 'hours')).toHaveValue('2');
		expect(getTimeoutInput(rendered, 'minutes')).toHaveValue('2');
		expect(getTimeoutInput(rendered, 'seconds')).toHaveValue('3');

		await saveSettings(rendered);

		expect(context.workflowsStore.updateWorkflow).not.toHaveBeenCalled();
		expect(toast.showError).toHaveBeenCalledWith(
			new Error('Maximum Timeout is: 1 hour'),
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

	it('ignores text that is not a number and keeps the timeout at 0', async () => {
		context.rootStore.setMaxExecutionTimeout(ONE_HOUR);
		const rendered = await renderSettings();

		await userEvent.click(rendered.getByTestId('workflow-settings-timeout-workflow'));
		await setTimeoutField(rendered, 'minutes', 'abc');

		expect(getTimeoutInput(rendered, 'minutes')).toHaveValue('0');
		await saveSettings(rendered);
		expect(context.workflowsStore.updateWorkflow).not.toHaveBeenCalled();
		expect(toast.showError).toHaveBeenCalledWith(
			new Error('Timeout is activated but set to 0'),
			'Problem saving settings',
			{ message: 'There was a problem saving the settings:' },
		);
	});
});
