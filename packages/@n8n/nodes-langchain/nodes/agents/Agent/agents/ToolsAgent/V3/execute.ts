import type { RequestResponseMetadata } from '@utils/agent-execution';
import type {
	EngineRequest,
	EngineResponse,
	IExecuteFunctions,
	INodeExecutionData,
	ISupplyDataFunctions,
} from 'n8n-workflow';
import { sleep } from '@n8n/utils/sleep';
import { getHighlightedResponseKey } from 'n8n-workflow';
import {
	getFailureType,
	wrapLangChainParserError,
} from '@utils/output_parsers/langchainParserError';

import {
	buildExecutionContext,
	executeBatch,
	mergeRequestMetadata,
	resolveSubAgentRequest,
} from './helpers';
import { isExecuteFunctions } from '../../utils';

/** Keys written in `finally` for Tools Agent V3 execution tracing (`setMetadata`). */
type ToolsAgentV3TracingMetadata = {
	'ai.agent.version': 'v3';
	'ai.agent.streaming.enabled': boolean;
	'ai.agent.items.total': number;
	'ai.agent.items.failed': number;
	'ai.agent.tool_calls.requested': number;
	'ai.agent.tool_calls.completed': number;
	'ai.agent.iteration.count': number;
	'ai.agent.memory.loads': number;
	'ai.agent.memory.saves': number;
	'ai.agent.execution.succeeded': boolean;
	'ai.agent.failure.type'?: string;
};

function countFailedItems(returnData: INodeExecutionData[]): number {
	let failed = 0;
	for (const { json } of returnData) {
		if (typeof json.error === 'string' && json.error.length > 0) {
			failed++;
		}
	}
	return failed;
}

/* -----------------------------------------------------------
   Main Executor Function
----------------------------------------------------------- */
/**
 * The main executor method for the Tools Agent V3.
 *
 * This function orchestrates the execution across input batches, handling:
 * - Building shared execution context (models, memory, batching config)
 * - Processing items in batches with continue-on-fail logic
 * - Returning either tool call requests or node output data
 *
 * @param this Execute context. SupplyDataContext is passed when agent is used as a tool
 * @param response Optional engine response containing tool call results from previous execution
 * @returns Array of execution data for all processed items, or engine request for tool calls
 */
export async function toolsAgentExecute(
	this: IExecuteFunctions | ISupplyDataFunctions,
	response?: EngineResponse<RequestResponseMetadata>,
): Promise<INodeExecutionData[][] | EngineRequest<RequestResponseMetadata>> {
	this.logger.debug('Executing Tools Agent V3');

	let request: EngineRequest<RequestResponseMetadata> | undefined = undefined;

	const returnData: INodeExecutionData[] = [];
	// The engine runs this node once per tool round, so the counts start from the totals of
	// the earlier rounds, which travel in the request metadata.
	const carried = response?.metadata?.tracingTotals;
	let requestedToolCalls = carried?.toolCallsRequested ?? 0;
	// Tool calls that completed before this invocation are surfaced through the inbound
	// EngineResponse — V3 routes tool execution through the engine, so we count
	// `actionResponses` directly rather than relying on the optional `intermediateSteps`
	// payload (which is only populated when `returnIntermediateSteps` is enabled).
	// On a node retry, the engine adds each action response to the response again, so count each
	// action once. An approval response is not a tool run: the gated tool runs in a later round.
	const completedToolCalls =
		(carried?.toolCallsCompleted ?? 0) +
		new Set(
			(response?.actionResponses ?? [])
				.filter((r) => !r.action.metadata?.hitl)
				.map((r) => r.action),
		).size;
	let failedItems = 0;
	let iterationCount = Math.max(response?.metadata?.iterationCount ?? 0, carried?.iterations ?? 0);
	let itemsTotal = 0;
	let enableStreaming = true;
	let failureType: string | undefined;
	let memoryLoads = carried?.memoryLoads ?? 0;
	let memorySaves = carried?.memorySaves ?? 0;

	try {
		// Build execution context with shared configuration
		const executionContext = await buildExecutionContext(this);
		const { items, batchSize, delayBetweenBatches, model, fallbackModel, memory } =
			executionContext;
		itemsTotal = items.length;
		enableStreaming = this.getNodeParameter('options.enableStreaming', 0, true) as boolean;

		// Process items in batches
		for (let i = 0; i < items.length; i += batchSize) {
			const batch = items.slice(i, i + batchSize);

			const {
				returnData: batchReturnData,
				request: batchRequest,
				memoryHits,
			} = await executeBatch(this, batch, i, model, fallbackModel, memory, response);

			// Collect results from batch
			memoryLoads += memoryHits.loads;
			memorySaves += memoryHits.saves;
			returnData.push.apply(returnData, batchReturnData);
			failedItems += countFailedItems(batchReturnData);

			// Collect requests from batch
			if (batchRequest) {
				// A gated tool request after an approval repeats a call that the model already requested.
				requestedToolCalls += batchRequest.actions.filter(
					(action) => !action.metadata?.parentNodeName,
				).length;
				const currentIteration = batchRequest.metadata?.iterationCount;
				if (typeof currentIteration === 'number') {
					iterationCount = Math.max(iterationCount, currentIteration);
				}
				if (!request) {
					request = batchRequest;
				} else {
					request.actions.push.apply(request.actions, batchRequest.actions);
					// Preserve each batch's previousRequests so buildSteps can rebuild conversation history per item
					request.metadata = mergeRequestMetadata(request.metadata, batchRequest.metadata);
				}
			}

			// Apply delay between batches if configured
			if (i + batchSize < items.length && delayBetweenBatches > 0) {
				await sleep(delayBetweenBatches);
			}
		}

		// Return tool call request if any tools need to be executed
		if (request) {
			if (isExecuteFunctions(this)) {
				// Top-level execution — hand the request to the engine, which
				// schedules the requested tool nodes and resumes us with an
				// EngineResponse.
				request.metadata = {
					...request.metadata,
					tracingTotals: {
						toolCallsRequested: requestedToolCalls,
						toolCallsCompleted: completedToolCalls,
						iterations: iterationCount,
						memoryLoads,
						memorySaves,
					},
				};
				return request;
			}
			// Sub-agent execution (running through `makeHandleToolInvocation`):
			// the engine can't fulfil EngineRequests from inside a tool callback,
			// so resolve the sub-agent's tools inline and loop back into this
			// function until it produces plain node output data.
			return await resolveSubAgentRequest(this, request, {
				runAgentBatch: async (engineResponse) => await toolsAgentExecute.call(this, engineResponse),
			});
		}

		// Auto-highlight the agent's response output
		if (this.getNodeParameter('options.autoSaveHighlightedData', 0, true) !== false) {
			const firstOutput = returnData[0]?.json?.output;
			if (typeof firstOutput === 'string') {
				this.customData.set(getHighlightedResponseKey(this.getNode().name), firstOutput);
			}
		}

		// Otherwise return execution data
		return [returnData];
	} catch (error) {
		failureType = getFailureType(error);
		// Failures raised outside `executeBatch` (context building, parameter
		// assertions) are still raw here, so enrich them the same way.
		throw wrapLangChainParserError(error, this.getNode(), undefined, {
			enrichNonParserErrors: true,
		});
	} finally {
		if (isExecuteFunctions(this)) {
			const tracing: ToolsAgentV3TracingMetadata = {
				'ai.agent.version': 'v3',
				'ai.agent.streaming.enabled': enableStreaming,
				'ai.agent.items.total': itemsTotal,
				'ai.agent.items.failed': failedItems,
				'ai.agent.tool_calls.requested': requestedToolCalls,
				'ai.agent.tool_calls.completed': completedToolCalls,
				'ai.agent.iteration.count': iterationCount,
				'ai.agent.memory.loads': memoryLoads,
				'ai.agent.memory.saves': memorySaves,
				'ai.agent.execution.succeeded': failureType === undefined,
			};
			if (failureType !== undefined) {
				tracing['ai.agent.failure.type'] = failureType;
			}
			this.setMetadata({ tracing });
		}
	}
}
