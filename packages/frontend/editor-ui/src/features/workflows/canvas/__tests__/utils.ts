import { CanvasKey, CanvasNodeHandleKey, CanvasNodeKey } from '@/app/constants';
import { camelize, computed, defineComponent, h, ref, toHandlerKey, type Component } from 'vue';
import type {
	CanvasGroupNode,
	CanvasGroupNodeData,
	CanvasInjectionData,
	CanvasNode,
	CanvasNodeData,
	CanvasNodeEventBusEvents,
	CanvasNodeHandleInjectionData,
	CanvasNodeInjectionData,
	ConnectStartEvent,
} from '@/features/workflows/canvas/canvas.types';
import type { ExecutionOutputMapData } from '@/app/types/executionData';
import {
	CANVAS_NODE_GROUP_ID_PREFIX,
	CANVAS_NODE_GROUP_TYPE,
	CanvasConnectionMode,
	CanvasNodeRenderType,
} from '@/features/workflows/canvas/canvas.types';
import type { NodeExecutionSnapshot } from '@/features/workflows/canvas/canvas.types';
import {
	GROUP_HEADER_HEIGHT,
	GROUP_HEADER_WIDTH_COLLAPSED,
} from '@/features/workflows/canvas/stores/canvasNodeGroups.constants';
import type { NodeConnectionType } from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';
import { setupVueFlow } from '@xyflow/vue';
import type { Edge, InternalNode, Viewport, VueFlowProps, XYPosition } from '@xyflow/vue';
import type { EventBus } from '@n8n/utils/event-bus';
import { createEventBus } from '@n8n/utils/event-bus';

export function createCanvasNodeData({
	id = 'node',
	name = 'Test Node',
	label = name,
	subtitle = 'Test Node Subtitle',
	type = 'test',
	typeVersion = 1,
	disabled = false,
	connections = { [CanvasConnectionMode.Input]: {}, [CanvasConnectionMode.Output]: {} },
	execution = { running: false },
	issues = { validation: [], visible: false },
	runData = { outputMap: {}, iterations: 0, visible: false },
	render = {
		type: CanvasNodeRenderType.Default,
		options: { configurable: false, configuration: false, trigger: false },
	},
}: Partial<CanvasNodeData> = {}): CanvasNodeData {
	return {
		id,
		name,
		label,
		subtitle,
		type,
		typeVersion,
		execution,
		issues,
		runData,
		disabled,
		connections,
		render,
	};
}

export function createCanvasNodeElement({
	id = '1',
	type = 'canvas-node',
	label = 'Node',
	position = { x: 100, y: 100 },
	data,
}: Partial<
	Omit<CanvasNode, 'data'> & { label: string; data: Partial<CanvasNodeData> }
> = {}): CanvasNode {
	return {
		id,
		type,
		position,
		data: createCanvasNodeData({ id, type, label, ...data }),
	};
}

export function createCanvasGroupElement({
	id = 'g1',
	name = 'Test Group',
	nodeIds = [],
	position = { x: 0, y: 0 },
	isCollapsed = true,
	nodesRect = { x: 0, y: 0, width: 200, height: 100 },
}: Partial<{
	id: string;
	name: string;
	nodeIds: string[];
	position: { x: number; y: number };
	isCollapsed: boolean;
	nodesRect: CanvasGroupNodeData['nodesRect'];
}> = {}): CanvasGroupNode {
	return {
		id: `${CANVAS_NODE_GROUP_ID_PREFIX}${id}`,
		type: CANVAS_NODE_GROUP_TYPE,
		position,
		data: {
			group: { id, name, nodeIds },
			nodesRect,
			isCollapsed,
		},
	};
}

/**
 * Internal-node form of a group chip (the measured VueFlow node), as opposed to the
 * plain input element from {@link createCanvasGroupElement}.
 */
export function createCanvasGraphGroupNode(
	options: Parameters<typeof createCanvasGroupElement>[0] = {},
): InternalNode<CanvasGroupNode> {
	const element = createCanvasGroupElement(options);
	const node = { ...element, dragging: false, selected: false, resizing: false };
	return {
		...node,
		measured: { width: GROUP_HEADER_WIDTH_COLLAPSED, height: GROUP_HEADER_HEIGHT },
		internals: {
			positionAbsolute: { ...element.position },
			z: 0,
			userNode: node,
			handleBounds: { source: null, target: null },
			isParent: false,
		},
	};
}

export function createNodeExecutionSnapshot(
	overrides: Partial<NodeExecutionSnapshot> = {},
): NodeExecutionSnapshot {
	return {
		running: false,
		waitingForNext: false,
		waiting: undefined,
		hasExecutionError: false,
		hasValidationError: false,
		needsCredentialSetup: false,
		status: undefined,
		dirty: false,
		iterations: 0,
		...overrides,
	};
}

export function createCanvasGraphNode({
	id = '1',
	type = 'default',
	label = 'Node',
	position = { x: 96, y: 96 },
	dimensions = { width: 96, height: 96 },
	data,
	...rest
}: Partial<
	Omit<CanvasNode, 'data' | 'measured'> & {
		label: string;
		dimensions: { width: number; height: number };
		data: Partial<CanvasNodeData>;
	}
> = {}): InternalNode<CanvasNode> {
	const node: CanvasNode = {
		id,
		type,
		position,
		dragging: false,
		selected: false,
		resizing: false,
		data: createCanvasNodeData({ id, type, label, ...data }),
		...rest,
	};
	return {
		...node,
		measured: dimensions,
		internals: {
			positionAbsolute: { ...position },
			z: 0,
			userNode: node,
			handleBounds: { source: null, target: null },
			isParent: false,
		},
	};
}

export function createCanvasNodeProps({
	id = 'node',
	label = 'Test Node',
	selected = false,
	readOnly = false,
	data = {},
}: {
	id?: string;
	label?: string;
	selected?: boolean;
	readOnly?: boolean;
	data?: Partial<CanvasNodeData>;
} = {}) {
	return {
		id,
		selected,
		readOnly,
		data: createCanvasNodeData({ label, ...data }),
	};
}

export function createCanvasProvide({
	initialized = true,
	isExecuting = false,
	connectingHandle = undefined,
	viewport = { x: 0, y: 0, zoom: 1 },
	isExperimentalNdvActive = false,
}: {
	initialized?: boolean;
	isExecuting?: boolean;
	connectingHandle?: ConnectStartEvent;
	viewport?: Viewport;
	isExperimentalNdvActive?: boolean;
} = {}) {
	return {
		[String(CanvasKey)]: {
			initialized: ref(initialized),
			isExecuting: ref(isExecuting),
			connectingHandle: ref(connectingHandle),
			viewport: ref(viewport),
			isExperimentalNdvActive: computed(() => isExperimentalNdvActive),
			isPaneMoving: ref(false),
		} satisfies CanvasInjectionData,
	};
}

export function createCanvasNodeProvide({
	id = 'node',
	label = 'Test Node',
	selected = false,
	readOnly = false,
	data = {},
	eventBus = createEventBus<CanvasNodeEventBusEvents>(),
}: {
	id?: string;
	label?: string;
	selected?: boolean;
	readOnly?: boolean;
	data?: Partial<CanvasNodeData>;
	eventBus?: EventBus<CanvasNodeEventBusEvents>;
} = {}) {
	const props = createCanvasNodeProps({ id, label, selected, readOnly, data });
	return {
		[String(CanvasNodeKey)]: {
			id: ref(props.id),
			label: ref(props.data.label),
			selected: ref(props.selected),
			readOnly: ref(props.readOnly),
			data: ref(props.data),
			eventBus: ref(eventBus),
		} satisfies CanvasNodeInjectionData,
	};
}

export function createCanvasHandleProvide({
	label = 'Handle',
	mode = CanvasConnectionMode.Input,
	type = NodeConnectionTypes.Main,
	index = 0,
	runData,
	isConnected = false,
	isConnecting = false,
	isReadOnly = false,
	isRequired = false,
}: {
	label?: string;
	mode?: CanvasConnectionMode;
	type?: NodeConnectionType;
	index?: number;
	runData?: ExecutionOutputMapData;
	isConnected?: boolean;
	isConnecting?: boolean;
	isReadOnly?: boolean;
	isRequired?: boolean;
} = {}) {
	const maxConnections = (
		[NodeConnectionTypes.Main, NodeConnectionTypes.AiTool] as NodeConnectionType[]
	).includes(type)
		? Infinity
		: 1;
	return {
		[String(CanvasNodeHandleKey)]: {
			label: ref(label),
			mode: ref(mode),
			type: ref(type),
			index: ref(index),
			isConnected: computed(() => isConnected),
			isConnecting: ref(isConnecting),
			isReadOnly: ref(isReadOnly),
			isRequired: ref(isRequired),
			maxConnections: ref(maxConnections),
			runData: ref(runData),
		} satisfies CanvasNodeHandleInjectionData,
	};
}

export function createCanvasConnection(
	nodeA: CanvasNode,
	nodeB: CanvasNode,
	{
		sourceIndex = 0,
		targetIndex = 0,
		sourceType = NodeConnectionTypes.Main as NodeConnectionType,
		targetType = NodeConnectionTypes.Main as NodeConnectionType,
	} = {},
) {
	return {
		id: `${nodeA.id}-${nodeB.id}`,
		source: nodeA.id,
		target: nodeB.id,
		sourceHandle: `outputs/${sourceType}/${sourceIndex}`,
		targetHandle: `inputs/${targetType}/${targetIndex}`,
	};
}

export function createCanvasGraphEdge(
	nodeA: { id: string; position: XYPosition },
	nodeB: { id: string; position: XYPosition },
	{
		sourceIndex = 0,
		targetIndex = 0,
		sourceType = NodeConnectionTypes.Main as NodeConnectionType,
		targetType = NodeConnectionTypes.Main as NodeConnectionType,
	} = {},
): Edge {
	return {
		id: `${nodeA.id}-${nodeB.id}`,
		source: nodeA.id,
		target: nodeB.id,
		type: 'default',
		selected: false,
		data: {},
		sourceHandle: `outputs/${sourceType}/${sourceIndex}`,
		targetHandle: `inputs/${targetType}/${targetIndex}`,
	};
}

// The id of the Vue Flow store that `withVueFlowProvider` creates
const TEST_VUE_FLOW_ID = 'canvas';

/**
 * Wraps a component in a host that owns a Vue Flow store, as WorkflowCanvas.vue does, so that the
 * component can call `useVueFlow()`. The host passes its attributes and slots on, and emits the
 * events of the component again, so that the tests can read them with `emitted()`. It has the
 * props and events of the component, so it is typed as the component.
 *
 * `options` seed the store, for example with the nodes that the component looks up.
 */
export function withVueFlowProvider<T extends Component>(component: T, options: VueFlowProps = {}) {
	const eventNames = (component as { emits?: string[] }).emits ?? [];
	const host = defineComponent({
		inheritAttrs: false,
		emits: eventNames,
		setup(_, { attrs, emit, slots }) {
			setupVueFlow({ id: TEST_VUE_FLOW_ID, ...options });
			const listeners = Object.fromEntries(
				eventNames.map((name) => [
					toHandlerKey(camelize(name)),
					(...args: unknown[]) => emit(name, ...args),
				]),
			);
			return () => h(component, { ...attrs, ...listeners }, slots);
		},
	});
	return host as unknown as T;
}

// jsdom measures every element as 0 x 0. Vue Flow 2 draws the edges of a node only after it
// has measured the node, so give the nodes a size.
const MEASURED_NODE_SIZE = 100;

export function mockMeasuredNodeSize() {
	for (const property of ['offsetWidth', 'offsetHeight'] as const) {
		vi.spyOn(HTMLElement.prototype, property, 'get').mockImplementation(function (
			this: HTMLElement,
		) {
			return this.classList.contains('vue-flow__node') ? MEASURED_NODE_SIZE : 0;
		});
	}
}
