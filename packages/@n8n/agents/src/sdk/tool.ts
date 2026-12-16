import type { JSONSchema7 } from 'json-schema';
import { z } from 'zod/v3';
import { z as z4 } from 'zod';

import type {
	BuiltTool,
	InterruptibleToolContext,
	LegacyCallConverter,
	ToolContext,
} from '../types';
import { AgentEvent } from '../types/runtime/event';
import type { AgentMessage } from '../types/sdk/message';
import type { ToolDescriptor } from '../types/sdk/tool-descriptor';
import type { JSONObject } from '../types/utils/json';
import type { AnyZodSchema } from '../types/sdk/tool';
import { isZodSchema, zodToJsonSchema } from '../utils/zod';

export const APPROVAL_SUSPEND_SCHEMA = z.object({
	type: z.literal('approval'),
	toolName: z.string(),
	displayName: z.string().optional(),
	description: z.string().optional(),
	supportsSessionApproval: z.boolean().optional(),
	args: z.unknown(),
});

export type ApprovalSuspendPayload = z.infer<typeof APPROVAL_SUSPEND_SCHEMA>;

export const APPROVAL_RESUME_SCHEMA = z.object({
	approved: z.boolean(),
	scope: z.enum(['once', 'session']).optional(),
	/** Why the action was declined. The agent reads it, so it can explain the decline. */
	reason: z.string().optional(),
});

export type ApprovalResumePayload = z.infer<typeof APPROVAL_RESUME_SCHEMA>;

// zod 4 copies of the approval schemas, for tools whose own interrupt schemas are zod 4.
export const APPROVAL_SUSPEND_SCHEMA_V4 = z4.object({
	type: z4.literal('approval'),
	toolName: z4.string(),
	displayName: z4.string().optional(),
	description: z4.string().optional(),
	supportsSessionApproval: z4.boolean().optional(),
	args: z4.unknown().optional(),
});

const APPROVAL_RESUME_SCHEMA_V4 = z4.object({
	approved: z4.boolean(),
	scope: z4.enum(['once', 'session']).optional(),
	reason: z4.string().optional(),
});

function isZod4Schema(schema: unknown): schema is z4.ZodType {
	return typeof schema === 'object' && schema !== null && '_zod' in schema;
}

const APPROVAL_GATE_CONTINUATION_SCHEMA = z
	.object({
		__n8nApprovalGate: z.literal(true),
	})
	.strict();

const APPROVAL_GATE_CONTINUATION = {
	__n8nApprovalGate: true,
} satisfies z.infer<typeof APPROVAL_GATE_CONTINUATION_SCHEMA>;

type ZodOrJsonSchema = AnyZodSchema | JSONSchema7;

type InferZod<S> = S extends z.ZodType ? z.infer<S> : S extends z4.ZodType ? z4.infer<S> : never;

type OutputType<TOutput> = TOutput extends AnyZodSchema ? InferZod<TOutput> : unknown;

export interface ApprovalConfig {
	requireApproval?: boolean;
	/** Additional context shown in the approval request. */
	approvalNotice?: string;
	/** Set false when each call needs a separate decision. */
	allowSessionApproval?: boolean;
	needsApprovalFn?: (args: unknown) => Promise<boolean> | boolean;
}

function emitToolExecutionStart(
	tool: BuiltTool,
	input: unknown,
	ctx: InterruptibleToolContext,
): void {
	if (!ctx.toolCallId) return;
	ctx.emitEvent?.({
		type: AgentEvent.ToolExecutionStart,
		toolCallId: ctx.toolCallId,
		toolName: tool.name,
		args: input,
	});
}

export function getToolApprovalDisplayName(tool: BuiltTool): string | undefined {
	const metadata = tool.metadata;
	const displayName = metadata?.displayName ?? metadata?.workflowName;
	return typeof displayName === 'string' && displayName.length > 0 ? displayName : undefined;
}

function combineInterruptSchemas(
	approvalSchema: z.ZodType,
	approvalSchemaV4: z4.ZodType,
	innerSchema: BuiltTool['suspendSchema'],
): AnyZodSchema | JSONSchema7 {
	if (innerSchema === undefined) return approvalSchema;
	// A zod 3 union cannot hold a zod 4 schema, so a zod 4 tool schema gets a zod 4 union.
	if (isZod4Schema(innerSchema)) return z4.union([innerSchema, approvalSchemaV4]);
	if (isZodSchema(innerSchema)) return z.union([innerSchema, approvalSchema]);

	const approvalJsonSchema = zodToJsonSchema(approvalSchema);
	return approvalJsonSchema ? { anyOf: [approvalJsonSchema, innerSchema] } : innerSchema;
}

function isApprovalGateContinuation(value: unknown): boolean {
	return APPROVAL_GATE_CONTINUATION_SCHEMA.safeParse(value).success;
}

/**
 * Wrap a BuiltTool with an approval gate that suspends before execution and
 * waits for human confirmation. Used by Tool.build() (when .requireApproval()
 * or .needsApprovalFn() is set) and per-tool JSON config reconstruction.
 *
 * The wrapped tool has suspendSchema/resumeSchema set, making it an
 * interruptible tool that uses the existing suspend/resume mechanism.
 */

export function wrapToolForApproval(tool: BuiltTool, config: ApprovalConfig): BuiltTool {
	const originalHandler = tool.handler!;
	const originalOnCancellation = tool.onCancellation;
	const hasConditionalApproval = config.needsApprovalFn !== undefined;
	const onCancellation: BuiltTool['onCancellation'] =
		originalOnCancellation === undefined
			? undefined
			: async (input, ctx) => {
					if (isApprovalGateContinuation(ctx.continuation)) return;
					await originalOnCancellation(input, ctx);
				};

	return {
		...tool,
		onCancellation,
		approval: {
			required: config.requireApproval === true,
			...(hasConditionalApproval ? { conditional: true } : {}),
		},
		suspendSchema: combineInterruptSchemas(
			APPROVAL_SUSPEND_SCHEMA,
			APPROVAL_SUSPEND_SCHEMA_V4,
			tool.suspendSchema,
		),
		resumeSchema: combineInterruptSchemas(
			APPROVAL_RESUME_SCHEMA,
			APPROVAL_RESUME_SCHEMA_V4,
			tool.resumeSchema,
		),
		async handler(this: BuiltTool | undefined, input, ctx) {
			const currentTool = this ?? tool;
			// This handler is always called with InterruptibleToolContext because
			// wrapToolForApproval adds suspendSchema/resumeSchema.
			const interruptCtx = ctx as InterruptibleToolContext;
			const resumingInnerTool =
				tool.suspendSchema !== undefined &&
				interruptCtx.suspendPayload !== undefined &&
				!isApprovalGateContinuation(interruptCtx.continuation);
			if (resumingInnerTool) {
				return await originalHandler(input, interruptCtx);
			}
			const grantKey = JSON.stringify(['tool', currentTool.name]);
			const approvalContext = interruptCtx.approvalContext;
			if (interruptCtx.resumeData === undefined) {
				if (config.allowSessionApproval !== false && approvalContext?.approvedKeys.has(grantKey)) {
					if (config.requireApproval || hasConditionalApproval) {
						emitToolExecutionStart(currentTool, input, interruptCtx);
					}
					return await originalHandler(input, interruptCtx);
				}
				let needs = config.requireApproval ?? false;
				if (!needs && config.needsApprovalFn) {
					needs = await config.needsApprovalFn(input);
				}
				if (needs) {
					const displayName = getToolApprovalDisplayName(currentTool);
					const description = [interruptCtx.approvalDescription, config.approvalNotice]
						.filter(Boolean)
						.join('\n\n');
					return await interruptCtx.suspend(
						{
							type: 'approval',
							toolName: currentTool.name,
							...(description ? { description } : {}),
							...(approvalContext && config.allowSessionApproval !== false
								? { supportsSessionApproval: true }
								: {}),
							...(displayName ? { displayName } : {}),
							args: approvalContext?.getDisplayArgs
								? approvalContext.getDisplayArgs(currentTool.name, input)
								: input,
						},
						{
							resumeSchema: APPROVAL_RESUME_SCHEMA,
							continuation: APPROVAL_GATE_CONTINUATION,
						},
					);
				}
				if (hasConditionalApproval) {
					emitToolExecutionStart(currentTool, input, interruptCtx);
				}
				return await originalHandler(input, interruptCtx);
			}

			const decision = APPROVAL_RESUME_SCHEMA.parse(interruptCtx.resumeData);
			if (
				decision.scope === 'session' &&
				(!approvalContext || config.allowSessionApproval === false)
			) {
				throw new Error('Session approvals are not available for this tool.');
			}
			await approvalContext?.onDecision(grantKey, decision);
			interruptCtx.abortSignal?.throwIfAborted();
			if (!decision.approved) {
				const message = `Tool "${currentTool.name}" was not approved`;
				return {
					declined: true,
					message: decision.reason ? `${message}: ${decision.reason}` : message,
				};
			}
			if (tool.suspendSchema === undefined) {
				return await originalHandler(input, interruptCtx);
			}
			const initialInnerContext: InterruptibleToolContext = {
				...interruptCtx,
				suspend: async (payload, options) =>
					await interruptCtx.suspend(payload, {
						...options,
						continuation: options?.continuation,
						resumeSchema: options?.resumeSchema ?? tool.resumeSchema,
					}),
				resumeData: undefined,
				suspendPayload: undefined,
				continuation: undefined,
				resumeSchema: undefined,
			};
			return await originalHandler(input, initialInnerContext);
		},
	};
}

type HandlerContext<S, R> = S extends AnyZodSchema
	? R extends AnyZodSchema
		? InterruptibleToolContext<InferZod<S>, InferZod<R>>
		: ToolContext
	: ToolContext;

/**
 * Builder for creating type-safe tool definitions.
 *
 * Usage:
 * ```typescript
 * const tool = new Tool('search')
 *   .description('Search the web')
 *   .input(z.object({ query: z.string() }))
 *   .output(z.object({ result: z.string() }))
 *   .handler(async ({ query }) => ({ result: `found: ${query}` }))
 *   .build();
 * ```
 *
 * @template TInput - Zod schema type for the tool's input
 * @template TOutput - Zod schema type for the tool's output
 * @template TSuspend - Zod schema type for the suspend payload
 * @template TResume - Zod schema type for the resume payload
 */
export class Tool<
	TInput extends ZodOrJsonSchema = z.ZodTypeAny,
	TOutput extends ZodOrJsonSchema = z.ZodTypeAny,
	TSuspend extends ZodOrJsonSchema | undefined = undefined,
	TResume extends ZodOrJsonSchema | undefined = undefined,
> {
	private name: string;

	private desc?: string;

	private inputSchema?: TInput;

	private outputSchema?: TOutput;

	private suspendSchemaValue?: TSuspend;

	private resumeSchemaValue?: TResume;

	private handlerFn?: (
		input: OutputType<TInput>,
		ctx: HandlerContext<TSuspend, TResume>,
	) => Promise<OutputType<TOutput>>;

	private toMessageFn?: (output: OutputType<TOutput>) => AgentMessage;

	private toModelOutputFn?: (output: OutputType<TOutput>) => unknown;

	private toTraceOutputFn?: (output: OutputType<TOutput>) => unknown;

	private outputTrustValue?: BuiltTool['outputTrust'];

	private requiresWorkspaceValue?: true;

	private endsTurnFn?: (output: OutputType<TOutput>) => boolean;

	private providerOptionsValue?: Record<string, JSONObject>;

	private handleCancellationValue?: boolean;

	private requireApprovalValue?: boolean;

	private needsApprovalFnValue?: (args: unknown) => Promise<boolean> | boolean;

	private systemInstructionText?: string;

	private legacyNamesValue?: string[];

	private legacyActionsValue?: Record<string, string[]>;

	private legacyResumeOnlyValue?: { convert: LegacyCallConverter };

	constructor(name: string) {
		this.name = name;
	}

	/**
	 * Declare former names of this tool. Suspended calls and message history
	 * persisted under a former name still resolve to this tool.
	 */
	legacyNames(...names: string[]): this {
		this.legacyNamesValue = [...(this.legacyNamesValue ?? []), ...names];
		return this;
	}

	/**
	 * Declare that calls of a former tool resolve to this tool when their
	 * `action` input is one of `actions`. Use it when a multi-action tool became
	 * one tool for each action.
	 */
	legacyActions(legacyName: string, ...actions: string[]): this {
		const current = this.legacyActionsValue?.[legacyName] ?? [];
		this.legacyActionsValue = {
			...this.legacyActionsValue,
			[legacyName]: [...current, ...actions],
		};
		return this;
	}

	/**
	 * Keep the former names and former actions for resume only. A suspended
	 * call under a former name resumes here with `convert(formerName, input)`
	 * as its input. A new model call under a former name fails as an unknown tool.
	 */
	legacyForResumeOnly(convert: LegacyCallConverter): this {
		this.legacyResumeOnlyValue = { convert };
		return this;
	}

	/** Set the tool description. Required before building. */
	description(desc: string): this {
		this.desc = desc;
		return this;
	}

	/**
	 * Attach a behavioural directive to this tool. When the tool is registered
	 * with an agent, the runtime injects this text into the agent's system
	 * prompt under a `<built_in_rules>` block, where the LLM weighs it heavily
	 * for "should I call this tool?" decisions.
	 *
	 * Use sparingly — only for guidance the description alone doesn't reliably
	 * convey (e.g. "prefer this tool over plain text when X").
	 */
	systemInstruction(text: string): this {
		this.systemInstructionText = text;
		return this;
	}

	/** Set the input Zod schema. Required before building. */
	input<S extends ZodOrJsonSchema>(schema: S): Tool<S, TOutput, TSuspend, TResume> {
		const self = this as unknown as Tool<S, TOutput, TSuspend, TResume>;
		self.inputSchema = schema;
		return self;
	}

	/** Set the output Zod schema. Optional. */
	output<S extends ZodOrJsonSchema>(schema: S): Tool<TInput, S, TSuspend, TResume> {
		const self = this as unknown as Tool<TInput, S, TSuspend, TResume>;
		self.outputSchema = schema;
		return self;
	}

	/** Set the suspend payload schema. Must be paired with .resume(). */
	suspend<S extends ZodOrJsonSchema>(schema: S): Tool<TInput, TOutput, S, TResume> {
		const self = this as unknown as Tool<TInput, TOutput, S, TResume>;
		self.suspendSchemaValue = schema;
		return self;
	}

	/** Set the resume payload schema. Must be paired with .suspend(). */
	resume<R extends ZodOrJsonSchema>(schema: R): Tool<TInput, TOutput, TSuspend, R> {
		const self = this as unknown as Tool<TInput, TOutput, TSuspend, R>;
		self.resumeSchemaValue = schema;
		return self;
	}

	/**
	 * Set the handler function that executes when the tool is called.
	 * Required before building.
	 */
	handler(
		fn: (
			input: OutputType<TInput>,
			ctx: HandlerContext<TSuspend, TResume>,
		) => Promise<OutputType<TOutput>>,
	): this {
		this.handlerFn = fn;
		return this;
	}

	toMessage(toMessage: (output: OutputType<TOutput>) => AgentMessage): this {
		this.toMessageFn = toMessage;
		return this;
	}

	/**
	 * Transform the handler output before sending it to the LLM as a tool result.
	 * The raw output is stored in history; only the transformed version goes to the model.
	 *
	 * Useful for truncating large outputs, redacting sensitive data, or reformatting
	 * the result for better LLM comprehension.
	 */
	toModelOutput(fn: (output: OutputType<TOutput>) => unknown): this {
		this.toModelOutputFn = fn;
		return this;
	}

	/**
	 * Derive data for the host's execution trace from the handler output.
	 * The `tool-result` stream chunk carries it as `traceOutput`. The model never sees it.
	 */
	toTraceOutput(fn: (output: OutputType<TOutput>) => unknown): this {
		this.toTraceOutputFn = fn;
		return this;
	}

	/** End the run, without another model call, when `fn` returns true for an output. */
	endsTurnWhen(fn: (output: OutputType<TOutput>) => boolean): this {
		this.endsTurnFn = fn;
		return this;
	}

	/** Treat every model-facing result and error from this tool as external reference data. */
	untrustedOutput(): this {
		this.outputTrustValue = 'untrusted';
		return this;
	}

	/** Mark the handler as one that uses the agent's workspace, so the runtime prepares it early. */
	requiresWorkspace(): this {
		this.requiresWorkspaceValue = true;
		return this;
	}

	/**
	 * Opt in to handle cancellations in the tool handler (`ctx.cancellation`).
	 * By default, the runtime bypasses the handler and injects the steering message directly.
	 */
	handleCancellation(): this {
		this.handleCancellationValue = true;
		return this;
	}

	/** Require human approval before this tool executes. Mutually exclusive with .suspend()/.resume(). */
	requireApproval(): this {
		this.requireApprovalValue = true;
		return this;
	}

	/** Conditionally require approval based on the tool's input. Mutually exclusive with .suspend()/.resume(). */
	needsApprovalFn(fn: (args: OutputType<TInput>) => Promise<boolean> | boolean): this {
		this.needsApprovalFnValue = fn as (args: unknown) => Promise<boolean> | boolean;
		return this;
	}

	/**
	 * Set provider-specific options forwarded to the AI SDK's `tool()` call.
	 * Keyed by provider name (e.g. `anthropic`, `openai`).
	 *
	 * Example: `.providerOptions({ anthropic: { eagerInputStreaming: true } })`
	 */
	providerOptions(options: Record<string, JSONObject>): this {
		this.providerOptionsValue = { ...this.providerOptionsValue, ...options };
		return this;
	}

	/**
	 * Validate configuration and produce a `BuiltTool`.
	 *
	 * @throws if name, description, input schema, or handler is missing.
	 * @throws if suspend is declared without resume or vice versa.
	 */
	build(): BuiltTool {
		if (!this.name) {
			throw new Error('Tool name is required');
		}
		if (!this.desc) {
			throw new Error(`Tool "${this.name}" requires a description`);
		}
		if (!this.inputSchema) {
			throw new Error(`Tool "${this.name}" requires an input schema`);
		}
		if (!this.handlerFn) {
			throw new Error(`Tool "${this.name}" requires a handler`);
		}

		const hasSuspend = this.suspendSchemaValue !== undefined;
		const hasResume = this.resumeSchemaValue !== undefined;

		if (hasSuspend && !hasResume) {
			throw new Error(`Tool "${this.name}" has .suspend() but missing .resume()`);
		}
		if (hasResume && !hasSuspend) {
			throw new Error(`Tool "${this.name}" has .resume() but missing .suspend()`);
		}
		if (this.endsTurnFn && this.toModelOutputFn) {
			throw new Error(`Tool "${this.name}" cannot combine .endsTurnWhen() with .toModelOutput()`);
		}

		const hasApproval =
			(this.requireApprovalValue ?? false) || this.needsApprovalFnValue !== undefined;
		if (hasApproval && (hasSuspend || hasResume)) {
			throw new Error(
				`Tool "${this.name}" cannot use both approval (.requireApproval/.needsApprovalFn) and suspend/resume (.suspend/.resume)`,
			);
		}

		const built: BuiltTool = {
			name: this.name,
			...(this.legacyNamesValue?.length ? { legacyNames: this.legacyNamesValue } : {}),
			...(this.legacyActionsValue ? { legacyActions: this.legacyActionsValue } : {}),
			...(this.legacyResumeOnlyValue ? { legacyResumeOnly: this.legacyResumeOnlyValue } : {}),
			description: this.desc,
			systemInstruction: this.systemInstructionText,
			suspendSchema: this.suspendSchemaValue,
			resumeSchema: this.resumeSchemaValue,
			handleCancellation: this.handleCancellationValue,
			toMessage: this.toMessageFn as (output: unknown) => AgentMessage | undefined,
			toModelOutput: this.toModelOutputFn as ((output: unknown) => unknown) | undefined,
			toTraceOutput: this.toTraceOutputFn as ((output: unknown) => unknown) | undefined,
			outputTrust: this.outputTrustValue,
			...(this.requiresWorkspaceValue ? { requiresWorkspace: true } : {}),
			endsTurn: this.endsTurnFn as ((output: unknown) => boolean) | undefined,
			handler: this.handlerFn as (
				input: unknown,
				ctx: ToolContext | InterruptibleToolContext,
			) => Promise<unknown>,
			inputSchema: this.inputSchema,
			outputSchema: this.outputSchema,
			providerOptions: this.providerOptionsValue,
		};

		if (this.requireApprovalValue || this.needsApprovalFnValue) {
			return wrapToolForApproval(built, {
				requireApproval: this.requireApprovalValue,
				needsApprovalFn: this.needsApprovalFnValue,
			});
		}

		return built;
	}

	/**
	 * Return a lightweight JSON descriptor of this tool's metadata.
	 * Does NOT require .build() to be called first.
	 * Used by the JSON-config flow to store tool metadata without executing the handler.
	 */
	describe(): ToolDescriptor {
		if (!this.name) throw new Error('Tool name is required');
		if (!this.desc) throw new Error(`Tool "${this.name}" requires a description`);
		if (!this.inputSchema) throw new Error(`Tool "${this.name}" requires an input schema`);

		const inputSchema = isZodSchema(this.inputSchema)
			? zodToJsonSchema(this.inputSchema)
			: this.inputSchema;
		const outputSchema = this.outputSchema
			? isZodSchema(this.outputSchema)
				? zodToJsonSchema(this.outputSchema)
				: this.outputSchema
			: null;
		return {
			name: this.name,
			description: this.desc,
			systemInstruction: this.systemInstructionText ?? null,
			inputSchema: inputSchema as JSONSchema7,
			outputSchema: outputSchema as JSONSchema7,
			hasSuspend: this.suspendSchemaValue !== undefined,
			hasResume: this.resumeSchemaValue !== undefined,
			hasToMessage: this.toMessageFn !== undefined,
			requireApproval: this.requireApprovalValue ?? false,
			outputTrust: this.outputTrustValue ?? null,
			providerOptions: this.providerOptionsValue ?? null,
		};
	}
}

const MAX_TOOL_NAME_LENGTH = 64;

/**
 * Coerce an arbitrary string into a provider-safe tool name
 * (`[a-zA-Z0-9_-]`, max 64 chars — OpenAI's limit). Mirrors
 * `nodeNameToToolName` in `n8n-workflow`; keep the two in sync — the SDK
 * deliberately has no dependency on that package.
 */
export function sanitizeToolName(name: string): string {
	let toolName = name.replace(/[^a-zA-Z0-9_-]+/g, '_');
	if (toolName.length > MAX_TOOL_NAME_LENGTH) {
		toolName = toolName.slice(0, MAX_TOOL_NAME_LENGTH).replace(/[_-]+$/, '');
	}
	return toolName;
}
