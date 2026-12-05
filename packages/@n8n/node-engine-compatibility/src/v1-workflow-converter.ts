import { isBatchStepConfig } from '@n8n/engine';
import type {
	BatchStepConfig,
	GraphAttachment,
	GraphEdge,
	GraphNode,
	WorkflowGraph,
} from '@n8n/engine';
import type { INode, INodeConnections, IWorkflowBase } from 'n8n-workflow';
import { getChildNodes, isTriggerNodeType } from 'n8n-workflow';

import {
	AI_TOOL_CONNECTION_TYPE,
	DEFAULT_BATCH_SIZE,
	MAIN_CONNECTION_TYPE,
	MERGE_TYPE,
	SPLIT_IN_BATCHES_TYPE,
	SPLIT_IN_BATCHES_TYPE_VERSION,
	TOOL_WORKFLOW_TYPE,
} from './constants';
import {
	AmbiguousTriggerError,
	NotATriggerError,
	UnknownTriggerError,
	UnsupportedConnectionTypeError,
	UnsupportedCycleError,
	UnsupportedLoopEntryError,
	UnsupportedWorkflowError,
} from './errors';
import { isRecord } from './guards';
import type { TriggerStepConfig, V1NodeStepConfig } from './types';

/** Node settings the step executor ignores, with the label the editor shows for each. */
const UNSUPPORTED_EXECUTION_SETTINGS: Array<
	[keyof Pick<INode, 'retryOnFail' | 'executeOnce'>, string]
> = [
	['retryOnFail', 'Retry On Fail'],
	['executeOnce', 'Execute Once'],
];

/**
 * Converts a v1 workflow (node-based JSON) into the Engine v2 `WorkflowGraph`.
 *
 * A pure, deterministic topology translation: it maps nodes and connections to
 * graph nodes and edges and never executes anything. Supported surface is kept
 * deliberately small (see the converter tests); unsupported constructs are
 * rejected with a clear error rather than silently mistranslated.
 *
 * One trigger node becomes the `trigger` step, and the caller names which
 * trigger fired. With no name we take the sole trigger, and reject a workflow
 * with several, because guessing would run the wrong branch. The graph is
 * rooted at that trigger, so nodes it cannot reach are left out.
 *
 * Branching is purely structural, so an edge records which output slot feeds
 * which input slot, nothing more. Branches leaving the same node are
 * unordered, so the engine may run them in parallel. This deliberately
 * **diverges from v1**, which runs them one after another in connection order.
 * If branch B must run after branch A, that needs a connection from A to B.
 * We do not invent connections to force v1 order. If it is ever needed, the
 * engine can be made to support running branches one at a time.
 *
 * Disabled nodes never appear in the graph: every edge into their input
 * slot 0 is joined to every edge leaving them, so A -> disabled -> B becomes
 * A -> B, keeping A's `outputIndex` and B's `inputIndex`. Input slot 0 is
 * the only one joined because v1 passes nothing else through. On the way out
 * we keep edges from every output slot, deliberately **diverging from v1**,
 * where the pass-through data leaves on output 0 only.
 *
 * The only cycle allowed is a Split In Batches loop: items leave the batch
 * node, traverse the body, and return on an edge marked `isBackEdge`. We can
 * only tell which edge is the return when the sole way into a loop, at every
 * nesting level, is through its batch node. Hence cycles with no batch node,
 * loops entered mid-body, and loops with more than one candidate entry are
 * all rejected.
 *
 * Sub-nodes (a chat model, a memory, a tool) connect to the node that uses
 * them through a connection other than `main`. The trigger does not reach them
 * over `main`, so we collect them, recursively, from the nodes that the trigger
 * reaches over the edges after the splice, and add them as `attached` nodes.
 * Each of their connections becomes an attachment of the same kind and input
 * index. A disabled sub-node is dropped and cuts the chain: its own sub-nodes
 * are kept only if a kept node uses them. A node in the main flow cannot also
 * be a sub-node, so a connection other than `main` out of such a node is
 * rejected. A connection into a kept node whose key and type disagree, where
 * one of them is `main`, is rejected too. Without a trigger, every node counts
 * as in the main flow.
 */
export interface ConvertOptions {
	/**
	 * Let the named root be a non-trigger node. v1 starts a partial run at the
	 * nearest node with run data when no trigger has any; its outputs then stand
	 * in for the trigger payload.
	 */
	allowNonTriggerRoot?: boolean;
	/**
	 * Tells if a second run of the node has the same effect as one run. The
	 * converter has no node types, so the caller supplies the answer. The
	 * converter writes it on the graph node. Absent, no node is idempotent.
	 */
	isIdempotent?: (node: INode) => boolean;
}

export class V1WorkflowConverter {
	convert(
		workflow: IWorkflowBase,
		firedTriggerName?: string,
		options: ConvertOptions = {},
	): WorkflowGraph {
		const trigger = this.resolveFiredTrigger(workflow, firedTriggerName, options);
		// Rooted first: a disabled node must not cut the reachable set short.
		const rooted = trigger === undefined ? workflow : rootAt(workflow, trigger);
		const mainNodes = rooted.nodes.filter((node) => node.disabled !== true);
		const disabledNodeIds = rooted.nodes
			.filter((node) => node.disabled === true)
			.map((node) => node.id);

		// Before the edges, so a node setting is reported before a connection type.
		const mainGraphNodes = new Map(
			mainNodes.map((node) => [node.id, this.toGraphNode(node, trigger?.id, options.isIdempotent)]),
		);

		let edges = this.toEdges(rooted);
		edges = this.spliceOutDisabledNodes(edges, disabledNodeIds);
		edges = this.dedupeEdges(edges);

		// Only a node that the trigger still reaches after the splice can run, so
		// only its sub-nodes are kept. A node behind input 1 or higher of a
		// disabled node stays idle, as in v1.
		const subNodes =
			trigger === undefined
				? []
				: collectSubNodes(workflow, reachedFrom(trigger.id, edges), rooted.nodes);

		// In canvas order, top to bottom and then left to right, as v1 orders the
		// branches it runs. Anything that reads the graph in node order sees the same order.
		const nodes = mainNodes
			.concat(subNodes)
			.sort((a, b) => a.position[1] - b.position[1] || a.position[0] - b.position[0])
			.map(
				(node) => mainGraphNodes.get(node.id) ?? this.toAttachedNode(node, options.isIdempotent),
			);

		this.markBackEdges(nodes, edges);

		const attachments = this.toAttachments(workflow, subNodes, nodes);
		if (attachments.length === 0) return { nodes, edges };

		this.setActionTargetKinds(nodes, attachments);
		return { nodes, edges, attachments };
	}

	/** What counts as a trigger is a type heuristic: there is no `INodeTypes` here. */
	private resolveFiredTrigger(
		workflow: IWorkflowBase,
		firedTriggerName?: string,
		options: ConvertOptions = {},
	): INode | undefined {
		const liveNodes = workflow.nodes.filter((node) => node.disabled !== true);

		if (firedTriggerName !== undefined) {
			const fired = liveNodes.find((node) => node.name === firedTriggerName);
			if (fired === undefined) throw new UnknownTriggerError(firedTriggerName);
			// A non-trigger named here would lose its own work: the step drops its
			// parameters and stands in for the payload. A caller that supplies that
			// payload, as a partial run does, may opt in.
			if (!options.allowNonTriggerRoot && !isTriggerNodeType(fired.type)) {
				throw new NotATriggerError(fired.name, fired.type);
			}
			return fired;
		}

		const triggers = liveNodes.filter((node) => isTriggerNodeType(node.type));
		if (triggers.length > 1) {
			throw new AmbiguousTriggerError(triggers.map((node) => node.name));
		}

		// A trigger-less workflow is the engine's to reject.
		return triggers[0];
	}

	private toGraphNode(
		node: INode,
		firedTriggerId?: string,
		isIdempotent?: (node: INode) => boolean,
	): GraphNode {
		if (node.id === firedTriggerId) {
			const config: TriggerStepConfig = {
				nodeType: node.type,
				typeVersion: node.typeVersion,
				parameters: node.parameters,
			};

			return { id: node.id, name: node.name, type: 'trigger', config };
		}

		if (node.onError === 'continueErrorOutput') {
			throw new UnsupportedWorkflowError(
				`Node "${node.name}" uses onError=continueErrorOutput, which is not supported yet.`,
			);
		}

		this.assertSupportedNodeType(node);
		this.assertSupportedExecutionSettings(node);

		if (node.type === MERGE_TYPE) this.assertSupportedMergeMode(node);

		if (node.type === SPLIT_IN_BATCHES_TYPE) {
			// The engine runs a batch node itself, and does not apply this setting.
			if (node.alwaysOutputData === true) {
				throw new UnsupportedWorkflowError(
					`Node "${node.name}" is a Split In Batches node with Always Output Data, which is not supported yet.`,
				);
			}
			return { id: node.id, name: node.name, type: 'batch', config: toBatchConfig(node) };
		}

		return this.toV1NodeStep(node, 'v1-node', isIdempotent);
	}

	/**
	 * A sub-node has no `main` output and so no error output to route to.
	 * `onError=continueErrorOutput` is not refused here, and it does not set
	 * `continueOnFail`.
	 */
	private toAttachedNode(node: INode, isIdempotent?: (node: INode) => boolean): GraphNode {
		this.assertSupportedNodeType(node);
		this.assertSupportedExecutionSettings(node);

		return this.toV1NodeStep(node, 'attached', isIdempotent);
	}

	private toV1NodeStep(
		node: INode,
		type: 'v1-node' | 'attached',
		isIdempotent?: (node: INode) => boolean,
	): GraphNode {
		const config: V1NodeStepConfig = {
			nodeType: node.type,
			typeVersion: node.typeVersion,
			parameters: node.parameters,
			continueOnFail: node.continueOnFail === true || node.onError === 'continueRegularOutput',
		};
		// Set only when present, so a node without them serializes without the keys.
		if (node.alwaysOutputData === true) config.alwaysOutputData = true;
		if (node.credentials !== undefined) config.credentials = node.credentials;

		const graphNode: GraphNode = { id: node.id, name: node.name, type, config };
		// Set only when true, so every other node serializes without the key.
		if (isIdempotent?.(node) === true) graphNode.idempotent = true;
		return graphNode;
	}

	private assertSupportedNodeType(node: INode): void {
		if (node.type === TOOL_WORKFLOW_TYPE) {
			throw new UnsupportedWorkflowError(
				`Node "${node.name}" is a "Call n8n Workflow" tool, which engine v2 does not support yet.`,
			);
		}
	}

	/**
	 * The step executor does not apply these node settings yet, so a workflow
	 * that relies on one is refused instead of run with the setting ignored.
	 */
	private assertSupportedExecutionSettings(node: INode): void {
		const unsupported = UNSUPPORTED_EXECUTION_SETTINGS.find(([key]) => node[key] === true);
		if (unsupported) {
			throw new UnsupportedWorkflowError(
				`Node "${node.name}" uses ${unsupported[1]}, which is not supported yet.`,
			);
		}
	}

	/**
	 * chooseBranch waits for data on every input, but the engine runs a node
	 * once any input is live. An expression-valued mode could resolve to
	 * chooseBranch at run time (`noDataExpression` only binds the UI), so it
	 * is rejected too, except on Merge v1, which predates chooseBranch.
	 */
	private assertSupportedMergeMode(node: INode): void {
		const mode = node.parameters.mode;
		if (mode === 'chooseBranch') {
			throw new UnsupportedWorkflowError(
				`Node "${node.name}" uses Merge mode "chooseBranch", which is not supported yet.`,
			);
		}
		if (node.typeVersion >= 2 && typeof mode === 'string' && mode.startsWith('=')) {
			throw new UnsupportedWorkflowError(
				`Node "${node.name}" sets its Merge mode with an expression, which cannot be checked at conversion time. Use a literal mode.`,
			);
		}
	}

	private toEdges(workflow: IWorkflowBase): GraphEdge[] {
		const idsByName = new Map(workflow.nodes.map((node) => [node.name, node.id]));

		return Object.entries(workflow.connections).flatMap(([sourceName, connectionsByType]) =>
			this.toEdgesForSource(sourceName, connectionsByType, idsByName),
		);
	}

	/**
	 * v1 connections of one source node have the shape
	 * `{ main: [ [connection, ...], null, [connection, ...] ] }`: connections
	 * grouped by type, then by the source's output slot, where a slot with
	 * nothing connected may hold null.
	 */
	private toEdgesForSource(
		sourceName: string,
		connectionsByType: INodeConnections,
		idsByName: Map<string, string>,
	): GraphEdge[] {
		const from = idsByName.get(sourceName);
		const edges: GraphEdge[] = [];

		for (const [connectionType, outputSlots] of Object.entries(connectionsByType)) {
			this.validateSupportedConnectionType(sourceName, connectionType);

			for (let outputIndex = 0; outputIndex < outputSlots.length; outputIndex++) {
				for (const connection of outputSlots[outputIndex] ?? []) {
					this.validateSupportedConnectionType(sourceName, connection.type);

					const to = idsByName.get(connection.node);

					// v1 skips connections whose endpoint no longer exists, so dropping
					// them is the faithful translation
					if (from === undefined || to === undefined) continue;

					edges.push({ from, to, outputIndex, inputIndex: connection.index });
				}
			}
		}

		return edges;
	}

	private validateSupportedConnectionType(nodeName: string, connectionType: string): void {
		if (connectionType !== MAIN_CONNECTION_TYPE) {
			throw new UnsupportedConnectionTypeError(nodeName, connectionType);
		}
	}

	private spliceOutDisabledNodes(edges: GraphEdge[], disabledNodeIds: string[]): GraphEdge[] {
		for (const disabledNodeId of disabledNodeIds) {
			const incoming = edges.filter(
				(edge) =>
					edge.to === disabledNodeId && edge.from !== disabledNodeId && edge.inputIndex === 0,
			);
			const outgoing = edges.filter(
				(edge) => edge.from === disabledNodeId && edge.to !== disabledNodeId,
			);
			const spliced = incoming.flatMap((into) =>
				outgoing.map((outOf) => ({
					from: into.from,
					to: outOf.to,
					outputIndex: into.outputIndex,
					inputIndex: outOf.inputIndex,
				})),
			);

			edges = this.dedupeEdges(
				edges
					.filter((edge) => edge.from !== disabledNodeId && edge.to !== disabledNodeId)
					.concat(spliced),
			);
		}

		return edges;
	}

	private dedupeEdges(edges: GraphEdge[]): GraphEdge[] {
		const byKey = new Map<string, GraphEdge>();
		for (const edge of edges) {
			byKey.set(`${edge.from}|${edge.to}|${edge.outputIndex}|${edge.inputIndex}`, edge);
		}
		return [...byKey.values()];
	}

	/**
	 * Turns the connections out of each sub-node into attachments. An
	 * attachment into a node that is not in the graph is dropped. The order is
	 * the v1 order: source node, then output slot, then connection.
	 */
	private toAttachments(
		workflow: IWorkflowBase,
		subNodes: INode[],
		graphNodes: GraphNode[],
	): GraphAttachment[] {
		const idsByName = new Map(workflow.nodes.map((node) => [node.name, node.id]));
		const subNodeIdsByName = new Map(subNodes.map((node) => [node.name, node.id]));
		const graphNodeIds = new Set(graphNodes.map((node) => node.id));
		const byKey = new Map<string, GraphAttachment>();
		const toolPairs = new Set<string>();

		for (const [sourceName, connectionsByType] of Object.entries(workflow.connections)) {
			const from = subNodeIdsByName.get(sourceName);
			if (from === undefined) continue;

			for (const [connectionType, outputSlots] of Object.entries(connectionsByType)) {
				if (connectionType === MAIN_CONNECTION_TYPE) continue;

				for (const outputSlot of outputSlots) {
					for (const connection of outputSlot ?? []) {
						if (connection.type === MAIN_CONNECTION_TYPE) continue;

						const to = idsByName.get(connection.node);
						if (to === undefined || !graphNodeIds.has(to)) continue;

						const attachment = { from, to, kind: connection.type, inputIndex: connection.index };
						const key = JSON.stringify([from, to, attachment.kind, attachment.inputIndex]);
						if (byKey.has(key)) continue;

						// The engine allows one action-target attachment between two nodes.
						if (attachment.kind === AI_TOOL_CONNECTION_TYPE) {
							const pair = JSON.stringify([from, to]);
							if (toolPairs.has(pair)) {
								throw new UnsupportedWorkflowError(
									`Node "${sourceName}" attaches to "${connection.node}" as a tool more than once. A tool can attach to a node only once.`,
								);
							}
							toolPairs.add(pair);
						}

						byKey.set(key, attachment);
					}
				}
			}
		}

		return [...byKey.values()];
	}

	/** A node that a tool attaches to accepts tools as action targets, and can declare actions. */
	private setActionTargetKinds(nodes: GraphNode[], attachments: GraphAttachment[]): void {
		const toolUserIds = new Set(
			attachments
				.filter((attachment) => attachment.kind === AI_TOOL_CONNECTION_TYPE)
				.map((attachment) => attachment.to),
		);
		for (const node of nodes) {
			if (toolUserIds.has(node.id)) node.actionTargetKinds = [AI_TOOL_CONNECTION_TYPE];
		}
	}

	/**
	 * Finds every loop, marks its return edges as `isBackEdge`, and rejects
	 * every other cycle, peeling loops from the outside in. Each round: group
	 * the nodes that can reach each other in a circle ({@link computeSccs}),
	 * require each group to have a single valid entry
	 * ({@link resolveSingleBatchEntry}), mark the group's edges into that
	 * entry as returns, and cut them. Cutting breaks the outer circle, so a
	 * nested loop surfaces as its own group in the next round. When nothing
	 * circular remains, every loop is marked.
	 *
	 * Example with a nested loop:
	 *
	 *   ┌───────┐   ┌─────┐    ┌─────┐    ┌──────────┐
	 *   │Trigger├──►│     ├───►│     ├───►│AfterInner│
	 *   └───────┘   │Outer│    │Inner│    └────┬─────┘
	 *               │     │    │     │ ┌────┐  │
	 *               │     │    │     ├►│Body│  │
	 *               └──▲──┘    └──▲──┘ └──┬─┘  │
	 *                  │          └(back)─┘    │
	 *                  └───────(back)──────────┘
	 *
	 *   Round 1 groups {Outer, Inner, Body, AfterInner} with entry Outer, then
	 *   marks and cuts AfterInner -> Outer. Round 2 groups {Inner, Body} with
	 *   entry Inner, then marks and cuts Body -> Inner. Round 3 finds nothing
	 *   circular and stops.
	 *
	 * Only set membership decides, never traversal order, so the outcome does
	 * not depend on node or edge order.
	 */
	private markBackEdges(nodes: GraphNode[], edges: GraphEdge[]): void {
		const batchNodeIds = new Set(nodes.filter((node) => node.type === 'batch').map((n) => n.id));
		const namesById = new Map(nodes.map((node) => [node.id, node.name]));

		let remaining = edges;
		while (remaining.length > 0) {
			const outgoingByNode = new Map<string, GraphEdge[]>();
			const selfLoopNodeIds = new Set<string>();
			for (const edge of remaining) {
				const outgoing = outgoingByNode.get(edge.from);
				if (outgoing) outgoing.push(edge);
				else outgoingByNode.set(edge.from, [edge]);
				if (edge.from === edge.to) selfLoopNodeIds.add(edge.from);
			}

			const cyclicSccs = this.computeSccs(nodes, outgoingByNode).filter(
				(members) => members.length > 1 || selfLoopNodeIds.has(members[0]),
			);
			if (cyclicSccs.length === 0) return;

			for (const members of cyclicSccs) {
				const entryId = this.resolveSingleBatchEntry(members, remaining, batchNodeIds, namesById);
				const memberSet = new Set(members);
				for (const edge of remaining) {
					if (edge.to === entryId && memberSet.has(edge.from)) edge.isBackEdge = true;
				}
			}

			remaining = remaining.filter((edge) => !edge.isBackEdge);
		}
	}

	/**
	 * A loop is convertible only when there is exactly one way into it from
	 * the outside and that way in is the batch node. Otherwise there is no
	 * single answer to which edge is the return. A loop that nothing points
	 * into has no outside entries, so its batch node stands in, provided it
	 * has exactly one.
	 */
	private resolveSingleBatchEntry(
		members: string[],
		edges: GraphEdge[],
		batchNodeIds: Set<string>,
		namesById: Map<string, string>,
	): string {
		const memberSet = new Set(members);
		const toNames = (ids: string[]) => ids.map((id) => namesById.get(id) ?? id);

		const batchMembers = members.filter((id) => batchNodeIds.has(id));
		if (batchMembers.length === 0) {
			throw new UnsupportedCycleError(toNames(members));
		}

		const externalEntries = new Set<string>();
		for (const edge of edges) {
			if (memberSet.has(edge.to) && !memberSet.has(edge.from)) externalEntries.add(edge.to);
		}

		const entries = externalEntries.size > 0 ? [...externalEntries] : batchMembers;
		if (entries.length !== 1 || !batchNodeIds.has(entries[0])) {
			throw new UnsupportedLoopEntryError(toNames(members), toNames(entries));
		}

		return entries[0];
	}

	/**
	 * Splits the nodes into groups (strongly connected components): two nodes
	 * share a group when you can walk from one to the other and back along
	 * edges, through any number of nodes. A -> B -> C -> A puts all three in
	 * one group. A node on no such round trip is a group of one, so a group
	 * with more than one member, or with a self-loop, is a cycle.
	 * Textbook Tarjan's algorithm, best reviewed against a reference:
	 * https://en.wikipedia.org/wiki/Tarjan%27s_strongly_connected_components_algorithm
	 */
	private computeSccs(nodes: GraphNode[], outgoingByNode: Map<string, GraphEdge[]>): string[][] {
		const indexById = new Map<string, number>();
		const lowlinkById = new Map<string, number>();
		const stack: string[] = [];
		const onStack = new Set<string>();
		const sccs: string[][] = [];
		let nextIndex = 0;

		const connect = (nodeId: string): void => {
			indexById.set(nodeId, nextIndex);
			lowlinkById.set(nodeId, nextIndex);
			nextIndex += 1;
			stack.push(nodeId);
			onStack.add(nodeId);

			for (const edge of outgoingByNode.get(nodeId) ?? []) {
				if (!indexById.has(edge.to)) {
					connect(edge.to);
					lowlinkById.set(nodeId, Math.min(lowlinkById.get(nodeId)!, lowlinkById.get(edge.to)!));
				} else if (onStack.has(edge.to)) {
					lowlinkById.set(nodeId, Math.min(lowlinkById.get(nodeId)!, indexById.get(edge.to)!));
				}
			}

			if (lowlinkById.get(nodeId) === indexById.get(nodeId)) {
				const members: string[] = [];
				let member: string;
				do {
					member = stack.pop()!;
					onStack.delete(member);
					members.push(member);
				} while (member !== nodeId);
				sccs.push(members);
			}
		};

		for (const node of nodes) {
			if (!indexById.has(node.id)) connect(node.id);
		}

		return sccs;
	}
}

/**
 * Keeps the trigger and everything it reaches.
 *
 * Connections go too, not just nodes: a dropped branch's connection type is
 * still checked, and would fail a conversion it has no part in.
 */
function rootAt(workflow: IWorkflowBase, trigger: INode): IWorkflowBase {
	const reachable = new Set([
		trigger.name,
		...getChildNodes(workflow.connections, trigger.name, MAIN_CONNECTION_TYPE, -1),
	]);

	return {
		...workflow,
		nodes: workflow.nodes.filter((node) => reachable.has(node.name)),
		connections: Object.fromEntries(
			Object.entries(workflow.connections).filter(([sourceName]) => reachable.has(sourceName)),
		),
	};
}

/** The ids of the nodes that the edges reach from `rootId`, including `rootId`. */
function reachedFrom(rootId: string, edges: GraphEdge[]): Set<string> {
	const reached = new Set([rootId]);
	const queue = [rootId];
	for (let i = 0; i < queue.length; i++) {
		for (const edge of edges) {
			if (edge.from !== queue[i] || reached.has(edge.to)) continue;
			reached.add(edge.to);
			queue.push(edge.to);
		}
	}
	return reached;
}

/**
 * The enabled sub-nodes of the nodes in `reachedIds`, recursively, in workflow
 * order. A sub-node connects to the node that uses it through a connection
 * that is not `main` by its key nor by its type. Only these connections
 * become attachments, so each sub-node has at least one attachment. A
 * disabled node does not pass the search on. A node in `mainNodes` is never a
 * sub-node: its connection other than `main` is rejected with the edges.
 *
 * v1 reads a sub-node connection by its type, but runs a `main` connection by
 * its key. So a connection into a kept node whose key and type disagree, and
 * one of them is `main`, has no faithful translation and is rejected.
 */
function collectSubNodes(
	workflow: IWorkflowBase,
	reachedIds: Set<string>,
	mainNodes: INode[],
): INode[] {
	const nodesByName = new Map(workflow.nodes.map((node) => [node.name, node]));
	const mainNodeNames = new Set(mainNodes.map((node) => node.name));

	const subNodeSourcesByTarget = new Map<string, string[]>();
	const mismatchesByTarget = new Map<
		string,
		Array<{ source: string; key: string; type: string }>
	>();
	for (const [sourceName, connectionsByType] of Object.entries(workflow.connections)) {
		for (const [connectionType, outputSlots] of Object.entries(connectionsByType)) {
			for (const outputSlot of outputSlots) {
				for (const connection of outputSlot ?? []) {
					const isMainByKey = connectionType === MAIN_CONNECTION_TYPE;
					const isMainByType = connection.type === MAIN_CONNECTION_TYPE;
					if (isMainByKey && isMainByType) continue;

					if (isMainByKey || isMainByType) {
						const mismatch = { source: sourceName, key: connectionType, type: connection.type };
						const mismatches = mismatchesByTarget.get(connection.node);
						if (mismatches) mismatches.push(mismatch);
						else mismatchesByTarget.set(connection.node, [mismatch]);
						continue;
					}

					const sources = subNodeSourcesByTarget.get(connection.node);
					if (sources) sources.push(sourceName);
					else subNodeSourcesByTarget.set(connection.node, [sourceName]);
				}
			}
		}
	}

	const subNodeNames = new Set<string>();
	const queue = mainNodes.filter((node) => reachedIds.has(node.id)).map((node) => node.name);
	for (let i = 0; i < queue.length; i++) {
		for (const { source, key, type } of mismatchesByTarget.get(queue[i]) ?? []) {
			// A main-flow source is checked with the edges.
			if (mainNodeNames.has(source)) continue;
			const node = nodesByName.get(source);
			if (node === undefined || node.disabled === true) continue;
			throw new UnsupportedWorkflowError(
				`Node "${source}" has a connection of type "${type}" stored under "${key}". A connection whose type differs from the key it is stored under is not supported.`,
			);
		}

		for (const name of subNodeSourcesByTarget.get(queue[i]) ?? []) {
			if (mainNodeNames.has(name) || subNodeNames.has(name)) continue;
			const node = nodesByName.get(name);
			if (node === undefined || node.disabled === true) continue;
			subNodeNames.add(name);
			queue.push(name);
		}
	}

	return workflow.nodes.filter((node) => subNodeNames.has(node.name));
}

function toBatchConfig(node: INode): BatchStepConfig {
	if (node.typeVersion !== SPLIT_IN_BATCHES_TYPE_VERSION) {
		throw new UnsupportedWorkflowError(
			`Node "${node.name}" is a Split In Batches of version ${node.typeVersion}, and only version ${SPLIT_IN_BATCHES_TYPE_VERSION} is supported.`,
		);
	}

	// Each pass slices a list fixed at the first pass, so nothing can restart a
	// loop halfway through.
	const options: unknown = node.parameters?.options;
	if (typeof options === 'string') {
		throw new UnsupportedWorkflowError(
			`Node "${node.name}" sets its options from an expression. Engine v2 needs the options before the workflow runs. Use fixed options.`,
		);
	}

	const reset = isRecord(options) ? options.reset : undefined;
	if (reset !== undefined && reset !== false) {
		throw new UnsupportedWorkflowError(
			`Node "${node.name}" uses the reset option, which is not supported yet.`,
		);
	}

	const batchSize: unknown = node.parameters?.batchSize ?? DEFAULT_BATCH_SIZE;

	if (typeof batchSize === 'string') {
		throw new UnsupportedWorkflowError(
			`Node "${node.name}" sets its batch size from an expression. Engine v2 needs the batch size before the workflow runs. Use a fixed batch size.`,
		);
	}

	const config = { batchSize };

	if (!isBatchStepConfig(config)) {
		throw new UnsupportedWorkflowError(
			`Node "${node.name}" has a batch size of ${String(batchSize)}, and it must be a whole number of at least 1.`,
		);
	}

	return config;
}
