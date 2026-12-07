import { edgeProps, nodeProps } from '@xyflow/vue';
import type { EdgeProps, NodeProps } from '@xyflow/vue';
import { defineComponent, inject, markRaw } from 'vue';
import type { InjectionKey, VNode } from 'vue';
import {
	CANVAS_NODE_GROUP_TYPE,
	type CanvasConnection,
	type CanvasGroupNode,
	type CanvasNode,
} from '../../canvas.types';

export interface CanvasElementSlots {
	node?: (props: NodeProps<CanvasNode>) => VNode[];
	group?: (props: NodeProps<CanvasGroupNode>) => VNode[];
	edge?: (props: EdgeProps<CanvasConnection>) => VNode[];
}

export const CanvasElementSlotsKey: InjectionKey<CanvasElementSlots> = Symbol('CanvasElementSlots');

/**
 * Node and edge components with one identity for the life of the app. Each one renders the
 * matching slot of `CanvasElementSlots.vue`, so Vue updates a node or an edge instead of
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
