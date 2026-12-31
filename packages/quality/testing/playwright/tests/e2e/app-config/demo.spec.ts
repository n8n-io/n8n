import { test, expect } from '../../../fixtures/base';
import type { TestRequirements } from '../../../Types';
import workflowWithPinned from '../../../workflows/Webhook_set_pinned.json';

const requirements: TestRequirements = {
	config: {
		settings: {
			previewMode: true,
		},
	},
};

test.describe(
	'Demo',
	{
		annotation: [{ type: 'owner', description: 'Core Application' }],
	},
	() => {
		test.beforeEach(async ({ setupRequirements }) => {
			await setupRequirements(requirements);
		});

		test('can import workflow with pin data', async ({ n8n }) => {
			await n8n.demo.goto();
			await expect(n8n.canvas.canvasPane()).toBeVisible();
			await n8n.demo.importWorkflow(workflowWithPinned);
			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);
			await n8n.canvas.openNode('Webhook');
			await expect(n8n.ndv.outputPanel.getTableHeaders().first()).toContainText('headers');
			await expect(n8n.ndv.outputPanel.getTbodyCell(0, 3)).toContainText('dragons');
		});
	},
);
