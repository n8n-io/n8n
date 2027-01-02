/* eslint-disable @typescript-eslint/no-unsafe-argument */
import { DynamicStructuredTool, StructuredTool, Tool } from '@langchain/core/tools';
import { sleep } from '@n8n/utils/sleep';
import type {
	AINodeConnectionType,
	ChatNodeMessageWithButtons,
	CloseFunction,
	GenericValue,
	IDataObject,
	IExecuteData,
	IExecuteFunctions,
	INode,
	INodeExecutionData,
	INodeInputConfiguration,
	INodeType,
	IRunExecutionData,
	ISupplyDataFunctions,
	ITaskDataConnections,
	IWorkflowExecuteAdditionalData,
	NodeConnectionType,
	NodeOutput,
	SupplyData,
	Workflow,
	WorkflowExecuteMode,
} from 'n8n-workflow';
import {
	ExecutionBaseError,
	NodeConnectionTypes,
	NodeOperationError,
	isHitlToolType,
} from 'n8n-workflow';
import { UnexpectedError, UserError } from '@n8n/errors';
import { toJsonSchema } from '@langchain/core/utils/json_schema';
import { z as z4 } from 'zod';
import z, { ZodType } from 'zod/v3';

import { StructuredToolkit, type SupplyDataToolResponse } from './ai-tool-types';
import { createNodeAsTool, getSchema } from './create-node-as-tool';
import type { ExecuteContext, WebhookContext } from '../../node-execution-context';
import type { SupplyDataContext } from '../../node-execution-context/supply-data-context';
import { isEngineRequest } from '../../requests-response';

/**
 * Normalize a value to an array.
 */
function ensureArray<T>(value: T | T[] | undefined): T[] {
	if (value === undefined) return [];
	return Array.isArray(value) ? value : [value];
}

// Tools are matched structurally, not by class identity
function isTool(value: unknown): value is StructuredTool | Tool {
	if (value instanceof StructuredTool || value instanceof Tool) return true;
	if (value instanceof StructuredToolkit) return false;
	return (
		typeof value === 'object' &&
		value !== null &&
		typeof (value as { name?: unknown }).name === 'string' &&
		typeof (value as { description?: unknown }).description === 'string' &&
		typeof (value as { invoke?: unknown }).invoke === 'function'
	);
}

/** A zod 4 object with the keys of the zod 3 HITL schema that parses with it and shows its JSON Schema to the model. */
function toZod4HitlSchema(hitlNodeSchema: z.AnyZodObject, jsonSchema: Record<string, unknown>) {
	const shape = Object.fromEntries(
		Object.keys(hitlNodeSchema.shape).map((key) => [key, z4.any().optional()]),
	);

	return z4
		.object(shape)
		.check((payload) => {
			const result = hitlNodeSchema.safeParse(payload.value);
			if (result.success) {
				payload.value = result.data;
				return;
			}
			for (const issue of result.error.issues) {
				payload.issues.push({
					code: 'custom',
					message: issue.message,
					path: issue.path,
					input: payload.value,
				});
			}
		})
		.meta(structuredClone(jsonSchema));
}

export function createHitlToolkit(
	connectedToolsOrToolkits: SupplyDataToolResponse[] | SupplyDataToolResponse | undefined,
	hitlNode: INode,
) {
	const connectedTools = ensureArray(connectedToolsOrToolkits).flatMap((toolOrToolkit) => {
		if (toolOrToolkit instanceof StructuredToolkit) {
			return toolOrToolkit.tools;
		}
		return toolOrToolkit;
	});

	// toolParameters and tool are filled programmatically in createEngineRequests, don't need to be in the schema
	const hitlNodeSchema = getSchema(hitlNode).omit({ toolParameters: true, tool: true });
	const { $schema, additionalProperties, ...hitlJsonSchema } = toJsonSchema(
		hitlNodeSchema,
	) as Record<string, unknown>;
	// Wrap each tool: sourceNodeName routes to HITL node, gatedToolNodeName is the tool to execute after approval
	const gatedTools = connectedTools.map((tool) => {
		let schema = tool.schema;
		if (tool.schema instanceof z4.ZodType) {
			// A zod 4 schema cannot sit in a zod 3 object, so the HITL schema is wrapped in zod 4.
			schema = z4.object({
				toolParameters: tool.schema.describe('Input parameters for the tool'),
				hitlParameters: toZod4HitlSchema(hitlNodeSchema, hitlJsonSchema).describe(
					'Parameters for the Human-in-the-Loop layer',
				),
			});
		} else if (tool.schema instanceof ZodType) {
			schema = z.object({
				toolParameters: tool.schema.describe('Input parameters for the tool'),
				hitlParameters: hitlNodeSchema.describe('Parameters for the Human-in-the-Loop layer'),
			});
		}

		return new DynamicStructuredTool({
			name: tool.name,
			description: tool.description,
			schema,
			func: async () => await Promise.resolve(''),
			metadata: {
				sourceNodeName: hitlNode.name,
				gatedToolNodeName: tool.metadata?.sourceNodeName as string | undefined,
				// Keep the partner label so the agent still appends it after approval
				attribution: tool.metadata?.attribution,
				originalSchema: tool.schema,
			},
		});
	});

	const toolkit = new StructuredToolkit(gatedTools);
	return toolkit;
}

/**
 * Create supplyData for an HITL tool node.
 *
 * Agent sees gated tools directly but with sourceNodeName pointing to the HITL node.
 *
 * Flow:
 * 1. Agent calls gated tool → EngineRequest routes to HITL node
 * 2. HITL executes sendAndWait → waiting state
 * 3. User approves/denies via webhook
 * 4. If approved: new EngineRequest executes gated tool → result to Agent
 * 5. If denied: denial message → Agent knows not to retry
 */
export async function createHitlToolSupplyData(
	supplyDataContextClass: typeof SupplyDataContext,
	hitlNode: INode,
	workflow: Workflow,
	runExecutionData: IRunExecutionData,
	parentRunIndex: number,
	connectionInputData: INodeExecutionData[],
	parentInputData: ITaskDataConnections,
	additionalData: IWorkflowExecuteAdditionalData,
	executeData: IExecuteData,
	mode: WorkflowExecuteMode,
	closeFunctions: CloseFunction[],
	itemIndex: number,
	abortSignal?: AbortSignal,
	parentNode?: INode,
): Promise<SupplyData> {
	const context = new supplyDataContextClass(
		workflow,
		hitlNode,
		additionalData,
		mode,
		runExecutionData,
		parentRunIndex,
		connectionInputData,
		parentInputData,
		NodeConnectionTypes.AiTool,
		executeData,
		closeFunctions,
		abortSignal,
		parentNode,
	);

	const connectedToolsOrToolkits = (await context.getInputConnectionData(
		NodeConnectionTypes.AiTool,
		itemIndex,
	)) as SupplyDataToolResponse[] | SupplyDataToolResponse | undefined;

	const toolkit = createHitlToolkit(connectedToolsOrToolkits, hitlNode);
	return { response: toolkit };
}

function getNextRunIndex(runExecutionData: IRunExecutionData, nodeName: string) {
	return runExecutionData.resultData.runData[nodeName]?.length ?? 0;
}

function containsBinaryData(nodeExecutionResult?: NodeOutput): boolean {
	if (isEngineRequest(nodeExecutionResult)) {
		return false;
	}

	if (nodeExecutionResult === undefined || nodeExecutionResult === null) {
		return false;
	}

	return nodeExecutionResult.some((outputBranch) => outputBranch.some((item) => item.binary));
}

function containsDataThatIsUsefulToTheAgent(nodeExecutionResult?: NodeOutput): boolean {
	if (isEngineRequest(nodeExecutionResult)) {
		return false;
	}

	if (nodeExecutionResult === undefined || nodeExecutionResult === null) {
		return false;
	}

	return nodeExecutionResult.some((outputBranch) =>
		outputBranch.some((item) => Object.keys(item.json).length > 0),
	);
}

/**
 * Filters out non-json items and reports if the result contained mixed
 * responses (e.g. json and binary).
 */
function mapResult(result?: NodeOutput) {
	let response:
		| string
		| Array<IDataObject | GenericValue | GenericValue[] | IDataObject[]>
		| undefined;
	let nodeHasMixedJsonAndBinaryData = false;
	let sendMessage: ChatNodeMessageWithButtons | string | undefined = undefined;

	if (result === undefined) {
		response = undefined;
	} else if (isEngineRequest(result)) {
		// Tools running inside `makeHandleToolInvocation` cannot relay an
		// `EngineRequest` to the workflow engine — the request/response loop
		// only runs at top level. Sub-agent (`AgentToolV3`) resolves its own
		// requests inline, so reaching this branch means another tool
		// returned an EngineRequest from inside a parent agent's tool
		// callback. Throw a clear UserError so the failure is loud and the
		// builder gets an actionable message.
		throw new UserError(
			'A connected tool returned an engine request to its parent agent, which is only supported for top-level node execution.',
			{
				description:
					'If you are seeing this from a nested AgentToolV3 sub-agent, update n8n — recent versions resolve sub-agent engine requests inline.',
			},
		);
	} else if (containsBinaryData(result) && !containsDataThatIsUsefulToTheAgent(result)) {
		response = 'Error: The Tool attempted to return binary data, which is not supported in Agents';
	} else {
		if (containsBinaryData(result)) {
			nodeHasMixedJsonAndBinaryData = true;
		}
		response = result?.[0]?.flatMap((item) => item.json);

		// Chat node always returns single item with sendMessage property
		// alongside json, this is used to send a bot message to the chat
		if (result?.[0]?.[0]?.sendMessage) {
			sendMessage = result?.[0]?.[0]?.sendMessage;
		}
	}

	return { response, nodeHasMixedJsonAndBinaryData, sendMessage };
}

/** The signal that aborts when one of `signals` aborts. Undefined when there is none. */
function anySignal(...signals: Array<AbortSignal | undefined>): AbortSignal | undefined {
	const defined = signals.filter((signal) => signal !== undefined);
	return defined.length > 1 ? AbortSignal.any(defined) : defined[0];
}

export function makeHandleToolInvocation(
	contextFactory: (runIndex: number, invocationSignal?: AbortSignal) => ISupplyDataFunctions,
	node: INode,
	nodeType: INodeType,
	runExecutionData: IRunExecutionData,
) {
	/**
	 * This keeps track of how many times this specific AI tool node has been invoked.
	 * It is incremented on every invocation of the tool to keep the output of each invocation separate from each other.
	 */
	// We get the runIndex from the context to handle multiple executions
	// of the same tool when the tool is used in a loop or in a parallel execution.
	let runIndex = getNextRunIndex(runExecutionData, node.name);

	return async (toolArgs: IDataObject, invocationSignal?: AbortSignal) => {
		let maxTries = 1;
		if (node.retryOnFail === true) {
			maxTries = Math.min(5, Math.max(2, node.maxTries ?? 3));
		}

		let waitBetweenTries = 0;
		if (node.retryOnFail === true) {
			waitBetweenTries = Math.min(5000, Math.max(0, node.waitBetweenTries ?? 1000));
		}

		let lastError: NodeOperationError | undefined;

		for (let tryIndex = 0; tryIndex < maxTries; tryIndex++) {
			// Increment the runIndex for the next invocation
			const localRunIndex = runIndex++;
			const context = contextFactory(localRunIndex, invocationSignal);

			// Get abort signal from context for cancellation support
			const abortSignal = context.getExecutionCancelSignal?.();

			// Check if execution was cancelled before retry
			if (abortSignal?.aborted) {
				return 'Error during node execution: Execution was cancelled';
			}

			if (tryIndex !== 0) {
				// Reset error from previous attempt
				lastError = undefined;
				if (waitBetweenTries !== 0) {
					try {
						await sleep(waitBetweenTries, abortSignal);
					} catch (abortError) {
						return 'Error during node execution: Execution was cancelled';
					}
				}
			}

			context.addInputData(NodeConnectionTypes.AiTool, [[{ json: toolArgs }]]);

			try {
				// Execute the sub-node with the proxied context
				const result = await nodeType.execute?.call(context as unknown as IExecuteFunctions);

				const { response, nodeHasMixedJsonAndBinaryData, sendMessage } = mapResult(result);

				// If the node returned some binary data, but also useful data we just log a warning instead of overriding the result
				if (nodeHasMixedJsonAndBinaryData) {
					context.logger.warn(
						`Response from Tool '${node.name}' included binary data, which is not supported in Agents. The binary data was omitted from the response.`,
					);
				}

				// Add output data to the context
				context.addOutputData(NodeConnectionTypes.AiTool, localRunIndex, [
					[{ json: { response }, sendMessage }],
				]);

				// Return the stringified results
				return JSON.stringify(response);
			} catch (error) {
				// Check if error is due to cancellation
				if (abortSignal?.aborted) {
					const cancelError = new NodeOperationError(node, 'Execution was cancelled');
					context.addOutputData(NodeConnectionTypes.AiTool, localRunIndex, cancelError);
					throw cancelError;
				}

				const nodeError = new NodeOperationError(node, error as Error);
				context.addOutputData(NodeConnectionTypes.AiTool, localRunIndex, nodeError);

				lastError = nodeError;

				// If this is the last attempt, throw the error to properly terminate execution
				if (tryIndex === maxTries - 1) {
					// Enhance the error with detailed information
					if (nodeError.description && !nodeError.message.includes(nodeError.description)) {
						nodeError.message = `${nodeError.message}\n\nDetails: ${nodeError.description}`;
					}
					throw nodeError;
				}
			}
		}

		// This should never be reached, but if it is, throw the error
		if (lastError) {
			if (lastError.description && !lastError.message.includes(lastError.description)) {
				lastError.message = `${lastError.message}\n\nDetails: ${lastError.description}`;
			}
			throw lastError;
		}

		throw new NodeOperationError(node, 'Unknown error during node execution');
	};
}

function validateInputConfiguration(
	context: ExecuteContext | WebhookContext | SupplyDataContext,
	connectionType: NodeConnectionType,
	nodeInputs: INodeInputConfiguration[],
	connectedNodes: INode[],
) {
	const parentNode = context.getNode();

	const connections = context.getConnections(parentNode, connectionType);

	// Validate missing required connections
	for (let index = 0; index < nodeInputs.length; index++) {
		const inputConfiguration = nodeInputs[index];

		if (inputConfiguration.required) {
			// For required inputs, we need at least one enabled connected node
			if (
				connections.length === 0 ||
				connections.length <= index ||
				connections.at(index)?.length === 0 ||
				!connectedNodes.find((node) =>
					connections
						.at(index)
						?.map((value) => value.node)
						.includes(node.name),
				)
			) {
				throw new NodeOperationError(
					parentNode,
					`A ${inputConfiguration?.displayName ?? connectionType} sub-node must be connected and enabled`,
				);
			}
		}
	}
}

// Extends metadata for tools and toolkits to include the source node name that is used for HITL routing
export function extendResponseMetadata(response: unknown, connectedNode: INode) {
	// Ensure sourceNodeName is set for proper routing
	if (isTool(response)) {
		response.metadata ??= {};
		response.metadata.sourceNodeName = connectedNode.name;
	}

	if (response instanceof StructuredToolkit) {
		for (const tool of response.tools) {
			tool.metadata ??= {};
			tool.metadata.sourceNodeName = connectedNode.name;
		}
	}
}

export async function getInputConnectionData(
	this: ExecuteContext | WebhookContext | SupplyDataContext,
	supplyDataContextClass: typeof SupplyDataContext,
	workflow: Workflow,
	runExecutionData: IRunExecutionData,
	parentRunIndex: number,
	connectionInputData: INodeExecutionData[],
	parentInputData: ITaskDataConnections,
	additionalData: IWorkflowExecuteAdditionalData,
	executeData: IExecuteData,
	mode: WorkflowExecuteMode,
	closeFunctions: CloseFunction[],
	connectionType: AINodeConnectionType,
	itemIndex: number,
	abortSignal?: AbortSignal,
): Promise<unknown> {
	const parentNode = this.getNode();
	const inputConfigurations = this.nodeInputs.filter((input) => input.type === connectionType);

	if (inputConfigurations === undefined || inputConfigurations.length === 0) {
		throw new UserError('Node does not have input of type', {
			extra: { nodeName: parentNode.name, connectionType },
		});
	}

	const maxConnections = inputConfigurations.reduce(
		(acc, currentItem) =>
			currentItem.maxConnections !== undefined ? acc + currentItem.maxConnections : acc,
		0,
	);

	const connectedNodes = this.getConnectedNodes(connectionType);
	validateInputConfiguration(this, connectionType, inputConfigurations, connectedNodes);

	// Nothing is connected or required
	if (connectedNodes.length === 0) {
		return maxConnections === 1 ? undefined : [];
	}

	// Too many connections
	if (
		maxConnections !== undefined &&
		maxConnections !== 0 &&
		connectedNodes.length > maxConnections
	) {
		throw new NodeOperationError(
			parentNode,
			`Only ${maxConnections} ${connectionType} sub-nodes are/is allowed to be connected`,
		);
	}

	const nodes: SupplyData[] = [];
	for (const connectedNode of connectedNodes) {
		// Check if this is an HITL (Human-in-the-Loop) tool node
		// HITL tools need special handling to create the middleware tool
		if (isHitlToolType(connectedNode?.type)) {
			const supplyData = await createHitlToolSupplyData(
				supplyDataContextClass,
				connectedNode,
				workflow,
				runExecutionData,
				parentRunIndex,
				connectionInputData,
				parentInputData,
				additionalData,
				executeData,
				mode,
				closeFunctions,
				itemIndex,
				abortSignal,
				parentNode,
			);
			nodes.push(supplyData);
			continue;
		}

		const connectedNodeType = workflow.nodeTypes.getByNameAndVersion(
			connectedNode.type,
			connectedNode.typeVersion,
		);
		const contextFactory = (
			runIndex: number,
			inputData: ITaskDataConnections,
			invocationSignal?: AbortSignal,
		) =>
			new supplyDataContextClass(
				workflow,
				connectedNode,
				additionalData,
				mode,
				runExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				connectionType,
				executeData,
				closeFunctions,
				anySignal(abortSignal, invocationSignal),
				parentNode,
			);

		if (!connectedNodeType.supplyData) {
			if (connectedNodeType.description.outputs.includes(NodeConnectionTypes.AiTool)) {
				const supplyData = createNodeAsTool({
					node: connectedNode,
					nodeType: connectedNodeType,
					handleToolInvocation: makeHandleToolInvocation(
						(i, invocationSignal) => contextFactory(i, {}, invocationSignal),
						connectedNode,
						connectedNodeType,
						runExecutionData,
					),
					// Pass a context so n8n expressions in the user-provided
					// `toolDescription` are evaluated against the upstream input
					// data (matches the behaviour of nodes that supply their own
					// tool, such as `toolWorkflow`).
					context: contextFactory(parentRunIndex, parentInputData),
					itemIndex,
				});
				nodes.push(supplyData);
			} else {
				throw new UnexpectedError('Node does not have a `supplyData` method defined', {
					extra: { nodeName: connectedNode.name },
				});
			}
		} else {
			// This context has the execution signal only. A failed agent run does not cancel the calls of this tool.
			const context = contextFactory(parentRunIndex, parentInputData);
			try {
				const supplyData = await connectedNodeType.supplyData.call(context, itemIndex);
				const response = supplyData.response;

				extendResponseMetadata(response, connectedNode);

				if (supplyData.closeFunction) {
					closeFunctions.push(supplyData.closeFunction);
				}
				// Add hints from context to supply data
				if (context.hints.length > 0) {
					supplyData.hints = context.hints;
				}
				nodes.push(supplyData);
			} catch (error) {
				// Propagate errors from sub-nodes
				if (error instanceof ExecutionBaseError) {
					if (error.functionality === 'configuration-node') throw error;
				} else {
					error = new NodeOperationError(connectedNode, error, {
						itemIndex,
					});
				}

				// Display the error on the node which is causing it. The run goes after the runs
				// this sub-node already recorded, not at the parent's run count.
				const subNodeRunIndex = context.getNextRunIndex();
				await context.addExecutionDataFunctions(
					'input',
					error,
					connectionType,
					undefined,
					subNodeRunIndex,
				);

				await context.addExecutionDataFunctions(
					'output',
					error,
					connectionType,
					undefined,
					subNodeRunIndex,
				);

				// The `subRun` entry is merged onto `runData[parent][parentRunCount]` at the end
				// of the execution, so the parent must get a record there. A top-level parent gets
				// one appended right after this failure; a sub-node parent never does.
				if (!(this instanceof supplyDataContextClass)) {
					let parentRunCount = 0;
					if (Object.hasOwn(runExecutionData.resultData.runData, parentNode.name)) {
						parentRunCount = runExecutionData.resultData.runData[parentNode.name].length;
					}
					context.stageSubRun(parentNode.name, parentRunCount, subNodeRunIndex);
				}

				// Display on the calling node which node has the error
				throw new NodeOperationError(connectedNode, `Error in sub-node ${connectedNode.name}`, {
					itemIndex,
					functionality: 'configuration-node',
					// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
					description: error.message,
				});
			}
		}
	}

	return maxConnections === 1 ? (nodes || [])[0]?.response : nodes.map((node) => node.response);
}
