import type { JSONSchema7 } from 'json-schema';
import type { ZodType } from 'zod/v3';
import type { z as z4 } from 'zod';

import type { AgentExecutionCounter } from './agent';
import type { GuardrailNotice } from './guardrail';
import type { McpToolAnnotations } from './mcp';
import type { AgentMessage } from './message';
import type { ApprovalResumePayload } from '../../sdk/tool';
import type { AgentEventData } from '../runtime/event';
import type { BuiltTelemetry } from '../telemetry';
import type { JSONObject, JSONValue } from '../utils/json';

/** A zod 3 schema, or a zod 4 schema from a package that has moved to zod 4. */
export type AnyZodSchema = ZodType | z4.ZodType;

export interface ToolApprovalContext {
	readonly approvedKeys: ReadonlySet<string>;
	/** Prepare display arguments before checkpointing. Keep execution arguments unchanged. */
	getDisplayArgs?(toolName: string, input: unknown): unknown;
	/** Record a human decision. Persist a session grant before this resolves. */
	onDecision(grantKey: string, decision: ApprovalResumePayload): Promise<void>;
}

export interface ToolSuspendOptions {
	/** Schema for data accepted when resuming this specific suspension. */
	resumeSchema?: AnyZodSchema | JSONSchema7;
	/** Private serializable state restored only to the tool on resume or cancellation. */
	continuation?: JSONValue;
}

export interface ToolExecutionContext {
	/** Agent run ID for the current execution. */
	runId?: string;
	/**
	 * Current persisted thread scope when the run is backed by memory.
	 * The runtime owns these IDs so tools can read/update data tied to the
	 * current agent thread without asking the model for thread identifiers.
	 * Integration tools use it for message context and the latest response target.
	 */
	persistence?: {
		threadId: string;
		resourceId: string;
		hostMetadata?: JSONObject;
	};
	/** Internal runtime event bridge for platform-managed tools. */
	emitEvent?: (event: AgentEventData) => void;
	/**
	 * The current run's abort signal. Long-running tools (e.g. ones that spawn a
	 * child agent) should forward it so cancelling the parent run also cancels
	 * the work they started.
	 */
	abortSignal?: AbortSignal;
	/** Aggregate execution counter for usage telemetry inherited from the current agent run. */
	executionCounter?: AgentExecutionCounter;
	/** Allowances loaded by the host for this thread and run. */
	approvalContext?: ToolApprovalContext;
	/** The opaque host value of the current run (`RunOptions.hostContext`). */
	hostContext?: unknown;
	/** Internal runtime hook used to retain cleanup ownership if abort wins the suspend race. */
	onSuspend?: (payload: unknown, options?: ToolSuspendOptions) => void | Promise<void>;
	/**
	 * Checkpointed suspend payload for a resumed interruptible tool call,
	 * restored from persistence. Only set when the tool is being resumed.
	 */
	suspendPayload?: unknown;
	/** Private continuation restored from persistence for a resumed tool call. */
	continuation?: JSONValue;
	/** Resume schema restored from persistence for a resumed tool call. */
	resumeSchema?: ToolSuspendOptions['resumeSchema'];

	onGuardrailNotice?: (notice: GuardrailNotice) => void;
}

export interface ToolContext {
	/** AI SDK tool call ID for the current local tool execution. */
	toolCallId?: string;
	/** Exact model-facing name of the tool being executed. */
	toolName?: string;
	/** Agent run ID and persistence scope for the current execution. */
	runId?: string;
	/** Current persisted thread scope when the run is backed by memory. */
	persistence?: ToolExecutionContext['persistence'];
	/** Telemetry config from the parent agent. */
	parentTelemetry?: BuiltTelemetry;
	/** Internal runtime event bridge for platform-managed tools. */
	emitEvent?: ToolExecutionContext['emitEvent'];
	/** The current run's abort signal, for tools that start cancellable work. */
	abortSignal?: ToolExecutionContext['abortSignal'];
	/** Aggregate execution counter for usage telemetry inherited from the current agent run. */
	executionCounter?: ToolExecutionContext['executionCounter'];
	approvalContext?: ToolExecutionContext['approvalContext'];
	/** The opaque host value of the current run. Absent when the host passed none. */
	hostContext?: unknown;
	/** Short explanation supplied by the model for this approval request. */
	approvalDescription?: string;
	onGuardrailNotice?: (notice: GuardrailNotice) => void;
}

/** One tool call that a {@link ToolCallInterceptor} receives. */
export interface ToolCallInterception {
	/** The tool that runs. For a `call_tool` dispatch, this is the dispatched tool. */
	tool: BuiltTool;
	toolCallId: string;
	input: unknown;
	/** Aborts when the run stops. */
	abortSignal?: AbortSignal;
}

/**
 * Runs around every tool handler of a runtime, including MCP tools and the
 * tools of inline sub-agents. Call `run` to execute the tool. Throw to fail the
 * call without running it: the model receives the error as the tool result.
 * `run` refuses to start once the run is aborted.
 *
 * A tool's `onCancellation` cleanup is not intercepted: it releases what the
 * tool's own handler started, so it must run even when the call is guarded.
 */
export type ToolCallInterceptor = (
	call: ToolCallInterception,
	run: () => Promise<unknown>,
) => Promise<unknown>;

export interface InterruptibleToolContext<S = unknown, R = unknown> {
	/**
	 * Suspend execution and send a payload to the consumer.
	 * Must be used with `return await` — the branded return type signals
	 * the execution engine to halt. Code after `return await ctx.suspend()` is unreachable.
	 */
	suspend: (payload: S, options?: ToolSuspendOptions) => Promise<never>;
	/** Data from the consumer after resume. Undefined on first invocation or when cancelled. */
	resumeData: R | undefined;
	/** Set when the resume was a cancellation and the tool opted in via `.handleCancellation()`. */
	cancellation?: { message: string };
	/** AI SDK tool call ID for the current local tool execution. */
	toolCallId?: string;
	/** Exact model-facing name of the tool being executed. */
	toolName?: string;
	/** Agent run ID for the current execution. */
	runId?: string;
	/** Current persisted thread scope when the run is backed by memory. */
	persistence?: ToolExecutionContext['persistence'];
	/** Telemetry config from the parent agent. */
	parentTelemetry?: BuiltTelemetry;
	/** Internal runtime event bridge for platform-managed tools. */
	emitEvent?: ToolExecutionContext['emitEvent'];
	/** The current run's abort signal, for tools that start cancellable work. */
	abortSignal?: ToolExecutionContext['abortSignal'];
	/** Aggregate execution counter for usage telemetry inherited from the current agent run. */
	executionCounter?: ToolExecutionContext['executionCounter'];
	approvalContext?: ToolExecutionContext['approvalContext'];
	/** The opaque host value of the current run. Absent when the host passed none. */
	hostContext?: unknown;
	/** Short explanation supplied by the model for this approval request. */
	approvalDescription?: string;
	/** The payload this tool passed to `suspend()` when it suspended, restored from the checkpoint. Only set when the tool is being resumed. */
	suspendPayload?: S;
	/** Private continuation this tool passed to `suspend()`, restored from the checkpoint. */
	continuation?: JSONValue;
	/** Resume schema persisted for this suspension. */
	resumeSchema?: ToolSuspendOptions['resumeSchema'];
	onGuardrailNotice?: (notice: GuardrailNotice) => void;
}

export interface ToolCancellationContext extends ToolContext {
	/** User steering message that cancelled the suspended tool call. */
	cancellation: { message: string };
	/** Payload originally persisted when the tool suspended. */
	suspendPayload?: unknown;
	/** Private continuation originally persisted when the tool suspended. */
	continuation?: JSONValue;
	/** Resume schema persisted for the suspension being cancelled. */
	resumeSchema?: ToolSuspendOptions['resumeSchema'];
}

/** Turns the stored input of a call under a former tool name into the current tool's input. */
export type LegacyCallConverter = (formerName: string, input: JSONValue) => JSONValue;

export interface BuiltTool {
	readonly name: string;
	/**
	 * Former names of this tool. Persisted checkpoints and message history can
	 * still reference them, so the runtime resolves them to this tool. They are
	 * never exposed to the model.
	 */
	readonly legacyNames?: readonly string[];
	/**
	 * Former tool names that this tool owns only for some values of the call's
	 * `action` input, keyed by former name. Use it when one multi-action tool
	 * became one tool for each action, so each persisted call resumes in the
	 * tool that now owns its action. Never exposed to the model.
	 */
	readonly legacyActions?: Readonly<Record<string, readonly string[]>>;
	/**
	 * Former names and former actions resolve only for a suspended call that
	 * resumes, and `convert` turns its stored input into this tool's input. A
	 * new model call under a former name fails as an unknown tool.
	 */
	readonly legacyResumeOnly?: { readonly convert: LegacyCallConverter };
	readonly description: string;
	/**
	 * Behavioural directive paired with the tool, injected into the agent's
	 * system prompt under a `<built_in_rules>` block when the tool is added.
	 * Use for guidance the LLM needs to *decide whether to call* the tool —
	 * tool descriptions answer "what does this do?" but are weighted lower
	 * than system instructions for usage decisions.
	 */
	readonly systemInstruction?: string;
	readonly suspendSchema?: AnyZodSchema | JSONSchema7;
	readonly resumeSchema?: AnyZodSchema | JSONSchema7;
	readonly approval?: {
		readonly required: boolean;
		readonly conditional?: boolean;
	};
	/** When `true`, the handler is called on cancellation with `ctx.cancellation` set instead of being bypassed. */
	readonly handleCancellation?: boolean;
	/** Run cleanup before the runtime auto-cancels a suspended tool call. */
	readonly onCancellation?: (input: unknown, ctx: ToolCancellationContext) => Promise<void>;
	readonly toMessage?: (
		output: unknown,
	) => AgentMessage | undefined | Promise<AgentMessage | undefined>;
	/**
	 * Transform the handler output before sending it to the LLM as a tool result.
	 * The raw output is stored in history; only the transformed version goes to the model.
	 */
	readonly toModelOutput?: (output: unknown) => unknown;
	/** Derive host-only trace data from the handler output. The model never sees it. */
	readonly toTraceOutput?: (output: unknown) => unknown;
	/** Treat every model-facing result and error from this tool as external reference data. */
	readonly outputTrust?: 'untrusted';
	/**
	 * The handler uses the agent's workspace. The runtime starts preparing the
	 * workspace when the model begins to stream this tool's input, so a cold
	 * sandbox can start while the arguments generate.
	 */
	readonly requiresWorkspace?: true;
	/**
	 * Ends the run after this call's batch settles, without another model call,
	 * when it returns true for the output. For tools whose result is the last
	 * thing the turn should do, so the model cannot repeat them.
	 *
	 * After a resume, the calls that settled before the suspension are checked
	 * against the output stored in history. Keep the output small and do not
	 * combine this with `toModelOutput`, so both checks see the same value.
	 */
	readonly endsTurn?: (output: unknown) => boolean;
	readonly handler?: (
		input: unknown,
		ctx: ToolContext | InterruptibleToolContext,
	) => Promise<unknown>;
	/**
	 * Input schema — either a Zod schema (SDK-defined tools) or a raw JSON Schema object
	 * (MCP tools). Use `isZodSchema()` to distinguish between the two at runtime.
	 */
	readonly inputSchema?: AnyZodSchema | JSONSchema7;
	readonly outputSchema?: AnyZodSchema | JSONSchema7;
	/** True for tools sourced from an MCP server. */
	readonly mcpTool?: boolean;
	/** Name of the MCP server this tool belongs to. Set when mcpTool is true. */
	readonly mcpServerName?: string;
	/** Original, unprefixed tool name reported by the MCP server. */
	readonly mcpToolName?: string;
	/** Behavior hints reported by the MCP server for this tool. */
	readonly mcpAnnotations?: McpToolAnnotations;
	/**
	 * Provider-specific options forwarded to the AI SDK's `tool()` call.
	 * Keyed by provider name (e.g. `anthropic`, `openai`).
	 *
	 * Example: `{ anthropic: { eagerInputStreaming: true } }`
	 */
	readonly providerOptions?: Record<string, JSONObject>;
	/**
	 * Arbitrary platform-specific metadata attached to the tool.
	 */
	readonly metadata?: Record<string, unknown>;
	/**
	 * Whether the tool has source code that can be introspected.
	 * When `false`, the tool is treated as a platform-managed marker (e.g. an
	 * externally-resolved tool) and its source is not introspected.
	 * Defaults to `true` when absent.
	 */
	readonly editable?: boolean;
	/**
	 * Marks a tool that runs other tools, such as the tool catalog's `call_tool`.
	 * The runtime asks it which tool owns each call, so approval, suspension,
	 * output trust, and result transforms are the owning tool's own.
	 */
	readonly dispatch?: ToolDispatch;
}

export interface ToolDispatch {
	/**
	 * The tool that handles this call and the input to give it, or `undefined`
	 * to run the dispatcher itself (for example, to report an unknown tool).
	 */
	resolve(input: unknown): { tool: BuiltTool; input: unknown } | undefined;
	/**
	 * The dispatcher input for a model call to `toolName` made directly, or
	 * `undefined` when this dispatcher does not own that tool.
	 */
	wrap(toolName: string, input: unknown): Record<string, unknown> | undefined;
}

/**
 * A provider-defined tool (e.g. Anthropic web search, OpenAI code interpreter).
 *
 * `name` follows the AI SDK format `<provider-name>.<tool-name>`,
 * e.g. `'anthropic.web_search_20250305'` or `'openai.image_generation'`.
 * It is used as both the unique identifier and the key in the tools record
 * passed to `generateText` / `streamText`.
 */
export interface BuiltProviderTool {
	readonly name: `${string}.${string}`;
	readonly args: Record<string, unknown>;
	inputSchema?: ZodType;
}
