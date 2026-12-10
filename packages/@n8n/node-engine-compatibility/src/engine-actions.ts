import type {
	ActionDeclaration,
	ActionOutcome,
	ActionsDeclaration,
	Continuation,
	JsonValue,
	WorkflowGraph,
} from '@n8n/engine';
import type { EngineRequest, EngineResponse, INodeExecutionData, ITaskData } from 'n8n-workflow';
import { jsonParse, jsonStringify, NodeConnectionTypes } from 'n8n-workflow';
import { UnexpectedError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';

import { UnknownActionTargetError } from './errors';
import { isV1Action, isV1NodeStepConfig } from './guards';
import { fromStepInputs } from './io';
import type { SubNode, V1Action } from './types';
import { fromV1ErrorDetails } from './v1-error-details';

export function toActionsDeclaration(
	request: EngineRequest<unknown>,
	nodeName: string,
	subNodes: SubNode[],
	agentItems: INodeExecutionData[],
): ActionsDeclaration {
	const actions = request.actions.map((action): ActionDeclaration => {
		const target = findTool(subNodes, action.nodeName);
		if (!target) throw new UnknownActionTargetError(nodeName, action.nodeName);

		const itemIndex = isRecord(action.metadata) ? action.metadata.itemIndex : undefined;
		const agentItem = agentItems[typeof itemIndex === 'number' ? itemIndex : 0];
		// As in engine v1, the tool arguments win over the fields of the agent item.
		const json = { ...agentItem?.json, ...action.input, toolCallId: action.id };

		return {
			nodeId: target.id,
			inputs: { kind: 'raw', value: [[toJsonValue({ json })]] },
			metadata: toJsonValue(action),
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

/** A tool runs only as a spawned step: the converter gives it no edges. */
export function isToolNode(graph: WorkflowGraph, nodeId: string): boolean {
	return graph.nodes.some(
		({ config }) =>
			isV1NodeStepConfig(config) &&
			(config.subNodes ?? []).some(
				(subNode) => subNode.id === nodeId && subNode.connectionType === NodeConnectionTypes.AiTool,
			),
	);
}

export function toEngineResponse(continuation: Continuation): EngineResponse | undefined {
	// As in engine v1, the node gets only the last round. The payload holds its history.
	const round = continuation.at(-1);
	if (!round) return undefined;

	return {
		actionResponses: round.actions.map(({ metadata, outcome }) => {
			const action = toV1Action(metadata);
			return { action, data: toTaskData(action, outcome) };
		}),
		metadata: round.payload,
	};
}

export function toV1Action(metadata: JsonValue): V1Action {
	if (!isV1Action(metadata)) {
		throw new UnexpectedError('The metadata of an action is not a v1 action', {
			extra: { metadata },
		});
	}
	return metadata;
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
