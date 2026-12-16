import { nanoid } from 'nanoid';

import { expect, test } from './fixtures';
import {
	extractNodeJsonItems,
	RESTART_CREDENTIAL_PREFIX,
	RESTART_WORKFLOW_PREFIX,
	restartCredentialHeaderName,
} from './smoke-client';
import { buildRestartPersistenceWorkflow } from './smoke-workflows';

// Kept in its own spec file (separate from 09-restart-persistence-post.spec.ts)
// so phase 1 and phase 2 report both restart tests to the same Currents group
// without colliding on spec instance identity.
test.describe(
	'Smoke: Restart persistence',
	{
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	() => {
		test(
			'seeds workflow, credential, and execution before restart',
			{ tag: '@smoke:pre-restart' },
			async ({ n8n, smokeClient, smokeUi }) => {
				smokeClient.clearRestartState();
				await smokeClient.cleanupPreviousRestartArtifacts();

				const marker = nanoid(8);
				const workflowName = `${RESTART_WORKFLOW_PREFIX} (${marker})`;
				const credentialName = `${RESTART_CREDENTIAL_PREFIX} (${marker})`;
				let createdWorkflowId: string | undefined;
				let createdCredentialId: string | undefined;

				try {
					const credential = await smokeClient.createCredential({
						name: credentialName,
						type: 'httpHeaderAuth',
						data: {
							name: restartCredentialHeaderName(marker),
							value: `persist-${marker}`,
						},
					});
					createdCredentialId = credential.id;

					const workflow = await smokeClient.createWorkflow(
						buildRestartPersistenceWorkflow({ name: workflowName, marker }),
					);
					createdWorkflowId = workflow.id;

					await n8n.start.fromExistingWorkflow(workflow.id);
					await smokeUi.executeWorkflowOnCanvas(n8n);
					await expect(n8n.canvas.getNodeSuccessStatusIndicator('Persist Marker')).toBeVisible({
						timeout: 30_000,
					});

					const execution = await smokeClient.waitForExecution(workflow.id, {
						mode: 'manual',
						expectedStatus: 'success',
					});
					const items = extractNodeJsonItems(execution.runData, 'Persist Marker');
					expect(items).toEqual(
						expect.arrayContaining([
							expect.objectContaining({ marker, persisted: 'survived-restart' }),
						]),
					);

					smokeClient.writeRestartState({
						marker,
						workflowId: workflow.id,
						workflowName,
						credentialId: credential.id,
						credentialName,
						executionId: execution.id,
					});
				} catch (error) {
					await smokeClient.cleanupArtifacts({
						workflowId: createdWorkflowId,
						credentialId: createdCredentialId,
					});
					smokeClient.clearRestartState();
					throw error;
				}
			},
		);
	},
);
