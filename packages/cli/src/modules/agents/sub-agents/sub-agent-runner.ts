import { PLAN_TASK_METADATA_KEY } from '../plans/agent-plan-task-context';
import {
	assertSubAgentTaskPath,
	deriveSubAgentTelemetry,
	isFinishReason,
	renderDelegateSubAgentPrompt,
	type AgentExecutionCounter,
	type AgentMessage,
	type BuiltAgent,
	type BuiltTelemetry,
	type CredentialProvider,
	type DelegateSubAgentCancelRequest,
	type AgentInputBoundary,
	type DelegateSubAgentResumeRequest,
	type GenerateResult,
	type EpisodicScopeDecision,
	type JSONObject,
	type JSONValue,
	type SerializableAgentState,
	type SideCallUsageReport,
	type StreamChunk,
	type StreamResult,
	type SubAgentTaskDifficulty,
	type SubAgentTaskPath,
	type TokenUsage,
} from '@n8n/agents';
import type {
	AgentBudgetNotice,
	AgentJsonConfig,
	AgentPlanTaskRef,
	AgentToolOutputFile,
	ResolvedSubAgentSource,
	RunnableAgentJsonConfig,
	SubAgentSource,
	SubAgentSpawnRequest,
} from '@n8n/api-types';
import {
	enrichModelCallContext,
	getModelCallContext,
	runWithModelCallContext,
	type ModelCallContext,
} from '@n8n/ai-utilities/model-usage';
import { Logger } from '@n8n/backend-common';
import { AiConfig } from '@n8n/config';
import type { OperationContext, User } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import { jsonParse } from 'n8n-workflow';
import { UnexpectedError, UserError } from '@n8n/errors';
import { v4 as uuid } from 'uuid';

import { AgentChatAttachmentService } from '../agent-chat-attachment.service';
import {
	type ActiveRun,
	AgentSandboxFilesService,
	type SandboxFileScope,
	usedWorkspace,
} from '../agent-sandbox-files.service';
import type { StartExecutionParams } from '../agent-execution.service';
import { turnTimeoutOf } from '../agent-turn-timeout.error';
import type { AgentRunTelemetryType } from '../agent-telemetry.types';
import {
	AgentExecutionRepository,
	type AgentExecutionLinks,
} from '../repositories/agent-execution.repository';
import { EXECUTION_METADATA_KEY } from '../types/agent-queued-message';
import { episodicScopeHostMetadata } from '../utils/episodic-scope-metadata';
import { bindExecutionInput } from '../utils/execution-input';
import { snapshotErrorHandling } from '../utils/extract-agent-workflow-refs';
import { BACKGROUND_SUB_AGENT_METADATA_KEY } from '../background/sub-agent-background-state';
import type { IntegrationMessageContext } from '../integrations/integration-tool-types';
import { AgentTurnExecutionService } from '../agent-turn-execution.service';
import { AgentToolApprovalService } from '../agent-tool-approval.service';
import type {
	AgentRuntimeInstrumentation,
	AgentSubAgentUsageReport,
} from '../evaluation/agent-evaluation.contracts';
import {
	decodeAgentSandboxHostMetadata,
	encodeAgentSandboxHostMetadata,
	isAgentSandboxPrincipalHash,
	type AgentSandboxPrincipalHash,
} from '../agent-sandbox-principal';
import type { AgentSandboxRuntime } from '../agent-sandbox-runtime.service';
import { buildAgentConfigurationTelemetryFromConfig } from '../agent-telemetry';
import type { ExecutionRecorder, MessageRecord } from '../execution-recorder';
import { N8NCheckpointStorage } from '../integrations/n8n-checkpoint-storage';
import { buildProviderToolsForModel } from '../json-config/from-json-config';
import { budgetChargeOptions, withBudgetGuardrail } from '../budget-guardrail';
import { withToolGuardrails } from '../tool-guardrails';
import { modelStreamStallOptions } from '@/utils/model-stream-stall-options';
import type { WorkflowToolExecutionMode } from '../tools/workflow-tool-factory';
import { streamAgentChunks } from '../utils/agent-stream';
import { createAttributionTracker } from '../utils/mcp-attribution';
import {
	SubAgentSourceResolver,
	type ResolvedSubAgentRuntimeSource,
} from './sub-agent-source-resolver';
import { SystemAgentRegistry } from '../system-agents/system-agent-registry';
import type { SystemAgentProvider } from '../system-agents/system-agent.types';
import { SystemAgentUsageRelay } from '../system-agents/system-agent-usage-relay';
import type { AgentTurnStatus } from '../types/agent-turn-outcome';
import { createRunOperationContext } from '../utils/run-operation-context';

export interface SubAgentRunContext {
	/** The parent turn's episodic scope decision. A disabled decision stays disabled for the child. */
	parentEpisodicScope?: EpisodicScopeDecision;
	/**
	 * The calling workflow redacts its execution data, so the review routing of
	 * the child must withhold the flagged value too. Set at the delegation
	 * seam; resume paths read it back from the checkpoint of the child.
	 */
	approvalArgumentsRedacted?: boolean;
	projectId: string;
	/** Saved n8n agent id of the delegating parent agent, used to link the child session back. */
	parentAgentId: string;
	credentialProvider: CredentialProvider;
	/** The `ctx` of the delegating parent run. The child run and its tools use the same `ctx`. */
	ctx?: OperationContext;
	/**
	 * Telemetry classification inherited from the delegating parent run.
	 */
	runType: AgentRunTelemetryType;
	/** Workflow execution classification inherited from the parent runtime. */
	workflowToolExecutionMode?: WorkflowToolExecutionMode;
	executionCounter?: AgentExecutionCounter;
	/** Parent run's abort signal — cancelling the parent cancels this child. */
	abortSignal?: AbortSignal;
	/**
	 * Parent's live, resolved telemetry, forwarded per-request. Derived (via
	 * `deriveSubAgentTelemetry`) into the child's own telemetry so it shares the
	 * parent's tracer and nests under the parent's delegate-tool-call span.
	 */
	telemetry?: BuiltTelemetry;
	/**
	 * Interactive n8n user of the delegating parent run; used to filter the
	 * sub-agent's node/workflow tools by their access. Absent when the parent
	 * is a published/integration run.
	 */
	user?: User;
	/**
	 * Attribution user of the parent run (published n8n Chat or Public API).
	 * Inherited so child tool checks use the same acting user as the parent.
	 */
	attributionUserId?: string;
	/**
	 * Publisher of the parent run. A published parent has no interactive user,
	 * so the child uses this id for the personal route.
	 */
	publishedById?: string;
	/**
	 * Runtime instrumentation of the delegating parent run. Threaded into the
	 * child's reconstruction so delegated runs share the parent's seams
	 * (model fetch, MCP fetch, tool execution contexts).
	 */
	instrumentation?: AgentRuntimeInstrumentation;
	/**
	 * Parent run's live workspace sandbox handle. Delegated runs scope into a
	 * per-delegation subdirectory of it instead of acquiring their own sandbox.
	 */
	parentWorkspaceHandle?: AgentSandboxRuntime;
	/** Optional callback to forward child stream chunks to the parent chat. */
	onChunk?: (chunk: StreamChunk) => void;
	/** Root chat thread. Child runs debit this session, not their own thread id. */
	rootSessionId?: string;
	/** Session cap from the root agent. Omitted when that guardrail is off or has no cap. */
	rootSessionCapUsd?: number;
	/** Set once a run is delegated, so descendants keep the root session bucket. */
	budgetForwarded?: boolean;
	/** Difficulty-selected model override for parent self-delegation only. */
	selfDelegationDifficulty?: SubAgentTaskDifficulty;
	/** Persist reconstruction data before a background child can suspend. */
	backgroundJobId?: string;
	planTask?: AgentPlanTaskRef;
	parentMessageContext?: IntegrationMessageContext | null;
	onResumeClaimed?: () => Promise<void>;
	beforeResume?: () => Promise<void>;
	shouldPause?: () => Promise<boolean>;
	runtimeSnapshot?: string;
	/** Preview-chat budget sink forwarded from the root run. Absent elsewhere. */
	onBudgetNotice?: (notice: AgentBudgetNotice) => void;
	/**
	 * Set when the parent turn is an evaluation or replay. The child turn
	 * inherits it so a failed nested turn does not start an error workflow.
	 */
	evaluationTurn?: boolean;
}

export interface SubAgentRunResult {
	taskPath: SubAgentTaskPath;
	/** The child run's memory/session thread id, so callers can link or continue it. */
	threadId: string;
	status: 'completed' | 'failed' | 'suspended' | 'paused';
	result: GenerateResult;
	/** Opaque, checkpoint-safe host context required to reconstruct this child exactly. */
	resumeContext?: JSONValue;
	/** Files that the child made. The parent can read them. */
	files?: AgentToolOutputFile[];
	/** Set when the files of the child could not be listed. */
	filesError?: string;
}

type SubAgentResumeRequest = Pick<
	DelegateSubAgentResumeRequest,
	| 'subAgentId'
	| 'childThreadId'
	| 'parentThreadId'
	| 'childRunId'
	| 'childToolCallId'
	| 'resumeData'
	| 'taskPath'
	| 'resumeContext'
>;

type ForegroundOperation = {
	taskPath: SubAgentTaskPath;
} & (
	| { type: 'run'; request: SubAgentSpawnRequest }
	| {
			type: 'resume';
			request: SubAgentResumeRequest;
			source: SubAgentSource;
			threadId: string;
	  }
	| {
			type: 'resumePaused';
			request: Omit<SubAgentResumeRequest, 'childToolCallId' | 'resumeData'>;
			source: SubAgentSource;
			threadId: string;
	  }
);

@Service()
export class SubAgentRunner {
	constructor(
		private readonly sourceResolver: SubAgentSourceResolver,
		private readonly turnExecutionService: AgentTurnExecutionService,
		private readonly checkpointStorage: N8NCheckpointStorage,
		private readonly logger: Logger,
		private readonly aiConfig: AiConfig,
		private readonly toolApprovalService: AgentToolApprovalService,
		private readonly executionRepository: AgentExecutionRepository,
		private readonly usageRelay: SystemAgentUsageRelay,
		private readonly attachmentService: AgentChatAttachmentService,
		private readonly sandboxFiles: AgentSandboxFilesService,
		private readonly systemAgents: SystemAgentRegistry,
	) {}

	async run(
		request: SubAgentSpawnRequest,
		context: SubAgentRunContext,
	): Promise<SubAgentRunResult> {
		// The SDK delegate tool already assigned this delegation's task path and
		// enforced the depth/fan-out policy before invoking the runner. Just
		// validate the forwarded shape — don't recompute it or re-run the gates.
		const taskPath = request.taskPath;
		assertSubAgentTaskPath(taskPath);
		return await this.executeForeground({ type: 'run', request, taskPath }, context);
	}

	async resumeForeground(
		request: SubAgentResumeRequest,
		context: SubAgentRunContext,
		expectedSourceAgentId = request.subAgentId,
	): Promise<SubAgentRunResult> {
		assertSubAgentTaskPath(request.taskPath);
		if (request.childThreadId === undefined || request.resumeContext === undefined) {
			throw new UserError('Configured sub-agent checkpoint metadata is missing or invalid');
		}
		const pinnedSource = parseResumeContext(request.resumeContext, expectedSourceAgentId);
		return await this.executeForeground(
			{
				type: 'resume',
				request,
				taskPath: request.taskPath,
				source: pinnedSource,
				threadId: request.childThreadId,
			},
			context,
		);
	}

	async resumePaused(
		request: Omit<SubAgentResumeRequest, 'childToolCallId' | 'resumeData'>,
		context: SubAgentRunContext,
	): Promise<SubAgentRunResult> {
		assertSubAgentTaskPath(request.taskPath);
		if (!request.childThreadId || request.resumeContext === undefined) {
			throw new UserError('Background task checkpoint metadata is missing');
		}
		return await this.executeForeground(
			{
				type: 'resumePaused',
				request,
				taskPath: request.taskPath,
				source: parseResumeContext(request.resumeContext, request.subAgentId),
				threadId: request.childThreadId,
			},
			context,
		);
	}

	async cancelForeground(
		request: DelegateSubAgentCancelRequest,
		expectedSourceAgentId = request.subAgentId,
	): Promise<void> {
		assertSubAgentTaskPath(request.taskPath);
		if (request.resumeContext === undefined) {
			throw new UserError('Configured sub-agent checkpoint metadata is missing or invalid');
		}
		const pinnedSource = parseResumeContext(request.resumeContext, expectedSourceAgentId);
		await this.checkpointStorage.delete(request.childRunId, pinnedSource.agentId);
	}

	/**
	 * Loads a sub-agent from the project of its parent. The service account id
	 * stays out of `runtimeSource`, so a background snapshot never saves it.
	 */
	private async resolveProjectSubAgent(
		operation: ForegroundOperation,
		context: SubAgentRunContext,
	) {
		const source = operation.type === 'run' ? operation.request.source : operation.source;
		// Same versioning model as sub-workflows and "Message an Agent": test runs
		// resolve the child's current draft, production runs its published version.
		// A resume carries the pinned versionId it started with, which wins either way.
		const { agentServiceAccountId, ...runtimeSource } = await this.sourceResolver.resolveForRuntime(
			source,
			{
				projectId: context.projectId,
				usePublishedVersion: context.runType === 'production',
				...(context.runtimeSnapshot !== undefined
					? { runtimeSnapshot: context.runtimeSnapshot }
					: {}),
			},
		);
		const resolvedConfig = applyDifficultyModelOverride(
			runtimeSource.source.config,
			context.selfDelegationDifficulty,
		);
		return { runtimeSource, agentServiceAccountId, resolvedConfig, model: undefined };
	}

	/**
	 * Loads an instance sub-agent of a system agent, and gets its model from
	 * the provider. The model stays out of `runtimeSource`, so a background
	 * snapshot never saves it.
	 */
	private async resolveInstanceSubAgent(
		systemAgent: SystemAgentProvider,
		operation: ForegroundOperation,
		context: SubAgentRunContext,
	) {
		const source = operation.type === 'run' ? operation.request.source : operation.source;
		const { parentThreadId } = operation.request;
		if (!systemAgent.resolveSubAgentModel) {
			throw new UnexpectedError(
				`System agent "${systemAgent.agentId}" gives no model for its sub-agents`,
			);
		}
		if (!context.user || !parentThreadId) {
			throw new UnexpectedError(
				'A delegated run of a system agent needs a user and a parent thread',
			);
		}
		const { agentServiceAccountId, ...runtimeSource } =
			await this.sourceResolver.resolveInstanceAgentForRuntime(
				source.agentId,
				context.runtimeSnapshot,
			);
		const { model, modelId } = await systemAgent.resolveSubAgentModel({
			user: context.user,
			threadId: parentThreadId,
		});
		const resolvedConfig = { ...runtimeSource.source.config, model: modelId };
		return { runtimeSource, agentServiceAccountId, resolvedConfig, model };
	}

	/** Runs the sub-agent in a copy of the parent's model call scope, so the parent's never changes. */
	private async executeForeground(
		operation: ForegroundOperation,
		context: SubAgentRunContext,
	): Promise<SubAgentRunResult> {
		const parentScope = getModelCallContext() ?? {
			callerType: 'agent',
			agentId: context.parentAgentId,
		};
		return await runWithModelCallContext(
			parentScope,
			async () => await this.runForeground(operation, context),
		);
	}

	private async runForeground(
		operation: ForegroundOperation,
		context: SubAgentRunContext,
	): Promise<SubAgentRunResult> {
		const systemAgent = this.systemAgents.get(context.parentAgentId);
		const { runtimeSource, agentServiceAccountId, resolvedConfig, model } = systemAgent
			? await this.resolveInstanceSubAgent(systemAgent, operation, context)
			: await this.resolveProjectSubAgent(operation, context);
		// A system agent's sub-agent always runs for its user, which its tools need.
		const ctx = systemAgent ? createRunOperationContext(context.user, context.ctx) : context.ctx;

		// A delegated run uses the same fresh id for SDK memory and its session
		// record. A background dispatcher supplies the id itself so the job row
		// can reference the child before the run starts.
		const threadId =
			operation.type === 'run' ? (operation.request.childThreadId ?? uuid()) : operation.threadId;
		const resourceId =
			operation.type === 'run' ? (operation.request.parentResourceId ?? threadId) : threadId;
		const resumeHostMetadata =
			operation.type === 'run'
				? undefined
				: (
						await this.checkpointStorage.load(
							operation.request.childRunId,
							runtimeSource.source.sourceId,
						)
					)?.persistence?.hostMetadata;
		const sandboxPrincipalHash = this.resolveSandboxPrincipalHash(
			operation,
			context.projectId,
			resumeHostMetadata,
		);
		const approvalArgumentsRedacted = this.resolveApprovalRedaction(
			operation,
			context,
			resumeHostMetadata,
		);
		const reconstructionService = await getReconstructionService();
		const childConfig =
			context.instrumentation?.transformDelegatedAgentConfig?.(resolvedConfig, {
				subAgentId: runtimeSource.source.sourceId,
			}) ?? resolvedConfig;
		const telemetry = deriveSubAgentTelemetry(context.telemetry);
		const userMessage =
			operation.type === 'run' ? renderDelegateSubAgentPrompt(operation.request) : null;
		const executionLinks = await this.resolveExecutionLinks(operation, threadId);
		const recording: StartExecutionParams = {
			// Saved parents supply access in the thread creation transaction.
			access: { accessScope: 'user', ownerId: null },
			threadId,
			agentId: runtimeSource.source.sourceId,
			agentName: runtimeSource.source.config.name,
			projectId: context.projectId,
			userMessage,
			resourceId,
			resumeRunId: operation.type !== 'run' ? operation.request.childRunId : undefined,
			sessionMode: operation.type !== 'run' ? 'existing' : 'new',
			source: 'subagent',
			...(context.evaluationTurn ? { evaluationTurn: true } : {}),
			errorHandling: snapshotErrorHandling(childConfig),
			...(executionLinks !== undefined ? { executionLinks } : {}),
			threadMetadata: {
				parentThreadId: operation.request.parentThreadId,
				parentAgentId: context.parentAgentId,
			},
			// The usage telemetry counts the runs of project agents. A sub-agent of a
			// system agent is not a project agent.
			...(systemAgent
				? {}
				: {
						telemetry: {
							userId: context.user?.id,
							runType: context.runType,
							configuration: buildAgentConfigurationTelemetryFromConfig(
								runtimeSource.source.config,
							),
						},
					}),
		};
		const recorder = this.turnExecutionService.createRecorder(
			undefined,
			() => executionId,
			recording,
		);
		context.abortSignal?.throwIfAborted();
		const admission = await this.turnExecutionService.startExecution(recording, recorder.startedAt);
		const { executionId } = admission;
		// The child stops with its parent, and on its own stop request or time limit.
		// A background child has no parent signal that the time limit reaches.
		const executionSignal = this.turnExecutionService.getAbortSignal(executionId);
		const abortSignal = context.abortSignal
			? AbortSignal.any([context.abortSignal, executionSignal])
			: executionSignal;
		let timedOut = false;
		enrichModelCallContext(
			subAgentCallFields(getModelCallContext(), {
				ofSystemAgent: systemAgent !== undefined,
				agentId: recording.agentId,
				projectId: context.projectId,
				threadId,
				executionId,
				userId: context.user?.id,
			}),
		);
		let executionStarted = false;
		let executionError: unknown;
		let runId: string | undefined;
		let agent: BuiltAgent | undefined;
		let finish: FinishUsage | undefined;
		let activeRun: ActiveRun | undefined;
		let onRunEnd: ((threadId: string) => Promise<void>) | undefined;
		const reportSubAgentUsage = subAgentUsageReporter(context, runtimeSource.source, this.logger);

		try {
			abortSignal.throwIfAborted();
			if (operation.type !== 'run') await context.beforeResume?.();
			const reconstructed = await reconstructionService.reconstructFromResolvedSource({
				config: childConfig,
				memoryOwnerAgentId: runtimeSource.source.sourceId,
				projectId: context.projectId,
				credentialProvider: context.credentialProvider,
				...(model !== undefined ? { model } : {}),
				...(ctx !== undefined ? { ctx } : {}),
				toolDescriptors: runtimeSource.toolDescriptors,
				toolCodeByName: runtimeSource.toolCodeByName,
				skills: runtimeSource.skills,
				runtimeProfile: 'sub-agent',
				runType: context.runType,
				workflowToolExecutionMode: context.workflowToolExecutionMode,
				parentAgentIdForDelegation: context.parentAgentId,
				...(agentServiceAccountId ? { agentServiceAccountId } : {}),
				rootSessionId: context.rootSessionId,
				rootSessionCapUsd: context.rootSessionCapUsd,
				budgetForwarded: context.budgetForwarded,
				user: context.user,
				...(context.attributionUserId !== undefined
					? { attributionUserId: context.attributionUserId }
					: {}),
				...(context.publishedById !== undefined ? { publishedById: context.publishedById } : {}),
				parentThreadId: operation.request.parentThreadId,
				backgroundJobId: context.backgroundJobId,
				instrumentation: context.instrumentation,
				...(context.evaluationTurn ? { evaluationTurn: true } : {}),
				...(sandboxPrincipalHash !== undefined ? { sandboxPrincipalHash } : {}),
				...(context.parentWorkspaceHandle !== undefined
					? {
							parentWorkspace: {
								handle: context.parentWorkspaceHandle,
								delegationThreadId: threadId,
							},
						}
					: {}),
			});

			agent = reconstructed.agent;
			activeRun = {
				agentId: recording.agentId,
				getWorkspace: () => reconstructed.agent.getWorkspace(),
			};
			this.sandboxFiles.trackRun(threadId, activeRun);
			abortSignal.throwIfAborted();
			const forwardBudgetNotice = context.onBudgetNotice
				? (notice: AgentBudgetNotice) =>
						context.onBudgetNotice?.(
							// Session spend and the credits wallet are shared scopes: no
							// child owns them, so the notice carries no owner.
							notice.code === 'budget.session' || notice.code === 'budget.credits'
								? { code: notice.code }
								: // The innermost budget owner wins.
									{ ...notice, agentId: notice.agentId ?? runtimeSource.source.sourceId },
						)
				: undefined;
			const budgetInput = {
				useRootSessionCap: true,
				budget: childConfig.config?.guardrails?.budget,
				sessionId: context.rootSessionId,
				agentId: runtimeSource.source.sourceId,
				rootSessionCapUsd: context.rootSessionCapUsd,
				...(reconstructed.modelCredentialGatewayManaged
					? { modelCredentialGatewayManaged: true }
					: {}),
				...(childConfig.config?.guardrails?.budget?.alertConfigurationId
					? {
							alertConfigurationId: childConfig.config.guardrails.budget.alertConfigurationId,
						}
					: {}),
				...(reconstructed.guardrailApproval
					? { approvalContext: reconstructed.guardrailApproval }
					: {}),
				...(forwardBudgetNotice !== undefined ? { onNotice: forwardBudgetNotice } : {}),
			};
			const { getPendingInputMessages } = reconstructed;
			onRunEnd = reconstructed.onRunEnd;
			const executionOptions = withToolGuardrails(
				withBudgetGuardrail(
					{
						approvalContext: await this.toolApprovalService.createContext(
							{
								...recording,
								// Keep a "for session" answer in the thread that the user sees, for the next sub-agent run.
								...(systemAgent && context.rootSessionId && { threadId: context.rootSessionId }),
							},
							reconstructed.toolRegistry,
						),
						abortSignal,
						...(ctx !== undefined ? { hostContext: ctx } : {}),
						...(telemetry !== undefined ? { telemetry } : {}),
						...modelStreamStallOptions(this.aiConfig),
						executionCounter: context.executionCounter,
						shouldPause: context.shouldPause,
						...(getPendingInputMessages && {
							onInputBoundary: async (boundary: AgentInputBoundary) =>
								await getPendingInputMessages(threadId, boundary),
						}),
						onThreadTitle: this.turnExecutionService.threadTitleHandler(recording),
						...this.sideCallUsageOption(
							executionLinks,
							{
								executionId,
								threadId,
								...(context.backgroundJobId && { backgroundJobId: context.backgroundJobId }),
							},
							reportSubAgentUsage,
						),
					},
					budgetInput,
				),
				{
					toolGuardrails: reconstructed.toolGuardrails,
					modelGuardrails: reconstructed.modelGuardrails,
					toolRegistry: reconstructed.toolRegistry,
					guardrailModel: reconstructed.guardrailModel,
					guardrailWorkflowContext: reconstructed.guardrailWorkflowContext,
					guardrailModelId: reconstructed.guardrailModelId,
					// The review routing honours the redaction setting of the calling
					// workflow, the same as the parent-agent path does.
					guardrailApproval:
						reconstructed.guardrailApproval && approvalArgumentsRedacted
							? { ...reconstructed.guardrailApproval, argumentsRedacted: true }
							: reconstructed.guardrailApproval,
					budget: budgetChargeOptions(budgetInput),
				},
			);
			abortSignal.throwIfAborted();
			// The child thread exists now, so the grant can check that it is a sub-agent of the parent.
			if (operation.type === 'run' && operation.request.fileIds?.length) {
				const { parentThreadId } = operation.request;
				if (!parentThreadId) {
					throw new UserError('Files can only be passed to sub-agents in a conversation');
				}
				await this.attachmentService.grantToSubAgent(operation.request.fileIds, {
					projectId: context.projectId,
					parentThreadId,
					childThreadId: threadId,
				});
			}
			executionStarted = operation.type === 'run';
			let resultStream: StreamResult;

			if (operation.type === 'run') {
				resultStream = await agent.stream(
					bindExecutionInput(userMessage ?? '', admission.inputMessageIds),
					{
						...executionOptions,
						persistence: {
							resourceId,
							threadId,
							delegated: true,
							hostMetadata: {
								...createHostMetadata(
									context,
									operation.taskPath,
									runtimeSource,
									sandboxPrincipalHash,
									approvalArgumentsRedacted,
								),
								...episodicScopeHostMetadata(resourceId, context.parentEpisodicScope),
								[EXECUTION_METADATA_KEY]: executionId,
							},
						},
					},
				);
			} else if (operation.type === 'resumePaused') {
				resultStream = await agent.resumePaused({
					...executionOptions,
					hostMetadata: {
						[EXECUTION_METADATA_KEY]: executionId,
						...(context.planTask ? { [PLAN_TASK_METADATA_KEY]: { ...context.planTask } } : {}),
					},
					runId: operation.request.childRunId,
					onResumeClaimed: async () => {
						await context.onResumeClaimed?.();
						executionStarted = true;
					},
				});
			} else {
				resultStream = await agent.resume('stream', operation.request.resumeData, {
					...executionOptions,
					hostMetadata: {
						[EXECUTION_METADATA_KEY]: executionId,
						...(context.planTask ? { [PLAN_TASK_METADATA_KEY]: { ...context.planTask } } : {}),
					},
					runId: operation.request.childRunId,
					toolCallId: operation.request.childToolCallId,
					onResumeClaimed: async () => {
						await context.onResumeClaimed?.();
						executionStarted = true;
						recorder.recordHitlResponse(
							operation.request.childToolCallId,
							operation.request.resumeData,
						);
					},
				});
			}

			runId = resultStream.runId;
			const consumed = await consumeAgentStream(
				resultStream,
				recorder,
				createAttributionTracker(reconstructed.mcpServerAttributions),
				context.onChunk,
			);

			executionError = consumed.executionError;
			finish = consumed.finish;
			const { result } = consumed;
			const timeout = turnTimeoutOf(executionSignal);
			if (
				timeout &&
				(result.finishReason === 'cancelled' ||
					result.finishReason === 'error' ||
					result.error !== undefined)
			) {
				// The time limit stopped the child: fail it, so the parent or the job does not see a result.
				throw timeout;
			}
			const suspended = recorder.suspended;
			let status: SubAgentRunResult['status'] = 'completed';

			if (result.finishReason === 'paused') status = 'paused';
			else if (suspended) status = 'suspended';
			else if (result.finishReason === 'error' || result.error !== undefined) status = 'failed';
			else if (result.finishReason === 'guardrail') {
				// A budget stop is not a completed task: the parent model gets a
				// failure with the reason, and the preview chat gets the card.
				status = 'failed';
				const code = result.guardrail?.code;
				if (code === 'budget.session' || code === 'budget.monthly' || code === 'budget.credits') {
					forwardBudgetNotice?.({ code });
				}
			}

			// The child has no next turn, so store its outputs/ before they go to the parent.
			await this.syncChildOutputs(activeRun, recorder, {
				agentId: recording.agentId,
				projectId: context.projectId,
				threadId,
			});
			const returned = await this.returnFilesToParent(
				operation.request.parentThreadId,
				threadId,
				context.projectId,
			);

			return {
				taskPath: operation.taskPath,
				threadId,
				status,
				result,
				...(suspended ? { resumeContext: createResumeContext(runtimeSource.source) } : {}),
				...returned,
			};
		} catch (error) {
			executionError = error;
			timedOut = turnTimeoutOf(executionSignal) !== undefined;
			recorder.record({ type: 'error', error });
			recorder.record({ type: 'finish', finishReason: 'error' });
			// A failed or cancelled child keeps the files that it made, as a parent turn does.
			await this.syncChildOutputs(activeRun, recorder, {
				agentId: recording.agentId,
				projectId: context.projectId,
				threadId,
			});
			throw error;
		} finally {
			if (activeRun) this.sandboxFiles.untrackRun(threadId, activeRun);
			const usageStatus = delegatedRunStatus(
				context.abortSignal?.aborted === true,
				recorder.suspended,
				executionError !== undefined || recorder.getMessageRecord().error !== null,
			);
			try {
				const record = recorder.getMessageRecord();
				await this.turnExecutionService.finalizeExecution({
					executionId,
					executionStarted,
					executionError,
					params: {
						...recording,
						// A child that the time limit stopped records the limit as its error.
						record:
							context.abortSignal?.aborted || timedOut
								? { ...record, finishReason: 'cancelled', error: null }
								: record,
						hitlStatus: recorder.suspended
							? 'suspended'
							: operation.type === 'resume' && executionStarted
								? 'resumed'
								: undefined,
					},
					runId,
				});
			} finally {
				// After the store attempt, so a provider usually sees the final row.
				// Report even when storing fails, so the usage is not lost.
				this.reportDelegatedRunUsage({
					executionId,
					threadId,
					backgroundJobId: context.backgroundJobId,
					executionLinks,
					finish,
					status: usageStatus,
				});
				if (finish) {
					reportSubAgentUsage?.({
						...(finish.model !== null ? { model: finish.model } : {}),
						usage: finish.usage,
					});
				}
				await agent?.close().catch((error) => {
					this.logger.warn(`Failed to close subagent after ${operation.type}`, {
						taskPath: operation.taskPath,
						error: error instanceof Error ? error.message : String(error),
					});
				});
				// A run that waits for the user or a stop continues later, so its tools keep what they hold.
				if (!recorder.suspended && recorder.getMessageRecord().finishReason !== 'paused') {
					await onRunEnd?.(threadId).catch((error: unknown) => {
						this.logger.warn(`Failed to run the run end hook of subagent after ${operation.type}`, {
							taskPath: operation.taskPath,
							error: error instanceof Error ? error.message : String(error),
						});
					});
				}
			}
		}
	}

	/**
	 * The child already ran. A file lookup error must not lose its answer, so
	 * log the error and tell the parent that the files are missing.
	 */
	private async returnFilesToParent(
		parentThreadId: string | undefined,
		childThreadId: string,
		projectId: string,
	): Promise<Pick<SubAgentRunResult, 'files' | 'filesError'>> {
		if (!parentThreadId) return {};
		try {
			const files = await this.attachmentService.returnToParent({
				projectId,
				parentThreadId,
				childThreadId,
			});
			return files.length > 0 ? { files } : {};
		} catch (error) {
			this.logger.warn('Failed to return sub-agent files to the parent', {
				childThreadId,
				error,
			});
			return { filesError: 'The files of the sub-agent could not be listed' };
		}
	}

	/** Store the new files of the child's outputs/. Never throws. */
	private async syncChildOutputs(
		run: ActiveRun | undefined,
		recorder: ExecutionRecorder,
		scope: SandboxFileScope,
	): Promise<void> {
		if (!run || !usedWorkspace(recorder.getMessageRecord().timeline)) return;
		const workspace = run.getWorkspace();
		if (workspace) await this.sandboxFiles.syncOutputs(workspace, scope);
	}

	/**
	 * The side-call callback: to the system agent of the turn that delegated
	 * the run (with a parent link), and to the instrumentation's usage hook.
	 */
	private sideCallUsageOption(
		executionLinks: AgentExecutionLinks | undefined,
		execution: { executionId: string; threadId: string; backgroundJobId?: string },
		reportSubAgentUsage: SubAgentUsageReporter | undefined,
	): { onSideCallUsage?: (report: SideCallUsageReport) => void } {
		if (!executionLinks && !reportSubAgentUsage) return {};
		return {
			onSideCallUsage: (report) => {
				if (executionLinks) {
					this.usageRelay.reportDelegatedSideCall({
						...report,
						...execution,
						parentExecutionId: executionLinks.parentExecutionId,
					});
				}
				reportSubAgentUsage?.(sideCallUsagePart(report));
			},
		};
	}

	/**
	 * Report the usage of this execution to the system agent of the turn that
	 * delegated it. Without a parent link or usage there is nothing to route.
	 */
	private reportDelegatedRunUsage(params: {
		executionId: string;
		threadId: string;
		backgroundJobId: string | undefined;
		executionLinks: AgentExecutionLinks | undefined;
		finish: FinishUsage | undefined;
		status: AgentTurnStatus;
	}): void {
		const { executionLinks, finish } = params;
		if (!executionLinks || !finish) return;
		this.usageRelay.reportDelegatedRun({
			executionId: params.executionId,
			threadId: params.threadId,
			...(params.backgroundJobId && { backgroundJobId: params.backgroundJobId }),
			parentExecutionId: executionLinks.parentExecutionId,
			status: params.status,
			model: finish.model,
			usage: finish.usage,
		});
	}

	/**
	 * A new run links to the parent execution that delegates it. A resumed run
	 * keeps the links of the child's first execution, so every execution of one
	 * child points at the turn that delegated it, even when a later turn resumes it.
	 */
	private async resolveExecutionLinks(
		operation: ForegroundOperation,
		threadId: string,
	): Promise<AgentExecutionLinks | undefined> {
		try {
			if (operation.type !== 'run') {
				return (await this.executionRepository.findFirstLinksInThread(threadId)) ?? undefined;
			}
			const { parentExecutionId } = operation.request;
			if (parentExecutionId === undefined) return undefined;
			return (await this.executionRepository.findLinksForChildOf(parentExecutionId)) ?? undefined;
		} catch (error) {
			// Links serve usage reads only. A failed lookup must not stop the delegated run.
			this.logger.warn('Failed to resolve sub-agent execution links', {
				taskPath: operation.taskPath,
				error: error instanceof Error ? error.message : String(error),
			});
			return undefined;
		}
	}

	/**
	 * The redaction setting of the calling workflow. A new run gets it from the
	 * delegation seam. A resumed run reads it from its own checkpoint, where
	 * the first run stored it — this also covers background children, whose
	 * resume context has no delegation seam.
	 */
	private resolveApprovalRedaction(
		operation: ForegroundOperation,
		context: SubAgentRunContext,
		resumeHostMetadata: JSONObject | undefined,
	): boolean {
		if (operation.type === 'run') return context.approvalArgumentsRedacted === true;
		return resumeHostMetadata?.approvalArgumentsRedacted === true;
	}

	private resolveSandboxPrincipalHash(
		operation: ForegroundOperation,
		projectId: string,
		resumeHostMetadata: JSONObject | undefined,
	): AgentSandboxPrincipalHash | undefined {
		if (operation.type === 'run') {
			const value = operation.request.parentSandboxPrincipalHash;
			if (value === undefined) return undefined;
			if (!isAgentSandboxPrincipalHash(value)) {
				throw new UserError('Configured sub-agent workspace scope is invalid');
			}
			return value;
		}

		const scope = decodeAgentSandboxHostMetadata(resumeHostMetadata);
		if (!scope) return undefined;
		if (scope.projectId !== projectId) {
			throw new UserError('Configured sub-agent workspace scope is invalid');
		}
		return scope.principalHash;
	}
}

/**
 * What a sub-agent adds to the model call scope that it copies from its parent: its own agent,
 * thread and execution. A sub-agent of a system agent keeps the caller of its parent, such as the
 * n8n Assistant. Inside a workflow, the execution stays the workflow's, which the sub-agent shares.
 */
function subAgentCallFields(
	parentScope: ModelCallContext | undefined,
	child: {
		ofSystemAgent: boolean;
		agentId: string;
		projectId: string;
		threadId: string;
		executionId: string;
		userId: string | undefined;
	},
): Partial<ModelCallContext> {
	const fields: Partial<ModelCallContext> = {
		projectId: child.projectId,
		threadId: child.threadId,
		userId: child.userId,
	};
	if (!child.ofSystemAgent) {
		fields.callerType = 'agent';
		fields.agentId = child.agentId;
	}
	if (parentScope?.workflowId === undefined) fields.executionId = child.executionId;
	return fields;
}

/**
 * Lazy resolution avoids a circular DI dependency: AgentRuntimeReconstructionService
 * injects SubAgentRunner into the delegate tool, while this runner needs
 * reconstruction only when a configured sub-agent run starts.
 */
async function getReconstructionService() {
	// eslint-disable-next-line import-x/no-cycle
	const { AgentRuntimeReconstructionService } = await import(
		'../agent-runtime-reconstruction.service.js'
	);
	return Container.get(AgentRuntimeReconstructionService);
}

/** The usage and model from the `finish` chunk of a delegated run. */
interface FinishUsage {
	usage: TokenUsage;
	model: string | null;
}

function delegatedRunStatus(
	cancelled: boolean,
	suspended: boolean,
	errored: boolean,
): AgentTurnStatus {
	if (cancelled) return 'cancelled';
	if (suspended) return 'suspended';
	return errored ? 'errored' : 'completed';
}

async function consumeAgentStream(
	resultStream: StreamResult,
	recorder: ExecutionRecorder,
	attributionTracker: ReturnType<typeof createAttributionTracker>,
	onChunk?: (chunk: StreamChunk) => void,
): Promise<{
	result: GenerateResult;
	executionError: unknown;
	finish: FinishUsage | undefined;
}> {
	const pendingSuspend: NonNullable<GenerateResult['pendingSuspend']> = [];
	let structuredOutput: unknown;
	let executionError: unknown;
	let guardrail: GenerateResult['guardrail'];
	let finish: FinishUsage | undefined;

	for await (const value of streamAgentChunks(resultStream.stream)) {
		// The runtime waits at each input boundary until the consumer acknowledges it.
		if (value.type === 'input-boundary') {
			value.acknowledge();
			continue;
		}
		if (value.type === 'input') continue;
		recorder.record(value);
		if (value.type === 'error') executionError = value.error;
		// Recorded before the record is read, so the label reaches the child's
		// timeline, the parent's live stream, and the answer the parent model sees.
		for (const attributionChunk of attributionTracker.observe(value)) {
			recorder.record(attributionChunk);
			onChunk?.(attributionChunk);
		}
		onChunk?.(value);
		if (value.type === 'tool-call-suspended') {
			pendingSuspend.push({
				runId: value.runId,
				toolCallId: value.toolCallId,
				toolName: value.toolName,
				input: value.input,
				suspendPayload: value.suspendPayload,
				...(value.resumeSchema !== undefined ? { resumeSchema: value.resumeSchema } : {}),
			});
		}
		if (value.type === 'finish') {
			if (value.structuredOutput !== undefined) structuredOutput = value.structuredOutput;
			// The recorder keeps only the finish reason; the stop code lives
			// on the chunk, so capture it here or it is lost.
			if (value.guardrail !== undefined) guardrail = value.guardrail;
			// The recorder keeps only the token totals. The chunk also has the
			// cache details and the prompt-size split that billing needs.
			if (value.usage !== undefined) finish = { usage: value.usage, model: value.model ?? null };
		}
	}

	const messageRecord = recorder.getMessageRecord();
	return {
		executionError,
		finish,
		result: buildGenerateResultFromRecord(
			resultStream.runId,
			messageRecord,
			structuredOutput,
			() => resultStream.getState(),
			pendingSuspend,
			guardrail,
		),
	};
}

function createHostMetadata(
	context: SubAgentRunContext,
	taskPath: SubAgentTaskPath,
	runtimeSource: ResolvedSubAgentRuntimeSource<AgentJsonConfig>,
	principalHash?: AgentSandboxPrincipalHash,
	approvalArgumentsRedacted?: boolean,
): JSONObject | undefined {
	let metadata = principalHash
		? encodeAgentSandboxHostMetadata({ projectId: context.projectId, principalHash })
		: undefined;

	// The checkpoint keeps the flag, so a resumed child and its own delegated
	// children keep the redaction setting of the calling workflow.
	if (approvalArgumentsRedacted) metadata = { ...metadata, approvalArgumentsRedacted: true };

	if (context.planTask)
		metadata = { ...metadata, [PLAN_TASK_METADATA_KEY]: { ...context.planTask } };

	if (context.backgroundJobId) {
		metadata = {
			...metadata,
			[BACKGROUND_SUB_AGENT_METADATA_KEY]: jsonParse<JSONValue>(
				JSON.stringify({
					jobId: context.backgroundJobId,
					taskPath,
					resumeContext: createResumeContext(runtimeSource.source),
					runtimeSnapshot: JSON.stringify(runtimeSource),
					difficulty: context.selfDelegationDifficulty,
					rootSessionCapUsd: context.rootSessionCapUsd,
					sharedWorkspace: context.parentWorkspaceHandle !== undefined,
					...(context.parentWorkspaceHandle !== undefined
						? { sharedWorkspaceEgress: context.parentWorkspaceHandle.egressEnabled }
						: {}),
					messageContext: context.parentMessageContext ?? null,
				}),
			),
		};
	}
	return metadata;
}

function createResumeContext(runtimeSource: ResolvedSubAgentSource<AgentJsonConfig>): JSONValue {
	return {
		agentId: runtimeSource.sourceId,
		...(runtimeSource.versionId !== undefined ? { versionId: runtimeSource.versionId } : {}),
	};
}

function applyDifficultyModelOverride(
	config: RunnableAgentJsonConfig,
	difficulty?: SubAgentTaskDifficulty,
): RunnableAgentJsonConfig {
	const modelConfig = difficulty ? config.subAgents?.modelsByDifficulty?.[difficulty] : undefined;
	if (!modelConfig) return config;

	const providerTools = Object.fromEntries(
		buildProviderToolsForModel(config, modelConfig.model).map(({ name, args }) => [name, args]),
	);
	return {
		...config,
		model: modelConfig.model,
		credential: modelConfig.credential,
		providerTools,
	};
}

function parseResumeContext(
	resumeContext: JSONValue,
	expectedSourceAgentId: string,
): SubAgentSource {
	if (
		!isRecord(resumeContext) ||
		typeof resumeContext.agentId !== 'string' ||
		resumeContext.agentId.length === 0 ||
		resumeContext.agentId !== expectedSourceAgentId
	) {
		throw new UserError('Configured sub-agent resume context is missing or invalid');
	}
	const versionId = resumeContext.versionId;
	if (versionId !== undefined && (typeof versionId !== 'string' || versionId.length === 0)) {
		throw new UserError('Configured sub-agent resume context is missing or invalid');
	}
	return {
		agentId: resumeContext.agentId,
		...(versionId !== undefined ? { versionId } : {}),
	};
}

function buildGenerateResultFromRecord(
	runId: string,
	record: MessageRecord,
	structuredOutput: unknown,
	getState: () => SerializableAgentState,
	pendingSuspend: NonNullable<GenerateResult['pendingSuspend']> = [],
	guardrail?: GenerateResult['guardrail'],
): GenerateResult {
	const messages = createAssistantMessages(record.assistantResponse);
	const finishReason = isFinishReason(record.finishReason) ? record.finishReason : undefined;
	const result: GenerateResult = {
		runId,
		messages,
		...(record.model !== null ? { model: record.model } : {}),
		...(finishReason !== undefined ? { finishReason } : {}),
		...(record.usage !== null
			? {
					usage: {
						...record.usage,
						...(record.totalCost !== null ? { cost: record.totalCost } : {}),
					},
				}
			: {}),
		...(structuredOutput !== undefined ? { structuredOutput } : {}),
		...(record.error !== null ? { error: record.error } : {}),
		...(pendingSuspend.length > 0 ? { pendingSuspend } : {}),
		...(guardrail !== undefined ? { guardrail } : {}),
		getState,
	};
	return result;
}

function createAssistantMessages(text: string): AgentMessage[] {
	if (!text.trim()) return [];

	return [
		{
			role: 'assistant',
			content: [{ type: 'text', text }],
		},
	];
}

type SubAgentUsagePart = Omit<AgentSubAgentUsageReport, 'subAgentId' | 'subAgentName' | 'mode'>;
type SubAgentUsageReporter = (part: SubAgentUsagePart) => void;

/** Reports a model call of this child to the instrumentation, when it listens. Never throws. */
function subAgentUsageReporter(
	context: SubAgentRunContext,
	source: { sourceId: string; config: { name: string } },
	logger: Logger,
): SubAgentUsageReporter | undefined {
	const onSubAgentUsage = context.instrumentation?.onSubAgentUsage;
	if (!onSubAgentUsage) return undefined;
	const identity = {
		subAgentId: source.sourceId,
		subAgentName: source.config.name,
		mode: context.backgroundJobId ? ('background' as const) : ('delegated' as const),
	};
	return (part) => {
		try {
			onSubAgentUsage({ ...identity, ...part });
		} catch (error) {
			logger.warn('Failed to report sub-agent usage to the instrumentation', { error });
		}
	};
}

function sideCallUsagePart(report: SideCallUsageReport): SubAgentUsagePart {
	return {
		task: report.task,
		model: report.model,
		usage: { ...report.usage, ...(report.cost !== undefined ? { cost: report.cost } : {}) },
		reportId: report.reportId,
	};
}
