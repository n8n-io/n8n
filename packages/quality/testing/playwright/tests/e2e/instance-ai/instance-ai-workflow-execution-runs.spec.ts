import { test, expect, instanceAiTestConfig } from './fixtures';
import {
	EXECUTION_EDIT_PROMPT,
	EXECUTION_RECORDING_ANNOTATION,
	EXECUTION_SET_NODE_NAME,
	getSuccessfulExecutionCountForWorkflow,
	seededExecutionWorkflow,
} from './workflow-execution-helpers';

test.use(instanceAiTestConfig);

test.describe(
	'Instance AI workflow execution',
	{
		annotation: [{ type: 'owner', description: 'instanceAI' }, EXECUTION_RECORDING_ANNOTATION],
	},
	() => {
		test.describe.configure({ timeout: 180_000 });

		test('should show run workflow button in preview', async ({ n8n }) => {
			await n8n.api.workflows.createWorkflow(seededExecutionWorkflow());

			await n8n.navigate.toInstanceAi();

			await n8n.instanceAi.sendMessage(EXECUTION_EDIT_PROMPT);

			await n8n.instanceAi.waitForPreviewCanvasNode(EXECUTION_SET_NODE_NAME);

			// The preview canvas is locked (read-only, run button hidden) while the
			// agent is working, so wait for the run to finish before asserting.
			await n8n.instanceAi.waitForRunComplete(120_000);

			// The run workflow button should be visible inside the preview iframe
			await expect(n8n.instanceAi.getPreviewRunWorkflowButton()).toBeVisible({
				timeout: 10_000,
			});
		});

		test('should execute workflow from run button and show success indicators', async ({ n8n }) => {
			test.setTimeout(180_000);
			const workflow = await n8n.api.workflows.createWorkflow(seededExecutionWorkflow());

			await n8n.navigate.toInstanceAi();

			await n8n.instanceAi.sendMessage(EXECUTION_EDIT_PROMPT);

			await n8n.instanceAi.waitForPreviewCanvasNode(EXECUTION_SET_NODE_NAME);

			const executionCountBeforeRun = await getSuccessfulExecutionCountForWorkflow(
				n8n.api.workflows,
				workflow.id,
			);

			// Click the run workflow button
			await n8n.instanceAi.runPreviewWorkflow();

			await expect
				.poll(
					async () => await getSuccessfulExecutionCountForWorkflow(n8n.api.workflows, workflow.id),
					{ intervals: [1_000, 2_000, 5_000], timeout: 120_000 },
				)
				.toBeGreaterThan(executionCountBeforeRun);
			await expect(
				n8n.instanceAi.getPreviewNodeSuccessIndicator(EXECUTION_SET_NODE_NAME),
			).toBeVisible({ timeout: 30_000 });
		});

		test(
			'should execute individual node from node toolbar',
			{
				annotation: [
					{
						type: 'expectation-slug',
						description: 'should-show-run-workflow-button-in-preview',
					},
				],
			},
			async ({ n8n }) => {
				const setNodeName = EXECUTION_SET_NODE_NAME;
				await n8n.api.workflows.createWorkflow(seededExecutionWorkflow());

				await n8n.navigate.toInstanceAi();

				await n8n.instanceAi.sendMessage(EXECUTION_EDIT_PROMPT);

				await n8n.instanceAi.waitForPreviewCanvasNode(setNodeName);

				// The node streams onto the canvas while the AI is still building, and the
				// canvas is locked until the run finishes.
				await n8n.instanceAi.waitForRunComplete(120_000);
				await expect(n8n.instanceAi.getPreviewRunWorkflowButton()).toBeEnabled({
					timeout: 10_000,
				});

				// Hover the node and click the execute step button on its toolbar
				await n8n.instanceAi.executePreviewNodeByName(setNodeName);

				// The node should show a success indicator after execution
				await expect(n8n.instanceAi.getPreviewNodeSuccessIndicator(setNodeName)).toBeVisible({
					timeout: 30_000,
				});
			},
		);
	},
);
