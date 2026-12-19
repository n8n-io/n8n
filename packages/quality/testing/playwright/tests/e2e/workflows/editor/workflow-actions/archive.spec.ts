import { nanoid } from 'nanoid';

import { test, expect } from '../../../../../fixtures/base';
import type { ApiHelpers } from '../../../../../services/api-helper';

async function createWorkflowWithSingleNode(
	api: ApiHelpers,
	{ published = false } = {},
): Promise<string> {
	const { id: workflowId, versionId } = await api.workflows.createWorkflow({
		name: `Test Workflow ${nanoid()}`,
		nodes: [
			{
				id: nanoid(),
				name: 'Schedule Trigger',
				type: 'n8n-nodes-base.scheduleTrigger',
				typeVersion: 1.2,
				position: [250, 300] as [number, number],
				parameters: {},
			},
		],
		connections: {},
	});

	if (published) {
		await api.workflows.activateAndWaitForPublication(workflowId, versionId);
	}

	return String(workflowId);
}

test.describe(
	'Workflow Archive',
	{
		annotation: [{ type: 'owner', description: 'Knowledge' }],
	},
	() => {
		test('should display archived workflow in read-only mode on canvas', async ({ n8n, api }) => {
			const workflowId = await createWorkflowWithSingleNode(api);
			await api.workflows.archive(workflowId);
			await n8n.navigate.toWorkflow(workflowId);

			// Verify archived tag is visible
			await expect(n8n.canvas.getArchivedTag()).toBeVisible();

			// Verify canvas is in read-only mode - node creator should not be available
			await expect(n8n.canvas.getNodeCreatorPlusButton()).not.toBeAttached();

			// Try to click on the canvas where plus button would be - should not open node creator
			await expect(n8n.canvas.getNodeCreatorPlusButton()).not.toBeAttached();

			// Try to interact with a node - clicking should not allow editing
			const scheduleNode = n8n.canvas.nodeByName('Schedule Trigger');
			await expect(scheduleNode).toBeVisible();

			// Click the node - in read-only mode, this should not trigger edit mode
			await scheduleNode.click();

			// Node toolbar action buttons should not be present in read-only mode
			await expect(n8n.canvas.nodeExecuteButton('Schedule Trigger')).not.toBeAttached();
			await expect(n8n.canvas.nodeDeleteButton('Schedule Trigger')).not.toBeAttached();
			await expect(n8n.canvas.nodeDisableButton('Schedule Trigger')).not.toBeAttached();

			// Try to drag a node - this should not work in read-only mode
			const nodeBox = await scheduleNode.boundingBox();
			expect(nodeBox).not.toBeNull();

			await scheduleNode.hover();
			await n8n.page.mouse.down();
			await n8n.page.mouse.move(nodeBox!.x + 100, nodeBox!.y + 100);
			await n8n.page.mouse.up();

			const newNodeBox = await scheduleNode.boundingBox();
			expect(newNodeBox?.x).toBe(nodeBox!.x);
			expect(newNodeBox?.y).toBe(nodeBox!.y);

			// Verify that autosave does NOT trigger when attempting to edit
			// Listen for save requests - there should be none
			let saveRequestDetected = false;
			n8n.page.on('request', (request) => {
				if (request.url().includes('/rest/workflows/') && request.method() === 'PATCH') {
					saveRequestDetected = true;
				}
			});

			// Wait a bit to ensure no autosave is triggered
			// eslint-disable-next-line playwright/no-wait-for-timeout
			await n8n.page.waitForTimeout(2000);

			// Verify no save request was made
			expect(saveRequestDetected).toBe(false);
		});

		test('should not trigger autosave when pasting nodes on an archived workflow', async ({
			n8n,
			api,
		}) => {
			const workflowId = await createWorkflowWithSingleNode(api);
			await api.workflows.archive(workflowId);
			await n8n.navigate.toWorkflow(workflowId);
			await expect(n8n.canvas.getArchivedTag()).toBeVisible();

			let saveRequestDetected = false;
			n8n.page.on('request', (request) => {
				if (request.url().includes('/rest/workflows/') && request.method() === 'PATCH') {
					saveRequestDetected = true;
				}
			});

			const workflowData = JSON.stringify({
				nodes: [
					{
						parameters: {},
						id: 'paste-test-node',
						name: 'No Operation, do nothing',
						type: 'n8n-nodes-base.noOp',
						typeVersion: 1,
						position: [300, 300],
					},
				],
				connections: {},
			});
			await n8n.clipboard.paste(workflowData);

			// eslint-disable-next-line playwright/no-wait-for-timeout
			await n8n.page.waitForTimeout(2000);

			expect(saveRequestDetected).toBe(false);
			await expect(n8n.notifications.getErrorNotifications().first()).not.toBeAttached();
		});

		test('should not be able to archive or delete unsaved workflow', async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();

			await expect(n8n.workflowMenu.getTrigger()).toBeVisible();
			await n8n.workflowMenu.open();

			await expect(n8n.workflowMenu.getDeleteItem()).toBeHidden();
			await expect(n8n.workflowMenu.getArchiveItemWrapper()).toHaveClass(/is-disabled/);
		});

		test('should archive nonactive workflow and then delete it', async ({ n8n, api }) => {
			const workflowId = await createWorkflowWithSingleNode(api);
			await api.workflows.archive(workflowId);
			await n8n.navigate.toWorkflow(workflowId);

			await expect(n8n.canvas.getArchivedTag()).toBeVisible();
			await expect(n8n.canvas.getNodeCreatorPlusButton()).not.toBeAttached();

			await expect(n8n.workflowMenu.getTrigger()).toBeVisible();
			await n8n.workflowMenu.open();
			await n8n.workflowMenu.clickDelete();
			await n8n.workflowMenu.confirmDeleteModal();

			await expect(n8n.notifications.getSuccessNotifications().first()).toBeVisible();
			await expect(n8n.page).toHaveURL(/\/workflows$/);
		});

		test('should archive published workflow and then delete it', async ({ n8n, api }) => {
			const workflowId = await createWorkflowWithSingleNode(api);
			await n8n.navigate.toWorkflow(workflowId);
			await n8n.canvas.publishWorkflow();
			// The success modal opens once the publication is confirmed via push
			await n8n.workflowActivationModal.dismiss();

			await expect(n8n.canvas.getPublishedIndicator()).toBeVisible();
			await expect(n8n.canvas.getArchivedTag()).not.toBeAttached();

			await expect(n8n.workflowMenu.getTrigger()).toBeVisible();
			await n8n.workflowMenu.open();
			await n8n.workflowMenu.clickArchive();
			await n8n.workflowMenu.confirmArchiveModal();

			await expect(n8n.notifications.getSuccessNotifications().first()).toBeVisible();
			await expect(n8n.page).toHaveURL(/\/workflows$/);

			await n8n.navigate.toWorkflow(workflowId);

			await expect(n8n.canvas.getArchivedTag()).toBeVisible();
			await expect(n8n.canvas.getNodeCreatorPlusButton()).not.toBeAttached();
			await expect(n8n.canvas.getPublishedIndicator()).toBeHidden();

			await expect(n8n.workflowMenu.getTrigger()).toBeVisible();
			await n8n.workflowMenu.open();
			await n8n.workflowMenu.clickDelete();
			await n8n.workflowMenu.confirmDeleteModal();

			await expect(n8n.notifications.getSuccessNotifications().first()).toBeVisible();
			await expect(n8n.page).toHaveURL(/\/workflows$/);
		});

		test('should archive nonactive workflow and then unarchive it', async ({ n8n, api }) => {
			const workflowId = await createWorkflowWithSingleNode(api);
			await api.workflows.archive(workflowId);
			await n8n.navigate.toWorkflow(workflowId);

			await expect(n8n.canvas.getArchivedTag()).toBeVisible();
			await expect(n8n.canvas.getNodeCreatorPlusButton()).not.toBeAttached();

			await expect(n8n.workflowMenu.getTrigger()).toBeVisible();
			await n8n.workflowMenu.open();
			await n8n.workflowMenu.clickUnarchive();

			await expect(n8n.notifications.getSuccessNotifications().first()).toBeVisible();
			await expect(n8n.canvas.getArchivedTag()).not.toBeAttached();
			await expect(n8n.canvas.getNodeCreatorPlusButton()).toBeVisible();
		});

		test('should not show unpublish menu item for non-published workflow', async ({ n8n, api }) => {
			const { id: workflowId } = await api.workflows.createWorkflow({
				name: `Test Workflow ${nanoid()}`,
				nodes: [],
				connections: {},
			});
			await n8n.navigate.toWorkflow(workflowId);

			await expect(n8n.canvas.getPublishedIndicator()).toBeHidden();

			await n8n.workflowMenu.open();
			await expect(n8n.workflowMenu.getUnpublishItem()).not.toBeAttached();
		});

		test('should unpublish a published workflow', async ({ n8n, api }) => {
			const workflowId = await createWorkflowWithSingleNode(api, { published: true });
			await n8n.start.fromExistingWorkflow(workflowId);
			await expect(n8n.canvas.getPublishedIndicator()).toBeVisible();

			await n8n.canvas.openUnpublishModal();
			await expect(n8n.workflowMenu.getUnpublishModal()).toBeVisible();
			await n8n.workflowMenu.confirmUnpublishModal();

			await expect(
				n8n.notifications
					.getSuccessNotifications()
					.filter({ hasText: 'Workflow unpublished successfully' }),
			).toBeVisible();
			await expect(n8n.canvas.getPublishedIndicator()).toBeHidden();
			await expect
				.poll(async () => await api.workflows.getPublicationStatus(workflowId))
				.toMatchObject({ status: 'not_published', liveVersionId: null });
		});

		test('should unpublish published workflow on archive', async ({ n8n, api }) => {
			const workflowId = await createWorkflowWithSingleNode(api);
			await n8n.navigate.toWorkflow(workflowId);
			await n8n.canvas.publishWorkflow();
			// The success modal opens once the publication is confirmed via push
			await n8n.workflowActivationModal.dismiss();

			await expect(n8n.canvas.getPublishedIndicator()).toBeVisible();

			await n8n.workflowMenu.open();
			await n8n.workflowMenu.clickArchive();
			await n8n.workflowMenu.confirmArchiveModal();

			await expect(n8n.notifications.getSuccessNotifications().first()).toBeVisible();
			await expect(n8n.page).toHaveURL(/\/workflows$/);

			await n8n.navigate.toWorkflow(workflowId);

			await expect(n8n.canvas.getArchivedTag()).toBeVisible();
			await expect(n8n.canvas.getPublishedIndicator()).toBeHidden();
			await expect(n8n.canvas.getPublishButton()).toBeHidden();

			await expect(n8n.workflowMenu.getTrigger()).toBeVisible();
			await n8n.workflowMenu.open();
			await n8n.workflowMenu.clickUnarchive();

			await expect(n8n.notifications.getSuccessNotifications().first()).toBeVisible();
			await expect(n8n.canvas.getArchivedTag()).not.toBeAttached();

			await n8n.canvas.publishWorkflow();
			// The success modal opens once the publication is confirmed via push
			await n8n.workflowActivationModal.dismiss();

			await expect(n8n.canvas.getPublishedIndicator()).toBeVisible();
			await expect(n8n.canvas.getOpenPublishModalButton()).toBeVisible();
		});
	},
);
