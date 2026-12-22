import type { ProviderOptions } from '@ai-sdk/provider-utils';
import type { ModelUsageCredential } from '@n8n/ai-utilities/model-usage';
import type {
	GenerateTextStepEndEvent,
	GenerateTextStepStartEvent,
	LanguageModel,
	smoothStream,
} from 'ai';
import type { JsonSchema7Type } from 'zod-to-json-schema';

import type { AgentDbMessage, AgentMessage, ContentMetadata } from './message';
import type { ToolApprovalContext } from './tool';
import type { ProviderId, ProviderCredentials } from '../../runtime/model/provider-credentials';
import type {
	AgentEvent,
	AgentEventHandler,
	SubAgentChunkPayload,
	SubAgentCompletedPayload,
	SubAgentStartedPayload,
	ToolApprovalEventPayload,
} from '../runtime/event';
import type { SerializedMessageList } from '../runtime/message-list';
import type { BuiltTelemetry } from '../telemetry';
import type { JSONObject, JSONValue } from '../utils/json';
import type { GuardrailsOptions, GuardrailStop } from './guardrail';
export type SmoothStreamOptions = NonNullable<Parameters<typeof smoothStream>[0]>;

export const FINISH_REASONS = [
	'stop',
	'max-iterations',
	'guardrail',
	'length',
	'content-filter',
	'tool-calls',
	'error',
	'other',
	'paused',
	'cancelled',
] as const;

export type FinishReason = (typeof FINISH_REASONS)[number];

export function isFinishReason(value: unknown): value is FinishReason {
	return typeof value === 'string' && FINISH_REASONS.some((reason) => reason === value);
}

export type TokenUsage<T extends Record<string, unknown> = Record<string, unknown>> = {
	promptTokens: number;
	completionTokens: number;
	totalTokens: number;
	/** Estimated cost in USD, computed from models.dev pricing. */
	cost?: number;
	inputTokenDetails?: {
		/** Uncached input tokens (billed at the full input rate). */
		noCache?: number;
		cacheRead?: number;
		cacheWrite?: number;
	};
	outputTokenDetails?: {
		reasoning?: number;
	};
	/**
	 * The same usage split by the prompt size of each model call. Some providers
	 * charge more for a call with a long prompt, so a sum over many calls is not
	 * enough to price it. Present only when every summed call is in the split.
	 */
	byPromptSize?: PromptSizeUsage[];
	additionalMetadata?: T;
};

/** Token counts of the model calls whose prompt size falls in one bucket. */
export type PromptSizeUsage = {
	/** Lower bound of the bucket: every call had a prompt of more than this many tokens. */
	promptTokensOver: number;
	/** Largest prompt among the calls, in tokens, cache reads and writes included. */
	maxPromptTokens: number;
	usage: Omit<TokenUsage, 'byPromptSize' | 'cost' | 'additionalMetadata'>;
};

/**
 * Typed model config for known providers — gives IDE autocompletion for
 * provider-specific credential fields based on the model id prefix.
 */
export type TypedModelConfig = {
	[P in ProviderId]: { id: `${P}/${string}` } & ProviderCredentials<P>;
}[ProviderId];

type ModelFetchOptions = {
	/** Host-supplied wrapper for this model's outbound requests. */
	wrapFetch?: (baseFetch: typeof fetch) => typeof fetch;
	/** The credential that pays for this model's calls, for model usage records. */
	modelUsageCredential?: ModelUsageCredential;
};

export type ModelConfig =
	| string
	| ((TypedModelConfig | { id: string; [k: string]: unknown }) & ModelFetchOptions)
	// eslint-disable-next-line @typescript-eslint/no-redundant-type-constituents -- LanguageModel is semantically distinct from string
	| LanguageModel;

export interface AgentResult {
	id?: string;
	finishReason?: FinishReason;
	usage?: TokenUsage;
	/**
	 * The generated message
	 */
	messages: AgentMessage[];
	/**
	 * Metadata about the response from the provider
	 */
	providerMetadata?: Record<string, unknown>;
	rawResponse?: unknown;
	/** Parsed structured output when structuredOutput schema is set. */
	output?: unknown;
}

export type StreamChunk = ContentMetadata &
	(
		| { type: 'input-boundary'; acknowledge: () => void }
		| { type: 'input'; message: AgentDbMessage }
		| { type: 'start-step' }
		| { type: 'finish-step' }
		| { type: 'model-input-check-start' }
		| { type: 'model-input-check-end' }
		| { type: 'model-output-check-start' }
		| { type: 'model-output-check-end' }
		| { type: 'usage'; usage: TokenUsage; model: string }
		| { type: 'text-start'; id: string }
		| { type: 'text-delta'; id: string; delta: string }
		| { type: 'text-end'; id: string }
		| { type: 'reasoning-start'; id: string }
		| { type: 'reasoning-delta'; id: string; delta: string }
		| { type: 'reasoning-end'; id: string }
		| { type: 'tool-input-start'; toolCallId: string; toolName: string }
		| { type: 'tool-input-delta'; toolCallId: string; delta: string }
		| { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
		| {
				/**
				 * Emitted just before a tool handler starts executing. Bridged from
				 * the runtime event bus (not part of the AI SDK stream). Pairs
				 * with the subsequent `tool-result` to let consumers show a
				 * mid-flight indicator between "LLM picked a tool" and "result arrived".
				 */
				type: 'tool-execution-start';
				toolCallId: string;
				toolName: string;
				/** Epoch ms when the handler started, measured on the runtime. */
				startTime: number;
		  }
		| {
				/**
				 * Emitted as soon as an individual tool handler settles, bridged from
				 * the runtime event bus. Lets consumers flip a concurrent tool call to
				 * its terminal state immediately, instead of waiting for the batched
				 * `tool-result` chunks emitted only after the whole batch settles.
				 */
				type: 'tool-execution-end';
				toolCallId: string;
				toolName: string;
				isError: boolean;
				/** Epoch ms when the handler settled, measured on the runtime. */
				endTime: number;
		  }
		| {
				type: 'tool-result';
				toolCallId: string;
				toolName: string;
				output: unknown;
				isError?: boolean;
				canceled?: boolean;
				/** Configured name of the MCP server the tool belongs to; absent for non-MCP tools. */
				mcpServerName?: string;
				/** Host-only trace data from the tool's `toTraceOutput`. The model never sees it. */
				traceOutput?: unknown;
		  }
		| {
				type: 'tool-call-suspended';
				runId: string;
				toolCallId: string;
				toolName: string;
				input?: unknown;
				suspendPayload?: unknown;
				/** JSON Schema describing the shape of data to send when resuming. */
				resumeSchema?: JsonSchema7Type;
		  }
		// `message` is reserved for sub-agent / app-defined `CustomAgentMessage`
		| { type: 'message'; message: AgentMessage }
		| ({ type: 'subagent-started' } & SubAgentStartedPayload)
		| ({ type: 'tool-approval' } & ToolApprovalEventPayload)
		| ({ type: 'subagent-completed' } & SubAgentCompletedPayload)
		| ({ type: 'subagent-chunk' } & SubAgentChunkPayload)
		| {
				type: 'finish';
				finishReason: FinishReason;
				usage?: TokenUsage;
				model?: string;
				structuredOutput?: unknown;
				guardrail?: GuardrailStop;
		  }
		| { type: 'error'; error: unknown }
		| {
				/**
				 * Non-fatal warning emitted during a run. The run continues — this
				 * chunk only signals an MCP server that failed to connect so its tools were skipped.
				 */
				type: 'warning';
				message: string;
				code?: string;
				source?: 'mcp';
				server?: string;
		  }
	);

export interface RunOptions {
	persistence?: AgentPersistenceOptions;
}

export interface AgentExecutionCounter {
	incrementMessageCount(): void;
	incrementToolCallCount(): void;
	incrementTokenCount(tokenCount: number): void;
}

/**
 * Kind of background model call whose cost is added to the session total
 * outside the main agent loop. Title generation, observation-log
 * observer/reflector, and episodic-memory model calls all bill here.
 */
export type SideCallTask = 'title' | 'observer' | 'reflector' | 'episodic';

/**
 * Reported after a side-call model turn completes, so the host can add the
 * estimated USD cost to the execution and thread totals, or bill the tokens.
 * The `reportId` is minted once per call so hosts can dedupe idempotently.
 */
export interface SideCallUsageReport {
	task: SideCallTask;
	/** Stable model id string (e.g. 'anthropic/claude-sonnet-5-5'). */
	model: string;
	usage: TokenUsage;
	/**
	 * Estimated cost in USD, computed from models.dev pricing. Absent when the
	 * catalog is unavailable or the model has no pricing.
	 */
	cost?: number;
	/** Stable per-LLM-call id, generated once at the call site for idempotent billing. */
	reportId: string;
}

/** A title that title generation stored on a thread. */
export interface ThreadTitleUpdate {
	threadId: string;
	title: string;
	emoji?: string;
}

export interface AgentInputBoundary {
	/** Current turn messages, ready for durable storage. */
	messages: AgentDbMessage[];
	lastCreatedAt: number;
	completing: boolean;
	/** False when the run cannot accept more input: max iterations reached, or a terminal stop such as a guardrail refusal. */
	canContinue: boolean;
}

export interface ExecutionOptions {
	/** Tool calls in thread history whose background work can still resume. */
	pendingBackgroundToolCallIds?: readonly string[];
	/** Allow tool calls. Defaults to true. Keep tool definitions for history replay when false. */
	toolsEnabled?: boolean;
	/**
	 * The text that title generation titles a new thread from. Set it when the
	 * run input carries host context next to the user's own words, so that the
	 * title describes what the user asked. An empty string generates no title on
	 * this turn. Defaults to the text of the first user message of the turn.
	 */
	titleText?: string;
	/** Request a cooperative pause before the next model step. */
	shouldPause?: () => Promise<boolean>;
	/** Commit additional input between model calls. Stream consumers must acknowledge input-boundary chunks. */
	onInputBoundary?: (boundary: AgentInputBoundary) => Promise<AgentDbMessage[]>;
	maxIterations?: number;
	abortSignal?: AbortSignal;
	providerOptions?: ProviderOptions;
	/**
	 * Cap on completion tokens for each model call (`max_tokens` /
	 * `maxOutputTokens`). When unset, provider/model defaults from
	 * `resolveDefaultMaxOutputTokens` apply.
	 */
	maxOutputTokens?: number;
	/** AI SDK `smoothStream` transform. Enabled by default; pass `false` to disable. */
	smoothStream?: SmoothStreamOptions | false;
	/**
	 * Request the provider's raw stream events so a run aborted mid-turn can still
	 * be billed for the tokens it consumed before the stop. Off by default — only
	 * hosts that bill stopped runs (e.g. Instance AI) need it; leaving it off avoids
	 * streaming raw provider events that nothing consumes.
	 */
	recoverUsageOnAbort?: boolean;
	/** Keep web citations in the streamed reply and report the public links to the host. */
	onWebSources?: (sources: Array<{ url: string; title?: string }>) => void;
	/**
	 * Max silence in milliseconds between model stream chunks (after the turn
	 * has streamed content) before the turn fails with a stall error. Healthy
	 * streaming responses emit chunks continuously, so prolonged chunk silence
	 * means a dead connection that the long AI network timeouts (raised to 1h
	 * for slow non-streaming calls) would otherwise keep open. 0 disables the
	 * stall watchdog entirely. Defaults to 90 seconds.
	 */
	modelStreamIdleTimeoutMs?: number;
	/**
	 * Max silence in milliseconds before the turn's first content chunk.
	 * Longer than the idle limit by design — large cache-miss prompts spend
	 * minutes in prompt processing before the provider sends anything — and a
	 * trip here is recovered by a silent retry instead of a user-facing error.
	 * Clamped to at least `modelStreamIdleTimeoutMs`. Defaults to 3 minutes.
	 */
	modelStreamFirstOutputTimeoutMs?: number;
	/** Inherited telemetry from a host runtime. */
	telemetry?: BuiltTelemetry;
	/** Inherited execution counter from the host runtime. Used for aggregate heartbeat telemetry. */
	executionCounter?: AgentExecutionCounter;
	/**
	 * Reported after a side-call model turn (title generation, observation-log
	 * observer/reflector, episodic-memory model calls) completes, so the host
	 * can add the estimated USD cost to the execution and thread totals. The
	 * runtime computes the cost via the model catalog; the host only adds it.
	 * A call without pricing is still reported, without `cost`.
	 * Best-effort: a host failure here must not break the run.
	 */
	onSideCallUsage?: (report: SideCallUsageReport) => void | Promise<void>;
	/**
	 * Called when title generation has stored a title on the thread. The title
	 * call runs beside the agent loop, so this can come before the run ends.
	 * Best-effort: a host failure here does not break the run.
	 */
	onThreadTitle?: (update: ThreadTitleUpdate) => void | Promise<void>;
	/** Thread allowances supplied for this execution. Not stored in checkpoints. */
	approvalContext?: ToolApprovalContext;
	/**
	 * Opaque value from the host for this run. The runtime passes it unchanged to
	 * tool handlers as `ToolContext.hostContext`. It is not stored in checkpoints.
	 */
	hostContext?: unknown;
	onStepStart?: (event: GenerateTextStepStartEvent) => void | Promise<void>;
	onStepEnd?: (event: GenerateTextStepEndEvent) => void | Promise<void>;
	/**
	 * Durable-log RFC (resilience phase), opt-in: persist a `running`-status
	 * checkpoint at every step boundary (after a tool batch settles, before the
	 * next model call) so a crash loses only the in-flight step. Requires a
	 * persistence-backed CheckpointStore; recover via `crashResume()`.
	 */
	stepCheckpoints?: boolean;
	guardrails?: GuardrailsOptions;
	/**
	 * Map a model-call failure to a guardrail stop (e.g. a gateway `402`
	 * depleted-credits rejection). The run then ends with `finishReason
	 * 'guardrail'` and the returned code, instead of `finishReason 'error'`.
	 * Return `undefined` to keep the default error finish.
	 */
	classifyModelError?: (error: unknown) => GuardrailStop | undefined;
}

export interface PersistedExecutionOptions {
	maxIterations?: number;
	/** The `titleText` of the run, so that a resumed run titles the same text. */
	titleText?: string;
}

export interface NativeToolDeferralConfig {
	/** Local tools that stay available without provider tool search. */
	eagerToolNames: readonly string[];
}

/**
 * How the runtime exposes tools added with `.deferredTool()`.
 *
 * - `provider` (default): the provider's own tool search (Anthropic, OpenAI).
 *   When the model or endpoint does not support it, the runtime uses `tool-catalog`.
 * - `tool-catalog`: the prompt lists deferred tool names by tool group. The model
 *   reads schemas with `find_tools` and runs a tool with `call_tool`. The tool
 *   list never changes, so the prompt cache stays valid.
 */
export type ToolDeferralMode = 'provider' | 'tool-catalog';

export interface ToolDeferralConfig {
	mode: ToolDeferralMode;
}

export interface AnthropicPromptCachingConfig {
	/**
	 * Cache breakpoint residency. Default `'1h'`: agent workloads pause (HITL,
	 * tool loops, eval waves) and a 1h breakpoint fails cheaper than 5m under
	 * that pattern. Use `'5m'` for continuously warm chat loops to avoid the
	 * 2x write premium.
	 */
	ttl?: '5m' | '1h';
}

export interface OpenAIPromptCachingConfig {
	/**
	 * Routing hint combined with OpenAI's prefix hash to improve cache-hit
	 * stickiness. Auto-generated at agent-version granularity when omitted
	 * (agent name + model id + a hash of the base instructions). Set
	 * explicitly for per-tenant routing.
	 */
	promptCacheKey?: string;
	/**
	 * Retention policy. Default `'24h'` (free on gpt-4.1/5/5.1; the only supported value on gpt-5.5 and 5.6).
	 * GPT-6 and later do not accept it: n8n never sends it for them, even when it is set here.
	 */
	promptCacheRetention?: 'in_memory' | '24h';
}

/**
 * Opt-in prompt caching config set via `Agent.promptCaching()`. Generates
 * provider-specific `providerOptions` (Anthropic cache breakpoints, OpenAI
 * cache key + retention) on top of the model's provider. Caller-supplied
 * `providerOptions` always take precedence on conflicts.
 */
export interface PromptCachingConfig {
	/** Master switch. Defaults to `true` when this config is set. */
	enabled?: boolean;
	/** Claude cache settings, including OpenRouter and Vertex. Set `false` to disable. */
	anthropic?: false | AnthropicPromptCachingConfig;
	/** OpenAI-specific config, or `false` to disable for OpenAI models. */
	openai?: false | OpenAIPromptCachingConfig;
}

export interface ToolResultEntry {
	tool: string;
	/** Real tool name when executed through a dispatcher such as `call_tool`. */
	dispatchedTool?: string;
	input: unknown;
	output: unknown;
	transformed?: boolean;
	canceled?: boolean;
	error?: string;
}

export interface GenerateResult {
	/** Unique identifier for this run. Useful for HITL resume and correlation/logging. */
	runId: string;
	messages: AgentMessage[];
	structuredOutput?: unknown;
	usage?: TokenUsage;
	/** The model ID used for this generation (e.g. 'anthropic/claude-haiku-4-5'). */
	model?: string;
	finishReason?: FinishReason;
	guardrail?: GuardrailStop;
	providerMetadata?: Record<string, unknown>;
	/** Tool calls made during the run (with merged results when available). */
	toolCalls?: ToolResultEntry[];
	/**
	 * Present when the run suspended awaiting tool resume (HITL).
	 * Call `agent.resume('generate', data, { runId, toolCallId })` to resume.
	 */
	pendingSuspend?: Array<{
		runId: string;
		toolCallId: string;
		toolName: string;
		input: unknown;
		suspendPayload: unknown;
		/** JSON Schema describing the shape of data to send when resuming. */
		resumeSchema?: JsonSchema7Type;
	}>;
	/**
	 * Present when the run ended due to an error (finishReason === 'error').
	 * generate() never throws — errors are surfaced here instead so
	 * callers can handle them without try/catch.
	 */
	error?: unknown;
	/** Return a snapshot of the agent state for this run. */
	getState(): SerializableAgentState;
}

export interface StreamResult {
	/** Unique identifier for this run. Available immediately before any chunks are emitted. */
	runId: string;
	/** The readable stream of chunks. */
	stream: ReadableStream<StreamChunk>;
	/**
	 * Return the current agent state for this run.
	 * May be called while streaming or after the stream closes.
	 */
	getState(): SerializableAgentState;
}

export interface ResumeOptions {
	runId: string;
	toolCallId: string;
	/** For a single suspended call. Refresh history after it settles, then give the model this instruction. */
	continuationInstruction?: string;
	/** Merge these host metadata keys after the resume claim succeeds. Requires persistence. */
	hostMetadata?: JSONObject;
	/** @internal Host lifecycle hook invoked after the checkpoint claim succeeds. */
	onResumeClaimed?: () => void | Promise<void>;
}

export interface BuiltAgent {
	readonly name: string;

	generate(
		input: AgentMessage[] | string,
		options?: RunOptions & ExecutionOptions,
	): Promise<GenerateResult>;
	stream(
		input: AgentMessage[] | string,
		options?: RunOptions & ExecutionOptions,
	): Promise<StreamResult>;

	on(event: AgentEvent, handler: AgentEventHandler): void;

	/** Cancel the currently running agent. Synchronous — sets an abort flag that the agentic loop checks asynchronously. */
	abort(): void;

	/**
	 * Close the agent and release all held resources.
	 *
	 * - Waits for any in-flight background tasks (title generation, observer
	 *   cycles) to settle via the runtime's `dispose()`.
	 * - Disconnects every MCP client that was attached via `.mcp()`.
	 *
	 * Safe to call multiple times. Should be called when the agent is no
	 * longer needed so MCP transports are not left open indefinitely.
	 */
	close(): Promise<void>;

	/** Resume a tool with custom resume data */
	resume(
		method: 'generate',
		data: unknown,
		options: ResumeOptions & ExecutionOptions,
	): Promise<GenerateResult>;
	resume(
		method: 'stream',
		data: unknown,
		options: ResumeOptions & ExecutionOptions,
	): Promise<StreamResult>;

	/** Resume a user pause without repeating completed tools. */
	resumePaused(
		options: Omit<ResumeOptions, 'toolCallId'> & ExecutionOptions,
	): Promise<StreamResult>;

	/** Approve a tool that uses requireApproval or needsApprovalFn */
	approve(method: 'generate', options: ResumeOptions & ExecutionOptions): Promise<GenerateResult>;
	approve(method: 'stream', options: ResumeOptions & ExecutionOptions): Promise<StreamResult>;

	/** Deny a tool that uses requireApproval or needsApprovalFn */
	deny(method: 'generate', options: ResumeOptions & ExecutionOptions): Promise<GenerateResult>;
	deny(method: 'stream', options: ResumeOptions & ExecutionOptions): Promise<StreamResult>;
}

// --- Checkpoint Storage ---

export type AgentRunState =
	| 'idle' // agent has not been started yet
	| 'running' // agent is running
	| 'success' // agent stopped successfully
	| 'failed' // agent stopped with an error
	| 'suspended' // agent is suspended by HITL, guardrail, or other control, can be resumed
	| 'waiting' // agent is waiting for a tool call to complete
	| 'cancelled'; // agent was cancelled by the user or engine

export interface AgentResumeData {
	resumeToolCall?: {
		toolCallId: string;
	};
	resumeData: unknown;
}

export type PendingToolCall = {
	toolCallId: string;
	toolName: string;
	input: JSONValue;
} & (
	| {
			suspended: true;
			suspendPayload: unknown;
			resumeSchema: JsonSchema7Type;
			continuation?: JSONValue;
			runId: string;
			/**
			 * If the input was schema-validated and then rewritten by a
			 * before-stage guardrail redaction.
			 */
			inputRedacted?: true;
	  }
	| {
			suspended: false;
	  }
);

export interface SerializableAgentState {
	persistence?: AgentPersistenceOptions;
	status: AgentRunState;
	messageList: SerializedMessageList;
	resumeData?: AgentResumeData;
	pendingToolCalls: Record<string, PendingToolCall>;
	finishReason?: FinishReason;
	usage?: TokenUsage;
	executionOptions?: PersistedExecutionOptions;
	/** Number of completed LLM iterations at suspension time. */
	iterationCount?: number;
}

export type AgentPersistenceOptions = {
	threadId: string;
	resourceId: string;
	hostMetadata?: JSONObject;
	/** Internal child runs must only be resumed through their suspended parent. */
	delegated?: true;
	/**
	 * The host application's own run id (distinct from the agent-SDK runId that
	 * keys checkpoints). Persisted with checkpoints so host-side recovery (e.g.
	 * Instance AI's interrupted-run sweep) can match a checkpoint to its run
	 * exactly instead of guessing by recency.
	 */
	hostRunId?: string;
	/**
	 * Set only when the host starts a fresh run only after every suspension in the
	 * thread has ended. The runtime then writes back the tool calls that it settles
	 * as abandoned when it loads history. A stored pending call stops the Observer.
	 */
	persistSettledSuspensions?: true;
};
