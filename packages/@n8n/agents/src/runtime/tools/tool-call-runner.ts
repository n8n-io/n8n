import { zodSchemaToJsonSchema } from '@n8n/ai-utilities/json-schema';
import type { JSONSchema7 } from 'json-schema';

import {
	executeTool,
	isSuspendedToolResult,
	resolveToolCallTarget,
	type SuspendedToolResult,
} from './tool-adapter';
import { CALL_TOOL_TOOL_NAME, FIND_TOOLS_TOOL_NAME } from './tool-catalog';
import {
	describeInvalidToolInput,
	INVALID_TOOL_INPUT_PREFIX,
	isInvalidToolInputError,
} from './tool-input-error';
import {
	guardToolErrorForModel,
	guardToolMessageForModel,
	guardToolResultForModel,
	type ToolResultGuardStorage,
} from './tool-result-guard';
import {
	protectUntrustedToolError,
	protectUntrustedToolMessage,
	protectUntrustedToolResult,
} from './untrusted-tool-output';
import { isAbortError, raceWithAbort } from '../../sdk/abort';
import { isCancellation } from '../../sdk/cancellation';
import { isLlmMessage } from '../../sdk/message';
import type { BuiltTool, ToolSuspendOptions } from '../../types';
import { AgentEvent } from '../../types/runtime/event';
import { GuardrailStopError } from '../guardrails/guardrail-stop-error';
import type {
	ProcessToolCallParams,
	ToolCallExecutorDeps,
	ToolCallOutcome,
} from '../../types/runtime/tool-execution';
import type { AgentMessage, ContentToolCall, Message } from '../../types/sdk/message';
import type { JSONValue } from '../../types/utils/json';
import { parseWithSchema } from '../../utils/parse';
import { isZodSchema } from '../../utils/zod';
import { GuardrailRunner } from '../guardrails/guardrail-runner';
import { incrementToolCallCount } from '../loop/execution-counter';
import { stringifyError } from '../loop/runtime-helpers';
import { withMcpHttpStatus } from '../mcp/http-error';
import type { AgentMessageList } from '../model/message-list';
import type { AgentEventBus } from '../state/event-bus';
import type { RuntimeTelemetry } from '../telemetry/runtime-telemetry';

interface InterruptedToolSuspension {
	didSuspend: boolean;
	abortObserved: boolean;
	payload: unknown;
	options?: ToolSuspendOptions;
	cleanup?: Promise<void>;
}

/** A tool-call content block that has already been settled by the AI SDK. */
type SettledToolCall = ContentToolCall & { state: 'resolved' | 'rejected' };

function isDeniedApprovalResumeData(value: unknown): boolean {
	return value !== null && typeof value === 'object' && Reflect.get(value, 'approved') === false;
}

function shouldEmitToolExecutionStart(tool: BuiltTool, resumeData: unknown): boolean {
	if (!tool.approval) return true;
	if (!tool.approval.required && tool.approval.conditional !== true) return true;
	if (resumeData === undefined) return false;
	return !isDeniedApprovalResumeData(resumeData);
}

function getToolResumeJsonSchema(
	tool: BuiltTool,
	resumeSchemaOverride?: ToolSuspendOptions['resumeSchema'],
): JSONSchema7 | undefined {
	const resolvedSchema = resumeSchemaOverride ?? tool.resumeSchema;
	if (!resolvedSchema) return undefined;
	return isZodSchema(resolvedSchema) ? zodSchemaToJsonSchema(resolvedSchema) : resolvedSchema;
}

/**
 * The tool name and input that a call asked for, before a former name or
 * `call_tool` resolved it. The input keeps fields such as `action`.
 */
function requestedCall(toolName: string, input: JSONValue): { name: string; input: JSONValue } {
	const isObject = typeof input === 'object' && input !== null && !Array.isArray(input);
	if (toolName !== CALL_TOOL_TOOL_NAME || !isObject || typeof input.tool !== 'string') {
		return { name: toolName, input };
	}
	return { name: input.tool, input: input.arguments ?? {} };
}

/** Execute one tool call and keep its result, cancellation, and lifecycle events together. */
export class ToolCallRunner {
	private offloadedToolResults = false;

	constructor(private readonly deps: ToolCallExecutorDeps) {}

	get hasOffloadedToolResults(): boolean {
		return this.offloadedToolResults;
	}

	private get telemetry(): RuntimeTelemetry {
		return this.deps.telemetry;
	}

	private get eventBus(): AgentEventBus {
		return this.deps.eventBus;
	}

	/**
	 * Execute a single tool call, emit lifecycle events, record the result in the
	 * message list, and return the outcome. The caller is responsible for writing
	 * any stream chunks and for handling suspension (building pendingToolCalls and
	 * persisting state).
	 *
	 * On tool execution errors, emits ToolExecutionEnd with isError=true, adds an
	 * error tool-result message to the list so the LLM can self-correct, and returns
	 * `{ outcome: 'error' }` — never re-throws.
	 */
	async processToolCall(callParams: ProcessToolCallParams): Promise<ToolCallOutcome> {
		const { toolName, toolMap, list, toolCallId, resumeData } = callParams;
		// A tool from the tool catalog called by its own name runs as if it came through
		// call_tool. Skills and tool results name tool catalog tools directly, and some
		// models then call them by that name. Invalid input returns the schema.
		const target = resolveToolCallTarget(toolMap, toolName, callParams.input);

		if (!target) return await this.toolNotFound(callParams, toolName);
		// A dispatcher (the tool catalog's call_tool) hands the call to the tool it
		// names. That tool's schema, approval, and suspension then apply.
		const builtTool = target.tool;
		const requested = requestedCall(toolName, callParams.input);
		const resumeOnly = requested.name === builtTool.name ? undefined : builtTool.legacyResumeOnly;
		// Former names of this tool are for stored calls only. A new call fails as unknown.
		if (resumeOnly && !callParams.previouslySuspended) {
			return await this.toolNotFound(callParams, requested.name);
		}
		const params: ProcessToolCallParams = resumeOnly
			? {
					...callParams,
					input: resumeOnly.convert(requested.name, requested.input),
				}
			: target.dispatchedBy
				? { ...callParams, input: target.input as JSONValue }
				: callParams;

		// Already settled by the AI SDK (e.g. provider-executed tools): emit the
		// lifecycle end and skip re-execution.
		const settledBlock = this.findSettledToolCall(list, toolCallId);
		if (settledBlock) {
			return await this.completeSettledToolCall(params, settledBlock, builtTool);
		}

		if (isCancellation(resumeData) && !builtTool.handleCancellation) {
			try {
				await this.runCancellationCleanup(params, builtTool, resumeData.message);
			} catch {
				return { outcome: 'retryable-error' };
			}
			return this.buildCancelledOutcome(params, builtTool, resumeData.message);
		}

		if (params.countToolCall ?? true) {
			incrementToolCallCount(params.executionCounter);
		}

		// A checkpointed input that a guardrail redacted was validated before
		// the redaction: re-running validation would reject the mask, which is
		// the guardrail working as configured, not a bad input.
		const validation = params.inputRedacted
			? { ok: true as const, input: params.input }
			: await this.validateToolInput(params, builtTool, !!target.dispatchedBy);
		if (!validation.ok) return validation.outcome;
		const input = validation.input;

		const guardrails = GuardrailRunner.from(params.guardrails);
		// Guardrails check the tool that runs, so a dispatched call reports that tool, not call_tool.
		const guardCtx = guardrails?.toolCallContext({
			toolCallId,
			toolName: builtTool.name,
			input,
			runId: params.runId,
		});
		// Skip only a call that already suspended. An unexecuted pending call
		// is still a first execution, even when resume data is present.
		if (guardrails && guardCtx && !params.previouslySuspended) {
			const stop = await guardrails.beforeTool(guardCtx);
			if (stop) {
				return await this.toolError(params, new GuardrailStopError('before', stop.code));
			}
		}
		// A before-stage redact rewrote the input inside the context. The
		// context wins whenever it exists, so a redaction to `null` or
		// `undefined` is preserved instead of falling back to the original.
		const effectiveInput = (guardCtx !== undefined ? guardCtx.input : input) as typeof input;
		const inputRedacted =
			params.inputRedacted === true || (guardCtx !== undefined && guardCtx.input !== input);

		if (shouldEmitToolExecutionStart(builtTool, resumeData)) {
			this.eventBus.emit({
				type: AgentEvent.ToolExecutionStart,
				toolCallId,
				toolName,
				args: effectiveInput,
			});
		}

		return await this.executeValidatedToolCall(
			params,
			builtTool,
			effectiveInput,
			inputRedacted,
			guardrails,
			guardCtx,
		);
	}

	private async executeValidatedToolCall(
		params: ProcessToolCallParams,
		builtTool: BuiltTool,
		input: JSONValue,
		inputRedacted: boolean,
		guardrails: GuardrailRunner | undefined,
		guardCtx: ReturnType<GuardrailRunner['toolCallContext']> | undefined,
	): Promise<ToolCallOutcome> {
		let toolResult: unknown;
		const suspension: InterruptedToolSuspension = {
			didSuspend: false,
			abortObserved: false,
			payload: undefined,
		};
		try {
			toolResult = await this.runToolHandler(
				params,
				builtTool,
				input,
				async (payload, options) => {
					suspension.didSuspend = true;
					suspension.payload = payload;
					suspension.options = options;
					if (suspension.abortObserved || params.abortSignal?.aborted) {
						await this.cleanupInterruptedSuspension(params, builtTool, input, suspension);
					}
				},
				guardrails,
				guardCtx,
			);
		} catch (error) {
			if (isAbortError(error) || params.abortSignal?.aborted) {
				suspension.abortObserved = true;
				await this.cleanupAbortedTool(params, builtTool, input, suspension);
				this.deps.onCancelled();
				return this.buildCancelledOutcome(
					params,
					builtTool,
					'Run aborted',
					'[Tool call canceled because the run stopped]',
				);
			}
			// A guardrail refusal is runtime-authored text: it reaches the model
			// plainly even for untrusted tools, matching the before-stage stop.
			if (error instanceof GuardrailStopError) {
				return await this.toolError(params, error);
			}
			return await this.toolError(params, error, builtTool);
		}

		if (isSuspendedToolResult(toolResult)) {
			return await this.buildSuspendedOutcome(params, builtTool, toolResult, input, inputRedacted);
		}

		return await this.buildSuccessOutcome(params, builtTool, input, toolResult);
	}

	private async cleanupInterruptedSuspension(
		params: ProcessToolCallParams,
		builtTool: BuiltTool,
		input: JSONValue,
		suspension: InterruptedToolSuspension,
	): Promise<void> {
		// Both abort and late suspension can reach this path. Run cleanup only once.
		suspension.cleanup ??= this.runCancellationCleanup(
			{
				...params,
				input,
				suspendPayload: suspension.payload,
				continuation: suspension.options?.continuation,
				resumeSchema: getToolResumeJsonSchema(builtTool, suspension.options?.resumeSchema),
			},
			builtTool,
			'Run aborted',
		).catch(() => undefined);
		await suspension.cleanup;
	}

	private async cleanupAbortedTool(
		params: ProcessToolCallParams,
		builtTool: BuiltTool,
		input: JSONValue,
		suspension: InterruptedToolSuspension,
	): Promise<void> {
		if (suspension.didSuspend) {
			await this.cleanupInterruptedSuspension(params, builtTool, input, suspension);
		} else if (params.suspendPayload !== undefined || params.continuation !== undefined) {
			try {
				await this.runCancellationCleanup({ ...params, input }, builtTool, 'Run aborted');
			} catch {
				// Parent shutdown must continue; persistent stores will prune stale checkpoints.
			}
		}
	}

	async runCancellationCleanup(
		params: ProcessToolCallParams,
		builtTool: BuiltTool,
		message: string,
	): Promise<void> {
		if (!builtTool.onCancellation) return;
		await builtTool.onCancellation(params.input, {
			cancellation: { message },
			toolCallId: params.toolCallId,
			toolName: params.toolName,
			runId: params.runId,
			persistence: params.persistence,
			parentTelemetry: params.resolvedTelemetry,
			emitEvent: (event) => this.eventBus.emit(event),
			abortSignal: params.abortSignal,
			executionCounter: params.executionCounter,
			approvalContext: params.approvalContext,
			hostContext: params.hostContext,
			suspendPayload: params.suspendPayload,
			continuation: params.continuation,
			resumeSchema: params.resumeSchema,
		});
	}

	/**
	 * Emit a failed ToolExecutionEnd, record the error on the list, return an
	 * error outcome. Pass `builtTool` only for errors authored by the tool
	 * itself (handler or transform failures) so runtime-authored errors such as
	 * input validation stay plain; tool-authored text from untrusted tools is
	 * wrapped before the size guard so any offloaded copy stays protected.
	 */
	private async toolError(
		params: ProcessToolCallParams,
		error: unknown,
		builtTool?: BuiltTool,
	): Promise<ToolCallOutcome> {
		this.eventBus.emit({
			type: AgentEvent.ToolExecutionEnd,
			toolCallId: params.toolCallId,
			toolName: params.toolName,
			result: error,
			isError: true,
		});
		const errorText = builtTool?.mcpTool
			? await withMcpHttpStatus(error, stringifyError(error))
			: stringifyError(error);
		const guardedError = await guardToolErrorForModel(
			builtTool?.outputTrust === 'untrusted'
				? protectUntrustedToolError(errorText, builtTool)
				: errorText,
			this.deps.tokenCounter,
			this.getResultStorage(params),
		);
		params.list.setToolCallError(params.toolCallId, guardedError);
		return { outcome: 'error', error: guardedError };
	}

	/** Find an already-settled (resolved/rejected) tool-call block for this id, if any. */
	private findSettledToolCall(
		list: AgentMessageList,
		toolCallId: string,
	): SettledToolCall | undefined {
		return list
			.responseDelta()
			.flatMap((m) => (isLlmMessage(m) && 'content' in m ? (m as Message).content : []))
			.find(
				(c): c is SettledToolCall =>
					c.type === 'tool-call' && c.toolCallId === toolCallId && c.state !== 'pending',
			);
	}

	/** Emit ToolExecutionEnd and guard local errors for a block the AI SDK already settled. */
	private async completeSettledToolCall(
		params: ProcessToolCallParams,
		settledBlock: SettledToolCall,
		builtTool: BuiltTool,
	): Promise<ToolCallOutcome> {
		const settledResult =
			settledBlock.state === 'resolved' ? settledBlock.output : settledBlock.error;
		this.eventBus.emit({
			type: AgentEvent.ToolExecutionEnd,
			toolCallId: params.toolCallId,
			toolName: params.toolName,
			result: settledResult,
			isError: settledBlock.state === 'rejected',
		});
		if (settledBlock.state === 'rejected' && !settledBlock.providerExecuted) {
			// The AI SDK rejects a call whose input fails the schema with a long raw
			// validation dump. Give the model a short message it can act on.
			const error = isInvalidToolInputError(settledBlock.error)
				? ((await describeInvalidToolInput(builtTool, settledBlock.input)) ?? settledBlock.error)
				: settledBlock.error;
			const guardedError = await guardToolErrorForModel(
				error,
				this.deps.tokenCounter,
				this.getResultStorage(params),
			);
			params.list.setToolCallError(params.toolCallId, guardedError);
		}
		return { outcome: 'noop' };
	}

	/** Record a cancelled tool call (user declined / cancelled) and build its outcome. */
	private buildCancelledOutcome(
		params: ProcessToolCallParams,
		builtTool: BuiltTool,
		userMessage: string,
		modelOutput = `[Tool call cancelled. User said: "${userMessage}"]`,
	): ToolCallOutcome {
		const { toolCallId, toolName, input, list } = params;
		this.eventBus.emit({
			type: AgentEvent.ToolExecutionEnd,
			toolCallId,
			toolName,
			result: modelOutput,
			isError: false,
		});
		list.setToolCallResult(toolCallId, modelOutput, { canceled: true });
		return {
			outcome: 'cancelled',
			toolEntry: {
				tool: toolName,
				...(builtTool.name !== toolName ? { dispatchedTool: builtTool.name } : {}),
				input,
				output: modelOutput,
				transformed: false,
				canceled: true,
			},
			modelOutput,
			userMessage,
			canceled: true,
		};
	}

	private async toolNotFound(
		params: ProcessToolCallParams,
		toolName: string,
	): Promise<ToolCallOutcome> {
		const hint = params.toolMap.has(CALL_TOOL_TOOL_NAME)
			? ` Find the right name with ${FIND_TOOLS_TOOL_NAME} (query), then run it with ${CALL_TOOL_TOOL_NAME}.`
			: '';
		return await this.toolError(params, new Error(`Tool ${toolName} not found.${hint}`));
	}

	/** Validate input against the tool's input schema (if any). */
	private async validateToolInput(
		params: ProcessToolCallParams,
		builtTool: BuiltTool,
		dispatched: boolean,
	): Promise<{ ok: true; input: JSONValue } | { ok: false; outcome: ToolCallOutcome }> {
		if (!builtTool.inputSchema) return { ok: true, input: params.input };
		const result = await parseWithSchema(builtTool.inputSchema, params.input);
		if (!result.success) {
			const reason = result.schemaInvalid
				? `Tool ${params.toolName} has an input schema that could not be compiled: ${result.error}`
				: !dispatched && params.toolName === builtTool.name
					? ((await describeInvalidToolInput(builtTool, params.input)) ??
						`${INVALID_TOOL_INPUT_PREFIX} ${params.toolName}: ${result.error}`)
					: // Dispatched calls carry no schema in the request, so return it to retry with.
						`Invalid arguments for ${builtTool.name}: ${result.error}\nInput schema: ${JSON.stringify(
							isZodSchema(builtTool.inputSchema)
								? zodSchemaToJsonSchema(builtTool.inputSchema)
								: builtTool.inputSchema,
						)}`;
			return { ok: false, outcome: await this.toolError(params, new Error(reason)) };
		}
		return { ok: true, input: result.data as JSONValue };
	}

	/** Execute the tool handler inside a telemetry span. Throws on handler failure. */
	private async runToolHandler(
		params: ProcessToolCallParams,
		builtTool: BuiltTool,
		input: JSONValue,
		onSuspend: (payload: unknown, options?: ToolSuspendOptions) => void,
		guardrails: GuardrailRunner | undefined,
		guardCtx: ReturnType<GuardrailRunner['toolCallContext']> | undefined,
	): Promise<unknown> {
		const {
			toolCallId,
			runId,
			persistence,
			resumeData,
			resolvedTelemetry,
			executionCounter,
			approvalContext,
			hostContext,
			abortSignal,
			suspendPayload,
			continuation,
			resumeSchema,
		} = params;
		// Name the span after the tool that runs, so a call_tool dispatch shows the real tool.
		return await this.telemetry.withToolSpan(
			toolCallId,
			builtTool.name,
			input,
			resolvedTelemetry,
			async () =>
				await raceWithAbort(async () => {
					const run = async () => {
						// An interceptor can await before it calls `run`; the run may be aborted by then.
						abortSignal?.throwIfAborted();
						return await executeTool(input, builtTool, resumeData, resolvedTelemetry, toolCallId, {
							runId,
							persistence,
							emitEvent: (event) => this.eventBus.emit(event),
							abortSignal,
							executionCounter,
							approvalContext,
							hostContext,
							suspendPayload,
							continuation,
							resumeSchema,
							onSuspend,
							onGuardrailNotice: params.guardrails?.onNotice,
						});
					};
					const interceptor = this.deps.toolCallInterceptor;
					// Guard the result the model receives, also when an interceptor replaces it.
					const result = interceptor
						? await interceptor(
								{ tool: builtTool, toolCallId, input, ...(abortSignal ? { abortSignal } : {}) },
								run,
							)
						: await run();
					// Final result only: a call that suspended reports once,
					// after resume. The after-stage check runs inside the span
					// so a refused result is recorded as the refusal, never as
					// span output; the throw becomes a tool error upstream. An
					// after-stage redact returns the rewritten result instead.
					if (guardrails && guardCtx && !isSuspendedToolResult(result)) {
						const outcome = await guardrails.afterTool(guardCtx, result);
						if (outcome && 'stop' in outcome) {
							throw new GuardrailStopError('after', outcome.stop.code);
						}
						if (outcome && 'redacted' in outcome) {
							return outcome.redacted;
						}
					}
					return result;
				}, abortSignal),
		);
	}

	/** Validate a suspend payload + resume schema and build the suspended outcome. */
	private async buildSuspendedOutcome(
		params: ProcessToolCallParams,
		builtTool: BuiltTool,
		toolResult: SuspendedToolResult,
		input: JSONValue,
		inputRedacted: boolean,
	): Promise<ToolCallOutcome> {
		if (builtTool.suspendSchema) {
			const parseResult = await parseWithSchema(builtTool.suspendSchema, toolResult.payload);
			if (!parseResult.success) {
				return await this.toolError(
					params,
					new Error(`Invalid suspend payload: ${parseResult.error}`),
				);
			}
			toolResult.payload = parseResult.data;
		}
		const resumeSchema = getToolResumeJsonSchema(builtTool, toolResult.resumeSchema);
		if (!resumeSchema) {
			return await this.toolError(
				params,
				new Error(`Tool ${params.toolName} has no resume schema`),
			);
		}
		return {
			outcome: 'suspended',
			// The input the tool received, redactions included, so the
			// executor can persist the redacted input instead of the original.
			input,
			inputRedacted,
			payload: toolResult.payload,
			resumeSchema,
			...(toolResult.continuation !== undefined ? { continuation: toolResult.continuation } : {}),
		};
	}

	/** Convert the tool output before recording success. */
	private async buildSuccessOutcome(
		params: ProcessToolCallParams,
		builtTool: BuiltTool,
		input: JSONValue,
		toolResult: unknown,
	): Promise<ToolCallOutcome> {
		const { toolCallId, toolName, list } = params;

		// Apply toModelOutput transform before emitting the success event.
		// If the transform throws, treat it as a tool error so processToolCall
		// never re-throws (preserving the "never re-throws" contract).
		// Untrusted results are wrapped before the size guard so any offloaded
		// or truncated copy stays protected while the guard's own envelope
		// remains plain runtime text.
		let modelResult: unknown;
		try {
			modelResult = builtTool.toModelOutput ? builtTool.toModelOutput(toolResult) : toolResult;
			if (builtTool.outputTrust === 'untrusted') {
				modelResult = protectUntrustedToolResult(modelResult, builtTool);
			}
		} catch (error) {
			return await this.toolError(params, error, builtTool);
		}
		// Trace output is host-only, so a failing hook must not fail the tool call.
		let traceOutput: unknown;
		try {
			traceOutput = builtTool.toTraceOutput?.(toolResult);
		} catch {
			traceOutput = undefined;
		}
		const storage = this.getResultStorage(params);
		const guardedResult = await guardToolResultForModel(
			modelResult,
			this.deps.tokenCounter,
			storage,
		);
		let guardedCustomMessage: AgentMessage | undefined;
		try {
			guardedCustomMessage = await this.prepareCustomToolMessage(
				params,
				builtTool,
				toolResult,
				storage,
			);
		} catch (error) {
			return await this.toolError(params, error, builtTool);
		}

		this.eventBus.emit({
			type: AgentEvent.ToolExecutionEnd,
			toolCallId,
			toolName,
			result: toolResult,
			isError: false,
		});

		list.setToolCallResult(toolCallId, guardedResult.historyOutput);
		if (guardedCustomMessage) {
			list.addResponse([guardedCustomMessage]);
		}

		return {
			outcome: 'success',
			toolEntry: {
				tool: toolName,
				...(builtTool.name !== toolName ? { dispatchedTool: builtTool.name } : {}),
				input,
				output: toolResult,
				transformed: !!builtTool.toModelOutput,
			},
			modelOutput: guardedResult.wireOutput,
			customMessage: guardedCustomMessage,
			...(builtTool.mcpServerName !== undefined ? { mcpServerName: builtTool.mcpServerName } : {}),
			...(traceOutput !== undefined ? { traceOutput } : {}),
		};
	}

	private async prepareCustomToolMessage(
		params: ProcessToolCallParams,
		builtTool: BuiltTool,
		toolResult: unknown,
		storage: ToolResultGuardStorage | undefined,
	): Promise<AgentMessage | undefined> {
		let customMessage = await builtTool.toMessage?.(toolResult);
		if (customMessage && builtTool.outputTrust === 'untrusted') {
			customMessage = protectUntrustedToolMessage(customMessage, builtTool);
		}
		let guardedCustomMessage = customMessage
			? await guardToolMessageForModel(customMessage, this.deps.tokenCounter, storage)
			: undefined;
		// Stamp tool provenance so derived transcripts (e.g. the observation
		// log observer) can keep this content inside untrusted-data boundaries.
		if (guardedCustomMessage && 'role' in guardedCustomMessage) {
			guardedCustomMessage = {
				...guardedCustomMessage,
				origin: { kind: 'tool', toolName: params.toolName },
			};
		}
		return guardedCustomMessage;
	}

	private getResultStorage(params: ProcessToolCallParams): ToolResultGuardStorage | undefined {
		const filesystem = this.deps.workspaceFilesystem;
		if (!filesystem) return undefined;

		return {
			filesystem,
			runId: params.runId,
			toolCallId: params.toolCallId,
			onOffloaded: () => {
				this.offloadedToolResults = true;
			},
			...(params.abortSignal ? { abortSignal: params.abortSignal } : {}),
		};
	}
}
