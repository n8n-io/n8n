import { test, expect } from '../../../fixtures/base';
import type { TestRequirements } from '../../../Types';
import simpleWorkflow from '../../../workflows/Manual_wait_set.json';
import chainWorkflow from '../../../workflows/Simple_chain_4nodes.json';

test.describe(
	'Demo reimport',
	{
		annotation: [{ type: 'owner', description: 'Core Application' }],
	},
	() => {
		const previewRequirements: TestRequirements = {
			config: { settings: { previewMode: true } },
		};

		test.describe('Workflow reimport — connections and layout', () => {
			test.beforeEach(async ({ setupRequirements }) => {
				await setupRequirements(previewRequirements);
			});

			test('should show the imported workflow after each import', async ({ n8n }) => {
				await n8n.demo.goto();

				await test.step('can import template', async () => {
					await n8n.demo.importWorkflow(simpleWorkflow);
					await expect(n8n.canvas.getCanvasNodes()).toHaveCount(3);
					await expect(n8n.canvas.nodeConnections()).toHaveCount(2);
					await expect(n8n.notifications.getNotificationByTitleOrContent(/./)).toHaveCount(0);
				});

				await test.step('should show correct connections when switching to a different workflow', async () => {
					await n8n.demo.importWorkflow(chainWorkflow);
					await expect(n8n.canvas.getCanvasNodes()).toHaveCount(4);
					await expect(n8n.canvas.nodeConnections()).toHaveCount(3);
				});

				await test.step('should show all nodes in viewport after reimport (fitView)', async () => {
					for (const name of ['Manual', 'Set', 'Wait', 'Set1']) {
						await expect(n8n.canvas.nodeByName(name)).toBeInViewport({ ratio: 1 });
					}
				});

				await test.step('should preserve connections when same workflow is reimported', async () => {
					const firstNode = await n8n.canvas.nodeByName('Manual').elementHandle();
					await n8n.demo.importWorkflow(chainWorkflow);
					// The reimport replaces the nodes, so the old element must leave before the count
					await firstNode.waitForElementState('hidden');
					await expect(n8n.canvas.getCanvasNodes()).toHaveCount(4);
					await expect(n8n.canvas.nodeConnections()).toHaveCount(3);
				});
			});
		});
	},
);
