import { Service } from '@n8n/di';
import { NotImplementedError, UserError } from '@n8n/errors';
import {
	cleanRunData,
	DirectedGraph,
	filterDisabledNodes,
	findStartNodes,
	findSubgraph,
	findTriggerForPartialExecution,
	handleCycles,
} from 'n8n-core';
import type {
	IConnections,
	IDestinationNode,
	INode,
	INodeExecutionData,
	IPinData,
	IRunData,
	ITaskData,
	IWorkflowBase,
	IWorkflowExecutionDataProcess,
} from 'n8n-workflow';
import { isTriggerNodeType, NodeConnectionTypes, Workflow } from 'n8n-workflow';

import { NodeTypes } from '@/node-types';

/** A node the run does not execute, because the caller already holds its outputs. */
export interface SeededNode {
	nodeId: string;
	/** The loop pass the outputs belong to: 0 outside a loop. */
	iteration: number;
	outputs: INodeExecutionData[][];
}

/**
 * What a manual run sends to the data plane beyond a plain run from the
 * trigger: the workflow trimmed to the nodes the run needs, the node the graph
 * is rooted at, that node's outputs, and the nodes recorded as done at start.
 * `runData` is the run data the run starts from; the editor shows it as-is.
 */
export interface ManualRunPlan {
	workflow: IWorkflowBase;
	triggerName: string;
	triggerOutputs: INodeExecutionData[][];
	seeded: SeededNode[];
	runData: IRunData;
}

/** v1's payload for a manual run with no trigger data: one slot, one empty item. */
const DEFAULT_MAIN_OUTPUT: INodeExecutionData[][] = [[{ json: {} }]];

/** The node that heads a loop engine v2 can run; the converter maps it to the batch step. */
const SPLIT_IN_BATCHES_TYPE = 'n8n-nodes-base.splitInBatches';
/** The output slot a Split In Batches node fills on every pass but its last. */
const LOOP_OUTPUT_SLOT = 1;

/** v1 uses `null` for a slot it has no data for; an empty slot says the same to the engine. */
const withoutNullSlots = (main: Array<INodeExecutionData[] | null>): INodeExecutionData[][] =>
	main.map((slot) => slot ?? []);

/**
 * v1's `resolvePinData`: a manual or evaluation run uses the pinned data of the
 * run, else the pinned data of the workflow. Other runs ignore pinned data. An
 * empty `pinData` of the run wins over the pinned data of the workflow.
 */
export function resolvePinData(data: IWorkflowExecutionDataProcess): IPinData | undefined {
	if (!['manual', 'evaluation'].includes(data.executionMode)) return undefined;
	return data.pinData ?? data.workflowData.pinData;
}

/** The pin of the node, read as an own property: a node can have the name `constructor`. */
const pinOf = (pinData: IPinData, name: string): INodeExecutionData[] | undefined =>
	Object.hasOwn(pinData, name) ? pinData[name] : undefined;

/**
 * Plans a manual run for engine v2 with v1's partial-execution utilities.
 *
 * v1 answers three questions before a partial run: which node the run is
 * rooted at, which nodes lie between it and the destination, and which of
 * those already have usable outputs. Engine v2 needs the same three answers,
 * as a trimmed graph plus the steps it records as completed at start. The
 * utilities are reused as they are, so the answers match v1's.
 *
 * It also seeds the pinned AI tools of the nodes that run. The converter puts
 * these tools into the graph as nodes without edges, and the engine runs them
 * only as spawned steps. The planner finds them as the converter does: it
 * follows the sub-node connections of each node that the run reaches from the
 * root, at any depth.
 */
@Service()
export class EngineV2ManualRunPlanner {
	constructor(private readonly nodeTypes: NodeTypes) {}

	/** Whether the run needs more than a plain run from the trigger. */
	applies(data: IWorkflowExecutionDataProcess): boolean {
		if (data.executionMode !== 'manual') return false;
		if (data.runData !== undefined || data.destinationNode !== undefined) return true;

		// The trigger's own pinned data is its payload, so only other nodes count.
		const triggerName = data.triggerToStartFrom?.name;
		if (Object.keys(data.pinData ?? {}).some((name) => name !== triggerName)) return true;

		return hasPinnedTool(data);
	}

	plan(data: IWorkflowExecutionDataProcess): ManualRunPlan {
		const workflow = this.toWorkflow(data);
		const pinData = data.pinData ?? {};
		const destination = this.resolveDestination(workflow, data.destinationNode);
		// v1 asserts the same: run data without a destination is a caller error, not a full run.
		if (data.runData !== undefined && destination === undefined) {
			throw new UserError('A run from existing data needs a destination node');
		}
		const root = this.resolveRoot(workflow, data, destination);

		// Disabled nodes go first, so a disabled node never cuts the subgraph short.
		let graph = filterDisabledNodes(DirectedGraph.fromWorkflow(workflow));
		if (destination) graph = findSubgraph({ graph, destination, trigger: root });

		const runData = destination
			? this.reusableRunData(graph, root, destination, data, pinData)
			: {};

		// After the start nodes are known: the destination decides what runs again,
		// but an exclusive run wants its parents run, not the destination itself.
		if (destination && data.destinationNode?.mode === 'exclusive') {
			graph.removeNode(destination);
		}

		const candidates = graph.getChildren(root);
		const loops = loopsIn(graph).filter((loop) => isSubset(loop, candidates));
		const inLoop = union(loops);

		const seeded: SeededNode[] = [];
		for (const node of candidates) {
			if (inLoop.has(node)) continue;
			const outputs = this.outputsOf(node, runData, pinData);
			if (outputs) seeded.push({ nodeId: node.id, iteration: 0, outputs });
		}
		for (const loop of loops) {
			for (const seed of this.loopSeeds(loop, runData, pinData)) seeded.push(seed);
		}
		// The converter reads no sub-nodes of the root, so the walk starts below it.
		const ranNodes = [...candidates].filter((node) => node !== root);
		for (const seed of toolSeeds(graph, ranNodes, resolvePinData(data) ?? {})) seeded.push(seed);

		return {
			workflow: {
				...data.workflowData,
				// In the workflow's own order: the graph's order follows its traversal.
				nodes: data.workflowData.nodes.filter((node) => graph.hasNode(node.name)),
				connections: toConnections(graph),
			},
			triggerName: root.name,
			triggerOutputs: this.triggerOutputs(root, data, runData, pinData),
			seeded,
			runData,
		};
	}

	private toWorkflow(data: IWorkflowExecutionDataProcess): Workflow {
		const { workflowData } = data;
		return new Workflow({
			id: workflowData.id,
			name: workflowData.name,
			nodes: workflowData.nodes,
			connections: workflowData.connections,
			active: false,
			nodeTypes: this.nodeTypes,
			pinData: data.pinData,
			settings: workflowData.settings,
		});
	}

	private resolveDestination(
		workflow: Workflow,
		destinationNode: IDestinationNode | undefined,
	): INode | undefined {
		if (!destinationNode) return undefined;

		const destination = workflow.getNode(destinationNode.nodeName);
		if (!destination) {
			throw new UserError(`Could not find a node with the name ${destinationNode.nodeName}`);
		}
		if (destination.disabled) throw new UserError('Cannot execute a disabled node');
		return destination;
	}

	/**
	 * v1's choice: the trigger the caller named, else a parent trigger of the
	 * destination, else the nearest parent with run data (whose outputs then
	 * stand in for the trigger payload), else the workflow's sole trigger.
	 */
	private resolveRoot(
		workflow: Workflow,
		data: IWorkflowExecutionDataProcess,
		destination: INode | undefined,
	): INode {
		if (data.triggerToStartFrom) {
			const named = workflow.getNode(data.triggerToStartFrom.name);
			if (!named) throw new UserError(`Unknown trigger ${data.triggerToStartFrom.name}`);
			if (named.disabled) throw new UserError('Cannot start from a disabled trigger');
			return named;
		}

		if (destination) {
			const trigger = findTriggerForPartialExecution(
				workflow,
				destination.name,
				data.runData ?? {},
			);
			if (trigger) return trigger;

			for (const name of workflow.getParentNodes(destination.name)) {
				const parent = workflow.getNode(name);
				if (parent && !parent.disabled && data.runData?.[name]) return parent;
			}

			throw new UserError("Connect a trigger and make sure it's enabled to run this node");
		}

		const triggers = Object.values(workflow.nodes).filter(
			(node) => node.disabled !== true && isTriggerNodeType(node.type),
		);
		if (triggers.length !== 1) throw new UserError('Select the trigger to start from');
		return triggers[0];
	}

	/** The run data v1 would not produce again: everything before the start nodes. */
	private reusableRunData(
		graph: DirectedGraph,
		root: INode,
		destination: INode,
		data: IWorkflowExecutionDataProcess,
		pinData: IPinData,
	): IRunData {
		if (data.runData === undefined) return {};

		const dirtyNodes = graph.getNodesByNames(data.dirtyNodeNames ?? []);
		let runData = cleanRunData(data.runData, graph, dirtyNodes);
		let startNodes = findStartNodes({ graph, trigger: root, destination, runData, pinData });
		startNodes = handleCycles(graph, startNodes, root);
		runData = cleanRunData(runData, graph, startNodes);

		return runData;
	}

	/** Pinned data wins over run data, as in v1's `recreateNodeExecutionStack`. */
	private outputsOf(
		node: INode,
		runData: IRunData,
		pinData: IPinData,
	): INodeExecutionData[][] | undefined {
		const pinned = pinData[node.name];
		return pinned ? [withPairedItems(pinned)] : this.lastRunOutputs(node, runData[node.name]);
	}

	private lastRunOutputs(
		node: INode,
		runs: ITaskData[] | undefined,
	): INodeExecutionData[][] | undefined {
		if (!runs?.length) return undefined;

		// Outside a loop a node has one pass, so a second run has no step to go to.
		if (runs.length > 1) {
			throw new NotImplementedError(
				`Node "${node.name}" ran more than once outside a loop, so engine v2 cannot reuse its results. Run the workflow from the trigger instead.`,
			);
		}

		const main = runs[0].data?.main;
		return main ? withoutNullSlots(main) : undefined;
	}

	/**
	 * Seeds every pass of a loop that finished, or nothing when the loop has
	 * not run. v1 stores a node's runs in order, so run i of a loop member is
	 * pass i. The batch node has one more run than the rest of the loop: on
	 * its last run it fires the done slot instead of the loop slot.
	 *
	 * The engine accepts a loop seeded whole or not at all, so this refuses
	 * anything else and tells the user which node is the problem:
	 *
	 * - A pinned node inside the loop. v1 would use the pin on every pass.
	 * - A loop that did not finish.
	 * - A node that ran a different number of times than the loop had passes.
	 *   v1's run data cannot say which pass it skipped.
	 */
	private loopSeeds(loop: Set<INode>, runData: IRunData, pinData: IPinData): SeededNode[] {
		const members = [...loop];
		const pinned = members.find((node) => pinData[node.name]);
		if (pinned) {
			throw new NotImplementedError(
				`Node "${pinned.name}" has pinned data inside a loop, which engine v2 cannot use yet. Unpin it, or run the workflow from the trigger instead.`,
			);
		}
		if (!members.some((node) => runData[node.name]?.length)) return [];

		const batch = members.find((node) => node.type === SPLIT_IN_BATCHES_TYPE);
		const batchRuns = batch ? (runData[batch.name] ?? []) : [];
		if (!batch || batchRuns.length === 0) {
			throw new UserError(
				`The loop at "${members[0].name}" has incomplete results, and engine v2 can only reuse a loop that finished. Run the workflow from the trigger instead.`,
			);
		}

		const passes = batchRuns.length - 1;
		const fillsLoopSlot = (run: ITaskData) => Boolean(run.data?.main[LOOP_OUTPUT_SLOT]?.length);
		if (batchRuns.some((run, index) => fillsLoopSlot(run) !== index < passes)) {
			throw new UserError(
				`The loop at "${batch.name}" did not finish, and engine v2 can only reuse a loop that finished. Run the workflow from the trigger instead.`,
			);
		}

		const seeds = batchRuns.map((run, iteration) => this.loopSeed(batch, iteration, run));
		for (const member of members) {
			if (member === batch) continue;
			const runs = runData[member.name] ?? [];
			if (runs.length !== passes) {
				throw new UserError(
					`Node "${member.name}" ran ${runs.length} times in the loop at "${batch.name}", which ran ${passes} passes, so engine v2 cannot reuse the loop's results. Run the workflow from the trigger instead.`,
				);
			}
			runs.forEach((run, iteration) => seeds.push(this.loopSeed(member, iteration, run)));
		}
		return seeds;
	}

	private loopSeed(node: INode, iteration: number, run: ITaskData): SeededNode {
		const outputs = run.data?.main ? withoutNullSlots(run.data.main) : [];
		return { nodeId: node.id, iteration, outputs };
	}

	/** A payload the trigger just produced wins; else its pin, its run data, or v1's default. */
	private triggerOutputs(
		root: INode,
		data: IWorkflowExecutionDataProcess,
		runData: IRunData,
		pinData: IPinData,
	): INodeExecutionData[][] {
		const fired = data.triggerToStartFrom?.data?.data?.main;
		if (fired) return withoutNullSlots(fired);

		const pinned = pinData[root.name];
		if (pinned) return [pinned];

		const main = runData[root.name]?.at(-1)?.data?.main;
		return main ? withoutNullSlots(main) : DEFAULT_MAIN_OUTPUT;
	}
}

/**
 * Pinned data carries no lineage, and the node never runs to be given one. v1
 * pairs its items with the inputs of the same index after the pinned "run";
 * the same pairing is set here, since the step is recorded without running.
 */
function withPairedItems(items: INodeExecutionData[]): INodeExecutionData[] {
	return items.map((item, index) =>
		item.pairedItem === undefined ? { ...item, pairedItem: { item: index } } : item,
	);
}

/**
 * A cheap check for `applies`: an enabled node with resolved pinned data and an
 * outgoing `ai_tool` connection. `plan` finds the tools that the run reaches.
 */
function hasPinnedTool(data: IWorkflowExecutionDataProcess): boolean {
	const pinData = resolvePinData(data) ?? {};
	const { nodes, connections } = data.workflowData;
	return nodes.some(
		(node) =>
			node.disabled !== true &&
			pinOf(pinData, node.name) !== undefined &&
			Object.hasOwn(connections, node.name) &&
			(connections[node.name][NodeConnectionTypes.AiTool] ?? []).some((slot) => slot?.length),
	);
}

/**
 * Seeds each pinned AI tool of the given nodes, as the converter's
 * `SubNodeTrees` finds the tools: it follows the parent connections of every
 * type except `main`, at any depth, and a source on an `ai_tool` connection is
 * a tool. The graph holds no disabled nodes, so the walk skips them.
 *
 * The engine completes every spawned step of a seeded tool with pass 0, also
 * inside a loop. This is the same as v1, which returns the pinned items on
 * every call of a pinned tool.
 */
function toolSeeds(graph: DirectedGraph, nodes: INode[], pinData: IPinData): SeededNode[] {
	const seeded: SeededNode[] = [];
	const tools = new Set<INode>();
	const visited = new Set<INode>();
	const visit = (parent: INode) => {
		for (const { from: source, type } of graph.getDirectParentConnections(parent)) {
			if (type === NodeConnectionTypes.Main || source.disabled === true) continue;

			const pinned = pinOf(pinData, source.name);
			if (type === NodeConnectionTypes.AiTool && pinned && !tools.has(source)) {
				tools.add(source);
				// A spawned step has one input item, so each pinned item without a
				// paired item pairs with item 0.
				const items = pinned.map((item) =>
					item.pairedItem === undefined ? { ...item, pairedItem: { item: 0 } } : item,
				);
				seeded.push({ nodeId: source.id, iteration: 0, outputs: [items] });
			}
			if (!visited.has(source)) {
				visited.add(source);
				visit(source);
			}
		}
	};
	for (const node of nodes) visit(node);
	return seeded;
}

/** Each cycle as its node set: a component of more than one node, or a node connected to itself. */
function loopsIn(graph: DirectedGraph): Array<Set<INode>> {
	const loops = graph.getStronglyConnectedComponents().filter((component) => component.size > 1);
	const inLoop = union(loops);
	for (const connection of graph.getConnections()) {
		if (connection.from === connection.to && !inLoop.has(connection.from)) {
			loops.push(new Set([connection.from]));
		}
	}
	return loops;
}

function isSubset<T>(subset: Set<T>, set: Set<T>): boolean {
	for (const item of subset) if (!set.has(item)) return false;
	return true;
}

function union<T>(sets: Array<Set<T>>): Set<T> {
	const result = new Set<T>();
	for (const set of sets) for (const item of set) result.add(item);
	return result;
}

function toConnections(graph: DirectedGraph): IConnections {
	const connections: IConnections = {};
	for (const connection of graph.getConnections()) {
		const byType = (connections[connection.from.name] ??= {});
		const slots = (byType[connection.type] ??= []);
		while (slots.length <= connection.outputIndex) slots.push([]);
		(slots[connection.outputIndex] ??= []).push({
			node: connection.to.name,
			type: connection.type,
			index: connection.inputIndex,
		});
	}
	return connections;
}
