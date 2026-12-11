import {
	getLeftMostNode,
	getTopMostNode,
	getRightMostNode,
	getBottomMostNode,
	getNodesGroupSize,
	generateOffsets,
	getGenericHints,
	getNewNodePosition,
	getNodeViewTab,
	isPastableWorkflowText,
	readClipboardTextIfGranted,
	updateViewportToContainNodes,
	DEFAULT_NODE_SIZE,
	snapPositionToGrid,
	snapToGrid,
	calculateNodeSize,
	getNodeSizeFromPorts,
	GRID_SIZE,
	NODE_X_SPACING,
	HORIZONTAL_NODE_STEP,
	NODE_Y_SPACING,
	doRectsOverlap,
	isPositionBlocked,
	getNextNodeSlot,
} from './nodeViewUtils';
import type { INode, INodeTypeDescription, INodeExecutionData, Workflow } from 'n8n-workflow';
import type { INodeUi, XYPosition } from '@/Interface';
import { NodeConnectionTypes, NodeHelpers, SEND_AND_WAIT_OPERATION } from 'n8n-workflow';

import { describe, it, expect, beforeEach } from 'vitest';
import { mock, type MockProxy } from 'vitest-mock-extended';
import { SET_NODE_TYPE, STICKY_NODE_TYPE } from '@/app/constants';
import { createTestNode } from '@/__tests__/mocks';
import type { GraphNode } from '@vue-flow/core';
import { v4 as uuid } from 'uuid';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { MAIN_HEADER_TABS } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import type { RouteLocation } from 'vue-router';

describe('getGenericHints', () => {
	let mockWorkflowNode: MockProxy<INode>;
	let mockNode: MockProxy<INodeUi>;
	let mockNodeType: MockProxy<INodeTypeDescription>;
	let mockNodeOutputData: INodeExecutionData[];
	let mockWorkflow: MockProxy<Workflow>;
	let hasMultipleInputItems: boolean;
	let hasNodeRun: boolean;

	beforeEach(() => {
		const pinia = createTestingPinia({});
		setActivePinia(pinia);

		mockWorkflowNode = mock<INode>();
		mockNode = mock<INodeUi>({ type: 'test' });
		mockNodeType = mock<INodeTypeDescription>();
		mockNodeOutputData = [];
		mockWorkflow = mock<Workflow>();

		hasMultipleInputItems = false;
		hasNodeRun = false;
	});

	it('should return a limit reached hint if node output data reaches the limit', () => {
		mockWorkflowNode.parameters.limit = 5;
		mockNodeOutputData = Array(5).fill({ json: {} });
		hasNodeRun = true;

		const hints = getGenericHints({
			workflowNode: mockWorkflowNode,
			node: mockNode,
			nodeType: mockNodeType,
			nodeOutputData: mockNodeOutputData,
			hasMultipleInputItems,
			hasNodeRun,
			getNodeByName: () => null,
			connections: {},
		});

		expect(hints).toEqual([
			{
				message:
					"Limit of 5 items reached. There may be more items that aren't being returned. Tweak the 'Return All' or 'Limit' parameters to access more items.",
				location: 'outputPane',
				whenToDisplay: 'afterExecution',
			},
		]);
	});

	it('should return an Execute Once hint if operation is list-like and Execute Once is not set', () => {
		mockWorkflowNode.parameters.operation = 'getAll';
		hasMultipleInputItems = true;
		mockWorkflow.getNode.mockReturnValue({ executeOnce: false } as unknown as INode);

		const hints = getGenericHints({
			workflowNode: mockWorkflowNode,
			node: mockNode,
			nodeType: mockNodeType,
			nodeOutputData: mockNodeOutputData,
			hasMultipleInputItems,
			hasNodeRun,
			getNodeByName: () => null,
			connections: {},
		});

		expect(hints).toEqual([
			{
				message:
					'This node runs multiple times, once for each input item. Use ‘Execute Once’ in the node settings if you want to run it only once.',
				location: 'outputPane',
			},
		]);
	});

	it('should return a hint for expression in field name if found in Set node', () => {
		mockNode.type = 'n8n-nodes-base.set';
		mockNode.parameters.mode = 'manual';
		mockNodeType.properties = [];

		vi.spyOn(NodeHelpers, 'getNodeParameters').mockReturnValue({
			assignments: {
				assignments: [
					{
						id: 'xxxxx',
						name: '=',
						value: '',
						type: 'string',
					},
				],
			},
			options: {},
		});

		const hints = getGenericHints({
			workflowNode: mockWorkflowNode,
			node: mockNode,
			nodeType: mockNodeType,
			nodeOutputData: mockNodeOutputData,
			hasMultipleInputItems,
			hasNodeRun,
			getNodeByName: () => null,
			connections: {},
		});

		expect(hints).toEqual([
			{
				message:
					"An expression is used in 'Fields to Set' in field 1, did you mean to use it in the value instead?",
				whenToDisplay: 'beforeExecution',
				location: 'outputPane',
			},
		]);
	});

	it('should list all fields with an expression in the name if found in Set node', () => {
		mockNode.type = 'n8n-nodes-base.set';
		mockNode.parameters.mode = 'manual';
		mockNodeType.properties = [];

		vi.spyOn(NodeHelpers, 'getNodeParameters').mockReturnValue({
			assignments: {
				assignments: [
					{ id: 'a', name: '=', value: '', type: 'string' },
					{ id: 'b', name: 'name', value: '', type: 'string' },
					{ id: 'c', name: '=', value: '', type: 'string' },
				],
			},
			options: {},
		});

		const hints = getGenericHints({
			workflowNode: mockWorkflowNode,
			node: mockNode,
			nodeType: mockNodeType,
			nodeOutputData: mockNodeOutputData,
			hasMultipleInputItems,
			hasNodeRun,
			getNodeByName: () => null,
			connections: {},
		});

		expect(hints).toEqual([
			{
				message:
					"An expression is used in 'Fields to Set' in fields 1, 3, did you mean to use it in the value instead?",
				whenToDisplay: 'beforeExecution',
				location: 'outputPane',
			},
		]);
	});

	it('should return Split In Batches setup hints if loop is not set up correctly', () => {
		mockNode.type = 'n8n-nodes-base.splitInBatches';
		mockWorkflow.getChildNodes.mockReturnValue([]);

		const hints = getGenericHints({
			workflowNode: mockWorkflowNode,
			node: mockNode,
			nodeType: mockNodeType,
			nodeOutputData: mockNodeOutputData,
			hasMultipleInputItems,
			hasNodeRun,
			getNodeByName: () => null,
			connections: {},
		});

		expect(hints).toEqual([
			{
				message: "No nodes connected to the 'loop' output of this node",
				whenToDisplay: 'beforeExecution',
				location: 'outputPane',
			},
		]);
	});

	it('should return an hint for tool nodes without AI expressions', () => {
		mockNode.type = 'custom-tool-node';
		hasNodeRun = true;
		mockWorkflowNode.parameters = { param1: 'staticValue' };

		const hints = getGenericHints({
			workflowNode: mockWorkflowNode,
			node: mockNode,
			nodeType: mockNodeType,
			nodeOutputData: mockNodeOutputData,
			hasMultipleInputItems,
			hasNodeRun,
			getNodeByName: () => null,
			connections: {},
		});

		expect(hints).toEqual([
			{
				message:
					'No parameters are set up to be filled by AI. Click on the ✨ button next to a parameter to allow AI to set its value.',
				location: 'outputPane',
				whenToDisplay: 'afterExecution',
			},
		]);
	});

	it('should return a hint for sendAndWait operation with multiple input items', () => {
		hasMultipleInputItems = true;
		mockWorkflowNode.parameters.operation = SEND_AND_WAIT_OPERATION;
		mockWorkflow.getNode.mockReturnValue({ executeOnce: false } as unknown as INode);

		const hints = getGenericHints({
			workflowNode: mockWorkflowNode,
			node: mockNode,
			nodeType: mockNodeType,
			nodeOutputData: mockNodeOutputData,
			hasMultipleInputItems,
			hasNodeRun,
			getNodeByName: () => null,
			connections: {},
		});

		expect(hints).toEqual([
			{
				message: 'This action will run only once, for the first input item',
				location: 'outputPane',
			},
		]);
	});
});

describe('generateOffsets', () => {
	it('should return correct offsets for 0 nodes', () => {
		const result = generateOffsets(0, 96, NODE_Y_SPACING);
		expect(result).toEqual([]);
	});

	it('should return correct offsets for 1 node', () => {
		const result = generateOffsets(1, 96, NODE_Y_SPACING);
		expect(result).toEqual([0]);
	});

	it('should return correct offsets for 2 nodes', () => {
		const result = generateOffsets(2, 96, NODE_Y_SPACING);
		expect(result).toEqual([-96, 96]);
	});

	it('should return correct offsets for 3 nodes', () => {
		const result = generateOffsets(3, 96, NODE_Y_SPACING);
		expect(result).toEqual([-192, 0, 192]);
	});

	it('should return correct offsets for 4 nodes', () => {
		const result = generateOffsets(4, 96, NODE_Y_SPACING);
		expect(result).toEqual([-288, -96, 96, 288]);
	});

	it('should return correct offsets for large node count', () => {
		const result = generateOffsets(10, 96, NODE_Y_SPACING);
		expect(result).toEqual([-864, -672, -480, -288, -96, 96, 288, 480, 672, 864]);
	});

	it('should put two offsets half a node size and spacing away from 0', () => {
		const result = generateOffsets(2, 128, GRID_SIZE);
		expect(result).toEqual([-72, 72]);
	});
});

describe('getNextNodeSlot', () => {
	it('should place the node one NODE_X_SPACING gap past the right edge of the source', () => {
		const slot = getNextNodeSlot({
			source: { position: [32, 64], width: 224, handleOffset: 48 },
			target: { height: 96, handleOffset: 48 },
		});

		expect(slot).toEqual([32 + 224 + NODE_X_SPACING, 64]);
	});

	it('should line up the main handles of the source and the new node', () => {
		// 4-input Merge (160 high) followed by a default node
		const slot = getNextNodeSlot({
			source: { position: [0, 0], width: 96, handleOffset: 80 },
			target: { height: 96, handleOffset: 48 },
		});

		expect(slot).toEqual([224, 32]);
	});

	it.each([
		[2, [-96, 96]],
		[3, [-176, 16, 208]],
	])('should fan %s outputs by the height of the new node and NODE_Y_SPACING', (count, ys) => {
		// The source is 128 high for 3 outputs, so its handle line sits at 64
		const sourceHandleOffset = count === 3 ? 64 : 48;
		const slots = ys.map((_, index) =>
			getNextNodeSlot({
				source: { position: [0, 0], width: 96, handleOffset: sourceHandleOffset },
				target: { height: 96, handleOffset: 48 },
				fan: { index, count },
			}),
		);

		expect(slots).toEqual(ys.map((y) => [224, y]));
	});

	it('should not fan the node for an output index out of range', () => {
		const slot = getNextNodeSlot({
			source: { position: [0, 0], width: 96, handleOffset: 48 },
			target: { height: 96, handleOffset: 48 },
			fan: { index: 5, count: 2 },
		});

		expect(slot).toEqual([224, 0]);
	});
});

describe('snapPositionToGrid', () => {
	it('should snap position to grid', () => {
		const position: XYPosition = [105, 115];
		const snappedPosition = snapPositionToGrid(position);
		expect(snappedPosition).toEqual([112, 112]);
	});

	it('should snap a negative midpoint to the nearest grid line like snapToGrid', () => {
		const position: XYPosition = [-24, -24];
		const snappedPosition = snapPositionToGrid(position);
		expect(snappedPosition).toEqual([-16, -16]);
	});

	it('should not change position if already on grid', () => {
		const position: XYPosition = [96, 96];
		const snappedPosition = snapPositionToGrid(position);
		expect(snappedPosition).toEqual([96, 96]);
	});

	it('should handle negative positions', () => {
		const position: XYPosition = [-15, -25];
		const snappedPosition = snapPositionToGrid(position);
		expect(snappedPosition).toEqual([-16, -32]);
	});
});

describe('snapToGrid', () => {
	it('should return 0 and not -0 for a small negative value', () => {
		expect(snapToGrid(-8)).toBe(0);
	});

	it('should keep NaN', () => {
		expect(snapToGrid(Number.NaN)).toBeNaN();
	});
});

describe('getNewNodePosition', () => {
	it('should return the new position when there are no conflicts', () => {
		const nodes: INodeUi[] = [];
		const newPosition: XYPosition = [96, 96];
		const result = getNewNodePosition(nodes, newPosition);
		expect(result).toEqual([96, 96]);
	});

	it('should adjust the position to the closest grid size', () => {
		const nodes: INodeUi[] = [];
		const newPosition: XYPosition = [105, 115];
		const result = getNewNodePosition(nodes, newPosition);
		expect(result).toEqual([112, 112]);
	});

	it('should move the position to avoid conflicts', () => {
		const nodes: INodeUi[] = [createTestNode({ id: '1', position: [96, 96], type: SET_NODE_TYPE })];
		const newPosition: XYPosition = [96, 96];
		const result = getNewNodePosition(nodes, newPosition);
		expect(result).toEqual([240, 240]);
	});

	it('should move by at least one grid cell when the offset is smaller than half a cell', () => {
		const nodes: INodeUi[] = [createTestNode({ id: '1', position: [96, 96], type: SET_NODE_TYPE })];
		const newPosition: XYPosition = [96, 96];
		const result = getNewNodePosition(nodes, newPosition, { offset: [7, 7] });
		expect(result).toEqual([208, 208]);
	});

	it('should skip nodes in the conflict allowlist', () => {
		const nodes: INodeUi[] = [
			createTestNode({ id: '1', position: [96, 96], type: STICKY_NODE_TYPE }),
		];
		const newPosition: XYPosition = [96, 96];
		const result = getNewNodePosition(nodes, newPosition);
		expect(result).toEqual([96, 96]);
	});

	it('should use the provided move position to resolve conflicts', () => {
		const nodes: INodeUi[] = [createTestNode({ id: '1', position: [96, 96], type: SET_NODE_TYPE })];
		const newPosition: XYPosition = [96, 96];
		const movePosition: XYPosition = [48, 48];
		const result = getNewNodePosition(nodes, newPosition, {
			offset: movePosition,
		});
		expect(result).toEqual([240, 240]);
	});

	it('should handle multiple conflicts correctly', () => {
		const nodes: INodeUi[] = [
			createTestNode({ id: '1', position: [96, 96], type: SET_NODE_TYPE }),
			createTestNode({ id: '2', position: [144, 144], type: SET_NODE_TYPE }),
		];
		const newPosition: XYPosition = [96, 96];
		const result = getNewNodePosition(nodes, newPosition);
		expect(result).toEqual([288, 288]);
	});

	it('should test the new node against the full width of a wide node', () => {
		const nodes: INodeUi[] = [createTestNode({ id: '1', position: [0, 0], type: SET_NODE_TYPE })];
		const result = getNewNodePosition(nodes, [160, 0], {
			getNodeSize: () => [224, 96],
		});
		expect(result).toEqual([256, 96]);
	});

	it('should test the new node against the full height of a tall node', () => {
		const nodes: INodeUi[] = [
			createTestNode({ id: '1', position: [224, -96], type: SET_NODE_TYPE }),
		];
		const result = getNewNodePosition(nodes, [224, 96], {
			getNodeSize: () => [96, 224],
		});
		expect(result).toEqual([272, 144]);
	});

	it('should keep a wide new node at its position when no node is in its rectangle', () => {
		const nodes: INodeUi[] = [createTestNode({ id: '1', position: [0, 0], type: SET_NODE_TYPE })];
		const result = getNewNodePosition(nodes, [784, -48], { size: [1440, 96] });
		expect(result).toEqual([784, -48]);
	});

	it('should ignore a node with a position or size that is not a finite number', () => {
		const nodes: INodeUi[] = [
			createTestNode({ id: '1', position: [Number.NaN, 0], type: SET_NODE_TYPE }),
			createTestNode({ id: '2', position: [0, 0], type: SET_NODE_TYPE }),
		];
		const result = getNewNodePosition(nodes, [0, 0], {
			getNodeSize: (node) => (node.id === '2' ? [Infinity, 96] : DEFAULT_NODE_SIZE),
		});
		expect(result).toEqual([0, 0]);
	});
});

const testNodes: INode[] = [
	createTestNode({ id: 'a', position: [0, 0] }),
	createTestNode({ id: 'b', position: [96, 50] }),
	createTestNode({ id: 'c', position: [50, 96] }),
	createTestNode({ id: 'd', position: [-20, -10] }),
];

describe('getLeftMostNode', () => {
	it('should return the leftmost node', () => {
		const left = getLeftMostNode(testNodes);
		expect(left).toEqual(testNodes[3]);
	});

	it('should handle a single node', () => {
		const single = [testNodes[0]];
		expect(getLeftMostNode(single)).toEqual(testNodes[0]);
	});

	it('should handle nodes with equal positions', () => {
		const equalNodes: INode[] = [
			createTestNode({ id: 'x', position: [10, 20] }),
			createTestNode({ id: 'y', position: [10, 20] }),
		];
		expect(getLeftMostNode(equalNodes)).toEqual(equalNodes[0]);
	});
});

describe('getRightMostNode', () => {
	it('should return the rightmost node', () => {
		const right = getRightMostNode(testNodes);
		expect(right).toEqual(testNodes[1]);
	});

	it('should handle a single node', () => {
		const single = [testNodes[0]];
		expect(getRightMostNode(single)).toEqual(testNodes[0]);
	});

	it('should handle nodes with equal positions', () => {
		const equalNodes: INode[] = [
			createTestNode({ id: 'x', position: [10, 20] }),
			createTestNode({ id: 'y', position: [10, 20] }),
		];
		expect(getRightMostNode(equalNodes)).toEqual(equalNodes[0]);
	});
});

describe('getTopMostNode', () => {
	it('should return the topmost node', () => {
		const top = getTopMostNode(testNodes);
		expect(top).toEqual(testNodes[3]);
	});

	it('should handle a single node', () => {
		const single = [testNodes[0]];
		expect(getTopMostNode(single)).toEqual(testNodes[0]);
	});

	it('should handle nodes with equal positions', () => {
		const equalNodes: INode[] = [
			createTestNode({ id: 'x', position: [10, 20] }),
			createTestNode({ id: 'y', position: [10, 20] }),
		];
		expect(getTopMostNode(equalNodes)).toEqual(equalNodes[0]);
	});
});

describe('getBottomMostNode', () => {
	it('should return the bottommost node', () => {
		const bottom = getBottomMostNode(testNodes);
		expect(bottom).toEqual(testNodes[2]);
	});

	it('should handle a single node', () => {
		const single = [testNodes[0]];
		expect(getBottomMostNode(single)).toEqual(testNodes[0]);
	});

	it('should handle nodes with equal positions', () => {
		const equalNodes: INode[] = [
			createTestNode({ id: 'x', position: [10, 20] }),
			createTestNode({ id: 'y', position: [10, 20] }),
		];
		expect(getBottomMostNode(equalNodes)).toEqual(equalNodes[0]);
	});
});

describe('getNodesGroupSize', () => {
	it('calculates the group size correctly', () => {
		const [width, height] = getNodesGroupSize(testNodes);
		expect(width).toBe(Math.abs(96 - -20) + DEFAULT_NODE_SIZE[0]);
		expect(height).toBe(Math.abs(-10 - 96) + DEFAULT_NODE_SIZE[1]);
	});

	it('should handle a single node', () => {
		const single = [testNodes[0]];
		const [w, h] = getNodesGroupSize(single);
		expect(w).toBe(DEFAULT_NODE_SIZE[0]);
		expect(h).toBe(DEFAULT_NODE_SIZE[1]);
	});

	it('should handle nodes with equal positions', () => {
		const equalNodes: INode[] = [
			createTestNode({ id: 'x', position: [10, 20] }),
			createTestNode({ id: 'y', position: [10, 20] }),
		];
		const [we, he] = getNodesGroupSize(equalNodes);
		expect(we).toBe(DEFAULT_NODE_SIZE[0]);
		expect(he).toBe(DEFAULT_NODE_SIZE[1]);
	});

	it('should include the size of each node in the bounding box', () => {
		const nodes: INode[] = [
			createTestNode({ id: 'wide', position: [0, 0] }),
			createTestNode({ id: 'tall', position: [400, -96] }),
		];
		const sizes: Record<string, [number, number]> = { wide: [320, 128], tall: [96, 224] };
		const [width, height] = getNodesGroupSize(nodes, (node) => sizes[node.id]);
		expect(width).toBe(496);
		expect(height).toBe(224);
	});
});

describe('updateViewportToContainNodes', () => {
	it('should return the same viewport if given node is already in the viewport', () => {
		const result = updateViewportToContainNodes(
			{ x: 0, y: 0, zoom: 2 },
			{ width: 1000, height: 800 },
			[createTestGraphNode({ position: { x: 0, y: 0 }, dimensions: { width: 36, height: 36 } })],
			0,
		);

		expect(result).toEqual({ x: 0, y: 0, zoom: 2 });
	});

	it('should return updated viewport with minimal position change to include node outside northwest edge', () => {
		const result = updateViewportToContainNodes(
			{ x: 0, y: 0, zoom: 2 },
			{ width: 1000, height: 800 },
			[
				createTestGraphNode({
					position: { x: -10, y: -20 },
					dimensions: { width: 36, height: 36 },
				}),
			],
			0,
		);

		expect(result).toEqual({ x: 20, y: 40, zoom: 2 });
	});

	it('should return updated viewport with minimal position change to include node outside southeast edge', () => {
		const result = updateViewportToContainNodes(
			{ x: 0, y: 0, zoom: 2 },
			{ width: 1000, height: 800 },
			[
				createTestGraphNode({
					position: { x: 500, y: 400 },
					dimensions: { width: 36, height: 36 },
				}),
			],
			0,
		);

		expect(result).toEqual({ x: -72, y: -72, zoom: 2 });
	});
});

describe('calculateNodeSize', () => {
	it('should return configuration node size when isConfiguration is true and isConfigurable is false', () => {
		const result = calculateNodeSize(
			true, // isConfiguration
			false, // isConfigurable
			1,
			1,
			0,
			0,
			false,
		);
		// width = GRID_SIZE * 5 = 16 * 5 = 80
		// height = GRID_SIZE * 5 = 16 * 5 = 80
		expect(result).toEqual({ width: 80, height: 80 });
	});

	it('should return configurable node size when isConfigurable is true and isConfiguration is false', () => {
		const nonMainInputCount = 5;
		const mainInputCount = 3;
		const mainOutputCount = 2;
		// width = 80 + 0 + (max(4, 5) - 1) * 16 * 3 = 272
		// height = DEFAULT_NODE_SIZE[1] + max(0, max(3,2,1) - 2) * 16 * 2
		// maxVerticalHandles = 3
		// height = 96 + (3 - 2) * 32 = 96 + 32 = 128
		expect(
			calculateNodeSize(false, true, mainInputCount, mainOutputCount, nonMainInputCount, 0, false),
		).toEqual({ width: 272, height: 128 });
	});

	it('should return configurable configuration node size when both isConfigurable and isConfiguration are true', () => {
		const nonMainInputCount = 2;
		// width = 80 + 16 + (max(4, 2) - 1) * 16 * 3 = 240
		// height = CONFIGURATION_NODE_SIZE[1] = 16 * 5 = 80
		expect(calculateNodeSize(true, true, 1, 1, nonMainInputCount, 0, false)).toEqual({
			width: 240,
			height: 80,
		});
	});

	it('should return default node size when neither isConfigurable nor isConfiguration are true', () => {
		const mainInputCount = 3;
		const mainOutputCount = 2;
		// width = 96
		// maxVerticalHandles = 3
		// height = 96 + (3 - 2) * 32 = 128
		expect(calculateNodeSize(false, false, mainInputCount, mainOutputCount, 0, 0, false)).toEqual({
			width: 96,
			height: 128,
		});
	});

	it('should calculate height based on the max of mainInputCount and mainOutputCount', () => {
		const mainInputCount = 6;
		const mainOutputCount = 4;
		// maxVerticalHandles = 6
		// height = 96 + (6 - 2) * 32 = 96 + 128 = 224
		expect(
			calculateNodeSize(false, false, mainInputCount, mainOutputCount, 0, 0, false).height,
		).toBe(224);
	});

	it('should respect the minimum width for configurable nodes', () => {
		const nonMainInputCount = 2; // less than NODE_MIN_INPUT_ITEMS_COUNT
		// width = 80 + 0 + (max(2, 4) - 1) * 16 * 3 = 224
		// height = default path, mainInputCount = 1, mainOutputCount = 1
		// maxVerticalHandles = 1
		// height = 96 + (1 - 2) * 32 = 96 + 0 = 96
		expect(calculateNodeSize(false, true, 1, 1, nonMainInputCount, 0, false)).toEqual({
			width: 224,
			height: 96,
		});
	});

	it('should handle edge case when mainInputCount and mainOutputCount are 0', () => {
		// maxVerticalHandles = max(0,0,1) = 1
		// height = 96 + (1 - 2) * 32 = 96 + 0 = 96
		expect(calculateNodeSize(false, false, 0, 0, 0, 0, false).height).toBe(96);
	});
});

describe('getNodeSizeFromPorts', () => {
	const { Main, AiLanguageModel, AiMemory, AiTool, AiOutputParser, AiRetriever } =
		NodeConnectionTypes;

	it('should return the default size for a node with main ports only', () => {
		expect(getNodeSizeFromPorts([Main], [Main])).toEqual({ width: 96, height: 96 });
	});

	it('should return the configurable size for an AI Agent', () => {
		expect(getNodeSizeFromPorts([Main, AiLanguageModel, AiMemory, AiTool], [Main])).toEqual({
			width: 224,
			height: 96,
		});
	});

	it('should make a configurable node wider for each non-main input above four', () => {
		expect(
			getNodeSizeFromPorts(
				[Main, AiLanguageModel, AiMemory, AiTool, AiOutputParser, AiRetriever],
				[Main],
			),
		).toEqual({ width: 272, height: 96 });
	});

	it('should make a node taller for four main inputs', () => {
		expect(getNodeSizeFromPorts([Main, Main, Main, Main], [Main])).toEqual({
			width: 96,
			height: 160,
		});
	});

	it('should return the configurable configuration size for a HITL tool', () => {
		expect(getNodeSizeFromPorts([AiTool], [AiTool])).toEqual({ width: 240, height: 80 });
	});

	it('should not count non-main outputs as ports for an AI Agent Tool with an output parser', () => {
		expect(
			getNodeSizeFromPorts([AiLanguageModel, AiMemory, AiTool, AiOutputParser], [AiTool]),
		).toEqual({ width: 240, height: 80 });
	});

	it('should make a node wider for each non-main output at the top above four', () => {
		expect(
			getNodeSizeFromPorts(
				[Main, AiLanguageModel],
				[AiLanguageModel, AiMemory, AiTool, AiRetriever, AiOutputParser, AiTool],
			),
		).toEqual({ width: 336, height: 80 });
	});
});

function createTestGraphNode(data: Partial<GraphNode> = {}): GraphNode {
	return {
		computedPosition: { z: 0, ...(data.position ?? { x: 0, y: 0 }) },
		handleBounds: {
			source: null,
			target: null,
		},
		dimensions: { width: 0, height: 0 },
		isParent: true,
		selected: false,
		resizing: false,
		dragging: false,
		data: undefined,
		events: {},
		type: '',
		id: uuid(),
		position: { x: 0, y: 0 },
		...data,
	};
}

describe('doRectsOverlap', () => {
	it('should return true when rectangles overlap', () => {
		const rect1 = { x: 0, y: 0, width: 100, height: 100 };
		const rect2 = { x: 50, y: 50, width: 100, height: 100 };
		expect(doRectsOverlap(rect1, rect2)).toBe(true);
	});

	it('should return false when rectangles do not overlap horizontally', () => {
		const rect1 = { x: 0, y: 0, width: 100, height: 100 };
		const rect2 = { x: 150, y: 0, width: 100, height: 100 };
		expect(doRectsOverlap(rect1, rect2)).toBe(false);
	});

	it('should return false when rectangles do not overlap vertically', () => {
		const rect1 = { x: 0, y: 0, width: 100, height: 100 };
		const rect2 = { x: 0, y: 150, width: 100, height: 100 };
		expect(doRectsOverlap(rect1, rect2)).toBe(false);
	});

	it('should return false when rectangles touch but do not overlap', () => {
		const rect1 = { x: 0, y: 0, width: 100, height: 100 };
		const rect2 = { x: 100, y: 0, width: 100, height: 100 };
		expect(doRectsOverlap(rect1, rect2)).toBe(false);
	});

	it('should return true when one rectangle contains another', () => {
		const rect1 = { x: 0, y: 0, width: 200, height: 200 };
		const rect2 = { x: 50, y: 50, width: 50, height: 50 };
		expect(doRectsOverlap(rect1, rect2)).toBe(true);
	});
});

describe('isPositionBlocked', () => {
	const obstacle = { x: 0, y: 0, width: 224, height: 96 };

	it('should block a candidate that overlaps the obstacle', () => {
		expect(isPositionBlocked({ x: 200, y: 0, width: 96, height: 96 }, obstacle)).toBe(true);
	});

	it('should block a candidate less than one grid cell away', () => {
		expect(
			isPositionBlocked({ x: 224 + GRID_SIZE - 1, y: 0, width: 96, height: 96 }, obstacle),
		).toBe(true);
		expect(
			isPositionBlocked({ x: 0, y: 96 + GRID_SIZE - 1, width: 96, height: 96 }, obstacle),
		).toBe(true);
	});

	it('should not block a candidate one grid cell or more away', () => {
		expect(isPositionBlocked({ x: 224 + GRID_SIZE, y: 0, width: 96, height: 96 }, obstacle)).toBe(
			false,
		);
		expect(isPositionBlocked({ x: 0, y: -96 - GRID_SIZE, width: 96, height: 96 }, obstacle)).toBe(
			false,
		);
	});
});

describe('getNodeViewTab', () => {
	function createRouteLocation(overrides: Partial<RouteLocation>): RouteLocation {
		return {
			matched: [],
			fullPath: '/',
			query: {},
			hash: '',
			redirectedFrom: undefined,
			path: '/',
			params: {},
			name: undefined,
			meta: {},
			...overrides,
		} as RouteLocation;
	}

	it('should return WORKFLOW for routes with nodeView meta', () => {
		const route = createRouteLocation({ meta: { nodeView: true } });
		expect(getNodeViewTab(route)).toBe(MAIN_HEADER_TABS.WORKFLOW);
	});

	it.each([VIEWS.WORKFLOW_EXECUTIONS, VIEWS.EXECUTION_PREVIEW, VIEWS.EXECUTION_HOME])(
		'should return EXECUTIONS for %s route',
		(viewName) => {
			const route = createRouteLocation({ name: viewName });
			expect(getNodeViewTab(route)).toBe(MAIN_HEADER_TABS.EXECUTIONS);
		},
	);

	it.each([VIEWS.EVALUATION_EDIT, VIEWS.EVALUATION_RUNS_DETAIL])(
		'should return EVALUATION for %s route',
		(viewName) => {
			const route = createRouteLocation({ name: viewName });
			expect(getNodeViewTab(route)).toBe(MAIN_HEADER_TABS.EVALUATION);
		},
	);

	it('should return null for unrecognized routes', () => {
		const route = createRouteLocation({ name: 'SomeOtherView' });
		expect(getNodeViewTab(route)).toBeNull();
	});
});

describe('horizontal spacing constants', () => {
	it('should keep the placement step in lockstep with the auto-layout node step', () => {
		// The plus button / connection-drop places a node HORIZONTAL_NODE_STEP to the
		// right of its source; the cleanup auto-layout leaves NODE_X_SPACING between
		// adjacent node edges. They must agree so a freshly placed node lands exactly
		// where cleanup would put it (see CAT-2395).
		expect(HORIZONTAL_NODE_STEP).toBe(DEFAULT_NODE_SIZE[0] + NODE_X_SPACING);
	});

	it('should resolve to the canonical 8-dot step (224px on a 16px grid)', () => {
		expect(NODE_X_SPACING).toBe(GRID_SIZE * 8);
		expect(HORIZONTAL_NODE_STEP).toBe(224);
	});
});

describe('isPastableWorkflowText', () => {
	it.each([
		['workflow JSON', JSON.stringify({ nodes: [], connections: {} }), true],
		['a workflow URL', 'https://example.com/workflow.json', true],
		['plain text', 'just some text', false],
		['JSON without nodes and connections', '{}', false],
		['a JSON string', '"text"', false],
		['a JSON array', '[1]', false],
	])('returns %s -> %s', (_label, text, expected) => {
		expect(isPastableWorkflowText(text)).toBe(expected);
	});
});

describe('readClipboardTextIfGranted', () => {
	afterEach(() => {
		Reflect.deleteProperty(window.navigator, 'permissions');
		Reflect.deleteProperty(window.navigator, 'clipboard');
	});

	it('returns undefined when the browser rejects the permission query', async () => {
		// Firefox and Safari reject the 'clipboard-read' permission name
		Object.defineProperty(window.navigator, 'permissions', {
			value: { query: vi.fn().mockRejectedValue(new TypeError('unsupported')) },
			configurable: true,
		});
		const readText = vi.fn();
		Object.defineProperty(window.navigator, 'clipboard', {
			value: { readText },
			configurable: true,
		});

		await expect(readClipboardTextIfGranted()).resolves.toBeUndefined();
		expect(readText).not.toHaveBeenCalled();
	});
});
