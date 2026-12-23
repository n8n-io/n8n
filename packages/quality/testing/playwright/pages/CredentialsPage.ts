import { BasePage } from './BasePage';
import { AddResource } from './components/AddResource';
import { CredentialModal } from './components/CredentialModal';
import { ResourceCards } from './components/ResourceCards';

export class CredentialsPage extends BasePage {
	async goto() {
		await this.page.goto('/home/credentials');
	}

	readonly credentialModal = CredentialModal.fromPage(this.page);
	readonly addResource = new AddResource(this.page);
	readonly cards = new ResourceCards(this.page);

	get emptyListCreateCredentialButton() {
		return this.getResourcesListEmptyState().getByRole('button', { name: 'Create credential' });
	}

	get createCredentialButton() {
		return this.page.getByTestId('create-credential-button');
	}

	getFiltersTrigger() {
		return this.getResourcesListFiltersTrigger();
	}

	getFiltersDropdown() {
		return this.getResourcesListFiltersDropdown();
	}

	getTypeFilterSelect() {
		return this.page.getByTestId('credential-filter-type');
	}

	getTypeFilterCombobox() {
		// Multiple filterable ElSelect renders both a focusable combobox and a readonly tabindex="-1" display input.
		return this.getTypeFilterSelect().locator('input[role="combobox"]:not([tabindex="-1"])');
	}

	/** The display input draws the focus outline of the select. */
	getTypeFilterInput() {
		return this.getTypeFilterSelect().locator('.el-input__inner');
	}

	/**
	 * Create a credential from the credentials list, fill fields, save, and close the modal.
	 * @param credentialType - The type of credential to create (e.g. 'Notion API')
	 * @param fields - Key-value pairs for credential fields to fill
	 */
	async createCredentialFromCredentialPicker(
		credentialType: string,
		fields: Record<string, string>,
		options?: { closeDialog?: boolean; skipSave?: boolean; name?: string },
	): Promise<void> {
		await this.getCredentialTypeSearch().fill(credentialType);
		await this.page
			.getByTestId('new-credential-type-select-option')
			.filter({ hasText: credentialType })
			.click();
		await this.page.getByTestId('new-credential-type-button').click();
		await this.credentialModal.addCredential(fields, {
			name: options?.name,
			closeDialog: options?.closeDialog,
			skipSave: options?.skipSave,
		});
	}

	async clearSearch() {
		await this.getResourcesListSearch().clear();
	}

	async search(query: string) {
		await this.getResourcesListSearch().fill(query);
	}

	async sortByNameDescending() {
		await this.page.getByTestId('resources-list-sort').click();
		await this.page.getByText('Name (Z-A)').click();
	}

	async sortByNameAscending() {
		await this.page.getByTestId('resources-list-sort').click();
		await this.page.getByText('Name (A-Z)').click();
	}

	/** Types the search into the new-credential type list, which keeps the list open. */
	async searchCredentialTypes(query: string): Promise<void> {
		await this.getCredentialTypeSearch().fill(query);
	}

	private getCredentialTypeSearch() {
		return this.page.getByRole('combobox', { name: 'Search for app...' });
	}

	async openCredentialTypeList(): Promise<void> {
		await this.getCredentialTypeSearch().click();
	}

	/** The option of the new-credential type list with this exact display name, visible or not. */
	getCredentialTypeOption(name: string) {
		return this.page
			.getByTestId('new-credential-type-select-option')
			.filter({ has: this.page.getByText(name, { exact: true }) });
	}

	/** The line under the new-credential type list that counts the hidden restricted types. */
	getHiddenCredentialTypesNotice() {
		return this.page.getByTestId('new-credential-type-hidden-notice');
	}

	/** The visible options of the new-credential type list. A search hides the options it does not match. */
	getCredentialTypeOptions() {
		return this.page.getByTestId('new-credential-type-select-option').filter({ visible: true });
	}

	/** The popover that explains a restricted type. It is teleported out of the dialog. */
	getRestrictedTypePopover() {
		return this.page.getByTestId('node-restricted-popover').filter({ visible: true });
	}

	/** The confirmation dialog shown when closing a credential modal with unsaved changes. */
	getUnsavedChangesDialog() {
		return this.page.getByRole('dialog', { name: 'Close without saving?' });
	}

	/** The button in the unsaved-changes confirmation dialog that returns to editing. */
	getUnsavedChangesKeepEditingButton() {
		return this.getUnsavedChangesDialog().getByRole('button', { name: 'Keep Editing' });
	}

	/** The button in the unsaved-changes confirmation dialog that discards unsaved changes. */
	getUnsavedChangesCloseButton() {
		return this.getUnsavedChangesDialog().getByRole('button', { name: 'Close' });
	}

	/** The confirmation dialog shown when deleting an existing credential. */
	getDeleteCredentialDialog() {
		return this.page.getByRole('dialog', { name: 'Delete Credential?' });
	}

	/**
	 * Select credential type without auto-saving (for tests that need to handle save manually)
	 */
	async selectCredentialType(credentialType: string): Promise<void> {
		await this.getCredentialTypeSearch().fill(credentialType);
		await this.page
			.getByTestId('new-credential-type-select-option')
			.filter({ hasText: credentialType })
			.click();
		await this.page.getByTestId('new-credential-type-button').click();
	}
}
