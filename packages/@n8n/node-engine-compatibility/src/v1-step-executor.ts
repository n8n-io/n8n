import type {
	GraphNode,
	IStepExecutor,
	StepExecutionRequest,
	StepExecutionResult,
	StepSlots,
} from '@n8n/engine';
import { attachContinueOutputs, attachStepErrorDetails } from '@n8n/engine';
import { UnrecognizedNodeTypeError } from 'n8n-core';
import type { EngineRequest, INode, INodeExecutionData, INodeType, Workflow } from 'n8n-workflow';
import {
	CHAT_NODE_TYPE,
	Expression,
	isNodeClassInstance,
	LoggerProxy,
	NodeConnectionTypes,
	NodeHelpers,
	WAIT_FOR_SUB_EXECUTION,
	WAIT_INDEFINITELY,
} from 'n8n-workflow';
import { UnexpectedError } from '@n8n/errors';

import {
	EngineRequestNotSupportedError,
	ErrorItemOutputError,
	InvalidWaitDateError,
	MalformedStepConfigError,
	UnsupportedNodeTypeError,
	UnendingWaitError,
	UnsupportedStepTypeError,
	UnsupportedWaitError,
	VmExpressionEngineRequiredError,
} from './errors';
import {
	isSpawnedStep,
	toActionsDeclaration,
	toEngineResponse,
	toolExpressionContext,
} from './engine-actions';
import { isEngineRequest, isV1NodeStepConfig } from './guards';
import { fromStepInputs, toStepOutputs } from './io';
import { convergingSlots, itemLinks, relinkOutputItems } from './item-links';
import { collectSubNodeRuns } from './sub-node-journal';
import { SubWorkflowCalls } from './sub-workflow-calls';
import { attachResponseHooks } from './v1-response-hooks';
import type {
	ExecutableNodeType,
	ExpressionContext,
	NodeRunResult,
	RunNodeParams,
	StepData,
	SubNode,
	V1NodeStepConfig,
	V1StepExecutorDeps,
} from './types';
import type { DurableWaitExecuteContext } from './v1-adapters';
import { toV1ErrorDetails } from './v1-error-details';
import {
	toAdditionalDataContext,
	toStepExecution,
	toV1ExecuteContext,
	toV1Node,
	toV1Sources,
	toV1Workflow,
} from './v1-adapters';
import { nodeNamesById } from './v1-run-data';

/**
 * v1 retries a node whose first output item is an error (`checkFailure` in
 * `workflow-execute.ts`), but only when Retry On Fail is on: here, when the
 * retry policy gives the step more than one run. Such an item comes from a
 * node that goes on past an error for one item.
 */
function errorItemFailure(
	graphNode: GraphNode,
	outputs: INodeExecutionData[][],
): Error | undefined {
	if ((graphNode.retryPolicy?.stopAfter.attempts ?? 1) <= 1) return undefined;
	const error = outputs[0]?.[0]?.json?.error;
	if (error === undefined || error === null || error === false) return undefined;
	return new ErrorItemOutputError(graphNode.name, error);
}

/**
 * Turns what the node recorded into a wait declaration.
 * v1 resumes a timed wait by marking the node disabled before it re-enters it,
 * and a disabled node does not run: it passes its first input through. So the
 * step emits that input at the deadline, not what the node returned before it
 * paused.
 */
function toStepResult(
	context: DurableWaitExecuteContext,
	nodeResult: INodeExecutionData[][],
): StepExecutionResult {
	// The node declared a sub-execution. Awaited, the node ran to the end on an empty
	// result and runs again once the sub-execution ends. Detached, its outputs stand.
	const { declaration } = context.subWorkflowCalls;
	if (declaration) {
		return declaration.awaited
			? { subExecution: declaration }
			: { subExecution: { ...declaration, outputs: toStepOutputs(nodeResult) } };
	}

	const { waitTill } = context.runExecutionData;
	if (waitTill === undefined) return { outputs: toStepOutputs(nodeResult) };
	if (waitTill.getTime() === WAIT_INDEFINITELY.getTime()) {
		if (!context.acceptsResumeRequest) throw new UnendingWaitError(context.getNode().name);
		return { wait: { resumeBinding: context.resumeBinding } };
	}
	if (waitTill.getTime() === WAIT_FOR_SUB_EXECUTION.getTime()) {
		throw new UnsupportedWaitError(context.getNode().name, 'a sub-execution');
	}
	// `toISOString` throws a bare RangeError on an invalid date.
	if (Number.isNaN(waitTill.getTime())) {
		throw new InvalidWaitDateError(context.getNode().name);
	}

	return {
		wait: {
			resumeAt: waitTill.toISOString(),
			outputsAtDeadline: toStepOutputs([context.getInputData()]),
			...(context.acceptsResumeRequest ? { resumeBinding: context.resumeBinding } : {}),
		},
	};
}

/**
 * A node with Always Output Data that returned no items on any declared output
 * gets one empty item on its first output, so the nodes after it still run. The
 * item links to every input item. As in v1, a node with several outputs, such as
 * If, gets no empty item while one of its outputs has items. Slots past the
 * declared outputs do not count: the Filter node returns its discarded items in one.
 */
function ensureAlwaysOutputData(
	nodeResult: INodeExecutionData[][],
	inputs: StepSlots,
	declaredMainOutputs: number,
): INodeExecutionData[][] {
	// A node may leave an output slot null; the type says otherwise.
	const hasItems = nodeResult
		.slice(0, declaredMainOutputs)
		.some((items) => Array.isArray(items) && items.length > 0);
	if (hasItems) return nodeResult;

	const pairedItem = fromStepInputs(inputs).flatMap((items, input) =>
		items.map((_, item) => ({ item, input })),
	);
	const [, ...rest] = nodeResult;
	return [[{ json: {}, pairedItem }], ...rest];
}

function countMainOutputs(workflow: Workflow, node: INode, nodeType: ExecutableNodeType): number {
	const outputs = NodeHelpers.getNodeOutputs(workflow, node, nodeType.description);
	return NodeHelpers.getConnectionTypes(outputs).filter(
		(output) => output === NodeConnectionTypes.Main,
	).length;
}

/**
 * Runs `v1-node` steps by adapting them to the v1 node runtime.
 *
 * A step is executable when its type is `v1-node`, its config is a valid
 * `V1NodeStepConfig`, the config names a registered node type with an
 * `execute` method, and each sub-node in its tree names a registered node type.
 */
export class V1StepExecutor implements IStepExecutor {
	constructor(private readonly deps: V1StepExecutorDeps) {}

	async execute(request: StepExecutionRequest): Promise<StepExecutionResult> {
		this.validateExpressionEngine();
		const stepConfig = this.validateStepConfig(request.node);
		const nodeType = this.resolveExecutableNodeType(stepConfig);
		this.assertSubNodeTypesInstalled(stepConfig.subNodes);
		const stepData = await this.deps.loadStepData(request.context);

		const node = toV1Node(request.node, stepConfig);
		// Engine v2 cannot route a chat reply to a step yet. Fail before the node
		// sends the message. The Chat node waits in every version and operation.
		if (node.type === CHAT_NODE_TYPE) {
			throw new UnsupportedWaitError(node.name, 'an approval');
		}

		const { execution, source, items, links } = this.expressionContext(
			request,
			stepData,
			node,
			stepConfig,
		);
		const workflow = toV1Workflow(request.context.workflowId, node, execution, this.deps.nodeTypes);

		const additionalData = await this.deps.additionalDataFactory(
			toAdditionalDataContext(request.context),
		);
		attachResponseHooks(additionalData, request);

		const context = toV1ExecuteContext({
			node,
			workflow,
			execution,
			source,
			additionalData,
			stepContext: request.context,
			itemsByConnection: items,
			itemLinks: links,
			resumeToken: this.deps.resumeToken?.({ executionId: request.context.executionId }),
			subWorkflowCalls: new SubWorkflowCalls(node, request.context, this.deps.resolveSubWorkflow),
			subExecutionResume: request.resume,
			resumeMinters: {
				stepBoundResumeToken: this.deps.stepBoundResumeToken,
				approvalCallback: this.deps.approvalCallback,
			},
		});

		const response = request.continuation ? toEngineResponse(request.continuation) : undefined;
		context.subNodeExecutionResults = response;

		const appendSubNodeRuns = async () => {
			const entries = collectSubNodeRuns(
				context.runExecutionData.resultData.runData,
				stepConfig.subNodes,
			);
			if (entries.length > 0) await request.appendToJournal(entries);
		};

		try {
			return await workflow.expression.withIsolate(async () => {
				const run = await this.runNode({ nodeType, context, stepConfig, response });
				if (run.kind === 'outputs') {
					const outputs = stepConfig.alwaysOutputData
						? ensureAlwaysOutputData(
								run.outputs,
								request.inputs,
								countMainOutputs(workflow, node, nodeType),
							)
						: run.outputs;
					const relinked = relinkOutputItems(outputs, links);
					// A graph stored before retry policies existed has no policy that
					// continues, so the input items pass through here, as they did then.
					const policyContinues = request.node.retryPolicy?.onExhausted === 'continue';
					if (run.failure && !policyContinues) return toStepResult(context, relinked);
					const failure = run.failure ?? errorItemFailure(request.node, relinked);
					if (failure === undefined) return toStepResult(context, relinked);
					// The node's retry policy decides if the node runs again, or if the
					// execution goes on past the failure. If it goes on, the step emits
					// these outputs, and not a wait that the node declared before.
					throw attachContinueOutputs(failure, toStepOutputs(relinked), {
						returned: run.failure === undefined,
					});
				} else {
					return {
						actions: toActionsDeclaration(
							run.request,
							node.name,
							stepConfig.subNodes ?? [],
							items[0]?.length ?? 0,
						),
					};
				}
			});
		} finally {
			// The journal only feeds the logs, so a failed append does not fail the step.
			await appendSubNodeRuns().catch((error: unknown) =>
				LoggerProxy.warn('Failed to write the sub-node runs of a step to the journal', {
					executionId: request.context.executionId,
					nodeName: node.name,
					error,
				}),
			);
		}
	}

	private expressionContext(
		request: StepExecutionRequest,
		stepData: StepData,
		node: INode,
		stepConfig: V1NodeStepConfig,
	): ExpressionContext {
		if (isSpawnedStep(request)) return toolExpressionContext(request, stepData, node.name);

		const { iteration } = request.context;

		return {
			execution: toStepExecution(stepData, node, stepConfig.subNodes, iteration),
			source: toV1Sources(stepData.graph, stepData.outputsByNode, node.id, iteration),
			items: fromStepInputs(request.inputs),
			links: itemLinks(
				request.inputSources,
				convergingSlots(stepData.graph, request.node.id),
				nodeNamesById(stepData.graph),
			),
		};
	}

	private validateExpressionEngine(): void {
		// Any isolated engine works here — v1 steps only need the pooled
		// evaluator that initExpressionEngine() sets up; 'legacy' has none.
		if (Expression.getActiveImplementation() === 'legacy') {
			throw new VmExpressionEngineRequiredError();
		}
	}

	private validateStepConfig({ type, name, config }: GraphNode): V1NodeStepConfig {
		if (type !== 'v1-node') throw new UnsupportedStepTypeError(type);
		if (!isV1NodeStepConfig(config)) throw new MalformedStepConfigError(name);

		return config;
	}

	private resolveExecutableNodeType(config: V1NodeStepConfig): ExecutableNodeType {
		const nodeType = this.installedNodeType(config);
		if (typeof nodeType.execute !== 'function') throw new UnsupportedNodeTypeError(config.nodeType);

		return nodeType as ExecutableNodeType;
	}

	// The step's `Workflow` accepts missing node types (see `tolerantNodeTypes`), so check
	// sub-nodes here. Otherwise `getInputConnectionData` fails later with a TypeError.
	private assertSubNodeTypesInstalled(subNodes: SubNode[] = []): void {
		for (const subNode of subNodes) {
			this.installedNodeType(subNode.config);
			this.assertSubNodeTypesInstalled(subNode.config.subNodes);
		}
	}

	private installedNodeType({ nodeType: typeName, typeVersion }: V1NodeStepConfig): INodeType {
		const nodeType = this.deps.nodeTypes.getByNameAndVersion(typeName, typeVersion);

		if (!nodeType) {
			const [packageName, name = typeName] = typeName.split('.');
			throw new UnrecognizedNodeTypeError(packageName, name);
		}

		return nodeType;
	}

	/**
	 * Runs the node and settles its cleanup functions.
	 *
	 * A cleanup error fails the run only when the node itself succeeded. A node
	 * failure with `continueOnFail` returns the failure, with the input items
	 * as the outputs to pass through if the engine goes on past it. A null
	 * result yields no output.
	 * Only a node with sub-nodes may return an `EngineRequest`.
	 */
	private async runNode({
		nodeType,
		context,
		stepConfig,
		response,
	}: RunNodeParams): Promise<
		| { kind: 'outputs'; outputs: INodeExecutionData[][]; failure?: Error }
		| { kind: 'request'; request: EngineRequest<unknown> }
	> {
		let result: NodeRunResult;
		try {
			const value = isNodeClassInstance(nodeType)
				? await nodeType.execute(context, response)
				: await nodeType.execute.call(context, response);
			result = { ok: true, value };
		} catch (error) {
			result = { ok: false, error };
		}

		const { closeFunctions } = context;
		if (closeFunctions.length > 0) {
			const closeResults = await Promise.allSettled(closeFunctions.map(async (fn) => await fn()));
			if (result.ok) {
				const rejected = closeResults.find(
					(closeResult): closeResult is PromiseRejectedResult => closeResult.status === 'rejected',
				);
				// A failed cleanup fails the run, as a node error does, so a node
				// that continues on failure passes its input items through, as in v1.
				if (rejected) {
					result = {
						ok: false,
						error:
							rejected.reason instanceof Error
								? rejected.reason
								: new UnexpectedError("Error on node's close function", {
										extra: { nodeName: context.getNode().name },
									}),
					};
				}
			}
		}

		if (!result.ok) {
			const description = this.describeNodeError(result.error);
			try {
				await context.sendChunk('error', 0, description);
			} catch {
				// The node's own error is the one to report. The response channel
				// already tells the caller when it cannot carry the error chunk.
			}
			// The node failed, so do not start a sub-execution it may have declared
			// before failing. This holds for continueOnFail too.
			context.subWorkflowCalls.declaration = undefined;
			const failure = withV1ErrorDetails(result.error);
			if (!context.continueOnFail()) throw failure;
			return {
				kind: 'outputs',
				outputs: [context.getInputData()],
				failure: failure instanceof Error ? failure : new Error(String(failure)),
			};
		}

		if (result.value === null || result.value === undefined)
			return { kind: 'outputs', outputs: [] };

		if (Array.isArray(result.value)) {
			return { kind: 'outputs', outputs: result.value as INodeExecutionData[][] };
		}

		if (stepConfig.subNodes && isEngineRequest(result.value)) {
			return { kind: 'request', request: result.value };
		}

		throw new EngineRequestNotSupportedError(context.getNode().type);
	}

	/**
	 * The text of the error chunk for a failed node. Only a node error's
	 * `description` goes to the caller, as in v1. The `message` can hold
	 * request details, so it stays in the logs and the execution data.
	 * Without a description, the caller gets a generic text, so the chunk
	 * always has content.
	 */
	private describeNodeError(error: unknown): string {
		if (
			typeof error === 'object' &&
			error !== null &&
			'description' in error &&
			typeof error.description === 'string' &&
			error.description !== ''
		) {
			return error.description;
		}

		return 'Node execution failed';
	}
}

/** A v1 error has more to tell the editor than its message; any other error crosses as it is. */
function withV1ErrorDetails(error: unknown): unknown {
	if (!(error instanceof Error)) return error;
	const details = toV1ErrorDetails(error);
	return details === undefined ? error : attachStepErrorDetails(error, details);
}
