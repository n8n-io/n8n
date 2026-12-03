import type { GraphAttachment, GraphNode, WorkflowGraph } from './workflow-graph';

/**
 * The attachments from the declaring node down to the target of an action.
 * `hops[0].to` is the declaring node and the last hop starts at the target.
 * The read path shows the target's run under the node of the last hop, with
 * its output under that hop's kind.
 */
export interface ActionTargetPath {
	hops: GraphAttachment[];
}

/**
 * Checks that the target of an action hangs under the declaring node where
 * the action says it does. `via` lists the nodes between the two, from the
 * declaring node down; it is empty when the target attaches directly.
 *
 * Example: the agent runs a tool behind an approval node in two actions. The
 * first targets the approval node (`via` empty). Once a human approved, the
 * second targets the tool with `via: [approval]`, so the run is shown under
 * the approval node, as v1 does with `parentNodeName`.
 *
 * Each link must be an attachment of a kind that the node it attaches to lists
 * in `actionTargetKinds`, and the target must be an `attached` node. Returns
 * `null` otherwise. `validateAttachments` allows at most one such attachment
 * per link, so the path never depends on the order of the list.
 *
 * This keeps node and shim bugs out of the graph; it does not enforce an
 * approval, because the engine cannot see whether one ran.
 */
export function resolveActionTargetPath(
	graph: WorkflowGraph,
	declaringNodeId: string,
	targetNodeId: string,
	via: readonly string[] = [],
): ActionTargetPath | null {
	if (targetNodeId === declaringNodeId) return null;

	const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
	if (nodesById.get(targetNodeId)?.type !== 'attached') return null;

	const chain = [declaringNodeId, ...via, targetNodeId];
	const attachments = graph.attachments ?? [];
	const hops: GraphAttachment[] = [];
	for (let i = 0; i < chain.length - 1; i++) {
		const [to, from] = [chain[i], chain[i + 1]];
		const hop = attachments.find(
			(attachment) =>
				attachment.from === from &&
				attachment.to === to &&
				acceptsAsTarget(nodesById.get(to), attachment.kind),
		);
		if (!hop) return null;
		hops.push(hop);
	}
	return { hops };
}

function acceptsAsTarget(node: GraphNode | undefined, kind: string): boolean {
	return node?.actionTargetKinds?.includes(kind) ?? false;
}
