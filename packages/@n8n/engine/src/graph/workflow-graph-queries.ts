import type { GraphEdge, GraphNode, WorkflowGraph } from './workflow-graph';

/** The trigger node (the execution's entry point), or `undefined` if there is none. */
export function findTriggerNode(graph: WorkflowGraph): GraphNode | undefined {
	return graph.nodes.find((node) => node.type === 'trigger');
}

/** The nodes and the action targets: every node that a step can run. */
export function allGraphNodes(graph: WorkflowGraph): GraphNode[] {
	return [...graph.nodes, ...(graph.actionTargets ?? [])];
}

/** The node or the action target with the id, or `undefined` if there is none. */
export function findGraphNode(graph: WorkflowGraph, nodeId: string): GraphNode | undefined {
	return allGraphNodes(graph).find((node) => node.id === nodeId);
}

/**
 * Returns a function that labels a node id for user-facing messages: the
 * node's name in quotes, or the quoted id when no node has it. Node ids are
 * opaque to users, so messages must name the node.
 */
export function createNodeLabeler(graph: WorkflowGraph): (nodeId: string) => string {
	const namesById = new Map(allGraphNodes(graph).map((node) => [node.id, node.name]));
	return (nodeId) => `"${namesById.get(nodeId) ?? nodeId}"`;
}

/**
 * Ids of the nodes directly downstream of `nodeId`, de-duplicated, in edge order.
 */
export function getSuccessorNodeIds(graph: WorkflowGraph, nodeId: string): string[] {
	const successors: string[] = [];
	for (const edge of graph.edges) {
		if (edge.from === nodeId && !successors.includes(edge.to)) {
			successors.push(edge.to);
		}
	}
	return successors;
}

/**
 * Ids of every node reachable downstream of `nodeId` (transitive successors),
 * de-duplicated, in BFS order, excluding `nodeId` itself. The completion
 * check counts these against settled rows, and validation uses them to
 * reject unreachable predecessors.
 */
export function getDescendantNodeIds(graph: WorkflowGraph, nodeId: string): string[] {
	// BFS where the queue doubles as the result: every id is appended exactly
	// once, and the index only moves forward.
	const descendants = getSuccessorNodeIds(graph, nodeId);
	const visited = new Set(descendants);
	for (let i = 0; i < descendants.length; i++) {
		for (const successor of getSuccessorNodeIds(graph, descendants[i])) {
			if (visited.has(successor)) continue;
			visited.add(successor);
			descendants.push(successor);
		}
	}
	return descendants;
}

/**
 * Ids of the nodes directly upstream of `nodeId`, de-duplicated, in edge order.
 */
export function getPredecessorNodeIds(graph: WorkflowGraph, nodeId: string): string[] {
	const predecessors: string[] = [];
	for (const edge of graph.edges) {
		if (edge.to === nodeId && !predecessors.includes(edge.from)) {
			predecessors.push(edge.from);
		}
	}
	return predecessors;
}

/**
 * Orders edges the way their items concatenate when several edges feed one
 * input slot: by the source node's position in `graph.nodes`, then by output
 * index.
 */
export function compareByConcatenationOrder(
	graph: WorkflowGraph,
): (a: GraphEdge, b: GraphEdge) => number {
	const nodeOrder = new Map(graph.nodes.map((node, index) => [node.id, index]));
	return (a, b) =>
		(nodeOrder.get(a.from) ?? 0) - (nodeOrder.get(b.from) ?? 0) || a.outputIndex - b.outputIndex;
}
