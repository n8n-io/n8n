import type { Page } from '@playwright/test';

/**
 * The path to the open folder in the page header, such as "Workflows > Parent > Folder".
 * The page header also holds the actions of the open folder.
 */
export class Breadcrumbs {
	constructor(private readonly page: Page) {}

	private get path() {
		return this.page.getByTestId('folder-header-path');
	}

	getBreadcrumbs() {
		return this.path.getByRole('link');
	}

	getBreadcrumb(resourceName: string) {
		return this.getBreadcrumbs().filter({ hasText: resourceName });
	}

	getCurrentBreadcrumb() {
		return this.page.getByTestId('breadcrumbs-item-current');
	}

	/** Opens the menu of the folders above the parent folder */
	getHiddenBreadcrumbs() {
		return this.page.getByTestId('folder-header-path-more');
	}

	getHiddenBreadcrumb(folderName: string) {
		return this.page
			.getByTestId('folder-header-path-hidden-items')
			.getByTestId('folder-header-path-hidden-item')
			.filter({ hasText: folderName });
	}

	/** The list page, such as Workflows, which shows the root of the project */
	getListRootBreadcrumb() {
		return this.page.getByTestId('folder-header-path-page');
	}

	getActionToggleDropdown(actionName: string) {
		return this.page
			.getByTestId('project-header-actions-dropdown')
			.getByTestId(`action-${actionName}`);
	}

	getFolderBreadcrumbsActionToggle() {
		return this.page.getByTestId('project-header-actions');
	}

	/**
	 * Rename the current breadcrumb by activating inline edit mode
	 * @param newName - The new name for the breadcrumb item
	 */
	async renameCurrentBreadcrumb(newName: string) {
		await this.getCurrentBreadcrumb().getByTestId('inline-edit-preview').click();
		await this.getCurrentBreadcrumb().getByTestId('inline-edit-input').fill(newName);
		await this.page.keyboard.press('Enter');
	}
}
