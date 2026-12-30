import { test, expect } from '../../../fixtures/base';

test.describe(
	'Canvas Node Actions',
	{
		annotation: [{ type: 'owner', description: 'Core Application' }],
	},
	() => {
		test('should search and add nodes with a trigger, with an action and without a connection', async ({
			n8n,
		}) => {
			await n8n.start.fromBlankCanvas();

			await test.step('should search and add Jira node with trigger', async () => {
				await n8n.canvas.addNode('Jira Software', { trigger: 'On issue created', closeNDV: true });

				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(1);
				await expect(n8n.canvas.nodeByName('Jira Trigger')).toBeVisible();
			});

			await test.step('should search and add Linear node with action', async () => {
				await n8n.canvas.addNode('Linear', { action: 'Create an issue', closeNDV: true });

				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);
				await expect(n8n.canvas.nodeConnections()).toHaveCount(1);
				await expect(n8n.canvas.nodeByName('Create an issue')).toBeVisible();
			});

			await test.step('should add disconnected node when nothing selected', async () => {
				await n8n.canvas.deselectAll();
				await n8n.canvas.addNode('Code', { action: 'Code in JavaScript', closeNDV: true });

				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(3);
				await expect(n8n.canvas.nodeConnections()).toHaveCount(1);
			});
		});
	},
);
