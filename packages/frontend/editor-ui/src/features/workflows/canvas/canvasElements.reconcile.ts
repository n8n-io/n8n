import type { Edge, Node } from '@xyflow/vue';

/**
 * Builds the nodes to give to Vue Flow from new mapped nodes.
 *
 * Vue Flow 2 keeps node objects as it gets them. The mapping makes new node
 * objects for each workflow change, without the state that Vue Flow keeps.
 * This function keeps that state for each node that stays: the selection and
 * the measured size. Without the measured size, Vue Flow does not draw the
 * edges of the node until it measures the node again.
 *
 * All other fields come from `next`. Ids that are not in `next` are removed.
 * The order of `next` is kept. The function does not change its arguments.
 */
export function reconcileNodes<NodeType extends Node>(
	next: NodeType[],
	current: NodeType[],
): NodeType[] {
	const currentById = new Map(current.map((node) => [node.id, node]));

	return next.map((node) => {
		const existing = currentById.get(node.id);
		if (!existing) return node;

		return { ...node, selected: existing.selected, measured: existing.measured };
	});
}

/**
 * Builds the edges to give to Vue Flow from new mapped edges. It keeps the
 * selection of each edge that stays. See {@link reconcileNodes}.
 */
export function reconcileEdges<EdgeType extends Edge>(
	next: EdgeType[],
	current: EdgeType[],
): EdgeType[] {
	const currentById = new Map(current.map((edge) => [edge.id, edge]));

	return next.map((edge) => {
		const existing = currentById.get(edge.id);
		if (!existing) return edge;

		return { ...edge, selected: existing.selected };
	});
}
