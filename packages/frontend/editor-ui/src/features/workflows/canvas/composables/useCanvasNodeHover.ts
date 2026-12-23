import {
	type CanvasConnection,
	type CanvasNode,
	type CanvasNodeOrGroup,
} from '@/features/workflows/canvas/canvas.types';
import { getNodesBounds, type Rect, type VueFlowInstance, type VueFlowState } from '@xyflow/vue';
import { useThrottleFn } from '@vueuse/core';
import { type ComputedRef, onMounted, onUnmounted, ref } from 'vue';

/**
 * From a given node list, finds a node that the mouse cursor is within its hit box.
 * If more than one node meets this condition, returns the closest one.
 */
export function useCanvasNodeHover(
	nodesRef: ComputedRef<CanvasNode[]>,
	vueFlow: VueFlowInstance<CanvasNodeOrGroup, CanvasConnection>,
	vueFlowState: VueFlowState<CanvasNodeOrGroup, CanvasConnection>,
	getHitBox: (rect: Rect) => Rect,
) {
	const id = ref<string | undefined>();

	const recalculate = useThrottleFn(
		(event: MouseEvent) => {
			const eventCoord = vueFlow.screenToFlowPosition({
				x: event.clientX,
				y: event.clientY,
			});

			const nearbyNodes = nodesRef.value
				.flatMap((node) => {
					if (node.data?.disabled) {
						return [];
					}

					const vueFlowNode = vueFlow.getInternalNode(node.id);

					if (!vueFlowNode) {
						return [];
					}

					const nodeRect = getNodesBounds([vueFlowNode], {
						nodeLookup: vueFlowState.nodeLookup,
					});
					const hitBox = getHitBox(nodeRect);

					if (
						hitBox.x > eventCoord.x ||
						eventCoord.x > hitBox.x + hitBox.width ||
						hitBox.y > eventCoord.y ||
						eventCoord.y > hitBox.y + hitBox.height
					) {
						return [];
					}

					const dx = nodeRect.x + nodeRect.width / 2 - eventCoord.x;
					const dy = nodeRect.y + nodeRect.height / 2 - eventCoord.y;

					return [
						{
							id: node.id,
							squareDistance: dx ** 2 + dy ** 2,
						},
					];
				})
				.toSorted((nodeA, nodeB) => nodeA.squareDistance - nodeB.squareDistance);

			id.value = nearbyNodes[0]?.id;
		},
		200,
		true,
		true,
	);

	onMounted(() => {
		vueFlowState.vueFlowRef?.addEventListener('mousemove', recalculate);
	});

	onUnmounted(() => {
		vueFlowState.vueFlowRef?.removeEventListener('mousemove', recalculate);
	});

	return { id };
}
