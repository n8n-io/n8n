import { MANUAL_TRIGGER_NODE_DISPLAY_NAME } from '../../../config/constants';
import { test, expect } from '../../../fixtures/base';

test.describe(
	'Node Creator Actions',
	{
		annotation: [{ type: 'owner', description: 'NODES' }],
	},
	() => {
		test.beforeEach(async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();
		});

		test('should search through actions and confirm added action', async ({ n8n }) => {
			await n8n.canvas.clickCanvasPlusButton();
			await n8n.canvas.nodeCreator.searchFor('ftp');
			await n8n.canvas.nodeCreator.selectItem('FTP');

			await expect(n8n.canvas.nodeCreator.getActiveSubcategory()).toContainText('FTP');
			await expect(n8n.canvas.nodeCreator.getNodeItems().nth(1)).toBeVisible();
			await n8n.canvas.nodeCreator.clearSearch();
			await n8n.canvas.nodeCreator.searchFor('rename');
			await n8n.canvas.nodeCreator.selectItem('Rename');

			await expect(n8n.ndv.container).toBeVisible();
			await n8n.page.keyboard.press('Escape');

			// An action node on a blank canvas also adds a connected manual trigger
			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);
			await expect(n8n.canvas.nodeByName(MANUAL_TRIGGER_NODE_DISPLAY_NAME)).toBeVisible();
			await expect(n8n.canvas.nodeConnections()).toHaveCount(1);
		});

		test('should show multiple actions for multi-action nodes', async ({ n8n }) => {
			await n8n.canvas.nodeCreator.open();
			await n8n.canvas.nodeCreator.searchFor('OpenWeatherMap');
			await n8n.canvas.nodeCreator.selectItem('OpenWeatherMap');

			await expect(n8n.canvas.nodeCreator.getActiveSubcategory()).toContainText('OpenWeatherMap');
			await expect(n8n.canvas.nodeCreator.getNodeItems().first()).toBeVisible();
			await expect(n8n.canvas.nodeCreator.getNodeItems().nth(1)).toBeVisible();

			await n8n.canvas.nodeCreator.getNodeItems().first().click();
			await n8n.page.keyboard.press('Escape');
			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);
		});
	},
);
