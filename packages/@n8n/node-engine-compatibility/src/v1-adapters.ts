/**
 * Pure functions to turn engine v2 artifacts (graph, step outputs, step context)
 * back into engine v1 artifacts (`INode`, `Workflow`, run data, node execute context).
 */

import { isBatchStepConfig } from '@n8n/engine';
import type {
	GraphNode,
	StepExecutionContext,
	StepSlots,
	StepOutputSources,
	SubExecutionResumeCause,
	WorkflowGraph,
} from '@n8n/engine';
import {
	buildResumeUrlSuffix,
	ExecuteContext,
	prepareUrlForSigning,
	UnrecognizedNodeTypeError,
	WAITING_TOKEN_QUERY_PARAM,
} from 'n8n-core';
import type {
	CallbackManager,
	ExecuteWorkflowData,
	IConnections,
	IExecuteData,
	INodeConnections,
	IExecuteWorkflowInfo,
	INode,
	INodeExecutionData,
	INodeType,
	INodeTypes,
	IRunData,
	ISourceData,
	ITaskDataConnections,
	WorkflowExecuteMode,
} from 'n8n-workflow';
import { createRunExecutionData, Workflow, WorkflowExecuteModeList } from 'n8n-workflow';
import { UnexpectedError } from '@n8n/errors';

import { linkInputItems } from './item-links';
import { supplySubExecutionResult } from './sub-execution-result';
import type { SubWorkflowCalls } from './sub-workflow-calls';
import {
	MAIN_CONNECTION_TYPE,
	MANUAL_TRIGGER_TYPE,
	SPLIT_IN_BATCHES_TYPE,
	SPLIT_IN_BATCHES_TYPE_VERSION,
} from './constants';
import { MissingResumeSecretError } from './errors';
import { isTriggerStepConfig, isV1NodeStepConfig } from './guards';
import { fromStepInputs } from './io';
import type {
	AdditionalDataContext,
	CreateExecuteContextParams,
	StepData,
	StepResumeMinters,
	SubNode,
	V1Execution,
	V1NodeStepConfig,
} from './types';
import {
	emptyRun,
	nodeNamesById,
	toSourceLineage,
	toSourcesAt,
	linkOutputSources,
	type SourceLineage,
} from './v1-run-data';

export function toV1Execution(
	graph: WorkflowGraph,
	outputsByNode: Record<string, Record<number, StepSlots>>,
	activeNodeId: string,
	activeIteration: number,
	outputSourcesByNode: Record<string, Record<number, StepOutputSources>> = {},
): V1Execution {
	return {
		nodes: toV1Nodes(graph),
		connections: toV1Connections(graph),
		runData: toV1RunData(graph, outputsByNode, activeNodeId, activeIteration, outputSourcesByNode),
	};
}

function toV1Nodes(graph: WorkflowGraph): INode[] {
	return graph.nodes.flatMap((graphNode): INode[] => {
		if (graphNode.type === 'trigger') {
			return [toV1TriggerNode(graphNode)];
		}

		if (graphNode.type === 'batch') {
			return [toV1BatchNode(graphNode)];
		}

		if (!isV1NodeStepConfig(graphNode.config)) return [];

		return [toV1Node(graphNode, graphNode.config)];
	});
}

function toV1Connections(graph: WorkflowGraph): IConnections {
	const namesById = nodeNamesById(graph);

	const connections: IConnections = {};
	for (const edge of graph.edges) {
		const fromName = namesById.get(edge.from);
		const toName = namesById.get(edge.to);
		if (fromName === undefined || toName === undefined) continue;

		const outputs = (connections[fromName] ??= { [MAIN_CONNECTION_TYPE]: [] })[
			MAIN_CONNECTION_TYPE
		];
		const outputIndex = edge.outputIndex ?? 0;
		while (outputs.length <= outputIndex) outputs.push([]);
		outputs[outputIndex]!.push({
			node: toName,
			type: MAIN_CONNECTION_TYPE,
			index: edge.inputIndex ?? 0,
		});
	}

	return connections;
}

function toV1RunData(
	graph: WorkflowGraph,
	outputsByNode: Record<string, Record<number, StepSlots>>,
	activeNodeId: string,
	activeIteration: number,
	outputSourcesByNode: Record<string, Record<number, StepOutputSources>>,
): IRunData {
	const lineage = toExecuteLineage(graph, outputsByNode);
	const activeLoop = lineage.loops.find((loop) => loop.memberIds.has(activeNodeId));

	const runData: IRunData = {};
	for (const [completedNodeId, outputsByIteration] of Object.entries(outputsByNode)) {
		const nodeName = lineage.namesById.get(completedNodeId);
		if (nodeName === undefined) continue;

		const iterations = Object.keys(outputsByIteration).map(Number);
		if (iterations.length === 0) continue;

		const lastShown = activeLoop?.memberIds.has(completedNodeId)
			? activeIteration
			: Math.max(...iterations);

		// A pass the node was skipped on gets an empty run rather than a gap.
		runData[nodeName] = Array.from({ length: lastShown + 1 }, (_, iteration) => {
			const source = toSourcesAt(lineage, completedNodeId, iteration);
			const outputs = outputsByIteration[iteration];
			if (outputs === undefined) return emptyRun(iteration, source);

			const main = linkOutputSources(
				fromStepInputs(outputs),
				outputSourcesByNode[completedNodeId]?.[iteration] ?? null,
				lineage.namesById,
			);
			return {
				startTime: 0,
				executionTime: 0,
				executionIndex: iteration,
				source,
				data: { [MAIN_CONNECTION_TYPE]: main },
			};
		});
	}

	return runData;
}

/** `toSourcesAt` for the execute path, which knows only completed steps. */
export function toV1Sources(
	graph: WorkflowGraph,
	outputsByNode: Record<string, Record<number, StepSlots>>,
	nodeId: string,
	iteration: number,
): Array<ISourceData | null> {
	return toSourcesAt(toExecuteLineage(graph, outputsByNode), nodeId, iteration);
}

/**
 * Each node's last pass, which the source of a node after a loop names. The execute
 * path has only completed steps, so the last pass is the highest pass among them.
 */
function toExecuteLineage(
	graph: WorkflowGraph,
	outputsByNode: Record<string, Record<number, StepSlots>>,
): SourceLineage {
	const lastIterationByNodeId = new Map<string, number>();
	for (const [nodeId, outputsByIteration] of Object.entries(outputsByNode)) {
		const iterations = Object.keys(outputsByIteration).map(Number);
		if (iterations.length > 0) lastIterationByNodeId.set(nodeId, Math.max(...iterations));
	}
	return toSourceLineage(
		graph,
		lastIterationByNodeId,
		(nodeId, iteration) => outputsByNode[nodeId]?.[iteration],
	);
}

export function toV1Workflow(
	workflowId: string,
	node: INode,
	execution: V1Execution,
	nodeTypes: INodeTypes,
): Workflow {
	const siblingNodes = execution.nodes.filter((executionNode) => executionNode.id !== node.id);

	return new Workflow({
		id: workflowId,
		nodes: [node, ...siblingNodes],
		connections: execution.connections,
		active: false,
		nodeTypes: tolerantNodeTypes(nodeTypes),
	});
}

/** An older graph carries no config, and graphs are immutable, so a stub stands in. */
function toV1TriggerNode(graphNode: GraphNode): INode {
	const config = isTriggerStepConfig(graphNode.config) ? graphNode.config : undefined;

	return {
		id: graphNode.id,
		name: graphNode.name,
		type: config?.nodeType ?? MANUAL_TRIGGER_TYPE,
		typeVersion: config?.typeVersion ?? 1,
		position: [0, 0],
		parameters: config?.parameters ?? {},
	};
}

function toV1BatchNode(graphNode: GraphNode): INode {
	const batchSize = isBatchStepConfig(graphNode.config) ? graphNode.config.batchSize : undefined;

	return {
		id: graphNode.id,
		name: graphNode.name,
		type: SPLIT_IN_BATCHES_TYPE,
		typeVersion: SPLIT_IN_BATCHES_TYPE_VERSION,
		position: [0, 0],
		parameters: batchSize === undefined ? {} : { batchSize },
	};
}

/**
 * The v1 mode the host stored at start. This layer only runs v1 nodes, so a
 * missing or unknown mode is a caller bug and the step fails.
 */
export function toV1ExecuteMode(context: StepExecutionContext): WorkflowExecuteMode {
	const { hostMode } = context.callerContext;
	if (hostMode === undefined) {
		throw new UnexpectedError('The caller context has no v1 execution mode');
	}
	if (!isWorkflowExecuteMode(hostMode)) {
		throw new UnexpectedError('The caller context has an unknown v1 execution mode', {
			extra: { hostMode },
		});
	}
	return hostMode;
}

const isWorkflowExecuteMode = (mode: string): mode is WorkflowExecuteMode =>
	(WorkflowExecuteModeList as readonly string[]).includes(mode);

export function toAdditionalDataContext(context: StepExecutionContext): AdditionalDataContext {
	return {
		executionId: context.executionId,
		workflowId: context.workflowId,
		mode: toV1ExecuteMode(context),
		userId: context.callerContext.userId,
		projectId: context.callerContext.projectId,
	};
}

export function toV1Node(
	graphNode: Pick<GraphNode, 'id' | 'name'>,
	config: V1NodeStepConfig,
): INode {
	const node: INode = {
		id: graphNode.id,
		name: graphNode.name,
		type: config.nodeType,
		typeVersion: config.typeVersion,
		position: [0, 0],
		parameters: config.parameters,
		continueOnFail: config.continueOnFail,
	};
	if (config.alwaysOutputData) node.alwaysOutputData = true;
	if (config.executeOnce) node.executeOnce = true;
	if (config.credentials !== undefined) node.credentials = config.credentials;
	return node;
}

export function toStepExecution(
	stepData: StepData,
	node: Pick<GraphNode, 'id' | 'name'>,
	subNodes: SubNode[] | undefined,
	iteration: number,
): V1Execution {
	const { graph, outputsByNode, outputSourcesByNode } = stepData;
	return withSubNodes(
		toV1Execution(graph, outputsByNode, node.id, iteration, outputSourcesByNode),
		node.name,
		subNodes,
	);
}

// v1 orders the sub-nodes on one parent input by the key order of their sources in
// `connections`. A sub-node of two parents has one key, so one key order must fit every
// parent's list.
export function withSubNodes(
	execution: V1Execution,
	parentName: string,
	subNodes: SubNode[] = [],
): V1Execution {
	const nodes = [...execution.nodes];
	const nodeNames = new Set(nodes.map((node) => node.name));
	const expanded = new Set<string>();
	const linksBySource = new Map<string, Array<{ parent: string; subNode: SubNode }>>();
	const successors = new Map<string, Set<string>>();

	const addTree = (parent: string, list: SubNode[]) => {
		list.forEach((subNode, position) => {
			const { name } = subNode;
			let links = linksBySource.get(name);
			if (!links) {
				links = [];
				linksBySource.set(name, links);
			}
			links.push({ parent, subNode });
			const previous = list[position - 1]?.name;
			if (previous !== undefined && previous !== name) {
				successors.set(previous, (successors.get(previous) ?? new Set()).add(name));
			}
			if (!nodeNames.has(name)) {
				nodeNames.add(name);
				nodes.push(toV1Node(subNode, subNode.config));
			}
			if (!expanded.has(name)) {
				expanded.add(name);
				addTree(name, subNode.config.subNodes ?? []);
			}
		});
	};
	addTree(parentName, subNodes);

	const subNodeConnections: IConnections = {};
	for (const source of orderSources([...linksBySource.keys()], successors)) {
		const byType: INodeConnections = { ...execution.connections[source] };
		for (const { parent, subNode } of linksBySource.get(source) ?? []) {
			const { connectionType: type, connectionIndex: index } = subNode;
			const slot = byType[type]?.[0] ?? [];
			slot.push({ node: parent, type, index });
			byType[type] = [slot];
		}
		subNodeConnections[source] = byType;
	}

	return { ...execution, nodes, connections: { ...execution.connections, ...subNodeConnections } };
}

function orderSources(sources: string[], successors: Map<string, Set<string>>): string[] {
	const predecessorCount = new Map(sources.map((source) => [source, 0]));
	for (const next of successors.values()) {
		for (const source of next) {
			predecessorCount.set(source, (predecessorCount.get(source) ?? 0) + 1);
		}
	}

	const remaining = [...sources];
	const ordered: string[] = [];
	while (remaining.length > 0) {
		const index = remaining.findIndex((source) => predecessorCount.get(source) === 0);
		if (index === -1) {
			throw new UnexpectedError(
				'The sub-node lists in the tree order the same sub-nodes in conflicting ways',
				{ extra: { sources: remaining } },
			);
		}
		const [source] = remaining.splice(index, 1);
		ordered.push(source);
		for (const next of successors.get(source) ?? []) {
			predecessorCount.set(next, (predecessorCount.get(next) ?? 0) - 1);
		}
	}
	return ordered;
}

/**
 * In v1, an uninstalled node type _fails the whole execution upfront_, at
 * `Workflow` construction. In v2, where each step builds its own `Workflow`,
 * preserving that failure would mean failing at every step of the execution.
 * Instead, for fault isolation, v2 maps this to `undefined`, which `Workflow`
 * tolerates by design (node kept, name and data visible to expressions, only
 * parameter defaults skipped), so only the step whose node or sub-node tree has the
 * missing type fails.
 */
function tolerantNodeTypes(nodeTypes: INodeTypes): INodeTypes {
	return {
		getByName: (type) => nodeTypes.getByName(type),
		getKnownTypes: () => nodeTypes.getKnownTypes(),
		getByNameAndVersion: (type, version) => {
			try {
				return nodeTypes.getByNameAndVersion(type, version);
			} catch (error) {
				if (error instanceof UnrecognizedNodeTypeError) return undefined as unknown as INodeType;
				throw error;
			}
		},
	};
}

/**
 * The v1 context of a step. `putExecutionToWait` records the wait the node asks
 * for, and the executor turns the record into a wait declaration.
 *
 * Do not call super. Core sleeps in the process for a short deadline-only wait
 * and calls the host status hook. The engine owns the wait, and the host does
 * not know this run.
 */
export class DurableWaitExecuteContext extends ExecuteContext {
	/** Only an explicit `false` makes a wait deadline-only. This matches core. */
	acceptsResumeRequest = true;

	/**
	 * Becomes `step` when the node builds a resume URL or an approval reference
	 * for its step. Only a step-bound wait accepts that reply.
	 */
	resumeBinding: 'execution' | 'step' = 'execution';

	/** Set right after construction: the sub-workflow calls of this run. */
	subWorkflowCalls!: SubWorkflowCalls;
	/** Set when this run follows the end of the step's sub-execution. */
	subExecutionResume?: SubExecutionResumeCause;

	constructor(
		private readonly step: { id: string } & StepResumeMinters,
		...args: ConstructorParameters<typeof ExecuteContext>
	) {
		super(...args);
	}

	/**
	 * Records the sub-execution declaration on the first pass, or supplies the
	 * sub-execution's result on the resume path.
	 */
	async executeWorkflow(
		workflowInfo: IExecuteWorkflowInfo,
		inputData?: INodeExecutionData[],
		_parentCallbackManager?: CallbackManager,
		options?: { doNotWaitToFinish?: boolean; returnLastRunOnly?: boolean },
	): Promise<ExecuteWorkflowData> {
		if (this.subExecutionResume) return supplySubExecutionResult(this.subExecutionResume, options);
		return await this.subWorkflowCalls.declareSubExecution(workflowInfo, inputData ?? [], options);
	}

	async putExecutionToWait(
		waitTill: Date,
		options?: { acceptsResumeRequest?: boolean },
	): Promise<void> {
		this.acceptsResumeRequest = options?.acceptsResumeRequest ?? true;
		this.runExecutionData.waitTill = waitTill;
		return await Promise.resolve();
	}

	/** The path names the step, not the execution. */
	getSignedResumeUrl(parameters: Record<string, string> = {}): string {
		const mint = this.step.stepBoundResumeToken;
		if (!mint) throw new MissingResumeSecretError(this.node.name);

		const url = new URL(
			`${this.additionalData.webhookWaitingBaseUrl}${buildResumeUrlSuffix(this.step.id, this.node.id)}`,
		);
		for (const [key, value] of Object.entries(parameters)) {
			url.searchParams.set(key, value);
		}
		const token = mint({ stepId: this.step.id, binding: prepareUrlForSigning(url) });
		url.searchParams.set(WAITING_TOKEN_QUERY_PARAM, token);

		this.resumeBinding = 'step';
		return url.toString();
	}

	getApprovalCallbackReference(decision: 'approve' | 'decline'): string {
		const mint = this.step.approvalCallback;
		if (!mint) throw new MissingResumeSecretError(this.node.name);

		this.resumeBinding = 'step';
		return mint({ stepId: this.step.id, decision: decision === 'approve' ? 'a' : 'd' });
	}
}

export function toV1ExecuteContext({
	node,
	workflow,
	execution,
	source,
	additionalData,
	stepContext,
	itemsByConnection,
	itemLinks,
	resumeToken,
	subWorkflowCalls,
	subExecutionResume,
	resumeMinters,
}: CreateExecuteContextParams): DurableWaitExecuteContext {
	itemsByConnection = linkInputItems(itemsByConnection, itemLinks);
	// As v1 does for execution order v1: the first input with items supplies the
	// connection data, and an empty input stays empty for the node to read.
	const inputWithItems = itemsByConnection.find((items) => items.length > 0);
	const connectionInputData = inputWithItems ?? [{ json: {} }];
	const allInputData: ITaskDataConnections = {
		main: inputWithItems ? itemsByConnection : [connectionInputData, ...itemsByConnection.slice(1)],
	};
	// As v1 does (`WorkflowExecute.handleExecuteOnce`): with Execute Once on, the
	// node gets only the first item of each input. Expressions keep every item.
	// Unlike v1, the outputs that pass the input through (a failure with
	// continueOnFail, a timed wait's deadline) also carry only that first item.
	const inputData: ITaskDataConnections = node.executeOnce
		? { main: allInputData.main.map((items) => items?.slice(0, 1) ?? null) }
		: allInputData;

	const runExecutionData = createRunExecutionData({
		resumeToken,
		startData: {},
		resultData: { runData: execution.runData },
		executionData: {
			contextData: {},
			nodeExecutionStack: [],
			metadata: {},
			waitingExecution: {},
			waitingExecutionSource: null,
		},
	});

	const executeData: IExecuteData = {
		node,
		data: allInputData,
		source: source.length > 0 ? { main: source } : null,
	};
	const mode = toV1ExecuteMode(stepContext);

	const context = new DurableWaitExecuteContext(
		{ id: stepContext.stepId, ...resumeMinters },
		workflow,
		node,
		additionalData,
		mode,
		runExecutionData,
		stepContext.iteration,
		connectionInputData,
		inputData,
		executeData,
		[],
	);
	context.subWorkflowCalls = subWorkflowCalls;
	context.subExecutionResume = subExecutionResume;
	return context;
}
