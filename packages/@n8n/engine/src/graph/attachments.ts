import { GraphValidationError } from './graph-validation.error';
import { MAX_SLOT_INDEX } from './slot-index';
import type { GraphAttachment, GraphNode, WorkflowGraph } from './workflow-graph';
import { createNodeLabeler } from './workflow-graph-queries';

/** Where the run of an action target is shown: the first hop of its path. */
export interface ActionTargetPath {
	/** The kind of the attachment that leaves the target. */
	kind: string;
	/** The node that the target attaches to on the chosen path. */
	attachedToNodeId: string;
}

/**
 * Structural rules for attachments:
 *
 * 1. Both ends of an attachment are nodes of the graph, and it starts at an
 *    `attached` node.
 * 2. An attachment has a non-empty kind and a valid input index, and appears
 *    only once.
 * 3. An `attached` node has no edge. Attachments are its only links.
 * 4. Attachments have no cycles.
 * 5. Each `attached` node leads, through attachments, to a node that the
 *    trigger reaches. No other node could ever use it.
 *
 * `reachableFromTrigger` holds the trigger and the nodes that its edges reach.
 */
export function validateAttachments(
	graph: WorkflowGraph,
	reachableFromTrigger: ReadonlySet<string>,
): void {
	const attachments = graph.attachments ?? [];
	const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
	const name = createNodeLabeler(graph);
	const label = (attachment: GraphAttachment) =>
		`Attachment ${name(attachment.from)} -> ${name(attachment.to)}`;

	const seen = new Set<string>();
	for (const attachment of attachments) {
		for (const endpoint of [attachment.from, attachment.to]) {
			if (!nodesById.has(endpoint)) {
				throw new GraphValidationError(
					`${label(attachment)} references ${endpoint}, which is not a node in the graph`,
				);
			}
		}
		if (nodesById.get(attachment.from)?.type !== 'attached') {
			throw new GraphValidationError(
				`${label(attachment)} starts at ${name(attachment.from)}, which is not an attached node`,
			);
		}
		if (attachment.kind.length === 0) {
			throw new GraphValidationError(`${label(attachment)} has no kind`);
		}
		const index = attachment.inputIndex;
		if (!Number.isInteger(index) || index < 0) {
			throw new GraphValidationError(
				`${label(attachment)} has input index ${index}; input indices are non-negative integers`,
			);
		}
		if (index > MAX_SLOT_INDEX) {
			throw new GraphValidationError(
				`${label(attachment)} has input index ${index}; input indices above ${MAX_SLOT_INDEX} are not supported yet`,
			);
		}
		const key = JSON.stringify([attachment.from, attachment.to, attachment.kind, index]);
		if (seen.has(key)) {
			throw new GraphValidationError(
				`${label(attachment)} of kind ${attachment.kind} into input index ${index} appears more than once`,
			);
		}
		seen.add(key);
	}

	const attachedNodeIds = new Set(
		graph.nodes.filter((node) => node.type === 'attached').map((node) => node.id),
	);
	if (attachedNodeIds.size === 0) return;

	for (const edge of graph.edges) {
		const attachedEnd = [edge.from, edge.to].find((id) => attachedNodeIds.has(id));
		if (attachedEnd !== undefined) {
			throw new GraphValidationError(
				`Edge ${name(edge.from)} -> ${name(edge.to)} links attached node ${name(attachedEnd)}; an attached node links to other nodes only through attachments`,
			);
		}
	}

	const outgoing = groupByFrom(attachments);

	const cycle = findCycle(attachedNodeIds, outgoing);
	if (cycle) {
		throw new GraphValidationError(
			`Attached nodes ${cycle.map(name).join(', ')} form a cycle of attachments`,
		);
	}

	for (const nodeId of attachedNodeIds) {
		if (!leadsToAny(nodeId, outgoing, reachableFromTrigger)) {
			throw new GraphValidationError(
				`Attached node ${name(nodeId)} does not lead to a node that the trigger reaches, so no node can use it`,
			);
		}
	}
}

/**
 * The target check for an action. The action must target an `attached` node
 * that leads, through attachments, to the declaring node. Each attachment on
 * the path must have a kind that the node it attaches to lists in
 * `actionTargetKinds`. Returns `null` when there is no such path.
 *
 * When the target has several valid paths, the first hop decides where its run
 * is shown:
 *
 * - With `attachedToNodeId`, the first hop must attach to that node and lie on
 *   a valid path. There is no fallback.
 * - Without it, a direct attachment to the declaring node wins. Otherwise the
 *   first valid path in the order of `graph.attachments` wins.
 *
 * The choice never decides whether a node on the path runs: the declaring
 * node does.
 */
export function findActionTargetPath(
	graph: WorkflowGraph,
	declaringNodeId: string,
	targetNodeId: string,
	attachedToNodeId?: string,
): ActionTargetPath | null {
	if (targetNodeId === declaringNodeId) return null;

	const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
	if (nodesById.get(targetNodeId)?.type !== 'attached') return null;

	const allowedHops = (graph.attachments ?? []).filter((attachment) =>
		acceptsAsTarget(nodesById.get(attachment.to), attachment.kind),
	);
	const outgoing = groupByFrom(allowedHops);
	const reachesDeclaringNode = (nodeId: string) =>
		leadsToAny(nodeId, outgoing, new Set([declaringNodeId]));

	const firstHops = (outgoing.get(targetNodeId) ?? []).filter((hop) =>
		reachesDeclaringNode(hop.to),
	);

	const chosen =
		attachedToNodeId !== undefined
			? firstHops.find((hop) => hop.to === attachedToNodeId)
			: (firstHops.find((hop) => hop.to === declaringNodeId) ?? firstHops[0]);

	return chosen ? { kind: chosen.kind, attachedToNodeId: chosen.to } : null;
}

function acceptsAsTarget(node: GraphNode | undefined, kind: string): boolean {
	return node?.actionTargetKinds?.includes(kind) ?? false;
}

function groupByFrom(attachments: GraphAttachment[]): Map<string, GraphAttachment[]> {
	const outgoing = new Map<string, GraphAttachment[]>();
	for (const attachment of attachments) {
		const list = outgoing.get(attachment.from);
		if (list) list.push(attachment);
		else outgoing.set(attachment.from, [attachment]);
	}
	return outgoing;
}

/**
 * True when `nodeId` is in `targets` or leads to one of them through
 * `outgoing`. Tracks visited nodes, so it also ends on a graph that was not
 * validated and has a cycle.
 */
function leadsToAny(
	nodeId: string,
	outgoing: Map<string, GraphAttachment[]>,
	targets: ReadonlySet<string>,
): boolean {
	const visited = new Set([nodeId]);
	const queue = [nodeId];
	for (let i = 0; i < queue.length; i++) {
		if (targets.has(queue[i])) return true;
		for (const { to } of outgoing.get(queue[i]) ?? []) {
			if (visited.has(to)) continue;
			visited.add(to);
			queue.push(to);
		}
	}
	return false;
}

/** The nodes of one cycle through `outgoing`, in path order, or `undefined` if there is none. */
function findCycle(
	startIds: Iterable<string>,
	outgoing: Map<string, GraphAttachment[]>,
): string[] | undefined {
	const done = new Set<string>();
	const path: string[] = [];
	const onPath = new Set<string>();

	const visit = (nodeId: string): string[] | undefined => {
		if (onPath.has(nodeId)) return path.slice(path.indexOf(nodeId));
		if (done.has(nodeId)) return undefined;
		path.push(nodeId);
		onPath.add(nodeId);
		for (const { to } of outgoing.get(nodeId) ?? []) {
			const cycle = visit(to);
			if (cycle) return cycle;
		}
		path.pop();
		onPath.delete(nodeId);
		done.add(nodeId);
		return undefined;
	};

	for (const nodeId of startIds) {
		const cycle = visit(nodeId);
		if (cycle) return cycle;
	}
	return undefined;
}
