import { isBatchStepConfig } from '@n8n/engine';
import type {
	BatchStepConfig,
	GraphEdge,
	GraphNode,
	RetryPolicy,
	WorkflowGraph,
} from '@n8n/engine';
import type { IConnection, INode, INodeConnections, IWorkflowBase } from 'n8n-workflow';
import { NodeConnectionTypes, getChildNodes, isTriggerNodeType } from 'n8n-workflow';

import {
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
import type { SubNode, TriggerStepConfig, V1NodeStepConfig } from './types';

type ExecutionSetting = [keyof Pick<INode, 'retryOnFail' | 'executeOnce'>, string];

/**
 * Node settings that a sub-node cannot use yet, with the label the editor
 * shows for each. Both are only checked against the v1 semantics for
 * main-flow nodes so far.
 */
const UNSUPPORTED_SUB_NODE_EXECUTION_SETTINGS: ExecutionSetting[] = [
	['retryOnFail', 'Retry On Fail'],
	['executeOnce', 'Execute Once'],
];

/** The bounds v1 applies to the retry settings of a node (`getRetryParams` in `workflow-execute.ts`). */
const RETRY_DEFAULTS = { maxTries: 3, waitBetweenTriesMs: 1000 };
const RETRY_BOUNDS = { maxTries: [2, 5], waitBetweenTriesMs: [0, 5000] } as const;

const clamp = (value: number, [min, max]: readonly [number, number]) =>
	Math.min(max, Math.max(min, value));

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
 * rooted at that trigger, so nodes it cannot reach are left out, except the
 * spawnable sub-nodes of the nodes it reaches.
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
 * Sub-nodes, such as the chat model or the tools of an AI Agent, connect to
 * their root node over a connection other than `main`. The engine does not
 * know them: the config of the root node holds the tree of its sub-nodes.
 * Certain sub-nodes can run as spawned steps in the engine (e.g. ones
 * connected via `ai_tool` connections).
 * These spawnable nodes are also in the node list of the graph but without
 * edges. Every other sub-node runs inside its root node and is not in the
 * graph. A node that the trigger reaches over `main` cannot also be a
 * sub-node.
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
		// Before the sub-nodes are read, so that an error is thrown if a node in the
		// main flow also has a sub-node connection.
		let edges = this.toEdges(rooted);

		const mainNodes = rooted.nodes.filter((node) => node.disabled !== true);
		// Trigger node is not run in the engine, so its sub-nodes are not relevant.
		const subNodeTrees = new SubNodeTrees(
			workflow,
			mainNodes.filter((node) => node.id !== trigger?.id),
		);

		// In canvas order, top to bottom and then left to right, as v1 orders the
		// branches it runs. Anything that reads the graph in node order sees the same order.
		const liveNodes = [...mainNodes, ...subNodeTrees.spawnable].sort(
			(a, b) => a.position[1] - b.position[1] || a.position[0] - b.position[0],
		);
		const disabledNodeIds = rooted.nodes
			.filter((node) => node.disabled === true)
			.map((node) => node.id);

		const nodes = liveNodes.map((node) =>
			this.toGraphNode(node, subNodeTrees, trigger?.id, options.isIdempotent),
		);

		edges = this.spliceOutDisabledNodes(edges, disabledNodeIds);
		edges = this.dedupeEdges(edges);
		this.markBackEdges(nodes, edges);

		return { nodes, edges };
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
		subNodeTrees: SubNodeTrees,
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

		if (node.type === MERGE_TYPE) this.assertSupportedMergeMode(node);

		if (node.type === SPLIT_IN_BATCHES_TYPE) {
			// The engine runs a batch node itself, and does not apply these settings.
			if (node.alwaysOutputData === true) {
				throw new UnsupportedWorkflowError(
					`Node "${node.name}" is a Split In Batches node with Always Output Data, which is not supported yet.`,
				);
			}
			if (node.executeOnce === true) {
				throw new UnsupportedWorkflowError(
					`Node "${node.name}" is a Split In Batches node with Execute Once, which is not supported yet.`,
				);
			}
			if (node.retryOnFail === true) {
				throw new UnsupportedWorkflowError(
					`Node "${node.name}" is a Split In Batches node with Retry On Fail, which is not supported yet.`,
				);
			}
			return { id: node.id, name: node.name, type: 'batch', config: toBatchConfig(node) };
		}

		const config = toV1NodeStepConfig(node, subNodeTrees.subNodesOf(node));
		const graphNode: GraphNode = { id: node.id, name: node.name, type: 'v1-node', config };
		// Set only when true, so every other node serializes without the key.
		if (isIdempotent?.(node) === true) graphNode.idempotent = true;
		const retryPolicy = toRetryPolicy(node);
		if (retryPolicy) graphNode.retryPolicy = retryPolicy;
		return graphNode;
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

/** Whether the node goes on past an error that it throws, as v1's On Error settings say. */
function continuesOnFailure(node: INode): boolean {
	return node.continueOnFail === true || node.onError === 'continueRegularOutput';
}

/**
 * The retry policy of a node, from the node's own settings: Retry On Fail,
 * with v1's defaults and bounds, and On Error, which makes the execution go
 * on past the failure of the last run. Later sources, such as an instance
 * default, merge into the same policy.
 */
function toRetryPolicy(node: INode): RetryPolicy | undefined {
	const retries = node.retryOnFail === true;
	const continues = continuesOnFailure(node);
	if (!retries && !continues) return undefined;

	const policy: RetryPolicy = { retryOn: 'any-error', stopAfter: { attempts: 1 } };
	if (retries) {
		// Rounded up: v1 loops while the try index is below the setting, so 2.5 means 3 tries.
		policy.stopAfter.attempts = clamp(
			Math.ceil(node.maxTries || RETRY_DEFAULTS.maxTries),
			RETRY_BOUNDS.maxTries,
		);
		policy.initialDelayMs = clamp(
			node.waitBetweenTries || RETRY_DEFAULTS.waitBetweenTriesMs,
			RETRY_BOUNDS.waitBetweenTriesMs,
		);
	}
	if (continues) policy.onExhausted = 'continue';
	return policy;
}

function toV1NodeStepConfig(node: INode, subNodes: SubNode[]): V1NodeStepConfig {
	const config: V1NodeStepConfig = {
		nodeType: node.type,
		typeVersion: node.typeVersion,
		parameters: node.parameters,
		// Read by nodes that go on past an error for one item, inside their own run.
		continueOnFail: continuesOnFailure(node),
	};
	// Set only when present, so a node without them serializes without the keys.
	if (node.alwaysOutputData === true) config.alwaysOutputData = true;
	if (node.executeOnce === true) config.executeOnce = true;
	if (node.credentials !== undefined) config.credentials = node.credentials;
	if (subNodes.length > 0) config.subNodes = subNodes;
	return config;
}

/**
 * The step executor does not apply these node settings yet, so a workflow
 * that relies on one is refused instead of run with the setting ignored.
 */
function assertSupportedExecutionSettings(node: INode, settings: ExecutionSetting[]): void {
	const unsupported = settings.find(([key]) => node[key] === true);
	if (unsupported) {
		throw new UnsupportedWorkflowError(
			`Node "${node.name}" uses ${unsupported[1]}, which is not supported yet.`,
		);
	}
}

/**
 * Holds the sub-node trees of the given root nodes.
 * Sub-nodes can have their own sub-nodes recursively.
 */
class SubNodeTrees {
	private readonly nodesByName: Map<string, INode>;

	private readonly connectionsByTarget = new Map<
		string,
		Array<{ sourceName: string; key: string; connection: IConnection }>
	>();

	private readonly subNodesByParent = new Map<string, SubNode[]>();

	private readonly spawnableByName = new Map<string, INode>();

	constructor(workflow: IWorkflowBase, roots: INode[]) {
		this.nodesByName = new Map(workflow.nodes.map((node) => [node.name, node]));

		for (const [sourceName, connectionsByType] of Object.entries(workflow.connections)) {
			for (const [key, outputSlots] of Object.entries(connectionsByType)) {
				for (const slot of outputSlots) {
					for (const connection of slot ?? []) {
						if (key === MAIN_CONNECTION_TYPE && connection.type === MAIN_CONNECTION_TYPE) continue;
						const into = this.connectionsByTarget.get(connection.node) ?? [];
						into.push({ sourceName, key, connection });
						this.connectionsByTarget.set(connection.node, into);
					}
				}
			}
		}

		for (const root of roots) this.readSubNodes(root, []);
	}

	/**
	 * Spawnable sub-nodes are nodes that can run as spawned steps in the engine.
	 * For example, nodes connected via `ai_tool` connections.
	 */
	get spawnable(): INode[] {
		return [...this.spawnableByName.values()];
	}

	subNodesOf(node: INode): SubNode[] {
		return this.subNodesByParent.get(node.name) ?? [];
	}

	private readSubNodes(parent: INode, ancestors: string[]): SubNode[] {
		const known = this.subNodesByParent.get(parent.name);
		if (known !== undefined) return known;

		const path = [...ancestors, parent.name];
		const subNodesByKey = new Map<string, SubNode>();

		for (const { sourceName, key, connection } of this.connectionsByTarget.get(parent.name) ?? []) {
			const source = this.nodesByName.get(sourceName);
			if (source === undefined || source.disabled === true) continue;

			const { type, index } = connection;
			if (type !== key) {
				throw new UnsupportedWorkflowError(
					`Node "${source.name}" has a "${type}" connection stored as "${key}". Engine v2 cannot tell which type to use. Connect the node again.`,
				);
			}

			const entryKey = JSON.stringify([source.name, type, index]);
			if (path.includes(source.name)) {
				const cycle = path.slice(path.indexOf(source.name)).map((name) => `"${name}"`);
				throw new UnsupportedWorkflowError(
					`The sub-nodes ${cycle.join(', ')} connect to each other in a cycle, which is not supported.`,
				);
			}

			this.assertSupportedSubNode(source, parent);
			assertSupportedExecutionSettings(source, UNSUPPORTED_SUB_NODE_EXECUTION_SETTINGS);
			if (type === NodeConnectionTypes.AiTool) {
				this.assertSupportedToolNodeSettings(source);
				this.spawnableByName.set(source.name, source);
			}

			subNodesByKey.set(entryKey, {
				id: source.id,
				name: source.name,
				connectionType: type,
				connectionIndex: index,
				config: toV1NodeStepConfig(source, this.readSubNodes(source, path)),
			});
		}

		const subNodes = [...subNodesByKey.values()];
		this.subNodesByParent.set(parent.name, subNodes);
		return subNodes;
	}

	private assertSupportedSubNode(source: INode, target: INode): void {
		if (isTriggerNodeType(source.type)) {
			throw new UnsupportedWorkflowError(
				`Node "${source.name}" is a trigger, so it cannot be a sub-node of "${target.name}".`,
			);
		}
		if (source.type === SPLIT_IN_BATCHES_TYPE) {
			throw new UnsupportedWorkflowError(
				`Node "${source.name}" is a Split In Batches node, so it cannot be a sub-node of "${target.name}".`,
			);
		}
		if (source.type === TOOL_WORKFLOW_TYPE) {
			throw new UnsupportedWorkflowError(
				`Node "${source.name}" is a Call n8n Workflow tool, which is not supported yet.`,
			);
		}
	}

	/**
	 * The UI hides continueOnFail and onError on a tool sub-node.
	 * Engine v2 does not copy their v1 behavior on a tool yet.
	 * TODO(CET-1298): decide how a tool handles these settings.
	 */
	private assertSupportedToolNodeSettings(node: INode): void {
		if (node.continueOnFail === true || node.onError !== undefined) {
			throw new UnsupportedWorkflowError(
				`Sub-node "${node.name}" has an explicit continueOnFail or onError setting, which is not supported.`,
			);
		}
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
