import { EDIT_FIELDS_SET_NODE_NAME } from '../../../../config/constants';
import { test, expect } from '../../../../fixtures/base';

const WORKFLOW_FIXTURE = 'manual-trigger-with-code.json';
const NODE_NAME = 'Code';

test.describe(
	'Routing',
	{
		annotation: [{ type: 'owner', description: 'Core Application' }],
	},
	() => {
		test('should ask to save unsaved changes before leaving the editor', async ({ n8n }) => {
			const { workflowId, createdWorkflow } =
				await n8n.api.workflows.importWorkflowFromFile(WORKFLOW_FIXTURE);
			await n8n.start.fromHome();
			await n8n.workflows.cards.getWorkflow(createdWorkflow.name).click();
			await n8n.canvas.waitForCanvasReady();
			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);

			// The changes stay unsaved while the autosave request does not get a response
			await n8n.page.route('**/rest/workflows/*', async (route) => {
				if (route.request().method() !== 'PATCH') await route.fallback();
			});

			await test.step('should correct route after cancelling saveChangesModal', async () => {
				await n8n.canvas.addNode(EDIT_FIELDS_SET_NODE_NAME, { closeNDV: true });
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(3);

				await n8n.page.goBack();
				await expect(n8n.page).toHaveURL(/home\/workflows/);
				await expect(n8n.canvas.saveChangesModal.getModal()).toBeVisible();

				await n8n.canvas.saveChangesModal.clickClose();
				await expect(n8n.page).toHaveURL(new RegExp(`/workflow/${workflowId}$`));
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(3);
			});

			await test.step('should ask to save unsaved changes before leaving route', async () => {
				await n8n.sideBar.clickHomeButton();
				await expect(n8n.canvas.saveChangesModal.getModal()).toBeVisible();
				await expect(n8n.page).toHaveURL(/\/workflow\//);

				await n8n.canvas.saveChangesModal.clickCancel();
				await expect(n8n.page).toHaveURL(/home\/workflows/);
			});
		});

		test('should keep the URL and the NDV in sync', async ({ n8n }) => {
			const { workflowId, createdWorkflow } =
				await n8n.api.workflows.importWorkflowFromFile(WORKFLOW_FIXTURE);
			const nodeId = createdWorkflow.nodes.find(({ name }) => name === NODE_NAME)!.id;
			const workflowUrl = new RegExp(`/workflow/${workflowId}$`);
			// The editor shortens the node ID in the URL
			const nodeUrl = new RegExp(`/workflow/${workflowId}/${nodeId.slice(0, 6)}$`);

			await test.step('should open ndv via URL', async () => {
				await n8n.navigate.toWorkflow(`${workflowId}/${nodeId}`);
				await expect(n8n.ndv.container).toBeVisible();
				await expect(n8n.ndv.getNodeNameContainer()).toContainText(NODE_NAME);
			});

			await test.step('should correct route when opening and closing NDV', async () => {
				await n8n.page.keyboard.press('Escape');
				await expect(n8n.ndv.container).toBeHidden();
				await expect(n8n.page).toHaveURL(workflowUrl);

				await n8n.canvas.openNode(NODE_NAME);
				await expect(n8n.ndv.container).toBeVisible();
				await expect(n8n.page).toHaveURL(nodeUrl);
			});

			await test.step('should show a warning and drop nodeId from URL if it contained an unknown nodeId', async () => {
				await n8n.navigate.toWorkflow(`${workflowId}/${nodeId}thisMessesUpTheNodeId`);
				await expect(n8n.notifications.getWarningNotifications()).toBeVisible();
				await expect(n8n.page).toHaveURL(workflowUrl);
			});
		});

		test('should load existing workflow when navigating with ?new=true', async ({ n8n }) => {
			const { workflowId, createdWorkflow } =
				await n8n.api.workflows.importWorkflowFromFile(WORKFLOW_FIXTURE);

			await n8n.navigate.toWorkflow(`${workflowId}?new=true`);
			await n8n.canvas.waitForCanvasReady();

			// Verify the existing workflow was loaded (not a blank canvas)
			await expect(n8n.canvas.getWorkflowName()).toHaveAttribute('title', createdWorkflow.name);
			await expect(n8n.canvas.nodeByName(NODE_NAME)).toBeVisible();
		});
	},
);
