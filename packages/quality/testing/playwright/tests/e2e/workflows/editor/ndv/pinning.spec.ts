import { test, expect } from '../../../../../fixtures/base';
import type { TestRequirements } from '../../../../../Types';

const NODES = {
	SCHEDULE_TRIGGER: 'Schedule Trigger',
	WEBHOOK: 'Webhook',
	HTTP_REQUEST: 'HTTP Request',
	EDIT_FIELDS: 'Edit Fields (Set)', // Use the full node name that appears in the Node List, although when it's added to the canvas it's called "Edit Fields"
	END: 'End',
};

const webhookTestRequirements: TestRequirements = {
	workflow: {
		'Test_workflow_webhook_with_pin_data.json': 'Test',
	},
};

const pinnedWebhookRequirements: TestRequirements = {
	workflow: {
		'Pinned_webhook_node.json': 'Test',
	},
};

test.describe(
	'Data pinning',
	{
		annotation: [{ type: 'owner', description: 'Knowledge' }],
	},
	() => {
		test.describe('Pin data operations', () => {
			test.beforeEach(async ({ n8n }) => {
				await n8n.start.fromBlankCanvas();
			});

			test('should be able to pin and unpin node output', async ({ n8n }) => {
				await n8n.canvas.addNode(NODES.SCHEDULE_TRIGGER);

				await n8n.ndv.execute();
				await expect(n8n.ndv.outputPanel.getTbodyCell(0, 0)).not.toBeEmpty();
				const prevValue = await n8n.ndv.outputPanel.getTbodyCell(0, 0).textContent();

				await n8n.ndv.togglePinData();
				await n8n.ndv.close();

				// Execute workflow and verify pinned data persists
				await n8n.workflowComposer.executeWorkflowAndWaitForNotification('Successful');
				await n8n.canvas.openNode(NODES.SCHEDULE_TRIGGER);

				await expect(n8n.ndv.outputPanel.getTbodyCell(0, 0)).toHaveText(prevValue ?? '');

				await test.step('should update the pinned indicator when pinning and unpinning after an execution', async () => {
					await n8n.ndv.close();
					await expect(
						n8n.canvas.getNodePinnedStatusIndicator(NODES.SCHEDULE_TRIGGER),
					).toBeVisible();

					await n8n.canvas.openNode(NODES.SCHEDULE_TRIGGER);
					await n8n.ndv.togglePinData();
					await n8n.ndv.close();

					await expect(
						n8n.canvas.getNodePinnedStatusIndicator(NODES.SCHEDULE_TRIGGER),
					).toBeHidden();
				});
			});

			test('should show the pinned indicator after running the workflow @engine:v2', async ({
				n8n,
			}) => {
				await n8n.canvas.addNode(NODES.SCHEDULE_TRIGGER);

				await n8n.ndv.execute();
				await expect(n8n.ndv.outputPanel.get()).toBeVisible();

				await n8n.ndv.togglePinData();
				await n8n.ndv.close();

				await n8n.workflowComposer.executeWorkflowAndWaitForNotification('Successful');

				await expect(n8n.canvas.getNodePinnedStatusIndicator(NODES.SCHEDULE_TRIGGER)).toBeVisible();
				await expect(n8n.canvas.getNodeSuccessStatusIndicator(NODES.SCHEDULE_TRIGGER)).toBeHidden();
			});

			test('should be able to set custom pinned data', async ({ n8n }) => {
				await n8n.canvas.addNode(NODES.SCHEDULE_TRIGGER);

				await expect(n8n.ndv.getEditPinnedDataButton()).toBeVisible();
				await expect(n8n.ndv.outputPanel.getPinDataButton()).toBeHidden();

				await n8n.ndv.setPinnedData([{ test: 1 }]);

				await expect(n8n.ndv.outputPanel.getTableRows()).toHaveCount(2);
				await expect(n8n.ndv.outputPanel.getTableHeaders()).toHaveCount(2);
				await expect(n8n.ndv.outputPanel.getTableHeaders().first()).toContainText('test');
				await expect(n8n.ndv.outputPanel.getTbodyCell(0, 0)).toContainText('1');

				await n8n.ndv.close();
				await n8n.canvas.openNode(NODES.SCHEDULE_TRIGGER);

				await expect(n8n.ndv.outputPanel.getTableHeaders().first()).toContainText('test');
				await expect(n8n.ndv.outputPanel.getTbodyCell(0, 0)).toContainText('1');
			});

			test('should display pin data edit button for Webhook node', async ({ n8n }) => {
				await n8n.canvas.addNode(NODES.WEBHOOK);

				await expect(n8n.ndv.getEditOutputButton()).toBeVisible();
			});
		});

		test.describe('Advanced pinning scenarios', () => {
			test('should be able to reference paired items in node before pinned data', async ({
				n8n,
			}) => {
				await n8n.start.fromImportedWorkflow('pinned-nodes-before-edit-fields.json');
				await n8n.canvas.openNode('Edit Fields');

				await n8n.ndv.execute();

				await expect(n8n.ndv.getNodeParameters()).toBeVisible();

				await expect(n8n.ndv.getAssignmentCollectionAdd('assignments')).toBeVisible();
				await n8n.ndv.getAssignmentCollectionAdd('assignments').click();
				await n8n.ndv.clickAssignmentExpressionToggle('assignments');

				const expressionInput = n8n.ndv.getInlineExpressionEditorInput();
				await expressionInput.click();
				await n8n.ndv.clearExpressionEditor();
				await n8n.ndv.typeInExpressionEditor(`{{ $('${NODES.HTTP_REQUEST}').item`);

				const hint = n8n.ndv.getParameterInputHint();
				await expect(hint).toContainText('"http": 123');
				await expect(hint).toContainText('pairedItem');
			});

			// Engine v2 cannot plan a test webhook run of a workflow with two triggers yet (CET-1273).
			test('should use pin data in manual webhook executions @engine:v2-pending', async ({
				n8n,
				setupRequirements,
			}) => {
				await setupRequirements(webhookTestRequirements);
				await n8n.canvas.openNode(NODES.WEBHOOK);
				const path = await n8n.ndv.getParameterInputField('path').inputValue();
				await n8n.ndv.close();
				await n8n.canvas.clickExecuteWorkflowButton();
				await expect(n8n.canvas.getExecuteWorkflowButton()).toHaveText('Waiting for trigger event');
				await expect(n8n.canvas.getExecuteWorkflowButton()).toHaveAccessibleName(
					'Execute workflow from Webhook',
				);

				const response = await n8n.ndv.makeWebhookRequest(`/webhook-test/${path}`);
				expect(response.status()).toBe(200);

				await n8n.canvas.openNode(NODES.END);

				await expect(n8n.ndv.outputPanel.getTableRow(1)).toBeVisible();
				await expect(n8n.ndv.outputPanel.getTableRow(1)).toContainText('pin-overwritten');
			});

			test('should not show pinned data tooltip', async ({ n8n, setupRequirements }) => {
				await setupRequirements(pinnedWebhookRequirements);
				await n8n.canvas.clickExecuteWorkflowButton();

				await n8n.canvas.getCanvasNodes().first().click();

				const poppers = n8n.ndv.getVisiblePoppers();
				await expect(poppers).toHaveCount(0);
			});
		});
	},
);
