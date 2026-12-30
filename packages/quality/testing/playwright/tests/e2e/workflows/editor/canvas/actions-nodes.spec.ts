import {
	MANUAL_TRIGGER_NODE_NAME,
	MANUAL_TRIGGER_NODE_DISPLAY_NAME,
	CODE_NODE_NAME,
	HTTP_REQUEST_NODE_NAME,
	CODE_NODE_DISPLAY_NAME,
} from '../../../../../config/constants';
import { test, expect } from '../../../../../fixtures/base';

test.describe(
	'Canvas Actions',
	{
		annotation: [{ type: 'owner', description: 'Core Application' }],
	},
	() => {
		test.beforeEach(async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();
		});

		test('should add a connected node using plus endpoint', async ({ n8n }) => {
			await n8n.canvas.addNode(MANUAL_TRIGGER_NODE_NAME);
			await n8n.canvas.clickNodePlusEndpoint(MANUAL_TRIGGER_NODE_DISPLAY_NAME);
			await n8n.canvas.fillNodeCreatorSearchBar(CODE_NODE_NAME);
			await n8n.page.keyboard.press('Enter');
			await n8n.canvas.clickNodeCreatorItemName(CODE_NODE_DISPLAY_NAME);
			await n8n.page.keyboard.press('Enter');

			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);
			await expect(n8n.canvas.nodeConnections()).toHaveCount(1);
		});

		test('should drag a category and then a node from the node creator', async ({ n8n }) => {
			await n8n.canvas.addNode(MANUAL_TRIGGER_NODE_NAME);
			await n8n.canvas.clickNodePlusEndpoint(MANUAL_TRIGGER_NODE_DISPLAY_NAME);
			await n8n.canvas.fillNodeCreatorSearchBar(CODE_NODE_NAME);
			const dropTarget = { targetPosition: { x: 100, y: 100 } };

			await test.step('should open a category when trying to drag and drop it on the canvas', async () => {
				await n8n.canvas
					.nodeCreatorActionItems()
					.first()
					.dragTo(n8n.canvas.canvasPane(), dropTarget);

				await expect(n8n.canvas.nodeCreatorCategoryItems()).toHaveCount(1);
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(1);
				await expect(n8n.canvas.nodeConnections()).toHaveCount(0);
			});

			await test.step('should add a connected node dragging from node creator', async () => {
				await n8n.canvas
					.nodeCreatorSubItem(CODE_NODE_DISPLAY_NAME)
					.dragTo(n8n.canvas.canvasPane(), dropTarget);

				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);
				await expect(n8n.canvas.nodeConnections()).toHaveCount(1);
			});
		});

		test('should add node between two connected nodes', async ({ n8n }) => {
			await n8n.canvas.addNode(MANUAL_TRIGGER_NODE_NAME);
			await n8n.canvas.nodeByName(MANUAL_TRIGGER_NODE_DISPLAY_NAME).click();
			await n8n.canvas.addNode(CODE_NODE_NAME, { action: 'Code in JavaScript', closeNDV: true });

			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);
			await expect(n8n.canvas.nodeConnections()).toHaveCount(1);

			await n8n.canvas.addNodeBetweenNodes(
				MANUAL_TRIGGER_NODE_DISPLAY_NAME,
				CODE_NODE_DISPLAY_NAME,
				HTTP_REQUEST_NODE_NAME,
			);

			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(3);
			await expect(n8n.canvas.nodeConnections()).toHaveCount(2);
		});

		test('should execute, disable, enable and delete a node with the hover actions', async ({
			n8n,
		}) => {
			await n8n.canvas.addNode(MANUAL_TRIGGER_NODE_NAME);
			await n8n.canvas.deselectAll();

			await test.step('should execute node', async () => {
				await n8n.canvas.executeNode(MANUAL_TRIGGER_NODE_DISPLAY_NAME);

				await expect(
					n8n.notifications.getNotificationByTitle('Node executed successfully'),
				).toHaveCount(1);
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(1);
				await expect(n8n.canvas.selectedNodes()).toHaveCount(0);
				await n8n.notifications.closeNotificationByText('Node executed successfully');
			});

			await n8n.canvas.addNode(CODE_NODE_NAME, { action: 'Code in JavaScript', closeNDV: true });
			await n8n.canvas.deselectAll();

			await test.step('should disable and enable node', async () => {
				const disableButton = n8n.canvas.nodeDisableButton(CODE_NODE_DISPLAY_NAME);
				await disableButton.click();

				await expect(n8n.canvas.disabledNodes()).toHaveCount(1);
				await expect(n8n.canvas.selectedNodes()).toHaveCount(0);

				await disableButton.click();

				await expect(n8n.canvas.disabledNodes()).toHaveCount(0);
				await expect(n8n.canvas.selectedNodes()).toHaveCount(0);
			});

			await test.step('should delete node', async () => {
				await n8n.canvas.deleteNodeByName(CODE_NODE_DISPLAY_NAME);

				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(1);
				await expect(n8n.canvas.nodeByName(MANUAL_TRIGGER_NODE_DISPLAY_NAME)).toBeVisible();
			});
		});
	},
);
