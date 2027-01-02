import { test, expect } from '../../../../../fixtures/base';

test.describe(
	'NDV Floating Nodes Navigation',
	{
		annotation: [{ type: 'owner', description: 'NODES' }],
	},
	() => {
		test('should traverse floating nodes with mouse', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('Floating_Nodes.json');

			await test.step('should have the floating nodes in correct order', async () => {
				for (const [node, inputs] of [
					['Merge', ['Edit Fields1', 'Edit Fields0']],
					['Merge1', ['Edit Fields0', 'Edit Fields1']],
				] as const) {
					await n8n.canvas.openNode(node);

					await expect(n8n.ndv.getFloatingNodeByPosition('inputMain')).toHaveCount(2);
					await n8n.ndv.verifyFloatingNodeName('inputMain', inputs[0], 0);
					await n8n.ndv.verifyFloatingNodeName('inputMain', inputs[1], 1);

					await n8n.ndv.close();
				}
			});

			await n8n.canvas.getCanvasNodes().first().dblclick();
			await expect(n8n.ndv.container).toBeVisible();

			await expect(n8n.ndv.getFloatingNodeByPosition('inputMain')).toBeHidden();
			await expect(n8n.ndv.getFloatingNodeByPosition('outputMain')).toBeVisible();
			for (let i = 0; i < 4; i++) {
				await n8n.ndv.clickFloatingNodeByPosition('outputMain');
				await expect(n8n.ndv.getFloatingNodeByPosition('inputMain')).toBeVisible();
				await expect(n8n.ndv.getFloatingNodeByPosition('outputMain')).toBeVisible();

				await n8n.ndv.close();
				await expect(n8n.canvas.getSelectedNodes()).toHaveCount(1);

				await n8n.canvas.getSelectedNodes().first().dblclick();
				await expect(n8n.ndv.container).toBeVisible();
			}

			await n8n.ndv.clickFloatingNodeByPosition('outputMain');
			await expect(n8n.ndv.getFloatingNodeByPosition('inputMain')).toBeVisible();

			for (let i = 0; i < 4; i++) {
				await n8n.ndv.clickFloatingNodeByPosition('inputMain');
				await expect(n8n.ndv.getFloatingNodeByPosition('outputMain')).toBeVisible();
				await expect(n8n.ndv.getFloatingNodeByPosition('inputMain')).toBeVisible();
			}

			await n8n.ndv.clickFloatingNodeByPosition('inputMain');
			await expect(n8n.ndv.getFloatingNodeByPosition('inputMain')).toBeHidden();
			await expect(n8n.ndv.getFloatingNodeByPosition('inputSub')).toBeHidden();
			await expect(n8n.ndv.getFloatingNodeByPosition('outputSub')).toBeHidden();

			await n8n.ndv.close();
			await expect(n8n.canvas.getSelectedNodes()).toHaveCount(1);
		});

		test('should connect floating sub-nodes', async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();
			await n8n.canvas.addNode('AI Agent', { closeNDV: false });
			await expect(n8n.ndv.container).toBeVisible();

			// No other spec creates a credential for this model, so the node cannot select one
			await n8n.ndv.connectAISubNode('ai_languageModel', 'Mistral Cloud Chat Model');
			await expect(n8n.ndv.getNodesWithIssues()).toHaveCount(1);
			await n8n.ndv.connectAISubNode('ai_memory', 'Redis Chat Memory');
			await expect(n8n.ndv.getNodesWithIssues()).toHaveCount(2);
			await n8n.ndv.connectAISubNode('ai_tool', 'HTTP Request Tool');
			await expect(n8n.ndv.getNodesWithIssues()).toHaveCount(3);
		});
	},
);
