import { MANUAL_TRIGGER_NODE_DISPLAY_NAME } from '../../../../../config/constants';
import { test, expect } from '../../../../../fixtures/base';

test.describe(
	'Workflow Run',
	{
		annotation: [{ type: 'owner', description: 'Core Execution' }],
	},
	() => {
		test('should keep endpoint click working when switching between execution and editor tab', async ({
			n8n,
		}) => {
			await n8n.start.fromImportedWorkflow('Test_workflow_xml_output.json');
			const searchBar = n8n.canvas.nodeCreatorSearchBar();

			await n8n.canvas.clickNodePlusEndpoint('Edit Fields');
			await expect(searchBar).toBeVisible();
			await n8n.page.keyboard.press('Escape');
			await expect(searchBar).toBeHidden();

			await n8n.canvas.clickExecutionsTab();
			await expect(n8n.executions.getExecutionsEmptyList()).toBeVisible();
			await n8n.canvas.clickEditorTab();
			await n8n.canvas.waitForCanvasReady();

			await n8n.canvas.clickNodePlusEndpoint('Edit Fields');
			await expect(searchBar).toBeVisible();
		});

		test('should run workflow using keyboard shortcut', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('manual.json');

			await n8n.canvas.hitExecuteWorkflow();

			await expect(
				n8n.notifications.getNotificationByTitle('Workflow executed successfully'),
			).toBeVisible();
			await expect(
				n8n.canvas.getNodeSuccessStatusIndicator(MANUAL_TRIGGER_NODE_DISPLAY_NAME),
			).toBeVisible();
		});

		test('should not run empty workflows', async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();
			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(0);
			await expect(n8n.canvas.getExecuteWorkflowButton()).not.toBeAttached();

			await n8n.canvas.hitExecuteWorkflow();

			await expect(n8n.notifications.getErrorNotifications()).toContainText(
				'specify either a trigger to start from or a destination node',
			);
			await expect(n8n.notifications.getSuccessNotifications()).toHaveCount(0);
			expect(await n8n.api.workflows.getExecutions(n8n.canvas.getWorkflowIdFromUrl())).toEqual([]);
		});
	},
);
