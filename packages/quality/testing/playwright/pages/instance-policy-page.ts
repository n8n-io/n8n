import type { Locator } from '@playwright/test';

import { BasePage } from './BasePage';

type TypeKind = 'node' | 'credential';
type AccessLabel = 'Allowed' | 'Restricted';

/** An access option starts with its label and goes on with a help line. */
const ACCESS_OPTION_NAME: Record<AccessLabel, RegExp> = {
	Allowed: /^Allowed(?!\w)/,
	Restricted: /^Restricted(?!\w)/,
};

export class InstancePolicyPage extends BasePage {
	async goto(tab: TypeKind) {
		await this.page.goto(`/settings/security/node-and-credential-policies/instance?tab=${tab}`);
	}

	/** The table lists every type, so a row past the first page needs a search. */
	async search(text: string) {
		await this.fillByTestId('instance-policy-search', text);
	}

	/** The Nodes tab names it "Filter by access and source", so a test id finds it on both tabs. */
	getAccessFilter(): Locator {
		return this.page.getByTestId('instance-policy-access-filter');
	}

	/** `name` is the start of the item label, which ends with a count, as in `Restricted (1)`. */
	async filterByAccess(name: AccessLabel) {
		await this.getAccessFilter().click();
		const label = new RegExp(`^${name} \\(`);
		await this.page
			.getByRole('menuitemcheckbox', { name: label })
			.or(this.page.getByRole('menuitem', { name: label }))
			.click();
	}

	/** The name button of a row, which opens the access dialog of the type. */
	getRowButton(typeName: string): Locator {
		return this.page.getByTestId(`instance-policy-open-${typeName}`);
	}

	/** Sets the access of a type from the Access menu of its row, found by its display name. */
	async setRowAccess(displayName: string, access: AccessLabel) {
		await this.getRowAccess(displayName).click();
		const name = ACCESS_OPTION_NAME[access];
		await this.page
			.getByRole('menuitemcheckbox', { name })
			.or(this.page.getByRole('menuitem', { name }))
			.click();
	}

	/** Opens the access dialog of a type from the keyboard, so the dialog has a trigger to return to. */
	async openDialogFromRow(typeName: string) {
		await this.getRowButton(typeName).focus();
		await this.page.keyboard.press('Enter');
	}

	getDialog(kind: TypeKind): Locator {
		return this.page.getByTestId(`${kind}-type-access-dialog`);
	}

	/** Sets the access of the type that the dialog is about. */
	async setDialogAccess(kind: TypeKind, access: AccessLabel) {
		await this.getDialog(kind)
			.getByTestId(`${kind}-type-access-${kind}`)
			.getByTestId('type-access-select')
			.click();
		await this.page.getByRole('option', { name: ACCESS_OPTION_NAME[access] }).click();
	}

	/**
	 * Holds the saves of the instance policy, so the dialog can close first. The returned function
	 * lets them go and waits for the answer to the first one.
	 */
	async holdPolicySaves(kind: TypeKind): Promise<() => Promise<void>> {
		const path = `/rest/${kind}-type-policies/instance/access`;
		let release = () => {};
		const released = new Promise<void>((resolve) => (release = resolve));
		// The access read uses the same path, so only the write waits. The node write has a query.
		const isPolicyAccess = (url: URL) => url.pathname.endsWith(path);
		await this.page.route(isPolicyAccess, async (route) => {
			if (route.request().method() === 'PATCH') await released;
			await route.fallback();
		});
		return async () => {
			const saved = this.page.waitForResponse(
				(response) =>
					isPolicyAccess(new URL(response.url())) && response.request().method() === 'PATCH',
			);
			release();
			const response = await saved;
			if (!response.ok()) throw new Error(`The held save failed with ${response.status()}`);
		};
	}

	getDoneButton(kind: TypeKind): Locator {
		return this.page.getByTestId(`${kind}-type-access-done`);
	}

	/** The Access button of a row, which shows the current access of the type. */
	getRowAccess(displayName: string): Locator {
		return this.page.getByRole('button', { name: `Access of ${displayName}` });
	}

	/** The select checkbox of a row, found by the display name of its type. */
	getRowCheckbox(displayName: string): Locator {
		return this.page.getByRole('checkbox', { name: `Select ${displayName}` });
	}

	/**
	 * Selects the rows of the current page. Its name says "on this page" only when the table has
	 * other pages, so a search that shows one page changes the name.
	 */
	getSelectAllCheckbox(): Locator {
		return this.page.getByRole('checkbox', { name: /^Select all rows( on this page)?$/ });
	}

	/** The bar that shows the count of the selected rows and the bulk actions. */
	getSelectionBar(): Locator {
		return this.page.getByRole('group', { name: 'Actions for the selected rows' });
	}

	/** The live region that announces the count of the selected rows. */
	getSelectionStatus(): Locator {
		return this.page.getByTestId('policy-bulk-status');
	}

	getBulkButton(access: AccessLabel): Locator {
		return this.page.getByTestId(
			access === 'Allowed' ? 'policy-bulk-allow' : 'policy-bulk-restrict',
		);
	}

	/** The review that asks before the admin restricts types that workflows use. */
	getRestrictReview(): Locator {
		return this.page
			.getByRole('dialog')
			.filter({ has: this.page.getByTestId('restrict-review-dialog') });
	}

	/** A button of the restrict review, such as `Cancel` or `Restrict 2`. */
	getRestrictReviewButton(name: string): Locator {
		return this.getRestrictReview().getByRole('button', { name, exact: true });
	}
}
