import fs from 'fs';

import { test, expect } from '../../../../../fixtures/base';
import type { n8nPage } from '../../../../../pages/n8nPage';
import { resolveFromRoot } from '../../../../../utils/path-helper';

const WORKFLOW_FIXTURE = 'Simple_chain_4nodes.json';
const CHAIN = [
	['Manual', 'Set'],
	['Set', 'Wait'],
	['Wait', 'Set1'],
];

test.describe(
	'Undo/Redo',
	{
		annotation: [{ type: 'owner', description: 'Context' }],
	},
	() => {
		/** Does an action, then undo, redo and undo. The last undo restores the start state for the next step. */
		async function expectUndoable(
			n8n: n8nPage,
			steps: {
				expectBefore: () => Promise<void>;
				act: () => Promise<void>;
				expectAfter: () => Promise<void>;
			},
		) {
			await steps.expectBefore();
			await steps.act();
			await steps.expectAfter();

			await n8n.canvas.hitUndo();
			await steps.expectBefore();

			await n8n.canvas.hitRedo();
			await steps.expectAfter();

			await n8n.canvas.hitUndo();
			await steps.expectBefore();
		}

		test('should undo/redo deleting and moving nodes and deleting a connection', async ({
			n8n,
		}) => {
			await n8n.start.fromImportedWorkflow(WORKFLOW_FIXTURE);
			await n8n.canvas.clickZoomToFitButton();

			const expectCounts = async (nodes: number, connections: number) => {
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(nodes);
				await expect(n8n.canvas.nodeConnections()).toHaveCount(connections);
			};
			const expectFullChain = async () => {
				await expectCounts(4, 3);
				for (const [source, target] of CHAIN) {
					await expect(n8n.canvas.connectionBetweenNodes(source, target)).toBeAttached();
				}
			};

			await test.step('deleting a node with the context menu', async () => {
				await expectUndoable(n8n, {
					expectBefore: expectFullChain,
					act: async () => await n8n.canvas.deleteNodeFromContextMenu('Set1'),
					expectAfter: async () => {
						await expectCounts(3, 2);
						await expect(n8n.canvas.nodeByName('Set1')).toBeHidden();
					},
				});
			});

			await test.step('deleting a node with the keyboard shortcut', async () => {
				await expectUndoable(n8n, {
					expectBefore: expectFullChain,
					act: async () => {
						await n8n.canvas.nodeByName('Set1').click();
						await n8n.page.keyboard.press('Backspace');
					},
					expectAfter: async () => {
						await expectCounts(3, 2);
						await expect(n8n.canvas.nodeByName('Set1')).toBeHidden();
					},
				});
			});

			await test.step('deleting a node between two connected nodes', async () => {
				await expectUndoable(n8n, {
					expectBefore: expectFullChain,
					act: async () => {
						await n8n.canvas.nodeByName('Set').click();
						await n8n.page.keyboard.press('Backspace');
					},
					expectAfter: async () => {
						await expectCounts(3, 2);
						await expect(n8n.canvas.connectionBetweenNodes('Manual', 'Wait')).toBeAttached();
					},
				});
			});

			await test.step('moving a node', async () => {
				const before = await n8n.canvas.getNodePosition('Set1');

				await expectUndoable(n8n, {
					expectBefore: async () => {
						await expect(async () => {
							const { x, y } = await n8n.canvas.getNodePosition('Set1');
							expect(x).toBeCloseTo(before.x, 1);
							expect(y).toBeCloseTo(before.y, 1);
						}).toPass();
					},
					act: async () => await n8n.canvas.dragNodeToRelativePosition('Set1', 50, 150),
					expectAfter: async () => {
						await expect(async () => {
							const { x, y } = await n8n.canvas.getNodePosition('Set1');
							expect(x).toBeGreaterThan(before.x);
							expect(y).toBeGreaterThan(before.y);
						}).toPass();
					},
				});
			});

			await test.step('deleting a connection', async () => {
				await expectUndoable(n8n, {
					expectBefore: expectFullChain,
					act: async () => await n8n.canvas.deleteConnectionBetweenNodes('Set', 'Wait'),
					expectAfter: async () => {
						await expectCounts(4, 2);
						await expect(n8n.canvas.connectionBetweenNodes('Set', 'Wait')).not.toBeAttached();
					},
				});
			});

			await test.step('deleting the whole workflow with the keyboard shortcut', async () => {
				await expectUndoable(n8n, {
					expectBefore: expectFullChain,
					act: async () => await n8n.canvas.hitDeleteAllNodes(),
					expectAfter: async () => await expectCounts(0, 0),
				});
			});

			await test.step('deleting the whole workflow with the context menu', async () => {
				await expectUndoable(n8n, {
					expectBefore: expectFullChain,
					act: async () => {
						await n8n.canvas.deselectAll();
						await n8n.canvas.canvasPane().click({ button: 'right', position: { x: 10, y: 10 } });
						await n8n.canvas.getContextMenuItem('select_all').click();
						await n8n.canvas.deleteNodeFromContextMenu('Wait');
					},
					expectAfter: async () => await expectCounts(0, 0),
				});
			});
		});

		test('should undo/redo disabling and duplicating nodes', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow(WORKFLOW_FIXTURE);
			await n8n.canvas.clickZoomToFitButton();

			const expectDisabled = async (count: number) =>
				await expect(n8n.canvas.disabledNodes()).toHaveCount(count);
			const expectCounts = async (nodes: number, connections: number) => {
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(nodes);
				await expect(n8n.canvas.nodeConnections()).toHaveCount(connections);
			};

			await test.step('disabling a node with the context menu', async () => {
				await expectUndoable(n8n, {
					expectBefore: async () => await expectDisabled(0),
					act: async () => await n8n.canvas.disableNodeFromContextMenu('Set'),
					expectAfter: async () => await expectDisabled(1),
				});
			});

			await test.step('disabling a node with the keyboard shortcut', async () => {
				await expectUndoable(n8n, {
					expectBefore: async () => await expectDisabled(0),
					act: async () => await n8n.canvas.toggleNodeEnabled('Set'),
					expectAfter: async () => await expectDisabled(1),
				});
			});

			await test.step('enabling a disabled node with the context menu', async () => {
				await n8n.canvas.toggleNodeEnabled('Set');
				await expectDisabled(1);
				await n8n.canvas.disableNodeFromContextMenu('Set');
				await expectDisabled(0);
			});

			await test.step('disabling multiple nodes', async () => {
				await expectUndoable(n8n, {
					expectBefore: async () => await expectDisabled(0),
					act: async () => {
						await n8n.canvas.selectAll();
						await n8n.page.keyboard.press('d');
					},
					expectAfter: async () => await expectDisabled(4),
				});
			});

			await test.step('disabling multiple nodes with the context menu', async () => {
				await expectUndoable(n8n, {
					expectBefore: async () => await expectDisabled(0),
					act: async () => {
						await n8n.canvas.selectAll();
						await n8n.canvas.disableNodeFromContextMenu('Set');
					},
					expectAfter: async () => await expectDisabled(4),
				});
			});

			await test.step('not undoing while the NDV is open', async () => {
				await n8n.canvas.deselectAll();
				await n8n.canvas.toggleNodeEnabled('Set');
				await expectDisabled(1);

				await n8n.canvas.openNode('Set');
				await n8n.canvas.hitUndo();
				await n8n.ndv.close();
				await expectDisabled(1);

				await n8n.canvas.hitUndo();
				await expectDisabled(0);
			});

			await test.step('duplicating a node with the context menu', async () => {
				await n8n.canvas.deselectAll();
				await expectUndoable(n8n, {
					expectBefore: async () => await expectCounts(4, 3),
					act: async () => await n8n.canvas.duplicateNode('Set'),
					expectAfter: async () => await expectCounts(5, 3),
				});
			});

			await test.step('duplicating multiple nodes with the keyboard shortcut', async () => {
				await expectUndoable(n8n, {
					expectBefore: async () => await expectCounts(4, 3),
					act: async () => {
						await n8n.canvas.selectAll();
						await n8n.canvas.duplicateSelectedNodes();
					},
					// A workflow has only one Manual Trigger, so that node has no copy
					expectAfter: async () => await expectCounts(7, 5),
				});
			});
		});

		test('should be able to copy and paste pinned data nodes in workflows with dynamic Switch node', async ({
			n8n,
		}) => {
			await n8n.start.fromBlankCanvas();
			const workflowJson = fs.readFileSync(
				resolveFromRoot('workflows', 'Test_workflow_form_switch.json'),
				'utf-8',
			);

			await n8n.canvas.canvasPane().click();
			await n8n.clipboard.paste(workflowJson);
			await n8n.canvas.clickZoomToFitButton();

			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);
			await expect(n8n.canvas.nodeConnections()).toHaveCount(1);
			await expect(n8n.canvas.getNodeInputHandles('Switch')).toHaveCount(1);

			// Wait for clipboard paste throttling
			await n8n.page.waitForTimeout(1000);

			await n8n.canvas.canvasPane().click();
			await n8n.clipboard.paste(workflowJson);

			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(4);
			await expect(n8n.canvas.nodeConnections()).toHaveCount(2);

			await n8n.canvas.hitUndo();

			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);
			await expect(n8n.canvas.nodeConnections()).toHaveCount(1);
			await expect(n8n.canvas.getNodeInputHandles('Switch')).toHaveCount(1);
		});
	},
);
