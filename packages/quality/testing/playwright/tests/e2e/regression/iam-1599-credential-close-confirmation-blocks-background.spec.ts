import type { Locator, Page } from '@playwright/test';
import { nanoid } from 'nanoid';

import { test, expect } from '../../../fixtures/base';

async function tryReachBackgroundConfigTypeWithKeyboard(
	page: Page,
	confirmDialog: Locator,
	configTypeCombobox: Locator,
	connectionStringOption: Locator,
): Promise<{ escapedConfirmationDialog: boolean; reachedBackgroundConfigType: boolean }> {
	let escapedConfirmationDialog = false;
	let reachedBackgroundConfigType = false;

	for (let step = 0; step < 25; step++) {
		await page.keyboard.press('Tab');
		if (await configTypeCombobox.evaluate((el) => el === document.activeElement)) {
			reachedBackgroundConfigType = true;
			break;
		}
		const focusInsideConfirmDialog = await confirmDialog.evaluate((dialog) =>
			dialog.contains(document.activeElement),
		);
		if (!focusInsideConfirmDialog) {
			escapedConfirmationDialog = true;
		}
	}

	if (reachedBackgroundConfigType) {
		await page.keyboard.press('ArrowDown');
		const opened = await connectionStringOption
			.waitFor({ state: 'visible', timeout: 2_000 })
			.then(() => true)
			.catch(() => false);
		if (opened) {
			await connectionStringOption.click({ timeout: 2_000 }).catch(() => {});
		}
	}

	return { escapedConfirmationDialog, reachedBackgroundConfigType };
}

// IAM-1599: The 'Close without saving?' confirmation dialog must block interaction
// with the credential configuration modal behind it.
test.describe(
	'IAM-1599: Unsaved credential close confirmation blocks background configuration',
	{
		annotation: [
			{ type: 'owner', description: 'Identity & Access' },
			{ type: 'issue', description: 'IAM-1599' },
		],
	},
	() => {
		let credentialName: string;

		test.beforeEach(async ({ n8n }) => {
			const projectId = await n8n.start.fromNewProject();
			credentialName = `MongoDB ${nanoid(6)}`;

			await n8n.api.credentials.createCredential({
				name: credentialName,
				type: 'mongoDb',
				data: {
					configurationType: 'values',
					host: 'localhost',
					database: 'initial-db',
					user: '',
					password: '',
					port: 27017,
					tls: false,
				},
				projectId,
			});

			await n8n.navigate.toCredentials(projectId);
			await n8n.credentials.cards.clickCredentialCard(credentialName);

			await expect(n8n.credentials.credentialModal.getModal()).toBeVisible();
			await expect(n8n.credentials.credentialModal.getFieldInput('host')).toBeVisible();
			await expect(n8n.credentials.credentialModal.getFieldInput('database')).toHaveValue(
				'initial-db',
			);

			// Modify a field without saving so closing triggers 'Close without saving?'.
			await n8n.credentials.credentialModal.fillField('database', 'unsaved-db');
			await n8n.credentials.credentialModal.close();
			await expect(n8n.credentials.getUnsavedChangesDialog()).toBeVisible();
			await expect(n8n.credentials.getUnsavedChangesKeepEditingButton()).toBeVisible();
		});

		test('allows switching Configuration Type after choosing Keep Editing', async ({ n8n }) => {
			await n8n.credentials.getUnsavedChangesKeepEditingButton().click();
			await expect(n8n.credentials.getUnsavedChangesDialog()).toBeHidden();
			await expect(n8n.credentials.credentialModal.getModal()).toBeVisible();

			await n8n.credentials.credentialModal.selectFieldOption(
				'configurationType',
				'Connection String',
			);
			await expect(n8n.credentials.credentialModal.getFieldInput('connectionString')).toBeVisible();
			await expect(n8n.credentials.credentialModal.getFieldInput('host')).toBeHidden();
		});

		test('discards unsaved changes after choosing Close and restores page interactivity', async ({
			n8n,
		}) => {
			await n8n.credentials.getUnsavedChangesCloseButton().click();
			await expect(n8n.credentials.getUnsavedChangesDialog()).toBeHidden();
			await expect(n8n.credentials.credentialModal.getModal()).toBeHidden();

			// Underlying page must remain clickable after both stacked modals close.
			await n8n.credentials.cards.clickCredentialCard(credentialName);
			await expect(n8n.credentials.credentialModal.getModal()).toBeVisible();
			await expect(n8n.credentials.credentialModal.getFieldInput('database')).toHaveValue(
				'initial-db',
			);
		});

		test('blocks switching MongoDB Configuration Type while Close without saving dialog is open', async ({
			n8n,
		}) => {
			const confirmDialog = n8n.credentials.getUnsavedChangesDialog();
			const credentialModal = n8n.credentials.credentialModal;
			const configTypeCombobox = credentialModal.getFieldCombobox('configurationType');
			const connectionStringOption = credentialModal.getVisibleDropdownOption('Connection String');

			// Direct pointer clicks at the background combobox coordinates must be intercepted by
			// the confirmation overlay rather than reaching the credential form.
			const comboboxBox = await configTypeCombobox.boundingBox();
			expect(comboboxBox).not.toBeNull();
			const clickX = comboboxBox!.x + comboboxBox!.width / 2;
			const clickY = comboboxBox!.y + comboboxBox!.height / 2;

			const { hitTargetFound, hitInsideCredentialForm } = await credentialModal.getModal().evaluate(
				(form, coords) => {
					const hitTarget = document.elementFromPoint(coords.x, coords.y);
					return {
						hitTargetFound: hitTarget !== null,
						hitInsideCredentialForm: hitTarget !== null && form.contains(hitTarget),
					};
				},
				{ x: clickX, y: clickY },
			);
			expect(
				hitTargetFound,
				'Expected an element at the Configuration Type combobox coordinates',
			).toBe(true);
			expect(
				hitInsideCredentialForm,
				'The confirmation overlay must cover the background Configuration Type combobox',
			).toBe(false);

			await n8n.page.mouse.click(clickX, clickY);
			await expect(confirmDialog).toBeVisible();
			await expect(configTypeCombobox).not.toBeFocused();
			await expect(configTypeCombobox).not.toHaveAttribute('aria-expanded', 'true');
			await expect(connectionStringOption).toBeHidden();
			await expect
				.poll(
					async () =>
						await confirmDialog.evaluate((dialog) => dialog.contains(document.activeElement)),
					{
						message:
							'Keyboard focus must remain inside the confirmation dialog after clicking the overlay',
					},
				)
				.toBe(true);

			// Keyboard Tab and ArrowDown must stay inside the confirmation dialog even after clicking the overlay.
			const { escapedConfirmationDialog, reachedBackgroundConfigType } =
				await tryReachBackgroundConfigTypeWithKeyboard(
					n8n.page,
					confirmDialog,
					configTypeCombobox,
					connectionStringOption,
				);

			await expect(confirmDialog).toBeVisible();
			await expect(
				credentialModal.getFieldInput('host'),
				'Background MongoDB Values fields must remain visible while Close without saving is open',
			).toBeVisible();
			await expect(
				credentialModal.getFieldInput('connectionString'),
				'Background MongoDB Connection String field must not appear while Close without saving is open',
			).toBeHidden();
			expect(
				reachedBackgroundConfigType,
				'Keyboard focus must not reach background Configuration Type behind Close without saving',
			).toBe(false);
			expect(
				escapedConfirmationDialog,
				'Keyboard focus must remain trapped inside the Close without saving confirmation dialog',
			).toBe(false);
		});

		test('dismisses only the confirmation dialog on Escape without triggering parent dialog close', async ({
			n8n,
		}) => {
			await n8n.credentials.getUnsavedChangesKeepEditingButton().click();
			await expect(n8n.credentials.getUnsavedChangesDialog()).toBeHidden();
			await expect(n8n.credentials.credentialModal.getModal()).toBeVisible();

			// Open Delete Credential confirmation over the dirty credential modal.
			await n8n.credentials.credentialModal.deleteCredential();
			const deleteDialog = n8n.credentials.getDeleteCredentialDialog();
			await expect(deleteDialog).toBeVisible();

			// A single Escape must dismiss only the confirmation dialog without reaching the parent modal.
			await n8n.page.keyboard.press('Escape');
			await expect(deleteDialog).toBeHidden();
			await expect(n8n.credentials.credentialModal.getModal()).toBeVisible();
			await expect(n8n.credentials.getUnsavedChangesDialog()).toBeHidden();

			// A second Escape reaches the parent credential modal normally and prompts to close.
			await n8n.page.keyboard.press('Escape');
			await expect(n8n.credentials.getUnsavedChangesDialog()).toBeVisible();

			// Choosing Keep Editing restores editing interactivity.
			await n8n.credentials.getUnsavedChangesKeepEditingButton().click();
			await expect(n8n.credentials.getUnsavedChangesDialog()).toBeHidden();
			await n8n.credentials.credentialModal.selectFieldOption(
				'configurationType',
				'Connection String',
			);
			await expect(n8n.credentials.credentialModal.getFieldInput('connectionString')).toBeVisible();
		});
	},
);
