import type { Locator } from '@playwright/test';

import { test, expect } from '../../../../../fixtures/base';
import type { n8nPage } from '../../../../../pages/n8nPage';

const WORKFLOW_FIXTURE = 'Simple_chain_4nodes.json';
const UNKNOWN_NODE_FIXTURE = 'Canvas-unknown-node-type-fixture.json';
const AGENT_FIXTURE = 'Canvas-agent-unconnected-model-fixture.json';
const MISSING_INPUT_FIXTURE = 'Canvas-missing-input-port-fixture.json';
const GROUPS_FIXTURE = 'Canvas-node-groups-fixture.json';
const GROUP_TITLE = 'Group 1';
const DRAG_DISTANCE = 120;
const DRAG_STEPS = 10;
const SELECTION_MARGIN = 40;
const MINIMAP_DRAG_DISTANCE = 20;
const WHEEL_STEP = 100;
/** A time in milliseconds that is longer than the time after which Vue Flow ends a wheel pan. */
const WHEEL_STEP_PAUSE = 300;
const ZOOM_IN_STEPS = 6;
/** A pointer position between two pixels, as on a display with a scale that is not a whole number. */
const SUBPIXEL_OFFSET = 0.5;
/** The part of the width of a main input handle, from its left side, that lies on its node. */
const INPUT_HANDLE_PART_ON_NODE = 0.75;
/** The distance below an input of an agent node to a point on the line to its plus button. */
const AGENT_INPUT_DROP_OFFSET = 30;
/** A point on a node, as parts of its size, that is nearer to the top centre than to the main input. */
const POINT_NEAR_TOP_CENTRE = { x: 0.4, y: 0.15 };

type Point = { x: number; y: number };

async function getLocatorBox(locator: Locator) {
	const box = await locator.boundingBox();
	if (!box) throw new Error(`${locator.toString()} is not visible`);
	return box;
}

async function getBox(n8n: n8nPage, nodeName: string) {
	return await getLocatorBox(n8n.canvas.nodeByName(nodeName));
}

async function getCentre(locator: Locator): Promise<Point> {
	const box = await getLocatorBox(locator);
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Drags with the mouse from one point to another point, as a user does. */
async function drag(n8n: n8nPage, from: Point, to: Point) {
	await n8n.page.mouse.move(from.x, from.y);
	await n8n.page.mouse.down();
	await n8n.page.mouse.move(to.x, to.y, { steps: DRAG_STEPS });
	await n8n.page.mouse.up();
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

		test('should draw the edges of a node of an unknown type', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow(UNKNOWN_NODE_FIXTURE);

			await expect(n8n.canvas.connectionBetweenNodes('Manual', 'Unknown')).toBeAttached();
			await expect(n8n.canvas.connectionBetweenNodes('Unknown', 'Set')).toBeAttached();
		});

		test('should connect an AI sub-node with a drop below an input of an agent', async ({
			n8n,
		}) => {
			await n8n.start.fromImportedWorkflow(AGENT_FIXTURE);
			await n8n.canvas.clickZoomToFitButton();
			const from = await getCentre(n8n.canvas.getNodeOutputHandle('Chat Model'));
			const input = await getCentre(
				n8n.canvas.getNodeInputHandleByType('AI Agent', 'ai_languageModel'),
			);

			await drag(n8n, from, { x: input.x, y: input.y + AGENT_INPUT_DROP_OFFSET });

			await expect(n8n.canvas.connectionBetweenNodes('Chat Model', 'AI Agent')).toBeAttached();
		});

		test('should connect with a drop near the edge of an input that the node does not have', async ({
			n8n,
		}) => {
			await n8n.start.fromImportedWorkflow(MISSING_INPUT_FIXTURE);
			await n8n.canvas.clickZoomToFitButton();
			await expect(n8n.canvas.connectionBetweenNodes('Manual', 'Target')).toBeAttached();
			const from = await getCentre(n8n.canvas.getNodeOutputHandle('Source'));
			const target = await getBox(n8n, 'Target');

			await drag(n8n, from, {
				x: target.x + target.width * POINT_NEAR_TOP_CENTRE.x,
				y: target.y + target.height * POINT_NEAR_TOP_CENTRE.y,
			});

			await expect(n8n.canvas.connectionBetweenNodes('Source', 'Target')).toBeAttached();
		});

		test('should keep a group selected when a selection box covers its nodes again', async ({
			n8n,
		}) => {
			await n8n.start.fromImportedWorkflow(GROUPS_FIXTURE);
			await n8n.canvas.clickZoomToFitButton();
			await n8n.canvas.selectNodes(['Set A', 'Set B']);
			await n8n.canvas.selectionToolbar.groupButton().click();
			await n8n.canvas.deselectAll();
			const first = await getBox(n8n, 'Set A');
			const last = await getBox(n8n, 'Set B');
			// The box contains the two nodes of the group, but not the title bar above them
			const margin = SELECTION_MARGIN / 2;
			const from = { x: first.x - margin, y: first.y + first.height + SELECTION_MARGIN };
			const to = { x: last.x + last.width + margin, y: first.y - margin };

			// A group with all its nodes selected shows the selection as one element
			for (const attempt of ['first', 'second']) {
				await drag(n8n, from, to);

				await expect(n8n.canvas.getNodeGroupByTitle(GROUP_TITLE), `${attempt} box`).toHaveClass(
					/selected/,
				);
			}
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

			test('should show the minimap for slow steps of a mouse wheel', async ({ n8n }) => {
				const pane = await getLocatorBox(n8n.canvas.canvasPane());
				await n8n.page.mouse.move(pane.x + pane.width / 2, pane.y + SELECTION_MARGIN);
				await expect(n8n.canvas.getMinimap()).toBeHidden();

				await n8n.page.mouse.wheel(0, WHEEL_STEP);
				// The second step must come after the end of the wheel pan of the first step
				// eslint-disable-next-line playwright/no-wait-for-timeout
				await n8n.page.waitForTimeout(WHEEL_STEP_PAUSE);
				await n8n.page.mouse.wheel(0, WHEEL_STEP);

				await expect(n8n.canvas.getMinimap()).toBeVisible();
			});

			test('should keep the view when a node outside the view takes focus', async ({ n8n }) => {
				for (let step = 0; step < ZOOM_IN_STEPS; step++) {
					await n8n.canvas.clickZoomInButton();
					await n8n.canvas.waitForCanvasZoomSettled();
				}
				await expect(n8n.canvas.nodeByName('Set1')).not.toBeInViewport();
				const before = await getBox(n8n, 'Wait');

				await n8n.canvas.focusNode('Set1');

				expect(await getBox(n8n, 'Wait')).toEqual(before);
			});

			test('should select only the clicked node of a selection of nodes', async ({ n8n }) => {
				await n8n.canvas.selectAll();
				for (const name of ['Manual', 'Set', 'Wait', 'Set1']) {
					await expect(n8n.canvas.nodeByName(name)).toHaveClass(/selected/);
				}
				const centre = await getCentre(n8n.canvas.nodeByName('Wait'));

				await n8n.page.mouse.click(
					Math.round(centre.x) + SUBPIXEL_OFFSET,
					Math.round(centre.y) + SUBPIXEL_OFFSET,
				);

				await expect(n8n.canvas.nodeByName('Wait')).toHaveClass(/selected/);
				for (const name of ['Manual', 'Set', 'Set1']) {
					await expect(n8n.canvas.nodeByName(name)).not.toHaveClass(/selected/);
				}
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

			test('should connect two nodes by drag after a click on an output handle', async ({
				n8n,
			}) => {
				await n8n.canvas.getNodeOutputHandle('Set').click();
				await expect(n8n.canvas.nodeCreator.getRoot()).toBeVisible();
				await n8n.canvas.nodeCreator.close();
				await expect(n8n.canvas.nodeCreator.getRoot()).toBeHidden();

				await n8n.canvas.connectNodesByDrag('Manual', 'Wait');

				await expect(n8n.canvas.connectionBetweenNodes('Manual', 'Wait')).toBeAttached();
			});

			test('should not move a node with a drag from its input handle', async ({ n8n }) => {
				const before = await getBox(n8n, 'Wait');
				const handle = await getLocatorBox(n8n.canvas.getNodeInputHandle('Wait'));
				const from = {
					x: handle.x + handle.width * INPUT_HANDLE_PART_ON_NODE,
					y: handle.y + handle.height / 2,
				};

				await drag(n8n, from, { x: from.x + DRAG_DISTANCE, y: from.y + DRAG_DISTANCE });

				expect(await getBox(n8n, 'Wait')).toEqual(before);
			});

			// Vue Flow 1 also selected only this node: the browser sends a click to the node
			test('should select only the node when a drag from its input handle ends on the node', async ({
				n8n,
			}) => {
				await n8n.canvas.selectAll();
				const handle = await getLocatorBox(n8n.canvas.getNodeInputHandle('Wait'));
				const from = {
					x: handle.x + handle.width * INPUT_HANDLE_PART_ON_NODE,
					y: handle.y + handle.height / 2,
				};

				await drag(n8n, from, await getCentre(n8n.canvas.nodeByName('Wait')));

				await expect(n8n.canvas.nodeByName('Wait')).toHaveClass(/selected/);
				for (const name of ['Manual', 'Set', 'Set1']) {
					await expect(n8n.canvas.nodeByName(name)).not.toHaveClass(/selected/);
				}
			});
		});
	},
);
