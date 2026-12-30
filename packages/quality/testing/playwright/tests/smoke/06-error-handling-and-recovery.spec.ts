import { nanoid } from 'nanoid';

import { expect, test } from './fixtures';
import { extractNodeJsonItems } from './smoke-client';
import {
	buildErrorRecoveryBranchWorkflow,
	buildIntentionalFailureWorkflow,
} from './smoke-workflows';

test.describe(
	'Smoke: Failure handling and recovery',
	{
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	() => {
		test('records intentional failure in execution history and succeeds after fixing the failing node', async ({
			n8n,
			smokeClient,
			smokeUi,
			smokeCleanup,
		}) => {
			const token = nanoid(8);
			const errorMessage = `Smoke intentional failure ${token}`;
			const workflow = await smokeClient.createWorkflow(
				buildIntentionalFailureWorkflow({ token, errorMessage }),
			);
			smokeCleanup.trackWorkflow(workflow.id);

			await n8n.start.fromExistingWorkflow(workflow.id);

			// Trigger intentional failure from the editor UI
			await smokeUi.executeWorkflowOnCanvas(n8n);
			const failedExecution = await smokeClient.waitForExecution(workflow.id, {
				mode: 'manual',
				expectedStatus: 'error',
			});
			expect(failedExecution.errorMessage).toContain(errorMessage);

			// Verify failed execution appears in Executions history
			await n8n.canvas.clickExecutionsTab();
			await expect(n8n.executions.getFailedExecutionItems().first()).toBeVisible({
				timeout: 20_000,
			});

			// Recover by disabling the failing node on the canvas and re-running
			await n8n.canvas.clickEditorTab();
			await n8n.canvas.waitForCanvasReady();
			await n8n.notifications.quickCloseAll();

			const savePromise = n8n.canvas.waitForSaveWorkflowCompleted({ timeout: 15_000 });
			await n8n.canvas.toggleNodeEnabled('Intentional Failure');
			await expect(n8n.canvas.disabledNodes()).toHaveCount(1);
			await savePromise;

			await smokeUi.executeWorkflowOnCanvas(n8n);
			const recoveredExecution = await smokeClient.waitForExecution(workflow.id, {
				mode: 'manual',
				expectedStatus: 'success',
				excludeIds: new Set([failedExecution.id]),
			});
			expect(recoveredExecution.status).toBe('success');

			await n8n.canvas.clickExecutionsTab();
			await expect(n8n.executions.getSuccessfulExecutionItems().first()).toBeVisible({
				timeout: 20_000,
			});
			await expect(n8n.executions.getFailedExecutionItems().first()).toBeVisible({
				timeout: 20_000,
			});
		});

		test('routes node failure through continueErrorOutput recovery branch', async ({
			n8n,
			smokeClient,
			smokeUi,
			smokeCleanup,
		}) => {
			const token = nanoid(8);
			const errorMessage = `Smoke recoverable error ${token}`;
			const workflow = await smokeClient.createWorkflow(
				buildErrorRecoveryBranchWorkflow({ token, errorMessage }),
			);
			smokeCleanup.trackWorkflow(workflow.id);

			await n8n.start.fromExistingWorkflow(workflow.id);
			await smokeUi.executeWorkflowOnCanvas(n8n);
			await expect(n8n.canvas.getNodeSuccessStatusIndicator('Error Recovery')).toBeVisible({
				timeout: 30_000,
			});

			await n8n.canvas.openNode('Error Recovery');
			const output = n8n.ndv.getOutputDataContainer();
			await expect(output).toContainText(token);
			await expect(output).toContainText(errorMessage);
			await n8n.ndv.close();

			const execution = await smokeClient.waitForExecution(workflow.id, {
				mode: 'manual',
				expectedStatus: 'success',
			});
			const items = extractNodeJsonItems(execution.runData, 'Error Recovery');
			expect(items).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						recovered: true,
						token,
						capturedError: expect.stringContaining(errorMessage),
					}),
				]),
			);
		});
	},
);
