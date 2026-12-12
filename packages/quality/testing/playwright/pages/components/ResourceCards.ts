import type { Locator, Page } from '@playwright/test';

/**
 * ResourceCards component for handling folder, workflow, credential, and data store cards.
 * All cards are contained within a resources-list-wrapper.
 */
export class ResourceCards {
	constructor(private page: Page) {}

	getFolders(): Locator {
		return this.page.getByTestId('folder-card');
	}

	getWorkflows(): Locator {
		return this.page.getByTestId('resources-list-item-workflow');
	}

	getCredentials(): Locator {
		return this.page.getByTestId('resources-list-item');
	}

	getFolder(name: string): Locator {
		return this.page.locator(`[data-test-id="folder-card"][data-resourcename="${name}"]`);
	}

	getWorkflow(name: string): Locator {
		return this.getWorkflows().filter({ hasText: name });
	}

	getWorkflowCardText(name: string, text: string): Locator {
		return this.getWorkflow(name).getByText(text);
	}

	getCredential(name: string): Locator {
		return this.getCredentials().filter({
			has: this.page.getByTestId('card-content').locator('h2').filter({ hasText: name }),
		});
	}

	getCredentialGlobalBadge(name: string): Locator {
		return this.getCredential(name).getByTestId('credential-global-badge');
	}

	/** The row menu shows on hover; a click hovers the row first. */
	getCardActions(card: Locator): Locator {
		return card
			.locator('[data-row-menu]')
			.locator('.action-dropdown-container, [data-test-id="folder-card-actions"]')
			.getByRole('button')
			.filter({ visible: true });
	}

	getCardAction(actionName: string): Locator {
		return this.page.getByTestId(`action-${actionName}`).filter({ visible: true });
	}

	async openCardActions(card: Locator): Promise<void> {
		await this.getCardActions(card).click();
	}

	async clickCardAction(card: Locator, actionName: string): Promise<void> {
		await this.openCardActions(card);
		await this.getCardAction(actionName).click();
	}

	async openFolder(folderName: string): Promise<void> {
		const folderCard = this.getFolder(folderName);
		await this.clickCardAction(folderCard, 'open');
	}

	async deleteFolder(folderName: string): Promise<void> {
		const folderCard = this.getFolder(folderName);
		await this.clickCardAction(folderCard, 'delete');
	}

	/** Clicks the name: the middle of the row can be on the project link. */
	async clickWorkflowCard(workflowName: string): Promise<void> {
		await this.getWorkflow(workflowName).getByTestId('workflow-card-name').click();
	}

	/** Click the name: in the Overview, the middle of a row is its project badge. */
	async clickFirstWorkflowCard(): Promise<void> {
		await this.getWorkflows().first().getByTestId('workflow-card-name').click();
	}

	/** Click the name: other cells of the row, such as the project badge, keep their clicks. */
	async clickCredentialCard(credentialName: string): Promise<void> {
		await this.getCredential(credentialName)
			.getByTestId('card-content')
			.locator('h2')
			.filter({ hasText: credentialName })
			.click();
	}
}
