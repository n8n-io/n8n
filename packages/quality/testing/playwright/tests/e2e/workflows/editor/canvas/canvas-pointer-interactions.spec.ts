import type { Locator } from '@playwright/test';

import { test, expect } from '../../../../../fixtures/base';
import type { n8nPage } from '../../../../../pages/n8nPage';

const WORKFLOW_FIXTURE = 'Simple_chain_4nodes.json';
const DRAG_DISTANCE = 120;
const DRAG_STEPS = 10;
const SELECTION_MARGIN = 40;
const MINIMAP_DRAG_DISTANCE = 20;

async function getLocatorBox(locator: Locator) {
	const box = await locator.boundingBox();
	if (!box) throw new Error(`${locator.toString()} is not visible`);
	return box;
}

async function getBox(n8n: n8nPage, nodeName: string) {
	return await getLocatorBox(n8n.canvas.nodeByName(nodeName));
}

/** Checks that only the renamed `Set` node is selected and that the edges of the chain are drawn. */
async function expectOnlySelectedWithEdges(n8n: n8nPage, renamedName: string) {
	await expect(n8n.canvas.nodeByName(renamedName)).toHaveClass(/selected/);
	for (const name of ['Manual', 'Wait', 'Set1']) {
		await expect(n8n.canvas.nodeByName(name)).not.toHaveClass(/selected/);
	}
	await expect(n8n.canvas.connectionBetweenNodes('Manual', renamedName)).toBeAttached();
	await expect(n8n.canvas.connectionBetweenNodes(renamedName, 'Wait')).toBeAttached();
	await expect(n8n.canvas.connectionBetweenNodes('Wait', 'Set1')).toBeAttached();
}

/** Pans with Space held, as a user does. Keeps the mouse button down until `beforeRelease` is done. */
async function panWithSpaceDrag(
	n8n: n8nPage,
	deltaX: number,
	deltaY: number,
	beforeRelease?: () => Promise<void>,
) {
	const pane = await getLocatorBox(n8n.canvas.canvasPane());
	const startX = pane.x + pane.width / 2;
	const startY = pane.y + SELECTION_MARGIN;

	await n8n.page.mouse.move(startX, startY);
	await n8n.page.keyboard.down('Space');
	await n8n.page.mouse.down();
	await n8n.page.mouse.move(startX + deltaX, startY + deltaY, { steps: DRAG_STEPS });
	await beforeRelease?.();
	await n8n.page.mouse.up();
	await n8n.page.keyboard.up('Space');
}

test.describe(
	'Canvas pointer interactions',
	{
		annotation: [{ type: 'owner', description: 'Core Application' }],
	},
	() => {
		test('should resize a sticky note', async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();
			await n8n.canvas.sticky.addSticky();
			const sticky = n8n.canvas.sticky.getStickies().first();
			await expect(sticky).toHaveCSS('width', '240px');

			const handle = n8n.canvas.sticky.getBottomRightResizeHandle(sticky);
			const box = await getLocatorBox(handle);
			const x = box.x + box.width / 2;
			const y = box.y + box.height / 2;

			await n8n.page.mouse.move(x, y);
			await n8n.page.mouse.down();
			await n8n.page.mouse.move(x + DRAG_DISTANCE, y + DRAG_DISTANCE, { steps: DRAG_STEPS });
			await n8n.page.mouse.up();

			await expect(sticky).not.toHaveCSS('width', '240px');
			await expect(sticky).not.toHaveCSS('height', '160px');
		});

		test.describe('on a workflow', () => {
			test.beforeEach(async ({ n8n }) => {
				await n8n.start.fromImportedWorkflow(WORKFLOW_FIXTURE);
				await n8n.canvas.clickZoomToFitButton();
				await n8n.canvas.deselectAll();
			});

			test('should select nodes with a selection box drag', async ({ n8n }) => {
				const first = await getBox(n8n, 'Set');
				const last = await getBox(n8n, 'Set1');

				await n8n.page.mouse.move(first.x - SELECTION_MARGIN, first.y - SELECTION_MARGIN);
				await n8n.page.mouse.down();
				await n8n.page.mouse.move(
					last.x + last.width + SELECTION_MARGIN,
					last.y + last.height + SELECTION_MARGIN,
					{ steps: DRAG_STEPS },
				);
				await n8n.page.mouse.up();

				for (const name of ['Set', 'Wait', 'Set1']) {
					await expect(n8n.canvas.nodeByName(name)).toHaveClass(/selected/);
				}
				await expect(n8n.canvas.nodeByName('Manual')).not.toHaveClass(/selected/);
			});

			test('should pan the canvas by drag and show the minimap while panning', async ({ n8n }) => {
				const before = await getBox(n8n, 'Manual');
				await expect(n8n.canvas.getMinimap()).toBeHidden();

				await panWithSpaceDrag(n8n, DRAG_DISTANCE, DRAG_DISTANCE, async () => {
					await expect(n8n.canvas.getMinimap()).toBeVisible();
				});

				const after = await getBox(n8n, 'Manual');
				expect(after.x - before.x).toBeCloseTo(DRAG_DISTANCE, -1);
				expect(after.y - before.y).toBeCloseTo(DRAG_DISTANCE, -1);

				await expect(n8n.canvas.getMinimap()).toBeHidden();
			});

			test('should move the view with a drag in the minimap', async ({ n8n }) => {
				await panWithSpaceDrag(n8n, DRAG_DISTANCE, DRAG_DISTANCE);

				const minimap = n8n.canvas.getMinimap();
				await minimap.hover();
				await expect(minimap).toBeVisible();
				const box = await getLocatorBox(minimap);
				const before = await getBox(n8n, 'Manual');
				const x = box.x + box.width / 2;
				const y = box.y + box.height / 2;

				await n8n.page.mouse.move(x, y);
				await n8n.page.mouse.down();
				await n8n.page.mouse.move(x + MINIMAP_DRAG_DISTANCE, y, { steps: DRAG_STEPS });
				await n8n.page.mouse.up();

				const after = await getBox(n8n, 'Manual');
				// A drag to the right in the minimap moves the view to the right, so the nodes move left.
				// The view moves by more than the drag, because the minimap is smaller than the canvas.
				expect(before.x - after.x).toBeGreaterThan(MINIMAP_DRAG_DISTANCE);
			});

			test('should render the background pattern', async ({ n8n }) => {
				await expect(n8n.canvas.getBackgroundPatternDots()).toBeAttached();
			});

			test('should keep a node selected with its edges after a rename and an execution', async ({
				n8n,
			}) => {
				await n8n.canvasComposer.renameNodeViaShortcut('Set', 'Renamed');

				await expectOnlySelectedWithEdges(n8n, 'Renamed');

				await n8n.canvas.clickExecuteWorkflowButton();
				await expect(
					n8n.notifications.getNotificationByTitleOrContent('Workflow executed successfully'),
				).toBeVisible();

				await expectOnlySelectedWithEdges(n8n, 'Renamed');
			});

			test('should open the node creator on a click on a connected output handle', async ({
				n8n,
			}) => {
				const handle = n8n.canvas.getNodeOutputHandle('Set');
				await expect(n8n.canvas.canvasNodePlusEndpointByName('Set')).not.toBeAttached();

				await handle.click();

				await expect(n8n.canvas.nodeCreator.getRoot()).toBeVisible();
			});
		});
	},
);
