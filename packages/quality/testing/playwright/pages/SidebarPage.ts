import { expect, type Locator } from '@playwright/test';

import { BasePage } from './BasePage';

/** Any page of a project: /projects/<id>/workflows, /projects/<id>/credentials, ... */
const PROJECT_ROUTE = /\/projects\/[^/]+\//;

export class SidebarPage extends BasePage {
	get container() {
		return this.page.locator('#side-menu');
	}

	/** The panel beside the rail, when it is part of the layout */
	getDockedPanel(): Locator {
		return this.container.getByTestId('app-nav-docked');
	}

	async clickHomeButton() {
		await this.container.getByTestId('app-nav-overview').click();
	}

	async clickHomeMenuItem() {
		await this.clickHomeButton();
	}

	/**
	 * Both project clicks wait for the project route. A click issued while a list
	 * view is still initializing can be cancelled by that view's own
	 * `router.replace` of its query string; then the page stays where it was and
	 * the caller's assertions run against the wrong list.
	 */
	async clickPersonalMenuItem() {
		await this.container.getByTestId('app-nav-personal').click();
		await this.page.waitForURL(PROJECT_ROUTE);
	}

	/** The page links of the open project or Overview, in the docked panel. */
	getPageLink(label: string): Locator {
		return this.getDockedPanel()
			.locator('[data-test-id^="app-nav-section-"] [data-test-id="app-nav-link"]')
			.filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) });
	}

	async clickWorkflowsLink(): Promise<void> {
		await this.expand();
		await this.getPageLink('Workflows').click();
	}

	async clickCredentialsLink(): Promise<void> {
		await this.expand();
		await this.getPageLink('Credentials').click();
	}

	/** The rail button that creates a team project; it carries its disabled state. */
	getCreateProjectButton(): Locator {
		return this.container.getByTestId('app-nav-create-project');
	}

	/** The team projects on the rail, starred or not. Personal has an item of its own. */
	getProjectMenuItems(): Locator {
		return this.container.getByTestId('app-nav-rail').getByTestId('app-nav-project');
	}

	/** Open a team project from the rail. Its item goes to the project's Workflows page. */
	async clickProjectMenuItem(projectName: string) {
		// Each project item is named after its project, also when the rail shows icons only.
		// The API helper adds a unique suffix to a project name: "Project 1 (a1B2c3D4)".
		const escaped = projectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		const label = new RegExp(`^${escaped}( \\([\\w-]{8}\\))?$`);
		await this.getProjectMenuItems().and(this.container.getByLabel(label)).click();
		await this.page.waitForURL(PROJECT_ROUTE);
	}

	/** Open a project's Workflows page in the navigation. */
	async openProject(projectName: string) {
		if (projectName === 'Personal') await this.clickPersonalMenuItem();
		else await this.clickProjectMenuItem(projectName);
	}

	/** Show the rail as icons only, so narrow viewports keep their width for the page. */
	async collapseRail(): Promise<void> {
		const toggle = this.container.getByTestId('app-nav-rail-toggle');
		if ((await toggle.getAttribute('aria-expanded')) === 'true') await toggle.click();
		await expect(toggle).toHaveAttribute('aria-expanded', 'false');
	}

	getSettings(): Locator {
		return this.container.getByTestId('app-nav-settings');
	}

	// The account row at the bottom opens a menu with the user's own links, help, and sign out.
	getAccountMenuTrigger(): Locator {
		return this.container.getByTestId('main-sidebar-account-trigger');
	}

	getAccountMenu(): Locator {
		return this.page.getByTestId('main-sidebar-account-menu');
	}

	async openAccountMenu(): Promise<void> {
		await this.getAccountMenuTrigger().click();
		await expect(this.getAccountMenu()).toBeVisible();
	}

	getLogoutMenuItem(): Locator {
		return this.page.getByTestId('main-sidebar-log-out');
	}

	getAboutModal(): Locator {
		return this.page.getByTestId('about-modal');
	}

	getHelp(): Locator {
		return this.page.getByTestId('main-sidebar-account-help');
	}

	getWhatsNewMenuItem(): Locator {
		return this.page.getByTestId('main-sidebar-account-whats-new');
	}

	async clickHelpMenuItem(): Promise<void> {
		await this.openAccountMenu();
		await this.getHelp().click();
	}

	async clickWhatsNewMenuItem(): Promise<void> {
		await this.openAccountMenu();
		await this.getWhatsNewMenuItem().click();
	}

	async clickAboutMenuItem(): Promise<void> {
		await this.clickHelpMenuItem();
		await this.page.getByTestId('main-sidebar-help-about').click();
	}

	async openAboutModalViaShortcut(): Promise<void> {
		await this.page.keyboard.press('Alt+Meta+o');
	}

	async closeAboutModal(): Promise<void> {
		await this.getAboutModal().getByTestId('dialog-close-button').click();
	}

	getAdminPanel(): Locator {
		return this.page.getByTestId('main-sidebar-account-cloud-console');
	}

	getTrialBanner(): Locator {
		return this.page.getByTestId('banners-TRIAL');
	}

	/** Templates is in the account menu. */
	getTemplatesMenuItem(): Locator {
		return this.getAccountMenu().getByTestId('main-sidebar-account-templates');
	}

	// The sidebar no longer lists updates; the nudge is the one in the What's new modal.
	getVersionUpdateItem(): Locator {
		return this.page.getByTestId('whats-new-modal-next-versions-link');
	}

	getSourceControlPushButton(): Locator {
		return this.container.getByTestId('main-sidebar-source-control-push');
	}

	getSourceControlPullButton(): Locator {
		return this.container.getByTestId('main-sidebar-source-control-pull');
	}

	getSourceControlConnectedIndicator(): Locator {
		return this.container.getByTestId('main-sidebar-source-control-connected');
	}

	async clickSignout(): Promise<void> {
		await this.expand();
		await this.openAccountMenu();
		await this.getLogoutMenuItem().click();
	}

	async signOutFromWorkflows(): Promise<void> {
		await this.page.goto('/workflows');
		await this.clickSignout();
	}

	async expand() {
		// The account row is on every sidebar, so it marks the sidebar as rendered.
		await expect(this.getAccountMenuTrigger()).toBeVisible();
		if (await this.getDockedPanel().isVisible()) return;

		// A collapsed rail floats a panel on hover. Its toggle docks the panel. The item of the
		// open page keeps the panel of that page. Insights has no panel and no item id.
		const current = this.container
			.getByTestId('app-nav-rail')
			.locator('[data-item-id][aria-current="page"]');
		const item =
			(await current.count()) > 0
				? current.first()
				: this.container.getByTestId('app-nav-overview');
		await item.hover();
		await this.container.getByTestId('app-nav-floating').getByTestId('app-nav-toggle').click();
		await expect(this.getDockedPanel()).toBeVisible();
	}
}
