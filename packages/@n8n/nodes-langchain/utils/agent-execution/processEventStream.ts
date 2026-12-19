import type { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import type { StreamEvent } from '@langchain/core/types/stream';
import type { IterableReadableStream } from '@langchain/core/utils/stream';
import type { IExecuteFunctions } from 'n8n-workflow';

import { consumeAgentStream, sendAgentChunk } from './consumeAgentStream';
import { UNKNOWN_TOOL_CALL_ID, type AgentResult, type ToolCallRequest } from './types';

/**
 * Processes the event stream from a streaming agent execution.
 * Handles streaming chunks, tool calls, and intermediate steps.
 *
 * This is a generalized version that can be used across different agent types
 * (Tools Agent, OpenAI Functions Agent, etc.).
 *
 * @param ctx - The execution context
 * @param eventStream - The stream of events from the agent
 * @param itemIndex - The current item index
 * @param finalizeOutput - Maps the complete final answer to what the user should see; any
 *   added text is streamed as a last chunk. Not applied to turns that request tools.
 * @returns AgentResult containing output and optional tool calls/steps
 */
export async function processEventStream(
	ctx: IExecuteFunctions,
	eventStream: IterableReadableStream<StreamEvent>,
	itemIndex: number,
	finalizeOutput?: (output: string) => string,
): Promise<AgentResult> {
	const agentResult: AgentResult = {
		output: '',
	};

	const toolCalls: ToolCallRequest[] = [];

	await consumeAgentStream(ctx, itemIndex, eventStream, (event, send) => {
		// Stream chat model tokens as they come in
		switch (event.event) {
			case 'on_chat_model_stream':
				const chunk = event.data?.chunk as AIMessageChunk;
				if (chunk?.content) {
					const chunkText = chunk.text;
					send(chunkText);

					agentResult.output += chunkText;
				}
				break;
			case 'on_chat_model_end':
				// Capture full LLM response with tool calls for intermediate steps
				if (event.data) {
					const output = event.data.output as AIMessage | undefined;

					// Check if this LLM response contains tool calls
					if (output?.tool_calls && output.tool_calls.length > 0) {
						// Collect tool calls for request building
						// Note: For Gemini, we pass additional_kwargs to ALL tool calls
						// so the signature can be applied to each when rebuilding
						for (const toolCall of output.tool_calls) {
							toolCalls.push({
								tool: toolCall.name,
								toolInput: toolCall.args,
								toolCallId: toolCall.id || UNKNOWN_TOOL_CALL_ID,
								type: toolCall.type || 'tool_call',
								log:
									output.text ||
									`Calling ${toolCall.name} with input: ${JSON.stringify(toolCall.args)}`,
								messageLog: [output],
								// Pass additional_kwargs to ALL tool calls so signature is available
								additionalKwargs: output.additional_kwargs as Record<string, unknown> | undefined,
							});
						}
					}
				}
				break;
			default:
				break;
		}
	});
	if (toolCalls.length === 0 && finalizeOutput) {
		const finalOutput = finalizeOutput(agentResult.output);
		if (finalOutput.startsWith(agentResult.output) && finalOutput !== agentResult.output) {
			await sendAgentChunk(ctx, 'item', itemIndex, finalOutput.slice(agentResult.output.length));
		}
		agentResult.output = finalOutput;
	}
	await sendAgentChunk(ctx, 'end', itemIndex);

	// Include collected tool calls in the result
	if (toolCalls.length > 0) {
		agentResult.toolCalls = toolCalls;
	}

	return agentResult;
}
