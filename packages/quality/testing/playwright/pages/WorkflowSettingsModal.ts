import type { Locator, Page } from '@playwright/test';

import { BasePage } from './BasePage';
import { WorkflowMenu } from './components/WorkflowMenu';

type TimeoutValue = {
	hours: number;
	minutes: number;
	seconds: number;
};

export class WorkflowSettingsModal extends BasePage {
	private readonly workflowMenu: WorkflowMenu;

	constructor(page: Page) {
		super(page);
		this.workflowMenu = new WorkflowMenu(page);
	}

	get container() {
		return this.page.getByTestId('workflow-settings-dialog');
	}

	getModal(): Locator {
		return this.container;
	}

	/** The label cell of a setting row, by its exact text. */
	getSettingLabel(text: string): Locator {
		return this.container.getByText(text, { exact: true });
	}

	getErrorWorkflowField(): Locator {
		return this.container.getByTestId('workflow-settings-error-workflow');
	}

	getErrorWorkflowList(): Locator {
		// The select teleports the list outside the dialog. The dialog marks that
		// list hidden from assistive tech, while it stays on screen.
		return this.page.getByRole('listbox', { includeHidden: true }).filter({ visible: true });
	}

	getErrorWorkflowWarning(workflowName: string): Locator {
		return this.getVisiblePopoverOption(workflowName, { exact: true }).locator(
			'[data-grace-area-trigger]',
		);
	}

	getTimezoneField(): Locator {
		return this.container.getByTestId('workflow-settings-timezone');
	}

	getSaveFailedExecutionsField(): Locator {
		return this.container.getByTestId('workflow-settings-save-failed-executions');
	}

	getSaveSuccessExecutionsField(): Locator {
		return this.container.getByTestId('workflow-settings-save-success-executions');
	}

	getSaveManualExecutionsField(): Locator {
		return this.container.getByTestId('workflow-settings-save-manual-executions');
	}

	getSaveExecutionProgressField(): Locator {
		return this.container.getByTestId('workflow-settings-save-execution-progress');
	}

	getTimeoutSwitch(): Locator {
		return this.container.getByTestId('workflow-settings-timeout-workflow');
	}

	getTimeoutInput(): Locator {
		return this.container.getByTestId('workflow-settings-timeout-form').locator('input').first();
	}

	/** The timeout inputs have no test ids. Their order is hours, minutes, seconds. */
	private getTimeoutInputs(): Locator {
		return this.container.getByTestId('workflow-settings-timeout-form').locator('input');
	}

	getTimeoutHoursInput(): Locator {
		return this.getTimeoutInputs().nth(0);
	}

	getTimeoutMinutesInput(): Locator {
		return this.getTimeoutInputs().nth(1);
	}

	getTimeoutSecondsInput(): Locator {
		return this.getTimeoutInputs().nth(2);
	}

	getExecutionOrderField(): Locator {
		return this.container.getByTestId('workflow-settings-execution-order');
	}

	getCallerPolicyField(): Locator {
		return this.container.getByTestId('workflow-caller-policy-select');
	}

	getCallerIdsInput(): Locator {
		return this.container.getByTestId('workflow-caller-policy-workflow-ids');
	}

	getCustomSpanAttributesConfigureButton(): Locator {
		return this.container.getByTestId('workflow-settings-custom-telemetry-tags-configure');
	}

	getCustomSpanAttributesError(): Locator {
		return this.container.getByTestId('workflow-settings-custom-telemetry-tags-error');
	}

	getTimeSavedModeField(): Locator {
		return this.container.getByTestId('workflow-settings-time-saved-mode');
	}

	getTimeSavedInput(): Locator {
		return this.container
			.getByTestId('workflow-settings-time-saved-per-execution')
			.locator('input');
	}

	/** The input of an N8nSelect shows the label of the selected option. */
	getSelectInput(field: Locator): Locator {
		return field.locator('input');
	}

	/**
	 * The label of a closed N8nSelect2. The test id is the trigger, and the
	 * trigger has no input.
	 */
	getSelectLabel(field: Locator): Locator {
		return field;
	}

	/** Opens a select field and selects the option with the given label. */
	async selectOption(field: Locator, label: string | RegExp): Promise<void> {
		await field.click();
		const option = this.getVisiblePopoverOption(label, { exact: true });
		await option.click();
		// The next select must not find this option while the list closes.
		await option.waitFor({ state: 'hidden' });
	}

	/** The timezone list is long, so type the name to filter it first. */
	async selectTimezone(name: string): Promise<void> {
		await this.getTimezoneField().click();
		await this.getSelectInput(this.getTimezoneField()).fill(name);
		// An exact match does not select the "Default - <timezone>" option.
		const option = this.getVisiblePopoverOption(name, { exact: true });
		await option.click();
		await option.waitFor({ state: 'hidden' });
	}

	async setTimeout(time: TimeoutValue): Promise<void> {
		await this.getTimeoutHoursInput().fill(String(time.hours));
		await this.getTimeoutMinutesInput().fill(String(time.minutes));
		await this.getTimeoutSecondsInput().fill(String(time.seconds));
	}

	getEngineTypeSelect(): Locator {
		return this.container.getByTestId('workflow-settings-engine-type-select');
	}

	async selectEngineType(label: string): Promise<void> {
		await this.getEngineTypeSelect().click();
		// An option's name is its label, then its description. Match the label only.
		const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		await this.getVisiblePopoverOption(new RegExp(`^${escaped}(\\s|$)`)).click();
	}

	getRedactProductionSelect(): Locator {
		return this.container.getByTestId('workflow-settings-redact-production-select');
	}

	getRedactManualSelect(): Locator {
		return this.container.getByTestId('workflow-settings-redact-manual-select');
	}

	getRedactProductionCombobox(): Locator {
		return this.getRedactProductionSelect();
	}

	getRedactManualCombobox(): Locator {
		return this.getRedactManualSelect();
	}

	async hoverRedactProductionSelect(): Promise<void> {
		await this.getRedactProductionSelect().hover();
	}

	async hoverRedactManualSelect(): Promise<void> {
		await this.getRedactManualSelect().hover();
	}

	async selectManualRedactMode(mode: string): Promise<void> {
		await this.getRedactManualSelect().click();
		await this.getVisiblePopoverOption(mode, { exact: true }).click();
	}

	getSaveButton(): Locator {
		// Not scoped to `this.container`: the container test-id lives on the
		// modal's content slot, while the save button renders in the modal's
		// footer slot — a sibling of the content, so a container-scoped lookup
		// never matches.
		return this.page.getByTestId('workflow-settings-save-button');
	}

	async open(): Promise<void> {
		await this.workflowMenu.openSettings();
		await this.waitUntilLoaded();
	}

	private async waitUntilLoaded(): Promise<void> {
		// `v-loading` directive's class
		await this.container.locator('.el-loading-mask').waitFor({ state: 'detached' });
	}

	async clickSave(): Promise<void> {
		await this.getSaveButton().click();
	}

	async selectErrorWorkflow(workflowName: string): Promise<void> {
		await this.getErrorWorkflowField().click();
		await this.getVisiblePopoverOption(workflowName).first().click();
	}
}
