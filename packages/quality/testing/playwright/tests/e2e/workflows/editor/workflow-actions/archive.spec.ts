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
		test('should display archived workflow in read-only mode and not save it', async ({
			n8n,
			api,
		}) => {
			const workflowId = await createWorkflowWithSingleNode(api);
			await api.workflows.archive(workflowId);
			await n8n.navigate.toWorkflow(workflowId);
			await expect(n8n.canvas.getArchivedTag()).toBeVisible();
			const scheduleNode = n8n.canvas.nodeByName('Schedule Trigger');
			await expect(scheduleNode).toBeVisible();

			let saveRequestDetected = false;
			n8n.page.on('request', (request) => {
				if (request.url().includes('/rest/workflows/') && request.method() === 'PATCH') {
					saveRequestDetected = true;
				}
			});

			await test.step('should not show the edit controls', async () => {
				await expect(n8n.canvas.getNodeCreatorPlusButton()).not.toBeAttached();
				await scheduleNode.click();
				await expect(n8n.canvas.nodeExecuteButton('Schedule Trigger')).not.toBeAttached();
				await expect(n8n.canvas.nodeDeleteButton('Schedule Trigger')).not.toBeAttached();
				await expect(n8n.canvas.nodeDisableButton('Schedule Trigger')).not.toBeAttached();
			});

			await test.step('should not move a node or paste nodes', async () => {
				await n8n.canvas.waitForCanvasZoomSettled();
				const before = await n8n.canvas.getNodePosition('Schedule Trigger');
				await n8n.canvas.dragNodeToRelativePosition('Schedule Trigger', 100, 100);

				await n8n.clipboard.paste(
					JSON.stringify({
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
					}),
				);

				// An autosave starts after a delay, so a check that it does not start must wait
				// eslint-disable-next-line playwright/no-wait-for-timeout
				await n8n.page.waitForTimeout(2000);

				expect(await n8n.canvas.getNodePosition('Schedule Trigger')).toEqual(before);
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(1);
				expect(saveRequestDetected).toBe(false);
				await expect(n8n.notifications.getErrorNotifications().first()).not.toBeAttached();
			});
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

		test('should archive, unarchive and delete a published workflow', async ({ n8n, api }) => {
			const workflowId = await createWorkflowWithSingleNode(api, { published: true });
			await n8n.start.fromExistingWorkflow(workflowId);
			await expect(n8n.canvas.getPublishedIndicator()).toBeVisible();
			await expect(n8n.canvas.getArchivedTag()).not.toBeAttached();

			const expectSuccessMessage = async (text: string) =>
				await expect(
					n8n.notifications.getSuccessNotifications().filter({ hasText: text }).first(),
				).toBeVisible();
			const archive = async () => {
				await n8n.workflowMenu.open();
				await n8n.workflowMenu.clickArchive();
				await n8n.workflowMenu.confirmArchiveModal();

				await expectSuccessMessage("' archived");
				await expect(n8n.page).toHaveURL(/\/workflows$/);
			};
			const expectArchived = async () => {
				await expect(n8n.canvas.getArchivedTag()).toBeVisible();
				await expect(n8n.canvas.getNodeCreatorPlusButton()).not.toBeAttached();
				await expect(n8n.canvas.getPublishedIndicator()).toBeHidden();
				await expect(n8n.canvas.getPublishButton()).toBeHidden();
			};

			await test.step('should unpublish published workflow on archive', async () => {
				await archive();
				await n8n.start.fromExistingWorkflow(workflowId);
				await expectArchived();
			});

			await test.step('should unarchive it', async () => {
				await n8n.workflowMenu.open();
				await n8n.workflowMenu.clickUnarchive();

				await expectSuccessMessage("' unarchived");
				await expect(n8n.canvas.getArchivedTag()).not.toBeAttached();
				await expect(n8n.canvas.getNodeCreatorPlusButton()).toBeVisible();
				await expect(n8n.canvas.getPublishedIndicator()).toBeHidden();
			});

			await test.step('should publish it again', async () => {
				await n8n.canvas.publishWorkflow();
				// The success modal opens once the publication is confirmed via push
				await n8n.workflowActivationModal.dismiss();

				await expect(n8n.canvas.getPublishedIndicator()).toBeVisible();
				await expect(n8n.canvas.getOpenPublishModalButton()).toBeVisible();
			});

			await test.step('should archive it and then delete it', async () => {
				await archive();
				await n8n.start.fromExistingWorkflow(workflowId);
				await expectArchived();

				await n8n.workflowMenu.open();
				await n8n.workflowMenu.clickDelete();
				await n8n.workflowMenu.confirmDeleteModal();

				await expectSuccessMessage("' deleted");
				await expect(n8n.page).toHaveURL(/\/workflows$/);
				expect((await api.workflows.getWorkflowRaw(workflowId)).status()).toBe(404);
			});
		});
	},
);
