import type {
	ActionDeclaration,
	ActionOutcome,
	ActionsDeclaration,
	Continuation,
	JsonValue,
	StepExecutionRequest,
} from '@n8n/engine';
import type { EngineRequest, EngineResponse, INodeExecutionData, ITaskData } from 'n8n-workflow';
import { jsonParse, jsonStringify, NodeConnectionTypes } from 'n8n-workflow';
import { UnexpectedError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';

import {
	MalformedStepConfigError,
	UnknownActionItemError,
	UnknownActionTargetError,
} from './errors';
import { isV1Action, isV1NodeStepConfig } from './guards';
import { fromStepInputs } from './io';
import type { ExpressionContext, StepData, SubNode, V1Action } from './types';
import { toStepExecution } from './v1-adapters';
import { fromV1ErrorDetails } from './v1-error-details';
import { emptyRun, nodeNamesById, sourceLinks } from './v1-run-data';

export function toActionsDeclaration(
	request: EngineRequest<unknown>,
	nodeName: string,
	subNodes: SubNode[],
	itemCount: number,
): ActionsDeclaration {
	const actions = request.actions.map((action): ActionDeclaration => {
		const target = findTool(subNodes, action.nodeName);
		if (!target) throw new UnknownActionTargetError(nodeName, action.nodeName);

		const itemIndex = isRecord(action.metadata) ? action.metadata.itemIndex : undefined;
		const index = typeof itemIndex === 'number' ? itemIndex : 0;
		if (index >= itemCount) {
			throw new UnknownActionItemError(nodeName, action.nodeName, index, itemCount);
		}

		return {
			nodeId: target.id,
			inputs: { kind: 'inputItem', slot: 0, itemIndex: index },
			context: toJsonValue(action),
		};
	});

	return { actions, payload: toJsonValue(request.metadata ?? {}) ?? {} };
}

// A tool can sit deeper in the tree, for example behind an approval node.
function findTool(subNodes: SubNode[], name: string): SubNode | undefined {
	for (const subNode of subNodes) {
		if (subNode.name === name && subNode.connectionType === NodeConnectionTypes.AiTool) {
			return subNode;
		}
		const nested = findTool(subNode.config.subNodes ?? [], name);
		if (nested) return nested;
	}
	return undefined;
}

export function toEngineResponse(continuation: Continuation): EngineResponse | undefined {
	// As in engine v1, the node gets only the last round. The AI Agent keeps all
	// earlier rounds in its payload, so storage grows quadratically.
	// TODO(CET-1427): rebuild the history from the stored rounds instead.
	const round = continuation.at(-1);
	if (!round) return undefined;

	return {
		actionResponses: round.actions.map(({ context, outcome }) => {
			const action = toV1Action(context);
			return { action, data: toTaskData(action, outcome) };
		}),
		metadata: round.payload,
	};
}

function toV1Action(context: JsonValue): V1Action {
	if (!isV1Action(context)) {
		throw new UnexpectedError('The context of an action is not a v1 action', {
			extra: { context },
		});
	}
	return context;
}

type SpawnedStepRequest = StepExecutionRequest & {
	context: { declaringNodeId: string };
};

export function isSpawnedStep(request: StepExecutionRequest): request is SpawnedStepRequest {
	return request.context.declaringNodeId !== undefined;
}

/**
 * What the expressions of a tool node see: the run data of its declaring node
 * in the same loop pass, with that node as the node before the tool. As in
 * engine v1, the tool's item is the item of the declaring node merged with the
 * tool arguments, and the tool's run holds the arguments for `$fromAI`.
 */
export function toolExpressionContext(
	request: SpawnedStepRequest,
	stepData: StepData,
	toolName: string,
): ExpressionContext {
	const { inputs, inputSources } = request;
	const { declaringNodeId, actionContext = null, iteration } = request.context;
	const call = toV1Action(actionContext);
	const declaring = stepData.graph.nodes.find((node) => node.id === declaringNodeId);
	if (!declaring) {
		throw new UnexpectedError('The node that declared a tool call is not in the graph', {
			extra: { nodeId: declaringNodeId },
		});
	}
	if (!isV1NodeStepConfig(declaring.config)) throw new MalformedStepConfigError(declaring.name);

	const execution = toStepExecution(stepData, declaring, declaring.config.subNodes, iteration);
	// `$fromAI` reads the arguments from the tool's run at `$runIndex`.
	const toolRuns = [
		...Array.from({ length: iteration }, (_, run) => emptyRun(run)),
		{
			...emptyRun(iteration),
			inputOverride: { [NodeConnectionTypes.AiTool]: [[{ json: call.input }]] },
		},
	];
	const [declaringItem] = fromStepInputs(inputs)[0] ?? [];
	// As in engine v1, the tool arguments win over the fields of the declaring item.
	const item: INodeExecutionData = {
		json: { ...declaringItem?.json, ...call.input, toolCallId: call.id },
	};

	return {
		execution: { ...execution, runData: { ...execution.runData, [toolName]: toolRuns } },
		source: [{ previousNode: declaring.name, previousNodeOutput: 0, previousNodeRun: iteration }],
		items: [[item]],
		links: [sourceLinks(inputSources[0] ?? [], nodeNamesById(stepData.graph))],
	};
}

function toTaskData(action: V1Action, outcome: ActionOutcome): ITaskData {
	const run = { startTime: 0, executionTime: 0, executionIndex: 0, source: [] };
	if (outcome.status === 'completed') {
		return {
			...run,
			executionStatus: 'success',
			data: { [action.type]: fromStepInputs(outcome.outputs) },
		};
	}

	const { name, message, details } = outcome.error;
	return {
		...run,
		executionStatus: 'error',
		data: { [action.type]: [[{ json: { error: message } }]] },
		error: fromV1ErrorDetails(name, message, details),
	};
}

// Node data can hold class instances, such as LangChain messages,
// that the node revives from their `toJSON` form.
function toJsonValue(value: unknown): JsonValue {
	return jsonParse<JsonValue>(jsonStringify(value));
}
