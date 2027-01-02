import type { Page } from '@playwright/test';

/**
 * ProjectHeader component - the project title/breadcrumb header shown at the top
 * of project views (workflows list, project settings, etc.).
 * Mirrors the ProjectHeader.vue component in the frontend.
 */
export class ProjectHeader {
	constructor(private readonly page: Page) {}

	getProjectName() {
		return this.page.getByTestId('project-name');
	}

	/**
	 * The header title. With the navigation panel open, it names the page, such as
	 * "Workflows". With the panel collapsed, it names the project.
	 */
	getTitle() {
		return this.page
			.getByTestId('project-page-name')
			.or(this.page.getByTestId('project-name'))
			.first();
	}
}
