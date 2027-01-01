import { randomUUID } from 'node:crypto';
import {
	type CredentialProvider,
	type SerializableAgentState,
	type StreamChunk,
} from '@n8n/agents';
import type { ApprovalSuspendPayload } from '@n8n/agents/tool';
import {
	N8N_CHAT_INTEGRATION_TYPE,
	unwrapToolCatalogCall,
	type AgentChatMode,
	type ToolCallSimulation,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { TelemetryProxy } from '@n8n/backend-services';
import type { OperationContext, User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ForbiddenError, UnexpectedError, UserError } from '@n8n/errors';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { z } from 'zod';

import { userHasScopes } from '@/permissions.ee/check-access';

import {
	AgentExecutionOrchestratorService,
	type ExecuteForChatConfig,
	type ResumeForChatConfig,
} from './agent-execution-orchestrator.service';
import { AgentExecutionService } from './agent-execution.service';
import { AgentValidationService } from './agent-validation.service';
import { N8NCheckpointStorage } from './integrations/n8n-checkpoint-storage';
import {
	countBy,
	noEvidence,
	noReasons,
	noRoutes,
	safeTrack,
	telemetryBackend,
	telemetrySource,
} from './simulation/safe-testing-telemetry';
import type { SimulationSession } from './simulation/simulation-session';
import {
	SimulationSessionService,
	type SessionOwner,
	type TestChatHold,
} from './simulation/simulation-session.service';
import { findPendingStandardApproval, parseStandardApprovalSuspension } from './standard-approval';
import type { AgentExecutionStreamChunk } from './types/agent-steering';
import { draftChatMemoryResourceId, publicApiMemoryResourceId } from './utils/agent-memory-scope';
import type { AgentSessionMode } from './utils/agent-thread-access';

interface PrepareDraftRunInput {
	agentId: string;
	projectId: string;
	user: User;
	sessionId?: string;
	previewChat?: boolean;
	newSession?: boolean;
	credentialProvider: CredentialProvider;
}

export type PrepareDraftRunResult =
	| { status: 'ready'; sessionId: string; sessionMode: AgentSessionMode }
	| { status: 'session_not_found' }
	| { status: 'agent_misconfigured'; missing: string[] };

interface DraftRunState {
	response: string;
	toolCallInputs: Map<string, { toolName: string; input: unknown }>;
	simulatedToolCalls: SimulatedToolCall[];
	localToolCalls: LocalToolCall[];
	suspensions: AgentTestRunSuspension[];
	maxIterations: boolean;
	errorChunk?: Extract<StreamChunk, { type: 'error' }>;
	/**
	 * The turn streamed an error, or the user stopped it. In forward mode or on a stop, the
	 * run still returns a result. An error wins over a stop.
	 */
	endedAs?: 'failed' | 'cancelled';
	observerFailed: boolean;
	observerError?: unknown;
}

type DraftRunIds = { agentId: string; projectId: string; user: User };

type TurnStatus = PreparedDraftRunResult['status'] | 'failed' | 'cancelled';

interface DraftRunConsumptionOptions {
	errorMode?: 'throw' | 'forward';
	onChunk?: (chunk: AgentExecutionStreamChunk) => void;
}

export interface SimulatedToolCall extends ToolCallSimulation {
	toolCallId: string;
	toolName: string;
	input?: unknown;
}

export interface LocalToolCall {
	toolCallId: string;
	toolName: string;
}

/** Absent for a live run. */
export interface DraftRunSimulation {
	/** Absent when the simulator was unavailable. */
	worldId?: string;
	toolCalls: SimulatedToolCall[];
	localToolCalls?: LocalToolCall[];
}

export interface ExecutePreparedDraftRunInput
	extends Omit<ExecuteForChatConfig, 'memory'>,
		DraftRunConsumptionOptions {
	sessionId: string;
	/** `test` asks for a test run. Absent or `live` runs live, unless the chat is already a test run. */
	chatMode?: AgentChatMode;
}

export interface ResumePreparedDraftRunInput
	extends Omit<ResumeForChatConfig, 'integrationType' | 'usePublishedVersion' | 'chatSurface'>,
		DraftRunConsumptionOptions {
	user: User;
	/** A draft resume runs in the preview chat or on no chat surface, never in n8n Chat. */
	chatSurface?: 'preview';
	initialResponse?: string;
	/** `test` requires a test run so a resumed turn never runs live. */
	chatMode?: AgentChatMode;
}

type ExecuteDraftRunInput = PrepareDraftRunInput &
	Pick<
		ExecuteForChatConfig,
		| 'message'
		| 'user'
		| 'source'
		| 'abortSignal'
		| 'modelOverride'
		| 'safeTestingEnabled'
		| 'evaluationTurn'
	> &
	Pick<ExecutePreparedDraftRunInput, 'chatMode'>;

interface ResumeDraftRunInput
	extends Omit<
		ResumeForChatConfig,
		| 'expectedMemory'
		| 'integrationType'
		| 'usePublishedVersion'
		| 'onExecutionRecorded'
		| 'chatSurface'
	> {
	sessionId: string;
	user: User;
	/** A draft resume runs in the preview chat or on no chat surface, never in n8n Chat. */
	chatSurface?: 'preview';
	response: string;
	/** `test` requires a test run so a resumed turn never runs live. */
	chatMode?: AgentChatMode;
}

export const agentTestRunContinuationSchema = z
	.object({
		runId: z.string(),
		toolCallId: z.string(),
		sessionId: z.string(),
		response: z.string(),
	})
	.strict();

export type AgentTestRunContinuation = z.infer<typeof agentTestRunContinuationSchema>;

export interface AgentTestRunSuspension {
	runId: string;
	toolCallId: string;
	toolName: string;
	input?: unknown;
	suspendPayload?: unknown;
	resumeSchema?: unknown;
}

export interface AgentTestRunApproval extends ApprovalSuspendPayload {
	continuation: AgentTestRunContinuation;
}

export type PreparedDraftRunResult = {
	response: string;
	executionId: string;
	/** The run stopped on the iteration cap. It did not finish its work. */
	maxIterations?: true;
	simulation?: DraftRunSimulation;
} & ({ status: 'completed' } | { status: 'suspended'; suspensions: AgentTestRunSuspension[] });

export type AgentTestRunResult =
	| (PreparedDraftRunResult & { sessionId: string })
	| Exclude<PrepareDraftRunResult, { status: 'ready' }>;

export interface ExecutePublishedRunInput {
	agentId: string;
	projectId: string;
	user: User;
	sessionId?: string;
	message: string;
	/** The `ctx` of the Public API request, with the API key user as requester. */
	ctx?: OperationContext;
	abortSignal?: AbortSignal;
}

export type PublishedRunResult =
	| (PreparedDraftRunResult & { sessionId: string })
	| { status: 'session_not_found' };

export class InvalidAgentTestRunCheckpointError extends UserError {
	readonly code = 'invalid_checkpoint';

	constructor() {
		super('This test run can no longer be resumed.');
	}
}

export function collectStandardApprovals(
	result: Extract<AgentTestRunResult, { status: 'suspended' }>,
): AgentTestRunApproval[] | undefined {
	const approvals: AgentTestRunApproval[] = [];
	for (const suspension of result.suspensions) {
		const approval = parseStandardApprovalSuspension(suspension);
		if (!approval) return undefined;
		approvals.push({
			...approval,
			continuation: {
				runId: suspension.runId,
				toolCallId: suspension.toolCallId,
				sessionId: result.sessionId,
				response: result.response,
			},
		});
	}
	return approvals;
}

@Service()
export class AgentTestRunService {
	constructor(
		private readonly agentExecutionService: AgentExecutionService,
		private readonly agentValidationService: AgentValidationService,
		private readonly agentExecutionOrchestratorService: AgentExecutionOrchestratorService,
		private readonly n8nCheckpointStorage: N8NCheckpointStorage,
		private readonly simulationSessions: SimulationSessionService,
		private readonly telemetry: TelemetryProxy,
		private readonly logger: Logger,
	) {}

	async prepareDraftRun({
		agentId,
		projectId,
		user,
		sessionId,
		previewChat,
		newSession,
		credentialProvider,
	}: PrepareDraftRunInput): Promise<PrepareDraftRunResult> {
		await this.assertCanRunDraft(user, projectId);
		const sessionMode: AgentSessionMode = !sessionId || newSession ? 'new' : 'existing';
		if (sessionId) {
			if (
				!(await this.agentExecutionService.canUseDraftThread(
					sessionId,
					projectId,
					agentId,
					user.id,
					{ previewChat, sessionMode },
				))
			) {
				return { status: 'session_not_found' };
			}
		}

		const { missing } = await this.agentValidationService.validateAgentIsRunnable(
			agentId,
			projectId,
			credentialProvider,
		);
		if (missing.length > 0) return { status: 'agent_misconfigured', missing };

		return {
			status: 'ready',
			// An empty id means a new session, like an omitted one.
			sessionId: sessionId || randomUUID(),
			sessionMode,
		};
	}

	/**
	 * A draft is unpublished config, so running it needs `agent:read` on top of
	 * the `agent:execute` the routes check. A chat-only member reaches published
	 * agents through n8n Chat instead.
	 */
	async assertCanRunDraft(user: User, projectId: string): Promise<void> {
		if (!(await userHasScopes(user, ['agent:read'], false, { projectId }))) {
			throw new ForbiddenError('You do not have permission to run the draft of this agent.');
		}
	}

	async executePreparedDraftRun({
		sessionId,
		errorMode,
		onChunk,
		onExecutionRecorded,
		chatMode,
		...execution
	}: ExecutePreparedDraftRunInput): Promise<PreparedDraftRunResult> {
		let executionId: string | undefined;
		const simulation = this.simulationResolver(execution, execution.message, chatMode === 'test');
		const stream = this.agentExecutionOrchestratorService.executeForChat({
			...execution,
			memory: {
				threadId: sessionId,
				resourceId: draftChatMemoryResourceId(execution.user.id),
			},
			simulation: simulation.resolve,
			onExecutionRecorded: (id) => {
				executionId = id;
				onExecutionRecorded?.(id);
			},
		});

		return await this.collectDraftRun(stream, '', () => executionId, {
			errorMode,
			onChunk,
			simulation: simulation.session,
			turnAdmitted: simulation.turnAdmitted,
			releaseTestChat: simulation.release,
			run: execution,
			turnSource: () => execution.source,
		});
	}

	async resumePreparedDraftRun({
		initialResponse = '',
		errorMode,
		onChunk,
		onExecutionRecorded,
		chatMode,
		...execution
	}: ResumePreparedDraftRunInput): Promise<PreparedDraftRunResult> {
		await this.assertCanRunDraft(execution.user, execution.projectId);
		let executionId: string | undefined;
		const simulation = this.simulationResolver(execution, '', chatMode === 'test');
		let { source } = execution;
		const stream = this.agentExecutionOrchestratorService.resumeForChat({
			...execution,
			usePublishedVersion: false,
			integrationType: N8N_CHAT_INTEGRATION_TYPE,
			simulation: async (threadId) => {
				const session = await simulation.resolve(threadId);
				// Before the turn starts, because the turn ends the suspended run.
				if (session) source ??= await this.suspendedRunSource(threadId);
				return session;
			},
			onExecutionRecorded: (id) => {
				executionId = id;
				onExecutionRecorded?.(id);
			},
		});

		return await this.collectDraftRun(stream, initialResponse, () => executionId, {
			errorMode,
			onChunk,
			simulation: simulation.session,
			turnAdmitted: simulation.turnAdmitted,
			releaseTestChat: simulation.release,
			run: execution,
			turnSource: () => source,
		});
	}

	async executeDraftRun({
		credentialProvider,
		...input
	}: ExecuteDraftRunInput): Promise<AgentTestRunResult> {
		const prepared = await this.prepareDraftRun({ ...input, credentialProvider });
		if (prepared.status !== 'ready') return prepared;

		const result = await this.executePreparedDraftRun({
			...input,
			sessionId: prepared.sessionId,
			sessionMode: prepared.sessionMode,
		});
		return { ...result, sessionId: prepared.sessionId };
	}

	/**
	 * Run the published version for the Public API. The session belongs to the
	 * API key's user and only continues other `public_api` runs of this agent.
	 * A published agent is validated at publish time, so this skips the draft
	 * runnable checks.
	 */
	async executePublishedRun({
		agentId,
		projectId,
		user,
		sessionId,
		message,
		ctx,
		abortSignal,
	}: ExecutePublishedRunInput): Promise<PublishedRunResult> {
		const sessionMode: AgentSessionMode = sessionId ? 'existing' : 'new';
		if (
			sessionId &&
			!(await this.agentExecutionService.canUsePublicApiThread(
				sessionId,
				projectId,
				agentId,
				user.id,
				sessionMode,
			))
		) {
			return { status: 'session_not_found' };
		}
		const resolvedSessionId = sessionId ?? randomUUID();

		let executionId: string | undefined;
		const stream = this.agentExecutionOrchestratorService.executeForPublicApiPublished({
			...(ctx ? { ctx } : {}),
			agentId,
			projectId,
			message,
			memory: {
				threadId: resolvedSessionId,
				resourceId: publicApiMemoryResourceId(user.id),
			},
			user,
			sessionMode,
			onExecutionRecorded: (id) => {
				executionId = id;
			},
			...(abortSignal ? { abortSignal } : {}),
		});

		const result = await this.collectDraftRun(stream, '', () => executionId, {});
		return { ...result, sessionId: resolvedSessionId };
	}

	async resumeDraftRun({
		sessionId,
		response,
		...input
	}: ResumeDraftRunInput): Promise<AgentTestRunResult> {
		if (
			!(await this.agentExecutionService.canUseDraftThread(
				sessionId,
				input.projectId,
				input.agentId,
				input.user.id,
				{ previewChat: input.chatSurface === 'preview', sessionMode: 'existing' },
			))
		) {
			return { status: 'session_not_found' };
		}

		const result = await this.resumePreparedDraftRun({
			...input,
			expectedMemory: {
				threadId: sessionId,
				resourceId: draftChatMemoryResourceId(input.user.id),
			},
			initialResponse: response,
		});
		return { ...result, sessionId };
	}

	async resumeDraftApproval(input: {
		agentId: string;
		projectId: string;
		continuation: unknown;
		approved: boolean;
		user: User;
		source?: string;
		chatMode?: AgentChatMode;
		abortSignal?: AbortSignal;
	}): Promise<AgentTestRunResult> {
		const continuation = agentTestRunContinuationSchema.safeParse(input.continuation);
		if (!continuation.success) throw new InvalidAgentTestRunCheckpointError();

		await this.validateDraftApprovalCheckpoint(continuation.data, input.agentId, input.user.id);

		return await this.resumeDraftRun({
			agentId: input.agentId,
			projectId: input.projectId,
			sessionId: continuation.data.sessionId,
			runId: continuation.data.runId,
			toolCallId: continuation.data.toolCallId,
			resumeData: { approved: input.approved },
			user: input.user,
			source: input.source,
			...(input.chatMode ? { chatMode: input.chatMode } : {}),
			response: continuation.data.response,
			...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
		});
	}

	async cancelSuspendedRuns({
		agentId,
		suspensions,
		userId,
		resourceId = draftChatMemoryResourceId(userId),
	}: {
		agentId: string;
		suspensions: Array<Pick<AgentTestRunSuspension, 'runId'>>;
		userId: string;
		/** The memory scope the suspended run lives in. A draft run defaults to the draft scope. */
		resourceId?: string;
	}): Promise<boolean> {
		const runIds = [...new Set(suspensions.map(({ runId }) => runId))];
		try {
			const cancellations = await Promise.all(
				runIds.map(
					async (runId) =>
						await this.agentExecutionOrchestratorService.cancelChatRun({
							agentId,
							runId,
							resourceId,
						}),
				),
			);
			return cancellations.every(Boolean);
		} catch {
			return false;
		}
	}

	// The orchestrator resolves the session once it knows the thread; `session()` reads it back.
	// The user is required: without one the flag and the test chat marker cannot be checked,
	// so a missing user must never quietly mean a live run.
	private simulationResolver(
		execution: {
			user: User;
			agentId: string;
			projectId: string;
			abortSignal?: AbortSignal;
			source?: string;
		},
		message: string,
		testRunRequested = false,
	) {
		let resolved: SimulationSession | undefined;
		let admittedBefore = 0;
		let hold: TestChatHold | undefined;
		let chat: SessionOwner | undefined;
		const { user, abortSignal } = execution;
		const turnAdmitted = () => resolved !== undefined && resolved.admittedTurns() > admittedBefore;
		return {
			resolve: async (threadId: string) => {
				const owner = {
					user,
					agentId: execution.agentId,
					projectId: execution.projectId,
					testChatId: threadId,
				};
				chat = owner;
				const open = async () =>
					await this.simulationSessions.openForDraftRun({
						...owner,
						message,
						testRunRequested,
						...(abortSignal ? { signal: abortSignal } : {}),
					});
				// A Run of held actions on another main must not save the world during the turn.
				if (await this.simulationSessions.needsTestChatLock({ ...owner, testRunRequested })) {
					hold ??= await this.simulationSessions.holdTestChat(owner);
				}
				let opened = await open();
				// The chat became a test chat after the check. Open it again under the lock, because a
				// Run could save the world between the first open and the lock.
				if (opened && !hold) {
					hold = await this.simulationSessions.holdTestChat(owner);
					opened = await open();
				}
				// Only now: a turn that fails to get the lock must not save the session it opened first.
				resolved = opened;
				// A chat keeps its session, so earlier turns are already in the count.
				admittedBefore = resolved?.admittedTurns() ?? 0;
				return resolved;
			},
			session: () => resolved,
			turnAdmitted,
			release: async () => {
				// Under the lock, so the next turn sees the marker.
				if (chat && !turnAdmitted()) {
					await this.simulationSessions.keepUnstartedTestChat(chat, execution.source);
				}
				await hold?.release();
			},
		};
	}

	private async collectDraftRun(
		stream: AsyncIterable<AgentExecutionStreamChunk>,
		initialResponse: string,
		getExecutionId: () => string | undefined,
		{
			errorMode = 'throw',
			onChunk,
			simulation,
			turnAdmitted,
			releaseTestChat,
			run,
			turnSource,
		}: DraftRunConsumptionOptions & {
			simulation?: () => SimulationSession | undefined;
			turnAdmitted?: () => boolean;
			/** Gives back the lock of the test chat after the world of the turn is saved. */
			releaseTestChat?: () => Promise<void>;
			/** Absent for runs outside the test chat, e.g. the public API. */
			run?: DraftRunIds;
			/** The run source of the turn, known once the session is resolved. */
			turnSource?: () => string | undefined;
		},
	): Promise<PreparedDraftRunResult> {
		const state: DraftRunState = {
			response: initialResponse,
			toolCallInputs: new Map(),
			simulatedToolCalls: [],
			localToolCalls: [],
			suspensions: [],
			maxIterations: false,
			observerFailed: false,
		};
		let status: TurnStatus = 'failed';
		try {
			const result = await this.consumeDraftRun(stream, getExecutionId, state, {
				errorMode,
				onChunk,
				simulation,
			});
			status = state.endedAs ?? result.status;
			return result;
		} finally {
			await releaseTestChat?.();
			const session = simulation?.();
			// A turn that fails before admission never ran, so it has no event.
			if (session && turnAdmitted?.() && run) {
				this.trackTestRunTurn(session, run, turnSource?.(), state, status);
			}
		}
	}

	/**
	 * The preview chat and a finished workflow tool resume a run without a source. The execution of
	 * the resumed turn then takes the source of the suspended run, so telemetry does too. Never
	 * fails the turn.
	 */
	private async suspendedRunSource(threadId: string): Promise<string | undefined> {
		try {
			return (
				(await this.agentExecutionService.findLatestSuspendedRun(threadId))?.source ?? undefined
			);
		} catch (error) {
			this.logger.warn('[SafeTesting] Could not read the source of a resumed test chat turn', {
				error: error instanceof Error ? error.message : String(error),
			});
			return undefined;
		}
	}

	/** One event per test chat turn. Counts only: no tool names, inputs or details. */
	private trackTestRunTurn(
		session: SimulationSession,
		run: DraftRunIds,
		source: string | undefined,
		state: DraftRunState,
		status: TurnStatus,
	): void {
		const calls = state.simulatedToolCalls;
		safeTrack(this.telemetry, this.logger, TELEMETRY_EVENT.AGENTS.AGENT_TEST_RUN_TURN_FINISHED, {
			agent_id: run.agentId,
			project_id: run.projectId,
			user_id: run.user.id,
			thread_id: session.testChatId,
			source: telemetrySource(source),
			backend: telemetryBackend(session.backend),
			status,
			tool_call_count: calls.length,
			tool_calls_by_route: countBy(
				noRoutes(),
				calls.map((call) => call.route),
			),
			tool_calls_by_reason: countBy(
				noReasons(),
				calls.map((call) => call.reason),
			),
			tool_calls_by_evidence: countBy(
				noEvidence(),
				calls.flatMap((call) => call.evidence ?? []),
			),
			held_action_count: calls.filter((call) => session.getHeldAction(call.toolCallId)).length,
		});
	}

	private async consumeDraftRun(
		stream: AsyncIterable<AgentExecutionStreamChunk>,
		getExecutionId: () => string | undefined,
		state: DraftRunState,
		{
			errorMode = 'throw',
			onChunk,
			simulation,
		}: DraftRunConsumptionOptions & { simulation?: () => SimulationSession | undefined },
	): Promise<PreparedDraftRunResult> {
		try {
			for await (const rawChunk of stream) {
				const chunk = this.withSimulation(rawChunk, simulation?.(), state);
				this.observeDraftChunk(chunk, onChunk, state);
				this.collectDraftChunk(chunk, errorMode, state);
			}
		} catch (error) {
			if (state.observerFailed) throw state.observerError;
			throw error;
		} finally {
			// Another main can run the next turn of the chat.
			await simulation?.()?.saveWorld();
		}
		if (state.observerFailed) throw state.observerError;
		// Drain first so terminal usage and finalization errors are preserved.
		if (state.errorChunk) throw state.errorChunk.error;
		const executionId = getExecutionId();
		if (!executionId) throw new UnexpectedError('Agent execution completed without a recorded ID');
		const session = simulation?.();
		const metadata = {
			response: state.response,
			executionId,
			...(state.maxIterations ? { maxIterations: true as const } : {}),
			...(session
				? {
						simulation: {
							...(session.worldId ? { worldId: session.worldId } : {}),
							toolCalls: state.simulatedToolCalls,
							...(state.localToolCalls.length > 0 ? { localToolCalls: state.localToolCalls } : {}),
						},
					}
				: {}),
		};
		if (state.suspensions.length > 0) {
			return { status: 'suspended', ...metadata, suspensions: state.suspensions };
		}
		return { status: 'completed', ...metadata };
	}

	private async validateDraftApprovalCheckpoint(
		continuation: AgentTestRunContinuation,
		agentId: string,
		userId: string,
	): Promise<void> {
		let checkpoint: SerializableAgentState | undefined;
		try {
			checkpoint = await this.n8nCheckpointStorage.load(continuation.runId, agentId);
		} catch (error) {
			if (error instanceof UserError) throw new InvalidAgentTestRunCheckpointError();
			throw error;
		}

		const expected = {
			runId: continuation.runId,
			toolCallId: continuation.toolCallId,
			threadId: continuation.sessionId,
			resourceId: draftChatMemoryResourceId(userId),
		};
		if (!findPendingStandardApproval(checkpoint, expected)) {
			throw new InvalidAgentTestRunCheckpointError();
		}
	}

	private withSimulation(
		chunk: AgentExecutionStreamChunk,
		session: SimulationSession | undefined,
		state: DraftRunState,
	): AgentExecutionStreamChunk {
		if (!session || chunk.type !== 'tool-result') return chunk;
		const simulation = session.takeDecision(chunk.toolCallId);
		// Only the session knows which calls were local: a call with no decision may have sent nothing.
		const local = session.takeLocalCall(chunk.toolCallId);
		const recorded = state.toolCallInputs.get(chunk.toolCallId);
		const toolName = recorded?.toolName ?? chunk.toolName;
		if (!simulation) {
			if (local) state.localToolCalls.push({ toolCallId: chunk.toolCallId, toolName });
			return chunk;
		}
		const input = recorded?.input;
		state.simulatedToolCalls.push({
			toolCallId: chunk.toolCallId,
			toolName,
			...simulation,
			...(input !== undefined ? { input } : {}),
		});
		return { ...chunk, simulation };
	}

	private observeDraftChunk(
		chunk: AgentExecutionStreamChunk,
		onChunk: DraftRunConsumptionOptions['onChunk'],
		state: DraftRunState,
	): void {
		if (state.observerFailed || !onChunk) return;
		try {
			onChunk(chunk);
		} catch (error) {
			state.observerFailed = true;
			state.observerError = error;
		}
	}

	private collectDraftChunk(
		chunk: AgentExecutionStreamChunk,
		errorMode: DraftRunConsumptionOptions['errorMode'],
		state: DraftRunState,
	): void {
		if (chunk.type === 'error') state.endedAs = 'failed';
		if (chunk.type === 'finish' && chunk.finishReason === 'cancelled')
			state.endedAs ??= 'cancelled';
		if (chunk.type === 'error' && errorMode === 'throw' && !state.observerFailed) {
			state.errorChunk ??= chunk;
			return;
		}
		if (state.errorChunk) return;
		if (chunk.type === 'tool-call') {
			const { toolName, args } = unwrapToolCatalogCall(chunk.toolName, chunk.input);
			state.toolCallInputs.set(chunk.toolCallId, { toolName, input: args });
		} else if (chunk.type === 'text-delta') {
			state.response += chunk.delta;
		} else if (chunk.type === 'finish' && chunk.finishReason === 'max-iterations') {
			state.maxIterations = true;
		} else if (chunk.type === 'tool-call-suspended') {
			state.suspensions.push({
				runId: chunk.runId,
				toolCallId: chunk.toolCallId,
				toolName: chunk.toolName,
				...(chunk.input !== undefined ? { input: chunk.input } : {}),
				...(chunk.suspendPayload !== undefined ? { suspendPayload: chunk.suspendPayload } : {}),
				...(chunk.resumeSchema !== undefined ? { resumeSchema: chunk.resumeSchema } : {}),
			});
		}
	}
}
