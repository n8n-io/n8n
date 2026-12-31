import { expect, type Page } from '@playwright/test';

import { BuilderSetupWizard } from './BuilderSetupWizard';

/**
 * Page object for AI Workflow Builder interactions
 */
export class AIBuilderPage {
	readonly page: Page;
	readonly wizard: BuilderSetupWizard;

	constructor(page: Page) {
		this.page = page;
		this.wizard = new BuilderSetupWizard(page);
	}

	// #region Locators

	getWorkflowSuggestions() {
		return this.page.getByTestId('workflow-suggestions');
	}

	getCanvasChoicePrompt() {
		return this.page.getByTestId('canvas-choice-prompt');
	}

	getSuggestionPills() {
		// Get buttons within the pills container section, not the prompt input section
		return this.getWorkflowSuggestions()
			.locator('section[aria-label="Workflow suggestions"]')
			.getByRole('button');
	}

	getCanvasBuildWithAIButton() {
		return this.page.getByTestId('canvas-build-with-ai-button');
	}

	getExecuteAndRefineButton() {
		return this.page.getByRole('button').filter({ hasText: 'Execute and refine' });
	}

	getTaskAbortedMessage() {
		return this.page.getByText('Task aborted');
	}

	// #endregion

	// #region Actions

	async waitForCanvasBuildEntry() {
		const buildButton = this.getCanvasBuildWithAIButton();

		await expect(this.getCanvasChoicePrompt()).toBeVisible();
		await expect(buildButton).toBeVisible();
		await expect(buildButton).toBeEnabled();
	}

	// #endregion
}
