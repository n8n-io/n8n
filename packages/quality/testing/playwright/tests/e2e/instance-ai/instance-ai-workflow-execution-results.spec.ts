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
	'Instance AI workflow execution results',
	{
		annotation: [{ type: 'owner', description: 'instanceAI' }, EXECUTION_RECORDING_ANNOTATION],
	},
	() => {
		test.describe.configure({ timeout: 180_000 });

		test('should show execution results in NDV output panel when opening node after execution', async ({
			n8n,
		}) => {
			test.setTimeout(180_000);
			const workflow = await n8n.api.workflows.createWorkflow(seededExecutionWorkflow());

			await n8n.navigate.toInstanceAi();

			await n8n.instanceAi.sendMessage(EXECUTION_EDIT_PROMPT);

			await n8n.instanceAi.waitForPreviewCanvasNode(EXECUTION_SET_NODE_NAME);

			const executionCountBeforeRun = await getSuccessfulExecutionCountForWorkflow(
				n8n.api.workflows,
				workflow.id,
			);

			// Execute the workflow
			await n8n.instanceAi.runPreviewWorkflow();

			// Wait for execution to complete
			await expect
				.poll(
					async () => await getSuccessfulExecutionCountForWorkflow(n8n.api.workflows, workflow.id),
					{ intervals: [1_000, 2_000, 5_000], timeout: 120_000 },
				)
				.toBeGreaterThan(executionCountBeforeRun);
			await expect(
				n8n.instanceAi.getPreviewNodeSuccessIndicator(EXECUTION_SET_NODE_NAME),
			).toBeVisible({
				timeout: 30_000,
			});

			// Double-click the Set node to open NDV
			await n8n.instanceAi.openPreviewNodeByName(EXECUTION_SET_NODE_NAME);

			// The NDV output panel should be visible with execution data
			await expect(n8n.instanceAi.getPreviewNdvOutputPanel()).toBeVisible({
				timeout: 10_000,
			});
		});

		test('should allow re-running workflow after initial execution', async ({ n8n }) => {
			const workflow = await n8n.api.workflows.createWorkflow(seededExecutionWorkflow());

			await n8n.navigate.toInstanceAi();

			await n8n.instanceAi.sendMessage(EXECUTION_EDIT_PROMPT);

			await n8n.instanceAi.waitForPreviewCanvasNode(EXECUTION_SET_NODE_NAME);

			const executionCountBeforeFirstRun = await getSuccessfulExecutionCountForWorkflow(
				n8n.api.workflows,
				workflow.id,
			);

			// First execution
			await n8n.instanceAi.runPreviewWorkflow();
			await expect(
				n8n.instanceAi.getPreviewNodeSuccessIndicator(EXECUTION_SET_NODE_NAME),
			).toBeVisible({
				timeout: 30_000,
			});

			let executionCountAfterFirstRun = executionCountBeforeFirstRun;
			await expect
				.poll(
					async () => {
						executionCountAfterFirstRun = await getSuccessfulExecutionCountForWorkflow(
							n8n.api.workflows,
							workflow.id,
						);
						return executionCountAfterFirstRun;
					},
					{ intervals: [1_000, 2_000, 5_000], timeout: 120_000 },
				)
				.toBeGreaterThan(executionCountBeforeFirstRun);

			// Run workflow button should still be visible for re-execution
			await expect(n8n.instanceAi.getPreviewRunWorkflowButton()).toBeVisible({
				timeout: 10_000,
			});

			await n8n.instanceAi.runPreviewWorkflow();
			await expect
				.poll(
					async () => await getSuccessfulExecutionCountForWorkflow(n8n.api.workflows, workflow.id),
					{ intervals: [1_000, 2_000, 5_000], timeout: 120_000 },
				)
				.toBeGreaterThan(executionCountAfterFirstRun);
			await expect(
				n8n.instanceAi.getPreviewNodeSuccessIndicator(EXECUTION_SET_NODE_NAME),
			).toBeVisible({
				timeout: 10_000,
			});
		});
	},
);
