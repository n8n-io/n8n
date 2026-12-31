import { test, expect } from '../../../../../fixtures/base';
import type { n8nPage } from '../../../../../pages/n8nPage';

const FIRST_NODE = 'Edit Fields0';
const SUBWORKFLOW_NODE = 'Call My Sub-workflow';

test.describe(
	'Subworkflow Extraction',
	{
		annotation: [{ type: 'owner', description: 'Core Application' }],
	},
	() => {
		async function executeSuccessfully(n8n: n8nPage) {
			await n8n.workflowComposer.executeWorkflowAndWaitForNotification(
				'Workflow executed successfully',
			);
		}

		async function submitExtraction(n8n: n8nPage) {
			await n8n.canvas.clickContextMenuAction('extract_sub_workflow');
			await n8n.canvas.convertToSubworkflowModal.waitForModal();
			await n8n.canvas.convertToSubworkflowModal.clickSubmitButton();
			await n8n.canvas.convertToSubworkflowModal.waitForClose();
			await expect(n8n.canvas.nodeByName(SUBWORKFLOW_NODE)).toBeVisible();
		}

		test('should extract nodes, succeed execution, and undo successfully', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('Subworkflow-extraction-workflow.json');
			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(7);
			await n8n.canvas.clickZoomToFitButton();
			await executeSuccessfully(n8n);
			await n8n.canvas.deselectAll();

			await test.step('should extract a single node', async () => {
				await n8n.canvas.rightClickNode(FIRST_NODE);
				await expect(n8n.canvas.getContextMenuItem('extract_sub_workflow')).toBeVisible();
				await submitExtraction(n8n);
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(7);
				await expect(n8n.canvas.nodeByName(FIRST_NODE)).toBeHidden();
				await executeSuccessfully(n8n);

				await n8n.canvas.hitUndo();
				await expect(n8n.canvas.nodeByName(FIRST_NODE)).toBeVisible();
				await expect(n8n.canvas.nodeByName(SUBWORKFLOW_NODE)).toBeHidden();
				await executeSuccessfully(n8n);
			});

			await test.step('should extract all nodes besides trigger', async () => {
				await n8n.canvas.nodeByName(FIRST_NODE).click();
				await n8n.canvas.extendSelectionWithArrows('right');
				await n8n.canvas.rightClickNode(FIRST_NODE);
				await submitExtraction(n8n);
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);
				await executeSuccessfully(n8n);

				await n8n.canvas.hitUndo();
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(7);
				await executeSuccessfully(n8n);
			});
		});

		test.describe('disconnected branch extraction (ADO-4679)', () => {
			test.beforeEach(async ({ n8n }) => {
				await n8n.start.fromImportedWorkflow('Subworkflow-extraction-disconnected.json');

				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(4);
				await n8n.canvas.clickZoomToFitButton();
			});

			test('should extract a disconnected branch and connect it properly', async ({ n8n }) => {
				await n8n.canvas.nodeByName('Edit Fields Disconnected 1').click();
				await n8n.canvas.extendSelectionWithArrows('right');

				await n8n.canvas.rightClickNode('Edit Fields Disconnected 1');
				await n8n.canvas.clickContextMenuAction('extract_sub_workflow');
				await n8n.canvas.convertToSubworkflowModal.waitForModal();
				await n8n.canvas.convertToSubworkflowModal.clickSubmitButton();
				await n8n.canvas.convertToSubworkflowModal.waitForClose();

				const executeWorkflowNode = n8n.canvas.getCanvasNodes().filter({
					hasText: 'Call My Sub-workflow',
				});
				await expect(executeWorkflowNode).toHaveCount(1);

				await n8n.canvas.nodeByName('Call My Sub-workflow').waitFor({ state: 'visible' });
				await n8n.canvas.connectNodesByDrag(
					"When clicking 'Execute workflow'",
					'Call My Sub-workflow',
				);

				await n8n.workflowComposer.executeWorkflowAndWaitForNotification(
					'Workflow executed successfully',
				);

				await n8n.canvas.openNode('Call My Sub-workflow');
				await expect(n8n.ndv.outputPanel.getTbodyCell(0, 0)).toContainText('lal');
				await n8n.ndv.close();
			});
		});
	},
);
