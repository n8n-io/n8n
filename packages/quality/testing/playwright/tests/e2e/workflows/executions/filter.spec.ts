import { test, expect } from '../../../../fixtures/base';

const TRIGGER_NODE_NAME = "On clicking 'execute'";

test.describe(
	'Executions Filter',
	{
		annotation: [{ type: 'owner', description: 'Core Execution' }],
	},
	() => {
		test('should filter executions by status, show the badge and reset the filter', async ({
			n8n,
			api,
		}) => {
			const { workflowId } = await api.workflows.importWorkflowFromFile(
				'Test_workflow_4_executions_view.json',
			);
			await api.workflows.createExecutions(workflowId, TRIGGER_NODE_NAME, 2);
			await api.workflows.setNodeDisabled(workflowId, 'Error', false);
			await api.workflows.createExecutions(workflowId, TRIGGER_NODE_NAME, 2);

			await n8n.start.fromExistingWorkflow(workflowId);
			await n8n.canvas.clickExecutionsTab();
			await expect(n8n.executions.getExecutionItems()).toHaveCount(4);

			await test.step('should filter executions by status and show filter badge', async () => {
				await n8n.executions.openFilter();
				await expect(n8n.executions.getFilterForm()).toBeVisible();
				await expect(n8n.executions.getFilterBadge()).toBeHidden();

				await n8n.executions.getStatusSelectCombobox().click();
				await expect(n8n.executions.getFilterForm()).toBeVisible();

				const filterRequestPromise = n8n.page.waitForResponse(
					(response) =>
						response.url().includes('/rest/executions?filter=') && response.url().includes('error'),
				);
				await n8n.executions.getStatusOption('Error').click();
				await filterRequestPromise;

				await expect(n8n.executions.getFilterForm()).toBeVisible();
				await expect(n8n.executions.getFilterBadge()).toBeVisible();
				await expect(n8n.executions.getFailedExecutionItems()).toHaveCount(2);
				await expect(n8n.executions.getSuccessfulExecutionItems()).toHaveCount(0);
			});

			await test.step('should reset filter and remove badge', async () => {
				await expect(n8n.executions.getFilterResetButton()).toBeVisible();
				const resetRequestPromise = n8n.page.waitForResponse(
					(response) =>
						response.url().includes('/rest/executions?filter=') &&
						!response.url().includes('error'),
				);
				await n8n.executions.resetFilter();
				await resetRequestPromise;

				await expect(n8n.executions.getFilterBadge()).toBeHidden();
				await expect(n8n.executions.getExecutionItems()).toHaveCount(4);
			});
		});
	},
);
