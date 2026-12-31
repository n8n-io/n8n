import type { Locator } from '@playwright/test';

import { test, expect } from '../../../../../fixtures/base';
import type { n8nPage } from '../../../../../pages/n8nPage';

const WORKFLOW_FIXTURE = 'Simple_chain_4nodes.json';
const UNKNOWN_NODE_FIXTURE = 'Canvas-unknown-node-type-fixture.json';
const AGENT_FIXTURE = 'Canvas-agent-unconnected-model-fixture.json';
const MISSING_INPUT_FIXTURE = 'Canvas-missing-input-port-fixture.json';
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
/** The width that the positioning code uses for an agent node. */
const AGENT_NODE_WIDTH = 224;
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
			await n8n.canvas.waitForCanvasZoomSettled();
			const zoom = await n8n.canvas.getCanvasZoomLevel();
			expect((await getBox(n8n, 'AI Agent')).width / zoom).toBeCloseTo(AGENT_NODE_WIDTH, 0);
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

		test.describe('on a workflow', () => {
			const ALL_NODES = ['Manual', 'Set', 'Wait', 'Set1'];

			test.beforeEach(async ({ n8n }) => {
				await n8n.start.fromImportedWorkflow(WORKFLOW_FIXTURE);
				await n8n.canvas.clickZoomToFitButton();
				await n8n.canvas.waitForCanvasZoomSettled();
				await n8n.canvas.deselectAll();
			});

			async function expectSelected(n8n: n8nPage, selected: string[]) {
				for (const name of ALL_NODES) {
					const node = n8n.canvas.nodeByName(name);
					if (selected.includes(name)) await expect(node, name).toHaveClass(/selected/);
					else await expect(node, name).not.toHaveClass(/selected/);
				}
			}

			/** The part of the input handle that lies on the node. */
			async function getInputHandleOnNode(n8n: n8nPage, nodeName: string): Promise<Point> {
				const handle = await getLocatorBox(n8n.canvas.getNodeInputHandle(nodeName));
				return {
					x: handle.x + handle.width * INPUT_HANDLE_PART_ON_NODE,
					y: handle.y + handle.height / 2,
				};
			}

			test('should select nodes with the mouse and the keyboard', async ({ n8n }) => {
				await test.step('should select nodes with a selection box drag', async () => {
					const first = await getBox(n8n, 'Set');
					const last = await getBox(n8n, 'Set1');

					await drag(
						n8n,
						{ x: first.x - SELECTION_MARGIN, y: first.y - SELECTION_MARGIN },
						{
							x: last.x + last.width + SELECTION_MARGIN,
							y: last.y + last.height + SELECTION_MARGIN,
						},
					);

					await expectSelected(n8n, ['Set', 'Wait', 'Set1']);
				});

				await test.step('should select/deselect all nodes', async () => {
					await n8n.canvas.deselectAll();
					await expectSelected(n8n, []);
					await n8n.canvas.selectAll();
					await expectSelected(n8n, ALL_NODES);
				});

				await test.step('should select only the clicked node of a selection of nodes', async () => {
					const centre = await getCentre(n8n.canvas.nodeByName('Wait'));

					await n8n.page.mouse.click(
						Math.round(centre.x) + SUBPIXEL_OFFSET,
						Math.round(centre.y) + SUBPIXEL_OFFSET,
					);

					await expectSelected(n8n, ['Wait']);
				});

				await test.step('should select nodes using arrow keys', async () => {
					await n8n.canvas.navigateNodesWithArrows('left');
					await expectSelected(n8n, ['Set']);
					await n8n.canvas.navigateNodesWithArrows('right');
					await expectSelected(n8n, ['Wait']);
				});

				await test.step('should select nodes using shift and arrow keys', async () => {
					await n8n.canvas.extendSelectionWithArrows('left');
					await expectSelected(n8n, ['Manual', 'Set', 'Wait']);
				});

				await test.step('should not move a node with a drag from its input handle', async () => {
					await n8n.canvas.deselectAll();
					const before = await getBox(n8n, 'Wait');
					const from = await getInputHandleOnNode(n8n, 'Wait');

					await drag(n8n, from, { x: from.x + DRAG_DISTANCE, y: from.y + DRAG_DISTANCE });

					expect(await getBox(n8n, 'Wait')).toEqual(before);
				});
			});

			// Vue Flow 1 also selected only this node: the browser sends a click to the node
			test('should select only the node when a drag from its input handle ends on the node', async ({
				n8n,
			}) => {
				await n8n.canvas.selectAll();
				await expectSelected(n8n, ALL_NODES);

				await drag(
					n8n,
					await getInputHandleOnNode(n8n, 'Wait'),
					await getCentre(n8n.canvas.nodeByName('Wait')),
				);

				await expectSelected(n8n, ['Wait']);
			});

			test('should move the view with the wheel, a drag and the minimap', async ({ n8n }) => {
				const minimap = n8n.canvas.getMinimap();

				await test.step('should show the minimap for slow steps of a mouse wheel', async () => {
					const pane = await getLocatorBox(n8n.canvas.canvasPane());
					await n8n.page.mouse.move(pane.x + pane.width / 2, pane.y + SELECTION_MARGIN);
					await expect(minimap).toBeHidden();

					await n8n.page.mouse.wheel(0, WHEEL_STEP);
					// The second step must come after the end of the wheel pan of the first step
					// eslint-disable-next-line playwright/no-wait-for-timeout
					await n8n.page.waitForTimeout(WHEEL_STEP_PAUSE);
					await n8n.page.mouse.wheel(0, WHEEL_STEP);

					await expect(minimap).toBeVisible();
				});

				await test.step('should pan the canvas by drag and show the minimap while panning', async () => {
					await expect(minimap).toBeHidden();
					const before = await getBox(n8n, 'Manual');

					await panWithSpaceDrag(n8n, DRAG_DISTANCE, DRAG_DISTANCE, async () => {
						await expect(minimap).toBeVisible();
					});

					const after = await getBox(n8n, 'Manual');
					expect(after.x - before.x).toBeCloseTo(DRAG_DISTANCE, -1);
					expect(after.y - before.y).toBeCloseTo(DRAG_DISTANCE, -1);
				});

				await test.step('should move the view with a drag in the minimap', async () => {
					await minimap.hover();
					await expect(minimap).toBeVisible();
					const from = await getCentre(minimap);
					const before = await getBox(n8n, 'Manual');

					await drag(n8n, from, { x: from.x + MINIMAP_DRAG_DISTANCE, y: from.y });

					const after = await getBox(n8n, 'Manual');
					// A drag to the right in the minimap moves the view to the right, so the nodes move left.
					// The view moves by more than the drag, because the minimap is smaller than the canvas.
					expect(before.x - after.x).toBeGreaterThan(MINIMAP_DRAG_DISTANCE);
				});

				await test.step('should hide the minimap after the pan', async () => {
					await n8n.canvas.getZoomInButton().hover();
					await expect(minimap).toBeHidden();
				});

				await test.step('should keep the view when a node outside the view takes focus', async () => {
					await n8n.canvas.clickZoomToFitButton();
					await n8n.canvas.waitForCanvasZoomSettled();
					for (let step = 0; step < ZOOM_IN_STEPS; step++) {
						await n8n.canvas.clickZoomInButton();
						await n8n.canvas.waitForCanvasZoomSettled();
					}
					await expect(n8n.canvas.nodeByName('Set1')).not.toBeInViewport();
					const before = await getBox(n8n, 'Wait');

					await n8n.canvas.focusNode('Set1');

					expect(await getBox(n8n, 'Wait')).toEqual(before);
				});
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

			test('should connect two nodes by drag after a click on an output handle', async ({
				n8n,
			}) => {
				await expect(n8n.canvas.canvasNodePlusEndpointByName('Set')).not.toBeAttached();
				await n8n.canvas.getNodeOutputHandle('Set').click();
				await expect(n8n.canvas.nodeCreator.getRoot()).toBeVisible();
				await n8n.canvas.nodeCreator.close();
				await expect(n8n.canvas.nodeCreator.getRoot()).toBeHidden();

				await n8n.canvas.connectNodesByDrag('Manual', 'Wait');

				await expect(n8n.canvas.connectionBetweenNodes('Manual', 'Wait')).toBeAttached();
			});
		});
	},
);
