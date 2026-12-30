import { test, expect } from '../../../../../fixtures/base';
import type { n8nPage } from '../../../../../pages/n8nPage';

const WORKFLOW_FIXTURE = 'Simple_chain_4nodes.json';
const LAST_NODE = 'Set1';
const DEFAULT_ZOOM_FACTOR = 1;
/** One click on a zoom button changes the zoom by this factor. */
const ZOOM_STEP = 1.2;
const ZOOM_PRECISION = 2;
const ZOOM_IN_CLICKS = 9;

test.describe(
	'Canvas Zoom Functionality',
	{
		annotation: [{ type: 'owner', description: 'Core Application' }],
	},
	() => {
		const expectZoomLevel = async (n8n: n8nPage, expected: number) => {
			await expect(async () => {
				expect(await n8n.canvas.getCanvasZoomLevel()).toBeCloseTo(expected, ZOOM_PRECISION);
			}).toPass({ timeout: 5000 });
		};

		test('should zoom in, reset, zoom out and zoom to fit', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow(WORKFLOW_FIXTURE);
			await n8n.canvas.waitForCanvasZoomSettled();
			await expect(n8n.canvas.getZoomInButton()).toBeVisible();

			await test.step('should reset zoom on keyboard shortcut', async () => {
				await n8n.canvas.clickZoomInButton();
				await n8n.page.keyboard.press('0');
				await expectZoomLevel(n8n, DEFAULT_ZOOM_FACTOR);
			});

			await test.step('should zoom in', async () => {
				await n8n.canvas.clickZoomInButton();
				await expectZoomLevel(n8n, ZOOM_STEP);
				await n8n.canvas.clickZoomInButton();
				await expectZoomLevel(n8n, ZOOM_STEP ** 2);
			});

			await test.step('should zoom out', async () => {
				await n8n.page.keyboard.press('0');
				await expectZoomLevel(n8n, DEFAULT_ZOOM_FACTOR);
				await n8n.canvas.clickZoomOutButton();
				await expectZoomLevel(n8n, 1 / ZOOM_STEP);
				await n8n.canvas.clickZoomOutButton();
				await expectZoomLevel(n8n, 1 / ZOOM_STEP ** 2);
			});

			await test.step('should zoom to fit', async () => {
				for (let click = 0; click < ZOOM_IN_CLICKS; click++) {
					await n8n.canvas.clickZoomInButton();
					await n8n.canvas.waitForCanvasZoomSettled();
				}
				await expect(n8n.canvas.nodeByName(LAST_NODE)).not.toBeInViewport();

				await n8n.canvas.clickZoomToFitButton();
				await expect(n8n.canvas.nodeByName(LAST_NODE)).toBeInViewport();
			});
		});

		test('should rename a node with the shortcut and the context menu', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('manual-trigger-with-code.json');

			await test.step('should not allow empty strings for node names', async () => {
				await n8n.canvas.nodeByName('Code').click();
				await n8n.page.keyboard.press('F2');
				await expect(n8n.canvas.getRenamePrompt()).toBeVisible();
				await n8n.page.keyboard.press('Backspace');
				await n8n.page.keyboard.press('Enter');
				await expect(n8n.canvas.getRenamePrompt()).toContainText('Invalid Name');
			});

			await test.step('should allow typing space while holding Shift in rename dialog', async () => {
				await n8n.page.keyboard.type('X:');
				await n8n.page.keyboard.press('Shift+Space');
				await n8n.page.keyboard.type('Y');
				await expect(n8n.canvas.getRenameInput()).toHaveValue('X: Y');

				await n8n.page.keyboard.press('Enter');
				await expect(n8n.canvas.nodeByName('X: Y')).toBeAttached();
			});

			await test.step('should rename node with the context menu', async () => {
				await n8n.canvas.rightClickNode('X: Y');
				await n8n.canvas.getContextMenuItem('rename').click();
				await expect(n8n.canvas.getRenamePrompt()).toBeVisible();
				await n8n.page.keyboard.type('Something different');
				await n8n.page.keyboard.press('Enter');
				await expect(n8n.canvas.nodeByName('Something different')).toBeAttached();
			});
		});

		test('should preserve connections after rename & node-view switch', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('manual-trigger-with-code.json');
			await n8n.workflowComposer.executeWorkflowAndWaitForNotification(
				'Workflow executed successfully',
			);
			await expect(n8n.canvas.stopExecutionButton()).toBeHidden();

			await n8n.canvas.openExecutions();
			await expect(n8n.executions.getSuccessfulExecutionItems()).toHaveCount(1);

			await n8n.canvas.clickEditorTab();
			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);

			const saved = n8n.canvas.waitForSaveWorkflowCompleted();
			await n8n.canvasComposer.renameNodeViaShortcut('Code', 'Something else');
			await expect(n8n.canvas.nodeByName('Something else')).toBeAttached();
			await saved;

			await n8n.canvasComposer.reloadAndWaitForCanvas();

			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);
			await expect(n8n.canvas.nodeByName('Something else')).toBeVisible();
			await expect(n8n.canvas.nodeConnections()).toHaveCount(1);
		});
	},
);
