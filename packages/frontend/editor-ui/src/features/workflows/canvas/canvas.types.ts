import {
	NodeConnectionTypes,
	type ExecutionStatus,
	type IConnections,
	type INodeConnections,
	type INodeParameterResourceLocator,
	type IWorkflowGroup,
	type NodeConnectionType,
} from 'n8n-workflow';
import type {
	Connection,
	DefaultEdge,
	InternalNode,
	Node,
	NodeProps,
	Position,
	OnConnectStartParams,
	Viewport,
} from '@xyflow/vue';
import type { AgentCapabilitySummary } from '@n8n/api-types';
import type { INodeUi } from '@/Interface';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';
import type { ComputedRef, Ref } from 'vue';
import type { EventBus } from '@n8n/utils/event-bus';
import type {
	CanvasLayoutSource,
	CanvasLayoutTarget,
} from '@/features/workflows/canvas/composables/useCanvasLayout';
import type { NodeIconSource } from '@/app/utils/nodeIcon';
import type { ExecutionOutputMap, ExecutionOutputMapData } from '@/app/types/executionData';

export const enum CanvasConnectionMode {
	Input = 'inputs',
	Output = 'outputs',
}

export const canvasConnectionModes = [
	CanvasConnectionMode.Input,
	CanvasConnectionMode.Output,
] as const;

export type CanvasConnectionPort = {
	node?: string;
	type: NodeConnectionType;
	index: number;
	required?: boolean;
	maxConnections?: number;
	label?: string;
};

export interface CanvasElementPortWithRenderData extends CanvasConnectionPort {
	handleId: string;
	connectionsCount: number;
	isConnecting: boolean;
	position: Position;
	offset?: { top?: string; left?: string };
}

export const enum CanvasNodeRenderType {
	Default = 'default',
	StickyNote = 'n8n-nodes-base.stickyNote',
	AddNodes = 'n8n-nodes-internal.addNodes',
	ChoicePrompt = 'n8n-nodes-internal.choicePrompt',
	Agent = 'n8n-nodes-base.messageAnAgent',
}

export type CanvasNodeDefaultRenderLabelSize = 'small' | 'medium' | 'large';

export const CanvasNodeDirtiness = {
	PARAMETERS_UPDATED: 'parameters-updated',
	INCOMING_CONNECTIONS_UPDATED: 'incoming-connections-updated',
	PINNED_DATA_UPDATED: 'pinned-data-updated',
	UPSTREAM_DIRTY: 'upstream-dirty',
} as const;

export type CanvasNodeDirtinessType =
	(typeof CanvasNodeDirtiness)[keyof typeof CanvasNodeDirtiness];

export type CanvasNodeDefaultRender = {
	type: CanvasNodeRenderType.Default;
	options: Partial<{
		configurable: boolean;
		configuration: boolean;
		trigger: boolean;
		tooltip?: string;
		dirtiness?: CanvasNodeDirtinessType;
		icon?: NodeIconSource;
		placeholder?: boolean;
		deprecated?: boolean;
		deprecatedReplacementName?: string;
	}>;
};

export type CanvasNodeAddNodesRender = {
	type: CanvasNodeRenderType.AddNodes;
	options: Record<string, never>;
};

export type CanvasNodeChoicePromptRender = {
	type: CanvasNodeRenderType.ChoicePrompt;
	options: Record<string, never>;
};

export type CanvasNodeStickyNoteRender = {
	type: CanvasNodeRenderType.StickyNote;
	options: Partial<{
		width: number;
		height: number;
		color: number | string; // 1-7 for presets, hex string for custom colors
		content: string;
	}>;
};

export type CanvasNodeAgentRender = {
	type: CanvasNodeRenderType.Agent;
	options: Partial<{
		// The node's `agentId` resource-locator — referenced mode only (ignored
		// in inline mode). Empty `value` => unconfigured card (shows the agent
		// picker); set => rich card keyed by this agent.
		agentId: INodeParameterResourceLocator;
		// 'inline' renders the card from `inlineSummary` below instead of
		// fetching the referenced agent's capability summary.
		agentSource: 'referenced' | 'inline';
		// Pre-projected summary of the node's embedded agent definition (when
		// agentSource is 'inline'). The card renders only name/model/tools, so
		// the full inline config (instructions, embedded tool parameters) stays
		// out of the render options.
		inlineSummary: AgentCapabilitySummary;
	}>;
};

// A type alias, not an interface: Vue Flow node data must be assignable to `Record<string, unknown>`
export type CanvasNodeData = {
	id: INodeUi['id'];
	name: INodeUi['name'];
	/** The text under the node. Vue Flow 2 has no node `label`, so it is part of the data. */
	label: string;
	subtitle: string;
	type: INodeUi['type'];
	typeVersion: INodeUi['typeVersion'];
	disabled: INodeUi['disabled'];
	connections: {
		[CanvasConnectionMode.Input]: INodeConnections;
		[CanvasConnectionMode.Output]: INodeConnections;
	};
	issues: {
		validation: string[];
		visible: boolean;
		/** The only issues are missing credentials, shown as "setup required". */
		setupRequired?: boolean;
	};
	execution: {
		status?: ExecutionStatus;
		waiting?: string;
		running: boolean;
		waitingForNext?: boolean;
	};
	runData: {
		outputMap?: ExecutionOutputMap;
		iterations: number;
		visible: boolean;
	};
	render:
		| CanvasNodeDefaultRender
		| CanvasNodeStickyNoteRender
		| CanvasNodeAddNodesRender
		| CanvasNodeChoicePromptRender
		| CanvasNodeAgentRender;
};

export type CanvasNode = Node<CanvasNodeData>;

export const CANVAS_NODE_TYPE = 'canvas-node';
export const CANVAS_EDGE_TYPE = 'canvas-edge';
export const CANVAS_NODE_GROUP_TYPE = 'canvas-node-group';
export const CANVAS_NODE_GROUP_ID_PREFIX = 'group:';
export const CANVAS_NODE_GROUP_INPUT_HANDLE = `${CanvasConnectionMode.Input}/${NodeConnectionTypes.Main}/0`;
export const CANVAS_NODE_GROUP_OUTPUT_HANDLE = `${CanvasConnectionMode.Output}/${NodeConnectionTypes.Main}/0`;

// The classes that give the type of a handle to its parts. Vue Flow 2 measures each element of a
// node with the class `source` or `target` as a handle, so the parts cannot have those classes.
export const CANVAS_HANDLE_PART_CLASS = { source: 'source-part', target: 'target-part' } as const;

// Host override for group expansion; leaves persisted view state untouched.
export type GroupExpansionMode = 'all' | 'errored';

export function createCanvasGroupNodeId(groupId: string): string {
	return `${CANVAS_NODE_GROUP_ID_PREFIX}${groupId}`;
}

export function parseCanvasGroupNodeId(id: string): string | undefined {
	return id.startsWith(CANVAS_NODE_GROUP_ID_PREFIX)
		? id.slice(CANVAS_NODE_GROUP_ID_PREFIX.length)
		: undefined;
}

/**
 * The only execution states a group can surface — node-level statuses like
 * `crashed` are folded into these during aggregation.
 */
export type GroupExecutionStatus =
	| 'waiting'
	| 'running'
	| 'error'
	| 'issues'
	| 'setup'
	| 'warning'
	| 'success';

/** Per-node execution state used to roll a group up into one status. */
export interface NodeExecutionSnapshot {
	running: boolean;
	waitingForNext: boolean;
	waiting: string | undefined;
	hasExecutionError: boolean;
	hasValidationError: boolean;
	/** The only validation issues are credentials that are not set yet. */
	needsCredentialSetup: boolean;
	status: ExecutionStatus | undefined;
	/** Parameters changed since the last run — the single-node "dirty" warning. */
	dirty: boolean;
	iterations: number;
}

export type CanvasGroupNodeData = {
	group: IWorkflowGroup;
	nodesRect: { x: number; y: number; width: number; height: number };
	isCollapsed: boolean;
	isEmptyGroup?: boolean;
	executionStatus?: GroupExecutionStatus;
	allNodesDisabled?: boolean;
};

export type CanvasGroupNode = Node<CanvasGroupNodeData>;

export type CanvasNodeOrGroup = CanvasNode | CanvasGroupNode;

/** A rendered VueFlow node as auto-layout sees it: a regular node or a group node. */
export type CanvasLayoutNode = InternalNode<CanvasNode> | InternalNode<CanvasGroupNode>;
export type CanvasLayoutNodeData = CanvasNodeData | CanvasGroupNodeData;

export function isCanvasGroupNode(node: CanvasNodeOrGroup): node is CanvasGroupNode;
export function isCanvasGroupNode(node: { type?: string }): boolean;
export function isCanvasGroupNode(node: { type?: string }): boolean {
	return node.type === CANVAS_NODE_GROUP_TYPE;
}

/** Narrows a measured Vue Flow node of the canvas to a group node. */
export function isInternalCanvasGroupNode(
	node: InternalNode<CanvasNodeOrGroup> | CanvasLayoutNode,
): node is InternalNode<CanvasGroupNode> {
	return isCanvasGroupNode(node);
}

/** Narrows a measured Vue Flow node of the canvas to a node that is not a group. */
export function isInternalCanvasNode(
	node: InternalNode<CanvasNodeOrGroup> | CanvasLayoutNode,
): node is InternalNode<CanvasNode> {
	return !isCanvasGroupNode(node);
}

/**
 * The two ends of a connection. Vue Flow 2 always gives both handle ids, but n8n also builds
 * connections that leave them out, so here they are optional.
 */
export type CanvasConnectionEndpoints = Omit<Connection, 'sourceHandle' | 'targetHandle'> & {
	sourceHandle?: string | null;
	targetHandle?: string | null;
};

export type CanvasConnectionData = {
	source: CanvasConnectionPort;
	target: CanvasConnectionPort;
	status?: 'success' | 'error' | 'pinned' | 'running';
	maxConnections?: number;
	// Real workflow endpoints behind this collapsed-group edge, one per merged connection.
	canonicals?: CanvasConnectionEndpoints[];
};

export type CanvasConnection = DefaultEdge<CanvasConnectionData>;

export type CanvasConnectionCreateData = {
	source: string;
	sourceHandle: string;
	target: string;
	targetHandle: string;
	data: {
		source: CanvasConnectionPort;
		target: CanvasConnectionPort;
	};
};

export interface CanvasInjectionData {
	initialized: Ref<boolean>;
	isExecuting: Ref<boolean | undefined>;
	connectingHandle: Ref<ConnectStartEvent | undefined>;
	viewport: Ref<Viewport>;
	isExperimentalNdvActive: ComputedRef<boolean>;
	isPaneMoving: Ref<boolean>;
}

export type CanvasNodeEventBusEvents = {
	'update:sticky:color': never;
	'update:node:activated': never;
	'update:node:class': { className: string; add?: boolean };
};

/** Options of a fit. Without a duration, the view jumps to the fitted view. */
export type CanvasFitViewOptions =
	| { duration?: number; onFitted?: (nodeIds: ReadonlySet<string>) => void }
	| undefined;

export type CanvasEventBusEvents = {
	fitView: CanvasFitViewOptions;
	/** Deferred fitView — waits for VueFlow's onNodesInitialized before fitting. */
	'fitView:onNodesInit': CanvasFitViewOptions;
	/** Deferred setConnections — waits for VueFlow's onNodesInitialized so handles exist. */
	'setConnections:onNodesInit': IConnections;
	'saved:workflow': { isFirstSave: boolean };
	'open:execution': IExecutionResponse;
	'nodes:select': { ids: string[]; panIntoView?: boolean };
	'nodes:selectAll': never;
	'nodes:action': {
		ids: string[];
		action: keyof CanvasNodeEventBusEvents;
		payload?: CanvasNodeEventBusEvents[keyof CanvasNodeEventBusEvents];
	};
	tidyUp: {
		source: CanvasLayoutSource;
		target?: CanvasLayoutTarget;
		nodeIdsFilter?: string[];
		trackEvents?: boolean;
		trackHistory?: boolean;
		trackBulk?: boolean;
	};
	'create:sticky': never;
	'deprecated:tab-shortcut': never;
};

export interface CanvasNodeInjectionData {
	id: Ref<string>;
	data: Ref<CanvasNodeData>;
	label: Ref<string>;
	selected: Ref<NodeProps['selected']>;
	readOnly: Ref<boolean>;
	eventBus: Ref<EventBus<CanvasNodeEventBusEvents>>;
}

export interface CanvasNodeHandleInjectionData {
	label: Ref<string | undefined>;
	mode: Ref<CanvasConnectionMode>;
	type: Ref<NodeConnectionType>;
	index: Ref<number>;
	isRequired: Ref<boolean | undefined>;
	isConnected: ComputedRef<boolean | undefined>;
	isConnecting: Ref<boolean | undefined>;
	isReadOnly: Ref<boolean | undefined>;
	maxConnections: Ref<number | undefined>;
	runData: Ref<ExecutionOutputMapData | undefined>;
}

export type ConnectStartEvent = {
	event?: MouseEvent | undefined;
	/** True when a collapsed empty group's left input started the drag. */
	isEmptyGroupTargetStart?: boolean;
} & OnConnectStartParams;

export type CanvasNodeMoveEvent = { id: string; position: CanvasNode['position'] };

export type BoundingBox = {
	x: number;
	y: number;
	width: number;
	height: number;
};

export type ViewportBoundaries = {
	xMin: number;
	xMax: number;
	yMin: number;
	yMax: number;
};

export type SearchShortcut = '/' | 'ctrl+f';
