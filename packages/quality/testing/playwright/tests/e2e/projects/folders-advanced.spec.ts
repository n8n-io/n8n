import { test, expect } from '../../../fixtures/base';

test.describe(
	'Folders - Advanced Operations',
	{
		annotation: [{ type: 'owner', description: 'Identity & Access' }],
	},
	() => {
		test.describe('Duplicate workflows', () => {
			test('should duplicate workflows from the project list', async ({ n8n }) => {
				const { id: projectId } = await n8n.api.projects.createProject();
				const folder = await n8n.api.projects.createFolder(projectId);
				const folderWorkflow = await n8n.api.workflows.createInProject(projectId, {
					folder: folder.id,
				});
				const rootWorkflow = await n8n.api.workflows.createInProject(projectId);

				const duplicateFromCard = async (workflowName: string) => {
					const workflowCard = n8n.workflows.cards.getWorkflow(workflowName);
					await n8n.workflows.cards.clickCardAction(workflowCard, 'duplicate');
					await expect(n8n.workflowMenu.getDuplicateNameInput()).toHaveValue(
						`${workflowName} copy`,
					);
					return await n8n.start.fromNewPage(async () => {
						await n8n.modal.clickButton('Duplicate');
					});
				};

				await test.step('should duplicate workflow within a folder', async () => {
					await n8n.navigate.toFolder(folder.id, projectId);
					const duplicatePage = await duplicateFromCard(folderWorkflow.name);
					await duplicatePage.navigate.toFolder(folder.id);
					await expect(
						duplicatePage.workflows.cards.getWorkflow(`${folderWorkflow.name} copy`),
					).toBeVisible();
				});

				await test.step('should duplicate workflow within root folder', async () => {
					await n8n.navigate.toProject(projectId);
					const duplicatePage = await duplicateFromCard(rootWorkflow.name);
					await duplicatePage.navigate.toProject(projectId);
					await expect(
						duplicatePage.workflows.cards.getWorkflow(`${rootWorkflow.name} copy`),
					).toBeVisible();
				});
			});

			test('should duplicate workflow within a folder from workflow page', async ({ n8n }) => {
				const { id: projectId } = await n8n.api.projects.createProject();
				const folder = await n8n.api.projects.createFolder(projectId);
				const { name: workflowName, id: workflowId } = await n8n.api.workflows.createInProject(
					projectId,
					{
						folder: folder.id,
					},
				);
				await n8n.navigate.toCanvas(workflowId);

				await n8n.workflowMenu.openDuplicate();
				await expect(n8n.workflowMenu.getDuplicateNameInput()).toHaveValue(`${workflowName} copy`);
				const duplicatePage = await n8n.start.fromNewPage(async () => {
					await n8n.modal.clickButton('Duplicate');
				});

				const duplicatedName = `${workflowName} copy`;
				await duplicatePage.navigate.toFolder(folder.id, projectId);
				await expect(duplicatePage.workflows.cards.getWorkflow(duplicatedName)).toBeVisible();
			});
		});

		test.describe('Drag and drop', () => {
			test('should drag and drop folders and workflows into a folder', async ({ n8n }) => {
				const { id: projectId } = await n8n.api.projects.createProject();
				const targetFolder = await n8n.api.projects.createFolder(projectId, 'Drag me');
				const destinationFolder = await n8n.api.projects.createFolder(
					projectId,
					'Folder Destination',
				);
				const { name: workflowName } = await n8n.api.workflows.createInProject(projectId);
				const { cards } = n8n.workflows;
				const destinationFolderCard = cards.getFolder(destinationFolder.name);
				await n8n.navigate.toProject(projectId);

				await test.step('should drag and drop folders into folders', async () => {
					await n8n.interactions.precisionDragToTarget(
						cards.getFolder(targetFolder.name),
						destinationFolderCard,
					);
					await expect(
						n8n.notifications.getNotificationByTitleOrContent(
							`${targetFolder.name} has been moved to ${destinationFolder.name}`,
						),
					).toBeVisible();
					await expect(cards.getFolders()).toHaveCount(1);
				});

				await test.step('should drag and drop workflows into folders', async () => {
					await n8n.interactions.precisionDragToTarget(
						cards.getWorkflow(workflowName),
						destinationFolderCard,
					);
					await expect(
						n8n.notifications.getNotificationByTitleOrContent(
							`${workflowName} has been moved to ${destinationFolder.name}`,
						),
					).toBeVisible();
					await expect(cards.getWorkflows()).toHaveCount(0);
				});

				await cards.openFolder(destinationFolder.name);
				await expect(cards.getFolder(targetFolder.name)).toBeVisible();
				await expect(cards.getWorkflow(workflowName)).toBeVisible();
			});

			test('should drag and drop folders into project root breadcrumb', async ({ n8n }) => {
				const project = await n8n.api.projects.createProject('Drag to root test');
				const parentFolder = await n8n.api.projects.createFolder(project.id, 'Parent Folder');
				const targetFolder = await n8n.api.projects.createFolder(
					project.id,
					'To Project root',
					parentFolder.id,
				);

				await n8n.navigate.toFolder(parentFolder.id, project.id);

				const sourceFolderCard = n8n.workflows.cards.getFolder(targetFolder.name);
				const projectBreadcrumb = n8n.breadcrumbs.getHomeProjectBreadcrumb();

				await n8n.interactions.precisionDragToTarget(sourceFolderCard, projectBreadcrumb);

				await expect(
					n8n.notifications.getNotificationByTitleOrContent(
						`${targetFolder.name} has been moved to ${project.name}`,
					),
				).toBeVisible();

				await expect(n8n.workflows.cards.getFolders()).toHaveCount(0);

				await n8n.navigate.toProject(project.id);
				await expect(n8n.workflows.cards.getFolder(targetFolder.name)).toBeVisible();
			});
		});
	},
);
