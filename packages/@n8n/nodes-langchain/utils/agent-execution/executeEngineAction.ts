import type { DynamicStructuredTool, Tool } from '@langchain/classic/tools';
import omit from 'lodash/omit';
import type { EngineRequest, ExecuteNodeResult, IDataObject, INode, ITaskData } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { INTERNAL_TOOL_ARG_STASH_KEY, type RequestResponseMetadata } from './types';

type ConnectedTool = DynamicStructuredTool | Tool;
type Action = EngineRequest<RequestResponseMetadata>['actions'][number];

const EMPTY_TASK_DATA_SHELL: Pick<
	ITaskData,
	'executionTime' | 'startTime' | 'executionIndex' | 'source'
> = { executionTime: 0, startTime: 0, executionIndex: 0, source: [] };

/** Inverse of createEngineRequests: invokes a tool for one action, returns the ActionResponse the agent loop expects. */
export async function executeEngineAction(
	node: INode,
	action: Action,
	tools: ConnectedTool[],
): Promise<ExecuteNodeResult<RequestResponseMetadata>> {
	const originalName = action.metadata?.mcpOriginalToolName;
	const tool = tools.find((candidate) =>
		originalName
			? candidate.metadata?.isMcpTool === true &&
				candidate.metadata.sourceNodeName === action.nodeName &&
				(candidate.metadata.mcpOriginalToolName ?? candidate.name) === originalName
			: candidate.name === action.metadata?.toolName && !candidate.metadata?.mcpOriginalToolName,
	);
	if (!tool) {
		return errorResult(
			node,
			action,
			`Sub-agent could not find a connected tool for node "${action.nodeName}".`,
		);
	}

	try {
		// `input.tool` is a toolkit-dispatch marker added by createEngineRequests; strip before invoking.
		const stashedArguments = action.input[INTERNAL_TOOL_ARG_STASH_KEY] as IDataObject | undefined;
		const toolArguments = omit(action.input, ['tool', INTERNAL_TOOL_ARG_STASH_KEY]);
		if (stashedArguments && typeof stashedArguments === 'object') {
			if ('tool' in stashedArguments) toolArguments.tool = stashedArguments.tool;
			if ('toolCallId' in stashedArguments) toolArguments.toolCallId = stashedArguments.toolCallId;
		}
		const output = await tool.invoke(toolArguments);
		return {
			action,
			data: {
				...EMPTY_TASK_DATA_SHELL,
				executionStatus: 'success',
				data: { ai_tool: [[{ json: { output } as IDataObject }]] },
			},
		};
	} catch (error) {
		return errorResult(node, action, error instanceof Error ? error.message : String(error));
	}
}

function errorResult(
	node: INode,
	action: Action,
	message: string,
): ExecuteNodeResult<RequestResponseMetadata> {
	return {
		action,
		data: {
			...EMPTY_TASK_DATA_SHELL,
			executionStatus: 'error',
			error: new NodeOperationError(node, message),
		},
	};
}
