import type { DynamicStructuredTool, Tool } from '@langchain/classic/tools';
import { isBaseMessage } from '@langchain/core/messages';
import { isRecord } from '@n8n/utils/is-record';
import isObject from 'lodash/isObject';
import pick from 'lodash/pick';
import type { EngineRequest, IDataObject } from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import type {
	AnthropicTurnBlock,
	HitlMetadata,
	RequestResponseMetadata,
	ThinkingMetadata,
	ToolCallRequest,
	ToolMetadata,
} from './types';
import {
	isGeminiThoughtSignatureBlock,
	isRedactedThinkingBlock,
	isTextBlock,
	isThinkingBlock,
	isToolUseBlock,
	INTERNAL_TOOL_ARG_STASH_KEY,
} from './types';

export function hasGatedToolNodeName(
	metadata: unknown,
): metadata is ToolMetadata & { gatedToolNodeName: string } {
	return (
		isObject(metadata) &&
		typeof (metadata as Record<string, unknown>).gatedToolNodeName === 'string'
	);
}

export function extractHitlMetadata(
	metadata: ToolMetadata,
	toolName: string,
	toolInput: IDataObject,
): HitlMetadata | undefined {
	if (!hasGatedToolNodeName(metadata)) return undefined;

	return {
		gatedToolNodeName: metadata.gatedToolNodeName,
		toolName,
		originalInput: toolInput.toolParameters as IDataObject,
	};
}

/** Keys of a Zod object (`shape`) or of a JSON Schema object (`properties`). */
function getSchemaKeys(schema: unknown): string[] | undefined {
	if (!isRecord(schema)) return undefined;
	if (isRecord(schema.shape)) return Object.keys(schema.shape);
	if (isRecord(schema.properties)) return Object.keys(schema.properties);
	return undefined;
}

function getDeclaredHitlKeys(schema: unknown): string[] | undefined {
	if (!isRecord(schema)) return undefined;
	const fields = isRecord(schema.shape) ? schema.shape : schema.properties;
	return isRecord(fields) ? getSchemaKeys(fields.hitlParameters) : undefined;
}

/**
 * Builds the input of the HITL node for one gated tool call.
 * Keeps only the HITL parameters that the HITL node declares in the tool schema,
 * or all of them when the schema declares none.
 * Drops an object-valued `query`, because `$tool` resolves its keys first.
 * Sets the tool name and the tool parameters last.
 */
export function buildHitlNodeInput(
	tool: { schema: unknown },
	hitlParameters: IDataObject | null | undefined,
	toolName: string,
	toolParameters: IDataObject,
): IDataObject {
	const declaredKeys = getDeclaredHitlKeys(tool.schema);
	const declared: IDataObject = isObject(hitlParameters)
		? declaredKeys
			? pick(hitlParameters, declaredKeys)
			: { ...hitlParameters }
		: {};
	if (isObject(declared.query)) delete declared.query;
	return { ...declared, tool: toolName, toolParameters };
}

/**
 * Copies the thinking, text and tool_use blocks of an Anthropic turn, in order.
 * Copies only the API fields, because streamed blocks also carry an `index`.
 */
function getAnthropicTurnBlocks(content: unknown[]): AnthropicTurnBlock[] {
	return content.flatMap((block): AnthropicTurnBlock[] => {
		if (isThinkingBlock(block)) {
			return [{ type: 'thinking', thinking: block.thinking, signature: block.signature }];
		}
		if (isRedactedThinkingBlock(block)) {
			return [{ type: 'redacted_thinking', data: block.data }];
		}
		// Anthropic rejects text blocks without visible text
		if (isTextBlock(block) && block.text.trim()) {
			return [{ type: 'text', text: block.text }];
		}
		if (isToolUseBlock(block)) {
			return [{ type: 'tool_use', id: block.id }];
		}
		return [];
	});
}

/**
 * Extracts thinking metadata from tool call, with fallback to shared batch data.
 * Handles both Gemini thought signatures and Anthropic thinking blocks.
 */
function extractThinkingMetadata(
	toolCall: ToolCallRequest,
	sharedMessageLog: unknown[] | undefined,
	sharedAdditionalKwargs: Record<string, unknown> | undefined,
): ThinkingMetadata {
	const result: ThinkingMetadata = {};

	// Use toolCall's additionalKwargs or fall back to shared one from batch
	const effectiveAdditionalKwargs =
		(toolCall.additionalKwargs as Record<string, unknown> | undefined) ?? sharedAdditionalKwargs;
	// Use toolCall's messageLog or fall back to shared one from batch
	const effectiveMessageLog =
		toolCall.messageLog && toolCall.messageLog.length > 0 ? toolCall.messageLog : sharedMessageLog;

	// Extract thought signatures from additionalKwargs (Gemini)
	let thoughtSignature: string | undefined;
	if (effectiveAdditionalKwargs) {
		// Check for signature mapped by tool call ID
		const geminiSignatures = effectiveAdditionalKwargs[
			'__gemini_function_call_thought_signatures__'
		] as Record<string, string> | undefined;
		if (geminiSignatures && typeof geminiSignatures === 'object') {
			// Get signature for this specific tool call, or ANY signature if ID not found
			// (for parallel calls, signature may be keyed to first call's ID)
			thoughtSignature =
				geminiSignatures[toolCall.toolCallId] || Object.values(geminiSignatures)[0];
		}

		// Also check signatures array format (LangChain Google uses this)
		if (!thoughtSignature) {
			const signatures = effectiveAdditionalKwargs.signatures as string[] | undefined;
			if (signatures && Array.isArray(signatures) && signatures.length > 0) {
				// First non-empty signature (parallel calls have signature only on first)
				thoughtSignature = signatures.find((s) => s && s.length > 0);
			}
		}
	}

	// Extract DeepSeek reasoning_content (must be echoed back on tool-calling turns)
	let reasoningContent: string | undefined;
	if (effectiveAdditionalKwargs) {
		const rc = effectiveAdditionalKwargs.reasoning_content;
		if (typeof rc === 'string' && rc.length > 0) reasoningContent = rc;
	}

	// Extract thinking content and additional thought signatures from messageLog
	let thinkingContent: string | undefined;
	let thinkingType: 'thinking' | 'redacted_thinking' | undefined;
	let thinkingSignature: string | undefined;
	let turnBlocks: AnthropicTurnBlock[] = [];

	if (effectiveMessageLog && Array.isArray(effectiveMessageLog)) {
		for (const message of effectiveMessageLog) {
			// Check if message has content that could contain thought_signature or thinking blocks
			if (message && typeof message === 'object' && 'content' in message) {
				const content = message.content;
				// Content can be string or array of content blocks
				if (Array.isArray(content)) {
					// Look for thought_signature in content blocks (Gemini)
					// and thinking/redacted_thinking blocks (Anthropic)
					for (const block of content) {
						// Gemini thought_signature as content block (only if not already found)
						if (!thoughtSignature && isGeminiThoughtSignatureBlock(block)) {
							thoughtSignature = block.thoughtSignature;
						}

						// Anthropic thinking blocks
						if (isThinkingBlock(block)) {
							thinkingContent = block.thinking;
							thinkingType = 'thinking';
							thinkingSignature = block.signature;
						} else if (isRedactedThinkingBlock(block)) {
							thinkingContent = block.data;
							thinkingType = 'redacted_thinking';
						}
					}

					if (thinkingContent !== undefined) {
						turnBlocks = getAnthropicTurnBlocks(content);
					}
				}

				// Also check additional_kwargs on the message for Gemini thought signatures
				if (!thoughtSignature && 'additional_kwargs' in message) {
					const msgAdditionalKwargs = message.additional_kwargs as
						| Record<string, unknown>
						| undefined;
					if (msgAdditionalKwargs) {
						// First check the map format: __gemini_function_call_thought_signatures__
						const geminiSignatures = msgAdditionalKwargs[
							'__gemini_function_call_thought_signatures__'
						] as Record<string, string> | undefined;
						if (geminiSignatures && typeof geminiSignatures === 'object') {
							// Get signature for this tool call, or ANY signature for parallel calls
							thoughtSignature =
								geminiSignatures[toolCall.toolCallId] || Object.values(geminiSignatures)[0];
						}

						// If not found, check the signatures array format
						// LangChain Google returns signatures as an array that corresponds to tool_calls array
						if (!thoughtSignature) {
							const signatures = msgAdditionalKwargs.signatures as string[] | undefined;
							// Get tool_calls from message (not from additional_kwargs)
							const msgToolCalls =
								'tool_calls' in message
									? (message.tool_calls as Array<{ id?: string }> | undefined)
									: undefined;

							if (signatures && Array.isArray(signatures)) {
								if (msgToolCalls && Array.isArray(msgToolCalls)) {
									// Find the index of this tool call by ID
									const toolCallIndex = msgToolCalls.findIndex(
										(tc) => tc.id === toolCall.toolCallId,
									);
									if (toolCallIndex > 0 && toolCallIndex < signatures.length) {
										thoughtSignature = signatures[toolCallIndex];
									}
								}
								// Fallback: get first non-empty signature
								thoughtSignature ??= signatures.find((s) => s && s.length > 0);
							}
						}
					}
				}

				// DeepSeek reasoning_content (fallback for the non-streaming path, where
				// ToolCallRequest.additionalKwargs isn't populated from the raw AIMessage).
				// Independent of the thoughtSignature gate above - must run regardless of
				// whether a Gemini signature was found.
				if (!reasoningContent && 'additional_kwargs' in message) {
					const msgAdditionalKwargs = message.additional_kwargs as
						| Record<string, unknown>
						| undefined;
					const rc = msgAdditionalKwargs?.reasoning_content;
					if (typeof rc === 'string' && rc.length > 0) reasoningContent = rc;
				}

				if (thoughtSignature || thinkingContent !== undefined || reasoningContent) break;
			}
		}
	}

	// Build result object
	if (thoughtSignature) {
		result.google = { thoughtSignature };
	}

	// Empty thinking text is valid because the signature carries the reasoning.
	if (thinkingContent !== undefined && thinkingType) {
		result.anthropic = {
			thinkingContent,
			thinkingType,
			...(thinkingSignature ? { thinkingSignature } : {}),
			turnBlocks,
		};
	}

	if (reasoningContent) {
		result.deepseek = { reasoningContent };
	}

	return result;
}

/**
 * Returns the text the model wrote in the turn that requested the tool call.
 * The rebuilt history must replay it, or the model sees a turn it did not write.
 */
function extractModelText(
	toolCall: ToolCallRequest,
	sharedMessageLog: unknown[] | undefined,
): string | undefined {
	const messageLog =
		toolCall.messageLog && toolCall.messageLog.length > 0 ? toolCall.messageLog : sharedMessageLog;
	// `text` joins the text blocks only, so thinking and tool_use blocks stay out
	const text = messageLog?.find(isBaseMessage)?.text;
	return text?.trim() ? text : undefined;
}

/**
 * Creates engine requests from tool calls.
 * Maps tool call information to the format expected by the n8n engine
 * for executing tool nodes.
 *
 * This is a generalized version that can be used across different agent types
 * (Tools Agent, OpenAI Functions Agent, etc.).
 *
 * @param toolCalls - Array of tool call requests to convert
 * @param itemIndex - The current item index
 * @param tools - Array of available tools
 * @returns Array of engine request objects (filtered to remove undefined entries)
 */
export function createEngineRequests(
	toolCalls: ToolCallRequest[],
	itemIndex: number,
	tools: Array<DynamicStructuredTool | Tool>,
): EngineRequest<RequestResponseMetadata>['actions'] {
	// For parallel tool calls, LangChain may only populate messageLog on the first action.
	// Find a shared messageLog to use for all tool calls in this batch.
	const sharedMessageLog = toolCalls.find(
		(tc) => tc.messageLog && tc.messageLog.length > 0,
	)?.messageLog;
	// Similarly for additionalKwargs (contains Gemini thought signatures)
	const sharedAdditionalKwargs = toolCalls.find((tc) => tc.additionalKwargs)?.additionalKwargs as
		| Record<string, unknown>
		| undefined;

	return toolCalls
		.map((toolCall) => {
			// First try to get from metadata (for toolkit tools)
			const foundTool = tools.find((tool) => tool.name === toolCall.tool);

			if (!foundTool) return undefined;

			const nodeName = foundTool.metadata?.sourceNodeName;

			if (typeof nodeName !== 'string') return undefined;

			const metadata = (foundTool.metadata ?? {}) as ToolMetadata;
			const toolInput = toolCall.toolInput as IDataObject;
			const hitlMetadata = extractHitlMetadata(metadata, toolCall.tool, toolInput);
			const modelText = extractModelText(toolCall, sharedMessageLog);

			let input: IDataObject = toolInput;
			if (metadata.isFromToolkit) {
				input = { ...input };
				delete input[INTERNAL_TOOL_ARG_STASH_KEY];
				if (metadata.isMcpTool) {
					const stashedArguments: IDataObject = {};
					if ('tool' in input) stashedArguments.tool = input.tool;
					if ('toolCallId' in input) stashedArguments.toolCallId = input.toolCallId;
					if (Object.keys(stashedArguments).length > 0) {
						input[INTERNAL_TOOL_ARG_STASH_KEY] = stashedArguments;
					}
				}
				input.tool = toolCall.tool;
			}
			if (hitlMetadata) {
				// HITL node input. Tool name and parameters come from the tool call itself and are
				// set last, so the approval message shows the call that runs after approval.
				input = buildHitlNodeInput(
					foundTool,
					toolInput.hitlParameters as IDataObject | undefined,
					toolCall.tool,
					hitlMetadata.originalInput,
				);
			}

			return {
				actionType: 'ExecutionNodeAction' as const,
				nodeName,
				input,
				type: NodeConnectionTypes.AiTool,
				id: toolCall.toolCallId,
				metadata: {
					itemIndex,
					hitl: hitlMetadata,
					toolName: toolCall.tool,
					...(modelText && { modelText }),
					...extractThinkingMetadata(toolCall, sharedMessageLog, sharedAdditionalKwargs),
				},
			};
		})
		.filter((item): item is NonNullable<typeof item> => item !== undefined);
}
