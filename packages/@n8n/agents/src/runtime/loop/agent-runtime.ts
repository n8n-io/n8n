import type { ProviderOptions } from '@ai-sdk/provider-utils';
import type { TelemetryOptions, ToolCallRepairFunction, ToolSet } from 'ai';
import { createAbortError } from '../../sdk/abort';
import { isCancellation } from '../../sdk/cancellation';

import {
	buildCheckpointOptions,
	markSuspendedToolCalls,
	mergeResumeExecutionOptions,
	mergeResumePersistence,
	parseResumeData,
} from './checkpoint-data';
import { incrementMessageCount, incrementTokenCountFromUsage } from './execution-counter';
import { GenerateSink } from './generate-sink';
import { hydrateFileParts } from './hydrate-file-parts';
import type {
	ModelCallContext,
	ModelTurnResult,
	RunOutputSink,
	RunServices,
} from '../../types/runtime/agent-loop';
import { withPromptSizeBreakdown } from './prompt-size-usage';
import { RuntimeContextBuilder, type StaticLoopContext } from './runtime-context';
import {
	extractSettledToolCalls,
	formatMcpConnectionNote,
	isEmptyModelTurn,
	isReasoningOnlyStop,
	makeErrorStream,
	mergeUsage,
	normalizeInput,
} from './runtime-helpers';
import { StreamSink } from './stream-sink';
import { computeCost, getModelCost, type ModelCost } from '../../sdk/catalog';
import type {
	BuiltTelemetry,
	BuiltTool,
	FinishReason,
	GenerateResult,
	PendingToolCall,
	RunOptions,
	SerializableAgentState,
	StreamChunk,
	StreamResult,
	TokenUsage,
} from '../../types';
import type { AgentRuntimeConfig } from '../../types/runtime/agent-runtime';
import { AgentEvent } from '../../types/runtime/event';
import type {
	AgentPersistenceOptions,
	ExecutionOptions,
	ResumeOptions,
} from '../../types/sdk/agent';
import type { GuardrailModelCallOutcome, GuardrailStop } from '../../types/sdk/guardrail';
import { isRuntimeContextCue } from '../../sdk/message';
import { detectLoadedSkills, detectSeenSkillVersions } from '../../skills/loaded-skills';
import { formatLoadedSkill } from '../../skills/tools';
import type { RuntimeSkillContent } from '../../skills/types';
import type {
	AgentMessage,
	ContentToolCall,
	CustomAgentMessage,
	CustomAgentMessages,
} from '../../types/sdk/message';
import { getCatalogModelId, getModelIdString } from '../../utils/model';
import { removeToolResultRun } from '../../workspace';
import { GuardrailRunner } from '../guardrails/guardrail-runner';
import {
	modelOutputText,
	withModelOutputText,
	withStoredUserText,
} from '../guardrails/model-call-content';
import { createFilteredLogger } from '../logger';
import { MemoryOrchestrator } from '../memory/memory-orchestrator';
import { sanitizeOffloadedToolResultsForMemory } from '../memory/tool-result-memory';
import { generateThreadTitle } from '../memory/title-generation';
import {
	isEncryptedReasoningRejected,
	withoutEncryptedReasoning,
} from '../model/encrypted-reasoning';
import { AgentMessageList, type SerializedMessageList } from '../model/message-list';
import { createModelTokenCounter } from '../model/model-token-counter';
import { getEffectiveAnthropicCacheTtl } from '../model/prompt-cache';
import { activateSkillDependencyTools } from '../skills/skill-dependency-tools';
import type { MemoryTaskInfo } from '../memory/scoped-memory-task-runner';
import { BackgroundTaskTracker } from '../state/background-task-tracker';
import { AgentEventBus, type AgentAbortScope } from '../state/event-bus';
import { OutputLimitReachedError } from '../model/output-limit-reached-error';
import { generateRunId, RunStateManager, StaleResumeError } from '../state/run-state';
import { startStreamSession } from '../streaming/stream-session';
import type { StreamWriterGuard } from '../streaming/stream-writer-guard';
import { buildFunctionIdHeaders } from '../telemetry/function-id';
import { RuntimeTelemetry } from '../telemetry/runtime-telemetry';
import { resolveNativeToolDeferral } from '../model/model-factory';
import { ToolCatalog } from '../tools/tool-catalog';
import { fixToolCall } from '../tools/fix-tool-call';
import {
	buildToolMap,
	reportedToolCall,
	resolveToolCallTarget,
	resolveToolForCall,
} from '../tools/tool-adapter';
import { ToolCallExecutor } from '../tools/tool-call-executor';
import type {
	PendingResume,
	ToolBatchContext,
	ToolCallBatchResult,
} from '../../types/runtime/tool-execution';

export type {
	AgentRuntimeConfig,
	ContextCueEntry,
	ContextCueProvider,
	ContextCueRequest,
	VolatileInstructionsContext,
	VolatileInstructionsProvider,
} from '../../types/runtime/agent-runtime';

const MAX_LOOP_ITERATIONS = 100;

/** The tool that ran a call. A tool from the tool catalog can run under its own name or call_tool. */
function toolThatRan(
	toolMap: Map<string, BuiltTool>,
	toolName: string,
	input: unknown,
): BuiltTool | undefined {
	return resolveToolCallTarget(toolMap, toolName, input)?.tool;
}

function endsTurn(batch: ToolCallBatchResult, toolMap: Map<string, BuiltTool>): boolean {
	return batch.results.some(
		({ toolName, input, toolEntry }) =>
			toolThatRan(toolMap, toolName, input)?.endsTurn?.(toolEntry.output) === true,
	);
}

/**
 * A resumed batch holds only the calls that were pending, so the calls that
 * settled before the suspension are read back from their assistant message.
 */
function resumedTurnEnds(
	messages: readonly AgentMessage[],
	resumedToolCallId: string,
	toolMap: Map<string, BuiltTool>,
): boolean {
	const calls = messages
		.flatMap((message) => ('content' in message ? [message.content] : []))
		.find((content) =>
			content.some((c) => c.type === 'tool-call' && c.toolCallId === resumedToolCallId),
		);
	return (
		calls?.some(
			(c) =>
				c.type === 'tool-call' &&
				c.state === 'resolved' &&
				toolThatRan(toolMap, c.toolName, c.input)?.endsTurn?.(c.output) === true,
		) ?? false
	);
}

/**
 * Provider tool search is the default for deferred tools. The tool catalog is used
 * when the agent asks for it, or when the model or endpoint has no tool search.
 */
function usesNativeToolDeferral(config: AgentRuntimeConfig): boolean {
	if (config.toolDeferral?.mode === 'tool-catalog') return false;
	return resolveNativeToolDeferral(config.model) !== undefined;
}

/** Retries for a `stop` turn that produced no output at all (see isEmptyModelTurn). */
const MAX_EMPTY_TURN_RETRIES = 2;
const logger = createFilteredLogger();

const EMPTY_MESSAGE_LIST: SerializedMessageList = {
	messages: [],
	historyIds: [],
	inputIds: [],
	responseIds: [],
};

type RuntimeExecutionOptions = RunOptions &
	ExecutionOptions & { iterationCount?: number; initialUsage?: TokenUsage };

/** Shared input for the private generate/stream loops. */
interface LoopContext {
	list: AgentMessageList;
	isFreshRun?: boolean;
	options?: RuntimeExecutionOptions;
	abortScope: AgentAbortScope;
	pendingResume?: PendingResume;
}

interface PreparedLoopContext extends LoopContext {
	staticContext: StaticLoopContext;
	instructionProviderOptions: ProviderOptions | undefined;
	runTelemetry: BuiltTelemetry | undefined;
	acceptedInputIds: Set<string>;
}

interface LoopState {
	totalUsage: TokenUsage | undefined;
	lastFinishReason: FinishReason;
	structuredOutput: unknown;
	maxIterations: number;
	iterationCount: number;
	reachedStopCondition: boolean;
	guardrailStop?: GuardrailStop;
	/** User message the before-model content check already ran on. */
	checkedUserMessageId?: string;
}

type ToolBatchSettlement<T> = { suspended: false } | { suspended: true; result: T };

/**
 * Core agent execution engine using the Vercel AI SDK directly.
 *
 * - `generate()` uses `generateText()` — no streaming internally.
 * - `stream()` uses `streamText()` — yields chunks in real time.
 *
 * Memory strategy:
 * - `filterLlmMessages` strips custom messages before sending to the LLM.
 * - Memory stores all messages, but expires run-scoped offload locators.
 * - New messages for each turn are tracked via AgentMessageList.turnDelta(),
 *   which uses Set-based source tracking to identify turn-only messages.
 *   The list serializes with id-based sets so it can survive process restarts.
 */
type RuntimeSkillUpdate = CustomAgentMessages['runtimeSkillUpdate']['skillUpdate'];

function skillUpdateMessage(skillUpdate: RuntimeSkillUpdate): CustomAgentMessage {
	return { type: 'custom', data: { type: 'n8n:runtime-skill-update', skillUpdate } };
}

export class AgentRuntime {
	private config: AgentRuntimeConfig;

	private runState: RunStateManager;

	private eventBus: AgentEventBus;

	private currentState: SerializableAgentState;

	private modelCost: ModelCost | undefined;

	private backgroundTasks = new BackgroundTaskTracker();

	/** The title call that this run started. Never rejects. */
	private titleTask?: Promise<void>;

	private toolCatalog: ToolCatalog | undefined;

	private runId: string;

	private telemetry: RuntimeTelemetry;

	private memory: MemoryOrchestrator;

	private context: RuntimeContextBuilder;

	private toolExecutor: ToolCallExecutor;
	/** The message list of the current loop. The tool catalog reads it to find loaded skills. */
	private loopList?: AgentMessageList;

	constructor(runtimeConfig: AgentRuntimeConfig) {
		// Copied: the deferral choice below writes `nativeToolDeferral`.
		const config = { ...activateSkillDependencyTools(runtimeConfig) };
		this.config = config;
		const tokenCounter = createModelTokenCounter(config.model);
		this.telemetry = new RuntimeTelemetry(config);
		this.runId = config.runId ?? generateRunId();
		if (config.deferredTools && config.deferredTools.length > 0) {
			if (usesNativeToolDeferral(config)) {
				// Provider tool search is the default. Without an explicit eager list,
				// the tools added with `.tool()` stay eager and only deferred tools are searched.
				config.nativeToolDeferral ??= {
					eagerToolNames: (config.tools ?? []).map((tool) => tool.name),
				};
			} else {
				config.nativeToolDeferral = undefined;
				this.toolCatalog = new ToolCatalog(config.deferredTools, {
					...config.toolSearch,
					toolGroups: config.deferredToolGroups,
					toolGroupDescriptions: config.deferredToolGroupDescriptions,
					describedTools: config.deferredDescribedTools,
					// A lookup for an always-available tool says to call it directly.
					activeTools: config.tools,
					unloadedSkillsForGroup: (group) => {
						const loaded = detectLoadedSkills(this.loopList?.llmVisibleMessages() ?? []);
						return (config.skillSource?.registry.skills ?? [])
							.filter(
								(skill) => skill.recommendedToolGroups?.includes(group) && !loaded.has(skill.id),
							)
							.map((skill) => skill.id);
					},
				});
			}
		}
		this.context = new RuntimeContextBuilder(config, this.toolCatalog);
		this.runState = config.runState ?? new RunStateManager(config.checkpointStorage);
		this.eventBus = config.eventBus ?? new AgentEventBus();
		this.memory = new MemoryOrchestrator(
			config,
			this.backgroundTasks,
			this.eventBus,
			this.telemetry,
			tokenCounter,
		);
		this.toolExecutor = new ToolCallExecutor({
			telemetry: this.telemetry,
			eventBus: this.eventBus,
			concurrency: config.toolCallConcurrency ?? 1,
			onCancelled: () => this.updateState({ status: 'cancelled' }),
			tokenCounter,
			...(config.workspaceFilesystem ? { workspaceFilesystem: config.workspaceFilesystem } : {}),
			...(config.toolCallInterceptor ? { toolCallInterceptor: config.toolCallInterceptor } : {}),
		});
		this.modelCost = config.modelCost;
		this.currentState = {
			persistence: undefined,
			status: 'idle',
			messageList: EMPTY_MESSAGE_LIST,
			pendingToolCalls: {},
		};
	}

	setTelemetry(telemetry: BuiltTelemetry | undefined): void {
		this.config.telemetry = telemetry;
	}

	/**
	 * Wait for in-flight background tasks (title generation, future
	 * observer cycles) to settle. Safe to call multiple times.
	 */
	async dispose(): Promise<void> {
		this.eventBus.dispose();
		await this.backgroundTasks.flush();
	}

	/**
	 * Wait until no background task (title, observer, reflector, episodic
	 * memory, side-call usage reports) is in flight, including tasks scheduled
	 * while waiting, for a bounded number of rounds. Unlike `dispose()`,
	 * nothing is torn down. True when nothing is left in flight.
	 */
	async waitForBackgroundTasks(): Promise<boolean> {
		return await this.backgroundTasks.drain();
	}

	get pendingBackgroundTaskCount(): number {
		return this.backgroundTasks.pendingCount;
	}

	/** Memory tasks (observer, reflector, episodic) that are queued or running. */
	getInFlightMemoryTasks(): MemoryTaskInfo[] {
		return this.memory.getInFlightMemoryTasks();
	}

	/** Return the latest state snapshot. */
	getState(): SerializableAgentState {
		return { ...this.currentState };
	}

	/** Set the abort flag to cancel the currently running agent. */
	abort(): void {
		this.eventBus.abort();
	}

	/**
	 * Non-streaming: run the full agent loop using generateText and return the
	 * final result. Errors are returned on the result (`finishReason: 'error'`,
	 * `error` field) rather than thrown, so callers always receive a
	 * `GenerateResult`. The streaming path (`stream()`) emits error + finish
	 * chunks instead.
	 */
	async generate(
		input: AgentMessage[] | string,
		options?: RunOptions & ExecutionOptions,
	): Promise<GenerateResult> {
		const abortScope = this.eventBus.createAbortScope(options?.abortSignal);
		let list: AgentMessageList | undefined = undefined;
		try {
			const sink = new GenerateSink(this.createRunServices());
			// initRun runs inside the root span (not before it) so the history-load
			// and eager-input-persist memory spans it creates nest under
			// `<agent>.generate` instead of starting as detached root spans.
			const { result: rawResult, list: builtList } = await this.telemetry.withRootSpan(
				'generate',
				options,
				this.runId,
				async () => {
					const initializedList = await this.initRun(input, options);
					list = initializedList;
					const result = await this.runAgentLoop<GenerateResult>(
						{ list: initializedList, options, abortScope, isFreshRun: true },
						sink,
					);
					return { result, list: initializedList };
				},
			);
			list = builtList;
			return this.finalizeGenerate(rawResult, list);
		} catch (error) {
			const isAbort = abortScope.isAborted;
			this.updateState({ status: isAbort ? 'cancelled' : 'failed' });
			if (isAbort) {
				// Durably save the turn-so-far so a cancelled run still leaves its assistant
				// work in memory (mirrors the suspend-time save). Best-effort.
				if (list) await this.memory.persistTurnDelta(list, options);
			} else {
				this.eventBus.emit({ type: AgentEvent.Error, message: String(error), error });
			}
			await this.cleanupRun();
			await this.telemetry.flush(options);
			return {
				runId: this.runId,
				messages: list?.responseDelta() ?? [],
				finishReason: 'error',
				error,
				getState: () => this.getState(),
			};
		} finally {
			abortScope.dispose();
		}
	}

	/** Streaming: run the agent loop using streamText, yielding chunks in real time. */
	async stream(
		input: AgentMessage[] | string,
		options?: RunOptions & ExecutionOptions,
	): Promise<StreamResult> {
		const abortScope = this.eventBus.createAbortScope(options?.abortSignal);
		// initRun runs inside startStream's root span (not before it) so the
		// history-load and eager-input-persist memory spans it creates nest
		// under `<agent>.stream` instead of starting as detached root spans.
		// A failure there now surfaces through the same async error path as a
		// loop failure (startStreamSession's catch), rather than a synchronous
		// makeErrorStream — which also means cleanupRun/flushTelemetry now run
		// on an init failure too, where they previously didn't.
		return await Promise.resolve({
			runId: this.runId,
			stream: this.startStream({ input, options, abortScope }),
			getState: () => this.getState(),
		});
	}

	/**
	 * Resume a suspended tool call with arbitrary data.
	 * Restores the suspended run state, passes pending tool calls into the loop
	 * as pending tool calls, and delegates to the same generate/stream loop used for fresh runs.
	 *
	 * - `'generate'` — runs the generate loop after tool execution, returns `GenerateResult`.
	 * - `'stream'` — runs the stream loop after tool execution, returns `StreamResult`.
	 */
	async resume(
		method: 'generate',
		data: unknown,
		options: ResumeOptions & ExecutionOptions,
	): Promise<GenerateResult>;
	async resume(
		method: 'stream',
		data: unknown,
		options: ResumeOptions & ExecutionOptions,
	): Promise<StreamResult>;
	async resume(
		method: 'generate' | 'stream',
		data: unknown,
		options: ResumeOptions & ExecutionOptions,
	): Promise<GenerateResult | StreamResult> {
		this.runId = options.runId;
		const { state, list, resumeData } = await this.prepareToolResume(data, options);
		let abortScope: AgentAbortScope | undefined;
		let resumeClaimed = false;
		let resumeAdmitted = false;

		try {
			// Merge persisted execution options with fresh caller options
			const {
				runId: _rid,
				toolCallId: _tcid,
				onResumeClaimed: _onResumeClaimed,
				continuationInstruction,
				hostMetadata,
				...callerExecOptions
			} = options;
			const mergedExecOptions = mergeResumeExecutionOptions(state, callerExecOptions);

			const claimed = await this.runState.claimResume(this.runId, state);
			if (!claimed) {
				throw new StaleResumeError(`Run ${this.runId} is not suspended. Cannot resume.`);
			}
			resumeClaimed = true;
			const resumeOptions: RuntimeExecutionOptions = {
				persistence: mergeResumePersistence(state.persistence, hostMetadata),
				...mergedExecOptions,
			};
			this.updateState({ persistence: resumeOptions.persistence });
			await options.onResumeClaimed?.();
			resumeAdmitted = true;

			abortScope = this.eventBus.createAbortScope(resumeOptions.abortSignal);
			const activeAbortScope = abortScope;

			const pendingResume: PendingResume = {
				pendingToolCalls: state.pendingToolCalls,
				resumeToolCallId: options.toolCallId,
				resumeData,
			};

			await this.prepareResumeMemory(list, state.persistence);
			if (continuationInstruction) {
				list.setToolContinuation(options.toolCallId, continuationInstruction);
			}
			if (isCancellation(resumeData)) list.clearToolContinuationInstruction();

			const ctx: LoopContext = {
				list,
				options: resumeOptions,
				abortScope: activeAbortScope,
				pendingResume,
			};
			if (method === 'generate') return await this.generateResumedRun(ctx);
			return this.createResumedStream(ctx);
		} catch (error) {
			if (resumeClaimed && !resumeAdmitted) {
				const suspendedState = { ...state, persistence: this.currentState.persistence };
				await this.runState.suspend(this.runId, suspendedState);
				this.updateState(suspendedState);
				throw error;
			}
			return await this.handleResumeFailure(method, error, abortScope, resumeClaimed);
		}
	}

	/** Resume a user pause without settling or replaying a tool call. */
	async resumePaused(
		options: Omit<ResumeOptions, 'toolCallId'> & ExecutionOptions,
	): Promise<StreamResult> {
		this.runId = options.runId;
		const state = await this.runState.resume(this.runId);
		if (state?.finishReason !== 'paused' || Object.keys(state.pendingToolCalls).length) {
			throw new StaleResumeError('This run is not paused');
		}
		if (options.hostMetadata !== undefined && !state.persistence) {
			throw new Error('Cannot update host metadata without persistence');
		}
		const { runId: _runId, hostMetadata, onResumeClaimed, ...executionOptions } = options;
		const resumeOptions: RuntimeExecutionOptions = {
			...mergeResumeExecutionOptions(state, executionOptions),
			persistence: mergeResumePersistence(state.persistence, hostMetadata),
		};
		const list = await this.restoreCheckpointMessages(state);
		if (!(await this.runState.claimResume(this.runId, state))) {
			throw new StaleResumeError('This run has already resumed');
		}
		this.updateState({
			status: 'running',
			finishReason: undefined,
			persistence: resumeOptions.persistence,
		});
		const abortScope = this.eventBus.createAbortScope(resumeOptions.abortSignal);
		try {
			await onResumeClaimed?.();
			await this.prepareResumeMemory(list, state.persistence);
			return this.createResumedStream({ list, options: resumeOptions, abortScope });
		} catch (error) {
			abortScope.dispose();
			// No task action has started. Keep the checkpoint available for a retry.
			const suspendedState = { ...state, persistence: resumeOptions.persistence };
			await this.runState.suspend(this.runId, suspendedState);
			this.updateState(suspendedState);
			throw error;
		}
	}

	/**
	 * Durable-log RFC (resilience phase): re-drive a run from a `running`-status
	 * step checkpoint after a process crash. Unlike resume(), there is no
	 * pending tool call to settle — the checkpoint was written at a step
	 * boundary — so the loop re-enters directly at the next model call.
	 * `contextNotes` are appended as user messages before the model call: the
	 * host uses them to surface interrupted tool calls ("effect unverified —
	 * verify before retrying") and undrained steering corrections recovered
	 * from its durable event log. Tool calls are never re-executed mechanically.
	 */
	async crashResume(
		options: { runId: string; contextNotes?: string[] } & ExecutionOptions,
	): Promise<StreamResult> {
		this.runId = options.runId;
		const state = await this.loadStepCheckpoint();

		const list = await this.restoreCheckpointMessages(state);

		let abortScope: AgentAbortScope | undefined;
		try {
			const { runId: _rid, contextNotes, ...callerExecOptions } = options;
			const resumeOptions: RuntimeExecutionOptions = {
				persistence: state.persistence,
				...mergeResumeExecutionOptions(state, callerExecOptions),
				initialUsage: state.usage,
			};

			for (const note of contextNotes ?? []) {
				list.addInput([{ role: 'user', content: [{ type: 'text', text: note }] }]);
			}

			abortScope = this.eventBus.createAbortScope(resumeOptions.abortSignal);
			const activeAbortScope = abortScope;

			await this.prepareResumeMemory(list, state.persistence);

			return this.createResumedStream({
				list,
				options: resumeOptions,
				abortScope: activeAbortScope,
			});
		} catch (error) {
			const isAbort = abortScope?.isAborted ?? false;
			abortScope?.dispose();
			this.updateState({ status: isAbort ? 'cancelled' : 'failed' });
			if (!isAbort) {
				this.eventBus.emit({ type: AgentEvent.Error, message: String(error), error });
			}
			return { runId: this.runId, stream: makeErrorStream(error), getState: () => this.getState() };
		}
	}

	// --- Private ---

	private async prepareToolResume(data: unknown, options: ResumeOptions & ExecutionOptions) {
		const state = await this.runState.resume(this.runId);
		if (!state) {
			throw new StaleResumeError(`No suspended run found for runId: ${this.runId}`);
		}

		if (options.continuationInstruction && Object.keys(state.pendingToolCalls).length !== 1) {
			throw new Error('Refreshing history on resume requires one pending tool call');
		}
		const toolCall = state.pendingToolCalls[options.toolCallId];
		if (!toolCall) {
			throw new StaleResumeError(`No tool call found for toolCallId: ${options.toolCallId}`);
		}
		if (options.hostMetadata !== undefined && !state.persistence) {
			throw new Error('Cannot update host metadata without persistence');
		}

		const list = await this.restoreCheckpointMessages(state);

		// A suspended call can name a tool from the tool catalog directly, for example from an
		// older conversation. Accept any registered deferred tool.
		const tool =
			resolveToolForCall(
				buildToolMap(this.context.getCurrentTools(state.persistence)),
				toolCall.toolName,
				toolCall.input,
			) ?? this.toolCatalog?.getTool(toolCall.toolName, toolCall.input);
		if (!tool) throw new Error(`Tool ${toolCall.toolName} not found`);

		const resumeSchema = toolCall.suspended ? toolCall.resumeSchema : tool.resumeSchema;
		const resumeData = await parseResumeData(data, resumeSchema);
		return { state, list, resumeData };
	}

	private async handleResumeFailure(
		method: 'generate' | 'stream',
		error: unknown,
		abortScope: AgentAbortScope | undefined,
		resumeClaimed: boolean,
	): Promise<GenerateResult | StreamResult> {
		const isAbort = abortScope?.isAborted ?? false;
		abortScope?.dispose();
		if (error instanceof StaleResumeError) throw error;

		this.updateState({ status: isAbort ? 'cancelled' : 'failed' });
		if (!isAbort) {
			this.eventBus.emit({ type: AgentEvent.Error, message: String(error), error });
		}
		if (resumeClaimed) await this.cleanupRun();
		if (method === 'generate') {
			return {
				runId: this.runId,
				messages: [],
				finishReason: 'error' as const,
				error,
				getState: () => this.getState(),
			};
		}
		return { runId: this.runId, stream: makeErrorStream(error), getState: () => this.getState() };
	}

	private async restoreCheckpointMessages(
		state: SerializableAgentState,
	): Promise<AgentMessageList> {
		const list = AgentMessageList.deserialize(state.messageList, this.config.memoryClock);
		await hydrateFileParts(list.messages(), this.config.fileStore, {
			threadId: state.persistence?.threadId,
		});
		return list;
	}

	private async prepareResumeMemory(
		list: AgentMessageList,
		persistence: AgentPersistenceOptions | undefined,
	): Promise<void> {
		await this.ensureModelCost();

		await this.memory.setListObservationLogMemory(list, persistence);
		// The mask boundary is runtime-only state: re-derive it from the
		// persisted cursor so a run that compacted mid-run before suspending
		// does not resume with the full pre-compaction window.
		await this.memory.applyObservationMask(list, persistence);
	}

	private async generateResumedRun(ctx: LoopContext): Promise<GenerateResult> {
		const sink = new GenerateSink(this.createRunServices());
		this.startTitleGeneration(ctx.list, ctx.options);
		const rawResult = await this.telemetry.withRootSpan(
			'generate',
			ctx.options,
			this.runId,
			async () => await this.runAgentLoop<GenerateResult>(ctx, sink),
		);
		try {
			return this.finalizeGenerate(rawResult, ctx.list);
		} finally {
			ctx.abortScope.dispose();
		}
	}

	private createResumedStream(ctx: LoopContext): StreamResult {
		return {
			runId: this.runId,
			stream: this.startStream(ctx),
			getState: () => this.getState(),
		};
	}

	private async loadStepCheckpoint(): Promise<SerializableAgentState> {
		const state = await this.runState.loadForCrashResume(this.runId);
		if (!state) throw new Error(`No checkpoint found for runId: ${this.runId}`);
		if (state.status !== 'running') {
			throw new Error(
				`Checkpoint for runId ${this.runId} has status '${state.status}' — crashResume only accepts step checkpoints; use resume() for suspended runs`,
			);
		}
		// A claimed HITL resume also persists as 'running' but still carries its
		// pending tool calls; re-driving it would skip settling them. Step
		// checkpoints are always written with empty pendingToolCalls.
		if (Object.keys(state.pendingToolCalls).length > 0) {
			throw new Error(
				`Checkpoint for runId ${this.runId} has pending tool calls — crashResume only accepts step checkpoints`,
			);
		}
		return state;
	}

	/**
	 * Build an AgentMessageList for the current turn:
	 * - Loads memory history (if configured) and adds as historySet
	 * - Adds raw input (custom messages preserved) as inputSet
	 *
	 * The system prompt is NOT stored in the list; list.forLlm(instructions)
	 * prepends it at every LLM call site.
	 */
	private async buildMessageList(
		input: AgentMessage[],
		options?: RunOptions & ExecutionOptions,
	): Promise<AgentMessageList> {
		const list = new AgentMessageList(this.config.memoryClock);
		await this.memory.loadInto(list, options);
		// Before the input, so a new tool catalog list reads at the start of the user's turn.
		this.context.synchronizeToolCatalog(list);
		list.addInput(input);

		// Persist input now (after history load, so the prompt isn't polluted) so it
		// survives an abort or abandoned HITL suspend that never reaches finishComplete.
		// Best-effort: persistInputMessages swallows failures — the end-of-turn save
		// is authoritative for completed turns, so this must not abort the turn.
		await this.memory.persistInputMessages(list, options);

		// Hydrate after the eager persist so stored input stays reference-only.
		await hydrateFileParts(list.messages(), this.config.fileStore, {
			threadId: options?.persistence?.threadId,
		});

		return list;
	}

	/**
	 * Common setup for generate() and stream(): reset abort state, transition to running,
	 * emit AgentStart, fetch model cost, normalize input, and build the message list.
	 * Throws if buildMessageList fails; callers catch and handle the error.
	 */
	private async initRun(
		input: AgentMessage[] | string,
		options?: RunOptions & ExecutionOptions,
	): Promise<AgentMessageList> {
		this.updateState({
			status: 'running',
			persistence: options?.persistence,
		});
		this.eventBus.emit({ type: AgentEvent.AgentStart });
		await this.ensureModelCost();
		const normalizedInput = normalizeInput(input);
		incrementMessageCount(options?.executionCounter);
		const list = await this.buildMessageList(normalizedInput, options);
		this.startTitleGeneration(list, options);
		return list;
	}

	/**
	 * Post-loop finalization for generate: apply cost, set model id, roll up sub-agent usage,
	 * transition to success, and emit AgentEnd. Returns the finalized result.
	 */
	private finalizeGenerate(result: GenerateResult, list: AgentMessageList): GenerateResult {
		result.runId = this.runId;
		result.usage = this.applyCost(result.usage);
		result.model = this.modelIdString;
		if (!result.pendingSuspend?.length && result.finishReason !== 'paused') {
			this.updateState({ status: 'success', messageList: list.serialize() });
			this.eventBus.emit({ type: AgentEvent.AgentEnd, messages: result.messages });
		}
		return { ...result, getState: () => this.getState() };
	}

	private buildAiSdkOptions(
		toolMap: Map<string, BuiltTool>,
		options?: ExecutionOptions,
	): {
		telemetry?: TelemetryOptions;
		toolChoice?: 'none';
		headers?: Record<string, string>;
		repairToolCall?: ToolCallRepairFunction<NoInfer<ToolSet>>;
		onStepStart?: ExecutionOptions['onStepStart'];
		onStepEnd?: ExecutionOptions['onStepEnd'];
	} {
		return {
			...this.telemetry.buildTelemetryOptions(options),
			...(options?.toolsEnabled === false ? { toolChoice: 'none' as const } : {}),
			...buildFunctionIdHeaders(this.config.functionId),
			...(options?.onStepStart ? { onStepStart: options.onStepStart } : {}),
			...(options?.onStepEnd ? { onStepEnd: options.onStepEnd } : {}),
			repairToolCall: async (options) => {
				return await fixToolCall(
					{
						toolCall: options.toolCall,
						error: options.error,
					},
					toolMap,
				);
			},
		};
	}

	/** Throw (and mark the run cancelled) if the abort scope has fired. */
	private assertNotAborted(abortScope: AgentAbortScope): void {
		if (abortScope.isAborted) {
			this.updateState({ status: 'cancelled' });
			throw createAbortError('Agent run was aborted');
		}
	}

	/** Build the shared services the output sinks call into for terminal concerns. */
	private createRunServices(): RunServices {
		return {
			runId: this.runId,
			modelId: this.modelIdString,
			applyCost: (usage) => this.applyCost(usage),
			saveToMemory: async (list, options) => await this.memory.saveToMemory(list, options),
			flushTelemetry: async (options) => await this.telemetry.flush(options),
			cleanupRun: async () => await this.cleanupRun(),
			updateState: (patch) => this.updateState(patch),
			emitAgentEnd: (messages) => this.eventBus.emit({ type: AgentEvent.AgentEnd, messages }),
			getState: () => this.getState(),
		};
	}

	/**
	 * Starts the thread-title call when the run starts, beside the agent loop. The
	 * title then does not depend on how the turn ends, and a long turn shows its
	 * title while it runs. The input is already stored, so the thread exists.
	 * Resumed runs call it too: the call does nothing when the thread has a title.
	 */
	private startTitleGeneration(
		list: AgentMessageList,
		options: (RunOptions & ExecutionOptions) | undefined,
	): void {
		if (!this.config.titleGeneration || !options?.persistence?.threadId || !this.config.memory) {
			return;
		}
		const titlePromise = generateThreadTitle({
			memory: this.config.memory,
			threadId: options.persistence.threadId,
			resourceId: options.persistence.resourceId,
			titleConfig: this.config.titleGeneration,
			telemetry: this.telemetry.resolve(options),
			agentModel: this.config.model,
			modelFetch: this.config.modelFetch,
			functionId: this.config.functionId,
			turnDelta: list.turnDelta(),
			...(options.titleText !== undefined ? { titleText: options.titleText } : {}),
			executionCounter: options.executionCounter,
			onSideCallUsage: options.onSideCallUsage,
			onThreadTitle: options.onThreadTitle,
			promptCaching: this.config.promptCaching,
		});
		this.backgroundTasks.track(titlePromise);
		this.titleTask = titlePromise;
	}

	/** With `titleGeneration.sync`, waits for the title call of this run to settle. */
	private async settleTitle(): Promise<void> {
		if (this.config.titleGeneration?.sync && this.titleTask) await this.titleTask;
	}

	/**
	 * Single agentic loop shared by generate and stream. The `sink` adapts the
	 * loop to its output channel: running the LLM call, emitting tool-batch
	 * results, and producing the terminal result for suspension / completion.
	 *
	 * Aborts throw `Agent run was aborted` (checked at the loop top, after the
	 * model call, and after each tool batch); model and tool-batch errors
	 * propagate. Callers (generate's try/catch, the stream session) translate
	 * those throws into their terminal contract.
	 */
	private async runAgentLoop<T>(ctx: LoopContext, sink: RunOutputSink<T>): Promise<T> {
		this.loopList = ctx.list;
		try {
			return await this.runAgentLoopBody(ctx, sink);
		} finally {
			// Do not let a finished run's messages leak into a later run's tool catalog.
			if (this.loopList === ctx.list) this.loopList = undefined;
		}
	}

	private async runAgentLoopBody<T>(ctx: LoopContext, sink: RunOutputSink<T>): Promise<T> {
		const { prepared, state } = await this.prepareLoop(ctx);
		if (prepared.pendingResume) {
			const settlement = await this.resumePendingTools(
				prepared,
				sink,
				state,
				prepared.pendingResume,
			);
			if (settlement.suspended) return settlement.result;
		}

		for (; state.iterationCount < state.maxIterations; state.iterationCount++) {
			const hasInput = await this.consumeAdditionalInput(prepared, sink, state);
			// A guardrail stop is terminal. The boundary above fired with
			// canContinue: false, so the consumer released queued input instead of
			// consuming it. End the run even if a consumer still returned messages.
			if (state.guardrailStop) break;
			if (state.reachedStopCondition && !hasInput) break;
			this.assertNotAborted(prepared.abortScope);
			if (await prepared.options?.shouldPause?.()) {
				await this.persistSuspension(
					{},
					prepared.options,
					prepared.list,
					state.totalUsage,
					state.maxIterations,
					state.iterationCount,
					'paused',
				);
				this.assertNotAborted(prepared.abortScope);
				return await sink.finishSuspended({
					suspendRunId: this.runId,
					list: prepared.list,
					usage: state.totalUsage,
					suspensions: [],
					finishReason: 'paused',
				});
			}
			state.reachedStopCondition = false;
			const settlement = await this.runLoopIteration(prepared, sink, state);
			if (settlement.suspended) return settlement.result;
			if (state.reachedStopCondition && !prepared.options?.onInputBoundary) break;
		}

		if (state.iterationCount >= state.maxIterations) {
			await this.consumeAdditionalInput(prepared, sink, state);
		}
		if (!state.reachedStopCondition && state.iterationCount >= state.maxIterations) {
			state.lastFinishReason = 'max-iterations';
		}
		// A final tool batch may have no next model call. Exclude masked results from the saved size.
		ctx.list.clearUnseenToolHosts();
		return await sink.finishComplete({
			list: ctx.list,
			options: ctx.options,
			finishReason: state.lastFinishReason,
			usage: state.totalUsage,
			structuredOutput: state.structuredOutput,
			guardrail: state.guardrailStop,
		});
	}

	private async consumeAdditionalInput<T>(
		ctx: PreparedLoopContext,
		sink: RunOutputSink<T>,
		state: LoopState,
	): Promise<boolean> {
		const receive = ctx.options?.onInputBoundary;
		if (!receive || state.lastFinishReason === 'error') return false;
		this.assertNotAborted(ctx.abortScope);
		await sink.inputBoundary?.(ctx.abortScope.signal);
		this.assertNotAborted(ctx.abortScope);
		const messages = await receive({
			messages: sanitizeOffloadedToolResultsForMemory(ctx.list.turnDelta()),
			lastCreatedAt: ctx.list.messages().at(-1)?.createdAt.getTime() ?? 0,
			completing: state.reachedStopCondition,
			// A guardrail stop is terminal: queued input must be released for the
			// next run, not consumed into a run that makes no more model calls.
			canContinue: state.iterationCount < state.maxIterations && !state.guardrailStop,
		});
		// Only committed input enters the live list. Its IDs and timestamps stay stable.
		ctx.list.addInput(messages);
		for (const message of messages) await sink.emitInput?.(message);
		this.assertNotAborted(ctx.abortScope);
		if (messages.length > 0) {
			state.structuredOutput = undefined;
			await hydrateFileParts(ctx.list.messages(), this.config.fileStore, {
				threadId: ctx.options?.persistence?.threadId,
			});
		}
		return messages.length > 0;
	}

	private async prepareLoop(ctx: LoopContext): Promise<{
		prepared: PreparedLoopContext;
		state: LoopState;
	}> {
		const { list, options } = ctx;
		// This note reaches the model but is not stored in conversation history.
		list.mcpConnectionNote = formatMcpConnectionNote(this.config.mcpConnectionFailures ?? []);

		const runTelemetry = this.telemetry.resolve(options);
		const staticContext = this.context.buildStaticLoopContext({
			...options,
			persistence: options?.persistence,
		});
		const instructionProviderOptions = this.context.buildInstructionProviderOptions();
		const state: LoopState = {
			totalUsage: options?.initialUsage,
			lastFinishReason: 'stop',
			structuredOutput: undefined,
			maxIterations: options?.maxIterations ?? MAX_LOOP_ITERATIONS,
			iterationCount: options?.iterationCount ?? 0,
			reachedStopCondition: false,
		};
		return {
			prepared: {
				...ctx,
				runTelemetry,
				staticContext,
				instructionProviderOptions,
				acceptedInputIds: new Set(
					ctx.isFreshRun ? [] : list.inputDelta().map((message) => message.id),
				),
			},
			state,
		};
	}

	private getRejectableInputIds(ctx: PreparedLoopContext): string[] {
		const inputMessages = new Set(
			ctx.list.inputDelta().filter((message) => !ctx.acceptedInputIds.has(message.id)),
		);
		const inputIds = new Set([...inputMessages].map((message) => message.id));
		const hasFiles = [...inputMessages].some(
			(message) =>
				'role' in message &&
				message.role === 'user' &&
				Array.isArray(message.content) &&
				message.content.some((part) => part.type === 'file' && part.data !== undefined),
		);
		if (!hasFiles) return [];
		if (
			ctx.list.messages().some((message) => !inputMessages.has(message) && inputIds.has(message.id))
		)
			return [];
		return [...inputIds];
	}

	private buildToolBatchContext(
		ctx: PreparedLoopContext,
		toolMap: Map<string, BuiltTool>,
	): ToolBatchContext {
		return {
			toolMap,
			list: ctx.list,
			runId: this.runId,
			persistence: ctx.options?.persistence,
			telemetry: ctx.runTelemetry,
			executionCounter: ctx.options?.executionCounter,
			guardrails: ctx.options?.guardrails,
			approvalContext: ctx.options?.approvalContext,
			hostContext: ctx.options?.hostContext,
			abortSignal: ctx.abortScope.signal,
			isAborted: () => ctx.abortScope.isAborted,
		};
	}

	private async resumePendingTools<T>(
		ctx: PreparedLoopContext,
		sink: RunOutputSink<T>,
		state: LoopState,
		pendingResume: PendingResume,
	): Promise<ToolBatchSettlement<T>> {
		const { toolMap } = await this.context.buildToolLoopContext(
			ctx.staticContext.aiProviderTools,
			ctx.options?.persistence,
			ctx.options?.executionCounter,
			ctx.list,
		);
		const batch = await this.toolExecutor.iteratePendingToolCallsConcurrent({
			...this.buildToolBatchContext(ctx, toolMap),
			pendingResume,
		});
		const settlement = await this.finishToolBatch(
			ctx,
			sink,
			state,
			batch,
			toolMap,
			state.iterationCount,
			true,
		);
		if (settlement.suspended) return settlement;
		// Save the resumed results before the next model call, so a reader of memory during
		// the rest of the turn sees them settled, such as the user's answers in a question card.
		await this.memory.persistTurnDelta(ctx.list, ctx.options);
		if (ctx.list.hasToolContinuation(pendingResume.resumeToolCallId)) {
			await this.memory.refreshHistoryForContinuation(ctx.list, ctx.options, ctx.abortScope.signal);
			this.assertNotAborted(ctx.abortScope);
			ctx.list.completeToolContinuation(pendingResume.resumeToolCallId);
		}
		// Resumed tool results form a new observation boundary before the next model call.
		await this.memory.maybeObserveMidRun(ctx.list, ctx.options);
		if (resumedTurnEnds(ctx.list.messages(), pendingResume.resumeToolCallId, toolMap)) {
			state.lastFinishReason = 'stop';
			state.reachedStopCondition = true;
		}
		return settlement;
	}

	private async runLoopIteration<T>(
		ctx: PreparedLoopContext,
		sink: RunOutputSink<T>,
		state: LoopState,
	): Promise<ToolBatchSettlement<T>> {
		this.assertNotAborted(ctx.abortScope);
		this.eventBus.emit({ type: AgentEvent.TurnStart });
		// Load the files of tool results from the last step.
		await hydrateFileParts(ctx.list.messages(), this.config.fileStore, {
			threadId: ctx.options?.persistence?.threadId,
		});
		const { toolMap, modelCallContext, skillUpdates } = await this.prepareModelCall(ctx);
		for (const update of skillUpdates) {
			await sink.emitMessage?.(update);
		}
		const turn = await this.callModelWithRetries(ctx, sink, state, modelCallContext);
		// A guardrail refused the call. Usage from any discarded empty attempt
		// is already folded in; end the run without a new model turn.
		if (!turn) {
			state.lastFinishReason = 'guardrail';
			state.reachedStopCondition = true;
			return { suspended: false };
		}
		this.assertNotAborted(ctx.abortScope);
		ctx.list.clearToolContinuationInstruction();
		// Before the response joins the list, so the measurement matches the request.
		await this.memory.recordModelCallUsage(ctx.list, turn.usage);
		ctx.list.clearUnseenToolHosts();
		for (const message of ctx.list.inputDelta()) ctx.acceptedInputIds.add(message.id);

		state.lastFinishReason = turn.finishReason;
		if (!isReasoningOnlyStop(turn)) ctx.list.addResponse(turn.newMessages);
		// Drop retained stream text only after the response is in the list.
		sink.onTurnFolded?.();

		if (turn.aiFinishReason !== 'tool-calls') {
			if (turn.errorReason) {
				const { message } = turn.errorReason;
				throw turn.aiFinishReason === 'length'
					? new OutputLimitReachedError(message, modelCallContext.outputLimit)
					: new Error(message);
			}
			state.structuredOutput = turn.structuredOutput;
			this.emitTurnEnd(turn.newMessages, extractSettledToolCalls(turn.newMessages));
			state.reachedStopCondition = true;
			return { suspended: false };
		}

		const batch = await this.toolExecutor.iterateToolCallsConcurrent({
			...this.buildToolBatchContext(ctx, toolMap),
			toolCalls: turn.toolCalls,
		});
		const settlement = await this.finishToolBatch(
			ctx,
			sink,
			state,
			batch,
			toolMap,
			state.iterationCount + 1,
		);
		if (settlement.suspended) return settlement;
		const stop = endsTurn(batch, toolMap);
		await this.completeToolTurn(ctx, state, turn, { stepCheckpoint: !stop });
		if (stop) {
			state.lastFinishReason = 'stop';
			state.reachedStopCondition = true;
		}
		return settlement;
	}

	private async prepareModelCall(ctx: PreparedLoopContext) {
		const { list, options, abortScope, staticContext } = ctx;
		const tools = await this.context.buildToolLoopContext(
			staticContext.aiProviderTools,
			options?.persistence,
			options?.executionCounter,
			list,
		);
		const hostVolatileInstructions = await this.resolveVolatileInstructions(options?.persistence);
		const skillUpdates = await this.addSkillUpdates(ctx);
		await this.addContextCues(ctx);
		const prompt = this.context.buildModelPrompt({
			list,
			tools,
			instructionProviderOptions: ctx.instructionProviderOptions,
			providerOptions: staticContext.providerOptions,
			hostVolatileInstructions,
		});
		const modelCallContext: ModelCallContext = {
			model: staticContext.model,
			system: prompt.system,
			messages: prompt.messages,
			abortSignal: abortScope.signal,
			// Provider tools are also needed to replay their earlier calls and results.
			hasTools: tools.hasTools,
			aiTools: prompt.aiTools,
			reasoning: staticContext.reasoning,
			providerOptions: prompt.providerOptions,
			outputSpec: staticContext.outputSpec,
			maxOutputTokens: staticContext.maxOutputTokens,
			outputLimit: staticContext.outputLimit,
			aiSdkOptions: this.buildAiSdkOptions(tools.toolMap, options),
			onInputRejected: this.createInputRejectionHandler(ctx),
			onToolInputStart: this.createWorkspacePrewarmHandler(tools.toolMap),
		};

		return { toolMap: tools.toolMap, modelCallContext, skillUpdates };
	}

	/**
	 * Tell the model when a skill it loaded changed or became unavailable since
	 * it last saw it. Each note records the hash it announces, so the note is not
	 * sent again. Only loads that the model can still see are checked. When
	 * compaction hid a load, the model must call `load_skill` again, and that call
	 * returns the current state.
	 */
	private async addSkillUpdates(ctx: PreparedLoopContext): Promise<CustomAgentMessage[]> {
		const source = this.config.skillSource;
		const shouldCheck = source?.shouldAppendSkillUpdates;
		if (!source || !shouldCheck) return [];
		const seenVersions = detectSeenSkillVersions(ctx.list.llmVisibleMessages());
		const updates: CustomAgentMessage[] = [];
		for (const [skillId, seen] of seenVersions) {
			if (!shouldCheck(skillId)) continue;
			const entry = source.registry.skills.find((skill) => skill.id === skillId);
			const current = entry?.hash ?? null;
			// An older load result without a hash line cannot show a change.
			if (current === seen || (seen === undefined && current !== null)) continue;
			const label = JSON.stringify(entry?.name ?? skillId);
			const id = JSON.stringify(skillId);
			if (!entry) {
				updates.push(
					skillUpdateMessage({
						skillId,
						version: null,
						change: 'unavailable',
						content: `Skill ${label} (id ${id}) is no longer available. Do not follow its earlier instructions or reference content.`,
					}),
				);
				continue;
			}
			const restored = seen === null;
			let skill: RuntimeSkillContent | null = null;
			if (source.includeSkillContentInUpdates) {
				// Same lazy setup as load_skill.
				await source.prepare?.();
				skill = await source.loadSkill(skillId);
			}
			const intro = restored
				? `Skill ${label} (id ${id}) is available again.`
				: `Skill ${label} (id ${id}) changed.`;
			const content = skill
				? `${intro} Use these instructions in place of the earlier copy.\n\n${formatLoadedSkill(skill, entry, source.registry)}`
				: restored
					? `${intro} Load it with load_skill before you follow it.`
					: `Skill ${label} (id ${id}) changed after you loaded it. Load it again with load_skill before you follow it. Do not use the earlier copy.`;
			updates.push(
				skillUpdateMessage({
					skillId,
					version: entry.hash,
					name: entry.name,
					change: restored ? 'restored' : 'updated',
					content,
				}),
			);
		}
		if (updates.length > 0) ctx.list.addInput(updates);
		return updates;
	}

	/** Prepare the workspace while the model streams the input of a tool that uses it. */
	private createWorkspacePrewarmHandler(
		toolMap: Map<string, BuiltTool>,
	): ModelCallContext['onToolInputStart'] {
		const prewarm = this.config.prewarmWorkspace;
		if (!prewarm) return undefined;
		return (toolName) => {
			if (!toolMap.get(toolName)?.requiresWorkspace) return;
			try {
				prewarm();
			} catch (error) {
				// Best effort: the tool call prepares the workspace itself if this fails.
				logger.warn('Failed to start preparing the workspace', {
					runId: this.runId,
					toolName,
					error,
				});
			}
		};
	}

	private createInputRejectionHandler(
		ctx: PreparedLoopContext,
	): ModelCallContext['onInputRejected'] {
		const messageIds = this.getRejectableInputIds(ctx);
		if (messageIds.length === 0) return undefined;
		return async () => {
			if (ctx.abortScope.isAborted) return;
			await this.memory.discardRejectedInput(ctx.list, messageIds, ctx.options);
			this.updateState({ messageList: ctx.list.serialize() });
		};
	}

	private async callModelWithRetries<T>(
		ctx: PreparedLoopContext,
		sink: RunOutputSink<T>,
		state: LoopState,
		modelCallContext: ModelCallContext,
	): Promise<ModelTurnResult | undefined> {
		const guardrails = GuardrailRunner.from(ctx.options?.guardrails);
		const callModel = async (): Promise<ModelTurnResult | undefined> => {
			// Before-model check: the stored user text. A redact rewrites that text
			// on the stored message and in the model copy. A file label or
			// observation note stays on the model copy and is not saved.
			// Content hooks run once for that message. A later step and an
			// empty-turn retry reuse the result. A spend check still runs
			// before every model call.
			const storedTextParts = ctx.list.lastUserTextParts();
			const userInput =
				storedTextParts !== undefined && storedTextParts.length > 0
					? storedTextParts.join('')
					: undefined;
			const userMessageId = ctx.list.lastUserMessageId();
			const contentChecked =
				userMessageId !== undefined && userMessageId === state.checkedUserMessageId;
			const guardCtx = guardrails?.modelCallContext('turn', this.modelIdString, userInput);
			if (guardrails && guardCtx) {
				const checkingInput = !contentChecked && guardrails.hasBeforeModelHooks;
				if (checkingInput) await sink.emitModelCheck?.('input', 'start');
				let stop: GuardrailStop | undefined;
				try {
					stop = await guardrails.before(
						guardCtx,
						contentChecked ? { contentChecked: true } : undefined,
					);
				} finally {
					if (checkingInput) await sink.emitModelCheck?.('input', 'end');
				}
				if (!contentChecked && userMessageId !== undefined) {
					state.checkedUserMessageId = userMessageId;
				}
				if (stop) {
					state.guardrailStop = stop;
					return undefined;
				}
				if (
					storedTextParts !== undefined &&
					storedTextParts.length > 0 &&
					guardCtx.input !== userInput
				) {
					const text = String(guardCtx.input);
					modelCallContext.messages = withStoredUserText(
						modelCallContext.messages,
						storedTextParts,
						text,
					);
					ctx.list.replaceLastUserMessageText(text);
					// The raw message was stored before this check. Write the
					// redacted text now, under the same message id.
					await this.memory.persistInputMessages(ctx.list, ctx.options);
				}
			}
			// An after-model guardrail may block or redact the output, so hold
			// the streamed text until the check completes.
			const buffering = guardrails?.hasAfterModelHooks === true;
			if (buffering) sink.setModelOutputBuffering?.(true);
			let turn: ModelTurnResult;
			try {
				turn = await sink.callModel(modelCallContext).catch(async (error: unknown) => {
					if (!isEncryptedReasoningRejected(error)) throw error;
					// The history holds reasoning from another org (for example after a
					// change from Gateway credits to an own key). Retry once without it.
					this.assertNotAborted(ctx.abortScope);
					await this.memory.stripRejectedReasoning(ctx.list, ctx.options);
					this.updateState({ messageList: ctx.list.serialize() });
					modelCallContext.messages = withoutEncryptedReasoning(modelCallContext.messages);
					return await sink.callModel(modelCallContext);
				});
			} catch (error) {
				// A cancellation wins over error classification: an aborted run
				// must end on the existing cancelled path, not as a guardrail stop.
				this.assertNotAborted(ctx.abortScope);
				// A host-mapped failure (e.g. a gateway 402) ends the run like a
				// guardrail stop instead of a generic error finish.
				const stop = ctx.options?.classifyModelError?.(error);
				if (stop) {
					state.guardrailStop = stop;
					if (buffering) await sink.releaseBufferedModelOutput?.({ action: 'block' });
					return undefined;
				}
				throw error;
			}
			// Price the turn before guardrails see it. The finish chunk prices
			// the summed tokens later; mergeUsage drops per-turn cost.
			turn.usage = this.applyCost(turn.usage);
			if (buffering) {
				if (guardrails && guardCtx) {
					guardCtx.input = modelOutputText(turn.newMessages);
					await sink.emitModelCheck?.('output', 'start');
					let outcome: GuardrailModelCallOutcome | undefined;
					try {
						outcome = await guardrails.after(guardCtx, turn.usage);
					} finally {
						await sink.emitModelCheck?.('output', 'end');
					}
					if (outcome && 'stop' in outcome) {
						state.guardrailStop = outcome.stop;
						await sink.releaseBufferedModelOutput?.({ action: 'block' });
						return undefined;
					}
					if (outcome && 'redacted' in outcome) {
						turn.newMessages = withModelOutputText(turn.newMessages, String(outcome.redacted));
						await sink.releaseBufferedModelOutput?.({
							action: 'redact',
							value: outcome.redacted,
						});
					} else {
						await sink.releaseBufferedModelOutput?.({ action: 'allow' });
					}
				} else {
					await sink.releaseBufferedModelOutput?.({ action: 'allow' });
				}
			} else if (guardrails && guardCtx) {
				// No after-model hooks to run (e.g. only a budget guardrail): the
				// `after` hook charges spend but never blocks or redacts.
				guardCtx.input = modelOutputText(turn.newMessages);
				await guardrails.after(guardCtx, turn.usage);
			}
			return turn;
		};
		const retryModel = async () => {
			this.assertNotAborted(ctx.abortScope);
			return await callModel();
		};

		let turn = await callModel();
		// Retry empty stop turns. Charge each attempt before checking for cancellation.
		for (let retry = 0; turn && retry < MAX_EMPTY_TURN_RETRIES && isEmptyModelTurn(turn); retry++) {
			[, turn] = await Promise.all([this.recordTurnUsage(ctx, sink, state, turn), retryModel()]);
		}
		if (!turn) return undefined;
		await this.recordTurnUsage(ctx, sink, state, turn);
		return turn;
	}

	private async recordTurnUsage<T>(
		ctx: PreparedLoopContext,
		sink: RunOutputSink<T>,
		state: LoopState,
		turn: ModelTurnResult,
	): Promise<void> {
		state.totalUsage = mergeUsage(state.totalUsage, withPromptSizeBreakdown(turn.usage));
		incrementTokenCountFromUsage(ctx.options?.executionCounter, turn.usage);
		await sink.reportUsage(state.totalUsage);
	}

	private async finishToolBatch<T>(
		ctx: PreparedLoopContext,
		sink: RunOutputSink<T>,
		state: LoopState,
		batch: ToolCallBatchResult,
		toolMap: Map<string, BuiltTool>,
		nextIteration: number,
		// Live turns emit `tool-call` with the dispatcher name (`call_tool`) straight from the AI SDK
		// stream, and hosts unwrap it from that `tool-call` chunk. A resumed stream emits only
		// `tool-result` with no preceding `tool-call`, so `resumePendingTools` unwraps results and
		// errors here (matching `suspensions` below) so consumers still see the real tool name.
		unwrapReportedToolNames = false,
	): Promise<ToolBatchSettlement<T>> {
		const { list, options, abortScope } = ctx;
		const hasPending = Object.keys(batch.pending).length > 0;
		let completed = false;
		try {
			this.assertNotAborted(abortScope);
			await sink.emitToolBatch(
				unwrapReportedToolNames
					? {
							...batch,
							results: batch.results.map((result) => reportedToolCall(toolMap, result)),
							errors: batch.errors.map((error) => reportedToolCall(toolMap, error)),
						}
					: batch,
			);
			this.assertNotAborted(abortScope);
			if (!hasPending) {
				completed = true;
				return { suspended: false };
			}
			await this.persistSuspension(
				batch.pending,
				options,
				list,
				state.totalUsage,
				state.maxIterations,
				nextIteration,
			);
			this.assertNotAborted(abortScope);
			const result = await sink.finishSuspended({
				suspendRunId: this.runId,
				list,
				usage: state.totalUsage,
				suspensions: batch.suspensions.map((suspension) => reportedToolCall(toolMap, suspension)),
			});
			this.assertNotAborted(abortScope);
			completed = true;
			return { suspended: true, result };
		} finally {
			if (!completed && hasPending) await this.cleanupFailedSuspension(ctx, batch.pending, toolMap);
		}
	}

	private async cleanupFailedSuspension(
		ctx: PreparedLoopContext,
		pending: Record<string, PendingToolCall>,
		toolMap: Map<string, BuiltTool>,
	): Promise<void> {
		await this.toolExecutor.cleanupPendingToolCalls(
			pending,
			this.buildToolBatchContext(ctx, toolMap),
			ctx.abortScope.isAborted ? 'Run aborted' : 'Parent run failed before suspension',
		);
		try {
			await this.runState.cancel(this.runId, this.getState());
		} catch {
			// Preserve the failure that interrupted suspension finalization.
		}
	}

	private async completeToolTurn(
		ctx: PreparedLoopContext,
		state: LoopState,
		turn: ModelTurnResult,
		// A step checkpoint resumes at the next model call, which a run that
		// ends here must not make.
		{ stepCheckpoint }: { stepCheckpoint: boolean },
	): Promise<void> {
		this.emitTurnEnd(turn.newMessages, extractSettledToolCalls(ctx.list.responseDelta()));
		// All tools have settled. Observe before the next call and its checkpoint.
		await this.memory.maybeObserveMidRun(ctx.list, ctx.options);
		if (stepCheckpoint && ctx.options?.stepCheckpoints) {
			await this.persistStepCheckpoint(
				ctx.list,
				state.totalUsage,
				ctx.options,
				state.maxIterations,
				state.iterationCount + 1,
			);
		}
	}

	/**
	 * Ask the context cue providers for cues and append the new ones as one
	 * message. Cues already in the visible conversation are not sent again. After
	 * compaction hides a cue, a provider can send it again.
	 */
	private async addContextCues(ctx: PreparedLoopContext): Promise<void> {
		const providers = this.config.contextCueProviders;
		if (!providers?.length) return;
		const { list, options, abortScope } = ctx;
		const messages = list.llmVisibleMessages();
		const sentCueIds = new Set(
			messages.filter(isRuntimeContextCue).flatMap((message) => message.data.cueIds),
		);
		const request = {
			messages,
			loadedSkillIds: list.loadedSkillIds(),
			sentCueIds,
			persistence: options?.persistence,
			abortSignal: abortScope.signal,
		};
		const results = await Promise.all(
			providers.map(async (provider) => {
				try {
					return await provider(request);
				} catch (error) {
					// Cues are optional guidance: a failed provider must not fail the run.
					logger.warn('Failed to resolve context cues', { runId: this.runId, error });
					return [];
				}
			}),
		);
		const cues = new Map<string, string>();
		for (const cue of results.flat()) {
			if (sentCueIds.has(cue.id) || cues.has(cue.id) || !cue.content.trim()) continue;
			cues.set(cue.id, cue.content.trim());
		}
		if (cues.size === 0) return;
		list.addInput([
			{
				type: 'custom',
				data: {
					type: 'n8n:runtime-context-cue',
					cueIds: [...cues.keys()],
					content: [...cues.values()].join('\n'),
				},
			},
		]);
	}

	private async resolveVolatileInstructions(
		persistence: AgentPersistenceOptions | undefined,
	): Promise<string | undefined> {
		try {
			return await this.config.volatileInstructionsProvider?.({ persistence });
		} catch (error) {
			logger.warn('Failed to resolve volatile agent instructions', { runId: this.runId, error });
			return undefined;
		}
	}

	/**
	 * Wire up a ReadableStream and start the stream loop in the background via the
	 * StreamSession, which owns the single shutdown / cleanup path.
	 *
	 * Accepts either an already-built `list` (resume/crashResume, which restore
	 * it from persisted state) or raw `input` (a fresh `stream()` call) — in the
	 * latter case `initRun` builds the list from inside `runLoop`, i.e. inside
	 * the telemetry root span, so its memory spans nest correctly.
	 */
	private startStream(
		ctx: (
			| { list: AgentMessageList; input?: never }
			| { list?: never; input: AgentMessage[] | string }
		) & {
			options?: RuntimeExecutionOptions;
			abortScope: AgentAbortScope;
			pendingResume?: PendingResume;
		},
	): ReadableStream<StreamChunk> {
		let sink: StreamSink | undefined;
		let list: AgentMessageList | undefined = ctx.list;
		return startStreamSession({
			eventBus: this.eventBus,
			abortScope: ctx.abortScope,
			runId: this.runId,
			options: ctx.options,
			withRootSpan: async (operation, options, runId, fn) =>
				await this.telemetry.withRootSpan(operation, options, runId, fn),
			runLoop: async (guard) => {
				this.writeMcpConnectionWarnings(guard);
				// A resumed run tries the title again when the first attempt did not store one.
				if (ctx.list) this.startTitleGeneration(ctx.list, ctx.options);
				const resolvedList = ctx.list ?? (await this.initRun(ctx.input, ctx.options));
				list = resolvedList;
				sink = new StreamSink(guard, this.createRunServices(), ctx.options);
				await this.runAgentLoop(
					{
						list: resolvedList,
						options: ctx.options,
						abortScope: ctx.abortScope,
						pendingResume: ctx.pendingResume,
						isFreshRun: ctx.list === undefined,
					},
					sink,
				);
			},
			getTerminalFinish: () => sink?.getTerminalFinish() ?? {},
			// Durably save the turn-so-far when a streaming run is aborted, so a cancelled
			// run still leaves its assistant work in memory. Fold in the text streamed for
			// the in-flight turn first — its `newMessages` are only built once the stream
			// completes, which the abort skipped, so it isn't in the list yet. No-op if
			// the run aborted before initRun finished building the list.
			persistTurnOnAbort: async () => {
				if (!list) return;
				const partial = sink?.getAbortSnapshot();
				if (partial) list.addResponse([partial]);
				await this.memory.persistTurnDelta(list, ctx.options);
			},
			flushTelemetry: async (options) => await this.telemetry.flush(options),
			cleanupRun: async () => await this.cleanupRun(),
			updateState: (status) => this.updateState({ status }),
			emitError: (error) =>
				this.eventBus.emit({ type: AgentEvent.Error, message: String(error), error }),
		});
	}

	private writeMcpConnectionWarnings(guard: StreamWriterGuard): void {
		// Surface MCP connection failures as non-fatal warnings before the
		// first LLM step. Tools from these servers were skipped during
		// build(); the run continues with the remaining tools.
		for (const failure of this.config.mcpConnectionFailures ?? []) {
			void guard.write({
				type: 'warning',
				message: failure.error,
				code: 'mcp_connection_failed',
				source: 'mcp',
				server: failure.server,
			});
		}
	}

	/**
	 * Persist a suspended run state and update the current state snapshot, and durably
	 * save the turn-so-far to thread memory so a suspended turn that is later cancelled or
	 * abandoned still leaves its assistant work behind.
	 */
	private async persistSuspension(
		pendingToolCalls: Record<string, PendingToolCall>,
		options: RuntimeExecutionOptions | undefined,
		list: AgentMessageList,
		totalUsage: TokenUsage | undefined,
		maxIterations?: number,
		iterationCount?: number,
		finishReason?: 'paused',
	): Promise<void> {
		const checkpointOptions = buildCheckpointOptions(options, maxIterations, iterationCount);

		markSuspendedToolCalls(list, pendingToolCalls);

		const state: SerializableAgentState = {
			persistence: options?.persistence,
			status: 'suspended',
			messageList: list.serialize(),
			pendingToolCalls,
			usage: totalUsage,
			finishReason,
			...checkpointOptions,
		};
		await this.runState.suspend(this.runId, state);
		this.updateState({
			status: 'suspended',
			pendingToolCalls,
			messageList: list.serialize(),
			finishReason,
		});
		await this.memory.persistTurnDelta(list, options);
		// A suspended turn ends the run for the host, so a sync title must be stored by then too.
		await this.settleTitle();
	}

	/**
	 * Durable-log RFC (resilience phase): per-step checkpoint — the completion
	 * of the "step boundary = durability boundary" rule. Called at the end of
	 * each loop iteration (after tool results are appended to `list`, before
	 * the next model call), gated on the `stepCheckpoints` opt-in so the write
	 * cost is only paid where crash-resume matters. Reuses the suspension state
	 * shape; pendingToolCalls is empty at a step boundary.
	 */
	private async persistStepCheckpoint(
		list: AgentMessageList,
		totalUsage: TokenUsage | undefined,
		options: RuntimeExecutionOptions | undefined,
		maxIterations?: number,
		iterationCount?: number,
	): Promise<void> {
		const checkpointOptions = buildCheckpointOptions(options, maxIterations, iterationCount);

		const state: SerializableAgentState = {
			persistence: options?.persistence,
			status: 'running',
			messageList: list.serialize(),
			pendingToolCalls: {},
			usage: totalUsage,
			...checkpointOptions,
		};
		await this.runState.checkpointStep(this.runId, state);
	}

	/** Clean up stored state for a run when it finishes without re-suspending. */
	private async cleanupRun(): Promise<void> {
		// Failed and cancelled runs end here too. A sync title must be stored before the run returns.
		await this.settleTitle();
		try {
			await this.runState.complete(this.runId, this.getState());
		} catch (error) {
			logger.warn('Failed to clean up agent run checkpoint', { runId: this.runId, error });
			return;
		}

		// Gated on this runtime instance having offloaded something: with lazy sandbox
		// acquisition an unconditional cleanup would boot the sandbox just to find nothing.
		// Runs resumed in a fresh process skip this (flag is per-instance); their orphaned
		// run dirs are swept by reconcileToolResultRuns on a later acquisition.
		if (this.config.workspaceFilesystem && this.toolExecutor.hasOffloadedToolResults) {
			try {
				await removeToolResultRun(this.config.workspaceFilesystem, this.runId);
			} catch (error) {
				logger.warn('Failed to clean up agent run tool results', { runId: this.runId, error });
			}
		}
	}

	/** Emit a TurnEnd event when an assistant message is present in `newMessages`. */
	private emitTurnEnd(newMessages: AgentMessage[], toolResults: ContentToolCall[]): void {
		const assistantMsg = newMessages.find((m) => 'role' in m && m.role === 'assistant');
		if (assistantMsg) {
			this.eventBus.emit({ type: AgentEvent.TurnEnd, message: assistantMsg, toolResults });
		}
	}

	/** Patch the current state with partial updates. */
	private updateState(patch: Partial<SerializableAgentState>): void {
		this.currentState = { ...this.currentState, ...patch };
	}

	/** Get the model ID string. */
	private get modelIdString(): string {
		return getModelIdString(this.config.model);
	}

	/** Fetch model cost from catalog. Retries on subsequent calls if the catalog was unavailable. */
	private async ensureModelCost(): Promise<ModelCost | undefined> {
		if (this.modelCost) return this.modelCost;
		try {
			this.modelCost = await getModelCost(
				getCatalogModelId(this.config.model),
				this.config.modelFetch,
			);
		} catch {
			// Catalog unavailable — proceed without cost data, will retry next call
		}
		return this.modelCost;
	}

	/** Apply cost to a TokenUsage object using catalog pricing. */
	private applyCost(usage: TokenUsage | undefined): TokenUsage | undefined {
		if (!usage || !this.modelCost) return usage;
		const anthropicCacheTtl = getEffectiveAnthropicCacheTtl(
			this.config.promptCaching,
			this.modelIdString,
		);
		return { ...usage, cost: computeCost(usage, this.modelCost, { anthropicCacheTtl }) };
	}

	/**
	 * Configured telemetry handle (build-time). Run-time inheritance via
	 * `ExecutionOptions.telemetry` only applies inside an active
	 * agentic loop; out-of-band callers like `agent.reflect()` see the
	 * builder-time value.
	 */
	getConfiguredTelemetry(): BuiltTelemetry | undefined {
		return this.config.telemetry;
	}
}
