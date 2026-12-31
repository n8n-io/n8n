import { MANUAL_TRIGGER_NODE_DISPLAY_NAME } from '../../../config/constants';
import { test, expect } from '../../../fixtures/base';

test.describe(
	'Node Creator Navigation',
	{
		annotation: [{ type: 'owner', description: 'NODES' }],
	},
	() => {
		test.beforeEach(async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();
		});

		test('should check correct view panels after adding manual trigger', async ({ n8n }) => {
			await n8n.canvas.clickCanvasPlusButton();
			await expect(n8n.canvas.nodeCreator.getTriggerText()).toBeVisible();
			await n8n.canvas.nodeCreator.close();

			await n8n.canvas.addNode('Manual Trigger');
			await expect(n8n.canvas.getCanvasPlusButton()).toBeHidden();

			await n8n.canvas.clickNodePlusEndpoint(MANUAL_TRIGGER_NODE_DISPLAY_NAME);
			await expect(n8n.canvas.nodeCreator.getNextText()).toBeVisible();

			await test.step('should add a Send and Wait for Response node', async () => {
				await n8n.canvas.nodeCreator.navigateToSubcategory('Human review');
				await n8n.canvas.nodeCreator.selectItem('Slack');
				await n8n.ndv.setupHelper.setParameter('operation', 'Send and Wait for Response');
				await n8n.ndv.close();
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);
			});
		});
	},
);
