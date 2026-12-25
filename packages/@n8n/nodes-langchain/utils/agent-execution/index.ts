/**
 * Agent Execution Utilities
 *
 * This module contains generalized utilities for agent execution that can be
 * reused across different agent types (Tools Agent, OpenAI Functions Agent, etc.).
 *
 * These utilities support engine-based tool execution, where tool calls are
 * delegated to the n8n workflow engine instead of being executed inline.
 */

export { createEngineRequests } from './createEngineRequests';
export { executeEngineAction } from './executeEngineAction';
export { buildResponseMetadata } from './buildResponseMetadata';
export { buildSteps } from './buildSteps';
export { processEventStream } from './processEventStream';
export {
	loadMemory,
	saveToMemory,
	buildToolContext,
	convertToolMessagesToText,
} from './memoryManagement';
export { processHitlResponses, type HitlProcessingResult } from './processHitlResponses';
export { serializeIntermediateSteps } from './serializeIntermediateSteps';
export type {
	ToolCallRequest,
	ToolCallData,
	AgentResult,
	RequestResponseMetadata,
	ToolMetadata,
	ThinkingMetadata,
	GoogleThinkingMetadata,
	AnthropicThinkingMetadata,
	HitlMetadata,
} from './types';
export { INTERNAL_TOOL_ARG_STASH_KEY, UNKNOWN_TOOL_CALL_ID } from './types';
