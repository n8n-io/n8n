import { GraphValidationError } from './graph-validation.error';
import type { WorkflowGraph } from './workflow-graph';
import { createNodeLabeler, findGraphNode } from './workflow-graph-queries';

/**
 * Structural rules for action targets:
 *
 * 1. No node or other action target has the id of an action target.
 * 2. An action target is not a trigger or a batch node. Both depend on edges.
 * 3. No edge links an action target.
 * 4. Each id in the `actionTargetIds` of a node or an action target names an
 *    action target. An action target cannot target itself, and a node lists
 *    each target once.
 */
export function validateActionTargets(graph: WorkflowGraph): void {
	const targets = graph.actionTargets ?? [];
	const name = createNodeLabeler(graph);

	const nodeIds = new Set(graph.nodes.map((node) => node.id));
	const targetIds = new Set<string>();
	for (const target of targets) {
		if (nodeIds.has(target.id) || targetIds.has(target.id)) {
			throw new GraphValidationError(
				`Action target "${target.name}" has the id ${target.id}, which another node also has`,
			);
		}
		targetIds.add(target.id);
		if (target.type === 'trigger' || target.type === 'batch') {
			throw new GraphValidationError(
				`Action target ${name(target.id)} is a ${target.type} node, which only runs through edges`,
			);
		}
	}

	for (const edge of graph.edges) {
		const targetEnd = [edge.from, edge.to].find((id) => targetIds.has(id));
		if (targetEnd !== undefined) {
			throw new GraphValidationError(
				`Edge ${name(edge.from)} -> ${name(edge.to)} links action target ${name(targetEnd)}; an action target has no edges`,
			);
		}
	}

	for (const node of [...graph.nodes, ...targets]) {
		const seen = new Set<string>();
		for (const targetId of node.actionTargetIds ?? []) {
			const label = `Action target ${name(targetId)} of ${name(node.id)}`;
			if (targetId === node.id) {
				throw new GraphValidationError(`${label} is the node itself`);
			}
			if (!targetIds.has(targetId)) {
				throw new GraphValidationError(`${label} is not an action target of the graph`);
			}
			if (seen.has(targetId)) {
				throw new GraphValidationError(`${label} appears more than once`);
			}
			seen.add(targetId);
		}
	}
}

/**
 * The target check for an action: the declaring node lists the target in its
 * `actionTargetIds`. Expects a graph that `validateActionTargets` accepted.
 */
export function isActionTargetOf(
	graph: WorkflowGraph,
	declaringNodeId: string,
	targetNodeId: string,
): boolean {
	return findGraphNode(graph, declaringNodeId)?.actionTargetIds?.includes(targetNodeId) ?? false;
}
