import { test, expect, instanceAiTestConfig } from './fixtures';
import {
	getSuccessfulExecutionCountForWorkflow,
	seededExecutionWorkflow,
} from './workflow-execution-helpers';

test.use(instanceAiTestConfig);

const RUN_BUTTON_WORKFLOW_ID = 'ExecRunButton001';
const FULL_EXECUTION_WORKFLOW_ID = 'ExecFullRun00002';

test.describe(
	'Instance AI workflow execution',
	{
		annotation: [{ type: 'owner', description: 'instanceAI' }],
	},
	() => {
		test.describe.configure({ timeout: 180_000 });

		test('should show run workflow button in preview', async ({ n8n }) => {
			const workflowName = 'Run Button Visibility Workflow';
			await n8n.api.workflows.createWorkflow(
				seededExecutionWorkflow(RUN_BUTTON_WORKFLOW_ID, workflowName, 'run button visibility test'),
			);

			await n8n.navigate.toInstanceAi();

			await n8n.instanceAi.sendMessage(
				`Edit the existing workflow named "${workflowName}". Change the Set node named "run button visibility test" so the "status" field value is exactly "ready". Do not create a new workflow. Save it only; do not run it after editing.`,
			);

			await n8n.instanceAi.waitForPreviewCanvasNode('run button visibility test');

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
			const workflowName = 'Full Execution Workflow';
			const workflow = await n8n.api.workflows.createWorkflow(
				seededExecutionWorkflow(FULL_EXECUTION_WORKFLOW_ID, workflowName, 'full execution test'),
			);

			await n8n.navigate.toInstanceAi();

			await n8n.instanceAi.sendMessage(
				`Edit the existing workflow named "${workflowName}". Change the Set node named "full execution test" so the "status" field value is exactly "ready". Do not create a new workflow. Save it only; do not run it after editing.`,
			);

			await n8n.instanceAi.waitForPreviewCanvasNode('full execution test');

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
				n8n.instanceAi.getPreviewNodeSuccessIndicator('full execution test'),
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
				const workflowName = 'Run Button Visibility Workflow';
				const setNodeName = 'run button visibility test';
				await n8n.api.workflows.createWorkflow(
					seededExecutionWorkflow(RUN_BUTTON_WORKFLOW_ID, workflowName, setNodeName),
				);

				await n8n.navigate.toInstanceAi();

				await n8n.instanceAi.sendMessage(
					`Edit the existing workflow named "${workflowName}". Change the Set node named "${setNodeName}" so the "status" field value is exactly "ready". Do not create a new workflow. Save it only; do not run it after editing.`,
				);

				await n8n.instanceAi.waitForPreviewCanvasNode(setNodeName);

				// The node streams onto the canvas while the AI is still building; wait
				// for the run button to enable (build finished) before using the toolbar.
				await expect
					.poll(
						async () =>
							await n8n.instanceAi
								.getPreviewRunWorkflowButton()
								.isEnabled()
								.catch(() => false),
						{ intervals: [500, 1_000, 2_000], timeout: 10_000 },
					)
					.toBe(true);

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
