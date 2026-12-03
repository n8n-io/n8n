import { GraphValidationError } from './graph-validation.error';
import type { WorkflowGraph } from './workflow-graph';
import { createNodeLabeler } from './workflow-graph-queries';

/**
 * Structural rules for action targets:
 *
 * 1. Each id in the `actionTargets` of a node names an `action-target` node of
 *    the graph. A node cannot target itself, and it lists each target once.
 * 2. An `action-target` node has no edge. It runs only when an action targets it.
 */
export function validateActionTargets(graph: WorkflowGraph): void {
	const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
	const name = createNodeLabeler(graph);

	for (const node of graph.nodes) {
		const seen = new Set<string>();
		for (const targetId of node.actionTargets ?? []) {
			const label = `Action target ${name(targetId)} of ${name(node.id)}`;
			if (targetId === node.id) {
				throw new GraphValidationError(`${label} is the node itself`);
			}
			const target = nodesById.get(targetId);
			if (!target) {
				throw new GraphValidationError(`${label} is not a node in the graph`);
			}
			if (target.type !== 'action-target') {
				throw new GraphValidationError(`${label} is not an action-target node`);
			}
			if (seen.has(targetId)) {
				throw new GraphValidationError(`${label} appears more than once`);
			}
			seen.add(targetId);
		}
	}

	for (const edge of graph.edges) {
		const targetEnd = [edge.from, edge.to].find(
			(id) => nodesById.get(id)?.type === 'action-target',
		);
		if (targetEnd !== undefined) {
			throw new GraphValidationError(
				`Edge ${name(edge.from)} -> ${name(edge.to)} links action-target node ${name(targetEnd)}; an action-target node has no edges`,
			);
		}
	}
}

/**
 * The target check for an action: the declaring node lists the target in its
 * `actionTargets`. Expects a graph that `validateActionTargets` accepted.
 */
export function isActionTargetOf(
	graph: WorkflowGraph,
	declaringNodeId: string,
	targetNodeId: string,
): boolean {
	const declaringNode = graph.nodes.find((node) => node.id === declaringNodeId);
	return declaringNode?.actionTargets?.includes(targetNodeId) ?? false;
}
