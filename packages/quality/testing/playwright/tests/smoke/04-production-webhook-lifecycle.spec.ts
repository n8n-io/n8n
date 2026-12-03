import { nanoid } from 'nanoid';

import { expect, test } from './fixtures';
import { buildProductionWebhookWorkflow } from './smoke-workflows';

test.describe(
	'Smoke: Production webhook lifecycle',
	{
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	() => {
		test('activates workflow, receives and processes production webhook, then deactivates cleanly', async ({
			n8n,
			smokeClient,
			smokeUi,
			smokeCleanup,
		}) => {
			const token = nanoid(8);
			const webhookPath = `smoke-webhook-${nanoid(8).toLowerCase()}`;
			const workflow = await smokeClient.createWorkflow(
				buildProductionWebhookWorkflow({ token, webhookPath }),
			);
			smokeCleanup.trackWorkflow(workflow.id);

			// Inactive webhook must not respond
			const inactiveStatus = await smokeClient.waitForWebhookNotFound(webhookPath, {
				method: 'POST',
				timeoutMs: 5_000,
			});
			expect(inactiveStatus).toBe(404);

			// Publish workflow through the browser editor UI
			await n8n.start.fromExistingWorkflow(workflow.id);
			await smokeUi.publishWorkflowInEditor(n8n);

			// Trigger production webhook while active
			const activeCall = await smokeClient.triggerWebhook(webhookPath, {
				method: 'POST',
				data: { message: 'hello-smoke', token },
			});
			expect(
				activeCall.response.ok(),
				`Active production webhook failed (${activeCall.response.status()}): ${activeCall.text.slice(0, 300)}`,
			).toBe(true);
			expect(activeCall.body).toMatchObject({
				received: 'processed:hello-smoke',
				echoToken: token,
			});

			// Verify webhook execution appears in browser Executions tab
			await n8n.canvas.clickExecutionsTab();
			await expect(n8n.executions.getSuccessfulExecutionItems().first()).toBeVisible({
				timeout: 20_000,
			});
			await n8n.canvas.clickEditorTab();
			await n8n.canvas.waitForCanvasReady();

			// Unpublish / deactivate workflow through the browser UI
			await smokeUi.unpublishWorkflowInEditor(n8n);

			// Verify production webhook stops responding after deactivation
			const afterDeactivateStatus = await smokeClient.waitForWebhookNotFound(webhookPath, {
				method: 'POST',
				timeoutMs: 10_000,
			});
			expect(afterDeactivateStatus).toBe(404);
		});
	},
);
