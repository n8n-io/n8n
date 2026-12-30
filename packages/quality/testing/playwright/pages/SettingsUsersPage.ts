import { expect, type Locator } from '@playwright/test';

import { BasePage } from './BasePage';
import { ActionDropdown } from './components/action-dropdown';

export class SettingsUsersPage extends BasePage {
	readonly actionDropdown = new ActionDropdown(this.page);

	async goto(): Promise<void> {
		await this.page.goto('/settings/users');
	}

	getSearchInput(): Locator {
		return this.page.getByTestId('users-list-search');
	}

	getRow(email: string): Locator {
		return this.page.getByRole('row', { name: email });
	}

	getAccountType(email: string) {
		return this.getRow(email).getByTestId('user-role-dropdown');
	}

	clickAccountType(email: string) {
		return this.getRow(email).getByTestId('user-role-dropdown').click();
	}

	async search(email: string) {
		const searchInput = this.getSearchInput();
		await searchInput.click();
		await searchInput.fill(email);
	}

	async transferData(email: string) {
		await this.page
			.getByRole('radio', {
				name: 'Transfer their workflows, credentials and data tables to another user or project',
			})
			// This doesn't work without force: true
			// eslint-disable-next-line playwright/no-force-option
			.click({ force: true });

		const projectSelect = this.page.getByPlaceholder('Select project or user');
		await projectSelect.click();
		// The list shows only the first page of projects, so search for the user
		const searchResponse = this.page.waitForResponse(
			(response) => new URL(response.url()).searchParams.get('search') === email,
		);
		await projectSelect.fill(email);
		await searchResponse;
		// The option shows the name of the user, not the email
		const option = this.page.getByTestId('project-sharing-info');
		await expect(option).toHaveCount(1);
		await option.click();
		await this.page.getByRole('button', { name: 'Delete' }).click();
	}

	async deleteData() {
		await this.page
			.getByRole('radio', {
				name: 'Delete their workflows, credentials and data tables',
			})
			// This doesn't work without force: true
			// eslint-disable-next-line playwright/no-force-option
			.check({ force: true });
		await this.page.getByPlaceholder('delete all data').fill('delete all data');
		await this.page.getByRole('button', { name: 'Delete' }).click();
	}

	async selectAccountType(email: string, type: 'Admin' | 'Member') {
		await this.clickAccountType(email);
		await this.page
			.getByRole('listbox')
			.filter({ visible: true })
			.getByRole('option', { name: new RegExp(`^${type}\\b`) })
			.click();
	}

	async openActions(email: string) {
		await this.actionDropdown.open(this.getRow(email));
	}

	async clickDeleteUser(email: string) {
		await this.openActions(email);
		await this.actionDropdown.getAction('delete').filter({ visible: true }).click();
	}
}
