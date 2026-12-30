import type { ProviderOptions } from '@ai-sdk/provider-utils';
import type {
	LanguageModel,
	LanguageModelCallOptions,
	ModelMessage,
	Output,
	SystemModelMessage,
	TelemetryOptions,
	ToolCallRepairFunction,
	ToolSet,
} from 'ai';

import type { FinishReason, SerializableAgentState, TokenUsage } from '../index';
import type { GuardrailStop } from '../sdk/guardrail';
import type { ExecutionOptions, RunOptions } from '../sdk/agent';
import type { AgentDbMessage, AgentMessage } from '../sdk/message';
import type { AgentMessageList } from '../../runtime/model/message-list';
import type { ToolCallBatchResult, ToolCallInput, ToolCallSuspension } from './tool-execution';

type RunCallOptions = (RunOptions & ExecutionOptions) | undefined;

/**
 * Recognized ways a model turn can fail while the provider still returns
 * "successfully" (no thrown SDK error). Extend this as new failure modes are
 * recognized so consumers switch on `type` instead of probing separate fields.
 * - `prompt_blocked`: the provider rejected the prompt (e.g. a safety block).
 * - `no_output`: the model returned nothing with a non-stop finish reason.
 */
export type ModelTurnErrorType = 'prompt_blocked' | 'no_output';

/** A recognized model-turn failure: a `type` to branch on and a user-facing `message`. */
export interface ModelTurnError {
	type: ModelTurnErrorType;
	message: string;
}

/** Normalized result of a single LLM turn, independent of generate vs stream. */
export interface ModelTurnResult {
	/** Raw AI SDK finish reason (used to detect the `tool-calls` continuation). */
	aiFinishReason: string;
	finishReason: FinishReason;
	/** Normalized usage, including any cache-token details available from the provider. */
	usage: TokenUsage | undefined;
	newMessages: AgentMessage[];
	toolCalls: ToolCallInput[];
	/** Resolved structured output, only when an output spec is set and the turn finished. */
	structuredOutput: unknown;
	/**
	 * Set when the turn failed in a recognized way despite the provider returning
	 * without a thrown error (e.g. a prompt safety block, or empty output). The
	 * loop surfaces this instead of ending the run silently. Check this single
	 * field rather than probing per-failure-mode properties.
	 */
	errorReason?: ModelTurnError;
}

/** Per-iteration inputs for the LLM call, assembled by the shared loop. */
export interface ModelCallContext {
	model: LanguageModel;
	system: SystemModelMessage | SystemModelMessage[];
	messages: ModelMessage[];
	abortSignal: AbortSignal;
	hasTools: boolean;
	aiTools: ToolSet;
	reasoning?: LanguageModelCallOptions['reasoning'];
	providerOptions?: ProviderOptions;
	outputSpec?: ReturnType<typeof Output.object>;
	maxOutputTokens?: number;
	/** The limit set on the agent, for the error when the model reaches it. */
	outputLimit?: number;
	onInputRejected?: (error: unknown) => Promise<void>;
	/** Called when the model begins to stream a tool call's input. Must not throw. */
	onToolInputStart?: (toolName: string) => void;
	aiSdkOptions: {
		telemetry?: TelemetryOptions;
		toolChoice?: 'none';
		repairToolCall?: ToolCallRepairFunction<NoInfer<ToolSet>>;
	};
}

/** Data needed to emit a terminal suspension result. */
export interface SuspendEmission {
	finishReason?: 'paused';
	suspendRunId: string;
	list: AgentMessageList;
	usage: TokenUsage | undefined;
	suspensions: ToolCallSuspension[];
}

/** Data needed to emit a terminal completion result. */
export interface CompleteEmission {
	list: AgentMessageList;
	options: RunCallOptions;
	finishReason: FinishReason;
	usage: TokenUsage | undefined;
	structuredOutput: unknown;
	guardrail?: GuardrailStop;
}

/**
 * Runtime services the sinks call into for shared terminal concerns (cost,
 * memory persistence, title generation, telemetry flush, state). Implemented by
 * `AgentRuntime` and passed to each sink.
 */
export interface RunServices {
	readonly runId: string;
	readonly modelId: string;
	applyCost(usage: TokenUsage | undefined): TokenUsage | undefined;
	saveToMemory(list: AgentMessageList, options: RunCallOptions): Promise<void>;
	flushTelemetry(options: RunCallOptions): Promise<void>;
	cleanupRun(): Promise<void>;
	updateState(patch: Partial<SerializableAgentState>): void;
	emitAgentEnd(messages: AgentMessage[]): void;
	getState(): SerializableAgentState;
}

/**
 * Strategy that adapts the shared agentic loop to a concrete output channel:
 * `GenerateSink` accumulates a `GenerateResult`; `StreamSink` writes
 * `StreamChunk`s through the stream writer guard.
 */
export interface RunOutputSink<TResult> {
	/** Wait until the host has recorded preceding output before it commits input. */
	inputBoundary?(signal: AbortSignal): Promise<void>;
	emitInput?(message: AgentDbMessage): Promise<void>;
	/** Emit runtime-generated context without treating it as user input. */
	emitMessage?(message: AgentMessage): Promise<void>;
	/** Run one LLM turn. Streaming implementations also emit text/tool chunks here. */
	callModel(ctx: ModelCallContext): Promise<ModelTurnResult>;
	/**
	 * Report the run's cumulative token usage after each turn. Streaming
	 * implementations keep it so an aborted run can still emit a terminal
	 * finish chunk carrying the tokens consumed before the stop.
	 */
	reportUsage(usage: TokenUsage | undefined): void | Promise<void>;
	/**
	 * Signal that the just-returned turn's messages have been folded into the list.
	 * Streaming implementations drop the retained streamed text here so a later abort
	 * can't duplicate a turn that is already in the list — while a stop landing before
	 * this call still recovers the turn from the retained text.
	 */
	onTurnFolded?(): void;
	/** Emit the lifecycle of a model input or output content check. */
	emitModelCheck?(stage: 'input' | 'output', status: 'start' | 'end'): Promise<void>;
	/** Emit the results/errors of a completed tool-call batch. */
	emitToolBatch(batch: ToolCallBatchResult): Promise<void>;
	/** Produce the terminal result when the run suspends for HITL / suspend-resume. */
	finishSuspended(emission: SuspendEmission): Promise<TResult>;
	/** Produce the terminal result when the run completes normally. */
	finishComplete(emission: CompleteEmission): Promise<TResult>;
	/**
	 * Tell a streaming sink to hold the next turn's text output instead of
	 * writing it through, so an after-model guardrail can block or redact it
	 * before the user sees it. A non-streaming sink has nothing to hold, so the
	 * method is optional.
	 */
	setModelOutputBuffering?(enabled: boolean): void;
	/**
	 * Release the buffered model output after the after-model check decided.
	 * `allow` flushes the held text; `block` drops it; `redact` replaces it with
	 * the redacted value. No-op on a sink that is not buffering.
	 */
	releaseBufferedModelOutput?(
		outcome: { action: 'allow' } | { action: 'block' } | { action: 'redact'; value: unknown },
	): Promise<void>;
}
