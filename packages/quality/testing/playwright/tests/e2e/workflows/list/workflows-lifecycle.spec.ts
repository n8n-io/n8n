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
		test.beforeEach(async ({ n8n }) => {
			await n8n.goHome();
		});

		test('should archive and unarchive a workflow', async ({ n8n }) => {
			const uniqueIdForArchive = nanoid(8);
			const workflowName = `Archive Test ${uniqueIdForArchive}`;
			await n8n.workflowComposer.createWorkflowFromSidebar(workflowName);
			await n8n.goHome();

			// Create a second workflow so we can still see filters
			await n8n.workflowComposer.createWorkflow();
			await n8n.goHome();

			const workflow = n8n.workflows.cards.getWorkflow(workflowName);
			await n8n.workflows.archiveWorkflow(workflow);
			await expect(n8n.notifications.getNotificationByTitle(NOTIFICATIONS.ARCHIVED)).toBeVisible();

			await expect(workflow).toBeHidden();
			await n8n.workflows.toggleShowArchived();
			await expect(workflow).toBeVisible();

			await n8n.workflows.unarchiveWorkflow(workflow);
			await expect(
				n8n.notifications.getNotificationByTitle(NOTIFICATIONS.UNARCHIVED),
			).toBeVisible();
		});

		test('should delete an archived workflow', async ({ n8n }) => {
			const uniqueIdForDelete = nanoid(8);
			const workflowName = `Delete Test ${uniqueIdForDelete}`;
			await n8n.workflowComposer.createWorkflowFromSidebar(workflowName);
			await n8n.goHome();
			await n8n.workflowComposer.createWorkflow();
			await n8n.goHome();

			const workflow = n8n.workflows.cards.getWorkflow(workflowName);
			await n8n.workflows.archiveWorkflow(workflow);
			await expect(n8n.notifications.getNotificationByTitle(NOTIFICATIONS.ARCHIVED)).toBeVisible();

			await expect(workflow).toBeHidden();
			await n8n.workflows.toggleShowArchived();
			await expect(workflow).toBeVisible();

			await n8n.workflows.deleteWorkflow(workflow);
			await expect(n8n.notifications.getNotificationByTitle(NOTIFICATIONS.DELETED)).toBeVisible();

			await expect(workflow).toBeHidden();
		});

		test('should unpublish a published workflow from workflow list', async ({ n8n }) => {
			const uniqueIdForUnpublish = nanoid(8);
			const workflowName = `Unpublish Test ${uniqueIdForUnpublish}`;

			// Create and publish a workflow
			await n8n.workflowComposer.createWorkflowFromSidebar(workflowName);

			// Add a webhook trigger to make workflow publishable
			await n8n.canvas.clickCanvasPlusButton();
			await n8n.canvas.nodeCreator.searchFor('webhook');
			await n8n.canvas.nodeCreator.selectItem('Webhook');
			await n8n.page.keyboard.press('Escape');

			// Publish the workflow and close the success modal, which opens once the
			// publication is confirmed via push — it must not linger over the list view
			await n8n.canvas.publishWorkflow();
			await n8n.workflowActivationModal.dismiss();
			await expect(n8n.canvas.getPublishedIndicator()).toBeVisible();

			// Go back to workflows list
			await n8n.goHome();

			// Find the published workflow and unpublish it
			const workflow = n8n.workflows.cards.getWorkflow(workflowName);
			await expect(workflow).toBeVisible();

			// Unpublish the workflow from the workflow card actions menu
			await n8n.workflows.unpublishWorkflow(workflow);

			// Verify unpublish notification appears
			await expect(
				n8n.notifications.getNotificationByTitle(NOTIFICATIONS.UNPUBLISHED),
			).toBeVisible();

			// Verify workflow still exists but is no longer published
			await expect(workflow).toBeVisible();

			// Open workflow to verify it's no longer published
			await n8n.workflows.cards.clickWorkflowCard(workflowName);
			await expect(n8n.canvas.getPublishedIndicator()).toBeHidden();
			await expect(n8n.canvas.getOpenPublishModalButton()).toBeVisible();
		});

		test('should share a workflow', async ({ n8n }) => {
			const uniqueIdForShare = nanoid(8);
			const workflowName = `Share Test ${uniqueIdForShare}`;
			await n8n.workflowComposer.createWorkflowFromSidebar(workflowName);
			await n8n.goHome();

			await n8n.workflows.shareWorkflow(workflowName);
			await expect(n8n.workflowSharingModal.container).toBeVisible();
		});
	},
);
