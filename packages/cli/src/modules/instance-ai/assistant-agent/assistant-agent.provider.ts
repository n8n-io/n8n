import {
	isCancellation,
	type AgentMessage,
	type JSONObject,
	type SideCallUsageReport,
	type TokenUsage,
} from '@n8n/agents';
import {
	ASSISTANT_RUN_EVENT,
	ASSISTANT_WORKFLOWS_ARCHIVED_EVENT,
	INSTANCE_AI_CLOUD_BROWSER_FLAG,
	INSTANCE_AI_SANDBOX_FILES_FLAG,
	InstanceAiConfirmRequestDto,
	type AiPreferencesAppliedPayload,
	type InstanceAiAgentAttachment,
	type InstanceAiApprovalMode,
	type InstanceAiAttachment,
	type InstanceAiElementAttachment,
	type InstanceAiGatewayActionAttachment,
	type InstanceAiNodesAttachment,
	type InstanceAiResourceAttachment,
	type InstanceAiThreadSubject,
	type InstanceAiWorkflowAttachment,
	type ProviderAttachmentCapabilities,
	isMediaTypeSupportedByCapabilities,
	resolveModelCapabilities,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { GlobalConfig, type AgentsConfig, type AiConfig } from '@n8n/config';
import { ProjectRepository, UserRepository, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { UnexpectedError, UserError } from '@n8n/errors';
import {
	MAX_STEPS,
	modelConfigId,
	orchestratorAgentId,
	patchThread,
	snapshotAgent,
	tokenUsageToBuilderUsageItems,
	withThreadSubject,
	type CancelBackgroundTaskResult,
	type CloudBrowserTaskInput,
	type CloudBrowserTaskStartResult,
	type InstanceAiWorkflowService,
	type ModelConfig,
} from '@n8n/instance-ai';
import { buildResumeData, toConfirmationData } from '@n8n/instance-ai/confirmation-payload';
import { hasGlobalScope } from '@n8n/permissions';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { isRecord } from '@n8n/utils/is-record';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';
import { nanoid } from 'nanoid';

import type {
	SystemAgentAfterThreadDeletion,
	SystemAgentCloudBrowserAttribution,
	SystemAgentCloudBrowserAllowedCredentials,
	SystemAgentCloudBrowserCredentialPolicy,
	SystemAgentCloudBrowserLoginResult,
	SystemAgentCloudBrowserSessionEvent,
	SystemAgentCloudBrowserSiteApprovalPolicy,
	SystemAgentDelegatedRunUsageReport,
	SystemAgentDelegatedSideCallUsageReport,
	SystemAgentEndedBackgroundJob,
	SystemAgentProvider,
	SystemAgentStartTurn,
	SystemAgentSubAgentModel,
	SystemAgentThread,
	SystemAgentThreadDeletionScope,
	SystemAgentThreadScope,
	SystemAgentTurn,
	SystemAgentTurnHandle,
	SystemAgentTurnOptions,
	SystemAgentTurnOutcome,
	SystemAgentUserStopScope,
} from '@/modules/agents/system-agents/system-agent.types';
import { SystemAgentTurnEventsService } from '@/modules/agents/system-agents/system-agent-turn-events.service';
import { EventService, PostHogClient, TelemetryProxy } from '@n8n/backend-services';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { userHasScopes } from '@/permissions.ee/check-access';
import { modelStreamStallOptions } from '@/utils/model-stream-stall-options';
import { toUserLike } from '@/utils/to-user-like';

import { buildPreferencesAppliedTelemetry } from '../ai-preferences-telemetry';
import { approvalDecisionOf } from '../assistant-audit';
import { isSavedLoginAllowed } from '../browser/cloud-browser-saved-login-policy';
import {
	readAssistantConfirmationPayload,
	trackBuilderAskedForInput,
} from '../builder-input-telemetry';
import {
	AssistantUsageService,
	type AssistantUsageScope,
	type AssistantUserAction,
} from '../assistant-usage/assistant-usage.service';
import { InstanceAiCreditService } from '../instance-ai-credit.service';
import { InstanceAiErrorReporterService } from '../instance-ai-error-reporter.service';
import { InstanceAiAdapterService } from '../instance-ai.adapter.service';
import { InstanceAiSettingsService } from '../instance-ai-settings.service';
import { extractEditorContextResourceAttachments } from '../internal-messages';
import { extractTextFromContent } from '../message-parser';
import {
	getUserFacingErrorCode,
	getUserFacingErrorMessage,
	isAttachmentRejectedByProviderError,
	isMaskedStreamFailure,
} from '../user-facing-errors';
import { AssistantAgentFactory } from '../turn-setup/assistant-agent.factory';
import {
	AssistantTurnEnvironmentFactory,
	type AssistantProxyRunConfig,
	type AssistantTurnEnvironment,
} from '../turn-setup/assistant-turn-environment.factory';
import {
	AssistantTurnInputBuilder,
	type AssistantTurnInput,
} from '../turn-setup/assistant-turn-input.builder';
import type { TemporaryWorkflowMarkers } from '../temporary-workflow-markers';
import { AssistantTurnOverrides } from '../turn-setup/assistant-turn-overrides';
import type {
	AssistantTurnRuntime,
	AssistantTurnState,
} from '../turn-setup/assistant-turn-runtime';
import {
	AssistantContextTurnTelemetry,
	readSuspendedContextTurn,
	writeSuspendedContextTurn,
} from './assistant-context-turn-telemetry';
import { AssistantEventSink } from './assistant-event-sink';
import { AssistantRunDebugService } from './assistant-run-debug.service';
import {
	createSnapshotTemporaryWorkflowMarkers,
	createThreadTemporaryWorkflowMarkers,
} from './assistant-temporary-workflow-markers';
import { AssistantThreadTabsService } from './assistant-thread-tabs.service';
import { AssistantTurnTracer, type AssistantTurnTrace } from './assistant-turn-trace';
import {
	ASSISTANT_BROWSER_AGENT,
	ASSISTANT_BROWSER_AGENT_ID,
	isAssistantBrowserAgent,
} from './assistant-browser-agent';
import {
	formatBackgroundJobResults,
	isCloudBrowserJob,
	loginResultLines,
} from './assistant-background-job-results';
import { AssistantCloudBrowserTelemetryService } from './assistant-cloud-browser-telemetry.service';
import {
	ASSISTANT_AGENT_ID,
	ASSISTANT_AGENT_NAME,
	ASSISTANT_TURN_METADATA_KEY,
	createAssistantTurnOptions,
	readAssistantTurnOptions,
	serializeAssistantTurnOptions,
	type AssistantTurnOptions,
} from './assistant-turn-options';
import {
	AssistantWorkflowSetupRoute,
	workflowIdOfSetupSuspension,
} from './assistant-workflow-setup-route';
import {
	AssistantSandboxWorkspaceSource,
	type AssistantSandboxLease,
} from './assistant-workspace-source';

/** The model input of a message that has files but no text. */
export const FILES_ONLY_MESSAGE =
	'The user attached file(s) without a message. Inspect the first file and give a short summary. Use parse-file for a file that you cannot read directly.';

/** The turns that the chat loads first. The setup panel reads its checklists from them. */
const EARLIER_SETUP_ITEMS_TURN_LIMIT = 20;

/** The longest credential name that the credentials API accepts. */
const MAX_CREDENTIAL_NAME_LENGTH = 128;

type CredentialToCreate = NonNullable<CloudBrowserTaskInput['credentialsToCreate']>[number];

type AllowedCredential = SystemAgentCloudBrowserAllowedCredentials['credentials'][number];

type FormattedTurnError = NonNullable<
	Awaited<ReturnType<NonNullable<SystemAgentTurnHandle['formatError']>>>
>;

/** The resource attachments that reach the agent. */
function contextAttachmentsOf(
	attachments: InstanceAiAttachment[] | undefined,
	gatewayActionsEnabled = false,
): InstanceAiResourceAttachment[] {
	return (attachments ?? []).filter(
		(
			attachment,
		): attachment is
			| InstanceAiWorkflowAttachment
			| InstanceAiAgentAttachment
			| InstanceAiNodesAttachment
			| InstanceAiElementAttachment
			| InstanceAiGatewayActionAttachment =>
			attachment.type === 'workflow' ||
			attachment.type === 'agent' ||
			attachment.type === 'element' ||
			attachment.type === 'nodes' ||
			(gatewayActionsEnabled && attachment.type === 'gateway-action'),
	);
}

/**
 * The request ids of the cards that a resumed run still shows. Each tool
 * suspension creates a new request id, so a card with one of these ids is a
 * copy that the resume sends again.
 */
function openRequestIdsOf(turn: SystemAgentTurn<AssistantSandboxLease>): Set<string> {
	if (turn.type !== 'resume') return new Set();
	return new Set(
		turn.openSuspensions.flatMap(
			({ suspendPayload }) => readAssistantConfirmationPayload(suspendPayload)?.requestId ?? [],
		),
	);
}

/** The fields of a credential type, as the browser task lists them. */
type CredentialFields = Array<{
	name: string;
	displayName: string;
	type: string;
	required?: boolean;
	description?: string;
	password?: boolean;
	redactJsonLeaves?: boolean;
}>;

/**
 * The n8n Assistant as a system agent on the Agents runtime. The runtime owns
 * the queue, steering, checkpoints, HITL resume and the chat stream. The
 * provider builds each turn with the shared Assistant turn setup.
 */
@Service()
export class AssistantAgentProvider implements SystemAgentProvider<AssistantSandboxLease> {
	readonly visibility = 'user';

	readonly agentId = ASSISTANT_AGENT_ID;

	readonly name = ASSISTANT_AGENT_NAME;

	readonly subAgents = [ASSISTANT_BROWSER_AGENT];

	private readonly logger: Logger;

	private readonly aiConfig: AiConfig;

	private readonly agentsConfig: AgentsConfig;

	/**
	 * What happened to the logins of each browser job, by the job's thread, until the job's result
	 * reaches the Assistant, or is dropped because the user can no longer use the thread. A cancel
	 * by the Assistant gives them in its tool result, so it also removes them.
	 */
	private readonly cloudBrowserLoginsByJobThread = new Map<
		string,
		SystemAgentCloudBrowserLoginResult[]
	>();

	constructor(
		logger: Logger,
		globalConfig: GlobalConfig,
		readonly workspace: AssistantSandboxWorkspaceSource,
		private readonly settingsService: InstanceAiSettingsService,
		private readonly adapterService: InstanceAiAdapterService,
		private readonly creditService: InstanceAiCreditService,
		private readonly turnEnvironment: AssistantTurnEnvironmentFactory,
		private readonly turnInput: AssistantTurnInputBuilder,
		private readonly agentFactory: AssistantAgentFactory,
		private readonly tracer: AssistantTurnTracer,
		private readonly threadTabs: AssistantThreadTabsService,
		private readonly errorReporter: InstanceAiErrorReporterService,
		private readonly userRepository: UserRepository,
		private readonly turnOverrides: AssistantTurnOverrides,
		private readonly telemetry: TelemetryProxy,
		private readonly runDebug: AssistantRunDebugService,
		private readonly turnEvents: SystemAgentTurnEventsService,
		private readonly usageService: AssistantUsageService,
		private readonly eventService: EventService,
		private readonly postHogClient: PostHogClient,
		private readonly cloudBrowserTelemetry: AssistantCloudBrowserTelemetryService,
		private readonly projectRepository: ProjectRepository,
	) {
		this.logger = logger.scoped('instance-ai');
		this.aiConfig = globalConfig.ai;
		this.agentsConfig = globalConfig.agents;
	}

	/**
	 * Only the browser sub-agent gets the cloud browser, and only while the admin allows it and
	 * the rollout flag is on. A job that already runs loses the tools when either goes off.
	 */
	async isCloudBrowserEnabled(agentId: string): Promise<boolean> {
		return (
			isAssistantBrowserAgent(agentId) &&
			this.settingsService.isCloudBrowserEnabled() &&
			(await this.postHogClient.getFeatureFlagForInstance(INSTANCE_AI_CLOUD_BROWSER_FLAG)) === true
		);
	}

	/** The browser is supported on this instance and enabled for the browser sub-agent. */
	private async isCloudBrowserAvailableForTurn(turn: SystemAgentTurn<AssistantSandboxLease>) {
		return (
			turn.cloudBrowserSupported && (await this.isCloudBrowserEnabled(ASSISTANT_BROWSER_AGENT_ID))
		);
	}

	/** From the "Fetch URLs" permission of Settings > Assistant, which the local browser also uses. */
	cloudBrowserSiteApprovalPolicy(): SystemAgentCloudBrowserSiteApprovalPolicy {
		return this.settingsService.getPermissions().fetchUrl;
	}

	/**
	 * From the "Create credentials" permission of Settings > Assistant. "Always allow" still asks
	 * for each credential: the card is the only place where the user sees its values that are
	 * not secret.
	 */
	cloudBrowserCredentialPolicy(): SystemAgentCloudBrowserCredentialPolicy {
		return this.settingsService.getPermissions().createCredential === 'blocked'
			? 'blocked'
			: 'require_approval';
	}

	/**
	 * Saved logins follow the admin's rules in Settings > Assistant, which are off by default.
	 * Only the browser sub-agent gets them.
	 */
	canSaveCloudBrowserLogin(agentId: string, domain: string): boolean {
		if (!isAssistantBrowserAgent(agentId)) return false;
		return isSavedLoginAllowed(this.settingsService.getCloudBrowserSavedLoginPolicy(), domain);
	}

	onCloudBrowserLoginsSettled(
		agentId: string,
		threadId: string,
		results: SystemAgentCloudBrowserLoginResult[],
	): void {
		if (!isAssistantBrowserAgent(agentId)) return;
		this.cloudBrowserLoginsByJobThread.set(threadId, results);
	}

	/**
	 * A session of the browser sub-agent uses the Assistant credits: the gateway bills the
	 * Assistant thread, and the background job is the task.
	 */
	cloudBrowserSessionAttribution({
		agentId,
		parentThreadId,
		backgroundJobId,
	}: {
		agentId: string;
		threadId: string;
		parentThreadId?: string;
		backgroundJobId?: string;
	}): SystemAgentCloudBrowserAttribution | undefined {
		if (!isAssistantBrowserAgent(agentId)) return undefined;
		if (!parentThreadId) throw new UnexpectedError('A browser job of the Assistant has no thread');
		if (!backgroundJobId) throw new UnexpectedError('A browser run of the Assistant has no job');
		return { instanceAiThreadId: parentThreadId, instanceAiTaskId: backgroundJobId };
	}

	onBackgroundJobEnded(
		scope: { userId: string; threadId: string },
		job: SystemAgentEndedBackgroundJob,
	): void {
		if (isCloudBrowserJob(job)) this.cloudBrowserTelemetry.trackTaskEnded(scope, job);
	}

	onCloudBrowserSessionEvent(
		job: { agentId: string; userId: string; threadId: string; jobId: string },
		event: SystemAgentCloudBrowserSessionEvent,
	): void {
		if (isAssistantBrowserAgent(job.agentId))
			this.cloudBrowserTelemetry.trackSessionEvent(job, event);
	}

	/** A browser job reports back in the browser task block. Any other job gets a plain report. */
	formatBackgroundJobsMessage({
		jobs,
	}: {
		user: User;
		thread: SystemAgentThread;
		jobs: SystemAgentEndedBackgroundJob[];
	}): string {
		const loginsByJobThread = new Map(
			jobs.flatMap(({ childThreadId }) => {
				const logins = childThreadId && this.cloudBrowserLoginsByJobThread.get(childThreadId);
				if (!childThreadId || !logins) return [];
				return [[childThreadId, logins] as const];
			}),
		);
		return formatBackgroundJobResults(jobs, loginsByJobThread);
	}

	/** A failed delivery formats the result again, so the logins stay until the result reaches the Assistant. */
	onBackgroundJobsConsumed({ jobs }: { jobs: SystemAgentEndedBackgroundJob[] }): void {
		for (const { childThreadId } of jobs) {
			if (childThreadId) this.cloudBrowserLoginsByJobThread.delete(childThreadId);
		}
	}

	/** A cancelled job sends no follow-up, so the tool result also reports its logins. */
	private async cancelBackgroundTask(
		turn: SystemAgentTurn<AssistantSandboxLease>,
		taskId: string,
	): Promise<CancelBackgroundTaskResult> {
		const { outcome, jobThreadId } = await turn.cancelBackgroundJob(taskId);
		if (!jobThreadId) return { outcome };

		const loginResults = this.cloudBrowserLoginsByJobThread.get(jobThreadId) ?? [];
		this.cloudBrowserLoginsByJobThread.delete(jobThreadId);

		return { outcome, loginMessages: loginResultLines(loginResults) };
	}

	/** An answer to a card of a background job is recorded as an answer in the chat is. */
	onBackgroundJobCardAnswered({
		user,
		thread,
		card,
		resumeData,
	}: {
		user: User;
		thread: SystemAgentThread;
		card: { toolName: string; suspendPayload: unknown };
		resumeData: unknown;
	}): void {
		const approval = approvalDecisionOf(resumeData, card);
		if (!approval) return;
		this.eventService.emit('assistant-approval-decided', {
			user: toUserLike(user),
			threadId: thread.id,
			projectId: thread.projectId,
			toolName: card.toolName,
			...approval,
			decidedBy: 'user',
		});
		void this.usageService.recordAction(toThreadUsageScope(user, thread), {
			type: 'card-answered',
			data: { toolName: card.toolName, approved: approval.approved },
		});
	}

	/** A sub-agent runs on the main model of the thread's owner, as a turn does. */
	async resolveSubAgentModel({
		user,
		threadId,
	}: {
		user: User;
		threadId: string;
	}): Promise<SystemAgentSubAgentModel> {
		const model = await this.turnEnvironment.resolveSubAgentModel(user, threadId);
		const modelId = modelConfigId(model);
		if (!modelId) throw new UnexpectedError('The Assistant model has no model id');
		return { model, modelId };
	}

	/** A delegated run uses the Assistant credits of the thread's owner, as a turn does. */
	async onDelegatedRunUsage(
		report: SystemAgentDelegatedRunUsageReport,
		{ thread }: { thread: SystemAgentThread },
	): Promise<void> {
		const owner = await this.delegatedUsageOwner(thread);
		if (!owner) return;
		const usage = tokenUsageToBuilderUsageItems(report.model ?? 'unknown', report.usage);
		void this.usageService.recordTokens(toThreadUsageScope(owner, thread), usage);
		await this.creditService.claimRunUsage(
			owner,
			thread.id,
			report.executionId,
			usage,
			report.status,
			'chat',
			report.backgroundJobId,
		);
	}

	/** A side call of a delegated run, such as its title, uses the same credits. */
	async onDelegatedSideCallUsage(
		report: SystemAgentDelegatedSideCallUsageReport,
		{ thread }: { thread: SystemAgentThread },
	): Promise<void> {
		const owner = await this.delegatedUsageOwner(thread);
		if (!owner) return;
		void this.usageService.recordTokens(
			toThreadUsageScope(owner, thread),
			tokenUsageToBuilderUsageItems(report.model, report.usage),
		);
		await this.claimSideCallUsage(
			owner,
			thread.id,
			report.executionId,
			report,
			report.backgroundJobId,
		);
	}

	private async delegatedUsageOwner(thread: SystemAgentThread): Promise<User | undefined> {
		const owner = thread.ownerId
			? await this.userRepository.findByIdWithRole(thread.ownerId)
			: null;
		if (!owner) {
			this.logger.warn('Delegated run usage has no thread owner to bill', { threadId: thread.id });
			return undefined;
		}
		return owner;
	}

	/** The OTel spans of a turn record inputs and outputs only when the operator opts in. */
	recordsTraceContent(): boolean {
		return this.agentsConfig.tracingRecordAssistant;
	}

	/** The sandbox files have their own rollout flag for the Assistant. Off by default. */
	async usesSandboxFiles(): Promise<boolean> {
		return (
			(await this.postHogClient.getFeatureFlagForInstance(INSTANCE_AI_SANDBOX_FILES_FLAG)) === true
		);
	}

	/**
	 * The checks do not depend on a project, so the thread list runs them too.
	 * The runtime adds `project:read` on the working project for the other routes.
	 */
	async authorizeUser(user: User): Promise<boolean> {
		return hasGlobalScope(user, 'instanceAi:message') && this.settingsService.isAgentEnabled();
	}

	/** The Assistant adds no project checks to the floor. */
	async authorize(): Promise<boolean> {
		return true;
	}

	async chatTurnOptions(
		_user: User,
		_thread: SystemAgentTurn['thread'],
		clientContext?: Record<string, unknown>,
	): Promise<SystemAgentTurnOptions> {
		return serializeAssistantTurnOptions(createAssistantTurnOptions(clientContext, this.logger));
	}

	/**
	 * Cards send the confirmation body of the Assistant chat, and tools expect their
	 * resume data. Other bodies pass through unchanged, such as the cancellation that
	 * the chat sends when the user types while a card waits.
	 */
	normalizeResumeData(resumeData: unknown): unknown {
		const parsed = InstanceAiConfirmRequestDto.safeParse(resumeData);
		return parsed.success ? buildResumeData(toConfirmationData(parsed.data)) : resumeData;
	}

	/**
	 * The model input of a user turn keeps its resource attachments, such as
	 * mentions, in the thread context block. Read them back like the current
	 * runtime does, so the chat shows them again after a reload.
	 */
	readMessageReferences(modelInput: AgentMessage): InstanceAiResourceAttachment[] {
		const content = 'content' in modelInput ? modelInput.content : undefined;
		return extractEditorContextResourceAttachments(extractTextFromContent(content));
	}

	onThreadCreated({ user, thread }: SystemAgentThreadScope): void {
		this.eventService.emit('assistant-thread-created', {
			user: toUserLike(user),
			threadId: thread.id,
			projectId: thread.projectId,
		});
	}

	onThreadDeleted({ user, thread }: SystemAgentThreadScope): void {
		this.eventService.emit('assistant-thread-deleted', {
			user: toUserLike(user),
			threadId: thread.id,
			projectId: thread.projectId,
		});
	}

	/**
	 * A suspended turn does not archive the temporary workflows of the thread,
	 * so a thread deleted during the wait still marks them. The markers are in
	 * the thread metadata, which the deletion removes: read them first, and
	 * archive the workflows after the deletion commits.
	 */
	async onBeforeThreadDeletion({
		threadId,
		userId,
		memory,
	}: SystemAgentThreadDeletionScope): Promise<SystemAgentAfterThreadDeletion | undefined> {
		const workflowIds = await createThreadTemporaryWorkflowMarkers(memory, threadId).list();
		if (workflowIds.length === 0) return undefined;
		return async () => {
			const user = await this.userRepository.findByIdWithRole(userId);
			if (!user) return;
			const markers = createSnapshotTemporaryWorkflowMarkers(workflowIds);
			const { workflowService } = this.adapterService.createContext(user, {
				threadId,
				temporaryWorkflowMarkers: markers,
			});
			await this.archiveTemporaryWorkflows(workflowService, markers, threadId);
		};
	}

	/** The runtime calls this only for a stop that took effect. */
	onUserStoppedTurn({ threadId, userId, suspendedHostMetadata }: SystemAgentUserStopScope): void {
		this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.USER_STOPPED_RUN, {
			user_id: userId,
			thread_id: threadId,
			runtime: 'agents',
		});
		// No turn runs while a card waits, so the stop is the end of the run.
		if (suspendedHostMetadata) {
			const { runId } = readAssistantTurnOptions(
				suspendedHostMetadata[ASSISTANT_TURN_METADATA_KEY],
				this.logger,
			);
			this.trackRunEnd({ threadId, userId, runId }, 'cancelled');
		}
	}

	/** A setup failure, such as the credit check before the run, gets the turn's error text. */
	async formatSetupError(user: User, error: unknown): Promise<FormattedTurnError> {
		return toFormattedTurnError(await this.resolveShownError(user, error));
	}

	async prepareTurn(turn: SystemAgentTurn<AssistantSandboxLease>): Promise<SystemAgentTurnHandle> {
		const options = readAssistantTurnOptions(
			turn.type === 'start'
				? turn.options
				: turn.checkpointHostMetadata[ASSISTANT_TURN_METADATA_KEY],
			this.logger,
		);
		const { user } = turn;
		const { request } = options;
		// Reports one Sentry event for each error of the turn. `onSettled` ends it.
		const errorReporting = this.errorReporter.beginRun(options.runId);
		// The queue admitted the message and keeps it in the transcript even when setup fails.
		if (turn.type === 'start') {
			this.eventService.emit('assistant-message-sent', auditScopeOf(turn, options.runId));
		}
		let trace: AssistantTurnTrace | undefined;
		try {
			const experimentGates = await this.adapterService.resolveExperimentGates(user);
			const turnFiles = turn.type === 'start' ? turn.attachments : [];
			const contextAttachments = contextAttachmentsOf(
				request.attachments,
				experimentGates.gatewayActionsEnabled,
			);
			// One token manager backs the run and its trace.
			const proxyRunConfig = await this.turnEnvironment.createProxyRunConfig(user);
			trace = await this.tracer.startForTurn(turn, {
				runId: options.runId,
				messageGroupId: options.messageGroupId,
				...(proxyRunConfig.tracingProxyConfig
					? { proxyConfig: proxyRunConfig.tracingProxyConfig }
					: {}),
				fileAttachments: turnFiles,
				contextAttachments,
				threadArtifacts: request.threadArtifacts,
			});
			return await this.prepareTracedTurn(turn, options, {
				trace,
				errorReporting,
				experimentGates,
				contextAttachments,
				proxyRunConfig,
			});
		} catch (error) {
			const aborted = turn.abortSignal.aborted;
			if (!aborted) {
				this.reportTurnError(error, 'instance-ai-run', turn, options, trace);
			}
			// No turn settles, so the run ends here.
			this.trackRunEnd(
				{ threadId: turn.thread.id, userId: turn.user.id, runId: options.runId },
				aborted ? 'cancelled' : 'errored',
				{ errorSource: 'exception' },
			);
			this.errorReporter.endRun(options.runId, errorReporting);
			await trace?.finish({ status: aborted ? 'cancelled' : 'errored', error });
			throw error;
		}
	}

	/** The audit event of what the user did to resume the turn: a message, or an answer to an approval card. */
	private emitResumeAudit(turn: SystemAgentTurn<AssistantSandboxLease>, runId: string): void {
		if (turn.type === 'start') return;
		const scope = auditScopeOf(turn, runId);
		if (isCancellation(turn.resumeData)) {
			this.eventService.emit('assistant-message-sent', scope);
			return;
		}
		const card = turn.openSuspensions.find(({ toolCallId }) => toolCallId === turn.toolCallId);
		const approval = approvalDecisionOf(turn.resumeData, card);
		if (!approval) return;
		this.eventService.emit('assistant-approval-decided', {
			...scope,
			...(card ? { toolName: card.toolName } : {}),
			...approval,
			decidedBy: 'user',
		});
	}

	private async prepareTracedTurn(
		turn: SystemAgentTurn<AssistantSandboxLease>,
		options: AssistantTurnOptions,
		setup: {
			trace: AssistantTurnTrace | undefined;
			errorReporting: symbol;
			experimentGates: Awaited<ReturnType<InstanceAiAdapterService['resolveExperimentGates']>>;
			contextAttachments: InstanceAiResourceAttachment[];
			proxyRunConfig: AssistantProxyRunConfig;
		},
	): Promise<SystemAgentTurnHandle> {
		const { user, thread } = turn;
		const { runId, request } = options;
		const usageScope = toUsageScope(turn);
		const userAction = userActionOf(turn);
		// Recorded when the turn starts, so a long turn or a restart does not move or lose it.
		// Not awaited: the record must not delay the turn.
		if (userAction) void this.usageService.recordAction(usageScope, userAction);
		const { trace, errorReporting, experimentGates, contextAttachments, proxyRunConfig } = setup;
		// The editor events of the turn carry the run id of the backend events.
		turn.emitTransientHostEvent(ASSISTANT_RUN_EVENT, { runId });
		const startedAt = Date.now();
		const setupRoute = new AssistantWorkflowSetupRoute(
			turn.memory,
			thread.id,
			this.logger,
			{ setupPanelEnabled: experimentGates.setupPanelEnabled },
			this.telemetry,
		);
		const runtime = this.createTurnRuntime(turn, options, trace, setupRoute);
		const environment = await this.turnEnvironment.create(
			{
				user,
				threadId: thread.id,
				runId,
				abortSignal: turn.abortSignal,
				messageGroupId: options.messageGroupId,
				pushRef: request.pushRef,
				proxyRunConfig,
				experimentGates,
				...(trace ? { tracing: trace.context } : {}),
				// This chat shows the node version change list under the save step.
				nodeVersionChangesShownInChat: true,
			},
			runtime,
		);
		this.turnInput.applyTurnScope(environment, {
			threadId: thread.id,
			runId,
			message: turn.type === 'start' ? turn.message : '',
			timeZone: request.timeZone,
			// The runtime adds the files to the model input as stored references,
			// and parse-file reads them by id through `storedFiles`.
			fileAttachments: [],
		});
		// The turn has the sandbox files of project agents only when their flag is on.
		const { sandboxFiles } = turn;
		// Set when the agent is built, before any tool runs. The tools are built
		// with the agent, so `canView` must exist before then.
		const model: { attachments?: ProviderAttachmentCapabilities } = {};
		environment.context.storedFiles = {
			read: async (fileId) => await turn.readFile(fileId),
			// Workflow runs take conversation files and return their files, as the workflow tools of project agents do.
			readBinary: async (fileId) => await turn.readFileBinary(fileId),
			storeWorkflowFile: async (binary, source, options) =>
				await turn.storeWorkflowFile(binary, source, options),
			// The files list of the chat has the same flag.
			...(sandboxFiles ? { list: async () => await sandboxFiles.listFiles() } : {}),
			// The same check as the file store, which loads only these types for the model.
			canView: (mimeType) => isMediaTypeSupportedByCapabilities(model.attachments, mimeType),
		};
		if (sandboxFiles) {
			const { context } = environment;
			// Read the sandbox when a tool runs: it belongs to the turn, not to this setup.
			const workspaceOf = () => {
				if (!context.workspace) throw new UserError('This conversation has no sandbox');
				return context.workspace;
			};
			context.sandboxFiles = {
				maxImportBytes: sandboxFiles.maxImportBytes,
				importFiles: async (files, abortSignal) =>
					await sandboxFiles.importFiles(workspaceOf(), files, abortSignal),
				storeOutput: async (path, abortSignal) =>
					await sandboxFiles.storeOutput(workspaceOf(), path, abortSignal),
			};
		}
		const contextTurn = await this.createContextTurnTelemetry(turn, runId);
		contextTurn.bind(environment.orchestrationContext.skills);

		let turnInput: AssistantTurnInput | undefined;
		if (turn.type === 'start') {
			// Only the subject binds. An attached or mentioned agent is a reference for the turn.
			await this.bindThreadSubject(turn, request.subject);
			const buildInput = async () =>
				await this.turnInput.buildInput(environment, runtime, {
					user,
					threadId: thread.id,
					runId,
					message:
						!turn.message.trim() && turn.attachments.length > 0 ? FILES_ONLY_MESSAGE : turn.message,
					fileAttachments: [],
					contextAttachments,
					handoffContext: request.context,
					timeZone: request.timeZone,
					threadArtifacts: request.threadArtifacts,
					titledByRuntime: true,
					onInstanceContextInjection: (injection) =>
						contextTurn.setContext({
							injection,
							instanceContextEnabled: environment.instanceContextEnabled,
							nodeUsageEnabled: environment.nodeUsageEnabled,
						}),
				});
			turnInput = trace
				? await trace.tracePromptBuild(
						{ message: turn.message, attachmentCount: turn.attachments.length },
						buildInput,
						(built) => ({ fullMessage: built.fullMessage }),
					)
				: await buildInput();
		}

		await trace?.startOrchestratorRun();
		const agent = await this.agentFactory.createAgent(environment, runtime, {
			user,
			threadId: thread.id,
			runId,
			generateTitle: true,
			...(trace ? { tracing: trace.context } : {}),
		});
		const { provider, name } = agent.snapshot.model;
		const modelId = provider && name ? `${provider}/${name}` : (provider ?? undefined);
		model.attachments = resolveModelCapabilities(modelId).attachments;
		if (turn.type === 'start') await this.snapshotAttachedAgents(environment, contextAttachments);

		// The setup card that this resume answers, when it answers one.
		const answered =
			turn.type === 'resume'
				? turn.openSuspensions.find(({ toolCallId }) => toolCallId === turn.toolCallId)
				: undefined;
		const answeredSetupWorkflowId = workflowIdOfSetupSuspension(
			answered?.toolName,
			answered?.suspendPayload,
		);
		let usage: { model: string; usage: TokenUsage } | undefined;
		let inputAccepted: Promise<void> | undefined;
		let replyText = '';
		const webSources = new Map<string, { url: string; title?: string }>();
		// A resume sends the still-open cards again, so only the cards that are new count as asks.
		const askedRequestIds = openRequestIdsOf(turn);
		// The model stream reports these errors. Other errors of the turn were thrown.
		const streamErrors = new Set<unknown>();
		// `formatError` and the turn report share the credit check of one error.
		const shownErrors = new Map<unknown, Promise<unknown>>();
		const shownErrorOf = async (error: unknown) => {
			let shown = shownErrors.get(error);
			if (!shown) {
				shown = this.resolveShownError(user, error);
				shownErrors.set(error, shown);
			}
			return await shown;
		};
		const runDebugHooks = this.runDebug.stepHooksForTurn({
			runId,
			threadId: thread.id,
			message: turn.type === 'start' ? turn.message : undefined,
			resumeReason: turn.type === 'resume' ? 'resume' : undefined,
		});
		return {
			agent,
			// The runtime adds the files to the model input as stored references, so the
			// input keeps only the text. parse-file reads the files by id when it needs them.
			...(turnInput ? { input: turnInput.fullMessage } : {}),
			hostMetadata: this.hostMetadataOf(
				options,
				this.turnOverrides.getPromptVersion(thread.id),
				trace,
			),
			runOptions: {
				maxIterations: MAX_STEPS.ORCHESTRATOR,
				// Recover token usage from raw provider events, so a stopped run is still billed.
				recoverUsageOnAbort: true,
				onWebSources: environment.context.nativeWebSearch
					? (sources) => {
							// Bound the event across all model calls in this turn.
							for (const { url, title } of sources) {
								if (webSources.size >= 16 && !webSources.has(url)) continue;
								if (title || !webSources.has(url)) {
									webSources.set(url, { url, ...(title && { title }) });
								}
							}
						}
					: undefined,
				...modelStreamStallOptions(this.aiConfig),
				...runDebugHooks,
				providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
				// The input carries context blocks before the user's words, so title the words only.
				...(turn.type === 'start' ? { titleText: turn.message } : {}),
			},
			...(trace
				? { withTurnContext: async <T>(run: () => Promise<T>) => await trace.withContext(run) }
				: {}),
			// Routes a build to setup when the agent ends the turn without it.
			onCompletingBoundary: async () => {
				const instruction = await setupRoute.nextInstruction();
				if (instruction) trace?.recordHostInstruction(instruction);
				return instruction;
			},
			// Only an admitted resume records what the user did: the runtime can still reject
			// a resume after this point, for example a second answer to the same card.
			onExecutionStarted: () => this.emitResumeAudit(turn, runId),
			onChunk: (chunk) => {
				trace?.observeChunk(chunk);
				contextTurn.observeChunk(chunk);
				if (chunk.type === 'error') streamErrors.add(chunk.error);
				if (chunk.type === 'text-delta') replyText += chunk.delta;
				// A message that the user sends while the turn runs joins the turn.
				if (chunk.type === 'message-steered') {
					void this.usageService.recordAction(usageScope, { type: 'message-sent' });
					this.eventService.emit('assistant-message-sent', auditScopeOf(turn, runId));
				}
				if (chunk.type === 'tool-call-suspended') {
					setupRoute.observeSuspension(chunk.toolName, chunk.suspendPayload);
					this.trackAskedForInput(
						user.id,
						thread.id,
						chunk,
						askedRequestIds,
						environment.context.approvalMode,
					);
				}
				// The SDK stores the input when it receives it, so the first chunk means it is accepted.
				if (!inputAccepted && turnInput) {
					inputAccepted = this.turnInput
						.onInputAccepted(environment, runtime, turnInput, { user, threadId: thread.id, runId })
						.catch((error: unknown) => {
							this.logger.warn('Failed to record the accepted Assistant turn input', {
								threadId: thread.id,
								error: getErrorMessage(error),
							});
						});
				}
				if (chunk.type === 'finish' && chunk.usage) {
					usage = {
						model: chunk.model ?? modelLabel(environment.modelId),
						usage: chunk.usage,
					};
				}
			},
			onSettled: async (outcome) => {
				try {
					// Finish before the host events close and the next queued turn reads the cursor.
					await inputAccepted;
					if (webSources.size) {
						turn.emitHostEvent('web-sources', { sources: Array.from(webSources.values()) });
					}
					this.trackSettledTurn(turn, runId, outcome, {
						modelId: environment.modelId,
						promptVersion: environment.orchestrationContext.promptConfiguration?.version,
						replyText,
						latencyMs: Date.now() - startedAt,
						preferences: turnInput?.aiPreferencesTurn?.payload,
						promptTokens: usage?.usage.promptTokens,
						errorSource: streamErrors.has(outcome.error) ? 'stream' : 'exception',
					});
					await this.claimTurnUsage(user, thread.id, runId, outcome, usage);
					await this.settleContextTurn(turn, runId, outcome, contextTurn, usage?.usage);
					if (usage) {
						void this.usageService.recordTokens(
							usageScope,
							tokenUsageToBuilderUsageItems(usage.model, usage.usage),
						);
					}
					// Before the card resumes, so that the resumed turn does not route setup again.
					await setupRoute.markSuspendedSetupsRouted();
					// A suspended turn can still be building the workflows it marked.
					if (outcome.status !== 'suspended') {
						if (answeredSetupWorkflowId) {
							await setupRoute.reportSetupCompleted(answeredSetupWorkflowId, runId);
						}
						const archived = await this.archiveTemporaryWorkflows(
							environment.context.workflowService,
							runtime.temporaryWorkflowMarkers,
							thread.id,
						);
						this.emitArchivedWorkflows(turn, thread.id, archived);
					}
				} finally {
					if (outcome.status === 'errored') {
						const component = streamErrors.has(outcome.error)
							? 'instance-ai-stream'
							: 'instance-ai-run';
						this.reportTurnError(
							await shownErrorOf(outcome.error),
							component,
							turn,
							options,
							trace,
						);
					}
					await trace?.finish(outcome, environment.modelId);
					this.errorReporter.endRun(runId, errorReporting);
				}
			},
			onSideCallUsage: async (report) => {
				// The memory options record and claim these through `onTaskUsage`, which reports each call again here.
				if (MEMORY_OPTION_CLAIMED_TASKS.has(report.task)) return;
				void this.usageService.recordTokens(
					usageScope,
					tokenUsageToBuilderUsageItems(report.model, report.usage),
				);
				await this.claimSideCallUsage(user, thread.id, runId, report);
			},
			formatError: async (error) => toFormattedTurnError(await shownErrorOf(error)),
		};
	}

	/** A resume continues the Hub skill use and the instance context of its suspended segment. */
	private async createContextTurnTelemetry(
		turn: SystemAgentTurn<AssistantSandboxLease>,
		runId: string,
	): Promise<AssistantContextTurnTelemetry> {
		const scope = { userId: turn.user.id, threadId: turn.thread.id, runId };
		if (turn.type === 'start') {
			return new AssistantContextTurnTelemetry(this.telemetry, { ...scope, resumed: false });
		}
		let saved: Awaited<ReturnType<typeof readSuspendedContextTurn>>;
		try {
			saved = await readSuspendedContextTurn(turn.memory, turn.thread.id, runId);
		} catch (error) {
			this.logger.warn('Failed to read the instance context of a suspended Assistant turn', {
				threadId: turn.thread.id,
				runId,
				error: getErrorMessage(error),
			});
		}
		return new AssistantContextTurnTelemetry(
			this.telemetry,
			{
				...scope,
				resumed: true,
				openToolCallIds: new Set(turn.openSuspensions.map(({ toolCallId }) => toolCallId)),
			},
			saved,
		);
	}

	/**
	 * Reports the segment. A suspended turn keeps its instance context for the
	 * resume, and a resumed turn that ends drops it. Best effort.
	 */
	private async settleContextTurn(
		turn: SystemAgentTurn<AssistantSandboxLease>,
		runId: string,
		outcome: SystemAgentTurnOutcome,
		contextTurn: AssistantContextTurnTelemetry,
		usage: TokenUsage | undefined,
	): Promise<void> {
		try {
			// Report first: the report counts a Hub skill snapshot, and the saved state keeps the count.
			contextTurn.report(outcome.status, usage);
			const context = outcome.status === 'suspended' ? contextTurn.save() : undefined;
			// Only a resume can end a run that stored a context.
			if (!context && turn.type === 'start') return;
			await writeSuspendedContextTurn(turn.memory, turn.thread.id, runId, context);
		} catch (error) {
			this.logger.warn('Failed to store the instance context of an Assistant turn', {
				threadId: turn.thread.id,
				runId,
				error: getErrorMessage(error),
			});
		}
	}

	/**
	 * Sends the events of a settled turn segment, as the current runtime does.
	 * A suspended segment sends the message event only when it wrote text before
	 * its card. Only a start turn has preferences, so a resume does not report
	 * them again.
	 */
	private trackSettledTurn(
		turn: SystemAgentTurn<AssistantSandboxLease>,
		runId: string,
		{ status }: SystemAgentTurnOutcome,
		segment: {
			errorSource: 'stream' | 'exception';
			modelId: ModelConfig;
			promptVersion?: string;
			replyText: string;
			latencyMs: number;
			preferences?: AiPreferencesAppliedPayload;
			promptTokens?: number;
		},
	): void {
		const threadId = turn.thread.id;
		const userId = turn.user.id;
		const preferencesApplied =
			segment.preferences &&
			buildPreferencesAppliedTelemetry(segment.preferences, {
				userId,
				threadId,
				runId,
				latencyMs: segment.latencyMs,
				promptTokens: segment.promptTokens,
			});
		if (preferencesApplied) {
			this.telemetry.track(TELEMETRY_EVENT.CONTEXT.PREFERENCES_APPLIED_TO_TURN, {
				...preferencesApplied,
				runtime: 'agents',
			});
		}
		const scope = {
			thread_id: threadId,
			...(segment.promptVersion ? { prompt_version: segment.promptVersion } : {}),
			runtime: 'agents',
		};
		if (status === 'completed' || (status === 'suspended' && segment.replyText)) {
			this.telemetry.track('Builder sent message', {
				...scope,
				...(status === 'suspended' ? { is_intermediate: true } : {}),
			});
		}
		if (status === 'completed') this.telemetry.track('Builder satisfied user intent', scope);
		if (status !== 'suspended') {
			this.trackRunEnd({ threadId, userId, runId }, status, segment);
		}
	}

	/** Sends the end of a run. A run can end without a settled turn. */
	private trackRunEnd(
		run: { threadId: string; userId: string; runId: string },
		status: 'completed' | 'cancelled' | 'errored',
		details: {
			promptVersion?: string;
			modelId?: ModelConfig;
			errorSource?: 'stream' | 'exception';
		} = {},
	): void {
		const modelId = modelConfigId(details.modelId);
		const props = {
			thread_id: run.threadId,
			run_id: run.runId,
			...(details.promptVersion ? { prompt_version: details.promptVersion } : {}),
			...(modelId ? { model_id: modelId } : {}),
			runtime: 'agents',
			user_id: run.userId,
		};
		this.telemetry.track('instance_ai_run_finished', {
			...props,
			status: status === 'errored' ? 'error' : status,
		});
		if (status !== 'errored') return;
		this.telemetry.track('Builder generation errored', {
			...props,
			error_source: details.errorSource,
		});
	}

	/** Sends "Builder asked for input" once for each new Assistant card. */
	private trackAskedForInput(
		userId: string,
		threadId: string,
		{
			toolCallId,
			toolName,
			suspendPayload,
		}: { toolCallId: string; toolName: string; suspendPayload?: unknown },
		askedRequestIds: Set<string>,
		approvalMode: InstanceAiApprovalMode | undefined,
	): void {
		const payload = readAssistantConfirmationPayload(suspendPayload);
		if (!payload || askedRequestIds.has(payload.requestId)) return;
		askedRequestIds.add(payload.requestId);
		trackBuilderAskedForInput(this.telemetry, {
			userId,
			threadId,
			inputThreadId: payload.requestId,
			// The tool call joins the card with the Auto decision of the same call.
			payload: { ...payload, toolCallId, toolName },
			runtime: 'agents',
			approvalMode,
		});
	}

	/** Binds the Agents runtime state of one turn for the shared turn setup. */
	private createTurnRuntime(
		turn: SystemAgentTurn<AssistantSandboxLease>,
		options: AssistantTurnOptions,
		trace: AssistantTurnTrace | undefined,
		setupRoute: AssistantWorkflowSetupRoute,
	): AssistantTurnRuntime {
		const lease = turn.workspace;
		const eventBus = new AssistantEventSink(
			turn,
			this.logger,
			trace ? (event) => trace.observeEvent(event) : undefined,
		);
		let earlierSetupItems: Promise<unknown[]> | undefined;
		const usageScope = toUsageScope(turn);
		return {
			memory: turn.memory,
			resourceId: turn.resourceId,
			temporaryWorkflowMarkers: createThreadTemporaryWorkflowMarkers(turn.memory, turn.thread.id),
			getProjectId: async () => turn.thread.projectId,
			eventBus,
			// The `<running-tasks>` block of the user's message. The title tells the Assistant which task it is.
			getRunningBackgroundTasks: async () =>
				(await turn.listRunningBackgroundJobs()).map(({ id, title, cloudBrowserState }) => ({
					role: title,
					taskId: id,
					cloudBrowserState,
				})),
			cancelBackgroundTask: async (taskId) => await this.cancelBackgroundTask(turn, taskId),
			// Keeps the trace open until the observer and reflector of the turn finish.
			...(trace?.context.onMemoryTaskEvent
				? { onMemoryTaskEvent: trace.context.onMemoryTaskEvent }
				: {}),
			checkpointStore: turn.checkpointStore,
			turnState: this.createTurnState(turn.thread.id, options),
			sessionGrants: turn.sessionGrants,
			onDomainAccessTracker: () => {},
			// The chat shows the tab of a changed artifact only while a browser shows the
			// turn. Storing it here also covers a closed browser tab.
			onArtifactChanged: async (artifact) => {
				try {
					await this.threadTabs.showArtifactTab(turn.memory, turn.thread.id, artifact);
				} catch (error) {
					this.logger.warn('Failed to show an Assistant artifact tab', {
						threadId: turn.thread.id,
						error: getErrorMessage(error),
					});
				}
				void this.usageService.recordArtifact(usageScope, artifact);
			},
			recordModelUsage: (usage) => {
				void this.usageService.recordTokens(usageScope, usage);
			},
			recordAutoApproval: (approval) => {
				void this.usageService.recordAutoApproval(usageScope, approval);
				this.eventService.emit('assistant-approval-decided', {
					...auditScopeOf(turn, options.runId),
					toolName: approval.toolName,
					approved: true,
					scope: 'once',
					decidedBy: approval.decidedBy,
				});
			},
			recordWorkflowCodeSnapshot: this.runDebug.workflowCodeRecorderForTurn({
				runId: options.runId,
				threadId: turn.thread.id,
			}),
			// A merge builds on the checklists of earlier turns, and an unchanged one is not sent again.
			readSetupItemsSnapshots: async () => {
				earlierSetupItems ??= this.turnEvents
					.readRecentHostEvents(
						ASSISTANT_AGENT_ID,
						turn.user,
						turn.thread.id,
						'setup-items',
						EARLIER_SETUP_ITEMS_TURN_LIMIT,
					)
					.catch((error: unknown) => {
						this.logger.warn('Failed to read the setup checklists of earlier turns', {
							threadId: turn.thread.id,
							error: getErrorMessage(error),
						});
						return [];
					});
				return eventBus.setupItemsSnapshots(await earlierSetupItems);
			},
			// The setup panel announces the checklist without suspending the turn.
			markWorkflowSetupHandled: async (workflowId) =>
				await setupRoute.markWorkflowSetupHandled(workflowId, options.runId),
			sandbox: {
				resolveConfig: async () =>
					lease?.config ?? {
						enabled: false,
						provider: this.settingsService.getSandboxStatus().provider,
					},
				getOrCreateWorkspace: async (context) =>
					lease ? await this.workspace.getWorkspace(lease, context) : undefined,
			},
			cloudBrowser: {
				isAvailable: async () => await this.isCloudBrowserAvailableForTurn(turn),
				startTask: async (input, { getCredentialFields }) => {
					// The admin or the feature flag can turn the browser off while the turn runs.
					if (!(await this.isCloudBrowserAvailableForTurn(turn))) {
						return { status: 'rejected', message: 'The browser is no longer available.' };
					}
					// A blocked task would refuse every site, so it does not start.
					if (this.cloudBrowserSiteApprovalPolicy() === 'blocked') {
						return { status: 'rejected', message: 'Browser access blocked by admin.' };
					}
					return await this.startCloudBrowserTask(turn, input, getCredentialFields);
				},
			},
		};
	}

	/**
	 * Runs a browser task of the Assistant as a background job of its browser sub-agent. The job
	 * can create only the credentials that the task lists, in the project of the thread.
	 */
	private async startCloudBrowserTask(
		turn: SystemAgentTurn<AssistantSandboxLease>,
		input: CloudBrowserTaskInput,
		getCredentialFields?: (type: string) => CredentialFields | Promise<CredentialFields>,
	): Promise<CloudBrowserTaskStartResult> {
		const credentials = input.credentialsToCreate ?? [];
		const credentialCheckResult = await this.checkCredentialsToCreate(
			turn,
			credentials,
			getCredentialFields,
		);
		if (credentialCheckResult.status === 'rejected') return credentialCheckResult;
		const { lines: credentialLines, allowedConfig } = credentialCheckResult;
		const context = [
			input.userRequest &&
				`The user's request, in their own words: ${scrubSecretsInText(input.userRequest)}`,
			input.context && `Context from the conversation: ${scrubSecretsInText(input.context)}`,
			input.startUrl && `Start URL: ${scrubSecretsInText(input.startUrl)}`,
			credentialLines.length > 0 && ['Credentials to create:', ...credentialLines].join('\n'),
		]
			.filter(Boolean)
			.join('\n');
		const receipt = await turn.startBackgroundJob({
			subAgentId: ASSISTANT_BROWSER_AGENT_ID,
			title: scrubSecretsInText(input.title),
			goal: scrubSecretsInText(input.goal),
			...(context ? { context } : {}),
			...(allowedConfig && { cloudBrowserAllowedCredentials: allowedConfig }),
		});
		if (receipt.status === 'limit-reached') {
			return {
				status: 'rejected',
				message:
					'Too many background tasks are running in this conversation. Wait for one to finish.',
			};
		}
		this.cloudBrowserTelemetry.trackTaskStarted(
			{ userId: turn.user.id, threadId: turn.thread.id },
			receipt.jobId,
		);
		return { status: 'started', taskId: receipt.jobId };
	}

	/**
	 * How the credential card names the project of the thread. The stored name of a personal
	 * project holds the email of its owner, so the user's own personal project gets a fixed name.
	 */
	private async projectLabelOf(turn: SystemAgentTurn<AssistantSandboxLease>) {
		const project = await this.projectRepository.findOneBy({ id: turn.thread.projectId });
		if (!project) return undefined;
		if (project.type === 'personal') {
			const own = await this.projectRepository.getPersonalProjectForUser(turn.user.id);
			if (own?.id === project.id) return 'your personal project';
		}
		return `the "${project.name}" project`;
	}

	/** Checks the credentials of a browser task before the job starts. */
	private async checkCredentialsToCreate(
		turn: SystemAgentTurn<AssistantSandboxLease>,
		credentials: CredentialToCreate[],
		getCredentialFields?: (type: string) => CredentialFields | Promise<CredentialFields>,
	): Promise<
		| { status: 'rejected'; message: string }
		| {
				status: 'accepted';
				lines: string[];
				allowedConfig?: SystemAgentCloudBrowserAllowedCredentials;
		  }
	> {
		if (credentials.length === 0) return { status: 'accepted', lines: [] };
		// The task would capture the secrets for nothing.
		if (this.cloudBrowserCredentialPolicy() === 'blocked') {
			return { status: 'rejected', message: 'Credential creation blocked by admin.' };
		}
		if (!getCredentialFields) {
			return {
				status: 'rejected',
				message: 'Creating credentials from the virtual browser is not available.',
			};
		}
		// The save checks this too, but only after the browser work and the user's approval.
		const projectId = turn.thread.projectId;
		if (!(await userHasScopes(turn.user, ['credential:create'], false, { projectId }))) {
			return {
				status: 'rejected',
				message: 'The user cannot create credentials in the project of this conversation.',
			};
		}
		const projectLabel = await this.projectLabelOf(turn);
		if (!projectLabel) {
			return { status: 'rejected', message: 'The project of this conversation does not exist.' };
		}
		const credentialLines: string[] = [];
		const allowedCredentials: AllowedCredential[] = [];
		for (const { type, name } of credentials) {
			// The credentials API refuses a longer name, but only at the save.
			if (name.length > MAX_CREDENTIAL_NAME_LENGTH) {
				return {
					status: 'rejected',
					message: `A credential name can have at most ${MAX_CREDENTIAL_NAME_LENGTH} characters. Use a shorter name.`,
				};
			}
			// The name goes to the browser agent as it is, and must match the call exactly.
			if (scrubSecretsInText(name) !== name) {
				return {
					status: 'rejected',
					message: 'A credential name contains what looks like a secret. Use a name without it.',
				};
			}
			const fields = await getCredentialFields(type);
			if (fields.length === 0) {
				return {
					status: 'rejected',
					message: `There is no credential type "${type}". Find the type with search_credential_types.`,
				};
			}
			// The browser can put a secret only into a field or an object, never into a list.
			if (fields.some((field) => field.type === 'fixedCollection')) {
				return {
					status: 'rejected',
					message: `The browser cannot create a credential of type "${type}", because it keeps values in a list. Use a type with one field for each secret, for example httpBearerAuth, httpHeaderAuth, httpQueryAuth or httpBasicAuth.`,
				};
			}
			// A captured secret can go only into a field that n8n hides.
			const isSecret = (field: CredentialFields[number]) =>
				field.password === true || field.redactJsonLeaves === true;
			const secretFields = fields.filter(isSecret).map((field) => field.name);
			if (secretFields.length === 0) {
				return {
					status: 'rejected',
					message: `The browser cannot create a credential of type "${type}", because it has no secret field. Use a type with a secret field, for example httpBearerAuth, httpHeaderAuth, httpQueryAuth or httpBasicAuth.`,
				};
			}
			allowedCredentials.push({ type, name, secretFields });
			credentialLines.push(`- Name: ${JSON.stringify(name)}, type: ${type}`, '  Fields:');
			// A notice field shows text in the form and holds no value.
			for (const field of fields.filter(({ type: fieldType }) => fieldType !== 'notice')) {
				const traits = [
					field.displayName,
					field.type,
					...(field.required ? ['required'] : []),
					...(isSecret(field) ? ['secret'] : []),
				];
				const description = field.description?.replace(/\s+/g, ' ').trim();
				credentialLines.push(
					`  - ${field.name} (${traits.join(', ')})${description ? `: ${description}` : ''}`,
				);
			}
		}
		return {
			status: 'accepted',
			lines: credentialLines,
			allowedConfig: { projectId, projectLabel, credentials: allowedCredentials },
		};
	}

	/** The turn overrides supply the prompt version and the observer threshold. The client request supplies only the Browser Use report. */
	private createTurnState(threadId: string, options: AssistantTurnOptions): AssistantTurnState {
		const overrides = this.turnOverrides;
		return {
			getPromptVersion: () => overrides.getPromptVersion(threadId),
			setPromptConfiguration: () => {},
			setSetupPanelEnabled: () => {},
			getBrowserUseAvailable: () => options.request.browserUseAvailable,
			getObserverThresholdTokens: () => overrides.getObserverThresholdTokens(threadId),
		};
	}

	/**
	 * Binds the resource that the thread starts on, like the editor binds a thread
	 * on the current runtime before its first message. The tools then work on that
	 * resource, and its page finds the thread by the binding.
	 */
	private async bindThreadSubject(
		turn: SystemAgentStartTurn<AssistantSandboxLease>,
		subject: InstanceAiThreadSubject | undefined,
	): Promise<void> {
		// The tools act only in the project of the thread.
		if (subject?.projectId !== turn.thread.projectId) return;
		await this.updateThreadMetadata(turn, (metadata) => withThreadSubject(metadata, subject));
	}

	/** Applies `update` to the thread metadata. `update` returns `undefined` to change nothing. */
	private async updateThreadMetadata(
		turn: SystemAgentStartTurn<AssistantSandboxLease>,
		update: (metadata: Record<string, unknown>) => Record<string, unknown> | undefined,
	): Promise<void> {
		// A patch replaces the metadata, so binding a saved agent drops its pending marker.
		// `saveThread` merges, and a leftover marker makes a later build adopt this agent.
		const patched = await patchThread(turn.memory, {
			threadId: turn.thread.id,
			update: ({ metadata }) => {
				const next = update(metadata ?? {});
				return next ? { metadata: next } : null;
			},
		});
		if (patched) return;
		// The first turn saves its messages after this, so the thread row can be missing here.
		const metadata = update({});
		if (!metadata) return;
		await turn.memory.saveThread({ id: turn.thread.id, resourceId: turn.resourceId, metadata });
	}

	/** Records each attached agent as the turn opens on it. The builder never sees a
	 *  turn that only asks about the agent, so nothing else records this state. */
	private async snapshotAttachedAgents(
		environment: AssistantTurnEnvironment,
		attachments: InstanceAiResourceAttachment[],
	): Promise<void> {
		const context = environment.orchestrationContext;
		const delegate = context.domainContext?.builderDelegate;
		if (!delegate) return;
		for (const attachment of attachments) {
			if (attachment.type !== 'agent') continue;
			const target = { agentId: attachment.id, projectId: attachment.projectId };
			await snapshotAgent(context, delegate, target, 'attached');
		}
	}

	private hostMetadataOf(
		options: AssistantTurnOptions,
		promptVersion: string | undefined,
		trace: AssistantTurnTrace | undefined,
	): JSONObject {
		return {
			[ASSISTANT_TURN_METADATA_KEY]: serializeAssistantTurnOptions(options),
			promptVersion: promptVersion ?? null,
			...trace?.hostMetadata(),
		};
	}

	/**
	 * The error that the turn shows and reports. A masked stream failure becomes
	 * the credit error when the balance is used up, because a credit stop at the
	 * model call can arrive in that form. The reporter then keeps it out of Sentry.
	 */
	private async resolveShownError(user: User, error: unknown): Promise<unknown> {
		if (!isMaskedStreamFailure(error)) return error;
		try {
			await this.turnEnvironment.assertAssistantCreditsAvailable(user);
			return error;
		} catch (creditsError) {
			return creditsError;
		}
	}

	/**
	 * Reports a failed turn like the current runtime. The reporter keeps credit
	 * and stream transport errors out of Sentry.
	 */
	private reportTurnError(
		error: unknown,
		component: 'instance-ai-stream' | 'instance-ai-run',
		turn: SystemAgentTurn<AssistantSandboxLease>,
		options: AssistantTurnOptions,
		trace: AssistantTurnTrace | undefined,
	): void {
		const { runId, messageGroupId } = options;
		// A failed report must not replace the turn error or skip the cleanup of the turn.
		try {
			this.errorReporter.report(error ?? new Error('Assistant turn errored'), {
				component,
				...(component === 'instance-ai-stream' ? { providerStream: true } : {}),
				threadId: turn.thread.id,
				runId,
				projectId: turn.thread.projectId,
				userId: turn.user.id,
				agentId: orchestratorAgentId(runId),
				messageGroupId,
				...(trace ? { tracing: trace.context } : {}),
			});
		} catch (reportError) {
			this.logger.warn('Failed to report the Assistant turn error', {
				threadId: turn.thread.id,
				runId,
				error: reportError,
			});
		}
	}

	/**
	 * Archives the workflows that the thread still marks as temporary: failed
	 * attempts and scratch workflows that no build promoted. Best effort.
	 */
	private async archiveTemporaryWorkflows(
		workflowService: Pick<InstanceAiWorkflowService, 'archiveIfAiTemporary'>,
		markers: TemporaryWorkflowMarkers | undefined,
		threadId: string,
	): Promise<string[]> {
		if (!markers) return [];
		let workflowIds: string[] = [];
		try {
			workflowIds = await markers.list();
		} catch (error) {
			this.logger.warn('Failed to read the temporary workflows of an Assistant thread', {
				threadId,
				error: getErrorMessage(error),
			});
		}
		const archived: string[] = [];
		for (const workflowId of workflowIds) {
			try {
				if (await workflowService.archiveIfAiTemporary(workflowId)) {
					archived.push(workflowId);
					continue;
				}
				// A marked workflow that is not archived was deleted or is out of reach.
				// Thread metadata has no foreign key to drop it, so drop the marker here.
				await markers.unmark(workflowId);
			} catch (error) {
				this.logger.warn('Failed to archive a temporary Assistant workflow', {
					threadId,
					workflowId,
					error: getErrorMessage(error),
				});
			}
		}
		return archived;
	}

	/** Tells the chat which workflows the turn end archived, so it can mark their artifacts. */
	private emitArchivedWorkflows(
		turn: SystemAgentTurn<AssistantSandboxLease>,
		threadId: string,
		workflowIds: string[],
	): void {
		if (workflowIds.length === 0) return;
		try {
			turn.emitHostEvent(ASSISTANT_WORKFLOWS_ARCHIVED_EVENT, { workflowIds }, { key: 'turn' });
		} catch (error) {
			this.logger.warn('Failed to send the archived Assistant workflows to the chat', {
				threadId,
				error: getErrorMessage(error),
			});
		}
	}

	/** Claims the turn's model usage against the Assistant credits. Best effort. */
	private async claimTurnUsage(
		user: User,
		threadId: string,
		runId: string,
		outcome: SystemAgentTurnOutcome,
		usage: { model: string; usage: TokenUsage } | undefined,
	): Promise<void> {
		if (!usage) return;
		try {
			await this.creditService.claimRunUsage(
				user,
				threadId,
				outcome.executionId ?? `${runId}:${nanoid()}`,
				tokenUsageToBuilderUsageItems(usage.model, usage.usage),
				outcome.status,
			);
		} catch (error) {
			this.logger.warn('Failed to claim Assistant turn usage', {
				threadId,
				runId,
				error: getErrorMessage(error),
			});
		}
	}

	/**
	 * Claims a side call of the run, such as the title call, against the
	 * Assistant credits. Best effort.
	 */
	private async claimSideCallUsage(
		user: User,
		threadId: string,
		runId: string,
		report: SideCallUsageReport,
		taskId?: string,
	): Promise<void> {
		await this.creditService.claimSideCallUsage(
			user,
			threadId,
			`${runId}:${report.task}:${report.reportId}`,
			report,
			'chat',
			taskId,
		);
	}
}

/** The user, thread and working project that the usage records of a turn name. */
function toUsageScope(turn: SystemAgentTurn<AssistantSandboxLease>): AssistantUsageScope {
	return toThreadUsageScope(turn.user, turn.thread);
}

function toThreadUsageScope(
	user: Pick<User, 'id'>,
	thread: Pick<SystemAgentThread, 'id' | 'projectId'>,
): AssistantUsageScope {
	return { userId: user.id, threadId: thread.id, projectId: thread.projectId };
}

/**
 * What the user did to start the turn: a start sends a message, and a resume
 * answers a card. A message that the user types while a card waits cancels the
 * card, and counts as a message.
 */
function userActionOf(turn: SystemAgentTurn<AssistantSandboxLease>): AssistantUserAction | null {
	if (turn.type === 'start' || isCancellation(turn.resumeData)) return { type: 'message-sent' };
	const card = turn.openSuspensions.find(({ toolCallId }) => toolCallId === turn.toolCallId);
	const { resumeData } = turn;
	if (!card || !isRecord(resumeData) || typeof resumeData.approved !== 'boolean') return null;
	return {
		type: 'card-answered',
		data: { toolName: card.toolName, approved: resumeData.approved },
	};
}

/** The user, thread, run and working project that the audit events of a turn name. */
function auditScopeOf(turn: SystemAgentTurn<AssistantSandboxLease>, runId: string) {
	return {
		user: toUserLike(turn.user),
		threadId: turn.thread.id,
		runId,
		projectId: turn.thread.projectId,
	};
}

/** Side calls that the memory options of the agent factory already record and claim. */
const MEMORY_OPTION_CLAIMED_TASKS: ReadonlySet<SideCallUsageReport['task']> = new Set([
	'observer',
	'reflector',
]);

/**
 * The text and code that the chat shows for a turn error. A refused file stays
 * in the thread history, because the runtime saves the turn input first.
 */
function toFormattedTurnError(shown: unknown): FormattedTurnError {
	const code = getUserFacingErrorCode(shown);
	const message = getUserFacingErrorMessage(
		shown,
		undefined,
		isAttachmentRejectedByProviderError(shown) ? { attachmentRemoved: false } : {},
	);
	return { message, ...(code ? { code } : {}) };
}

function modelLabel(modelId: ModelConfig): string {
	return modelConfigId(modelId) ?? 'unknown';
}
