import { nanoid } from 'nanoid';

import { expect, test } from './fixtures';
import { buildAuthenticatedHttpRequestWorkflow } from './smoke-workflows';

test.describe(
	'Smoke: Credentials management and external HTTP integration',
	{
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	() => {
		test('creates a Header Auth credential in UI and executes an authenticated HTTP Request workflow', async ({
			n8n,
			smokeClient,
			smokeUi,
			smokeCleanup,
		}) => {
			const token = nanoid(8);
			const headerName = 'x-smoke-auth';
			const secretValue = `smoke-secret-${nanoid(10)}`;
			const credentialName = `Smoke Header Auth (${token})`;

			// Create credential through the real Credentials UI
			await n8n.credentialsComposer.createFromList(
				'Header Auth',
				{ name: headerName, value: secretValue },
				{ name: credentialName },
			);
			const createdCredential = await smokeClient.findCredentialByName(credentialName);
			smokeCleanup.trackCredential(createdCredential.id);

			await expect(n8n.credentials.cards.getCredential(credentialName)).toBeVisible({
				timeout: 15_000,
			});

			// Prepare controlled endpoint (SMOKE_EXTERNAL_URL or local echo webhook)
			const target = await smokeUi.prepareHttpIntegrationTarget({
				token,
				headerName,
				secretValue,
				cleanup: smokeCleanup,
			});

			const clientWorkflow = await smokeClient.createWorkflow(
				buildAuthenticatedHttpRequestWorkflow({
					token,
					targetUrl: target.targetUrl,
					credentialId: createdCredential.id,
					credentialName: createdCredential.name,
				}),
			);
			smokeCleanup.trackWorkflow(clientWorkflow.id);

			// Execute the authenticated HTTP Request from the browser editor
			await n8n.start.fromExistingWorkflow(clientWorkflow.id);
			await smokeUi.executeWorkflowOnCanvas(n8n);
			await expect(n8n.canvas.getNodeSuccessStatusIndicator('HTTP Request')).toBeVisible({
				timeout: 30_000,
			});

			const execution = await smokeClient.waitForExecution(clientWorkflow.id, {
				mode: 'manual',
				expectedStatus: 'success',
			});

			await smokeUi.verifyHttpIntegrationResult(n8n, execution, {
				token,
				headerName,
				secretValue,
				target,
			});
		});
	},
);
