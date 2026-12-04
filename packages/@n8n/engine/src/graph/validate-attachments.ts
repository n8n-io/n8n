import { GraphValidationError } from './graph-validation.error';
import { MAX_SLOT_INDEX } from './slot-index';
import type { GraphAttachment, WorkflowGraph } from './workflow-graph';
import { createNodeLabeler, findTriggerNode, getAttachedNodeIds } from './workflow-graph-queries';

/**
 * Structural rules for attachments:
 *
 * 1. Both ends of an attachment are nodes of the graph.
 * 2. An attachment has a non-empty kind and a valid input index, and appears
 *    only once.
 * 3. An attached node (a node that an attachment starts at) has no edge and is
 *    not the trigger. Attachments are its only links.
 * 4. Attachments have no cycles.
 * 5. Each attached node leads, through attachments, to at least one node
 *    that the trigger reaches, or no node could ever use it. An attached
 *    node that several nodes share, such as one chat model for two agents, is
 *    one node with several attachments.
 * 6. Two nodes have at most one attachment between them of a kind that the
 *    node it attaches to accepts as an action target, so an action that
 *    targets one of them through the other names exactly one attachment.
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

	const actionTargetLinks = new Set<string>();
	for (const attachment of attachments) {
		if (!nodesById.get(attachment.to)?.actionTargetKinds?.includes(attachment.kind)) continue;
		const link = JSON.stringify([attachment.from, attachment.to]);
		if (actionTargetLinks.has(link)) {
			throw new GraphValidationError(
				`Attached node ${name(attachment.from)} attaches to ${name(attachment.to)} more than once through a kind that ${name(attachment.to)} accepts as an action target`,
			);
		}
		actionTargetLinks.add(link);
	}

	const attachedNodeIds = getAttachedNodeIds(graph);
	if (attachedNodeIds.size === 0) return;

	const trigger = findTriggerNode(graph);
	if (trigger && attachedNodeIds.has(trigger.id)) {
		throw new GraphValidationError(
			`Trigger ${name(trigger.id)} is an attachment on another node; a trigger links to other nodes only through edges, not attachments`,
		);
	}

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
