import { nanoid } from 'nanoid';

import { expect, test } from './fixtures';
import { extractNodeJsonItems } from './smoke-client';
import { buildScheduledWorkflow } from './smoke-workflows';

test.describe(
	'Smoke: Scheduled workflow',
	{
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	() => {
		test('runs a short-interval Schedule Trigger workflow and records execution history', async ({
			n8n,
			smokeClient,
			smokeUi,
			smokeCleanup,
		}) => {
			const token = nanoid(8);
			const workflow = await smokeClient.createWorkflow(buildScheduledWorkflow(token));
			smokeCleanup.trackWorkflow(workflow.id);

			await n8n.start.fromExistingWorkflow(workflow.id);
			await smokeUi.publishWorkflowInEditor(n8n);

			// Wait for the 2-second Schedule Trigger to fire and complete an execution
			const execution = await smokeClient.waitForExecution(workflow.id, {
				mode: 'trigger',
				expectedStatus: 'success',
				timeoutMs: 30_000,
			});

			// Deactivate immediately so the short schedule stops firing
			await smokeUi.unpublishWorkflowInEditor(n8n);

			const items = extractNodeJsonItems(execution.runData, 'Mark Scheduled Run');
			expect(items).toEqual(
				expect.arrayContaining([expect.objectContaining({ source: 'schedule', token })]),
			);

			// Verify scheduled execution is visible in the browser Executions tab
			await n8n.canvas.clickExecutionsTab();
			await expect(n8n.executions.getSuccessfulExecutionItems().first()).toBeVisible({
				timeout: 20_000,
			});
		});
	},
);
