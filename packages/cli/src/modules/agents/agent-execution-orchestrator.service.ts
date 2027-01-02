import {
	readEpisodicScopeDecision,
	type Agent as RuntimeAgent,
	type EpisodicScopeDecision,
	type JSONObject,
	type SerializableAgentState,
} from '@n8n/agents';
import type { LanguageModel } from 'ai';
import type {
	AgentBackgroundJobSignal,
	AgentMessageAuthor,
	AgentChatMessagesResponse,
	AgentToolGuardrailConfig,
	AgentModelGuardrailConfig,
	BudgetGuardrailConfig,
	AgentBudgetNotice,
	AgentGuardrailReviewNotice,
} from '@n8n/api-types';
import { N8N_CHAT_INTEGRATION_TYPE, WEBHOOK_INTEGRATION_TYPE } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { AiConfig } from '@n8n/config';
import {
	AgentExecutionStatisticsRepository,
	UserRepository,
	type OperationContext,
	type User,
} from '@n8n/db';
import { Container, Service } from '@n8n/di';
import type { Principal } from '@n8n/permissions';
import { OperationalError, UserError } from '@n8n/errors';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';

import { ExternalHooks } from '@/external-hooks';

import {
	encodeReviewRequester,
	reviewRequesterForUser,
	type AgentReviewRequester,
} from './approval/review-requester';
import { AgentClusterService } from './agent-cluster.service';
import { AgentExecutionService, type StartExecutionParams } from './agent-execution.service';
import type { RunningAgentExecution } from './repositories/agent-execution.repository';
import type { ModelOverride } from './agent-context.contracts';
import {
	AgentChatExecutionService,
	type CancelSuspendedRunParams,
} from './agent-chat-execution.service';
import { getBackgroundApproval } from './approval/decision-continuation';
import { AgentN8nChatUnavailableError } from './agent-n8n-chat-unavailable.error';
import type {
	AgentRunTelemetryType,
	IAgentConfigurationTelemetryProperties,
} from './agent-telemetry.types';
import { AgentUsageTelemetryService } from './agent-usage-telemetry.service';
import type { AgentThreadAccess } from './entities/agent-execution-thread.entity';
import type { AgentChatSurface, AgentSessionMode } from './utils/agent-thread-access';
import {
	isTaskRunMemoryResourceId,
	taskRunMemoryResourceId,
	publicApiMemoryResourceId,
	userIdFromDraftChatMemoryResourceId,
	userIdFromProductionChatMemoryResourceId,
} from './utils/agent-memory-scope';
import { episodicScopeHostMetadata } from './utils/episodic-scope-metadata';
import {
	chatSurfaceMemoryResourceId,
	N8N_CHAT_PRODUCTION_SOURCE,
	PUBLIC_API_SOURCE,
} from './utils/agent-thread-access';
import { AgentRunTracingService, modelIdFromSnapshot } from './agent-run-tracing.service';
import {
	AgentRuntimeLoaderService,
	type AgentRuntime,
	type LoadAgentRuntimeParams,
} from './agent-runtime-loader.service';
import {
	decodeAgentSandboxHostMetadata,
	encodeAgentSandboxHostMetadata,
	hashAgentSandboxPrincipal,
	isAgentSandboxPrincipalHash,
	type AgentSandboxPrincipalHash,
} from './agent-sandbox-principal';
import { AgentSandboxRuntimeService } from './agent-sandbox-runtime.service';
import { AgentsSettingsService } from './agents-settings.service';
import { AgentSkillRefsService } from './agent-skill-refs.service';
import { buildAgentConfigurationTelemetry } from './agent-telemetry';
import { AgentTurnExecutionService, type AgentTurnRequest } from './agent-turn-execution.service';
import { budgetChargeOptions, withBudgetGuardrail } from './budget-guardrail';
import { toReviewFailureSink, withToolGuardrails } from './tool-guardrails';
import type { ToolGuardrailApprovalContext } from './guardrail-approval';
import type { WorkflowToolContext } from './tools/workflow-tool-factory';
import { AgentExecutionRecordingError } from './agent-execution-recording.error';
import type { AgentChatBridge } from './integrations/agent-chat-bridge';
import {
	encodeIntegrationMessageContext,
	inheritIntegrationMessageContext,
	replyRouteOf,
} from './integrations/integration-message-context';
import type {
	IntegrationMessageContext,
	SessionBinding,
} from './integrations/integration-tool-types';
import { IntegrationMessageContextService } from './integrations/integration-message-context.service';
import { N8NCheckpointStorage } from './integrations/n8n-checkpoint-storage';
import { modelStreamStallOptions } from '@/utils/model-stream-stall-options';
import { AgentRepository } from './repositories/agent.repository';
import { AgentBackgroundJobRepository } from './repositories/agent-background-job.repository';
import { AgentBackgroundJobService } from './background/agent-background-job.service';
import {
	BACKGROUND_APPROVAL_RUN_PREFIX,
	BACKGROUND_PAUSE_USER_TURN_KEY,
} from './background/sub-agent-background-state';
import type { ToolRegistry } from './tool-registry';
import type { StoredAttachmentRef } from './types/agent-chat-attachment';
import type { AgentExecutionAdmission } from './types/agent-queued-message';
import type { AgentExecutionStreamChunk } from './types/agent-steering';
import { createAgentExecutionCounter } from './utils/agent-execution-counter';
import { resolveAgentRunSource } from './utils/agent-published-snapshot';
import { buildInboundUserMessage } from './utils/inbound-attachments';
import type { SimulationSession } from './simulation/simulation-session';
import { executionsToMessagesDto } from './utils/execution-to-message-mapper';
import type { AgentExecution } from './entities/agent-execution.entity';
import { encodeChatHistoryCursor, type ChatHistoryPageRequest } from './utils/chat-history-page';

/** Written on a manual task run so a later approval can rebuild that starter's runtime. */
const TASK_RUN_STARTER_USER_KEY = 'n8nTaskRunStarterUserId';

function taskRunStarterUserId(hostMetadata: JSONObject | undefined): string | undefined {
	const value = hostMetadata?.[TASK_RUN_STARTER_USER_KEY];
	return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** User-visible history of a chat thread, or of one page of its turns. */
export type ConversationHistory = Pick<
	AgentChatMessagesResponse,
	'messages' | 'activeExecutionId' | 'nextCursor'
>;

export interface AgentMemoryScope {
	threadId: string;
	resourceId: string;
}

interface AgentExecutionInput {
	agentId: string;
	projectId: string;
	/** The `ctx` that the entry point created for this run. It carries the requester. */
	ctx?: OperationContext;
	/** User message recorded in the execution transcript. */
	message: string;
	/** Memory scope for this execution. Task runs use a separate resource ID. */
	memory: AgentMemoryScope;
}

interface ChatExecutionInput extends AgentExecutionInput {
	admittedExecution?: AgentExecutionAdmission;
	abortSignal?: AbortSignal;
	sessionMode?: AgentSessionMode;
	/** Stored attachments for the user turn. */
	attachments?: StoredAttachmentRef[];
}

/** Resolves a draft thread's test-run session; `undefined` means a live run. */
export type DraftSimulationResolver = (threadId: string) => Promise<SimulationSession | undefined>;

interface ChatExecutionCallbacks {
	onExecutionStarted?: (executionId: string, sessionId: string, inputMessageIds: string[]) => void;
	/** Runs after the turn is stored. Adds the execution ID to the SSE done event. */
	onExecutionRecorded?: (executionId: string) => void;
}

export interface ExecuteForChatConfig extends ChatExecutionInput, ChatExecutionCallbacks {
	pauseReport?: boolean;
	hideUserMessageFromTranscript?: boolean;
	/**
	 * The calling n8n user — used to gate node/workflow tools by their access,
	 * and for RBAC / credential resolution and telemetry attribution. Always
	 * present: the in-app test chat only runs behind an authenticated session
	 * (`AgentChatController.chat` always has `req.user`).
	 */
	user: User;
	/** Identifies the surface that started the draft test run. */
	source?: string;
	/**
	 * Set by the in-app preview chat, which builds the runtime with an extra
	 * instruction saying the agent cannot change its own setup. Other draft
	 * callers (AI Assistant test calls, MCP, "Run now") leave it unset.
	 */
	previewChat?: boolean;
	/** Run on this model and credential instead of the saved ones. Used by model comparisons. */
	modelOverride?: ModelOverride;
	/**
	 * The safe testing flag of the user, when the caller already read it. The runtime is built with
	 * this value and the flag is not read again. Used by model comparisons.
	 */
	safeTestingEnabled?: boolean;
	/** Preview chat sends the approaching-budget card. The run continues. */
	onBudgetNotice?: (notice: AgentBudgetNotice) => void;
	/** Preview chat sends the review-failed callout. The run continues. */
	onGuardrailNotice?: (notice: AgentGuardrailReviewNotice) => void;
	abortSignal?: AbortSignal;
	simulation?: DraftSimulationResolver;
	/** False for a schedule test, which runs like a scheduled run. Defaults to true. */
	allowBackgroundTasks?: boolean;
}

export interface ExecuteForChatPublishedConfig extends ChatExecutionInput {
	messageContext?: IntegrationMessageContext | null;
	/** The channel's episodic scope decision. Absent on an integration resource means off. */
	episodicScope?: EpisodicScopeDecision;
	/** Platform conversation metadata scope. Execution memory can belong to a task. */
	contextConversation?: SessionBinding;
	/** What the model receives when it differs from `message`, e.g. with an author label or thread history. */
	modelMessage?: string;
	/** Chat platform user who wrote the turn; shown as the sender in the sessions view. */
	author?: AgentMessageAuthor;
	integrationType?: string;
	sandboxPrincipalHash: AgentSandboxPrincipalHash;
	/** Set to false when the channel cannot receive background job wakes. Defaults to true. */
	allowBackgroundTasks?: boolean;
	// No `user` field here: a published chat integration (Slack, Telegram, …)
	// run is triggered by an inbound platform event, not an interactive n8n
	// session — there is no n8n `User` to attach. The admin who published the
	// agent is the one who approved its
	// tools, and Layer A's node denylist (`EphemeralNodeExecutor`) still
	// applies regardless.
}

export interface ExecuteForN8nChatPublishedConfig
	extends ChatExecutionInput,
		ChatExecutionCallbacks {
	user: User;
	abortSignal?: AbortSignal;
	pauseReport?: boolean;
	hideUserMessageFromTranscript?: boolean;
}

/** A Public API run of the published version, owned by the API key's user. */
export interface ExecuteForPublicApiPublishedConfig
	extends ChatExecutionInput,
		ChatExecutionCallbacks {
	user: User;
	abortSignal?: AbortSignal;
}

export interface ResumeForChatConfig extends ChatExecutionCallbacks {
	/** The `ctx` of the caller who resumes. A resume never reuses the `ctx` of the suspended run. */
	ctx?: OperationContext;
	messageContext?: IntegrationMessageContext | null;
	/** Platform conversation metadata scope. Execution memory can belong to a task. */
	contextConversation?: SessionBinding;
	agentId: string;
	projectId: string;
	runId: string;
	toolCallId: string;
	resumeData: unknown;
	/** Expected memory scope used to prevent resuming another user's or thread's checkpoint. */
	expectedMemory?: Partial<AgentMemoryScope>;
	/** Identifies the surface that resumed the execution. */
	source?: string;
	/**
	 * The calling n8n user for in-app preview chat resumes — used to gate
	 * node/workflow tools by their access. Absent for published/integration
	 * resumes, which keep today's project-scoped behavior.
	 */
	user?: User;
	/** Defaults to true for external integrations; preview chat passes false. */
	usePublishedVersion?: boolean;
	/**
	 * Required when the suspended turn invoked a platform-injected tool
	 * (e.g. an integration action). Without it, `loadRuntime` builds the agent
	 * with only its configured tools, and `runtime.resume` throws because the
	 * persisted tool call references a tool the rebuilt runtime doesn't know.
	 */
	integrationType?: string;
	/** Set to false when the channel cannot receive background job wakes. Defaults to true. */
	allowBackgroundTasks?: boolean;
	/** The chat surface this resume runs under. Undefined for integrations. */
	chatSurface?: AgentChatSurface;
	/** Preview chat sends the approaching-budget card. The run continues. */
	onBudgetNotice?: (notice: AgentBudgetNotice) => void;
	/** Preview chat sends the review-failed callout. The run continues. */
	onGuardrailNotice?: (notice: AgentGuardrailReviewNotice) => void;
	/** Allows an automatic preview resume to overlap its predecessor's finalization. */
	automaticPreviewContinuation?: boolean;
	abortSignal?: AbortSignal;
	simulation?: DraftSimulationResolver;
}

export interface ExecuteForTaskPublishedConfig extends AgentExecutionInput {
	/** The scheduled task this run belongs to; stamped on the session for traceability. */
	taskId: string;
	/** Published agent_history version that supplied the scheduled task snapshot. */
	taskVersionId: string;
}

export interface ExecuteForTaskNowConfig extends AgentExecutionInput {
	/**
	 * The calling n8n user — used to gate node/workflow tools by their
	 * access, and for RBAC / credential resolution and recorded on the
	 * session. Always present: manual "Run now" is triggered by an authenticated
	 * `AgentTasksController.runTaskNow` request, threaded down via
	 * `AgentTaskService.runNow(agentId, taskId, user)`.
	 */
	user: User;
	/** The task this manual run belongs to; stamped on the session for traceability. */
	taskId: string;
}

export interface ExecuteForWakeConfig extends AgentExecutionInput {
	backgroundJobSignal?: AgentBackgroundJobSignal;
	pauseReport?: boolean;
	abortSignal: AbortSignal;
	/** Runs after the execution record exists and before the agent starts. */
	onAdmitted?: () => Promise<void>;
	/** Runs when the agent runtime starts. */
	onRuntimeStarted?: () => void;
	/** Session mode for the wake turn; defaults to `'existing'`. */
	sessionMode?: AgentSessionMode;
	identity:
		| { type: 'draft'; user: User; principalHash: AgentSandboxPrincipalHash }
		| {
				type: 'published';
				integrationType: string;
				principalHash: AgentSandboxPrincipalHash;
		  };
}

export interface StreamChatResponseConfig extends ChatExecutionInput, ChatExecutionCallbacks {
	onAdmitted?: () => Promise<void>;
	/** A test turn: no background wake runs after it, because a wake would run unsimulated. */
	skipBackgroundWake?: boolean;
	onRuntimeStarted?: () => void;
	access: AgentThreadAccess;
	messageContext?: IntegrationMessageContext | null;
	/** The channel's episodic scope decision. Absent on an integration resource means off. */
	episodicScope?: EpisodicScopeDecision;
	agentInstance: RuntimeAgent;
	/** See `AgentRuntime.agentAccount`. Set only for a published runtime. */
	agentAccount?: Principal;
	toolRegistry: ToolRegistry;
	/** Saved budget from the reconstructed runtime. Absent when the config has none. */
	budget?: BudgetGuardrailConfig;
	/** See `ReconstructedAgentRuntime.modelCredentialGatewayManaged`. */
	modelCredentialGatewayManaged?: boolean;
	/** Saved tool guardrails from the reconstructed runtime. Absent when the config has none. */
	toolGuardrails?: AgentToolGuardrailConfig[];
	/** Saved model guardrails from the reconstructed runtime. Absent when the config has none. */
	modelGuardrails?: AgentModelGuardrailConfig[];
	/** Model instance for the model-based guardrail kinds. Absent when none is configured. */
	guardrailModel?: LanguageModel;
	/** Catalog id of `guardrailModel`. Absent when none is configured. */
	guardrailModelId?: string;
	/** Callable-workflow machinery for `workflow`-kind guardrail checks. Absent when none is configured. */
	guardrailWorkflowContext?: WorkflowToolContext;
	/** Approval identity for `approval`-response guardrails. Absent when none is configured. */
	guardrailApproval?: ToolGuardrailApprovalContext;
	/** See `AgentRuntime.mcpServerAttributions`. */
	mcpServerAttributions: Map<string, string>;
	userId?: string;
	/** What the model receives when it differs from `message`. */
	modelMessage?: string;
	/** Chat platform user who wrote the turn; shown as the sender in the sessions view. */
	author?: AgentMessageAuthor;
	requester?: AgentReviewRequester;
	source?: string;
	taskId?: string;
	taskVersionId?: string;
	telemetry: {
		runType: AgentRunTelemetryType;
		configuration: IAgentConfigurationTelemetryProperties;
	};
	/** The chat surface this turn runs under. Undefined for integrations and tasks. */
	chatSurface?: AgentChatSurface;
	/** Preview chat sends the approaching-budget card. The run continues. */
	onBudgetNotice?: (notice: AgentBudgetNotice) => void;
	/** Preview chat sends the review-failed callout. The run continues. */
	onGuardrailNotice?: (notice: AgentGuardrailReviewNotice) => void;
	abortSignal?: AbortSignal;
	sandboxPrincipalHash: AgentSandboxPrincipalHash;
	/** Hide the internal wake instruction from the execution transcript. */
	hideUserMessageFromTranscript?: boolean;
	/** Prevent this wake run from triggering another wake. */
	isWakeRun?: boolean;
	pauseReport?: boolean;
	backgroundJobSignal?: AgentBackgroundJobSignal;
	simulationSession?: SimulationSession;
}

/**
 * Executes agents for the interactive surfaces — in-app test chat, published
 * chat integrations (Slack, Telegram, …), and scheduled/manual tasks — as
 * streaming runs, with HITL suspend/resume via checkpoints. Workflow-invoked
 * runs (AI Agent node, "Message an Agent") live in
 * `AgentWorkflowExecutionService`.
 */
interface ResumeCheckpoint {
	continuationInstruction?: string;
	memoryScope: NonNullable<SerializableAgentState['persistence']>;
	sandboxPrincipalHash: AgentSandboxPrincipalHash | undefined;
	scope: ResumeScope;
}

type ResumeChatConfig = ResumeForChatConfig & {
	usePublishedVersion: boolean;
	simulationSession?: SimulationSession;
};
type DraftChatConfig = ExecuteForChatConfig & {
	sessionMode: AgentSessionMode;
	simulationSession?: SimulationSession;
};

/**
 * The access, sandbox, and runtime scope for a run on one chat channel —
 * preview or n8n Chat. `preparePreviewChat` and `prepareN8nChat` build this
 * once per channel so execute, resume, wake, and approval delivery share the
 * same rules.
 */
interface ChatChannelSetup {
	/**
	 * The chat surface a person watches the run in. Unset for draft runs that
	 * are not the preview chat (MCP, AI Assistant test calls, "Run now").
	 */
	surface?: AgentChatSurface;
	access: AgentThreadAccess;
	sandboxPrincipalHash: AgentSandboxPrincipalHash;
	/** n8n Chat checkpoints always carry a sandbox scope, even with sandboxes disabled. */
	alwaysSandboxed: boolean;
	/** The persisted execution label. Only n8n Chat has one fixed value; preview callers keep their own. */
	source?: string;
	runtime: {
		usePublishedVersion: boolean;
		integrationType: string;
		/** n8n Chat only: telemetry and attribution name the chatting user. */
		attributionUserId?: string;
		/** Preview only: tools and credentials are scoped to the user. */
		user?: User;
		/** Preview only: the runtime gets the preview chat's extra instruction. */
		previewChat?: boolean;
	};
}

/**
 * Who a resumed checkpoint belongs to, and which user and attribution its
 * rebuilt runtime uses. A chat channel's `ChatChannelSetup` fits this shape;
 * project-scoped threads (chat integrations, draft task runs) build their own.
 */
interface ResumeScope {
	access: AgentThreadAccess;
	source?: string;
	runtime: Pick<ChatChannelSetup['runtime'], 'user' | 'attributionUserId'>;
}

/** Which sandbox scope a resumed checkpoint must carry. */
interface ResumeSandboxRule {
	/** Require the scope even when sandboxes are disabled. */
	always: boolean;
	/**
	 * Set when the scope must name this run's user. An unset `principalHash`
	 * means the run has no user, so no scope matches.
	 */
	owner?: { principalHash: AgentSandboxPrincipalHash | undefined };
}

const RESTART_CONTEXT_NOTE =
	'n8n restarted while a step was still running, for example after a crash or an update. That step may not have finished. Check its result before you try it again.';

@Service()
export class AgentExecutionOrchestratorService {
	constructor(
		private readonly logger: Logger,
		private readonly n8nCheckpointStorage: N8NCheckpointStorage,
		private readonly agentExecutionService: AgentExecutionService,
		private readonly turnExecutionService: AgentTurnExecutionService,
		private readonly agentUsageTelemetry: AgentUsageTelemetryService,
		private readonly runtimeLoader: AgentRuntimeLoaderService,
		private readonly integrationMessageContextService: IntegrationMessageContextService,
		private readonly agentRunTracingService: AgentRunTracingService,
		private readonly externalHooks: ExternalHooks,
		private readonly agentSandboxRuntimeService: AgentSandboxRuntimeService,
		private readonly agentRepository: AgentRepository,
		private readonly aiConfig: AiConfig,
		private readonly chatExecutionService: AgentChatExecutionService,
		private readonly backgroundJobRepository: AgentBackgroundJobRepository,
		private readonly backgroundJobService: AgentBackgroundJobService,
		private readonly settingsService: AgentsSettingsService,
		private readonly agentSkillRefs: AgentSkillRefsService,
		private readonly userRepository: UserRepository,
		private readonly agentExecutionStatisticsRepository: AgentExecutionStatisticsRepository,
		private readonly cluster: AgentClusterService,
	) {}

	private async beforeProductionExecution(agentId: string): Promise<void> {
		await this.externalHooks.run('agent.preExecute', [agentId]);
		await this.recordProductionExecution();
	}

	private async recordProductionExecution(): Promise<void> {
		try {
			await this.agentExecutionStatisticsRepository.recordAgentExecution();
		} catch (error) {
			this.logger.error('Failed to record agent execution statistic', { error });
		}
	}

	async getSessionMode(threadId: string): Promise<AgentSessionMode> {
		return await this.agentExecutionService.getSessionMode(threadId);
	}

	/**
	 * Return user-visible conversation history for a persisted chat thread.
	 *
	 * Execution records are the source of truth for the UI transcript. SDK
	 * memory is runtime context for the agent: it can be disabled, windowed, or
	 * shaped for model input rather than for user-facing history.
	 */
	async getConversationHistory(params: {
		threadId: string;
		projectId: string;
		agentId: string;
		userId: string;
		/** One page of turns. Without it, the history holds the whole thread. */
		page?: ChatHistoryPageRequest;
	}): Promise<ConversationHistory | null> {
		const { threadId, projectId, agentId, userId, page } = params;
		if (page) {
			const detail = await this.agentExecutionService.getThreadDetailPage(
				threadId,
				projectId,
				agentId,
				userId,
				page,
			);
			if (!detail) return null;
			const oldest = detail.executions[0];
			return {
				...this.toConversationHistory(detail.executions),
				nextCursor: detail.hasOlder && oldest ? encodeChatHistoryCursor(oldest) : null,
			};
		}
		const detail = await this.agentExecutionService.getThreadDetail(
			threadId,
			projectId,
			agentId,
			userId,
		);
		if (!detail) return null;
		return this.toConversationHistory(detail.executions);
	}

	private toConversationHistory(executions: AgentExecution[]): ConversationHistory {
		return {
			messages: executionsToMessagesDto(executions),
			activeExecutionId:
				executions.findLast((execution) => execution.status === 'running')?.id ?? null,
		};
	}

	async cancelChatRun(params: CancelSuspendedRunParams): Promise<boolean> {
		return await this.chatExecutionService.cancelSuspended(params);
	}

	private async loadResumeCheckpoint(config: ResumeChatConfig): Promise<ResumeCheckpoint> {
		const { memoryScope, continuationInstruction } = await this.loadResumeMemory(config);
		const { scope, sandboxPrincipalHash } = await this.resolveResumeScope(config, memoryScope);
		return { memoryScope, sandboxPrincipalHash, scope, continuationInstruction };
	}

	private async loadResumeMemory({ agentId, runId, expectedMemory, toolCallId }: ResumeChatConfig) {
		const checkpointStatus = await this.n8nCheckpointStorage.getStatus(runId, agentId);
		if (checkpointStatus.status === 'expired') {
			throw new UserError(`Checkpoint ${runId} is expired and cannot be resumed`);
		}

		if (checkpointStatus.status === 'not-found') {
			throw new UserError(`Checkpoint ${runId} not found and cannot be resumed`);
		}

		const memoryScope = checkpointStatus.checkpoint?.persistence;
		if (!memoryScope) {
			throw new UserError(`Checkpoint ${runId} has no memory data and cannot be resumed`);
		}
		if (memoryScope.delegated === true) {
			throw new UserError('Delegated actions must be resumed through their parent agent');
		}
		if (
			(expectedMemory?.threadId !== undefined &&
				memoryScope.threadId !== expectedMemory.threadId) ||
			(expectedMemory?.resourceId !== undefined &&
				memoryScope.resourceId !== expectedMemory.resourceId)
		) {
			throw new UserError(`Checkpoint ${runId} does not belong to this chat`);
		}
		const { checkpoint } = checkpointStatus;
		if (getBackgroundApproval(checkpoint)?.call.toolCallId === toolCallId) {
			return {
				memoryScope,
				continuationInstruction:
					'The tool call that was waiting for external approval has returned. Use its result and the intervening conversation to continue the original request and tell the user what happened. Do not repeat this call.',
			};
		}
		const continuation = checkpoint.messageList?.toolContinuation;
		return {
			memoryScope,
			continuationInstruction:
				continuation?.toolCallId === toolCallId ? continuation.instruction : undefined,
		};
	}

	/**
	 * Check that the caller may resume this checkpoint, and pick the scope its
	 * runtime is rebuilt with. Draft and n8n Chat threads use their channel's
	 * setup. Every other thread must be project-scoped.
	 */
	private async resolveResumeScope(
		config: ResumeChatConfig,
		memoryScope: ResumeCheckpoint['memoryScope'],
	): Promise<Pick<ResumeCheckpoint, 'scope' | 'sandboxPrincipalHash'>> {
		const { agentId, projectId, runId, user, usePublishedVersion, chatSurface } = config;
		const notThisChat = () => new UserError(`Checkpoint ${runId} does not belong to this chat`);
		const isDraft = !usePublishedVersion && !isTaskRunMemoryResourceId(memoryScope.resourceId);
		if (isDraft || chatSurface === 'n8n-chat') {
			if (!user) throw notThisChat();
			const thread = {
				agentId,
				projectId,
				threadId: memoryScope.threadId,
				resourceId: memoryScope.resourceId,
				sessionMode: 'existing' as const,
				denied: notThisChat,
			};
			const setup = isDraft
				? await this.preparePreviewChat({
						...thread,
						user,
						previewChat: chatSurface === 'preview',
						// A suspended test run already marked its chat, so its sandbox is the test chat's.
						testChat:
							(await this.agentExecutionService.findThreadById(memoryScope.threadId))?.testChat ===
							true,
					})
				: await this.prepareN8nChat({
						...thread,
						userId: user.id,
						// `resumeForChat` already checked publication before the checkpoint
						// lookup. A resume keeps the old behavior of not querying it again.
						skipPublishedCheck: true,
					});
			const sandboxPrincipalHash = this.checkResumeSandbox(config, memoryScope, {
				always: setup.alwaysSandboxed,
				owner: { principalHash: setup.sandboxPrincipalHash },
			});
			return { scope: setup, sandboxPrincipalHash };
		}
		const thread = await this.agentExecutionService.findThreadById(memoryScope.threadId);
		if (
			userIdFromDraftChatMemoryResourceId(memoryScope.resourceId) ||
			userIdFromProductionChatMemoryResourceId(memoryScope.resourceId) ||
			!thread ||
			thread.projectId !== projectId ||
			thread.agentId !== agentId ||
			thread.accessScope !== 'project'
		) {
			throw notThisChat();
		}
		// A Run now checkpoint keeps the member who started it. The caller may be
		// another project member approving the action.
		const taskRun = isTaskRunMemoryResourceId(memoryScope.resourceId);
		const runtimeUser = usePublishedVersion
			? undefined
			: taskRun
				? await this.starterForTaskRun(memoryScope)
				: user;
		const sandboxPrincipalHash = this.checkResumeSandbox(config, memoryScope, {
			always: false,
			owner:
				usePublishedVersion || taskRun
					? undefined
					: {
							principalHash: runtimeUser
								? hashAgentSandboxPrincipal({ type: 'n8n-user', userId: runtimeUser.id })
								: undefined,
						},
		});
		return {
			scope: {
				access: { accessScope: 'project', ownerId: null },
				runtime: { user: runtimeUser },
			},
			sandboxPrincipalHash,
		};
	}

	/**
	 * The Run now starter, when the checkpoint names one whose sandbox principal
	 * still matches. A missing or disabled starter leaves the runtime unscoped.
	 */
	private async starterForTaskRun(
		memoryScope: ResumeCheckpoint['memoryScope'],
	): Promise<User | undefined> {
		const userId = taskRunStarterUserId(memoryScope.hostMetadata);
		const scope = decodeAgentSandboxHostMetadata(memoryScope.hostMetadata);
		if (
			!userId ||
			!scope ||
			hashAgentSandboxPrincipal({ type: 'n8n-user', userId }) !== scope.principalHash
		) {
			return undefined;
		}
		const starter = await this.userRepository.findByIdWithRole(userId);
		if (!starter || starter.disabled) return undefined;
		return starter;
	}

	private checkResumeSandbox(
		{ projectId, runId }: ResumeChatConfig,
		memoryScope: ResumeCheckpoint['memoryScope'],
		rule: ResumeSandboxRule,
	): AgentSandboxPrincipalHash | undefined {
		const sandboxScope = decodeAgentSandboxHostMetadata(memoryScope.hostMetadata);
		const sandboxPrincipalHash = sandboxScope?.principalHash;
		if (
			(this.agentSandboxRuntimeService.isEnabled() || rule.always) &&
			(!sandboxScope ||
				sandboxScope.projectId !== projectId ||
				!sandboxPrincipalHash ||
				(rule.owner !== undefined &&
					(!rule.owner.principalHash || sandboxPrincipalHash !== rule.owner.principalHash)))
		) {
			throw new UserError(`Checkpoint ${runId} is unavailable and cannot be resumed`);
		}
		return sandboxPrincipalHash;
	}

	/**
	 * Resume a suspended tool call and yield the resulting stream chunks.
	 * Used by chat integration handlers to continue an agent run after
	 * a human-in-the-loop action (button click, modal submission).
	 */
	async *resumeForChat(config: ResumeForChatConfig): AsyncGenerator<AgentExecutionStreamChunk> {
		const resume = { ...config, usePublishedVersion: config.usePublishedVersion ?? true };
		// Check this before the job/checkpoint lookups below, so an unpublished agent
		// always gets this error first, whatever state those lookups would hit.
		if (
			resume.chatSurface === 'n8n-chat' &&
			!(await this.agentRepository.isN8nChatPublished(resume.agentId, resume.projectId))
		) {
			throw new AgentN8nChatUnavailableError();
		}
		if (await this.resumeBackgroundForChat(resume)) return;
		const checkpoint = await this.loadResumeCheckpoint(resume);
		const simulationSession = await resume.simulation?.(checkpoint.memoryScope.threadId);
		// A test chat never resumes live. A caller that resolves no session gets an error instead.
		if (
			!simulationSession &&
			(await this.agentExecutionService.findThreadById(checkpoint.memoryScope.threadId))
				?.testChat === true
		) {
			throw new UserError('This test chat can only resume as a test run');
		}
		// n8n Chat has one canonical source; the caller doesn't need to pass it.
		const run = {
			...resume,
			source: resume.source ?? checkpoint.scope.source,
			simulationSession,
			...((await this.isScheduleTest(checkpoint.memoryScope.threadId))
				? { allowBackgroundTasks: false }
				: {}),
		};
		yield* this.withRuntime(
			async () => await this.getResumeRuntime(run, checkpoint),
			(runtime) => this.resumeRuntimeTurn(run, checkpoint, runtime),
		);
	}

	/**
	 * A schedule test runs and resumes like a scheduled run, without background
	 * tasks. The mark is on the thread, so every surface keeps it.
	 */
	private async isScheduleTest(threadId: string): Promise<boolean> {
		const thread = await this.agentExecutionService.findThreadById(threadId);
		return Boolean(thread?.testTaskId);
	}

	/**
	 * Approve or deny a gated action on a task session. The resume continues
	 * in the background, the same way a manual task run does.
	 */
	async resumeTaskApproval(config: {
		agentId: string;
		projectId: string;
		threadId: string;
		user: User;
		toolCallId: string;
		resumeData: unknown;
	}): Promise<void> {
		const { agentId, projectId, threadId, user, toolCallId, resumeData } = config;
		const thread = await this.agentExecutionService.findThreadById(threadId);
		const suspended = await this.agentExecutionService.findLatestSuspendedRun(threadId);
		if (
			!thread ||
			thread.projectId !== projectId ||
			thread.agentId !== agentId ||
			suspended?.source !== 'task' ||
			suspended.status !== 'awaiting'
		) {
			throw new UserError('This session has no approval to resume');
		}
		const runId = await this.n8nCheckpointStorage.findApprovalRunId(agentId, threadId, toolCallId);
		if (!runId) {
			throw new UserError(
				'This action is no longer available. The link may have expired or already been used.',
			);
		}
		const usePublishedVersion = thread.taskVersionId !== null;
		void this.drainTaskApprovalResume({
			agentId,
			projectId,
			threadId,
			runId,
			toolCallId,
			resumeData,
			user,
			usePublishedVersion,
			resourceId: thread.taskId ? taskRunMemoryResourceId(thread.taskId) : undefined,
		}).catch((error: unknown) => {
			// Scrub before logging. A platform error can quote the credential it failed with.
			const message = error instanceof Error ? error.message : String(error);
			this.logger.error('Task approval resume failed', {
				agentId,
				threadId,
				error: scrubSecretsInText(message),
			});
		});
	}

	private async drainTaskApprovalResume(config: {
		agentId: string;
		projectId: string;
		threadId: string;
		runId: string;
		toolCallId: string;
		resumeData: unknown;
		user: User;
		usePublishedVersion: boolean;
		resourceId: string | undefined;
	}): Promise<void> {
		const stream = this.resumeForChat({
			agentId: config.agentId,
			projectId: config.projectId,
			runId: config.runId,
			toolCallId: config.toolCallId,
			resumeData: config.resumeData,
			// The approver. A Run now runtime stays the starter named on the checkpoint.
			user: config.user,
			usePublishedVersion: config.usePublishedVersion,
			source: 'task',
			...(config.usePublishedVersion ? { integrationType: 'task' } : {}),
			expectedMemory: {
				threadId: config.threadId,
				...(config.resourceId ? { resourceId: config.resourceId } : {}),
			},
		});
		let chunkCount = 0;
		for await (const _chunk of stream) chunkCount += 1;
		this.logger.debug('Task approval resume finished', {
			agentId: config.agentId,
			threadId: config.threadId,
			chunkCount,
		});
	}

	async resumeBackgroundForChat(config: ResumeForChatConfig): Promise<boolean> {
		if (!config.runId.startsWith(BACKGROUND_APPROVAL_RUN_PREFIX)) return false;
		const job = await this.backgroundJobRepository.findById(
			config.runId.slice(BACKGROUND_APPROVAL_RUN_PREFIX.length),
			{},
		);
		if (!job || job.parentAgentId !== config.agentId || job.status !== 'suspended') {
			throw new UserError('This background approval is no longer available');
		}
		const resume = { ...config, usePublishedVersion: config.usePublishedVersion ?? true };
		const approval = await this.backgroundJobService.getOpenSuspension(job);
		if (
			approval?.kind !== 'approval' ||
			approval.token !== config.toolCallId ||
			!isAgentSandboxPrincipalHash(job.parentPrincipalHash) ||
			approval.scope.projectId !== config.projectId
		) {
			throw new UserError('This background approval is no longer available');
		}
		const memoryScope = {
			threadId: job.parentThreadId,
			resourceId: job.parentResourceId,
			hostMetadata: encodeAgentSandboxHostMetadata({
				projectId: config.projectId,
				principalHash: job.parentPrincipalHash,
			}),
		};
		if (
			(config.expectedMemory?.threadId !== undefined &&
				config.expectedMemory.threadId !== memoryScope.threadId) ||
			(config.expectedMemory?.resourceId !== undefined &&
				config.expectedMemory.resourceId !== memoryScope.resourceId)
		) {
			throw new UserError('This background approval does not belong to this chat');
		}
		const { scope } = await this.resolveResumeScope(resume, memoryScope);
		// n8n Chat is a direct conversation, not an external platform integration,
		// so it has no inbound message context to match against.
		if (resume.chatSurface === undefined && resume.usePublishedVersion) {
			const expected = approval.metadata.messageContext;
			const actual = config.messageContext;
			const destination = expected?.replyTarget ?? expected?.target;
			if (
				!expected ||
				!actual ||
				actual.platform !== expected.platform ||
				actual.integrationConnectionId !== expected.integrationConnectionId ||
				!destination?.threadId ||
				actual.target.threadId !== destination.threadId
			) {
				throw new UserError('This background approval does not belong to this chat');
			}
		}
		const { SubAgentBackgroundRunner } = await import(
			'./background/sub-agent-background-runner.js'
		);
		const { AgentsCredentialProvider } = await import('./adapters/agents-credential-provider.js');
		const { CredentialsService } = await import('@/credentials/credentials.service.js');
		// Preview runs resolve credentials as their user. A published run with no
		// user uses the publisher for the personal route only.
		const credentialUser = scope.runtime.user;
		let publishedById: string | undefined;
		if (!credentialUser && resume.usePublishedVersion) {
			const agent = await this.agentRepository.findByIdAndProjectId(
				job.subAgentId ?? job.parentAgentId,
				config.projectId,
			);
			publishedById = agent?.activeVersion?.publishedById ?? undefined;
		}
		await Container.get(SubAgentBackgroundRunner).resume(
			job,
			{ token: config.toolCallId, resumeData: config.resumeData },
			{
				projectId: config.projectId,
				parentAgentId: job.parentAgentId,
				credentialProvider: new AgentsCredentialProvider(
					Container.get(CredentialsService),
					config.projectId,
					credentialUser,
					job.subAgentId ?? undefined,
					{},
					publishedById,
				),
				...(publishedById !== undefined ? { publishedById } : {}),
				runType: resume.usePublishedVersion ? 'production' : 'test',
				workflowToolExecutionMode: resume.usePublishedVersion ? 'integrated' : 'manual',
				user: credentialUser,
			},
		);
		return true;
	}

	async deliverBackgroundApproval(
		config: Pick<ExecuteForWakeConfig, 'agentId' | 'projectId' | 'memory' | 'identity'>,
		title: string,
		approval: NonNullable<Awaited<ReturnType<AgentBackgroundJobService['getOpenSuspension']>>>,
	): Promise<void> {
		if (config.identity.type === 'draft') {
			await this.preparePreviewChat({
				agentId: config.agentId,
				projectId: config.projectId,
				threadId: config.memory.threadId,
				resourceId: config.memory.resourceId,
				user: config.identity.user,
				sessionMode: 'existing',
			});
			return;
		}
		const productionUserId = userIdFromProductionChatMemoryResourceId(config.memory.resourceId);
		if (productionUserId) {
			// The n8n Chat UI reads approvals from the background-tasks list route, so delivery needs only an access check.
			await this.prepareN8nChat({
				agentId: config.agentId,
				projectId: config.projectId,
				threadId: config.memory.threadId,
				resourceId: config.memory.resourceId,
				userId: productionUserId,
				sessionMode: 'existing',
			});
			return;
		}
		const delivery = await this.getWakeDelivery(
			config.agentId,
			config.projectId,
			config.identity.integrationType,
			approval.metadata.messageContext,
		);
		try {
			await delivery.bridge.deliverBackgroundApproval(delivery.threadId, {
				jobId: approval.metadata.jobId,
				title,
				token: approval.token,
				toolCall: {
					type: 'tool-call-suspended',
					runId: approval.runId,
					toolCallId: approval.pending.toolCallId,
					toolName: approval.pending.toolName,
					input: approval.pending.input,
					suspendPayload: approval.pending.suspendPayload,
					resumeSchema: approval.pending.resumeSchema,
				},
			});
		} finally {
			delivery.release();
		}
	}

	/**
	 * Execute an agent for the in-app test chat and yield stream chunks.
	 */
	async *executeForChat(config: ExecuteForChatConfig): AsyncGenerator<AgentExecutionStreamChunk> {
		const sessionMode = config.sessionMode ?? 'new';
		const setup = await this.preparePreviewChat({
			agentId: config.agentId,
			projectId: config.projectId,
			threadId: config.memory.threadId,
			resourceId: config.memory.resourceId,
			user: config.user,
			previewChat: config.previewChat,
			sessionMode,
		});
		// Every new draft turn passes here: the Preview queue, MCP and Instance AI.
		const scheduleTest = await this.isScheduleTest(config.memory.threadId);
		// A schedule test runs one turn, like the scheduled run. Only the Preview queue
		// creates a test session and admits its first turn, so any other turn is a follow-up.
		if (scheduleTest && !config.admittedExecution) {
			throw new UserError('A schedule test runs once. Start a new session to chat with the agent.');
		}
		const simulationSession = await config.simulation?.(config.memory.threadId);
		const draft = {
			...config,
			sessionMode,
			simulationSession,
			...(scheduleTest ? { allowBackgroundTasks: false } : {}),
		};
		// The session is known only after the access check, and a new test chat is marked only
		// when its turn starts, so the test chat's own sandbox is chosen here.
		const draftSetup = simulationSession
			? {
					...setup,
					sandboxPrincipalHash: draftSandboxPrincipalHash(
						config.user.id,
						config.memory.threadId,
						true,
					),
				}
			: setup;
		yield* this.withRuntime(
			async () => await this.getDraftChatRuntime(draft, draftSetup),
			async (runtime) => await this.streamDraftChatResponse(draft, runtime, draftSetup),
		);
	}

	/**
	 * Execute a published agent for a chat integration (Slack, Telegram, …).
	 *
	 * Loads the published snapshot — never the draft.
	 */
	async *executeForChatPublished(
		config: ExecuteForChatPublishedConfig,
	): AsyncGenerator<AgentExecutionStreamChunk> {
		const {
			agentId,
			projectId,
			message,
			modelMessage,
			author,
			memory,
			integrationType,
			attachments,
			sandboxPrincipalHash,
			sessionMode = 'new',
		} = config;
		await this.beforeProductionExecution(agentId);

		// Published integration runtimes have no n8n user but are isolated by
		// their external caller's hashed workspace principal.
		yield* this.withRuntime(
			async () =>
				await this.getRuntimeOrRecordFailure(
					{
						agentId,
						projectId,
						ctx: config.ctx,
						integrationType,
						usePublishedVersion: true,
						sandboxPrincipalHash,
						allowBackgroundTasks: config.allowBackgroundTasks,
					},
					{
						threadId: memory.threadId,
						resourceId: memory.resourceId,
						userMessage: message,
						author,
						attachments,
						messageOrigin: {
							integrationConnectionId: config.messageContext?.integrationConnectionId,
							platformMessageId: config.messageContext?.messageId,
						},
						source: integrationType,
						access: { accessScope: 'project', ownerId: null },
						sessionMode,
						admittedExecution: config.admittedExecution,
					},
				),
			async (runtime) => {
				let messageContext = config.messageContext;
				if (messageContext && config.contextConversation) {
					messageContext = inheritIntegrationMessageContext(
						messageContext,
						await this.integrationMessageContextService.getLatestForIncoming(memory.threadId),
					);
				}
				const selectedContext = messageContext;
				const conversation = config.contextConversation;
				const episodicScope = config.episodicScope;
				return this.streamChatResponse({
					ctx: config.ctx,
					admittedExecution: config.admittedExecution,
					abortSignal: config.abortSignal,
					onAdmitted:
						(selectedContext && conversation) || episodicScope
							? async () => {
									if (selectedContext && conversation) {
										await this.integrationMessageContextService.installIncoming(
											selectedContext,
											memory,
											conversation,
										);
									}
									if (episodicScope) {
										await this.persistIntegrationEpisodicScope(
											memory.threadId,
											memory.resourceId,
											episodicScope,
										);
									}
								}
							: undefined,
					messageContext,
					episodicScope: config.episodicScope,
					access: { accessScope: 'project', ownerId: null },
					agentInstance: runtime.agent,
					agentAccount: runtime.agentAccount,
					toolRegistry: runtime.toolRegistry,
					mcpServerAttributions: runtime.mcpServerAttributions,
					budget: runtime.budget,
					modelCredentialGatewayManaged: runtime.modelCredentialGatewayManaged,
					toolGuardrails: runtime.toolGuardrails,
					modelGuardrails: runtime.modelGuardrails,
					guardrailModel: runtime.guardrailModel,
					guardrailModelId: runtime.guardrailModelId,
					guardrailWorkflowContext: runtime.guardrailWorkflowContext,
					guardrailApproval: runtime.guardrailApproval,
					agentId,
					message,
					modelMessage,
					author,
					requester:
						author && integrationType && integrationType !== 'task'
							? { ...author, source: integrationType }
							: undefined,
					attachments,
					memory,
					projectId: runtime.projectId,
					source: integrationType,
					telemetry: {
						runType: 'production',
						configuration: runtime.telemetryConfiguration,
					},
					sandboxPrincipalHash,
					sessionMode,
				});
			},
		);
	}

	async *executeForN8nChatPublished(
		config: ExecuteForN8nChatPublishedConfig,
	): AsyncGenerator<AgentExecutionStreamChunk> {
		const {
			agentId,
			projectId,
			message,
			memory,
			attachments,
			user,
			abortSignal,
			sessionMode = 'new',
		} = config;
		const setup = await this.prepareN8nChat({
			agentId,
			projectId,
			threadId: memory.threadId,
			resourceId: memory.resourceId,
			userId: user.id,
			sessionMode,
		});
		await this.beforeProductionExecution(agentId);
		yield* this.withRuntime(
			async () =>
				await this.getRuntimeOrRecordFailure(
					{
						agentId,
						projectId,
						ctx: config.ctx,
						integrationType: setup.runtime.integrationType,
						usePublishedVersion: setup.runtime.usePublishedVersion,
						sandboxPrincipalHash: setup.sandboxPrincipalHash,
						attributionUserId: setup.runtime.attributionUserId,
					},
					{
						threadId: memory.threadId,
						resourceId: memory.resourceId,
						userMessage: message,
						attachments,
						source: setup.source,
						access: setup.access,
						sessionMode,
						abortSignal,
						admittedExecution: config.admittedExecution,
					},
				),
			async (runtime) => {
				const messageContext = this.createN8nChatMessageContext(memory, user.id);
				return this.streamChatResponse({
					ctx: config.ctx,
					admittedExecution: config.admittedExecution,
					access: setup.access,
					messageContext,
					onAdmitted: async () =>
						await this.integrationMessageContextService.setLatest(
							memory.threadId,
							memory.resourceId,
							messageContext,
						),
					agentInstance: runtime.agent,
					agentAccount: runtime.agentAccount,
					toolRegistry: runtime.toolRegistry,
					mcpServerAttributions: runtime.mcpServerAttributions,
					budget: runtime.budget,
					modelCredentialGatewayManaged: runtime.modelCredentialGatewayManaged,
					toolGuardrails: runtime.toolGuardrails,
					modelGuardrails: runtime.modelGuardrails,
					guardrailModel: runtime.guardrailModel,
					guardrailModelId: runtime.guardrailModelId,
					guardrailWorkflowContext: runtime.guardrailWorkflowContext,
					guardrailApproval: runtime.guardrailApproval,
					agentId,
					projectId,
					message,
					memory,
					attachments,
					userId: user.id,
					requester: reviewRequesterForUser(user, N8N_CHAT_INTEGRATION_TYPE),
					chatSurface: setup.surface,
					source: setup.source,
					telemetry: { runType: 'production', configuration: runtime.telemetryConfiguration },
					sandboxPrincipalHash: setup.sandboxPrincipalHash,
					sessionMode,
					abortSignal,
					pauseReport: config.pauseReport,
					hideUserMessageFromTranscript: config.hideUserMessageFromTranscript,
					onExecutionStarted: config.onExecutionStarted,
					onExecutionRecorded: config.onExecutionRecorded,
				});
			},
		);
	}

	/**
	 * Execute a published agent for the Public API run endpoint. Like n8n Chat,
	 * the run belongs to an n8n user, but no chat surface shows it, so the
	 * execution never registers as a chat execution — the stop endpoint aborts
	 * it through the execution controller.
	 */
	async *executeForPublicApiPublished(
		config: ExecuteForPublicApiPublishedConfig,
	): AsyncGenerator<AgentExecutionStreamChunk> {
		const {
			agentId,
			projectId,
			message,
			memory,
			attachments,
			user,
			abortSignal,
			sessionMode = 'new',
		} = config;
		const setup = await this.preparePublicApiChat({
			agentId,
			projectId,
			threadId: memory.threadId,
			resourceId: memory.resourceId,
			userId: user.id,
			sessionMode,
		});
		await this.beforeProductionExecution(agentId);
		yield* this.withRuntime(
			async () =>
				await this.getRuntimeOrRecordFailure(
					{
						agentId,
						projectId,
						ctx: config.ctx,
						integrationType: setup.runtime.integrationType,
						usePublishedVersion: setup.runtime.usePublishedVersion,
						sandboxPrincipalHash: setup.sandboxPrincipalHash,
						attributionUserId: setup.runtime.attributionUserId,
						// The Public API is a synchronous channel: nothing can receive a
						// background job wake, so the run schedules no background tasks.
						allowBackgroundTasks: false,
					},
					{
						threadId: memory.threadId,
						resourceId: memory.resourceId,
						userMessage: message,
						attachments,
						source: setup.source,
						access: setup.access,
						sessionMode,
						abortSignal,
						admittedExecution: config.admittedExecution,
						onExecutionRecorded: config.onExecutionRecorded,
					},
				),
			async (runtime) => {
				return this.streamChatResponse({
					ctx: config.ctx,
					admittedExecution: config.admittedExecution,
					access: setup.access,
					agentInstance: runtime.agent,
					agentAccount: runtime.agentAccount,
					toolRegistry: runtime.toolRegistry,
					mcpServerAttributions: runtime.mcpServerAttributions,
					budget: runtime.budget,
					modelCredentialGatewayManaged: runtime.modelCredentialGatewayManaged,
					toolGuardrails: runtime.toolGuardrails,
					modelGuardrails: runtime.modelGuardrails,
					guardrailModel: runtime.guardrailModel,
					guardrailWorkflowContext: runtime.guardrailWorkflowContext,
					guardrailApproval: runtime.guardrailApproval,
					agentId,
					projectId,
					message,
					memory,
					attachments,
					userId: user.id,
					requester: reviewRequesterForUser(user, PUBLIC_API_SOURCE),
					source: setup.source,
					telemetry: { runType: 'production', configuration: runtime.telemetryConfiguration },
					sandboxPrincipalHash: setup.sandboxPrincipalHash,
					sessionMode,
					abortSignal,
					onExecutionStarted: config.onExecutionStarted,
					onExecutionRecorded: config.onExecutionRecorded,
				});
			},
		);
	}

	/**
	 * Execute a published agent for a scheduled task, stamping `source='task'`
	 * and the originating `taskId` on the recorded session for traceability.
	 */
	async *executeForTaskPublished(
		config: ExecuteForTaskPublishedConfig,
	): AsyncGenerator<AgentExecutionStreamChunk> {
		const { agentId, projectId, message, memory, taskId, taskVersionId } = config;
		await this.beforeProductionExecution(agentId);

		// Cron-fired runs have no n8n user and reuse the scheduled task's scope.
		const sandboxPrincipalHash = hashAgentSandboxPrincipal({ type: 'scheduled-task', taskId });
		yield* this.withRuntime(
			async () =>
				await this.getRuntimeOrRecordFailure(
					{
						agentId,
						projectId,
						ctx: config.ctx,
						integrationType: 'task',
						usePublishedVersion: true,
						sandboxPrincipalHash,
						allowBackgroundTasks: false,
					},
					{
						threadId: memory.threadId,
						resourceId: memory.resourceId,
						userMessage: message,
						source: 'task',
						taskId,
						taskVersionId,
						access: { accessScope: 'project', ownerId: null },
					},
				),
			(runtime) =>
				this.streamChatResponse({
					ctx: config.ctx,
					agentInstance: runtime.agent,
					agentAccount: runtime.agentAccount,
					toolRegistry: runtime.toolRegistry,
					mcpServerAttributions: runtime.mcpServerAttributions,
					budget: runtime.budget,
					modelCredentialGatewayManaged: runtime.modelCredentialGatewayManaged,
					toolGuardrails: runtime.toolGuardrails,
					modelGuardrails: runtime.modelGuardrails,
					guardrailModel: runtime.guardrailModel,
					guardrailModelId: runtime.guardrailModelId,
					guardrailWorkflowContext: runtime.guardrailWorkflowContext,
					guardrailApproval: runtime.guardrailApproval,
					agentId,
					message,
					memory,
					projectId: runtime.projectId,
					source: 'task',
					taskId,
					taskVersionId,
					access: { accessScope: 'project', ownerId: null },
					telemetry: {
						runType: 'production',
						configuration: runtime.telemetryConfiguration,
					},
					sandboxPrincipalHash,
				}),
		);
	}

	/**
	 * Execute a task on demand against the current (draft) config as the
	 * requesting user.
	 */
	async *executeForTaskNow(
		config: ExecuteForTaskNowConfig,
	): AsyncGenerator<AgentExecutionStreamChunk> {
		const { agentId, projectId, user, message, memory, taskId } = config;

		// `user` is always set (see ExecuteForTaskNowConfig) — manual "Run now"
		// runs get a runtime scoped to the requesting user's tool access, same
		// as the in-app test chat.
		const sandboxPrincipalHash = hashAgentSandboxPrincipal({
			type: 'n8n-user',
			userId: user.id,
		});
		yield* this.withRuntime(
			async () =>
				await this.getRuntimeOrRecordFailure(
					{
						agentId,
						projectId,
						ctx: config.ctx,
						user,
						integrationType: 'task',
						sandboxPrincipalHash,
						allowBackgroundTasks: false,
					},
					{
						threadId: memory.threadId,
						resourceId: memory.resourceId,
						userMessage: message,
						source: 'task',
						taskId,
						access: { accessScope: 'project', ownerId: null },
					},
				),
			(runtime) =>
				this.streamChatResponse({
					ctx: config.ctx,
					agentInstance: runtime.agent,
					agentAccount: runtime.agentAccount,
					toolRegistry: runtime.toolRegistry,
					mcpServerAttributions: runtime.mcpServerAttributions,
					budget: runtime.budget,
					modelCredentialGatewayManaged: runtime.modelCredentialGatewayManaged,
					toolGuardrails: runtime.toolGuardrails,
					modelGuardrails: runtime.modelGuardrails,
					guardrailModel: runtime.guardrailModel,
					guardrailModelId: runtime.guardrailModelId,
					guardrailWorkflowContext: runtime.guardrailWorkflowContext,
					guardrailApproval: runtime.guardrailApproval,
					agentId,
					userId: user.id,
					message,
					memory,
					projectId: runtime.projectId,
					source: 'task',
					taskId,
					access: { accessScope: 'project', ownerId: null },
					telemetry: {
						runType: 'test',
						configuration: runtime.telemetryConfiguration,
					},
					sandboxPrincipalHash,
				}),
		);
	}

	async executeForWake(config: ExecuteForWakeConfig): Promise<void> {
		const { agentId, memory, identity, abortSignal } = config;
		// A schedule test runs one turn, like the scheduled run. It takes no wake.
		if (await this.isScheduleTest(memory.threadId)) {
			throw new OperationalError('A schedule test session takes no background job wake');
		}
		const isDraft = identity.type === 'draft';
		const productionUserId = isDraft
			? undefined
			: userIdFromProductionChatMemoryResourceId(memory.resourceId);
		// Draft and n8n Chat wakes run on their chat channel. Other published
		// wakes belong to a chat integration and reply through it.
		let setup: ChatChannelSetup | undefined;
		if (productionUserId && !isDraft) {
			if (
				identity.integrationType !== N8N_CHAT_INTEGRATION_TYPE ||
				identity.principalHash !==
					hashAgentSandboxPrincipal({ type: 'n8n-user', userId: productionUserId })
			) {
				throw new OperationalError('Production n8n Chat wake identity is no longer valid');
			}
			try {
				setup = await this.prepareN8nChat({
					agentId,
					projectId: config.projectId,
					threadId: memory.threadId,
					resourceId: memory.resourceId,
					userId: productionUserId,
					sessionMode: 'existing',
				});
			} catch {
				// A silent return would mark these job results consumed and lose them.
				throw new OperationalError('Production n8n Chat wake identity is no longer valid');
			}
		}
		// A wake runs unsimulated, so a test chat never gets one. Throwing keeps the job results.
		if (
			isDraft &&
			(await this.agentExecutionService.findThreadById(memory.threadId))?.testChat === true
		) {
			throw new OperationalError('A test chat does not run background wakes');
		}
		if (isDraft) {
			setup = await this.prepareDraftWake({
				agentId,
				projectId: config.projectId,
				threadId: memory.threadId,
				resourceId: memory.resourceId,
				user: identity.user,
			});
		} else {
			await this.externalHooks.run('agent.preExecute', [agentId]);
		}
		const access: AgentThreadAccess = setup?.access ?? { accessScope: 'project', ownerId: null };
		const integrationType = isDraft ? N8N_CHAT_INTEGRATION_TYPE : identity.integrationType;
		const isNewSession = config.sessionMode === 'new';

		const messageContext = isNewSession
			? null
			: await this.integrationMessageContextService.getLatest(memory.threadId);
		const episodicScope =
			!isDraft && !productionUserId && !isNewSession
				? await this.loadIntegrationEpisodicScope(memory.threadId, memory.resourceId)
				: undefined;
		const delivery =
			setup || isNewSession
				? undefined
				: await this.getWakeDelivery(agentId, config.projectId, integrationType, messageContext);
		let usageWrite: Promise<void> | undefined;
		const wakeConfig: ExecuteForWakeConfig = {
			...config,
			onRuntimeStarted: () => {
				config.onRuntimeStarted?.();
				if (!isDraft) usageWrite = this.recordProductionExecution();
			},
		};
		const stream = this.withRuntime(
			async () => await this.getWakeRuntime(config, setup, access, integrationType),
			(runtime) =>
				this.streamWakeResponse(
					this.streamWakeTurn(
						wakeConfig,
						runtime,
						setup,
						access,
						integrationType,
						messageContext,
						episodicScope,
					),
					abortSignal,
					delivery,
					messageContext?.interactingUserId,
					memory.threadId,
				),
		);
		try {
			for await (const _chunk of stream) {
				// Complete execution and reply delivery before closing the runtime.
			}
		} finally {
			delivery?.release();
			await usageWrite;
		}
	}

	private async *streamWakeResponse(
		stream: AsyncGenerator<AgentExecutionStreamChunk>,
		abortSignal: AbortSignal,
		delivery?: { bridge: AgentChatBridge; threadId: string },
		cardRecipientId?: string,
		agentThreadId?: string,
	): AsyncGenerator<AgentExecutionStreamChunk> {
		const chunks: AgentExecutionStreamChunk[] = [];
		let runError: unknown;
		for await (const chunk of stream) {
			if (delivery) chunks.push(chunk);
			if (chunk.type === 'error') runError = chunk.error;
			if (chunk.type === 'finish' && chunk.finishReason === 'error') runError ??= chunk;
			if (chunk.type === 'finish' && chunk.guardrail?.code === 'background-pause-report')
				runError ??= chunk;
			yield chunk;
		}
		// Leave failed job results pending so the caller can retry delivery.
		if (runError !== undefined) {
			throw new OperationalError('Background job wake failed', { cause: runError });
		}
		abortSignal.throwIfAborted();
		if (delivery)
			await delivery.bridge.deliverWakeResponse(
				delivery.threadId,
				chunks,
				cardRecipientId,
				agentThreadId,
			);
	}

	private async getWakeDelivery(
		agentId: string,
		projectId: string,
		integrationType: string,
		context: IntegrationMessageContext | null,
	): Promise<{ bridge: AgentChatBridge; threadId: string; release: () => void }> {
		const route = replyRouteOf(context, integrationType);
		if (!route) throw new OperationalError('Background job wake has no reply context');

		// Use the stored connection so results return to the correct workspace.
		const { ChatIntegrationService } = await import('./integrations/chat-integration.service.js');
		const lease = await Container.get(ChatIntegrationService).leaseReplyBridge(
			agentId,
			projectId,
			integrationType,
			route.credentialId,
		);
		if (!lease) throw new OperationalError('Background job wake chat connection is unavailable');
		return { ...lease, threadId: route.threadId };
	}

	/**
	 * Stream an agent response, record it, and yield each chunk.
	 */
	async *streamChatResponse(
		config: StreamChatResponseConfig,
	): AsyncGenerator<AgentExecutionStreamChunk> {
		// Admitted runs and background continuations can finish after Agents is disabled.
		if (!config.admittedExecution && !config.isWakeRun) {
			await this.settingsService.assertEnabled();
		}

		yield* this.turnExecutionService.execute({
			ctx: config.ctx,
			admittedExecution: config.admittedExecution,
			onAdmitted: config.onAdmitted,
			onRuntimeStarted: config.onRuntimeStarted,
			agentInstance: config.agentInstance,
			agentAccount: config.agentAccount,
			toolRegistry: config.toolRegistry,
			mcpServerAttributions: config.mcpServerAttributions,
			context: {
				projectId: config.projectId,
				agentId: config.agentId,
				threadId: config.memory.threadId,
			},
			backgroundJobSignal: config.backgroundJobSignal,
			onExecutionRecorded: config.onExecutionRecorded,
			chatSurface: config.chatSurface,
			...simulationChatController(config),
			acceptsSteering: !config.pauseReport,
			onExecutionStarted: config.onExecutionStarted,
			onSettled:
				config.isWakeRun || config.skipBackgroundWake
					? undefined
					: async () => await this.requestPendingBackgroundWake(config.memory.threadId),
			...(config.simulationSession
				? {
						getToolSimulation: (toolCallId: string) =>
							config.simulationSession?.peekDecision(toolCallId),
					}
				: {}),
			prepare: async () => await this.prepareChatTurn(config),
		});
	}

	/**
	 * Continue one claimed run from its last finished step. A run that cannot
	 * continue is marked interrupted.
	 */
	async resumeInterruptedExecution(execution: RunningAgentExecution): Promise<void> {
		let runtime: AgentRuntime | undefined;
		try {
			const full = await this.agentExecutionService.findExecutionById(execution.id);
			const thread = full ? await this.agentExecutionService.findThreadById(full.threadId) : null;
			const checkpoint =
				full && thread
					? await this.n8nCheckpointStorage.findRunningStepForExecution(
							thread.agentId,
							thread.id,
							full.id,
						)
					: undefined;
			const resourceId = checkpoint?.state.persistence?.resourceId;
			const owner = thread?.ownerId
				? await this.userRepository.findByIdWithRole(thread.ownerId)
				: undefined;
			if (
				!full ||
				!thread ||
				full.parentExecutionId ||
				thread.testChat ||
				!checkpoint ||
				!resourceId ||
				(thread.ownerId && !owner)
			) {
				await this.abandonClaimedExecution(execution);
				return;
			}

			const draft = full.source === 'chat' || full.source === 'preview';
			const chatSurface =
				thread.accessScope === 'user'
					? draft
						? ('preview' as const)
						: full.source === N8N_CHAT_PRODUCTION_SOURCE
							? ('n8n-chat' as const)
							: undefined
					: undefined;
			// The sandbox scope of the crashed run rides on its step checkpoint.
			// A sandbox-enabled instance cannot rebuild the runtime without it.
			const sandboxScope = decodeAgentSandboxHostMetadata(
				checkpoint.state.persistence?.hostMetadata,
			);
			if (
				this.agentSandboxRuntimeService.isEnabled() &&
				(!sandboxScope ||
					sandboxScope.projectId !== thread.projectId ||
					!sandboxScope.principalHash)
			) {
				this.logger.warn('Cannot resume an interrupted agent execution without its sandbox scope', {
					executionId: execution.id,
					threadId: execution.threadId,
				});
				await this.abandonClaimedExecution(execution);
				return;
			}
			runtime = await this.runtimeLoader.loadRuntime({
				agentId: thread.agentId,
				projectId: thread.projectId,
				usePublishedVersion: !draft,
				previewChat: draft,
				integrationType:
					draft || full.source === N8N_CHAT_PRODUCTION_SOURCE
						? N8N_CHAT_INTEGRATION_TYPE
						: (full.source ?? undefined),
				// Published runs keep the project-scoped runtime. Only draft runs
				// are scoped to the thread owner.
				user: draft ? (owner ?? undefined) : undefined,
				attributionUserId: owner?.id,
				...(sandboxScope?.principalHash
					? { sandboxPrincipalHash: sandboxScope.principalHash }
					: {}),
				// Synchronous channels cannot receive a background job wake, so
				// their runs schedule no background tasks. Matches the normal
				// start paths of the Public API, the webhook channel, and tasks.
				allowBackgroundTasks:
					thread.taskId === null &&
					full.source !== PUBLIC_API_SOURCE &&
					full.source !== WEBHOOK_INTEGRATION_TYPE,
			});
			const timeline =
				full.timeline ??
				(await this.agentExecutionService.findExecutionTimeline(
					thread.agentId,
					thread.id,
					full.id,
				)) ??
				[];
			const recording: StartExecutionParams = {
				projectId: thread.projectId,
				agentId: thread.agentId,
				agentName: thread.agentName,
				threadId: thread.id,
				resourceId,
				userMessage: full.userMessage,
				author: full.author ?? undefined,
				attachments: full.attachments ?? undefined,
				source: full.source ?? undefined,
				access: { ownerId: thread.ownerId, accessScope: thread.accessScope },
				sessionMode: 'existing',
			};
			// A recovered turn runs under the same guardrails, budget, and
			// telemetry as the turn the process started. The SDK restores none
			// of them from the checkpoint.
			const budgetInput = {
				budget: runtime.budget,
				sessionId: thread.id,
				agentId: thread.agentId,
				...(runtime.modelCredentialGatewayManaged ? { modelCredentialGatewayManaged: true } : {}),
			};
			const tracing = await this.agentRunTracingService.build({
				agentId: thread.agentId,
				projectId: thread.projectId,
				threadId: thread.id,
				userId: owner?.id,
				source: full.source ?? 'unknown',
				modelId: modelIdFromSnapshot(runtime.agent.snapshot.model),
			});
			const crashResumeOptions = withToolGuardrails(
				withBudgetGuardrail(
					{
						stepCheckpoints: true,
						executionCounter: createAgentExecutionCounter(this.agentUsageTelemetry, {
							agentId: thread.agentId,
							userId: owner?.id,
							runType: draft ? 'test' : 'production',
							source: full.source ?? undefined,
						}),
						...modelStreamStallOptions(this.aiConfig),
						...(tracing ? { telemetry: tracing } : {}),
					},
					budgetInput,
				),
				{
					toolGuardrails: runtime.toolGuardrails,
					modelGuardrails: runtime.modelGuardrails,
					toolRegistry: runtime.toolRegistry,
					guardrailModel: runtime.guardrailModel,
					guardrailModelId: runtime.guardrailModelId,
					budget: budgetChargeOptions(budgetInput),
					guardrailWorkflowContext: runtime.guardrailWorkflowContext,
					guardrailApproval: runtime.guardrailApproval,
				},
			);
			try {
				// The session record keeps the continued text. This sweep has no open client.
				for await (const chunk of this.turnExecutionService.execute({
					agentInstance: runtime.agent,
					agentAccount: runtime.agentAccount,
					toolRegistry: runtime.toolRegistry,
					mcpServerAttributions: runtime.mcpServerAttributions,
					context: recording,
					chatSurface,
					admittedExecution: {
						executionId: full.id,
						startedAt: full.startedAt ?? new Date(),
						inputMessageIds: full.inputMessageIds ?? [],
					},
					seedTimeline: timeline,
					prepare: async () => ({
						type: 'crash-resume',
						runId: checkpoint.runId,
						contextNotes: [RESTART_CONTEXT_NOTE],
						options: crashResumeOptions,
						recording,
					}),
				})) {
					void chunk;
				}
			} catch (error) {
				this.logger.error('Failed to resume an interrupted agent execution', {
					executionId: execution.id,
					threadId: execution.threadId,
					error,
				});
			}
			const current = await this.agentExecutionService.findExecutionById(execution.id);
			if (current?.status === 'running') await this.abandonClaimedExecution(execution);
		} catch (error) {
			this.logger.error('Failed to resume an interrupted agent execution', {
				executionId: execution.id,
				threadId: execution.threadId,
				error,
			});
			await this.abandonClaimedExecution(execution);
		} finally {
			if (runtime) await this.runtimeLoader.closeRuntime(runtime.agent, runtime.agentId);
		}
	}

	/** Mark a claimed run interrupted. A row that already finished stays as it is. */
	async abandonClaimedExecution(execution: RunningAgentExecution): Promise<void> {
		const current = await this.agentExecutionService.findExecutionById(execution.id);
		if (current?.status !== 'running') return;
		this.agentExecutionService.detachExecution(execution.id);
		const guard = { ownerKey: this.cluster.instanceKey ?? undefined };
		if (await this.agentExecutionService.finalizeInterruptedExecution(execution, guard)) {
			this.logger.info('Marked abandoned agent execution as interrupted', {
				executionId: execution.id,
				threadId: execution.threadId,
			});
		}
	}

	private async *withRuntime(
		load: () => Promise<AgentRuntime>,
		use: (
			runtime: AgentRuntime,
		) =>
			| AsyncGenerator<AgentExecutionStreamChunk>
			| Promise<AsyncGenerator<AgentExecutionStreamChunk>>,
	): AsyncGenerator<AgentExecutionStreamChunk> {
		const runtime = await load();
		try {
			yield* await use(runtime);
		} finally {
			await this.runtimeLoader.closeRuntime(runtime.agent, runtime.agentId);
		}
	}

	private async requestPendingBackgroundWake(threadId: string): Promise<void> {
		try {
			const { AgentWakeService } = await import('./background/agent-wake.service.js');
			await Container.get(AgentWakeService).onParentTurnFinished(threadId);
		} catch (error) {
			this.logger.warn('Failed to request pending background job delivery', { threadId, error });
		}
	}

	/** Record runtime initialization failures before reporting them to the caller. */
	private async getRuntimeOrRecordFailure(
		params: LoadAgentRuntimeParams,
		session: Pick<
			StartExecutionParams,
			| 'threadId'
			| 'resourceId'
			| 'messageOrigin'
			| 'hideUserMessageFromTranscript'
			| 'userMessage'
			| 'author'
			| 'attachments'
			| 'source'
			| 'taskId'
			| 'taskVersionId'
			| 'access'
			| 'sessionMode'
			| 'resumeRunId'
		> & {
			admittedExecution?: AgentExecutionAdmission;
			onExecutionRecorded?: (executionId: string) => void;
			abortSignal?: AbortSignal;
			automaticContinuationRunId?: string;
			isWakeRun?: boolean;
		},
	): Promise<AgentRuntime> {
		const {
			onExecutionRecorded,
			abortSignal,
			automaticContinuationRunId,
			admittedExecution,
			isWakeRun,
			...recording
		} = session;
		abortSignal?.throwIfAborted();
		if (!admittedExecution && !recording.resumeRunId && !isWakeRun) {
			await this.settingsService.assertEnabled();
		}
		try {
			return await this.runtimeLoader.loadRuntime(params);
		} catch (error) {
			abortSignal?.throwIfAborted();
			const { agentId, projectId } = params;
			let agent;
			let selected;
			try {
				agent = await this.agentRepository.findByIdAndProjectId(agentId, projectId);
				if (agent) {
					selected = await resolveAgentRunSource(
						agent,
						params.usePublishedVersion === true && Boolean(agent.activeVersion?.schema),
						this.agentSkillRefs,
						{},
						// The record of a rejected run needs the content of an archived agent.
						{ allowArchived: true },
					);
				}
			} catch (cause) {
				throw new AgentExecutionRecordingError({ phase: 'create', cause, executionError: error });
			}
			abortSignal?.throwIfAborted();
			if (agent && selected) {
				const failed = {
					...recording,
					agentId,
					agentName: selected.agent.schema?.name ?? agent.name,
					projectId,
					telemetry: {
						userId: params.attributionUserId ?? params.user?.id,
						runType: params.usePublishedVersion ? ('production' as const) : ('test' as const),
						configuration: buildAgentConfigurationTelemetry(selected),
					},
				};
				if (admittedExecution) {
					await this.turnExecutionService.recordFailedAdmission(admittedExecution, failed, error);
				} else {
					await this.turnExecutionService.recordFailedStart(failed, error, onExecutionRecorded, {
						previewChat: params.previewChat,
						automaticContinuationRunId,
					});
				}
			}
			throw error;
		}
	}

	private async getResumeRuntime(config: ResumeChatConfig, checkpoint: ResumeCheckpoint) {
		const {
			agentId,
			projectId,
			runId,
			source,
			integrationType,
			usePublishedVersion,
			onExecutionRecorded,
			abortSignal,
			chatSurface,
			allowBackgroundTasks,
		} = config;
		const previewChat = chatSurface === 'preview';
		const { memoryScope, sandboxPrincipalHash, scope } = checkpoint;
		return await this.getRuntimeOrRecordFailure(
			{
				agentId,
				projectId,
				ctx: config.ctx,
				usePublishedVersion,
				integrationType,
				allowBackgroundTasks,
				user: scope.runtime.user,
				attributionUserId: scope.runtime.attributionUserId,
				...(sandboxPrincipalHash ? { sandboxPrincipalHash } : {}),
				previewChat,
				...simulationRuntimeParams(config.simulationSession),
			},
			{
				threadId: memoryScope.threadId,
				resourceId: memoryScope.resourceId,
				resumeRunId: runId,
				userMessage: null,
				source,
				onExecutionRecorded,
				abortSignal,
				access: scope.access,
				automaticContinuationRunId:
					previewChat && config.automaticPreviewContinuation ? runId : undefined,
				sessionMode: 'existing',
			},
		);
	}

	private resumeRuntimeTurn(
		config: ResumeChatConfig,
		checkpoint: ResumeCheckpoint,
		runtime: AgentRuntime,
	) {
		const threadId = checkpoint.memoryScope.threadId;
		return this.turnExecutionService.execute({
			ctx: config.ctx,
			agentInstance: runtime.agent,
			agentAccount: runtime.agentAccount,
			toolRegistry: runtime.toolRegistry,
			mcpServerAttributions: runtime.mcpServerAttributions,
			context: { projectId: config.projectId, agentId: config.agentId, threadId },
			chatSurface: config.chatSurface,
			...simulationChatController(config),
			automaticPreviewContinuation: config.automaticPreviewContinuation,
			onAdmitted: async () => await config.simulationSession?.markTestChat(config.source),
			onExecutionStarted: config.onExecutionStarted,
			onExecutionRecorded: config.onExecutionRecorded,
			onSettled: async () => {
				// A wake after a test turn would run unsimulated.
				if (!config.simulationSession) {
					await this.requestPendingBackgroundWake(threadId);
				}
			},
			...(config.simulationSession
				? {
						getToolSimulation: (toolCallId: string) =>
							config.simulationSession?.peekDecision(toolCallId),
					}
				: {}),
			prepare: async () => await this.prepareChatResume(config, checkpoint, runtime),
		});
	}

	private async prepareChatResume(
		config: ResumeChatConfig,
		checkpoint: ResumeCheckpoint,
		runtime: AgentRuntime,
	): Promise<AgentTurnRequest> {
		const { memoryScope } = checkpoint;
		const { executionSource, tracing } = await this.getResumeTracing(
			config,
			memoryScope.threadId,
			runtime,
		);
		const messageContext = await this.resolveResumeMessageContext(config, memoryScope);
		const budgetInput = {
			budget: runtime.budget,
			sessionId: memoryScope.threadId,
			agentId: config.agentId,
			...(runtime.modelCredentialGatewayManaged ? { modelCredentialGatewayManaged: true } : {}),
			...(runtime.budget?.alertConfigurationId
				? { alertConfigurationId: runtime.budget.alertConfigurationId }
				: {}),
			...(runtime.guardrailApproval ? { approvalContext: runtime.guardrailApproval } : {}),
			...(config.chatSurface === 'preview' && config.onBudgetNotice
				? { onNotice: config.onBudgetNotice }
				: {}),
		};
		const taskThread = isTaskRunMemoryResourceId(memoryScope.resourceId)
			? await this.agentExecutionService.findThreadById(memoryScope.threadId)
			: undefined;
		return {
			type: 'resume',
			resumeData: config.resumeData,
			options: withToolGuardrails(
				withBudgetGuardrail(
					{
						...this.createResumeOptions(
							config,
							memoryScope,
							messageContext,
							executionSource,
							tracing,
						),
						...(checkpoint.continuationInstruction && {
							continuationInstruction: checkpoint.continuationInstruction,
						}),
					},
					budgetInput,
				),
				{
					toolGuardrails: runtime.toolGuardrails,
					modelGuardrails: runtime.modelGuardrails,
					toolRegistry: runtime.toolRegistry,
					guardrailModel: runtime.guardrailModel,
					guardrailModelId: runtime.guardrailModelId,
					budget: budgetChargeOptions(budgetInput),
					guardrailWorkflowContext: runtime.guardrailWorkflowContext,
					guardrailApproval: runtime.guardrailApproval,
					onNotice: toReviewFailureSink(
						config.chatSurface === 'preview' ? config.onGuardrailNotice : undefined,
					),
				},
			),
			recording: {
				...this.createResumeRecording(config, checkpoint, runtime, executionSource),
				...(taskThread?.taskId ? { taskId: taskThread.taskId } : {}),
				...(taskThread?.taskVersionId ? { taskVersionId: taskThread.taskVersionId } : {}),
			},
		};
	}

	private async getResumeTracing(
		config: ResumeChatConfig,
		threadId: string,
		runtime: AgentRuntime,
	) {
		const { agentId, projectId, source, user } = config;
		// Recover the original source for telemetry and tracing. `resumeForChat`
		// already resolved the n8n Chat source, so this only runs for other callers.
		const suspendedExecution =
			source === undefined
				? await this.agentExecutionService.findLatestSuspendedRun(threadId)
				: undefined;
		const executionSource = source ?? suspendedExecution?.source ?? undefined;
		const tracing = await this.agentRunTracingService.build({
			agentId,
			projectId,
			threadId,
			userId: user?.id,
			source: executionSource ?? 'unknown',
			modelId: modelIdFromSnapshot(runtime.agent.snapshot.model),
		});
		return { executionSource, tracing };
	}

	private createResumeOptions(
		config: ResumeChatConfig,
		memoryScope: ResumeCheckpoint['memoryScope'],
		selectedContext: IntegrationMessageContext | null,
		source: string | undefined,
		tracing: Awaited<ReturnType<AgentRunTracingService['build']>>,
	): Extract<AgentTurnRequest, { type: 'resume' }>['options'] {
		const { runId, toolCallId, agentId, user, usePublishedVersion, abortSignal } = config;
		const runType = usePublishedVersion ? 'production' : 'test';
		const conversation = config.contextConversation;
		return {
			runId,
			toolCallId,
			hostMetadata: {
				...encodeIntegrationMessageContext(selectedContext),
				// The resume merge lets this metadata win, so it must not replace a stored decision.
				// A checkpoint from before channels resolved a scope gets the integration fallback.
				...(config.simulationSession
					? episodicScopeHostMetadata(memoryScope.resourceId, { disabled: true })
					: readEpisodicScopeDecision(memoryScope.hostMetadata)
						? {}
						: episodicScopeHostMetadata(memoryScope.resourceId)),
			},
			...(selectedContext && conversation
				? {
						onResumeClaimed: async () =>
							await this.integrationMessageContextService.installIncoming(
								selectedContext,
								memoryScope,
								conversation,
							),
					}
				: {}),
			executionCounter: createAgentExecutionCounter(this.agentUsageTelemetry, {
				agentId,
				userId: user?.id,
				runType,
				source,
			}),
			...modelStreamStallOptions(this.aiConfig),
			...(tracing ? { telemetry: tracing } : {}),
			...(abortSignal ? { abortSignal } : {}),
		};
	}

	private createResumeRecording(
		config: ResumeChatConfig,
		{ memoryScope, scope }: ResumeCheckpoint,
		runtime: AgentRuntime,
		executionSource: string | undefined,
	): StartExecutionParams {
		const { agentId, projectId, user, usePublishedVersion } = config;
		const threadId = memoryScope.threadId;
		const runType = usePublishedVersion ? 'production' : 'test';
		return {
			access: scope.access,
			threadId,
			agentId,
			agentName: runtime.agent.name,
			resourceId: memoryScope.resourceId,
			projectId,
			userMessage: null,
			sessionMode: 'existing',
			...(executionSource !== undefined ? { source: executionSource } : {}),
			telemetry: {
				userId: user?.id,
				runType,
				configuration: runtime.telemetryConfiguration,
			},
		};
	}

	private async resolveResumeMessageContext(
		config: ResumeChatConfig,
		memoryScope: ResumeCheckpoint['memoryScope'],
	) {
		let messageContext = config.messageContext;
		if (messageContext === undefined) {
			messageContext = await this.integrationMessageContextService.getForResume(memoryScope);
		} else if (messageContext && config.contextConversation) {
			messageContext = inheritIntegrationMessageContext(
				messageContext,
				await this.integrationMessageContextService.getForResume(memoryScope),
			);
		}
		return messageContext;
	}

	/**
	 * Validate access and build the memory, sandbox, and runtime scope for a
	 * run in the in-app preview chat. `prepareN8nChat` is its n8n Chat
	 * counterpart; together they keep each channel's setup rules in one place.
	 */
	private async preparePreviewChat(params: {
		agentId: string;
		projectId: string;
		threadId: string;
		/** The memory scope the caller expects this run to use. Must match the user's own draft scope. */
		resourceId: string;
		user: User;
		previewChat?: boolean;
		sessionMode: AgentSessionMode;
		/** Produces the error thrown for an inaccessible thread. Defaults to 'Session not found'. */
		denied?: () => Error;
		/** A test chat gets its own sandbox, apart from the user's live preview chats. */
		testChat?: boolean;
	}): Promise<ChatChannelSetup> {
		const {
			agentId,
			projectId,
			threadId,
			resourceId,
			user,
			previewChat,
			sessionMode,
			denied,
			testChat,
		} = params;
		const fail = denied ?? (() => new UserError('Session not found'));
		if (
			resourceId !== chatSurfaceMemoryResourceId('preview', user.id) ||
			!(await this.agentExecutionService.canUseDraftThread(threadId, projectId, agentId, user.id, {
				previewChat,
				sessionMode,
			}))
		) {
			throw fail();
		}
		return {
			surface: previewChat ? 'preview' : undefined,
			access: { accessScope: 'user', ownerId: user.id },
			sandboxPrincipalHash: draftSandboxPrincipalHash(user.id, threadId, testChat === true),
			alwaysSandboxed: false,
			runtime: {
				usePublishedVersion: false,
				integrationType: N8N_CHAT_INTEGRATION_TYPE,
				user,
				previewChat,
			},
		};
	}

	/**
	 * Resolve draft wake setup while keeping Preview Chat threads distinct from
	 * non-preview draft runs (such as Instance AI or MCP), which share the draft
	 * memory resource without the preview runtime instruction or surface.
	 */
	private async prepareDraftWake(params: {
		agentId: string;
		projectId: string;
		threadId: string;
		resourceId: string;
		user: User;
	}): Promise<ChatChannelSetup> {
		const { agentId, projectId, threadId, resourceId, user } = params;
		if (resourceId !== chatSurfaceMemoryResourceId('preview', user.id)) {
			throw new UserError('Session not found');
		}

		const { usable, previewChat } = await this.agentExecutionService.classifyExistingDraftThread(
			threadId,
			projectId,
			agentId,
			user.id,
		);
		if (!usable) {
			throw new UserError('Session not found');
		}

		return {
			surface: previewChat ? 'preview' : undefined,
			access: { accessScope: 'user', ownerId: user.id },
			sandboxPrincipalHash: hashAgentSandboxPrincipal({ type: 'n8n-user', userId: user.id }),
			alwaysSandboxed: false,
			runtime: {
				usePublishedVersion: false,
				integrationType: N8N_CHAT_INTEGRATION_TYPE,
				user,
				...(previewChat ? { previewChat: true } : {}),
			},
		};
	}

	/**
	 * Validate access and build the memory, sandbox, and runtime scope for a
	 * run in n8n Chat. `prepareN8nChat` and `preparePreviewChat` keep each
	 * channel's setup rules in one place.
	 */
	private async prepareN8nChat(params: {
		agentId: string;
		projectId: string;
		threadId: string;
		/** The memory scope the caller expects this run to use. Must match the user's own n8n Chat scope. */
		resourceId: string;
		userId: string;
		sessionMode: AgentSessionMode;
		/** Skip the publish check. Only for resume, which already checked it. */
		skipPublishedCheck?: boolean;
		/** Produces the error thrown for an inaccessible thread. Defaults to 'Session not found'. */
		denied?: () => Error;
	}): Promise<ChatChannelSetup> {
		const {
			agentId,
			projectId,
			threadId,
			resourceId,
			userId,
			sessionMode,
			skipPublishedCheck,
			denied,
		} = params;
		if (
			!skipPublishedCheck &&
			!(await this.agentRepository.isN8nChatPublished(agentId, projectId))
		) {
			throw new AgentN8nChatUnavailableError();
		}
		const fail = denied ?? (() => new UserError('Session not found'));
		if (resourceId !== chatSurfaceMemoryResourceId('n8n-chat', userId)) {
			throw fail();
		}
		if (
			!(await this.agentExecutionService.canUseProductionChatThread(
				threadId,
				projectId,
				agentId,
				userId,
				sessionMode,
			))
		) {
			throw fail();
		}
		return {
			surface: 'n8n-chat',
			access: { accessScope: 'user', ownerId: userId },
			sandboxPrincipalHash: hashAgentSandboxPrincipal({ type: 'n8n-user', userId }),
			alwaysSandboxed: true,
			source: N8N_CHAT_PRODUCTION_SOURCE,
			runtime: {
				usePublishedVersion: true,
				integrationType: N8N_CHAT_INTEGRATION_TYPE,
				attributionUserId: userId,
			},
		};
	}

	/**
	 * The Public API run setup: the caller's own session, the published
	 * version, and no chat surface. Runs on the same user sandbox principal
	 * as n8n Chat.
	 */
	private async preparePublicApiChat(params: {
		agentId: string;
		projectId: string;
		threadId: string;
		/** The memory scope the caller expects this run to use. Must match the user's Public API scope. */
		resourceId: string;
		userId: string;
		sessionMode: AgentSessionMode;
	}): Promise<ChatChannelSetup> {
		const { agentId, projectId, threadId, resourceId, userId, sessionMode } = params;
		const fail = () => new UserError('Session not found');
		if (resourceId !== publicApiMemoryResourceId(userId)) throw fail();
		if (
			!(await this.agentExecutionService.canUsePublicApiThread(
				threadId,
				projectId,
				agentId,
				userId,
				sessionMode,
			))
		) {
			throw fail();
		}
		return {
			access: { accessScope: 'user', ownerId: userId },
			sandboxPrincipalHash: hashAgentSandboxPrincipal({ type: 'n8n-user', userId }),
			alwaysSandboxed: true,
			source: PUBLIC_API_SOURCE,
			runtime: {
				usePublishedVersion: true,
				// No integration channel delivers this run's messages.
				integrationType: PUBLIC_API_SOURCE,
				attributionUserId: userId,
			},
		};
	}

	private async getDraftChatRuntime(config: DraftChatConfig, setup: ChatChannelSetup) {
		const {
			agentId,
			projectId,
			memory,
			message,
			attachments,
			source,
			onExecutionRecorded,
			abortSignal,
			sessionMode,
		} = config;
		return await this.getRuntimeOrRecordFailure(
			{
				agentId,
				projectId,
				ctx: config.ctx,
				integrationType: setup.runtime.integrationType,
				user: setup.runtime.user,
				sandboxPrincipalHash: setup.sandboxPrincipalHash,
				previewChat: setup.runtime.previewChat,
				// Before the simulation params: a test run turns background tasks off.
				allowBackgroundTasks: config.allowBackgroundTasks,
				...(config.modelOverride ? { modelOverride: config.modelOverride } : {}),
				...(config.safeTestingEnabled !== undefined
					? { safeTestingEnabled: config.safeTestingEnabled }
					: {}),
				...simulationRuntimeParams(config.simulationSession),
			},
			{
				threadId: memory.threadId,
				resourceId: memory.resourceId,
				access: setup.access,
				admittedExecution: config.admittedExecution,
				userMessage: message,
				attachments,
				source,
				onExecutionRecorded,
				abortSignal,
				sessionMode,
			},
		);
	}

	private async streamDraftChatResponse(
		config: DraftChatConfig,
		runtime: AgentRuntime,
		setup: ChatChannelSetup,
	) {
		const {
			agentId,
			user,
			memory,
			message,
			attachments,
			source,
			onExecutionRecorded,
			abortSignal,
			sessionMode,
		} = config;
		const messageContext = this.createN8nChatMessageContext(memory, user.id);

		return this.streamChatResponse({
			ctx: config.ctx,
			pauseReport: config.pauseReport,
			hideUserMessageFromTranscript: config.hideUserMessageFromTranscript,
			admittedExecution: config.admittedExecution,
			onAdmitted: async () => {
				await this.integrationMessageContextService.setLatest(
					memory.threadId,
					memory.resourceId,
					messageContext,
				);
				// Before the agent runs, so a later turn of this chat never runs live.
				await config.simulationSession?.markTestChat(source);
			},
			skipBackgroundWake: config.simulationSession !== undefined,
			access: setup.access,
			messageContext,
			agentInstance: runtime.agent,
			agentAccount: runtime.agentAccount,
			toolRegistry: runtime.toolRegistry,
			mcpServerAttributions: runtime.mcpServerAttributions,
			budget: runtime.budget,
			modelCredentialGatewayManaged: runtime.modelCredentialGatewayManaged,
			toolGuardrails: runtime.toolGuardrails,
			modelGuardrails: runtime.modelGuardrails,
			guardrailModel: runtime.guardrailModel,
			guardrailModelId: runtime.guardrailModelId,
			guardrailWorkflowContext: runtime.guardrailWorkflowContext,
			guardrailApproval: runtime.guardrailApproval,
			agentId,
			userId: user.id,
			requester: reviewRequesterForUser(
				user,
				setup.surface === 'preview' ? 'preview' : (source ?? N8N_CHAT_INTEGRATION_TYPE),
			),
			message,
			attachments,
			memory,
			projectId: runtime.projectId,
			source,
			telemetry: { runType: 'test', configuration: runtime.telemetryConfiguration },
			onExecutionRecorded,
			abortSignal,
			chatSurface: setup.surface,
			onBudgetNotice: config.onBudgetNotice,
			onGuardrailNotice: config.onGuardrailNotice,
			onExecutionStarted: config.onExecutionStarted,
			sandboxPrincipalHash: setup.sandboxPrincipalHash,
			sessionMode,
			simulationSession: config.simulationSession,
			...simulationEpisodicScope(config.simulationSession),
		});
	}

	private createN8nChatMessageContext(
		memory: AgentMemoryScope,
		userId: string,
	): IntegrationMessageContext {
		return {
			integrationConnectionId: N8N_CHAT_INTEGRATION_TYPE,
			platform: N8N_CHAT_INTEGRATION_TYPE,
			target: { type: 'dm', userId, threadId: memory.threadId },
			interactingUserId: userId,
			updatedAt: new Date().toISOString(),
		};
	}

	private async prepareChatTurn(config: StreamChatResponseConfig): Promise<AgentTurnRequest> {
		const {
			agentInstance,
			agentId,
			userId,
			message,
			modelMessage = message,
			attachments,
			memory,
			projectId,
			source,
			telemetry,
			abortSignal,
			sandboxPrincipalHash,
		} = config;
		const { threadId, resourceId } = memory;
		const tracing = await this.agentRunTracingService.build({
			agentId,
			projectId,
			threadId,
			userId,
			source: source ?? 'test',
			modelId: modelIdFromSnapshot(agentInstance.snapshot.model),
		});
		const input = attachments?.length
			? buildInboundUserMessage(modelMessage, attachments)
			: modelMessage;
		const messageContext =
			config.messageContext === undefined
				? await this.integrationMessageContextService.getLatest(threadId)
				: config.messageContext;
		const budgetInput = {
			budget: config.budget,
			sessionId: threadId,
			agentId,
			...(config.modelCredentialGatewayManaged ? { modelCredentialGatewayManaged: true } : {}),
			...(config.budget?.alertConfigurationId
				? { alertConfigurationId: config.budget.alertConfigurationId }
				: {}),
			...(config.guardrailApproval ? { approvalContext: config.guardrailApproval } : {}),
			...(config.chatSurface === 'preview' && config.onBudgetNotice
				? { onNotice: config.onBudgetNotice }
				: {}),
		};
		const hostMetadata = {
			...encodeAgentSandboxHostMetadata({
				projectId,
				principalHash: sandboxPrincipalHash,
			}),
			...(config.source === 'task' && config.userId
				? { [TASK_RUN_STARTER_USER_KEY]: config.userId }
				: {}),
			...encodeIntegrationMessageContext(messageContext),
			...encodeReviewRequester(config.requester),
			...episodicScopeHostMetadata(resourceId, config.episodicScope),
			...(config.chatSurface !== undefined &&
			!config.isWakeRun &&
			!config.hideUserMessageFromTranscript
				? { [BACKGROUND_PAUSE_USER_TURN_KEY]: true }
				: {}),
		};

		return {
			type: 'start',
			input,
			options: withToolGuardrails(
				withBudgetGuardrail(
					{
						persistence: { threadId, resourceId, hostMetadata },
						...(config.pauseReport
							? {
									toolsEnabled: false,
									guardrails: {
										hooks: [
											{
												beforeTool: async () => ({
													action: 'stop' as const,
													code: 'background-pause-report',
												}),
											},
										],
									},
								}
							: {}),
						executionCounter: createAgentExecutionCounter(this.agentUsageTelemetry, {
							agentId,
							userId,
							runType: telemetry.runType,
							source,
						}),
						...modelStreamStallOptions(this.aiConfig),
						...(tracing ? { telemetry: tracing } : {}),
						...(abortSignal ? { abortSignal } : {}),
					},
					budgetInput,
				),
				{
					toolGuardrails: config.toolGuardrails,
					modelGuardrails: config.modelGuardrails,
					toolRegistry: config.toolRegistry,
					guardrailModel: config.guardrailModel,
					guardrailModelId: config.guardrailModelId,
					budget: budgetChargeOptions(budgetInput),
					guardrailWorkflowContext: config.guardrailWorkflowContext,
					guardrailApproval: config.guardrailApproval,
					onNotice: toReviewFailureSink(
						config.chatSurface === 'preview' ? config.onGuardrailNotice : undefined,
					),
				},
			),
			recording: this.createChatRecording(config),
		};
	}

	private createChatRecording(config: StreamChatResponseConfig): StartExecutionParams {
		const {
			agentInstance,
			agentId,
			userId,
			message,
			author,
			attachments,
			memory,
			projectId,
			source,
			taskId,
			taskVersionId,
			telemetry,
			hideUserMessageFromTranscript,
			sessionMode,
		} = config;
		const { threadId } = memory;
		return {
			threadId,
			access: config.access,
			agentId,
			agentName: agentInstance.name,
			projectId,
			userMessage: message,
			resourceId: memory.resourceId,
			hideUserMessageFromTranscript,
			...(config.messageContext && {
				messageOrigin: {
					integrationConnectionId: config.messageContext.integrationConnectionId,
					platformMessageId: config.messageContext.messageId,
				},
			}),
			sessionMode,
			author,
			attachments,
			source,
			taskId,
			taskVersionId,
			telemetry: { ...telemetry, userId },
		};
	}

	private async getWakeRuntime(
		config: ExecuteForWakeConfig,
		setup: ChatChannelSetup | undefined,
		access: AgentThreadAccess,
		integrationType: string,
	) {
		const { agentId, projectId, memory, identity, abortSignal } = config;
		return await this.getRuntimeOrRecordFailure(
			{
				agentId,
				projectId,
				ctx: config.ctx,
				integrationType,
				usePublishedVersion: identity.type !== 'draft',
				...(setup?.runtime.previewChat ? { previewChat: setup.runtime.previewChat } : {}),
				...(setup?.runtime.attributionUserId
					? { attributionUserId: setup.runtime.attributionUserId }
					: {}),
				...(setup?.runtime.user ? { user: setup.runtime.user } : {}),
				...(config.sessionMode === 'new' ? { allowBackgroundTasks: false } : {}),
				sandboxPrincipalHash: identity.principalHash,
			},
			{
				threadId: memory.threadId,
				resourceId: memory.resourceId,
				userMessage: config.message,
				hideUserMessageFromTranscript: true,
				isWakeRun: true,
				source: setup?.source ?? integrationType,
				abortSignal,
				access,
				sessionMode: config.sessionMode ?? 'existing',
			},
		);
	}

	private async persistIntegrationEpisodicScope(
		threadId: string,
		resourceId: string,
		episodicScope: EpisodicScopeDecision,
	): Promise<void> {
		try {
			await this.integrationMessageContextService.setEpisodicScope(
				threadId,
				resourceId,
				episodicScope,
			);
		} catch (error) {
			this.logger.warn('Failed to store episodic scope for integration thread', {
				threadId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	private async loadIntegrationEpisodicScope(
		threadId: string,
		resourceId: string,
	): Promise<EpisodicScopeDecision | undefined> {
		try {
			return await this.integrationMessageContextService.getEpisodicScope(threadId, resourceId);
		} catch (error) {
			this.logger.warn('Failed to read episodic scope for integration wake', {
				threadId,
				error: error instanceof Error ? error.message : String(error),
			});
			return undefined;
		}
	}

	private streamWakeTurn(
		config: ExecuteForWakeConfig,
		runtime: AgentRuntime,
		setup: ChatChannelSetup | undefined,
		access: AgentThreadAccess,
		integrationType: string,
		messageContext: IntegrationMessageContext | null,
		episodicScope: EpisodicScopeDecision | undefined,
	) {
		const { agentId, message, memory, identity, abortSignal } = config;

		return this.streamChatResponse({
			ctx: config.ctx,
			access,
			messageContext,
			...(episodicScope ? { episodicScope } : {}),
			agentInstance: runtime.agent,
			agentAccount: runtime.agentAccount,
			toolRegistry: runtime.toolRegistry,
			mcpServerAttributions: runtime.mcpServerAttributions,
			budget: runtime.budget,
			modelCredentialGatewayManaged: runtime.modelCredentialGatewayManaged,
			toolGuardrails: runtime.toolGuardrails,
			modelGuardrails: runtime.modelGuardrails,
			guardrailModel: runtime.guardrailModel,
			guardrailModelId: runtime.guardrailModelId,
			guardrailWorkflowContext: runtime.guardrailWorkflowContext,
			guardrailApproval: runtime.guardrailApproval,
			agentId,
			...(access.ownerId ? { userId: access.ownerId } : {}),
			message,
			memory,
			projectId: runtime.projectId,
			source: setup?.source ?? integrationType,
			chatSurface: setup?.surface,
			telemetry: {
				runType: identity.type === 'draft' ? 'test' : 'production',
				configuration: runtime.telemetryConfiguration,
			},
			abortSignal,
			sandboxPrincipalHash: identity.principalHash,
			hideUserMessageFromTranscript: true,
			isWakeRun: true,
			pauseReport: config.pauseReport,
			sessionMode: config.sessionMode ?? 'existing',
			backgroundJobSignal: config.pauseReport ? undefined : config.backgroundJobSignal,
			onAdmitted: config.onAdmitted,
			onRuntimeStarted: config.onRuntimeStarted,
		});
	}
}

/** Stop aborts the controller of a chat turn, so the requests of its test world need it too. */
function simulationChatController({
	chatSurface,
	simulationSession,
}: {
	chatSurface?: AgentChatSurface;
	simulationSession?: SimulationSession;
}) {
	return chatSurface !== undefined && simulationSession
		? { chatController: simulationSession.newTurnController() }
		: {};
}

// No background jobs in a test run: a job would outlive the turn and run unsimulated.
function simulationRuntimeParams(session: SimulationSession | undefined) {
	return session ? { simulation: session, allowBackgroundTasks: false } : {};
}

/**
 * Episodic memory is scoped to the user's draft resource, which every draft chat shares. A test
 * run would store simulated results there that live chats then recall as fact, so it is off.
 * Observational memory and history recall are keyed by thread, so they stay in the test chat.
 */
function simulationEpisodicScope(session: SimulationSession | undefined) {
	return session ? { episodicScope: { disabled: true } as const } : {};
}

/** A test chat's sandbox is its own; every other draft chat of a user shares one. */
function draftSandboxPrincipalHash(userId: string, threadId: string, testChat: boolean) {
	return hashAgentSandboxPrincipal(
		testChat ? { type: 'test-chat', userId, threadId } : { type: 'n8n-user', userId },
	);
}
