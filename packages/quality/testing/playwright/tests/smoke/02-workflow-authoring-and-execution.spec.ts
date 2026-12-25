import { nanoid } from 'nanoid';

import { expect, test } from './fixtures';
import { extractNodeJsonItems } from './smoke-client';
import { buildBranchMergeExpressionWorkflow } from './smoke-workflows';
import { MANUAL_TRIGGER_NODE_NAME } from '../../config/constants';

test.describe(
	'Smoke: Workflow authoring, manual execution, and execution history',
	{
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	() => {
		test('creates and saves a new workflow in the editor UI', async ({ n8n, smokeCleanup }) => {
			const workflowName = `Smoke Authoring (${nanoid(8)})`;

			await n8n.start.fromBlankCanvas();
			await n8n.canvas.addNode(MANUAL_TRIGGER_NODE_NAME);
			await n8n.canvas.saveNewWorkflow(workflowName);

			await expect(n8n.page).toHaveURL(/\/workflow\/(?!new)[^/]+$/);
			const workflowId = n8n.canvas.getWorkflowIdFromUrl();
			smokeCleanup.trackWorkflow(workflowId);

			await n8n.canvasComposer.reloadAndWaitForCanvas();
			await expect(n8n.canvas.getWorkflowName()).toHaveAttribute('title', workflowName);
			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(1);
		});

		test('runs expressions, previous node data, multiple items, branching, and merge then inspects output and history', async ({
			n8n,
			smokeClient,
			smokeUi,
			smokeCleanup,
		}) => {
			const token = nanoid(8);
			const workflow = await smokeClient.createWorkflow(buildBranchMergeExpressionWorkflow(token));
			smokeCleanup.trackWorkflow(workflow.id);

			await n8n.start.fromExistingWorkflow(workflow.id);
			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(7);

			await smokeUi.executeWorkflowOnCanvas(n8n);
			await expect(n8n.canvas.getNodeSuccessStatusIndicator('Combine Branches')).toBeVisible({
				timeout: 30_000,
			});

			// Inspect merged multi-item output in the Node Details View
			await n8n.canvas.openNode('Combine Branches');
			await expect(n8n.ndv.outputPanel.getItemsCount()).toContainText('3 items');
			const outputPanel = n8n.ndv.getOutputDataContainer();
			await expect(outputPanel).toContainText(`alpha:high:ALPHA:${token}`);
			await expect(outputPanel).toContainText(`gamma:high:GAMMA:${token}`);
			await expect(outputPanel).toContainText(`beta:low:BETA:${token}`);
			await n8n.ndv.close();

			// Inspect execution history tab in the browser
			await n8n.canvas.clickExecutionsTab();
			await expect(n8n.executions.getSuccessfulExecutionItems().first()).toBeVisible({
				timeout: 20_000,
			});
			await n8n.executions.clickLastExecutionItem();
			await expect(n8n.executions.getPreview()).toBeVisible({ timeout: 20_000 });

			// Confirm persisted execution runData matches expected summaries
			const execution = await smokeClient.waitForExecution(workflow.id, {
				mode: 'manual',
				expectedStatus: 'success',
			});
			const summaries = extractNodeJsonItems(execution.runData, 'Combine Branches').map(
				(item) => item.summary,
			);
			expect(summaries).toHaveLength(3);
			expect(summaries).toEqual(
				expect.arrayContaining([
					`alpha:high:ALPHA:${token}`,
					`gamma:high:GAMMA:${token}`,
					`beta:low:BETA:${token}`,
				]),
			);
		});
	},
);
