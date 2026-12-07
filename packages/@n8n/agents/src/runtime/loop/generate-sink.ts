import { finalizeRun } from './run-output-sink';
import type {
	CompleteEmission,
	ModelCallContext,
	ModelTurnResult,
	RunOutputSink,
	RunServices,
	SuspendEmission,
} from '../../types/runtime/agent-loop';
import { classifyModelTurnError, resolveAiFinishReason } from './runtime-helpers';
import type { GenerateResult } from '../../types';
import type { ToolResultEntry } from '../../types/sdk/agent';
import { isAttachmentValidationError } from '../model/attachment-validation-error';
import { toPromptCacheParamsError } from '../model/prompt-cache-params-error';
import { loadAi } from '../model/lazy-ai';
import { fromAiFinishReason, fromAiMessages } from '../model/messages';
import { toTokenUsage } from '../streaming/stream';
import type { ToolCallBatchResult } from '../../types/runtime/tool-execution';

/**
 * Non-streaming output sink: drives the loop with `generateText`, accumulates a
 * tool-call summary, and assembles the final `GenerateResult` (including the
 * `pendingSuspend` shape on suspension).
 */
export class GenerateSink implements RunOutputSink<GenerateResult> {
	private readonly toolCallSummary: ToolResultEntry[] = [];

	constructor(private readonly services: RunServices) {}

	// The non-streaming path returns usage on its result; nothing to track here.
	reportUsage(): void {}

	async callModel(ctx: ModelCallContext): Promise<ModelTurnResult> {
		const { generateText } = loadAi();
		const result = await generateText({
			model: ctx.model,
			instructions: ctx.system,
			messages: ctx.messages,
			allowSystemInMessages: true,
			abortSignal: ctx.abortSignal,
			...(ctx.reasoning ? { reasoning: ctx.reasoning } : {}),
			...(ctx.hasTools ? { tools: ctx.aiTools } : {}),
			...(ctx.providerOptions ? { providerOptions: ctx.providerOptions } : {}),
			...(ctx.outputSpec ? { output: ctx.outputSpec } : {}),
			...(ctx.maxOutputTokens !== undefined ? { maxOutputTokens: ctx.maxOutputTokens } : {}),
			...ctx.aiSdkOptions,
		}).catch(async (error: unknown) => {
			if (isAttachmentValidationError(error)) await ctx.onInputRejected?.(error);
			throw toPromptCacheParamsError(error);
		});

		const aiFinishReason = resolveAiFinishReason(result.finishReason, result.toolCalls);
		const newMessages = fromAiMessages(result.responseMessages);
		const errorReason = classifyModelTurnError({
			aiFinishReason,
			newMessages,
			outputLimit: ctx.outputLimit,
		});
		return {
			aiFinishReason,
			finishReason: fromAiFinishReason(aiFinishReason),
			usage: toTokenUsage(result.usage, result.finalStep.providerMetadata),
			newMessages,
			toolCalls: result.toolCalls,
			structuredOutput:
				ctx.outputSpec && aiFinishReason !== 'tool-calls' ? result.output : undefined,
			...(errorReason && { errorReason }),
		};
	}

	// eslint-disable-next-line @typescript-eslint/require-await -- sync work behind an async interface
	async emitToolBatch(batch: ToolCallBatchResult): Promise<void> {
		for (const r of batch.results) {
			this.toolCallSummary.push(r.toolEntry);
		}

		for (const e of batch.errors) {
			const error = e.error instanceof Error ? e.error.message : String(e.error);
			this.toolCallSummary.push({
				tool: e.toolName,
				input: e.input,
				output: undefined,
				error,
			});
		}
	}

	// eslint-disable-next-line @typescript-eslint/require-await -- sync work behind an async interface
	async finishSuspended(emission: SuspendEmission): Promise<GenerateResult> {
		const { suspendRunId, list, usage, suspensions } = emission;
		return {
			runId: suspendRunId,
			messages: list.responseDelta(),
			finishReason: emission.finishReason ?? 'tool-calls',
			usage,
			pendingSuspend: suspensions.map((s) => ({
				runId: suspendRunId,
				toolCallId: s.toolCallId,
				toolName: s.toolName,
				input: s.input,
				suspendPayload: s.payload,
				resumeSchema: s.resumeSchema,
			})),
			getState: () => this.services.getState(),
		};
	}

	async finishComplete(emission: CompleteEmission): Promise<GenerateResult> {
		const { list, finishReason, usage, structuredOutput } = emission;
		await finalizeRun(this.services, emission);

		return {
			runId: this.services.runId,
			messages: list.responseDelta(),
			finishReason,
			usage,
			...(structuredOutput !== undefined && { structuredOutput }),
			...(this.toolCallSummary.length > 0 && { toolCalls: this.toolCallSummary }),
			getState: () => this.services.getState(),
			...(emission.guardrail && { guardrail: emission.guardrail }),
		};
	}
}
