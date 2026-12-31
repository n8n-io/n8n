import { test, expect } from '../../../fixtures/base';

test.describe(
	'Folders - Operations',
	{
		annotation: [{ type: 'owner', description: 'Identity & Access' }],
	},
	() => {
		test.describe('Rename and delete folders', () => {
			test('should manage a folder from the breadcrumb dropdown', async ({ n8n }) => {
				const { id: projectId } = await n8n.api.projects.createProject();
				const folder = await n8n.api.projects.createFolder(projectId);
				await n8n.api.workflows.createInProject(projectId, { folder: folder.id });
				await n8n.navigate.toFolder(folder.id, projectId);
				// A direct folder URL loads the folder path after the first render, and that
				// remounts the breadcrumb actions. Wait for the folder in the breadcrumb first.
				await expect(n8n.breadcrumbs.getCurrentBreadcrumb()).toContainText(folder.name);

				await test.step('should warn before deleting non-empty folder', async () => {
					await n8n.breadcrumbs.getFolderBreadcrumbsActions().click();
					await n8n.breadcrumbs.getActionDropdownItem('delete').click();
					await expect(n8n.workflows.deleteFolderModal()).toBeVisible();
					await expect(n8n.workflows.deleteModalConfirmButton()).toBeDisabled();
					await n8n.page.keyboard.press('Escape');
					await expect(n8n.workflows.deleteFolderModal()).toBeHidden();
				});

				await test.step('should rename folder', async () => {
					await n8n.breadcrumbs.renameCurrentBreadcrumb('Renamed');
					await n8n.breadcrumbs.getHomeProjectBreadcrumb().click();
					await expect(n8n.workflows.cards.getFolder('Renamed')).toBeVisible();
				});
			});

			test('should rename and delete empty folders', async ({ n8n }) => {
				const { id: projectId } = await n8n.api.projects.createProject();
				const cardFolder = await n8n.api.projects.createFolder(projectId);
				const breadcrumbFolder = await n8n.api.projects.createFolder(projectId);
				const { cards } = n8n.workflows;
				await n8n.navigate.toProject(projectId);

				await test.step('should rename folder from card dropdown', async () => {
					await cards.clickCardAction(cards.getFolder(cardFolder.name), 'rename');
					await n8n.workflows.fillFolderModal('Renamed', 'Rename');
					await expect(cards.getFolder('Renamed')).toBeVisible();
					await expect(cards.getFolder(cardFolder.name)).toBeHidden();
				});

				await test.step('should delete empty folder from card dropdown', async () => {
					await cards.deleteFolder('Renamed');
					await expect(cards.getFolder('Renamed')).toBeHidden();
					await expect(cards.getFolder(breadcrumbFolder.name)).toBeVisible();
				});

				await test.step('should delete empty folder from breadcrumb dropdown', async () => {
					await cards.openFolder(breadcrumbFolder.name);
					await expect(n8n.breadcrumbs.getCurrentBreadcrumb()).toContainText(breadcrumbFolder.name);
					await n8n.breadcrumbs.getFolderBreadcrumbsActions().click();
					await n8n.breadcrumbs.getActionDropdownItem('delete').click();
					// The delete returns to the project, which has no folder left.
					await expect(n8n.page).not.toHaveURL(new RegExp(breadcrumbFolder.id));
					await expect(cards.getFolder(breadcrumbFolder.name)).toBeHidden();
				});
			});

			test('should warn, then transfer contents when deleting non-empty folder from card dropdown', async ({
				n8n,
			}) => {
				const { id: projectId } = await n8n.api.projects.createProject();
				const folderToDelete = await n8n.api.projects.createFolder(projectId);
				await n8n.api.workflows.createInProject(projectId, {
					folder: folderToDelete.id,
				});
				const destinationFolder = await n8n.api.projects.createFolder(projectId);

				await n8n.navigate.toProject(projectId);

				const folderCard = n8n.workflows.cards.getFolder(folderToDelete.name);
				await n8n.workflows.cards.openCardActions(folderCard);
				await n8n.workflows.cards.getCardAction('delete').click();
				await expect(n8n.workflows.deleteFolderModal()).toBeVisible();
				await expect(n8n.workflows.deleteModalConfirmButton()).toBeDisabled();
				await n8n.workflows.deleteModalTransferRadioButton().click();
				await n8n.workflows.transferFolderDropdown().click();
				await n8n.workflows.transferFolderOption(destinationFolder.name).click();
				await n8n.workflows.deleteModalConfirmButton().click();

				await expect(
					n8n.notifications.getNotificationByTitleOrContent('Folder deleted'),
				).toBeVisible();

				await n8n.navigate.toFolder(destinationFolder.id, projectId);
				await expect(n8n.workflows.cards.getWorkflows()).toBeVisible();
			});
		});

		test.describe('Move folders and workflows', () => {
			test('should move folder with contents from the card, the breadcrumbs, and back to the root', async ({
				n8n,
			}) => {
				const { id: projectId } = await n8n.api.projects.createProject();
				const sourceFolder = await n8n.api.projects.createFolder(projectId);
				const cardDestination = await n8n.api.projects.createFolder(projectId);
				const breadcrumbDestination = await n8n.api.projects.createFolder(projectId);
				await n8n.api.workflows.createInProject(projectId, { folder: sourceFolder.id });
				const { cards } = n8n.workflows;

				const moveTo = async (option: string) => {
					await expect(n8n.workflows.moveFolderModal()).toBeVisible();
					await n8n.workflows.openMoveFolderDropdown();
					await n8n.workflows.moveFolderOption(option).click();
					await n8n.workflows.moveFolderConfirmButton().click();
					await expect(
						n8n.notifications.getNotificationByTitleOrContent('Successfully moved folder'),
					).toBeVisible();
				};
				const expectFolderWithWorkflowIn = async (destinationFolderId: string) => {
					await n8n.navigate.toFolder(destinationFolderId, projectId);
					await expect(cards.getFolder(sourceFolder.name)).toBeVisible();
					await cards.openFolder(sourceFolder.name);
					await expect(cards.getWorkflows()).toBeVisible();
				};

				await test.step('should move folder to another folder from folder card action', async () => {
					await n8n.navigate.toProject(projectId);
					await cards.clickCardAction(cards.getFolder(sourceFolder.name), 'move');
					await moveTo(cardDestination.name);
					await expectFolderWithWorkflowIn(cardDestination.id);
				});

				await test.step('should move folder to another folder from breadcrumbs', async () => {
					await n8n.navigate.toFolder(sourceFolder.id, projectId);
					await expect(n8n.breadcrumbs.getCurrentBreadcrumb()).toContainText(sourceFolder.name);
					await n8n.breadcrumbs.getFolderBreadcrumbsActions().click();
					await n8n.breadcrumbs.getActionDropdownItem('move').click();
					await moveTo(breadcrumbDestination.name);
					await expectFolderWithWorkflowIn(breadcrumbDestination.id);
				});

				await test.step('should move folder to project root from folder card action', async () => {
					await n8n.navigate.toFolder(breadcrumbDestination.id, projectId);
					await cards.clickCardAction(cards.getFolder(sourceFolder.name), 'move');
					await moveTo('No folder (project root)');
					await n8n.navigate.toProject(projectId);
					await expect(cards.getFolder(sourceFolder.name)).toBeVisible();
				});
			});

			test('should move workflow from project root to folder', async ({ n8n }) => {
				const { id: projectId } = await n8n.api.projects.createProject();
				const destinationFolder = await n8n.api.projects.createFolder(projectId);

				await n8n.api.workflows.createInProject(projectId);

				await n8n.navigate.toProject(projectId);

				const workflowCard = n8n.workflows.cards.getWorkflows().first();
				await n8n.workflows.cards.openCardActions(workflowCard);
				await n8n.workflows.cards.getCardAction('moveToFolder').click();

				await expect(n8n.workflows.moveFolderModal()).toBeVisible();
				await n8n.workflows.openMoveFolderDropdown();
				await n8n.workflows.moveFolderOption(destinationFolder.name).click();
				await n8n.workflows.moveFolderConfirmButton().click();

				await expect(
					n8n.notifications.getNotificationByTitleOrContent('Successfully moved workflow'),
				).toBeVisible();

				await n8n.navigate.toFolder(destinationFolder.id, projectId);
				await expect(n8n.workflows.cards.getWorkflows()).toBeVisible();
			});

			test('should move workflow to another folder', async ({ n8n }) => {
				const { id: projectId } = await n8n.api.projects.createProject();
				const sourceFolder = await n8n.api.projects.createFolder(projectId);
				const destinationFolder = await n8n.api.projects.createFolder(projectId);

				const { name: workflowName } = await n8n.api.workflows.createInProject(projectId, {
					folder: sourceFolder.id,
				});

				await n8n.navigate.toFolder(sourceFolder.id, projectId);

				const workflowCard = n8n.workflows.cards.getWorkflow(workflowName);
				await n8n.workflows.cards.openCardActions(workflowCard);
				await n8n.workflows.cards.getCardAction('moveToFolder').click();

				await expect(n8n.workflows.moveFolderModal()).toBeVisible();
				await n8n.workflows.openMoveFolderDropdown();
				await n8n.workflows.moveFolderOption(destinationFolder.name).click();
				await n8n.workflows.moveFolderConfirmButton().click();

				await expect(
					n8n.notifications.getNotificationByTitleOrContent('Successfully moved workflow'),
				).toBeVisible();

				await n8n.navigate.toFolder(destinationFolder.id, projectId);
				await expect(n8n.workflows.cards.getWorkflow(workflowName)).toBeVisible();

				await n8n.navigate.toFolder(sourceFolder.id, projectId);
				await expect(n8n.workflows.cards.getWorkflow(workflowName)).toBeHidden();
			});
		});
	},
);
