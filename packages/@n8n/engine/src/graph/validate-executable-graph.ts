import { validateAttachments } from './attachments';
import { GraphValidationError } from './graph-validation.error';
import { validateLoops } from './loops';
import { MAX_SLOT_INDEX } from './slot-index';
import type { WorkflowGraph } from './workflow-graph';
import { createNodeLabeler, getDescendantNodeIds } from './workflow-graph-queries';

export { MAX_SLOT_INDEX };

/**
 * Asserts the graph is one the engine is willing to execute, before any state
 * is created for it. The single place executability rules live; new rules are
 * added here as they arise.
 *
 * Throws `GraphValidationError` for graphs that can never run, and
 * `UnimplementedError` for shapes the engine doesn't support yet.
 */
export function validateExecutableGraph(graph: WorkflowGraph): void {
	const triggers = graph.nodes.filter((node) => node.type === 'trigger');
	if (triggers.length === 0) {
		throw new GraphValidationError('Graph has no trigger node to start from');
	}
	if (triggers.length > 1) {
		throw new GraphValidationError('Graph must have exactly one trigger node');
	}

	const name = createNodeLabeler(graph);

	// A duplicate edge would deliver the same items twice. The v1 converter drops duplicates.
	const seenEdges = new Set<string>();
	for (const edge of graph.edges) {
		const key = JSON.stringify([edge.from, edge.outputIndex, edge.to, edge.inputIndex]);
		if (seenEdges.has(key)) {
			throw new GraphValidationError(
				`Edge ${name(edge.from)} -> ${name(edge.to)} from output slot ${edge.outputIndex} into input slot ${edge.inputIndex} appears more than once`,
			);
		}
		seenEdges.add(key);
	}

	validateLoops(graph);

	const [trigger] = triggers;
	const reachable = new Set([trigger.id, ...getDescendantNodeIds(graph, trigger.id)]);

	// Before the reachability rule below, so an edge out of an attached node gets the
	// attachment error. Duplicate-edge and loop errors still come first.
	validateAttachments(graph, reachable);

	for (const edge of graph.edges) {
		if (reachable.has(edge.to) && !reachable.has(edge.from)) {
			throw new GraphValidationError(
				`Edge ${name(edge.from)} -> ${name(edge.to)} feeds a node the trigger reaches from one it cannot reach, so ${name(edge.to)} would wait on ${name(edge.from)} forever`,
			);
		}
	}

	// Slot indices are structural, so they're enforced here rather than left to
	// the transport boundary.
	for (const edge of graph.edges) {
		for (const index of [edge.outputIndex, edge.inputIndex]) {
			if (!Number.isInteger(index) || index < 0) {
				throw new GraphValidationError(
					`Edge ${name(edge.from)} -> ${name(edge.to)} has slot index ${index}; slot indices are non-negative integers`,
				);
			}
			if (index > MAX_SLOT_INDEX) {
				throw new GraphValidationError(
					`Edge ${name(edge.from)} -> ${name(edge.to)} has slot index ${index}; slot indices above ${MAX_SLOT_INDEX} are not supported yet`,
				);
			}
		}
	}

	validateRetryRules(graph, name);
}

/**
 * One day. A sanity bound, far below where a deadline stops being a valid
 * date. A host that needs a longer wait between runs raises it here.
 */
export const MAX_RETRY_DELAY_MS = 24 * 60 * 60 * 1000;

/**
 * The orchestrator reads the rules of a node each time one of its steps fails,
 * so a bad rule is refused here and not found by a step that just failed.
 */
function validateRetryRules(graph: WorkflowGraph, name: (nodeId: string) => string): void {
	for (const node of graph.nodes) {
		if (node.retry === undefined) continue;
		// Only a v1 node runs code that can fail and run again. The engine runs
		// the other step types itself.
		if (node.type !== 'v1-node') {
			throw new GraphValidationError(
				`Node ${name(node.id)} is a ${node.type} step with retry rules; only a v1-node step can retry`,
			);
		}
		for (const { maxAttempts, initialDelayMs } of node.retry) {
			if (maxAttempts !== undefined && (!Number.isInteger(maxAttempts) || maxAttempts < 1)) {
				throw new GraphValidationError(
					`Node ${name(node.id)} has a retry rule with maxAttempts ${maxAttempts}; maxAttempts is a whole number of at least 1`,
				);
			}
			if (
				initialDelayMs !== undefined &&
				(!Number.isFinite(initialDelayMs) ||
					initialDelayMs < 0 ||
					initialDelayMs > MAX_RETRY_DELAY_MS)
			) {
				throw new GraphValidationError(
					`Node ${name(node.id)} has a retry rule with initialDelayMs ${initialDelayMs}; the delay is a number of milliseconds from 0 to ${MAX_RETRY_DELAY_MS}`,
				);
			}
		}
	}
}
