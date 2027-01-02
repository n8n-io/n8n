import { nanoid } from 'nanoid';

import { test, expect } from '../../../../fixtures/base';

test.describe(
	'Workflow tags',
	{
		annotation: [{ type: 'owner', description: 'Context' }],
	},
	() => {
		test('should attach and detach tags in the workflow modal', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('manual.json');

			const createTag = async (expectedCount: number) => {
				await n8n.canvas.typeInTagInput(`tag-${nanoid(6)}`);
				await n8n.canvas.pressEnterToCreateTag();
				await expect(n8n.canvas.getTagPills()).toHaveCount(expectedCount);
			};
			const expectSavedTagCount = async (count: number) => {
				await expect(n8n.canvas.getTagPills()).toHaveCount(count);
				await n8n.canvas.saveDescriptionAndTagsModal();
				await expect(n8n.canvas.getWorkflowTagsDropdown()).not.toBeAttached();
				await n8n.canvas.clickCreateTagButton();
				await expect(n8n.canvas.getTagPills()).toHaveCount(count);
			};

			await test.step('should create and attach tags via the modal, then add more incrementally', async () => {
				await n8n.canvas.clickCreateTagButton();
				await createTag(1);
				await createTag(2);
				await expectSavedTagCount(2);

				await createTag(3);
				await expectSavedTagCount(3);
			});

			await test.step('should detach tag by clicking X in dropdown', async () => {
				await n8n.canvas.getTagCloseButton().first().click();
				await expectSavedTagCount(2);
			});

			await test.step('should detach tag by clicking selected item in dropdown', async () => {
				await n8n.canvas.getSelectedTagItems().first().click();
				await expectSavedTagCount(1);
			});
		});

		test('should create and delete tags in the tag manager', async ({ n8n }) => {
			const tags = [`modal-${nanoid(6)}`, `modal-${nanoid(6)}`];
			const { tagsManagerModal } = n8n.canvas;
			await n8n.start.fromImportedWorkflow('manual.json');

			await test.step('should create tags via modal without attaching them', async () => {
				await n8n.canvas.openTagManagerModal();
				for (const tag of tags) {
					await tagsManagerModal.addTag();
					await tagsManagerModal.getTagInputInModal().fill(tag);
					await n8n.canvas.pressEnterToCreateTag();
					await expect(tagsManagerModal.getTagByName(tag)).toBeVisible();
				}
				await tagsManagerModal.clickDoneButton();

				await n8n.canvas.openTagsDropdownInModal();
				for (const tag of tags) {
					await expect(n8n.canvas.getTagItemInDropdownByName(tag)).toBeVisible();
				}
				await expect(n8n.canvas.getTagPills()).toHaveCount(0);

				await n8n.canvas.getTagItemInDropdownByName(tags[0]).click();
				await expect(n8n.canvas.getTagPills()).toHaveCount(1);
				await n8n.canvas.saveDescriptionAndTagsModal();
			});

			await test.step('should delete tags via modal with confirmation', async () => {
				await n8n.canvas.openTagManagerModal();
				for (const tag of tags) {
					await tagsManagerModal.deleteTag(tag);
					await expect(tagsManagerModal.getDeleteConfirmationMessage()).toBeHidden();
					await expect(tagsManagerModal.getTagByName(tag)).toBeHidden();
				}
				await tagsManagerModal.clickDoneButton();

				await n8n.canvas.openTagsDropdownInModal();
				await expect(n8n.canvas.getVisibleDropdown()).toBeVisible();
				for (const tag of tags) {
					await expect(n8n.canvas.getTagItemInDropdownByName(tag)).not.toBeAttached();
				}
				await expect(n8n.canvas.getTagPills()).toHaveCount(0);
			});
		});
	},
);
