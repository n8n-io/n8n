import type { Locator } from '@playwright/test';

import { BasePage } from './BasePage';
import { LogsPanel } from './components/LogsPanel';
import { MessageBox } from './components/messageBoxLocators';

export class ExecutionsPage extends BasePage {
	async goto(projectId?: string) {
		const url = projectId ? `/projects/${projectId}/executions` : '/home/executions';
		await this.page.goto(url);
	}

	readonly logsPanel = new LogsPanel(this.getPreview().getByTestId('logs-panel'));

	async clickDebugInEditorButton(): Promise<void> {
		await this.getDebugButton().click();
	}

	async clickCopyToEditorButton(): Promise<void> {
		await this.getDebugButton().click();
	}

	getExecutionItems(): Locator {
		return this.page.locator('div.execution-card');
	}

	getExecutionItem(executionId: string): Locator {
		return this.page.getByTestId(`execution-details-${executionId}`);
	}

	getLastExecutionItem(): Locator {
		const executionItems = this.getExecutionItems();
		return executionItems.nth(0);
	}

	getAutoRefreshButton() {
		return this.page.getByTestId('auto-refresh-switch');
	}

	getDebugButton(): Locator {
		return this.page.getByTestId('execution-debug-button');
	}

	async hoverDebugButton(): Promise<void> {
		await this.getDebugButton().hover();
	}

	getPreview(): Locator {
		return this.page.getByTestId('execution-preview-host');
	}

	getPreviewId(): Locator {
		return this.page.getByTestId('execution-preview-id');
	}

	getPreviewCanvasNodes(): Locator {
		return this.getPreview().getByTestId('canvas-node');
	}

	async clickLastExecutionItem(): Promise<void> {
		const executionItem = this.getLastExecutionItem();
		await executionItem.click();
	}

	/**
	 * Handle the pinned nodes confirmation dialog.
	 * @param action - The action to take.
	 */
	async handlePinnedNodesConfirmation(action: 'Unpin' | 'Cancel'): Promise<void> {
		await this.page.getByRole('button', { name: action }).click();
	}

	getExecutionsList(): Locator {
		return this.page.getByTestId('current-executions-list');
	}

	getGlobalExecutionItems(): Locator {
		return this.page.getByTestId('global-execution-list-item');
	}

	getExecutionsSidebar(): Locator {
		return this.page.getByTestId('executions-sidebar');
	}

	getExecutionsEmptyList(): Locator {
		return this.page.getByTestId('execution-list-empty');
	}

	getNoTriggerContent(): Locator {
		return this.page.getByTestId('workflow-execution-no-trigger-content');
	}

	getAddFirstStepButton(): Locator {
		return this.page.getByRole('button', { name: 'Add first step' });
	}

	getNoContent(): Locator {
		return this.page.getByTestId('workflow-execution-no-content');
	}

	getSuccessfulExecutionItems(): Locator {
		return this.page.locator('[data-test-execution-status="success"]');
	}

	getFailedExecutionItems(): Locator {
		return this.page.locator('[data-test-execution-status="error"]');
	}

	/**
	 * Scroll the executions list to the bottom to trigger lazy loading
	 */
	async scrollExecutionsListToBottom(): Promise<void> {
		// A list that is already at the bottom loads more only after it leaves the bottom
		await this.getExecutionsList().evaluate(async (el) => {
			el.scrollTo(0, 0);
			await new Promise(requestAnimationFrame);
			await new Promise(requestAnimationFrame);
			el.scrollTo(0, el.scrollHeight);
		});
	}

	/**
	 * Get error notifications shown while previewing an execution. The preview
	 * renders natively, so its notifications surface at the app level.
	 */
	getErrorNotificationsInPreview(): Locator {
		return this.page.locator('.el-notification:has(.el-notification--error)');
	}

	getFirstExecutionItem(): Locator {
		return this.getExecutionItems().first();
	}

	async deleteExecutionInPreview(): Promise<void> {
		await this.page.getByTestId('execution-preview-delete-button').click();
		await new MessageBox(this.page).confirmButton.click();
	}

	// Filter methods
	getFilterButton(): Locator {
		return this.page.getByTestId('executions-filter-button');
	}

	getFilterForm(): Locator {
		return this.page.getByTestId('execution-filter-form');
	}

	async filterByHighlightedData(key: string, value: string): Promise<void> {
		await this.getFilterForm().getByRole('textbox', { name: 'Key', exact: true }).fill(key);
		await this.getFilterForm().getByRole('textbox', { name: 'Value', exact: true }).fill(value);
	}

	getEngineExclusionNote(): Locator {
		return this.page.getByText('Engine v2 executions aren’t included in these results.', {
			exact: true,
		});
	}

	getStatusSelect(): Locator {
		return this.page.getByTestId('executions-filter-status-select');
	}

	getStatusSelectCombobox(): Locator {
		const select = this.getStatusSelect();
		// Select2 puts role="combobox" on the trigger that also carries the test id.
		return select.and(this.page.getByRole('combobox')).or(select.getByRole('combobox'));
	}

	getFilterStartDateInput(): Locator {
		return this.getFilterForm().getByPlaceholder('Earliest');
	}

	getFilterEndDateInput(): Locator {
		return this.getFilterForm().getByPlaceholder('Latest');
	}

	getStatusOption(status: string): Locator {
		return this.getVisiblePopoverOption(status);
	}

	async openFilter(): Promise<void> {
		await this.getFilterButton().click();
	}

	async openNodeExecutionDetails(name: string): Promise<void> {
		await this.getPreview()
			.locator(`[data-test-id="canvas-node"][data-node-name="${name}"]`)
			.dblclick();
	}

	getFilterBadge(): Locator {
		return this.page.getByTestId('execution-filter-badge');
	}

	getFilterResetButton(): Locator {
		return this.page.getByTestId('executions-filter-reset-button');
	}

	async resetFilter(): Promise<void> {
		await this.getFilterResetButton().click();
	}
}
