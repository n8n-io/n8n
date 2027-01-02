import type { Locator } from '@playwright/test';
import { expect } from '@playwright/test';

import { BasePage } from './BasePage';
import { ProjectHeader } from './components/ProjectHeader';

export class ProjectSettingsPage extends BasePage {
	readonly projectHeader = new ProjectHeader(this.page);

	async goto(projectId: string) {
		await this.page.goto(`/projects/${projectId}/settings`);
	}

	async fillProjectName(name: string) {
		await this.page.getByTestId('project-settings-name-input').locator('input').fill(name);
	}

	async fillProjectDescription(description: string) {
		await this.page
			.getByTestId('project-settings-description-input')
			.locator('textarea')
			.fill(description);
	}

	async clickSaveButton() {
		await Promise.all([
			this.waitForRestResponse(/\/rest\/projects\/[^/]+$/, 'PATCH'),
			this.getSaveButton().click(),
		]);
	}

	/** Save and Discard sit in a bar that shows only while there are unsaved changes. */
	getSaveBar() {
		return this.page.getByTestId('project-settings-save-bar');
	}

	getSaveButton() {
		return this.getSaveBar().getByTestId('settings-save-bar-save');
	}

	getCancelButton() {
		return this.getSaveBar().getByTestId('settings-save-bar-discard');
	}

	getMembersSearchInput() {
		return this.page.getByPlaceholder('Add users...');
	}

	async searchForMember(query: string) {
		await this.getMembersSearchInput().click();
		await this.page.keyboard.insertText(query);
	}

	getRoleDropdownFor(email: string) {
		return this.getMembersTable()
			.locator('tr')
			.filter({ hasText: email })
			.getByTestId('project-member-role-dropdown');
	}

	getMembersTable() {
		return this.page.getByTestId('project-members-table');
	}

	getMemberRows(): Locator {
		return this.getMembersTable().locator('tbody tr');
	}

	getMemberRowByEmail(email: string): Locator {
		// Match the exact email, so `a@x.com` does not also match `ba@x.com`.
		return this.getMemberRows().filter({ has: this.page.getByText(email, { exact: true }) });
	}

	/**
	 * Rows for users who reach the project through a global role. Their access is
	 * permanent, so the row has no role dropdown and no actions.
	 */
	getAlwaysHasAccessRows(): Locator {
		return this.getMemberRows().filter({
			has: this.page.getByTestId('project-member-access-label'),
		});
	}

	getAccessLabelForRow(row: Locator): Locator {
		return row.getByTestId('project-member-access-label');
	}

	async expectRowAlwaysHasAccess(row: Locator) {
		await expect(this.getAccessLabelForRow(row)).toHaveText('Full access');
		await expect(this.getMemberRoleDropdownForRow(row)).toHaveCount(0);
		await expect(row.locator('.action-dropdown-container')).toHaveCount(0);
	}

	getMemberRoleDropdownForRow(row: Locator): Locator {
		return row.getByTestId('project-member-role-dropdown');
	}

	getTitle() {
		return this.projectHeader.getProjectName();
	}

	// Robust value assertions on inner form controls
	getNameInput() {
		return this.page.locator('#projectName input');
	}

	getDescriptionTextarea() {
		return this.page.locator('#projectDescription textarea');
	}

	async expectProjectNameValue(value: string) {
		await expect(this.getNameInput()).toHaveValue(value);
	}

	async expectProjectDescriptionValue(value: string) {
		await expect(this.getDescriptionTextarea()).toHaveValue(value);
	}

	// Icon picker methods
	getIconPickerButton() {
		return this.page.getByTestId('icon-picker-button');
	}

	getIconPickerIcon() {
		return this.getIconPickerButton().locator('svg');
	}

	async clickIconPickerButton() {
		await this.getIconPickerButton().click();
	}

	async selectIconTab(tabName: string) {
		await this.page.getByTestId('icon-picker-tabs').getByText(tabName).click();
	}

	async selectFirstEmoji() {
		await this.page.getByTestId('icon-picker-emoji').first().click();
	}

	getExternalSecretsSection(): Locator {
		return this.page.getByTestId('external-secrets-section');
	}

	/**
	 * The data table listing project-scoped secret provider connections.
	 */
	getExternalSecretsTable(): Locator {
		return this.page.getByTestId('external-secrets-table');
	}

	getExternalSecretsTableRow(name: string): Locator {
		return this.getExternalSecretsTable().getByText(name);
	}
}
