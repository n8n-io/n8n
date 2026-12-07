<script setup lang="ts">
import type { EdgeProps, NodeProps } from '@xyflow/vue';
import type { VNode } from 'vue';
import { provide } from 'vue';
import type { CanvasConnection, CanvasGroupNode, CanvasNode } from '../../canvas.types';
import { CanvasElementSlotsKey } from './canvasElementTypes';

/**
 * Holds the templates of the canvas nodes, groups and edges for the stable node and edge
 * types in `canvasElementTypes.ts`. Vue Flow 2 uses a slot function as the component of a
 * node or an edge, and Vue makes new slot functions each time the parent renders. A node then
 * mounts again on each update, and loses its state.
 */
const slots = defineSlots<{
	default: () => VNode[];
	node: (props: NodeProps<CanvasNode>) => VNode[];
	group: (props: NodeProps<CanvasGroupNode>) => VNode[];
	edge: (props: EdgeProps<CanvasConnection>) => VNode[];
}>();

provide(CanvasElementSlotsKey, slots);
</script>

<template>
	<slot />
</template>
