import type { SerializedConstructor } from '@langchain/core/load/serializable';
import { AIMessage, coerceMessageLikeToMessage } from '@langchain/core/messages';
import { isRecord } from '@n8n/utils/is-record';
import omit from 'lodash/omit';
import { nodeNameToToolName } from 'n8n-workflow';
import type { EngineResponse, EngineResult, IDataObject } from 'n8n-workflow';

import {
	UNKNOWN_TOOL_CALL_ID,
	isRedactedThinkingBlock,
	isThinkingBlock,
	type AnthropicTurnBlock,
	type RequestResponseMetadata,
	type ToolCallData,
	type ThinkingContentBlock,
	type RedactedThinkingContentBlock,
	type TextContentBlock,
	type ToolUseContentBlock,
} from './types';

type AnthropicContentBlock =
	| ThinkingContentBlock
	| RedactedThinkingContentBlock
	| TextContentBlock
	| ToolUseContentBlock;

/**
 * Provider-specific metadata extracted from tool action metadata
 */
interface ProviderMetadata {
	/** Gemini thought_signature for extended thinking */
	thoughtSignature?: string;
	/** Anthropic thinking content */
	thinkingContent?: string;
	/** Anthropic thinking type (thinking or redacted_thinking) */
	thinkingType?: 'thinking' | 'redacted_thinking';
	/** Anthropic thinking signature */
	thinkingSignature?: string;
	/** Thinking, text and tool_use blocks of the Anthropic turn, in order */
	turnBlocks?: AnthropicTurnBlock[];
	/** DeepSeek reasoning content for thinking mode */
	reasoningContent?: string;
}

/**
 * Extracts provider-specific metadata from tool action metadata.
 * Validates and normalizes metadata from different LLM providers.
 *
 * @param metadata - The request/response metadata from tool action
 * @returns Extracted and validated provider metadata
 */
function extractProviderMetadata(metadata?: RequestResponseMetadata): ProviderMetadata {
	if (!metadata) return {};

	// Extract Google/Gemini metadata
	const thoughtSignature =
		typeof metadata.google?.thoughtSignature === 'string'
			? metadata.google.thoughtSignature
			: undefined;

	// Extract Anthropic metadata
	const thinkingContent =
		typeof metadata.anthropic?.thinkingContent === 'string'
			? metadata.anthropic.thinkingContent
			: undefined;

	const thinkingType =
		metadata.anthropic?.thinkingType === 'thinking' ||
		metadata.anthropic?.thinkingType === 'redacted_thinking'
			? metadata.anthropic.thinkingType
			: undefined;

	const thinkingSignature =
		typeof metadata.anthropic?.thinkingSignature === 'string'
			? metadata.anthropic.thinkingSignature
			: undefined;

	const turnBlocks = Array.isArray(metadata.anthropic?.turnBlocks)
		? metadata.anthropic.turnBlocks
		: undefined;

	// Extract DeepSeek metadata
	const reasoningContent =
		typeof metadata.deepseek?.reasoningContent === 'string'
			? metadata.deepseek.reasoningContent
			: undefined;

	return {
		thoughtSignature,
		thinkingContent,
		thinkingType,
		thinkingSignature,
		turnBlocks,
		reasoningContent,
	};
}

/**
 * A tool call to replay as an Anthropic tool_use content block.
 */
interface AnthropicToolCall {
	toolInput: IDataObject;
	toolId: string;
	toolName: string;
}

/**
 * Builds Anthropic-specific content blocks for thinking mode.
 * Creates an array with the thinking, text and tool_use blocks of the turn.
 *
 * IMPORTANT: Keep every thinking block, and keep the order of the original turn. Anthropic
 * binds the signature of a thinking block to the blocks before it.
 * When content is an array, LangChain ignores tool_calls field for Anthropic,
 * so tool_use blocks must be in the content array.
 *
 * @param thinkingContent - The thinking content from Anthropic
 * @param thinkingType - Type of thinking block (thinking or redacted_thinking)
 * @param thinkingSignature - Optional signature for thinking block
 * @param toolCalls - The tool calls that the model made in this turn
 * @param modelText - The text the model wrote before the tool calls
 * @param turnBlocks - The thinking, text and tool_use blocks of the turn, in order
 * @returns Array of content blocks with thinking, text and tool_use
 */
function buildAnthropicContentBlocks(
	thinkingContent: string,
	thinkingType: 'thinking' | 'redacted_thinking',
	thinkingSignature: string | undefined,
	toolCalls: AnthropicToolCall[],
	modelText: string | undefined,
	turnBlocks: AnthropicTurnBlock[] | undefined,
): AnthropicContentBlock[] {
	// Create thinking block with correct field names for Anthropic API
	const thinkingBlock: ThinkingContentBlock | RedactedThinkingContentBlock =
		thinkingType === 'thinking'
			? {
					type: 'thinking',
					thinking: thinkingContent,
					signature: thinkingSignature ?? '', // Use original signature if available
				}
			: {
					type: 'redacted_thinking',
					data: thinkingContent,
				};

	// toolInput is the tool call arguments. `tool` is a toolkit routing field added by
	// createEngineRequests. The model did not send it, so omit it from the replayed input.
	const toolUseBlocks: ToolUseContentBlock[] = toolCalls.map(({ toolInput, toolId, toolName }) => ({
		type: 'tool_use',
		id: toolId,
		name: toolName,
		input: omit(toolInput, 'tool'),
	}));

	const textBlocks: TextContentBlock[] = modelText ? [{ type: 'text', text: modelText }] : [];

	// Executions that started before `turnBlocks` existed have only the single thinking block
	const blocks = turnBlocks ?? [thinkingBlock, ...textBlocks];
	const content = blocks.flatMap((block): AnthropicContentBlock[] =>
		block.type === 'tool_use' ? toolUseBlocks.filter(({ id }) => id === block.id) : [block],
	);
	// Claude on Vertex AI returns the tool calls outside the message content
	content.push(...toolUseBlocks.filter((block) => !content.includes(block)));

	// If the last tool call did not run, the thinking blocks before it must not end the message
	while (isThinkingBlock(content.at(-1)) || isRedactedThinkingBlock(content.at(-1))) content.pop();

	return content;
}

/**
 * Builds message content for AI message, handling provider-specific formats.
 * For Anthropic thinking mode, creates content blocks with thinking, text and tool_use.
 * For other providers, uses the model's text, or no content when the model wrote none.
 *
 * @param providerMetadata - Provider-specific metadata
 * @param toolInput - The tool input data
 * @param toolId - The tool call ID
 * @param toolName - The tool name
 * @param modelText - The text the model wrote before the tool call
 * @returns Content blocks for Anthropic thinking mode, otherwise the model's text or an empty array
 */
function buildMessageContent(
	providerMetadata: ProviderMetadata,
	toolInput: IDataObject,
	toolId: string,
	toolName: string,
	modelText: string | undefined,
): string | AnthropicContentBlock[] {
	const { thinkingContent, thinkingType, thinkingSignature, turnBlocks } = providerMetadata;

	// Anthropic thinking mode: build content blocks
	// Empty thinking text is valid because the signature carries the reasoning.
	if (thinkingContent !== undefined && thinkingType) {
		return buildAnthropicContentBlocks(
			thinkingContent,
			thinkingType,
			thinkingSignature,
			[{ toolInput, toolId, toolName }],
			modelText,
			turnBlocks,
		);
	}

	// Empty content produces no text part, which Gemini needs when the model wrote no text
	return modelText ?? [];
}

function resolveToolName(tool: EngineResult<RequestResponseMetadata>): string {
	// Prefer the canonical name captured when the engine request was created.
	return (
		tool.action.metadata?.toolName ??
		tool.action.metadata?.hitl?.toolName ??
		(typeof tool.action.input?.tool === 'string' ? tool.action.input.tool : undefined) ??
		nodeNameToToolName(tool.action.nodeName)
	);
}

/**
 * Processed tool response data used during step building.
 */
interface ProcessedToolResponse {
	tool: NonNullable<EngineResponse<RequestResponseMetadata>['actionResponses']>[number];
	toolInput: IDataObject;
	toolId: string;
	toolName: string;
	nodeName: string;
	providerMetadata: ProviderMetadata;
}

/**
 * Builds the additional_kwargs needed for Gemini thought signatures.
 *
 * The structure matches what @langchain/google-common expects:
 * - `__gemini_function_call_thought_signatures__`: maps the first tool call ID to the signature
 * - `tool_calls`: array of tool call descriptors
 * - `signatures`: array positionally aligned to the Gemini request parts, with the signature
 *   only on the first function call (per Google's docs). @langchain/google-common applies it
 *   only when `signatures.length` equals the part count, so the array must account for whether
 *   the message content produces a leading text part.
 *
 * @param toolCalls - Tool calls to include
 * @param thoughtSignature - The Gemini thought signature
 * @param hasLeadingTextPart - Whether the message content serializes to a text part before the
 *   function-call parts
 * @returns additional_kwargs object for AIMessage
 */
function buildGeminiAdditionalKwargs(
	toolCalls: Array<{ id: string; name: string; args: IDataObject }>,
	thoughtSignature: string,
	hasLeadingTextPart: boolean,
): Record<string, unknown> {
	const signatures = [
		// Reserve the first position for the leading text part, which has no signature
		...(hasLeadingTextPart ? [''] : []),
		// Gemini attaches the thought signature only to the first function call
		thoughtSignature,
		// Reserve positions for the remaining unsigned function calls
		...toolCalls.slice(1).map(() => ''),
	];

	return {
		__gemini_function_call_thought_signatures__: {
			[toolCalls[0].id]: thoughtSignature,
		},
		tool_calls: toolCalls.map((tc) => ({ id: tc.id, name: tc.name, args: tc.args })),
		signatures,
	};
}

/**
 * Builds an AIMessage for a single tool call, handling provider-specific formats.
 *
 * For Anthropic thinking mode, content is an array of blocks (thinking + text + tool_use).
 * For Gemini with thought signatures, additional_kwargs carries the signature.
 * For other providers, content is the model's text with tool_calls set.
 */
function buildIndividualAIMessage(
	toolId: string,
	toolName: string,
	toolInput: IDataObject,
	providerMetadata: ProviderMetadata,
	modelText: string | undefined,
): AIMessage {
	const toolCall = {
		id: toolId,
		name: toolName,
		args: toolInput,
		type: 'tool_call' as const,
	};

	const content = buildMessageContent(providerMetadata, toolInput, toolId, toolName, modelText);
	const isAnthropicBlocks = Array.isArray(content) && content.length > 0;

	const additionalKwargs: Record<string, unknown> = providerMetadata.thoughtSignature
		? buildGeminiAdditionalKwargs(
				[{ id: toolId, name: toolName, args: toolInput }],
				providerMetadata.thoughtSignature,
				// Text content serializes to a text part before the function call part
				typeof content === 'string',
			)
		: {};
	// DeepSeek's thinking mode requires reasoning_content to be echoed back on the
	// assistant message that requested the tool call, or the next turn 400s.
	if (providerMetadata.reasoningContent) {
		additionalKwargs.reasoning_content = providerMetadata.reasoningContent;
	}

	return new AIMessage({
		content,
		// When content is an array (Anthropic thinking), LangChain ignores tool_calls
		...(!isAnthropicBlocks && { tool_calls: [toolCall] }),
		...(Object.keys(additionalKwargs).length > 0 && { additional_kwargs: additionalKwargs }),
	});
}

/**
 * Builds a shared AIMessage for parallel tool calls with Gemini thought signatures.
 *
 * For parallel function calls, Gemini requires ALL function calls in a single "model" turn
 * with the thought_signature only on the first function call part. This matches the original
 * model response structure and ensures the cryptographic signature validates correctly.
 *
 * LangChain's formatToToolMessages creates one ToolMessage per step. The @langchain/google-common
 * package automatically merges consecutive "function" role messages, so the function responses
 * will be correctly grouped.
 *
 * @param processedTools - Array of processed tool responses to include
 * @param thoughtSignature - The shared thought signature from Gemini
 * @param modelText - The text the model wrote before the tool calls
 * @returns AIMessage with all tool calls and proper signature format
 */
function buildSharedGeminiAIMessage(
	processedTools: ProcessedToolResponse[],
	thoughtSignature: string,
	modelText: string | undefined,
): AIMessage {
	const allToolCalls = processedTools.map((pt) => ({
		id: pt.toolId,
		name: pt.toolName,
		args: pt.toolInput,
		type: 'tool_call' as const,
	}));

	return new AIMessage({
		// Empty content produces no text part, so the first function call is the first part
		content: modelText ?? [],
		tool_calls: allToolCalls,
		additional_kwargs: buildGeminiAdditionalKwargs(
			allToolCalls,
			thoughtSignature,
			modelText !== undefined,
		),
	});
}

/**
 * Anthropic thinking metadata shared by every tool call in a parallel batch.
 */
interface SharedAnthropicThinking {
	thinkingContent: string;
	thinkingType: 'thinking' | 'redacted_thinking';
	thinkingSignature: string | undefined;
}

/**
 * Returns the thinking block when every tool call in the batch carries the same one.
 * Replay that batch as one assistant message. A second copy of the signature follows
 * content that was not present when Anthropic signed the block, and the next request fails.
 */
function getSharedAnthropicThinking(
	batchTools: ProcessedToolResponse[],
): SharedAnthropicThinking | undefined {
	if (batchTools.length < 2) return undefined;

	const first = batchTools[0].providerMetadata;
	if (first.thinkingContent === undefined || !first.thinkingType) return undefined;

	const shared: SharedAnthropicThinking = {
		thinkingContent: first.thinkingContent,
		thinkingType: first.thinkingType,
		thinkingSignature: first.thinkingSignature,
	};

	const matches = batchTools.every((tool) => {
		const metadata = tool.providerMetadata;
		return (
			metadata.thinkingContent === shared.thinkingContent &&
			metadata.thinkingType === shared.thinkingType &&
			metadata.thinkingSignature === shared.thinkingSignature
		);
	});

	return matches ? shared : undefined;
}

/**
 * Builds one AIMessage for parallel Anthropic tool calls that share a thinking block.
 * The content is the original turn: its thinking and text blocks, and one tool_use block per call.
 * LangChain ignores tool_calls when content is an array, so this message sets content only.
 */
function buildSharedAnthropicAIMessage(
	processedTools: ProcessedToolResponse[],
	sharedThinking: SharedAnthropicThinking,
	modelText: string | undefined,
): AIMessage {
	const content = buildAnthropicContentBlocks(
		sharedThinking.thinkingContent,
		sharedThinking.thinkingType,
		sharedThinking.thinkingSignature,
		processedTools.map(({ toolInput, toolId, toolName }) => ({
			toolInput,
			toolId,
			toolName,
		})),
		modelText,
		processedTools[0].providerMetadata.turnBlocks,
	);

	return new AIMessage({ content });
}

/**
 * Builds the observation string from tool result data.
 */
function buildObservation(toolData: {
	data?: { ai_tool?: Array<Array<{ json?: unknown }>> };
	error?: { message?: string; name?: string };
}): string {
	const aiToolData = toolData?.data?.ai_tool?.[0]?.map((item) => item?.json);
	if (aiToolData && aiToolData.length > 0) {
		return JSON.stringify(aiToolData);
	}
	if (toolData?.error) {
		const errorInfo = {
			error: toolData.error.message ?? 'Unknown error',
			...(toolData.error.name && { errorType: toolData.error.name }),
		};
		return JSON.stringify(errorInfo);
	}
	return JSON.stringify('');
}

const SERIALIZED_AI_MESSAGE_ID = ['langchain_core', 'messages', 'AIMessage'];

/**
 * Checks for the shape that `JSON.stringify` gives a LangChain `AIMessage`.
 */
function isSerializedAIMessage(value: unknown): value is SerializedConstructor {
	if (!isRecord(value)) return false;
	const { lc, type, id, kwargs } = value;
	return (
		lc === 1 &&
		type === 'constructor' &&
		Array.isArray(id) &&
		id.length === SERIALIZED_AI_MESSAGE_ID.length &&
		SERIALIZED_AI_MESSAGE_ID.every((part, index) => id[index] === part) &&
		isRecord(kwargs)
	);
}

/**
 * Turns a JSON-serialized `AIMessage` back into a live instance.
 * Engine v2 stores the request metadata as JSON between rounds, so the messages
 * in `previousRequests` arrive as plain objects. Other entries pass through unchanged.
 */
function reviveAIMessage<T>(message: T): T | AIMessage {
	if (!isSerializedAIMessage(message)) return message;
	const revived = coerceMessageLikeToMessage(message);
	return AIMessage.isInstance(revived) ? revived : message;
}

/**
 * Rebuilds the agent steps from previous tool call responses.
 * This is used to continue agent execution after tool calls have been made.
 *
 * For parallel tool calls with Gemini thought signatures or an Anthropic thinking block, all
 * tool calls are grouped into a single AIMessage to match the original model response
 * structure. This is required because the signature is tied to the combined parallel call turn.
 *
 * This is a generalized version that can be used across different agent types
 * (Tools Agent, OpenAI Functions Agent, etc.).
 *
 * @param response - The engine response containing tool call results
 * @param itemIndex - The current item index being processed
 * @returns Array of tool call data representing the agent steps
 */
export function buildSteps(
	response: EngineResponse<RequestResponseMetadata> | undefined,
	itemIndex: number,
): ToolCallData[] {
	const steps: ToolCallData[] = [];

	if (!response) return steps;

	const responses = response.actionResponses ?? [];

	if (response.metadata?.previousRequests) {
		// previousRequests can contain steps from every item in a batch (see
		// executeBatch's batch merge), so only carry forward the ones that
		// belong to this item, or untagged steps persisted before upgrade.
		steps.push(
			...response.metadata.previousRequests
				.filter((step) => step.itemIndex === undefined || step.itemIndex === itemIndex)
				.map((step) => ({
					...step,
					action: {
						...step.action,
						...(Array.isArray(step.action.messageLog) && {
							messageLog: step.action.messageLog.map(reviveAIMessage),
						}),
					},
				})),
		);
	}

	// First pass: collect all valid tool responses for this batch
	const batchTools: ProcessedToolResponse[] = [];
	const seenToolIds = new Set<string>(
		steps.map((s) => s.action.toolCallId).filter((id): id is string => typeof id === 'string'),
	);
	for (const tool of responses) {
		if (tool.action?.metadata?.itemIndex !== itemIndex) continue;

		const toolInput = tool.action.input;
		if (!tool.data) continue;

		const toolId = tool.action.id;
		const hasRealToolId = Boolean(toolId) && toolId !== UNKNOWN_TOOL_CALL_ID;
		if (hasRealToolId) {
			if (seenToolIds.has(toolId)) continue;
			seenToolIds.add(toolId);
		}

		const providerMetadata = extractProviderMetadata(tool.action.metadata);
		const toolName = resolveToolName(tool);

		batchTools.push({
			tool,
			toolInput,
			toolId,
			toolName,
			nodeName: tool.action.nodeName,
			providerMetadata,
		});
	}

	// Check if this batch has Gemini thought signatures and multiple parallel tool calls.
	// If so, we must group them into a single AIMessage because:
	// 1. The thought_signature is cryptographically tied to the combined parallel call turn
	// 2. Splitting into separate model turns invalidates the signature
	// 3. Google's API requires matching function response parts per function call turn
	const sharedThoughtSignature = batchTools.find((bt) => bt.providerMetadata.thoughtSignature)
		?.providerMetadata.thoughtSignature;

	// The batch is one model turn, so all its calls carry the same text
	const modelTextValue = batchTools[0]?.tool.action.metadata?.modelText;
	const modelText =
		typeof modelTextValue === 'string' && modelTextValue ? modelTextValue : undefined;

	// Anthropic binds the thinking signature to the whole turn. Parallel tool calls that
	// share one thinking block must be replayed as a single assistant message.
	let sharedAIMessage: AIMessage | undefined;
	if (sharedThoughtSignature && batchTools.length > 1) {
		sharedAIMessage = buildSharedGeminiAIMessage(batchTools, sharedThoughtSignature, modelText);
	} else {
		const sharedAnthropicThinking = getSharedAnthropicThinking(batchTools);
		if (sharedAnthropicThinking) {
			sharedAIMessage = buildSharedAnthropicAIMessage(
				batchTools,
				sharedAnthropicThinking,
				modelText,
			);
		}
	}

	// Second pass: build steps
	for (let i = 0; i < batchTools.length; i++) {
		const { tool, toolInput, toolId, toolName, nodeName, providerMetadata } = batchTools[i];

		const observation = buildObservation(tool.data);

		// Exclude metadata fields (id, log, type) from the tool input forwarded to the result
		const { id, log, type, ...toolInputForResult } = toolInput;

		// Parallel Gemini or Anthropic tool calls: first step gets the shared AIMessage,
		// subsequent steps get empty messageLog. LangChain's formatToToolMessages
		// will produce: [SharedAIMessage, ToolMsg_1, ToolMsg_2, ...]
		const messageLog = sharedAIMessage
			? i === 0
				? [sharedAIMessage]
				: []
			: [
					buildIndividualAIMessage(
						toolId,
						toolName,
						toolInput,
						providerMetadata,
						// Calls replayed one message each keep the text on the first message only
						i === 0 ? modelText : undefined,
					),
				];

		const logFallback = messageLog[0]?.content?.length
			? messageLog[0]?.content
			: `Calling ${nodeName}`;
		steps.push({
			action: {
				tool: toolName,
				toolInput: toolInputForResult,
				log: toolInput.log || logFallback,
				messageLog,
				toolCallId: toolId,
				type: toolInput.type || 'tool_call',
				// Approved HITL calls are replaced by the gated tool run, so only denials still carry hitl metadata
				...(tool.action.metadata?.hitl && { hitlDenied: true }),
				...(tool.data.error && { errored: true }),
			},
			observation,
			itemIndex,
		});
	}

	return steps;
}
