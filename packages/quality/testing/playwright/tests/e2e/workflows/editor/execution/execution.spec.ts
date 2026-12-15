import { test, expect } from '../../../../../fixtures/base';
import type { n8nPage } from '../../../../../pages/n8nPage';

const NODE_NAMES = {
	PROCESS_THE_DATA: 'Process The Data',
	START_ON_SCHEDULE: 'Start on Schedule',
	EDIT_FIELDS: 'Edit Fields',
	IF: 'If',
	NO_OP_2: 'NoOp2',
	WEBHOOK: 'Webhook',
	TEST_EXPRESSION: 'Test Expression',
};

const NOTIFICATIONS = {
	WORKFLOW_EXECUTED_SUCCESSFULLY: 'Workflow executed successfully',
	EXECUTION_STOPPED: 'Execution stopped',
	EXECUTION_DELETED: 'Execution deleted',
};

const TIMEOUTS = {
	NODE_SUCCESS_WAIT: 5000,
};

/**
 * Helper function to assert node execution states (success/running indicators)
 */
async function assertNodeExecutionStates(
	n8n: n8nPage,
	checks: Array<{
		nodeName: string;
		success?: 'visible' | 'hidden';
		running?: 'visible' | 'hidden';
	}>,
) {
	for (const check of checks) {
		if (check.success !== undefined) {
			const assertion = check.success === 'visible' ? 'toBeVisible' : 'toBeHidden';
			await expect(n8n.canvas.getNodeSuccessStatusIndicator(check.nodeName))[assertion]();
		}
		if (check.running !== undefined) {
			const assertion = check.running === 'visible' ? 'toBeVisible' : 'toBeHidden';
			await expect(n8n.canvas.getNodeRunningStatusIndicator(check.nodeName))[assertion]();
		}
	}
}

test.describe(
	'Execution',
	{
		annotation: [{ type: 'owner', description: 'Core Execution' }],
	},
	() => {
		test('explains when highlighted data filters exclude engine v2 executions @engine:v2', async ({
			n8n,
		}) => {
			const modules = await n8n.api.getActiveModules();
			await n8n.api.enableFeature('advancedExecutionFilters');
			const { workflowId } = await n8n.start.fromImportedWorkflow('manual.json');
			const { executionId } = await n8n.api.workflows.runManually(
				workflowId,
				'When clicking ‘Execute workflow’',
			);
			await n8n.api.workflows.waitForExecutionById(executionId);
			await n8n.canvas.clickExecutionsTab();
			await expect(n8n.executions.getFirstExecutionItem()).toBeVisible();
			await n8n.executions.openFilter();
			await n8n.executions.filterByHighlightedData('caseId', 'example');
			await n8n.executions.getFilterButton().click();
			await expect(n8n.executions.getExecutionsEmptyList()).toBeVisible();
			await expect(n8n.executions.getEngineExclusionNote()).toBeVisible({
				visible: modules.includes('engine-v2'),
			});
			await n8n.executions.openFilter();
			await n8n.executions.resetFilter();
			await n8n.executions.getFilterButton().click();
			await expect(n8n.executions.getFirstExecutionItem()).toBeVisible();
			await expect(n8n.executions.getEngineExclusionNote()).toBeHidden();
		});

		test('offers retry for failed v1 executions only @engine:v2', async ({ n8n }) => {
			const modules = await n8n.api.getActiveModules();
			const visible = !modules.includes('engine-v2');
			await n8n.start.fromImportedWorkflow('Engine_v2_run_error_details.json');
			await n8n.workflowComposer.executeWorkflowAndWaitForNotification('Problem in node');
			await n8n.canvas.clickExecutionsTab();
			const failedRun = n8n.executions.getFailedExecutionItems().first();
			await failedRun.click();
			await expect(n8n.executions.getPreviewCanvasNodes().first()).toBeVisible();
			await failedRun.hover();
			await expect(n8n.executions.getRetryButton()).toBeVisible({ visible });
			await expect(n8n.executions.getPreviewRetryButton()).toBeVisible({ visible });
		});

		test('should test manual workflow @engine:v2', async ({ n8n }) => {
			const { workflowId } = await n8n.start.fromImportedWorkflow('Manual_wait_set.json');

			await expect(n8n.canvas.getExecuteWorkflowButton()).toBeVisible();
			await expect(n8n.canvas.clearExecutionDataButton()).toBeHidden();
			await expect(n8n.canvas.stopExecutionButton()).toBeHidden();
			await expect(n8n.canvas.stopExecutionWaitingForWebhookButton()).toBeHidden();

			await n8n.canvas.clickZoomToFitButton();
			await n8n.canvas.clickExecuteWorkflowButton();

			await expect(n8n.canvas.getExecuteWorkflowButtonSpinner()).toBeVisible();
			await expect(n8n.canvas.clearExecutionDataButton()).toBeHidden();
			await expect(n8n.canvas.stopExecutionButton()).toBeVisible();
			await expect(n8n.canvas.stopExecutionWaitingForWebhookButton()).toBeHidden();

			await assertNodeExecutionStates(n8n, [
				{ nodeName: 'Manual', success: 'visible' },
				{ nodeName: 'Wait', success: 'hidden', running: 'visible' },
				{ nodeName: 'Set', success: 'hidden' },
			]);

			await assertNodeExecutionStates(n8n, [
				{ nodeName: 'Manual', success: 'visible' },
				{ nodeName: 'Wait', success: 'visible' },
				{ nodeName: 'Set', success: 'visible' },
			]);

			await expect(n8n.canvas.getNodeSuccessStatusIndicator('Wait')).toBeVisible({
				timeout: TIMEOUTS.NODE_SUCCESS_WAIT,
			});

			await n8n.notifications.waitForNotificationAndClose(
				NOTIFICATIONS.WORKFLOW_EXECUTED_SUCCESSFULLY,
			);

			await n8n.api.workflows.assertLatestExecutionRoutedToEngine(workflowId);

			await expect(n8n.canvas.clearExecutionDataButton()).toBeVisible();
			await n8n.canvas.clearExecutionData();
			await expect(n8n.canvas.clearExecutionDataButton()).toBeHidden();
		});

		// Failing/flaky in multi-main
		test.fixme('should test manual workflow stop', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('Manual_wait_set.json');

			await expect(n8n.canvas.getExecuteWorkflowButton()).toBeVisible();
			await expect(n8n.canvas.clearExecutionDataButton()).toBeHidden();
			await expect(n8n.canvas.stopExecutionButton()).toBeHidden();
			await expect(n8n.canvas.stopExecutionWaitingForWebhookButton()).toBeHidden();

			await n8n.canvas.clickZoomToFitButton();
			await n8n.canvas.clickExecuteWorkflowButton();

			await expect(n8n.canvas.getExecuteWorkflowButtonSpinner()).toBeVisible();
			await expect(n8n.canvas.clearExecutionDataButton()).toBeHidden();
			await expect(n8n.canvas.stopExecutionButton()).toBeVisible();
			await expect(n8n.canvas.stopExecutionWaitingForWebhookButton()).toBeHidden();

			await assertNodeExecutionStates(n8n, [
				{ nodeName: 'Manual', success: 'visible' },
				{ nodeName: 'Wait', running: 'visible' },
			]);

			await n8n.canvas.stopExecutionButton().click();

			await n8n.notifications.waitForNotificationAndClose(NOTIFICATIONS.EXECUTION_STOPPED);

			await assertNodeExecutionStates(n8n, [
				{ nodeName: 'Manual', success: 'visible' },
				{ nodeName: 'Wait', running: 'hidden' },
				{ nodeName: 'Set', success: 'hidden' },
			]);

			await expect(n8n.canvas.clearExecutionDataButton()).toBeVisible();
			await n8n.canvas.clearExecutionData();
			await expect(n8n.canvas.clearExecutionDataButton()).toBeHidden();
		});

		test('should stop a manual workflow while it waits @engine:v2', async ({ n8n }) => {
			const { workflowId } = await n8n.start.fromImportedWorkflow('Manual_long_wait_set.json');

			await n8n.canvas.clickZoomToFitButton();
			await n8n.canvas.clickExecuteWorkflowButton();

			await expect(n8n.canvas.stopExecutionButton()).toBeVisible();
			await assertNodeExecutionStates(n8n, [
				{ nodeName: 'Manual', success: 'visible' },
				{ nodeName: 'Wait', running: 'visible' },
			]);
			await expect(n8n.canvas.getWaitingNodes()).toContainText('Wait');

			await n8n.canvas.stopExecutionButton().click();

			// No toast: the editor only shows "Execution stopped" when the finish push
			// beats its own stop poll, so the outcome is asserted instead.
			await expect(n8n.canvas.stopExecutionButton()).toBeHidden();
			await expect(n8n.canvas.getExecuteWorkflowButton()).toBeVisible();
			await assertNodeExecutionStates(n8n, [
				{ nodeName: 'Manual', success: 'visible' },
				{ nodeName: 'Wait', success: 'hidden', running: 'hidden' },
				{ nodeName: 'Set', success: 'hidden' },
			]);

			await n8n.api.workflows.assertLatestExecutionRoutedToEngine(workflowId);
			const [execution] = await n8n.api.workflows.getExecutions(workflowId, 1);
			expect(execution.status).toBe('canceled');
		});

		test('should test webhook workflow @engine:v2', async ({ n8n, api }) => {
			const { workflowId } = await n8n.start.fromImportedWorkflow('Webhook_wait_set.json');

			await expect(n8n.canvas.getExecuteWorkflowButton()).toBeVisible();
			await expect(n8n.canvas.clearExecutionDataButton()).toBeHidden();
			await expect(n8n.canvas.stopExecutionButton()).toBeHidden();
			await expect(n8n.canvas.stopExecutionWaitingForWebhookButton()).toBeHidden();

			await n8n.canvas.clickZoomToFitButton();
			await n8n.canvas.clickExecuteWorkflowButton();

			await expect(n8n.canvas.getExecuteWorkflowButtonSpinner()).toBeVisible();
			await expect(n8n.canvas.clearExecutionDataButton()).toBeHidden();
			await expect(n8n.canvas.stopExecutionButton()).toBeHidden();
			await expect(n8n.canvas.stopExecutionWaitingForWebhookButton()).toBeVisible();

			await n8n.canvas.openNode('Webhook');

			await n8n.clipboard.grant();
			await n8n.ndv.getCopyInputButton().click();
			await n8n.ndv.clickBackToCanvasButton();

			const webhookUrl = await n8n.clipboard.readText();
			const response = await api.webhooks.trigger(webhookUrl);
			expect(response.status()).toBe(200);

			await assertNodeExecutionStates(n8n, [
				{ nodeName: 'Webhook', success: 'visible' },
				{ nodeName: 'Wait', success: 'hidden', running: 'visible' },
				{ nodeName: 'Set', success: 'hidden' },
			]);

			await expect(n8n.canvas.getNodeSuccessStatusIndicator('Wait')).toBeVisible({
				timeout: TIMEOUTS.NODE_SUCCESS_WAIT,
			});
			await assertNodeExecutionStates(n8n, [
				{ nodeName: 'Webhook', success: 'visible' },
				{ nodeName: 'Wait', success: 'visible' },
				{ nodeName: 'Set', success: 'visible' },
			]);

			await n8n.notifications.waitForNotificationAndClose(
				NOTIFICATIONS.WORKFLOW_EXECUTED_SUCCESSFULLY,
			);

			await expect(n8n.canvas.clearExecutionDataButton()).toBeVisible();
			await n8n.canvas.clearExecutionData();
			await expect(n8n.canvas.clearExecutionDataButton()).toBeHidden();

			await n8n.api.workflows.assertLatestExecutionRoutedToEngine(workflowId);
		});

		test('should execute workflow from specific trigger nodes independently @engine:v2', async ({
			n8n,
		}) => {
			const { workflowId } = await n8n.start.fromImportedWorkflow('Two_schedule_triggers.json');

			await n8n.canvas.clickZoomToFitButton();
			await expect(n8n.canvas.getExecuteWorkflowButton('Trigger A')).toHaveCSS('opacity', '0');
			await expect(n8n.canvas.getExecuteWorkflowButton('Trigger B')).toHaveCSS('opacity', '0');

			await n8n.canvas.nodeByName('Trigger A').hover();
			await expect(n8n.canvas.getExecuteWorkflowButton('Trigger A')).toHaveCSS('opacity', '1');
			await expect(n8n.canvas.getExecuteWorkflowButton('Trigger B')).toHaveCSS('opacity', '0');
			await n8n.canvas.clickExecuteWorkflowButton('Trigger A');

			await n8n.notifications.waitForNotificationAndClose(
				NOTIFICATIONS.WORKFLOW_EXECUTED_SUCCESSFULLY,
			);
			await n8n.canvas.openNode('Edit Fields');
			await expect(n8n.ndv.outputPanel.getTbodyCell(0, 0)).toContainText('Trigger A');

			await n8n.ndv.clickBackToCanvasButton();
			await expect(n8n.ndv.container).toBeHidden();

			await n8n.canvas.nodeByName('Trigger B').hover();
			await expect(n8n.canvas.getExecuteWorkflowButton('Trigger A')).toHaveCSS('opacity', '0');
			await expect(n8n.canvas.getExecuteWorkflowButton('Trigger B')).toHaveCSS('opacity', '1');
			await n8n.canvas.clickExecuteWorkflowButton('Trigger B');

			await n8n.notifications.waitForNotificationAndClose(
				NOTIFICATIONS.WORKFLOW_EXECUTED_SUCCESSFULLY,
			);
			await n8n.canvas.openNode('Edit Fields');
			await expect(n8n.ndv.outputPanel.getTbodyCell(0, 0)).toContainText('Trigger B');

			await n8n.api.workflows.assertLatestExecutionRoutedToEngine(workflowId);
		});

		test.describe('execution preview', () => {
			test('when deleting the last execution, it should show empty state', async ({ n8n }) => {
				await n8n.start.fromBlankCanvas();
				await n8n.canvas.addInitialNodeToCanvas('Manual Trigger');
				await n8n.canvas.clickExecuteWorkflowButton();

				await n8n.notifications.waitForNotification(NOTIFICATIONS.WORKFLOW_EXECUTED_SUCCESSFULLY);

				await n8n.canvas.openExecutions();

				await n8n.executions.deleteExecutionInPreview();

				await expect(n8n.executions.getSuccessfulExecutionItems()).toHaveCount(0);
				await n8n.notifications.waitForNotificationAndClose(NOTIFICATIONS.EXECUTION_DELETED);
			});
		});

		/**
		 * @TODO New Canvas: Different classes for pinned states on edges and nodes
		 */
		test.describe('connections should be colored differently for pinned data', () => {
			test.fixme();

			test('when executing the workflow', async () => {
				// Not yet migrated - waiting for New Canvas implementation
			});

			test('when executing a node', async () => {
				// Not yet migrated - waiting for New Canvas implementation
			});

			test('when connecting pinned node by output drag and drop', async () => {
				// Not yet migrated - waiting for New Canvas implementation
			});

			test('when connecting pinned node after adding an unconnected node', async () => {
				// Not yet migrated - waiting for New Canvas implementation
			});
		});

		test('should send proper payload for node rerun @engine:v2', async ({ n8n }) => {
			const { workflowId } = await n8n.start.fromImportedWorkflow(
				'Multiple_trigger_node_rerun.json',
			);
			await n8n.canvas.clickZoomToFitButton();
			await n8n.canvas.clickExecuteWorkflowButton();
			await expect(n8n.canvas.clearExecutionDataButton()).toBeVisible();

			const payload = await n8n.executionsComposer.executeNodeAndCapturePayload(
				NODE_NAMES.PROCESS_THE_DATA,
			);

			expect(payload).toHaveProperty('runData');
			expect(payload.runData).toBeInstanceOf(Object);
			expect(payload.runData).toEqual({
				[NODE_NAMES.START_ON_SCHEDULE]: expect.any(Array),
				[NODE_NAMES.EDIT_FIELDS]: expect.any(Array),
				[NODE_NAMES.PROCESS_THE_DATA]: expect.any(Array),
			});

			await n8n.api.workflows.assertLatestExecutionRoutedToEngine(workflowId);
		});

		test('should send proper payload for manual node run @engine:v2', async ({ n8n }) => {
			const { workflowId } = await n8n.start.fromImportedWorkflow(
				'Check_manual_node_run_for_pinned_and_rundata.json',
			);
			await n8n.canvas.clickZoomToFitButton();

			const firstPayload = await n8n.executionsComposer.executeNodeAndCapturePayload(NODE_NAMES.IF);

			expect(firstPayload).not.toHaveProperty('runData');
			expect(firstPayload).toHaveProperty('workflowId');
			expect(firstPayload).not.toHaveProperty('workflowData');

			await expect(n8n.canvas.clearExecutionDataButton()).toBeVisible();

			const secondPayload = await n8n.executionsComposer.executeNodeAndCapturePayload(
				NODE_NAMES.NO_OP_2,
			);

			expect(secondPayload).toHaveProperty('runData');
			expect(secondPayload.runData).toBeInstanceOf(Object);
			expect(secondPayload).toHaveProperty('workflowId');
			expect(secondPayload).not.toHaveProperty('workflowData');

			expect(secondPayload.runData).toEqual({
				[NODE_NAMES.IF]: expect.any(Array),
				[NODE_NAMES.WEBHOOK]: expect.any(Array),
			});

			await n8n.api.workflows.assertLatestExecutionRoutedToEngine(workflowId);
		});

		test('should successfully execute partial executions with nodes attached to the second output @engine:v2', async ({
			n8n,
		}) => {
			const { workflowId } = await n8n.start.fromImportedWorkflow(
				'Test_Workflow_pairedItem_incomplete_manual_bug.json',
			);
			await n8n.canvas.clickZoomToFitButton();

			const workflowRunPromise = n8n.page.waitForRequest(
				(request) =>
					request.url().includes('/rest/workflows/') &&
					request.url().includes('/run') &&
					request.method() === 'POST',
			);

			await n8n.canvas.clickExecuteWorkflowButton();
			await n8n.canvas.executeNode(NODE_NAMES.TEST_EXPRESSION);
			await workflowRunPromise;

			await expect(n8n.notifications.getErrorNotifications()).toHaveCount(0);

			await n8n.api.workflows.assertLatestExecutionRoutedToEngine(workflowId);
		});

		test('should execute workflow partially up to the node that has issues @engine:v2', async ({
			n8n,
		}) => {
			const { workflowId } = await n8n.start.fromImportedWorkflow(
				'Test_workflow_partial_execution_with_missing_credentials.json',
			);

			const workflowRunPromise = n8n.page.waitForRequest(
				(request) =>
					request.url().includes('/rest/workflows/') &&
					request.url().includes('/run') &&
					request.method() === 'POST',
			);

			await n8n.canvas.clickZoomToFitButton();
			await n8n.canvas.clickExecuteWorkflowButton();

			await workflowRunPromise;

			await assertNodeExecutionStates(n8n, [
				{ nodeName: 'DebugHelper', success: 'visible' },
				{ nodeName: 'Filter', success: 'visible' },
			]);

			await expect(n8n.notifications.getErrorNotifications()).toContainText(
				/Problem in node.*Telegram/,
			);

			await n8n.api.workflows.assertLatestExecutionRoutedToEngine(workflowId);
		});

		test('Paired items should be correctly mapped after passed through the merge node with more than two inputs @engine:v2', async ({
			n8n,
		}) => {
			await n8n.start.fromImportedWorkflow('merge_node_inputs_paired_items.json');

			await n8n.canvas.clickZoomToFitButton();
			await n8n.canvas.clickExecuteWorkflowButton();

			await n8n.notifications.waitForNotificationAndClose(
				NOTIFICATIONS.WORKFLOW_EXECUTED_SUCCESSFULLY,
			);

			await expect(n8n.canvas.getNodeSuccessStatusIndicator('Edit Fields')).toBeVisible();

			await n8n.canvas.openNode('Edit Fields');
			await n8n.ndv.outputPanel.switchDisplayMode('json');
			await expect(n8n.ndv.outputPanel.get()).toContainText('Branch 1 Value');
			await expect(n8n.ndv.outputPanel.get()).toContainText('Branch 2 Value');
			await expect(n8n.ndv.outputPanel.get()).toContainText('Branch 3 Value');
		});
	},
);
