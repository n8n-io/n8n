/**
 * Pure utility functions used by AgentRuntime that require no class context.
 * These are extracted here to keep agent-runtime.ts focused on orchestration logic.
 */
import type { FinishReason as AiFinishReason } from 'ai';

import type { ModelTurnError } from '../../types/runtime/agent-loop';
import type { MaxOutputTokensConfig } from '../../types/runtime/agent-runtime';
import { stripInvisibleUnicode, wrapUntrustedData } from '../../sdk/untrusted-content';
import type { StreamChunk, TokenUsage, McpConnectionFailedEvent } from '../../types';
import type { AgentMessage, ContentToolCall } from '../../types/sdk/message';
import type { RawProviderError } from '../model/raw-error';
import { mergePromptSizeUsage, mergeTokenCounts } from './prompt-size-usage';

/**
 * Normalize caller input to `AgentMessage[]` for the runtime. String input becomes a
 * single user message.
 */
export function normalizeInput(input: AgentMessage[] | string): AgentMessage[] {
	if (typeof input === 'string') {
		return [{ role: 'user', content: [{ type: 'text', text: input }] }];
	}
	return input;
}

/** Stringify an error value for use in a rejected tool-call block. */
export function stringifyError(error: unknown): string {
	return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/**
 * Render per-server MCP connection failures into a short, model-facing note
 * the agent can use to tell the user a server was unavailable. Returns
 * `undefined` when there are no failures so the volatile system message is
 * omitted entirely. The note is system-message only — never persisted to
 * thread memory or shown in the UI.
 */
export function formatMcpConnectionNote(
	failures: readonly McpConnectionFailedEvent[],
): string | undefined {
	if (failures.length === 0) return undefined;
	const details = wrapUntrustedData(
		stripInvisibleUnicode(JSON.stringify(failures)),
		'mcp-connection-status',
	);
	return `<mcp-connection-status>
The following MCP server(s) could not be reached, so their tools are unavailable for this run:
${details}
If this affects the user's request, briefly let them know which server is unavailable.
</mcp-connection-status>`;
}

/**
 * The finish reason the loop acts on. Some OpenAI-compatible servers end a turn
 * that calls tools with `stop`, not `tool-calls`. The AI SDK step loop continues
 * on the calls themselves, so the runtime does too: a `stop` turn with calls for
 * the runtime to run counts as `tool-calls`. Provider-executed calls already ran
 * on the provider and do not count.
 */
export function resolveAiFinishReason(
	aiFinishReason: AiFinishReason,
	toolCalls: ReadonlyArray<{ providerExecuted?: boolean }>,
): AiFinishReason {
	if (aiFinishReason !== 'stop') return aiFinishReason;
	return toolCalls.some((toolCall) => toolCall.providerExecuted !== true)
		? 'tool-calls'
		: aiFinishReason;
}

/**
 * Finish reasons that indicate the provider rejected, filtered, or truncated
 * the request when they arrive with zero output. `tool-calls` always carries
 * calls; `error` surfaces through the SDK's thrown error instead.
 */
const EMPTY_RESPONSE_ERROR_FINISH_REASONS = new Set([
	'length',
	'other',
	'unknown',
	'interrupted',
	'content-filter',
]);

/**
 * Whether a turn carries output the user can see or the loop can act on.
 * Reasoning is neither: it is not visible output or an action for the loop.
 */
function hasActionableContent(messages: AgentMessage[]): boolean {
	return messages.some(
		(m) =>
			'content' in m &&
			Array.isArray(m.content) &&
			m.content.some(
				(c) =>
					(c.type === 'text' && c.text.trim().length > 0) ||
					c.type === 'tool-call' ||
					c.type === 'file',
			),
	);
}

function hasReasoningContent(messages: AgentMessage[]): boolean {
	return messages.some(
		(message) =>
			'content' in message &&
			Array.isArray(message.content) &&
			message.content.some(
				(content) => content.type === 'reasoning' || content.type === 'reasoning-file',
			),
	);
}

export function isReasoningOnlyStop(turn: {
	aiFinishReason: string;
	newMessages: AgentMessage[];
}): boolean {
	return (
		turn.aiFinishReason === 'stop' &&
		hasReasoningContent(turn.newMessages) &&
		!hasActionableContent(turn.newMessages)
	);
}

function outputLimitMessage(outputLimit: MaxOutputTokensConfig | undefined): string {
	if (!outputLimit) {
		return 'The model reached its output token limit before it returned an answer. Reduce the request scope or use another model.';
	}
	const reached = `The model reached the limit of ${outputLimit.limit} output tokens before it returned an answer.`;
	return outputLimit.envVarName
		? `${reached} Reduce the request scope, or raise the limit with the ${outputLimit.envVarName} environment variable.`
		: `${reached} Reduce the request scope or use another model.`;
}

/**
 * Classify a turn that produced no output as a recognized failure, or return
 * `undefined` when it doesn't look like a provider rejection. Some providers
 * fail this way rather than erroring, reporting the cause only on their raw
 * stream events — when a {@link RawProviderError} was captured there, its type
 * and reason are carried into the result; otherwise the failure is a generic
 * `no_output`.
 */
export function classifyModelTurnError(turn: {
	aiFinishReason: string;
	newMessages: AgentMessage[];
	providerError?: RawProviderError;
	outputLimit?: MaxOutputTokensConfig;
}): ModelTurnError | undefined {
	if (hasActionableContent(turn.newMessages)) return undefined;
	if (!EMPTY_RESPONSE_ERROR_FINISH_REASONS.has(turn.aiFinishReason)) return undefined;

	const guidance =
		'This can be a provider-side false positive — try rephrasing the message, clearing the chat history, or switching models.';
	if (turn.aiFinishReason === 'length') {
		return { type: 'no_output', message: outputLimitMessage(turn.outputLimit) };
	}
	if (turn.providerError) {
		return {
			type: turn.providerError.type,
			message: `The model provider blocked this request (${turn.providerError.reason}) and returned no output (finish reason: ${turn.aiFinishReason}). ${guidance}`,
		};
	}
	return {
		type: 'no_output',
		message: `The model returned no output (finish reason: ${turn.aiFinishReason}). The provider may have blocked or filtered the request. ${guidance}`,
	};
}

/**
 * True when a turn produced no usable output — no non-whitespace text, no tool
 * call, no file. Providers emit such a turn mid-task in more than one shape: a
 * bare `stop` (observed with Kimi via Together), or a stream that dies before
 * its terminal chunk, leaving the SDK to synthesize a finish from its defaults
 * (`other`, no usage) around a reasoning-only message. Callers retry these
 * broken or bare turns a bounded number of times. A normal reasoning-only
 * `stop` is a successful silent completion. `tool-calls` cannot be empty
 * because the calls are the turn's output.
 */
export function isEmptyModelTurn(turn: {
	aiFinishReason: string;
	newMessages: AgentMessage[];
	structuredOutput?: unknown;
	errorReason?: ModelTurnError;
}): boolean {
	if (turn.aiFinishReason === 'tool-calls') return false;
	if (turn.structuredOutput !== undefined) return false;
	if (isReasoningOnlyStop(turn)) return false;
	// An output-limit error cannot recover under the same conditions.
	if (turn.errorReason && (turn.aiFinishReason === 'stop' || turn.aiFinishReason === 'length')) {
		return false;
	}
	// A safety block is the provider's deterministic verdict on this prompt:
	// re-issuing it earns the same answer and discards the captured reason,
	// which is the only place the block is explained.
	if (turn.errorReason?.type === 'prompt_blocked') return false;
	return !hasActionableContent(turn.newMessages);
}

/** Extract all settled (resolved or rejected) tool-call blocks from a flat list of agent messages. */
export function extractSettledToolCalls(messages: AgentMessage[]): ContentToolCall[] {
	return messages
		.flatMap((m) => ('content' in m ? m.content : []))
		.filter((c): c is ContentToolCall => c.type === 'tool-call' && c.state !== 'pending');
}

/**
 * Return a ReadableStream that immediately yields an error chunk followed by
 * a finish chunk. Used when setup errors prevent the normal stream loop from
 * starting, so callers always receive a well-formed stream.
 */
export function makeErrorStream(error: unknown): ReadableStream<StreamChunk> {
	const { readable, writable } = new TransformStream<StreamChunk, StreamChunk>();
	const writer = writable.getWriter();
	writer.write({ type: 'error', error }).catch(() => {});
	writer.write({ type: 'finish', finishReason: 'error' }).catch(() => {});
	writer.close().catch(() => {});
	return readable;
}

/**
 * Accumulate token usage across two values, returning undefined if both are absent.
 * Keeps the prompt-size split only when both values carry one.
 */
export function mergeUsage(
	current: TokenUsage | undefined,
	next: TokenUsage | undefined,
): TokenUsage | undefined {
	if (!next) return current;
	if (!current) return next;
	const merged: TokenUsage = mergeTokenCounts(current, next);
	const byPromptSize = mergePromptSizeUsage(current.byPromptSize, next.byPromptSize);
	if (byPromptSize) merged.byPromptSize = byPromptSize;
	return merged;
}
