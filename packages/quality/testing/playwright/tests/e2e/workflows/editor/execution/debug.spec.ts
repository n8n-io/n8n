import { test, expect } from '../../../../../fixtures/base';
import type { n8nPage } from '../../../../../pages/n8nPage';

// Example of using helper functions inside a test
test.describe(
	'Debug mode',
	{
		annotation: [{ type: 'owner', description: 'Core Execution' }],
	},
	() => {
		// Manual Trigger -> `Error` Code node (disabled) -> `Code`. Toggling the `Error`
		// node decides whether a run fails, so no test here depends on the network.
		const FAILING_WORKFLOW = 'Test_workflow_4_executions_view.json';
		const FAILING_WORKFLOW_TRIGGER = "On clicking 'execute'";

		const TRIGGER = 'When clicking ‘Execute workflow’';

		const NOTIFICATIONS = {
			EXECUTION_IMPORTED: 'Execution data imported',
			PROBLEM_IN_NODE: 'Problem in node',
			SUCCESSFUL: 'Successful',
		};

		test.beforeEach(async ({ n8n }) => {
			await n8n.api.enableFeature('debugInEditor');
		});

		// Helper function to import the last failed execution for debugging
		async function importLastExecutionForDebugging(n8n: n8nPage) {
			await n8n.canvas.clickExecutionsTab();
			// Select the execution explicitly - the view only auto-selects one if the list
			// is already populated when its first fetch resolves, and never retries.
			await expect(n8n.executions.getFailedExecutionItems().first()).toBeVisible();
			await n8n.executions.clickLastExecutionItem();
			await n8n.executions.clickDebugInEditorButton();
			// Wait on the navigation itself rather than asserting on the URL later: the
			// import pins the trigger's data, and the autosave that follows ~1.5s after
			// routes straight back out of /debug.
			await n8n.page.waitForURL(/\/debug/);
			// The route change lands before the import fetches the execution, so give the
			// toast the same headroom the runs get: CI runs one n8n instance for as many
			// workers as there are cores.
			await n8n.notifications.waitForNotificationAndClose(NOTIFICATIONS.EXECUTION_IMPORTED, {
				timeout: 10_000,
			});
		}

		test('should enter debug mode for failed executions', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow(FAILING_WORKFLOW);
			await n8n.canvas.toggleNodeEnabled('Error');
			await expect(n8n.canvas.disabledNodes()).toHaveCount(0);

			await n8n.workflowComposer.executeWorkflowAndWaitForNotification(
				NOTIFICATIONS.PROBLEM_IN_NODE,
				{ timeout: 10_000 },
			);
			await importLastExecutionForDebugging(n8n);
			// The execution's data is now pinned onto the editor's canvas. Asserted on the
			// badge rather than a one-shot read of every pinned name: the autosave that
			// follows the import re-renders the canvas, so a snapshot taken mid-render can
			// miss the node that was just pinned.
			await expect(n8n.canvas.getNodePinnedStatusIndicator(FAILING_WORKFLOW_TRIGGER)).toBeVisible();
		});

		test('should show the structured error of a failed step, live and after import @engine:v2', async ({
			n8n,
		}) => {
			// Manual Trigger -> `Error` Set node whose expression names a node that does
			// not exist. No Code node, so the run works on both engines.
			await n8n.start.fromImportedWorkflow('Engine_v2_run_error_details.json');
			await n8n.workflowComposer.executeWorkflowAndWaitForNotification(
				NOTIFICATIONS.PROBLEM_IN_NODE,
				{ timeout: 10_000 },
			);

			// Live, from the push messages of the run.
			await n8n.canvas.openNode('Error');
			await expectMissingNodeError(n8n);
			await n8n.ndv.close();

			// After a reload, from the stored execution.
			await importLastExecutionForDebugging(n8n);
			await n8n.canvas.openNode('Error');
			await expectMissingNodeError(n8n);
		});

		async function expectMissingNodeError(n8n: n8nPage) {
			await expect(n8n.ndv.getNodeRunErrorMessage()).toContainText("Referenced node doesn't exist");
			await expect(n8n.ndv.getNodeRunErrorDescription()).toContainText(
				"The node 'Missing' doesn't exist, but it's used in an expression here.",
			);
		}

		test('should exit debug mode after successful execution @engine:v2', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow(FAILING_WORKFLOW);
			await n8n.canvas.toggleNodeEnabled('Error');
			await expect(n8n.canvas.disabledNodes()).toHaveCount(0);

			await n8n.workflowComposer.executeWorkflowAndWaitForNotification(
				NOTIFICATIONS.PROBLEM_IN_NODE,
				{ timeout: 10_000 },
			);
			await importLastExecutionForDebugging(n8n);

			// Disable the failing node again so the next run succeeds
			await n8n.canvas.toggleNodeEnabled('Error');
			await n8n.canvas.waitForWorkflowSaved();

			await n8n.workflowComposer.executeWorkflowAndWaitForNotification(NOTIFICATIONS.SUCCESSFUL, {
				timeout: 10_000,
			});
			await expect(n8n.page).not.toHaveURL(/\/debug/);
		});

		test('should handle pinned data conflicts during execution import', async ({ n8n }) => {
			const { workflowId } = await n8n.api.workflows.importWorkflowFromFile(
				'manual-trigger-with-pinned-set.json',
			);
			const { executionId } = await n8n.api.workflows.runManually(workflowId, TRIGGER);
			await n8n.api.workflows.waitForExecutionById(executionId);
			await n8n.start.fromExistingWorkflow(workflowId);
			await expect(n8n.canvas.getNodePinnedStatusIndicator('Edit Fields')).toBeVisible();

			// Go to executions and try to copy execution to editor
			await n8n.canvas.clickExecutionsTab();
			await n8n.executions.clickLastExecutionItem();
			await n8n.executions.clickCopyToEditorButton();

			// Test CANCEL dialog
			await n8n.executions.handlePinnedNodesConfirmation('Cancel');

			// Try again and CONFIRM
			await n8n.executions.clickLastExecutionItem();
			await n8n.executions.clickCopyToEditorButton();
			const debugUrl = n8n.page.waitForURL(/\/debug/);
			await n8n.executions.handlePinnedNodesConfirmation('Unpin');
			await debugUrl;

			// Verify pinned status
			await expect(n8n.canvas.getNodePinnedStatusIndicator(TRIGGER)).toBeVisible();
			await expect(n8n.canvas.getNodePinnedStatusIndicator('Edit Fields')).toBeHidden();
		});
	},
);
