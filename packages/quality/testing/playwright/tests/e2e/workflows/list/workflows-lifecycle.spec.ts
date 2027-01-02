import { nanoid } from 'nanoid';

import { test, expect } from '../../../../fixtures/base';

const NOTIFICATIONS = {
	ARCHIVED: 'archived',
	UNARCHIVED: 'unarchived',
	DELETED: 'deleted',
	UNPUBLISHED: 'unpublished',
};

test.describe(
	'Workflows - Lifecycle Actions',
	{
		annotation: [{ type: 'owner', description: 'Knowledge' }],
	},
	() => {
		test('should archive, unarchive and delete a workflow', async ({ n8n, api }) => {
			const { id: projectId } = await api.projects.createProject();
			const { name: workflowName } = await api.workflows.createInProject(projectId);
			// The list keeps its filters only while it still has a workflow to show
			await api.workflows.createInProject(projectId);
			const workflow = n8n.workflows.cards.getWorkflow(workflowName);
			await n8n.navigate.toProject(projectId);

			await test.step('should archive and unarchive a workflow', async () => {
				await n8n.workflows.archiveWorkflow(workflow);
				await expect(
					n8n.notifications.getNotificationByTitle(NOTIFICATIONS.ARCHIVED),
				).toBeVisible();

				await expect(workflow).toBeHidden();
				await n8n.workflows.toggleShowArchived();
				await expect(workflow).toBeVisible();

				await n8n.workflows.unarchiveWorkflow(workflow);
				await expect(
					n8n.notifications.getNotificationByTitle(NOTIFICATIONS.UNARCHIVED),
				).toBeVisible();
				await expect(n8n.workflows.getArchivedLabel(workflow)).toBeHidden();
			});

			await test.step('should delete an archived workflow', async () => {
				await n8n.workflows.archiveWorkflow(workflow);
				await expect(n8n.workflows.getArchivedLabel(workflow)).toBeVisible();

				await n8n.workflows.deleteWorkflow(workflow);
				await expect(n8n.notifications.getNotificationByTitle(NOTIFICATIONS.DELETED)).toBeVisible();
				await expect(workflow).toBeHidden();
			});
		});

		test('should unpublish a published workflow from workflow list', async ({ n8n, api }) => {
			const { id: projectId } = await api.projects.createProject();
			const workflowName = `Unpublish Test ${nanoid(8)}`;
			const { id, versionId } = await api.workflows.createWorkflow(
				{
					name: workflowName,
					nodes: [
						{
							id: nanoid(),
							name: 'Webhook',
							type: 'n8n-nodes-base.webhook',
							typeVersion: 2,
							position: [0, 0],
							parameters: { path: nanoid() },
							webhookId: nanoid(),
						},
					],
					connections: {},
				},
				projectId,
			);
			await api.workflows.activateAndWaitForPublication(id, versionId);

			await n8n.start.fromExistingWorkflow(id);
			await expect(n8n.canvas.getPublishedIndicator()).toBeVisible();

			await n8n.navigate.toProject(projectId);
			const workflow = n8n.workflows.cards.getWorkflow(workflowName);
			await n8n.workflows.unpublishWorkflow(workflow);

			await expect(
				n8n.notifications.getNotificationByTitle(NOTIFICATIONS.UNPUBLISHED),
			).toBeVisible();
			await expect(workflow).toBeVisible();

			// The open button shows first, so the check for the absent indicator waits for the editor
			await n8n.workflows.cards.clickWorkflowCard(workflowName);
			await expect(n8n.canvas.getOpenPublishModalButton()).toBeVisible();
			await expect(n8n.canvas.getPublishedIndicator()).toBeHidden();
		});
	},
);
