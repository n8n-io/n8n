import type { ToolContext } from '@n8n/agents';
import { N8N_CHAT_INTEGRATION_TYPE } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { UserRepository } from '@n8n/db';
import { OnLifecycleEvent, OnPubSubEvent, type WorkflowExecuteAfterContext } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import type { RelatedAgentRun } from 'n8n-workflow';
import { isTerminalExecutionStatus } from 'n8n-workflow';

import { Publisher } from '@n8n/backend-services';
import { collectResultData } from '@/workflows/callable/callable-workflow-result';

import { AgentClusterService } from './agent-cluster.service';
import { AgentTurnAlreadyRunningError } from './agent-turn-already-running.error';
import { AgentExecutionUpdateBroadcaster } from './agent-execution-update-broadcaster';
import { AgentExecutionOrchestratorService } from './agent-execution-orchestrator.service';
import { AgentRepository } from './repositories/agent.repository';
import {
	isTaskRunMemoryResourceId,
	productionChatMemoryResourceId,
} from './utils/agent-memory-scope';
import { AgentTestRunService } from './agent-test-run.service';
import {
	AgentBackgroundJobService,
	serializeWorkflowJobResult,
	settlementStatusForExecution,
} from './background/agent-background-job.service';
import { ChatIntegrationService } from './integrations/chat-integration.service';
import { readIntegrationMessageContext } from './integrations/integration-message-context';
import { IntegrationMessageContextService } from './integrations/integration-message-context.service';
import { N8NCheckpointStorage } from './integrations/n8n-checkpoint-storage';
import { AgentRemoteTurnService } from './queue/agent-remote-turn.service';
import { AgentTurnPlacement } from './queue/agent-turn-placement.service';
import { AgentMessageQueueRepository } from './repositories/agent-message-queue.repository';

/**
 * Wakes the agent tool call a finished sub-execution belongs to, from the
 * `parentAgentRun` marker the workflow tool stamped on it. Hooks the lifecycle
 * event rather than the individual resume paths so every way out of `waiting` is
 * covered — timer, webhook, form, auto-resume, crash recovery.
 */
@Service()
export class AgentWorkflowToolResumeService {
	constructor(
		private readonly logger: Logger,
		private readonly userRepository: UserRepository,
		private readonly agentTestRunService: AgentTestRunService,
		private readonly chatIntegrationService: ChatIntegrationService,
		private readonly messageContextService: IntegrationMessageContextService,
		private readonly executionUpdateBroadcaster: AgentExecutionUpdateBroadcaster,
		private readonly checkpointStorage: N8NCheckpointStorage,
		private readonly instanceSettings: InstanceSettings,
		private readonly publisher: Publisher,
		private readonly backgroundJobService: AgentBackgroundJobService,
		private readonly agentExecutionOrchestratorService: AgentExecutionOrchestratorService,
		private readonly agentRepository: AgentRepository,
		private readonly cluster: AgentClusterService,
		private readonly placement: AgentTurnPlacement,
		private readonly remoteTurns: AgentRemoteTurnService,
		private readonly messageQueueRepository: AgentMessageQueueRepository,
	) {
		this.logger = this.logger.scoped('agents');
		this.remoteTurns.handle('workflow-tool-resume', {
			mode: 'detached',
			run: async ({ agentRun, status }) => await this.resumeSafely(agentRun, status),
		});
	}

	@OnLifecycleEvent('workflowExecuteAfter')
	async handleWorkflowExecuteAfter(ctx: WorkflowExecuteAfterContext): Promise<void> {
		const agentRun = ctx.runData.data.parentAgentRun;
		if (!agentRun) return; // Not a sub-execution started by an agent workflow tool.
		// In queue mode the process that enqueued the run gets this hook too. Only
		// the process that ran it settles and resumes, so the resume runs once.
		if (!ctx.executedInThisProcess) return;
		// Parked at a Wait node, so the workflow has not finished.
		if (ctx.runData.status === 'waiting') return;

		// A backgrounded execution has a job row instead of a suspended checkpoint;
		// settling it is a plain DB write, so it happens right here — also on
		// workers, without the pubsub hop the resume below needs. Deliberately
		// not gated on the feature flag: it is a no-op without a row, and rows
		// created while the flag was on must settle even after it is turned off.
		await this.settleBackgroundJob(ctx);

		// Every sub-execution carries the marker, but only one that actually parked left
		// a suspended checkpoint. Without this an ordinary tool call drives a resume
		// that can only fail, after posting a status message into the user's chat.
		const checkpoint = await this.checkpointStorage.getStatus(agentRun.runId, agentRun.agentId);
		if (checkpoint.status !== 'active' || checkpoint.checkpoint?.status !== 'suspended') return;

		// In agent queue mode, an agent worker runs the resume. The process that
		// sent it runs it when no worker takes it in time.
		const runHere = async () => await this.resumeSafely(agentRun, ctx.runData.status);
		if (await this.sendToWorker(agentRun, ctx.runData.status, runHere)) return;

		// In queue mode this runs on a worker, which holds no chat connections.
		if (this.instanceSettings.isWorker) {
			await this.publisher.publishCommand({
				command: 'resume-agent-workflow-tool',
				payload: { agentRun, status: ctx.runData.status },
			});
			return;
		}

		await this.resumeSafely(agentRun, ctx.runData.status);
	}

	@OnPubSubEvent('resume-agent-workflow-tool', { instanceType: 'main' })
	async handleResumeRelay({
		agentRun,
		status,
	}: {
		agentRun: RelatedAgentRun;
		status: string;
	}): Promise<void> {
		if (this.placement.dispatchEnabled && this.canRunOnWorker(agentRun)) {
			// Every main gets this command. Only the leader sends the job, so the
			// resume runs once.
			if (!this.cluster.isLeader) return;
			const runHere = async () => await this.resumeSafely(agentRun, status);
			if (await this.sendToWorker(agentRun, status, runHere)) return;
		}
		await this.resumeSafely(agentRun, status);
	}

	/** Returns `true` when an agent worker runs the resume, or this process runs it later. */
	private async sendToWorker(
		agentRun: RelatedAgentRun,
		status: string,
		runHere: () => Promise<void>,
	): Promise<boolean> {
		if (!this.placement.sendsJobs || !this.canRunOnWorker(agentRun)) return false;
		try {
			return await this.remoteTurns.detached(
				{ kind: 'workflow-tool-resume', agentRun, status },
				runHere,
			);
		} catch (error) {
			this.logger.warn('Failed to send an agent workflow tool resume to a worker', {
				agentId: agentRun.agentId,
				runId: agentRun.runId,
				error,
			});
			return false;
		}
	}

	/** Chat platforms that need a live ingress connection stay on mains. */
	private canRunOnWorker(agentRun: RelatedAgentRun): boolean {
		if (agentRun.publishedN8nChat === true) return true;
		if (agentRun.integrationType === N8N_CHAT_INTEGRATION_TYPE) return true;
		if (!agentRun.integrationType) return false;
		return this.placement.isWorkerKind('integration', agentRun.integrationType);
	}

	/**
	 * Settle the background job tracking this execution, carrying a bounded
	 * serialization of the result — the run data is in memory here, so the job
	 * row gets its answer without a later read of the executions table.
	 * The service keeps the last node's output for normal results. It also
	 * keeps earlier outputs for stop reports. A no-op when the execution was
	 * not backgrounded. Never throws into the execution's lifecycle.
	 */
	private async settleBackgroundJob(ctx: WorkflowExecuteAfterContext): Promise<void> {
		const { status, data } = ctx.runData;
		if (!isTerminalExecutionStatus(status)) return;
		// A success callback for a run that has not actually finished must not
		// seal the job with partial output; reconciliation settles it later.
		// oxlint-disable-next-line typescript/no-deprecated
		if (status === 'success' && !ctx.runData.finished) return;

		try {
			const settlementStatus = settlementStatusForExecution(status);
			const runData = data.resultData?.runData;
			await this.backgroundJobService.settleWorkflowJobByExecutionId(
				ctx.executionId,
				{
					status: settlementStatus,
					result:
						settlementStatus === 'completed' && runData
							? serializeWorkflowJobResult(collectResultData(runData, false))
							: null,
					error: data.resultData?.error?.message ?? null,
				},
				runData,
				ctx.workflow.connections,
				...(data.binaryDataAccess?.length ? [data.binaryDataAccess] : []),
			);
		} catch (error) {
			this.logger.error('Failed to settle workflow background job', {
				executionId: ctx.executionId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/** Never let a failed agent resume disturb the execution that triggered it. */
	private async resumeSafely(agentRun: RelatedAgentRun, status: string): Promise<void> {
		try {
			await this.resume(agentRun, status);
			await this.backgroundJobService.consumeSettledApprovals(agentRun.runId, agentRun.agentId);
		} catch (error) {
			if (error instanceof AgentTurnAlreadyRunningError) return;
			this.logger.error('Failed to resume agent run after sub-workflow completed', {
				agentId: agentRun.agentId,
				runId: agentRun.runId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	async resumeIfSuspended(agentRun: RelatedAgentRun, status: string): Promise<void> {
		const checkpoint = await this.checkpointStorage.getStatus(agentRun.runId, agentRun.agentId);
		if (checkpoint.status !== 'active' || checkpoint.checkpoint.status !== 'suspended') return;
		await this.resumeSafely(agentRun, status);
	}

	/** The tool handler re-reads the execution, so this payload only says why it woke. */
	async resume(agentRun: RelatedAgentRun, status: string): Promise<void> {
		if (
			typeof agentRun.workflowCaller?.executionId === 'string' &&
			typeof agentRun.workflowCaller.workflowId === 'string'
		) {
			const { WaitTracker } = await import('@/wait-tracker.js');
			const { Container } = await import('@n8n/di');
			// The leader sweep also covers completion before the parent parks and lost relays.
			await Container.get(WaitTracker).resumeParentsOfFinishedSubExecutions();
			return;
		}
		const resumeData = { type: 'workflow_finished', value: status };
		if (agentRun.integrationType === 'task') {
			await this.resumeTask(agentRun, resumeData);
			return;
		}
		if (agentRun.publishedN8nChat === true) {
			await this.resumeInProductionChat(agentRun, resumeData);
			return;
		}

		if (agentRun.integrationType === N8N_CHAT_INTEGRATION_TYPE) {
			await this.resumeInPreviewChat(agentRun, resumeData);
			return;
		}

		if (!agentRun.integrationType) {
			this.logger.debug('Skipping agent resume for a run with no chat surface', {
				agentId: agentRun.agentId,
				runId: agentRun.runId,
			});
			return;
		}

		const checkpoint = await this.checkpointStorage.getStatus(agentRun.runId, agentRun.agentId);
		if (checkpoint.status !== 'active' || checkpoint.checkpoint.status !== 'suspended') return;
		const persistence = checkpoint.checkpoint.persistence;
		if (!persistence) return;
		const route = await this.getIntegrationResumeRoute(
			agentRun,
			agentRun.integrationType,
			persistence,
		);
		if (!route) return;
		const { integrationType, credentialId, messageContext, allowLegacyThreadId } = route;
		const lease = await this.leaseBridge(agentRun, integrationType, credentialId);
		if (!lease) {
			// The checkpoint stays suspended and the suspension card stays clickable,
			// so the run is recoverable once the integration reconnects.
			this.logger.warn('No live chat bridge to resume the agent run into', {
				agentId: agentRun.agentId,
				integrationType,
				credentialId,
				runId: agentRun.runId,
			});
			return;
		}

		try {
			await lease.bridge.resumeInAgentThread(
				agentRun.threadId,
				agentRun.runId,
				agentRun.toolCallId,
				resumeData,
				{ messageContext, allowLegacyThreadId },
			);
		} finally {
			lease.release();
		}
	}

	/** A worker has no ingress connection, so it builds a send-only one. */
	private async leaseBridge(
		agentRun: RelatedAgentRun,
		integrationType: string,
		credentialId: string | undefined,
	) {
		if (!this.cluster.isWorker) {
			const bridge = this.chatIntegrationService.getBridge(
				agentRun.agentId,
				integrationType,
				credentialId,
			);
			return bridge ? { bridge, release: () => {} } : undefined;
		}
		if (!credentialId) return undefined;
		const connection = await this.messageQueueRepository.findPublishedConnection(
			agentRun.agentId,
			agentRun.projectId,
			integrationType,
			credentialId,
		);
		if (!connection) return undefined;
		return await this.chatIntegrationService.acquireSendOnlyBridge(
			agentRun.agentId,
			agentRun.projectId,
			connection,
		);
	}

	private async resumeTask(agentRun: RelatedAgentRun, resumeData: unknown): Promise<void> {
		const checkpoint = await this.checkpointStorage.getStatus(agentRun.runId, agentRun.agentId);
		if (checkpoint.status !== 'active' || checkpoint.checkpoint.status !== 'suspended') return;
		const memory = checkpoint.checkpoint.persistence;
		if (
			!memory ||
			memory.threadId !== agentRun.threadId ||
			!isTaskRunMemoryResourceId(memory.resourceId) ||
			typeof agentRun.published !== 'boolean'
		)
			return;
		const user = agentRun.userId
			? await this.userRepository.findOneBy({ id: agentRun.userId })
			: undefined;
		if (!agentRun.published && !user) return;
		const stream = this.agentExecutionOrchestratorService.resumeForChat({
			agentId: agentRun.agentId,
			projectId: agentRun.projectId,
			runId: agentRun.runId,
			toolCallId: agentRun.toolCallId,
			resumeData,
			...(user ? { user } : {}),
			usePublishedVersion: agentRun.published,
			integrationType: 'task',
			source: 'task',
			expectedMemory: { threadId: memory.threadId, resourceId: memory.resourceId },
			allowBackgroundTasks: false,
		});
		// Task results stay in the existing session. There is no conversational requester.
		for await (const chunk of stream) {
			void chunk;
		}
	}

	private async resumeInProductionChat(
		agentRun: RelatedAgentRun,
		resumeData: unknown,
	): Promise<void> {
		const user = agentRun.userId
			? await this.userRepository.findOneBy({ id: agentRun.userId })
			: null;
		if (
			!user ||
			!(await this.agentRepository.isN8nChatPublished(agentRun.agentId, agentRun.projectId))
		)
			return;
		let executionId: string | undefined;
		const stream = this.agentExecutionOrchestratorService.resumeForChat({
			agentId: agentRun.agentId,
			projectId: agentRun.projectId,
			runId: agentRun.runId,
			toolCallId: agentRun.toolCallId,
			resumeData,
			user,
			usePublishedVersion: true,
			integrationType: N8N_CHAT_INTEGRATION_TYPE,
			chatSurface: 'n8n-chat',
			expectedMemory: {
				threadId: agentRun.threadId,
				resourceId: productionChatMemoryResourceId(user.id),
			},
			onExecutionRecorded: (id) => {
				executionId = id;
			},
		});
		for await (const _chunk of stream) {
			// Persist the streamed turn before notifying the user's session.
		}
		if (executionId)
			this.executionUpdateBroadcaster.notify({
				projectId: agentRun.projectId,
				agentId: agentRun.agentId,
				threadId: agentRun.threadId,
				executionId,
			});
	}

	/**
	 * The preview's SSE stream closed when the run suspended, so there is nothing to
	 * stream into: draining headlessly is what records the turn, and the push then
	 * tells an open chat to re-read it.
	 */
	private async resumeInPreviewChat(agentRun: RelatedAgentRun, resumeData: unknown): Promise<void> {
		// The draft version gates node and workflow tools by the user's access, so
		// without the user those tools drop and the pending tool call fails to resume.
		const user = agentRun.userId
			? await this.userRepository.findByIdWithRole(agentRun.userId)
			: null;
		if (!user) {
			this.logger.warn('Cannot resume preview chat run without its user', {
				agentId: agentRun.agentId,
				runId: agentRun.runId,
				userId: agentRun.userId,
			});
			return;
		}

		const result = await this.agentTestRunService.resumeDraftRun({
			agentId: agentRun.agentId,
			projectId: agentRun.projectId,
			sessionId: agentRun.threadId,
			runId: agentRun.runId,
			toolCallId: agentRun.toolCallId,
			resumeData,
			user,
			chatSurface: agentRun.previewChat ? 'preview' : undefined,
			automaticPreviewContinuation: true,
			response: '',
		});

		// `suspended` is chained HITL — recorded either way; anything else never ran.
		if (result.status !== 'completed' && result.status !== 'suspended') {
			this.logger.warn('Preview chat run could not be resumed', {
				agentId: agentRun.agentId,
				runId: agentRun.runId,
				status: result.status,
			});
			return;
		}

		this.executionUpdateBroadcaster.notify({
			projectId: agentRun.projectId,
			agentId: agentRun.agentId,
			threadId: agentRun.threadId,
			executionId: result.executionId ?? '',
		});
	}

	private async getIntegrationResumeRoute(
		agentRun: RelatedAgentRun,
		integrationType: string,
		persistence: NonNullable<ToolContext['persistence']>,
	) {
		let messageContext = readIntegrationMessageContext(persistence);
		const allowLegacyThreadId = messageContext === undefined;
		if (messageContext === undefined) {
			messageContext = await this.loadLegacyMessageContext(persistence.threadId, agentRun.runId);
		}
		const [platform, credentialId] = messageContext?.integrationConnectionId.split(':') ?? [];
		if (allowLegacyThreadId) {
			if (messageContext?.platform === integrationType && platform === integrationType) {
				return { integrationType, credentialId, messageContext, allowLegacyThreadId };
			}
			return {
				integrationType,
				credentialId: undefined,
				messageContext: null,
				allowLegacyThreadId,
			};
		}
		if (!messageContext || messageContext.platform !== platform || !credentialId) {
			this.logger.warn('Agent resume has no integration reply context', {
				agentId: agentRun.agentId,
				runId: agentRun.runId,
			});
			return undefined;
		}
		return {
			integrationType: messageContext.platform,
			credentialId,
			messageContext,
			allowLegacyThreadId,
		};
	}

	private async loadLegacyMessageContext(threadId: string, runId: string) {
		try {
			return await this.messageContextService.getLatest(threadId);
		} catch (error) {
			this.logger.warn('Could not read the thread message context for an agent resume', {
				runId,
				error: error instanceof Error ? error.message : String(error),
			});
			return null;
		}
	}
}
