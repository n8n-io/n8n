import {
	EDIT_FIELDS_SET_NODE_NAME,
	SCHEDULE_TRIGGER_NODE_NAME,
} from '../../../../config/constants';
import { test, expect } from '../../../../fixtures/base';
import type { n8nPage } from '../../../../pages/n8nPage';

/** Keeps the changes unsaved: the autosave request does not get a response. */
async function holdAutosave(n8n: n8nPage) {
	await n8n.page.route('**/rest/workflows/*', async (route) => {
		if (route.request().method() !== 'PATCH') await route.fallback();
	});
}

test.describe(
	'Routing',
	{
		annotation: [{ type: 'owner', description: 'Core Application' }],
	},
	() => {
		test('should ask to save unsaved changes before leaving route', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('manual-trigger-with-code.json');
			await holdAutosave(n8n);
			await n8n.canvas.addNode(EDIT_FIELDS_SET_NODE_NAME, { closeNDV: true });

			await n8n.sideBar.clickHomeButton();

			await expect(n8n.page).toHaveURL(/workflow/);

			await expect(n8n.canvas.saveChangesModal.getModal()).toBeVisible();
			await n8n.canvas.saveChangesModal.clickCancel();

			await expect(n8n.page).toHaveURL(/home\/workflows/);
		});

		test('should correct route after cancelling saveChangesModal', async ({ n8n }) => {
			await n8n.goHome();
			await n8n.sideBar.addWorkflowFromUniversalAdd('Personal');

			// The first save changes the URL, which closes the node creator
			const saved = n8n.page.waitForURL(/\/workflow\/(?!new)[^?]+$/);
			await n8n.canvas.importWorkflow('manual-trigger-with-code.json', 'Test Workflow');
			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);
			await saved;

			await holdAutosave(n8n);

			await n8n.canvas.addNode(EDIT_FIELDS_SET_NODE_NAME, { closeNDV: false });

			await n8n.page.goBack();

			await expect(n8n.page).toHaveURL(/home\/workflows/);

			await expect(n8n.canvas.saveChangesModal.getModal()).toBeVisible();
			await n8n.canvas.saveChangesModal.clickClose();

			await expect(n8n.page).toHaveURL(/workflow/);
		});

		test('should correct route when opening and closing NDV', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('manual-trigger-with-code.json');

			const baselineUrl = n8n.page.url();

			await n8n.canvas.addNode(EDIT_FIELDS_SET_NODE_NAME, { closeNDV: false });

			expect(n8n.page.url()).not.toBe(baselineUrl);

			await n8n.page.keyboard.press('Escape');

			expect(n8n.page.url()).toBe(baselineUrl);
		});

		test('should open ndv via URL', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('manual-trigger-with-code.json');

			await n8n.canvas.addNode(EDIT_FIELDS_SET_NODE_NAME, { closeNDV: false });
			const ndvUrl = n8n.page.url();

			await n8n.page.keyboard.press('Escape');
			await n8n.canvas.waitForWorkflowSaved();

			await expect(n8n.ndv.container).toBeHidden();

			await n8n.page.goto(ndvUrl);

			await expect(n8n.ndv.container).toBeVisible();
		});

		test('should open show warning and drop nodeId from URL if it contained an unknown nodeId', async ({
			n8n,
		}) => {
			await n8n.start.fromImportedWorkflow('manual-trigger-with-code.json');

			await n8n.canvas.addNode(EDIT_FIELDS_SET_NODE_NAME, { closeNDV: false });
			const ndvUrl = n8n.page.url();

			await n8n.page.keyboard.press('Escape');
			await n8n.canvas.waitForWorkflowSaved();

			await expect(n8n.ndv.container).toBeHidden();

			await n8n.page.goto(ndvUrl + 'thisMessesUpTheNodeId');

			await expect(n8n.notifications.getWarningNotifications()).toBeVisible();

			const urlWithoutNodeId = ndvUrl.split('/').slice(0, -1).join('/');
			expect(n8n.page.url()).toBe(urlWithoutNodeId);
		});

		test('should load existing workflow when navigating with ?new=true', async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();

			// Create and save a workflow with a node
			const workflowName = 'Test Existing Workflow';
			await n8n.canvas.setWorkflowName(workflowName);
			await n8n.canvas.addNode(SCHEDULE_TRIGGER_NODE_NAME, { closeNDV: true });
			await n8n.canvas.waitForWorkflowSaved();

			// Get the workflow ID from the URL
			const workflowId = n8n.canvas.getWorkflowIdFromUrl();
			expect(workflowId).toBeTruthy();

			// Navigate to the workflow with ?new=true query parameter
			// janitor-disable-next-line no-raw-editor-navigation -- test exercises ?new=true URL routing directly; loader awaited below
			await n8n.page.goto(`/workflow/${workflowId}?new=true`);

			// Wait for the canvas to load
			await expect(n8n.canvas.getNodeViewLoader()).not.toBeAttached();

			// Verify the existing workflow was loaded (not a blank canvas)
			await expect(n8n.canvas.getWorkflowName()).toHaveAttribute('title', workflowName);

			// Verify the previously added node is present
			const scheduleNode = n8n.canvas.nodeByName(SCHEDULE_TRIGGER_NODE_NAME);
			await expect(scheduleNode).toBeVisible();
		});
	},
);
