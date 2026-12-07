import { CREDENTIAL_BLANKING_VALUE } from 'n8n-workflow';

import { expect, test } from './fixtures';
import { extractNodeJsonItems, restartCredentialHeaderName } from './smoke-client';

// Kept in its own spec file (separate from 08-restart-persistence-pre.spec.ts)
// so phase 2 reports cleanly to the same Currents run and group after restart.
test.describe(
	'Smoke: Restart persistence',
	{
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	() => {
		test(
			'verifies seeded workflow, credential, and execution survive restart',
			{ tag: '@smoke:post-restart' },
			async ({ n8n, smokeClient, smokeUi }) => {
				await smokeClient.waitForReady();
				const state = await smokeClient.loadRestartState();

				try {
					// Verify seeded workflow survives in API and renders in the browser editor
					const persistedWorkflow = await smokeClient.getWorkflow(state.workflowId);
					expect(persistedWorkflow.name).toBe(state.workflowName);

					await n8n.start.fromExistingWorkflow(state.workflowId);
					await expect(n8n.canvas.getWorkflowName()).toHaveAttribute('title', state.workflowName);
					await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);

					// Verify pre-restart execution survives in browser Executions tab and API
					await n8n.canvas.clickExecutionsTab();
					await expect(n8n.executions.getSuccessfulExecutionItems().first()).toBeVisible({
						timeout: 20_000,
					});

					const persistedExecution = await smokeClient.getExecution(state.executionId);
					expect(persistedExecution.status).toBe('success');
					const persistedItems = extractNodeJsonItems(persistedExecution.runData, 'Persist Marker');
					expect(persistedItems).toEqual(
						expect.arrayContaining([
							expect.objectContaining({ marker: state.marker, persisted: 'survived-restart' }),
						]),
					);

					// Verify the restarted instance still runs workflows cleanly
					await n8n.canvas.clickEditorTab();
					await n8n.canvas.waitForCanvasReady();
					const existingExecutionIds = new Set(
						(await smokeClient.listExecutions(state.workflowId, 20)).map((exec) => exec.id),
					);
					existingExecutionIds.add(state.executionId);
					await smokeUi.executeWorkflowOnCanvas(n8n);
					const postRestartExecution = await smokeClient.waitForExecution(state.workflowId, {
						mode: 'manual',
						expectedStatus: 'success',
						excludeIds: existingExecutionIds,
					});
					expect(postRestartExecution.status).toBe('success');

					// Verify seeded credential record and decrypted payload survive restart
					const persistedCredential = await smokeClient.getCredential(state.credentialId, {
						includeData: true,
					});
					expect(persistedCredential.name).toBe(state.credentialName);
					expect(persistedCredential.type).toBe('httpHeaderAuth');
					expect(
						persistedCredential.data?.name,
						'Expected seeded credential data to decrypt with the marker-scoped header name after restart',
					).toBe(restartCredentialHeaderName(state.marker));
					expect(
						persistedCredential.data?.value,
						'Expected seeded credential secret value to remain stored (redacted with blanking sentinel, not empty)',
					).toBe(CREDENTIAL_BLANKING_VALUE);

					await n8n.navigate.toCredentials();
					await n8n.credentials.search(state.credentialName);
					await expect(n8n.credentials.cards.getCredential(state.credentialName)).toBeVisible({
						timeout: 15_000,
					});
				} finally {
					await smokeClient.cleanupArtifacts({
						workflowId: state.workflowId,
						credentialId: state.credentialId,
					});
					smokeClient.clearRestartState();
				}
			},
		);
	},
);
