import type { IWorkflowBase } from 'n8n-workflow';

import {
	MANUAL_TRIGGER_NODE_NAME,
	SWITCH_NODE_NAME,
	EDIT_FIELDS_SET_NODE_NAME,
	CODE_NODE_NAME,
} from '../../../../../config/constants';
import { test, expect } from '../../../../../fixtures/base';

const TRIGGER = 'Manual';
const PASS_THROUGH = { jsCode: 'return $input.all();' };

function node(
	name: string,
	type: string,
	typeVersion: number,
	position: [number, number],
	parameters = {},
) {
	return { id: name, name, type, typeVersion, position, parameters };
}

const UNCONNECTED_MERGE_WORKFLOW: Partial<IWorkflowBase> = {
	name: 'Unconnected merge',
	nodes: [
		node(TRIGGER, 'n8n-nodes-base.manualTrigger', 1, [0, 0]),
		node('Edit Fields', 'n8n-nodes-base.set', 3.4, [220, -160]),
		node('Edit Fields1', 'n8n-nodes-base.set', 3.4, [220, 160]),
		node('Merge', 'n8n-nodes-base.merge', 3.2, [500, 0]),
	],
	connections: {
		[TRIGGER]: { main: [[{ node: 'Edit Fields', type: 'main', index: 0 }]] },
	},
	settings: { executionOrder: 'v1' },
};

const CODE_CHAIN_WORKFLOW: Partial<IWorkflowBase> = {
	name: 'Code chain',
	nodes: [
		node(TRIGGER, 'n8n-nodes-base.manualTrigger', 1, [0, 0]),
		node('Code 1', 'n8n-nodes-base.code', 2, [220, 0], PASS_THROUGH),
		node('Code 2', 'n8n-nodes-base.code', 2, [440, 0], PASS_THROUGH),
		node('Code 3', 'n8n-nodes-base.code', 2, [660, 0], PASS_THROUGH),
	],
	connections: {
		[TRIGGER]: { main: [[{ node: 'Code 1', type: 'main', index: 0 }]] },
		'Code 1': { main: [[{ node: 'Code 2', type: 'main', index: 0 }]] },
		'Code 2': { main: [[{ node: 'Code 3', type: 'main', index: 0 }]] },
	},
	settings: { executionOrder: 'v1' },
};

test.describe(
	'Canvas Node Manipulation and Navigation',
	{
		annotation: [{ type: 'owner', description: 'Core Application' }],
	},
	() => {
		test('should add switch node and test connections', async ({ n8n }) => {
			const editFieldsNodes = ['Edit Fields', 'Edit Fields1'];
			await n8n.start.fromBlankCanvas();
			await n8n.canvas.addNode(MANUAL_TRIGGER_NODE_NAME);
			await n8n.canvas.addNode(SWITCH_NODE_NAME);

			for (let i = 0; i < editFieldsNodes.length; i++) {
				await n8n.ndv.clickNodeParameterButton('Add Routing Rule');
			}

			await n8n.ndv.close();

			for (let i = 0; i < editFieldsNodes.length; i++) {
				await n8n.canvas.clickNodePlusEndpoint(SWITCH_NODE_NAME);
				await expect(n8n.canvas.nodeCreatorSearchBar()).toBeVisible();
				await n8n.canvas.fillNodeCreatorSearchBar(EDIT_FIELDS_SET_NODE_NAME);
				await n8n.canvas.clickNodeCreatorItemName(EDIT_FIELDS_SET_NODE_NAME);
				await n8n.page.keyboard.press('Escape');
				await n8n.canvas.clickZoomToFitButton();
			}

			for (const nodeName of editFieldsNodes) {
				await expect(n8n.canvas.connectionBetweenNodes(SWITCH_NODE_NAME, nodeName)).toBeAttached();
			}

			await n8n.canvas.waitForWorkflowSaved();
			const workflowId = n8n.canvas.getWorkflowIdFromUrl();
			await expect
				.poll(async () => (await n8n.api.workflows.getWorkflow(workflowId)).nodes.length)
				.toBe(editFieldsNodes.length + 2);

			await n8n.canvasComposer.reloadAndWaitForCanvas();

			for (const nodeName of editFieldsNodes) {
				await expect(n8n.canvas.connectionBetweenNodes(SWITCH_NODE_NAME, nodeName)).toBeAttached();
			}
		});

		test('should add merge node and test connections', async ({ n8n }) => {
			const { id } = await n8n.api.workflows.createWorkflow(UNCONNECTED_MERGE_WORKFLOW);
			await n8n.start.fromExistingWorkflow(id);
			await n8n.canvas.clickZoomToFitButton();
			await n8n.canvas.waitForCanvasZoomSettled();

			const connections = [
				{ source: TRIGGER, target: 'Edit Fields1', input: 0 },
				{ source: 'Edit Fields', target: 'Merge', input: 0 },
				{ source: 'Edit Fields1', target: 'Merge', input: 1 },
			];
			const checkConnections = async () => {
				for (const { source, target } of connections) {
					await expect(n8n.canvas.connectionBetweenNodes(source, target)).toBeAttached();
				}
			};

			for (const { source, target, input } of connections) {
				await n8n.canvas.connectNodesByDrag(source, target, 0, input);
				await expect(n8n.canvas.connectionBetweenNodes(source, target)).toBeAttached();
			}

			await expect
				.poll(async () => (await n8n.api.workflows.getWorkflow(id)).connections)
				.toMatchObject({
					[TRIGGER]: { main: [[{ node: 'Edit Fields' }, { node: 'Edit Fields1' }]] },
					'Edit Fields': { main: [[{ node: 'Merge', index: 0 }]] },
					'Edit Fields1': { main: [[{ node: 'Merge', index: 1 }]] },
				});

			await n8n.canvasComposer.reloadAndWaitForCanvas();
			await checkConnections();

			await n8n.canvas.clickExecuteWorkflowButton();
			await expect(n8n.canvas.stopExecutionButton()).toBeHidden();

			await expect(
				n8n.canvas.getConnectionLabelBetweenNodes('Edit Fields1', 'Merge'),
			).toContainText('1 item');
			await expect(n8n.canvas.getNodeOutputHandle('Merge')).toContainText('2 items');
		});

		test('should add nodes and check execution success', async ({ n8n }) => {
			const edgeCount = 3;
			const { id } = await n8n.api.workflows.createWorkflow(CODE_CHAIN_WORKFLOW);
			await n8n.start.fromExistingWorkflow(id);
			await n8n.canvas.clickZoomToFitButton();

			await n8n.canvas.clickExecuteWorkflowButton();
			await expect(n8n.canvas.stopExecutionButton()).toBeHidden();

			await expect(n8n.canvas.getSuccessEdges()).toHaveCount(edgeCount);
			await expect(n8n.canvas.getAllNodeSuccessIndicators()).toHaveCount(edgeCount + 1);
			await expect(n8n.canvas.getCanvasHandlePlusWrapperByName('Code 3')).toHaveAttribute(
				'data-plus-type',
				'success',
			);

			await n8n.canvas.nodeByName('Code 3').click();
			await n8n.canvas.addNode(CODE_NODE_NAME, { action: 'Code in JavaScript', closeNDV: true });
			await n8n.canvas.clickZoomToFitButton();

			await expect(
				n8n.canvas.getCanvasHandlePlusWrapperByName('Code in JavaScript'),
			).not.toHaveAttribute('data-plus-type', 'success');

			await expect(n8n.canvas.getSuccessEdges()).toHaveCount(edgeCount + 1);
			await expect(n8n.canvas.getAllNodeSuccessIndicators()).toHaveCount(edgeCount + 1);
		});
	},
);
