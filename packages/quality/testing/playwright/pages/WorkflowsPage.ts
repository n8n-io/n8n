import type { Locator } from '@playwright/test';

import { BasePage } from './BasePage';
import { ActionDropdown } from './components/action-dropdown';
import { AddResource } from './components/AddResource';
import { ProjectHeader } from './components/ProjectHeader';
import { ResourceCards } from './components/ResourceCards';
import { ResourceMoveModal } from './components/ResourceMoveModal';

export class WorkflowsPage extends BasePage {
	async goto() {
		await this.page.goto('/home/workflows');
	}

	readonly addResource = new AddResource(this.page);
	readonly cards = new ResourceCards(this.page);
	readonly actionDropdown = new ActionDropdown(this.page);
	readonly resourceMoveModal = new ResourceMoveModal(this.page);
	readonly projectHeader = new ProjectHeader(this.page);

	private async openWorkflowCardActions(workflowItem: Locator) {
		await workflowItem.getByTestId('workflow-card-actions').getByRole('button').click();
	}

	async clickNewWorkflowButtonFromProject() {
		await this.clickByTestId('add-resource-workflow');
	}

	async clearSearch() {
		await this.getSearchBar().click();
		await this.getSearchBar().clear();
	}

	getProjectName() {
		return this.projectHeader.getProjectName();
	}

	getHeaderTitle() {
		return this.projectHeader.getTitle();
	}

	getSearchBar() {
		return this.getResourcesListSearch();
	}

	async unarchiveWorkflow(workflowItem: Locator) {
		await this.openWorkflowCardActions(workflowItem);
		await this.page.getByRole('menuitem', { name: 'Unarchive' }).click();
	}

	async deleteWorkflow(workflowItem: Locator) {
		await this.openWorkflowCardActions(workflowItem);
		await this.actionDropdown.getAction('delete').click();
		await this.baseModal.clickButton('Yes, delete');
	}

	async search(searchTerm: string) {
		await this.clickByTestId('resources-list-search');
		await this.fillByTestId('resources-list-search', searchTerm);
	}

	getNoWorkflowsFoundMessage() {
		return this.page.getByText('No workflows found');
	}

	async shareWorkflow(workflowName: string) {
		const workflow = this.cards.getWorkflow(workflowName);
		await this.openWorkflowCardActions(workflow);
		await this.page.getByRole('menuitem', { name: 'Share...' }).click();
	}

	getArchivedLabel(workflowItem: Locator) {
		return workflowItem.getByTestId('workflow-card-archived');
	}

	getArchiveMenuItem() {
		return this.page.getByRole('menuitem', { name: 'Archive' });
	}

	async archiveWorkflow(workflowItem: Locator) {
		await this.openWorkflowCardActions(workflowItem);
		await this.getArchiveMenuItem().click();
	}

	async unpublishWorkflow(workflowItem: Locator) {
		await this.openWorkflowCardActions(workflowItem);
		await this.page.getByRole('menuitem', { name: 'Unpublish' }).click();
		await this.baseModal.clickButton('Unpublish');
	}

	async openFilters() {
		await this.getResourcesListFiltersTrigger().click();
	}

	async closeFilters() {
		await this.getResourcesListFiltersTrigger().click();
	}

	getShowArchivedCheckbox() {
		return this.page.getByTestId('show-archived-checkbox');
	}

	async toggleShowArchived() {
		await this.openFilters();
		await this.getShowArchivedCheckbox().click();
		await this.closeFilters();
	}

	async filterByTags(tags: string[]) {
		await this.openFilters();
		await this.clickByTestId('tags-dropdown');

		for (const tag of tags) {
			await this.getVisiblePopoverOption(tag).locator('span').click();
		}

		await this.closeFilters();
	}

	async filterByTag(tag: string) {
		await this.filterByTags([tag]);
	}
	/** The page header holds the actions of the open folder. */
	getFolderBreadcrumbsActions() {
		return this.page.getByTestId('project-header-actions');
	}

	/** The open menu of the folder actions in the page header */
	getFolderBreadcrumbsActionDropdown() {
		return this.page.getByTestId('project-header-actions-dropdown');
	}

	getFolderBreadcrumbsAction(actionName: string) {
		return this.getFolderBreadcrumbsActionDropdown().getByTestId(`action-${actionName}`);
	}

	// Add region for actions

	/**
	 * Add a folder from the add resource dropdown
	 * @returns The name of the folder
	 */
	async addFolder() {
		const folderName = 'My Test Folder';
		await this.addResource.folder();
		await this.fillFolderModal(folderName);
		return folderName;
	}

	/**
	 * Fill the folder modal
	 * @param folderName - The name of the folder
	 * @param buttonText - The text of the button to click (default: 'Create')
	 */
	async fillFolderModal(folderName: string, buttonText: string = 'Create') {
		await this.baseModal.fillInput(folderName);
		await this.baseModal.clickButton(buttonText);
	}

	deleteFolderModal() {
		return this.page.getByTestId('deleteFolder-modal');
	}

	deleteModalTransferRadioButton() {
		return this.deleteFolderModal().getByTestId('transfer-content-radio');
	}

	deleteModalConfirmButton() {
		return this.deleteFolderModal().getByTestId('confirm-delete-folder-button');
	}

	transferFolderDropdown() {
		return this.deleteFolderModal().getByRole('combobox', { name: 'Select a folder' });
	}

	transferFolderOption(folderName: string) {
		return this.resourceMoveModal.getFolderOption(folderName);
	}

	// Move folder modal methods
	moveFolderModal() {
		return this.page.getByTestId('moveFolder-modal');
	}

	async closeMoveFolderModal() {
		await this.moveFolderModal().getByRole('button', { name: /close/i }).click();
	}

	moveFolderDropdown() {
		return this.moveFolderModal().getByTestId('move-to-folder-dropdown').getByRole('combobox');
	}

	/** Focus opens the list. A click can hit the project list, which opens when the modal gets focus. */
	async openMoveFolderDropdown() {
		await this.moveFolderDropdown().focus();
	}

	moveFolderOption(folderName: string) {
		return this.resourceMoveModal.getFolderOption(folderName);
	}

	moveFolderConfirmButton() {
		return this.moveFolderModal().getByTestId('confirm-move-folder-button');
	}
}
