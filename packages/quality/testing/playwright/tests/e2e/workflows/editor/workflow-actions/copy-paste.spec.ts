import fs from 'fs';

import { test, expect } from '../../../../../fixtures/base';
import { resolveFromRoot } from '../../../../../utils/path-helper';

test.describe(
	'Workflow Copy Paste',
	{
		annotation: [{ type: 'owner', description: 'Core Application' }],
	},
	() => {
		test('should copy nodes, paste nodes and undo/redo the paste', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('manual-trigger-with-code.json');
			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);
			await expect(n8n.canvas.nodeConnections()).toHaveCount(1);

			await test.step('should copy nodes', async () => {
				const copiedWorkflow = await n8n.canvasComposer.getWorkflowFromClipboard();

				expect(copiedWorkflow.nodes).toHaveLength(2);
				expect(copiedWorkflow.nodes).toEqual(
					expect.arrayContaining([
						expect.objectContaining({ type: 'n8n-nodes-base.manualTrigger' }),
						expect.objectContaining({ type: 'n8n-nodes-base.code' }),
					]),
				);
			});

			const expectPasted = async () => {
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(7);
				await expect(n8n.canvas.nodeConnections()).toHaveCount(6);
				await expect(
					n8n.canvas.connectionBetweenNodes('Schedule Trigger', 'Old version Switch Node'),
				).toBeAttached();
				await expect(
					n8n.canvas.connectionBetweenNodes('Loop Over Items', 'Replace Me'),
				).toBeAttached();
			};

			await test.step('should paste nodes (both current and old node versions)', async () => {
				const workflowJson = fs.readFileSync(
					resolveFromRoot('workflows', 'Test_workflow-actions_paste-data.json'),
					'utf-8',
				);

				await n8n.canvas.deselectAll();
				await n8n.clipboard.paste(workflowJson);
				await expectPasted();
			});

			await test.step('should undo/redo pasting nodes', async () => {
				await n8n.canvas.hitUndo();
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);
				await expect(n8n.canvas.nodeConnections()).toHaveCount(1);

				await n8n.canvas.hitRedo();
				await expectPasted();
			});
		});
	},
);
