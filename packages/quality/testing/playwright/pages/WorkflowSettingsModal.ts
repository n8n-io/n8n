import type { Locator, Page } from '@playwright/test';

import { BasePage } from './BasePage';
import { WorkflowMenu } from './components/WorkflowMenu';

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

	getRedactProductionInput(): Locator {
		return this.getRedactProductionSelect().locator('input');
	}

	getRedactManualInput(): Locator {
		return this.getRedactManualSelect().locator('input');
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
		return this.page.getByTestId('workflow-settings-save-button').getByRole('button');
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
