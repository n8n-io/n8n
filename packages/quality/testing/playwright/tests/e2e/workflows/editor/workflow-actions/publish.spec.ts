import { generateNanoId } from '@n8n/utils/generate-nano-id';

import { test, expect } from '../../../../../fixtures/base';

test.describe(
	'Workflow Publish',
	{
		annotation: [{ type: 'owner', description: 'Knowledge' }],
	},
	() => {
		test('should be able to publish workflow when nodes with errors are disabled', async ({
			n8n,
			api,
		}) => {
			const { id } = await api.workflows.createWorkflow({
				name: 'Workflow with a node issue',
				nodes: [
					{
						id: 'schedule',
						name: 'Schedule Trigger',
						type: 'n8n-nodes-base.scheduleTrigger',
						typeVersion: 1.2,
						position: [0, 0],
						parameters: {},
					},
					{
						id: 'notion',
						name: 'Append a block',
						type: 'n8n-nodes-base.notion',
						typeVersion: 2.2,
						position: [220, 0],
						parameters: { resource: 'block', operation: 'append' },
					},
				],
				connections: {
					'Schedule Trigger': { main: [[{ node: 'Append a block', type: 'main', index: 0 }]] },
				},
			});
			await n8n.start.fromExistingWorkflow(id);
			await expect(n8n.canvas.nodeIssuesBadge('Append a block')).toBeVisible();
			await expect(n8n.canvas.getOpenPublishModalButton()).toBeDisabled();
			await expect(n8n.canvas.getPublishedIndicator()).toBeHidden();

			const saved = n8n.canvas.waitForSaveWorkflowCompleted();
			await n8n.canvas.toggleNodeEnabled('Append a block');
			await saved;

			await n8n.canvas.publishWorkflow();

			await expect(n8n.canvas.getPublishedIndicator()).toBeVisible();
		});

		test.describe('Webhook conflict validation', () => {
			const cleanupWorkflowIds: string[] = [];

			test.afterEach(async ({ api }) => {
				while (cleanupWorkflowIds.length > 0) {
					try {
						// delete workflows created during tests. If a happy path test is flacky, it would fail on next execution
						// due to webhook conflicts if the created workflow/webhooks is still active
						const workflowId = cleanupWorkflowIds.pop();
						await api.workflows.deactivate(workflowId!);
						await api.workflows.delete(workflowId!);
					} catch {
						// ignore potential errors in the cleanup process
					}
				}
			});

			test('successfully publishes a workflow without webhook conflicts', async ({ api }) => {
				const { workflowId, createdWorkflow } = await api.workflows.importWorkflowFromFile(
					'webhook-origin-isolation.json',
				);

				cleanupWorkflowIds.push(workflowId);

				await expect(
					api.workflows.activate(workflowId, createdWorkflow.versionId!),
				).resolves.not.toThrow();
			});

			test('successfully publishes a workflow containing wait node', async ({ api }) => {
				const { workflowId, createdWorkflow } = await api.workflows.importWorkflowFromFile(
					'webhook-publish-with-wait-node.json',
				);

				cleanupWorkflowIds.push(workflowId);

				await expect(
					api.workflows.activate(workflowId, createdWorkflow.versionId!),
				).resolves.not.toThrow();
			});

			test('Rejects publishing a workflow containing webhook conflicts with published workflow', async ({
				api,
			}) => {
				// The fixture has a fixed ID, so a retry needs a new one
				const importWithNewId = async () =>
					await api.workflows.importWorkflowFromFile('webhook-publish-no-conflicts.json', {
						makeUnique: false,
						transform: (workflow) => ({ ...workflow, id: generateNanoId() }),
					});
				const { workflowId, createdWorkflow } = await importWithNewId();
				cleanupWorkflowIds.push(workflowId);
				// The conflict check reads the registered webhooks, which exist only after the
				// first publication applies.
				await api.workflows.activateAndWaitForPublication(workflowId, createdWorkflow.versionId!);

				const { workflowId: workflowId2, createdWorkflow: createdWorkflow2 } =
					await importWithNewId();
				cleanupWorkflowIds.push(workflowId2);

				await expect(
					api.workflows.activate(workflowId2, createdWorkflow2.versionId!),
				).rejects.toThrow('There is a conflict with one of the webhooks');
			});

			test('Rejects publishing a workflow containing local conflicts', async ({ api }) => {
				const { workflowId, createdWorkflow } = await api.workflows.importWorkflowFromFile(
					'webhook-publish-local-conflict.json',
					{ makeUnique: false },
				);
				cleanupWorkflowIds.push(workflowId);

				await expect(
					api.workflows.activate(workflowId, createdWorkflow.versionId!),
				).rejects.toThrow('There is a conflict with one of the webhooks');
			});
		});
	},
);
