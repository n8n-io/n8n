import { test, expect } from '../../../fixtures/base';

test.describe(
	'Folders - Basic Operations',
	{
		annotation: [{ type: 'owner', description: 'Identity & Access' }],
	},
	() => {
		const FOLDER_CREATED_NOTIFICATION = 'Folder created';
		test('should create and open folders from each entry point', async ({ n8n }) => {
			const projectId = await n8n.start.fromNewProject();
			const { cards } = n8n.workflows;
			let folderName = '';

			await test.step('should create folder from the workflows page using addResource dropdown', async () => {
				folderName = await n8n.workflows.addFolder();
				await expect(cards.getFolder(folderName)).toBeVisible();
				await expect(cards.getFolders()).toHaveCount(1);
			});

			await test.step('should navigate to a folder using notification', async () => {
				await n8n.notifications
					.getNotificationAction(FOLDER_CREATED_NOTIFICATION, 'Open folder')
					.click();
				await expect(n8n.breadcrumbs.getCurrentBreadcrumb()).toContainText(folderName);
			});

			await test.step('should create folder from inside a folder', async () => {
				await n8n.workflows.addResource.folder();
				await n8n.workflows.fillFolderModal('Child from header');
				await expect(cards.getFolder('Child from header')).toBeVisible();
			});

			await test.step('should create a folder from breadcrumbs', async () => {
				await n8n.workflows.getFolderBreadcrumbsActions().click();
				await n8n.workflows.getFolderBreadcrumbsAction('create').click();
				await n8n.workflows.fillFolderModal('Child from breadcrumbs');
				await expect(cards.getFolder('Child from breadcrumbs')).toBeVisible();
			});

			await test.step('should create a folder from the card dropdown', async () => {
				await n8n.navigate.toProject(projectId);
				await cards.clickCardAction(cards.getFolder(folderName), 'create');
				await n8n.workflows.fillFolderModal('Child from card');
				await expect(cards.getFolder('Child from card')).toBeVisible();
			});

			await test.step('should navigate to a folder using card actions', async () => {
				await n8n.navigate.toProject(projectId);
				await cards.openFolder(folderName);
				await expect(n8n.breadcrumbs.getCurrentBreadcrumb()).toContainText(folderName);
				await expect(cards.getFolders()).toHaveCount(3);
			});
		});

		test('should navigate and search nested folders', async ({ n8n }) => {
			const { id: projectId } = await n8n.api.projects.createProject();
			const parentFolder = await n8n.api.projects.createFolder(projectId);
			const childFolder = await n8n.api.projects.createFolder(
				projectId,
				'Child Folder',
				parentFolder.id,
			);
			const grandChildFolder = await n8n.api.projects.createFolder(
				projectId,
				'Grand Child Folder',
				childFolder.id,
			);
			const { cards } = n8n.workflows;

			await test.step('should navigate from nested folder back to project root via breadcrumbs', async () => {
				await n8n.navigate.toFolder(grandChildFolder.id, projectId);
				await expect(n8n.breadcrumbs.getCurrentBreadcrumb()).toContainText(grandChildFolder.name);

				// Hidden breadcrumb should be visible because not all breadcrumbs can fit in the UI
				await n8n.breadcrumbs.getHiddenBreadcrumbs().click();
				await expect(n8n.breadcrumbs.getHiddenBreadcrumb(parentFolder.name)).toBeVisible();
				await n8n.page.keyboard.press('Escape');

				await n8n.breadcrumbs.getBreadcrumb(childFolder.name).click();
				await expect(cards.getFolder(grandChildFolder.name)).toBeVisible();

				await n8n.breadcrumbs.getBreadcrumb(parentFolder.name).click();
				await expect(cards.getFolder(childFolder.name)).toBeVisible();

				await n8n.breadcrumbs.getListRootBreadcrumb().click();
				await expect(cards.getFolder(parentFolder.name)).toBeVisible();
			});

			await test.step('should find nested folders through search from project root', async () => {
				await n8n.workflows.search('Grand Child');
				await expect(cards.getFolder(grandChildFolder.name)).toBeVisible();
				await expect(cards.getFolder(parentFolder.name)).toBeHidden();
				await expect(cards.getFolder(childFolder.name)).toBeHidden();

				await n8n.workflows.clearSearch();
				await expect(cards.getFolder(parentFolder.name)).toBeVisible();
				await expect(cards.getFolder(childFolder.name)).toBeHidden();
				await expect(cards.getFolder(grandChildFolder.name)).toBeHidden();
			});
		});

		test('should create workflow in a folder', async ({ n8n }) => {
			const { id: projectId } = await n8n.api.projects.createProject();
			const folder = await n8n.api.projects.createFolder(projectId);
			await n8n.navigate.toFolder(folder.id, projectId);
			await n8n.workflows.addResource.workflow();
			// The folder page also has a name field. Rename only after the canvas opens.
			await n8n.canvas.waitForCanvasReady();
			// Change name to trigger save
			await n8n.canvas.setWorkflowName('Workflow in Folder');
			await n8n.page.keyboard.press('Enter');
			await n8n.canvas.waitForWorkflowSaved();
			await n8n.navigate.toFolder(folder.id, projectId);
			await expect(n8n.workflows.cards.getWorkflows()).toBeVisible();
		});
	},
);
