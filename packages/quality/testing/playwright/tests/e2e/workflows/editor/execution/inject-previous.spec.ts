import { EDIT_FIELDS_SET_NODE_NAME } from '../../../../../config/constants';
import { test, expect } from '../../../../../fixtures/base';

test.describe(
	'Inject previous execution',
	{
		annotation: [{ type: 'owner', description: 'Core Execution' }],
	},
	() => {
		test('can map keys and pin data from previous execution @engine:v2', async ({ n8n }) => {
			const { workflowId } = await n8n.api.workflows.importWorkflowFromFile(
				'NDV-debug-generate-data.json',
			);
			const { executionId } = await n8n.api.workflows.runManually(
				workflowId,
				'When clicking "Execute workflow"',
			);
			const execution = await n8n.api.workflows.waitForExecutionById(executionId);
			expect(execution.status).toBe('success');

			await n8n.start.fromExistingWorkflow(workflowId);

			await test.step('can pin data from previous execution', async () => {
				await n8n.canvas.openNode('DebugHelper');

				await n8n.ndv.getEditPinnedDataButton().click();
				const editor = n8n.ndv.outputPanel.getContentEditableEditor();
				await expect(editor).toContainText('"password":');
				await expect(editor).toContainText('"uid":');

				await n8n.ndv.cancelPinnedDataEdit();
				await n8n.ndv.close();
				await expect(n8n.canvas.getNodePinnedStatusIndicator('DebugHelper')).toBeHidden();
			});

			await test.step('can map keys from previous execution', async () => {
				await n8n.canvas.clickNodePlusEndpoint('DebugHelper');
				await expect(n8n.canvas.nodeCreatorSearchBar()).toBeVisible();
				await n8n.canvas.fillNodeCreatorSearchBar(EDIT_FIELDS_SET_NODE_NAME);
				await n8n.canvas.clickNodeCreatorItemName(EDIT_FIELDS_SET_NODE_NAME);

				await expect(n8n.ndv.getInputPanel()).toContainText(
					'The fields below come from the last successful execution.',
				);
				await expect(n8n.ndv.inputPanel.getSchemaItemText('id')).toBeVisible();
				await expect(n8n.ndv.inputPanel.getSchemaItemText('firstName')).toBeVisible();
			});

			await n8n.api.workflows.assertLatestExecutionRoutedToEngine(workflowId);
		});
	},
);
