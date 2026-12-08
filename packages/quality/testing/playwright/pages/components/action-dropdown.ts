import type { Locator, Page } from '@playwright/test';

/**
 * Wraps an N8nActionDropdown menu (`[role="menu"]`) and its trigger
 * (`.action-dropdown-container button`). Multiple menus can be present on a page,
 * so scope `open()` to the card, table row, or cell that hosts the button.
 */
export class ActionDropdown {
	constructor(private readonly page: Page) {}

	/** Root of the open action dropdown menu. */
	get root(): Locator {
		return this.page.getByRole('menu');
	}

	/**
	 * Opens the action dropdown nested inside the given row/resource container
	 * (the card, table row, or cell that hosts the action dropdown button).
	 */
	async open(container: Locator): Promise<void> {
		await container.locator('.action-dropdown-container').getByRole('button').click();
	}

	/** Action item scoped inside the open menu, e.g. `action-delete`. */
	getAction(name: string): Locator {
		return this.root.getByTestId(`action-${name}`);
	}

	/** Menu item by index from the currently open (visible) menu. */
	getMenuItem(index: number): Locator {
		return this.root.filter({ visible: true }).getByRole('menuitem').nth(index);
	}
}
