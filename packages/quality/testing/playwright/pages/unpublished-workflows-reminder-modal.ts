import type { Locator, Response } from '@playwright/test';

import { BasePage } from './BasePage';

/**
 * The unpublished workflows reminder modal of experiment 160_unpublished_workflows_reminder. It lists unpublished
 * workflows that the user already tested.
 */
export class UnpublishedWorkflowsReminderModal extends BasePage {
	get container(): Locator {
		return this.page.getByTestId('unpublished-workflows-reminder-modal');
	}

	getRows(): Locator {
		return this.container.getByTestId('unpublished-workflows-reminder-row');
	}

	/** Exact match, so that a name that contains another name does not match two rows. */
	getRow(workflowName: string): Locator {
		return this.container
			.getByText(workflowName, { exact: true })
			.locator('xpath=ancestor::*[@data-test-id="unpublished-workflows-reminder-row"][1]');
	}

	/** The button of a row: Publish, Finish, Automate or Fix. */
	getRowAction(workflowName: string): Locator {
		return this.getRow(workflowName).getByTestId('unpublished-workflows-reminder-action');
	}

	getCloseButton(): Locator {
		return this.container.getByRole('button', { name: /close/i });
	}

	async close(): Promise<void> {
		await this.getCloseButton().click();
		await this.container.waitFor({ state: 'hidden' });
	}

	/** Resolves when the server stored the day and the workflows of the modal. */
	async waitForShownSave(): Promise<Response> {
		return await this.page.waitForResponse(
			(response) =>
				/\/rest\/projects\/[^/]+\/unpublished-workflows-reminder\/shown$/.test(
					new URL(response.url()).pathname,
				) && response.request().method() === 'POST',
		);
	}

	/**
	 * Resolves with the next eligibility check of the reminder. Call it before the
	 * navigation that loads the app.
	 */
	async waitForEligibilityCheck(): Promise<Response> {
		return await this.page.waitForResponse(
			(response) =>
				/\/rest\/projects\/[^/]+\/unpublished-workflows-reminder\/workflows$/.test(
					new URL(response.url()).pathname,
				) && response.request().method() === 'GET',
		);
	}
}
