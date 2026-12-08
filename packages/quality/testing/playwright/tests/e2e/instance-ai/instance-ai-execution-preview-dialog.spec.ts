import { nanoid } from 'nanoid';

import { test, expect, instanceAiTestConfig, SKIP_PROXY_SETUP_ANNOTATION } from './fixtures';
import { seededExecutionWorkflow } from './workflow-execution-helpers';

test.use(instanceAiTestConfig);

test.describe(
	'Instance AI execution preview dialog',
	{
		annotation: [{ type: 'owner', description: 'instanceAI' }],
	},
	() => {
		test(
			'node details view opened from the dialog is on top and accepts input',
			// The workflow deep link opens the artifact without a model call.
			{ annotation: [{ type: SKIP_PROXY_SETUP_ANNOTATION }] },
			async ({ n8n, api }) => {
				const setNodeName = 'preview set';
				const workflow = await api.workflows.createWorkflow(
					seededExecutionWorkflow(`Execution preview ${nanoid()}`, setNodeName),
				);

				await n8n.navigate.toInstanceAi();
				await n8n.page.goto(`/assistant/new?workflowId=${workflow.id}`);
				await n8n.instanceAi.waitForPreviewCanvasNode(setNodeName, 30_000);

				await n8n.instanceAi.runPreviewWorkflow();
				await expect(n8n.instanceAi.getPreviewNodeSuccessIndicator(setNodeName)).toBeVisible({
					timeout: 30_000,
				});

				// The executions menu shows once it loads a workflow with executions.
				await n8n.page.reload();
				await n8n.instanceAi.waitForPreviewCanvasNode(setNodeName, 30_000);
				await n8n.instanceAi.getExecutionsMenuButton().click();
				await n8n.instanceAi.getExecutionsMenuItems().first().click();

				const { executionPreviewDialog } = n8n.instanceAi;
				const dialog = executionPreviewDialog.container;
				await expect(dialog).toBeVisible();
				const dialogNode = executionPreviewDialog.getNodeByName(setNodeName);
				await expect(dialogNode).toBeVisible();

				await dialogNode.dblclick();

				// A click fails when another element covers the target, so these clicks
				// prove that the node details view is above the dialog.
				await expect(n8n.ndv.container).toBeVisible();
				const output = n8n.ndv.outputPanel;
				await expect(output.getDataContainer()).toContainText('seeded');
				await output.getSearchContainer().click();
				await n8n.page.keyboard.type('seeded');
				await expect(output.getSearchInput()).toHaveValue('seeded');

				// Escape closes the node details view and keeps the dialog open. Escape
				// in the search field only leaves the field, so move the focus out first.
				await output.getDataContainer().click();
				await n8n.page.keyboard.press('Escape');
				await expect(n8n.ndv.container).toBeHidden();
				await expect(dialog).toBeVisible();
				// Focus returns to the dialog, so keyboard use continues there.
				await expect
					.poll(async () => await dialog.evaluate((el) => el.contains(document.activeElement)))
					.toBe(true);
			},
		);
	},
);
