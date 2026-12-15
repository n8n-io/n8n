import { edgeProps, nodeProps } from '@xyflow/vue';
import type { EdgeProps, NodeProps } from '@xyflow/vue';
import { defineComponent, inject, markRaw, provide } from 'vue';
import type { InjectionKey, SlotsType, VNode } from 'vue';
import {
	CANVAS_NODE_GROUP_TYPE,
	type CanvasConnection,
	type CanvasGroupNode,
	type CanvasNode,
} from '@/features/workflows/canvas/canvas.types';

export interface CanvasElementSlotFunctions {
	node?: (props: NodeProps<CanvasNode>) => VNode[];
	group?: (props: NodeProps<CanvasGroupNode>) => VNode[];
	edge?: (props: EdgeProps<CanvasConnection>) => VNode[];
}

export const CanvasElementSlotsKey: InjectionKey<CanvasElementSlotFunctions> =
	Symbol('CanvasElementSlots');

/**
 * Holds the templates of the canvas nodes, groups and edges for the stable node and edge types
 * below. Vue Flow 2 uses a slot function as the component of a node or an edge, and Vue makes
 * new slot functions each time the parent renders. A node then mounts again on each update and
 * loses its state.
 */
export const CanvasElementSlots = defineComponent({
	name: 'CanvasElementSlots',
	slots: Object as SlotsType<{
		default: () => VNode[];
		node: (props: NodeProps<CanvasNode>) => VNode[];
		group: (props: NodeProps<CanvasGroupNode>) => VNode[];
		edge: (props: EdgeProps<CanvasConnection>) => VNode[];
	}>,
	setup(_, { slots }) {
		provide(CanvasElementSlotsKey, slots);
		return () => slots.default?.();
	},
});

/**
 * Node and edge components with one identity for the life of the app. Each one renders the
 * matching slot of `CanvasElementSlots`, so Vue updates a node or an edge instead of
 * mounting it again.
 */
const CanvasNodeType = defineComponent({
	name: 'CanvasNodeType',
	props: nodeProps<CanvasNode>(),
	setup(props) {
		const slots = inject(CanvasElementSlotsKey, {});
		return () => slots.node?.(props);
	},
});

const CanvasNodeGroupType = defineComponent({
	name: 'CanvasNodeGroupType',
	props: nodeProps<CanvasGroupNode>(),
	setup(props) {
		const slots = inject(CanvasElementSlotsKey, {});
		return () => slots.group?.(props);
	},
});

const CanvasEdgeType = defineComponent({
	name: 'CanvasEdgeType',
	props: edgeProps<CanvasConnection>(),
	setup(props) {
		const slots = inject(CanvasElementSlotsKey, {});
		return () => slots.edge?.(props);
	},
});

export const CANVAS_NODE_TYPES = {
	'canvas-node': markRaw(CanvasNodeType),
	[CANVAS_NODE_GROUP_TYPE]: markRaw(CanvasNodeGroupType),
};

export const CANVAS_EDGE_TYPES = {
	'canvas-edge': markRaw(CanvasEdgeType),
};
