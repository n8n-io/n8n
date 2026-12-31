import { nanoid } from 'nanoid';

import { test, expect, instanceAiTestConfig, SKIP_PROXY_SETUP_ANNOTATION } from './fixtures';
import { EXECUTION_SET_NODE_NAME, seededExecutionWorkflow } from './workflow-execution-helpers';

test.use(instanceAiTestConfig);

function previewWorkflow(name: string) {
	const { id: _, ...workflow } = seededExecutionWorkflow();
	return { ...workflow, name: `${name} ${nanoid()}` };
}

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
				const workflow = await api.workflows.createWorkflow(previewWorkflow('Execution preview'));

				await n8n.navigate.toInstanceAi();
				await n8n.page.goto(`/assistant/new?workflowId=${workflow.id}`);
				await n8n.instanceAi.waitForPreviewCanvasNode(EXECUTION_SET_NODE_NAME, 30_000);

				await n8n.instanceAi.runPreviewWorkflow();
				await expect(
					n8n.instanceAi.getPreviewNodeSuccessIndicator(EXECUTION_SET_NODE_NAME),
				).toBeVisible({ timeout: 30_000 });

				// The executions menu shows once it loads a workflow with executions.
				await n8n.page.reload();
				await n8n.instanceAi.waitForPreviewCanvasNode(EXECUTION_SET_NODE_NAME, 30_000);
				await n8n.instanceAi.getExecutionsMenuButton().click();
				await n8n.instanceAi.getExecutionsMenuItems().first().click();

				const { executionPreviewDialog } = n8n.instanceAi;
				const dialog = executionPreviewDialog.container;
				await expect(dialog).toBeVisible();
				const dialogNode = executionPreviewDialog.getNodeByName(EXECUTION_SET_NODE_NAME);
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

				// The first Escape only clears the search, after the search applies.
				await expect(output.getHighlightMarks().first()).toBeVisible();
				await n8n.page.keyboard.press('Escape');
				await expect(output.getSearchInput()).toHaveValue('');

				// The next Escape closes the node details view and keeps the dialog open.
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

		test(
			'canvas shortcuts in the dialog do not change the canvas behind it',
			{ annotation: [{ type: SKIP_PROXY_SETUP_ANNOTATION }] },
			async ({ n8n, api }) => {
				const workflow = await api.workflows.createWorkflow(
					previewWorkflow('Execution preview shortcuts'),
				);

				await n8n.navigate.toInstanceAi();
				await n8n.page.goto(`/assistant/new?workflowId=${workflow.id}`);
				await n8n.instanceAi.waitForPreviewCanvasNode(EXECUTION_SET_NODE_NAME, 30_000);

				await n8n.instanceAi.runPreviewWorkflow();
				await expect(
					n8n.instanceAi.getPreviewNodeSuccessIndicator(EXECUTION_SET_NODE_NAME),
				).toBeVisible({ timeout: 30_000 });

				await n8n.page.reload();
				await n8n.instanceAi.waitForPreviewCanvasNode(EXECUTION_SET_NODE_NAME, 30_000);
				const canvasNodesBehind = n8n.instanceAi.getPreviewCanvasNodes();
				const nodeCountBefore = await canvasNodesBehind.count();
				expect(nodeCountBefore).toBeGreaterThan(0);
				const stickiesBehind = n8n.instanceAi.getPreviewCanvasStickies();
				const stickyCountBefore = await stickiesBehind.count();

				await n8n.instanceAi.getExecutionsMenuButton().click();
				await n8n.instanceAi.getExecutionsMenuItems().first().click();

				const { executionPreviewDialog } = n8n.instanceAi;
				const dialog = executionPreviewDialog.container;
				await expect(dialog).toBeVisible();
				await executionPreviewDialog.getNodeByName(EXECUTION_SET_NODE_NAME).dblclick();
				await expect(n8n.ndv.container).toBeVisible();
				await n8n.ndv.outputPanel.getDataContainer().click();

				await n8n.page.keyboard.press('ControlOrMeta+a');
				await n8n.page.keyboard.press('Backspace');
				await n8n.page.keyboard.press('Shift+s');
				await n8n.page.keyboard.press('n');

				await expect(n8n.canvas.nodeCreator.getRoot()).toBeHidden();

				await n8n.page.keyboard.press('Escape');
				await expect(n8n.ndv.container).toBeHidden();
				await n8n.page.keyboard.press('Escape');
				await expect(dialog).toBeHidden();

				await expect(canvasNodesBehind).toHaveCount(nodeCountBefore);
				await expect(stickiesBehind).toHaveCount(stickyCountBefore);
			},
		);
	},
);
