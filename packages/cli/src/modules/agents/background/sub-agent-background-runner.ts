import { createChildSubAgentTaskPath } from '@n8n/agents';
import type { AgentPlanTaskRef, SubAgentSource, SubAgentTaskDifficulty } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { UserError } from '@n8n/errors';
import { v4 as uuid } from 'uuid';

import {
	AgentBackgroundJobService,
	EXPIRED_BACKGROUND_CHECKPOINT_ERROR,
	SUB_AGENT_BACKGROUND_TIMEOUT_MS,
	type BackgroundJobReceipt,
} from './agent-background-job.service';
import {
	couldNotResumeMessage,
	expiredMessage,
	noLongerAvailableMessage,
} from './background-job-open-suspension';
import type {
	AgentBackgroundJobSettlement,
	ExpectedBackgroundJobState,
} from '../repositories/agent-background-job.repository';
import { AgentBackgroundJobRepository } from '../repositories/agent-background-job.repository';
import { AgentChatAttachmentService } from '../agent-chat-attachment.service';
import { AgentWorkspaceService } from '../agent-workspace.service';
import type { AgentBackgroundJob } from '../entities/agent-background-job.entity';
import type { IntegrationMessageContext } from '../integrations/integration-tool-types';
import { formatSubAgentToolOutput } from '../sub-agents/format-sub-agent-tool-output';
import {
	SubAgentRunner,
	type SubAgentRunContext,
	type SubAgentRunResult,
} from '../sub-agents/sub-agent-runner';

export type BackgroundSubAgentRunContext = Pick<
	SubAgentRunContext,
	| 'credentialProvider'
	| 'runType'
	| 'workflowToolExecutionMode'
	| 'user'
	| 'attributionUserId'
	| 'publishedById'
	| 'instrumentation'
	| 'parentWorkspaceHandle'
	| 'rootSessionCapUsd'
	| 'approvalArgumentsRedacted'
	| 'evaluationTurn'
>;

export interface BackgroundSpawnRequest {
	sourceExecutionId?: string;
	planTask?: AgentPlanTaskRef;
	validatePlanTask?: boolean;
	inheritedPlanTask?: boolean;
	subAgentId: string;
	source: SubAgentSource;
	taskName: string;
	goal: string;
	context?: string;
	expectedOutput?: string;
	/** Files of the parent that the child can read. The runner grants them before the child runs. */
	fileIds?: string[];
	/** Self-delegation only: model tier override applied by the runner. */
	difficulty?: SubAgentTaskDifficulty;
	parentThreadId: string;
	/** Execution of the parent turn that dispatches the job. Links the child execution to it. */
	parentExecutionId?: string;
	parentResourceId: string;
	parentSandboxPrincipalHash: string;
	parentMessageContext?: IntegrationMessageContext | null;
}

/** The receipt of a sub-agent job. A job that started also names the thread that its run uses. */
export type SubAgentJobReceipt =
	| (Extract<BackgroundJobReceipt, { status: 'started' }> & { childThreadId: string })
	| Exclude<BackgroundJobReceipt, { status: 'started' }>;

/**
 * Dispatches a configured sub-agent as a detached run: the job row and the
 * child thread id are minted before the run starts, the returned receipt is
 * the model's only handle, and the run itself is not awaited — it settles the
 * job row whenever it finishes, long after the parent's turn ended.
 */
@Service()
export class SubAgentBackgroundRunner {
	/** Disambiguates task paths of same-named jobs; cosmetic, per process. */
	private dispatchCounter = 0;

	constructor(
		private readonly runner: SubAgentRunner,
		private readonly jobService: AgentBackgroundJobService,
		private readonly logger: Logger,
		private readonly jobRepository: AgentBackgroundJobRepository,
		private readonly workspaceService: AgentWorkspaceService,
		private readonly attachmentService: AgentChatAttachmentService,
	) {
		this.logger = this.logger.scoped('agents');
	}

	/** Starts the job. A job that started names the thread that its run uses. */
	async spawn(
		request: BackgroundSpawnRequest,
		context: {
			projectId: string;
			parentAgentId: string;
		} & BackgroundSubAgentRunContext,
	): Promise<SubAgentJobReceipt> {
		// Throws on an unusable task name — before the job row exists, so a bad
		// name cannot leave a phantom `running` row holding a thread slot.
		const taskPath = createChildSubAgentTaskPath(request.taskName, this.dispatchCounter++);
		// The run grants the files later. Check them here so that a bad fileId fails the tool call.
		for (const fileId of request.fileIds ?? []) {
			const file = await this.attachmentService.getReadable(fileId, {
				projectId: context.projectId,
				threadId: request.parentThreadId,
			});
			if (!file) throw new UserError(`File "${fileId}" not found in this conversation`);
		}

		const jobId = uuid();
		const childThreadId = uuid();

		const receipt = await this.jobService.registerSubAgentJob({
			id: jobId,
			parentAgentId: context.parentAgentId,
			parentThreadId: request.parentThreadId,
			sourceExecutionId: request.sourceExecutionId,
			planTask: request.planTask,
			validatePlanTask: request.validatePlanTask,
			inheritedPlanTask: request.inheritedPlanTask,
			parentResourceId: request.parentResourceId,
			parentPrincipalHash: request.parentSandboxPrincipalHash,
			title: request.taskName,
			subAgentId: request.subAgentId,
			childThreadId,
		});

		if (receipt.status !== 'started') return receipt;

		// The job runs on its own abort scope: the parent's signal dies with the
		// chat connection, and the parent's live telemetry does not outlive its
		// turn — neither is forwarded.
		const abortController = new AbortController();
		const expected: ExpectedBackgroundJobState = { status: 'running' };
		this.jobService.registerAbortController(jobId, abortController, expected);
		void this.dispatch(jobId, abortController, expected, async () => {
			const job = await this.jobRepository.findById(jobId, {});
			if (job?.status !== 'running') {
				abortController.abort();
				abortController.signal.throwIfAborted();
			}
			expected.timeoutAt = job?.timeoutAt;

			return await this.runner.run(
				{
					goal: request.goal,
					source: request.source,
					...(request.context !== undefined ? { context: request.context } : {}),
					...(request.expectedOutput !== undefined
						? { expectedOutput: request.expectedOutput }
						: {}),
					...(request.fileIds !== undefined ? { fileIds: request.fileIds } : {}),
					parentThreadId: request.parentThreadId,
					...(request.parentExecutionId !== undefined
						? { parentExecutionId: request.parentExecutionId }
						: {}),
					parentResourceId: request.parentResourceId,
					parentSandboxPrincipalHash: request.parentSandboxPrincipalHash,
					childThreadId,
					taskPath,
				},
				{
					projectId: context.projectId,
					parentAgentId: context.parentAgentId,
					credentialProvider: context.credentialProvider,
					runType: context.runType,
					workflowToolExecutionMode: context.workflowToolExecutionMode,
					user: context.user,
					...(context.attributionUserId !== undefined
						? { attributionUserId: context.attributionUserId }
						: {}),
					...(context.publishedById !== undefined ? { publishedById: context.publishedById } : {}),
					instrumentation: context.instrumentation,
					...(context.evaluationTurn ? { evaluationTurn: true } : {}),
					abortSignal: abortController.signal,
					backgroundJobId: jobId,
					planTask: request.planTask,
					shouldPause: async () => await this.jobService.shouldPause(jobId),
					parentMessageContext: request.parentMessageContext,
					// The parent thread is the root session: the child debits it, not
					// its own thread id, and its descendants keep the same bucket.
					rootSessionId: request.parentThreadId,
					rootSessionCapUsd: context.rootSessionCapUsd,
					budgetForwarded: true,
					...(request.difficulty !== undefined
						? { selfDelegationDifficulty: request.difficulty }
						: {}),
					...(context.parentWorkspaceHandle !== undefined
						? { parentWorkspaceHandle: context.parentWorkspaceHandle }
						: {}),
					...(context.approvalArgumentsRedacted === true
						? { approvalArgumentsRedacted: true }
						: {}),
				},
			);
		}).catch((error: unknown) => {
			this.logger.error('Failed to settle background sub-agent job', { jobId, error });
		});

		return { ...receipt, childThreadId };
	}

	/** Runs the job on with the answer to its open card. Returns the card that the answer resumed. */
	async resume(
		job: AgentBackgroundJob,
		response: { token: string; resumeData: unknown },
		context: { projectId: string; parentAgentId: string } & BackgroundSubAgentRunContext,
	): Promise<{ toolName: string; suspendPayload: unknown }> {
		const openSuspension =
			job.status === 'suspended' &&
			!job.pauseRequestId &&
			(await this.jobService.getOpenSuspension(job));
		if (
			!openSuspension ||
			openSuspension.token !== response.token ||
			openSuspension.scope.projectId !== context.projectId ||
			!job.subAgentId ||
			!job.childThreadId
		) {
			throw new UserError(
				noLongerAvailableMessage(openSuspension ? openSuspension.kind : undefined),
			);
		}
		// An expired job stays suspended until the next timeout sweep ends it. Do not resume it
		// in that time: what it waited for can be gone, for example a closed browser session.
		if (openSuspension.expiresAt.getTime() <= Date.now()) {
			throw new UserError(expiredMessage(openSuspension.kind));
		}
		const { metadata, scope } = openSuspension;
		const workspace = metadata.sharedWorkspace
			? metadata.sharedWorkspaceEgress !== undefined
				? await this.workspaceService.getAgentWorkspace(
						context.projectId,
						job.parentAgentId,
						scope.principalHash,
						{ sandboxEgress: metadata.sharedWorkspaceEgress },
					)
				: await this.workspaceService.getAgentWorkspace(
						context.projectId,
						job.parentAgentId,
						scope.principalHash,
					)
			: undefined;
		const started = createDeferredPromise();
		const controller = new AbortController();
		const expected: ExpectedBackgroundJobState = { status: 'suspended', timeoutAt: job.timeoutAt };
		let claimed = false;
		let admitted = false;
		void this.dispatch(
			job.id,
			controller,
			expected,
			async () => {
				const result = await this.runner.resumeForeground(
					{
						subAgentId: metadata.resumeContext.agentId,
						childThreadId: job.childThreadId ?? undefined,
						parentThreadId: job.parentThreadId,
						childRunId: openSuspension.runId,
						childToolCallId: openSuspension.pending.toolCallId,
						resumeData: response.resumeData,
						taskPath: metadata.taskPath,
						resumeContext: metadata.resumeContext,
					},
					{
						...context,
						planTask:
							job.planId && job.planTaskId
								? { planId: job.planId, planTaskId: job.planTaskId }
								: undefined,
						backgroundJobId: job.id,
						shouldPause: async () => await this.jobService.shouldPause(job.id),
						abortSignal: controller.signal,
						selfDelegationDifficulty: metadata.difficulty,
						runtimeSnapshot: metadata.runtimeSnapshot,
						parentWorkspaceHandle: workspace?.handle,
						// Same root session as the first run and a paused resume: the run debits the parent
						// thread, and a system agent keeps "for session" approvals there.
						rootSessionId: job.parentThreadId,
						rootSessionCapUsd: metadata.rootSessionCapUsd,
						budgetForwarded: true,
						beforeResume: async () => {
							// The child thread is reserved here. Recheck the gate after admission.
							const currentJob = await this.jobRepository.findById(job.id, {});
							const currentSuspension =
								currentJob?.status === 'suspended' &&
								!currentJob.pauseRequestId &&
								(await this.jobService.getOpenSuspension(currentJob));
							if (!currentSuspension || currentSuspension.token !== response.token) {
								throw new UserError(noLongerAvailableMessage(openSuspension.kind));
							}
							// The admission can take long enough for the deadline to pass.
							if (currentSuspension.expiresAt.getTime() <= Date.now()) {
								throw new UserError(expiredMessage(currentSuspension.kind));
							}
						},
						onResumeClaimed: async () => {
							const timeoutAt = new Date(Date.now() + SUB_AGENT_BACKGROUND_TIMEOUT_MS);
							this.jobService.registerAbortController(job.id, controller, {
								status: 'running',
								timeoutAt,
							});
							if (!(await this.jobService.resume(job.id, timeoutAt))) {
								throw new UserError('This background task has already ended');
							}
							claimed = true;
							expected.status = 'running';
							expected.timeoutAt = timeoutAt;
							admitted = true;
							started.resolve();
						},
					},
				);

				if (!admitted) throw new UserError(couldNotResumeMessage(openSuspension.kind));

				return result;
			},
			() => claimed,
		)
			.then(() => {
				if (!admitted) started.reject(new UserError(couldNotResumeMessage(openSuspension.kind)));
			})
			.catch((error: unknown) => {
				started.reject(ensureError(error));
				this.logger.warn('Failed to resume background sub-agent', { jobId: job.id, error });
			});
		await started.promise;
		const { toolName, suspendPayload } = openSuspension.pending;
		return { toolName, suspendPayload };
	}

	async resumePaused(
		job: AgentBackgroundJob,
		context: { projectId: string; parentAgentId: string } & BackgroundSubAgentRunContext,
		reservationTimeoutAt: Date,
	): Promise<void> {
		if (job.status !== 'paused' || !job.pauseRequestId || !job.notifiedAt) {
			throw new UserError('Wait for the combined status report, then ask to continue again');
		}
		const suspension = await this.jobService.getCheckpoint(job);
		if (!suspension) throw new UserError(EXPIRED_BACKGROUND_CHECKPOINT_ERROR);
		const { metadata, scope, checkpoint } = suspension;
		if (scope.projectId !== context.projectId || job.parentAgentId !== context.parentAgentId) {
			throw new UserError('This background task is not available');
		}
		if (Object.keys(checkpoint.pendingToolCalls).length > 0) {
			const openSuspension = await this.jobService.getOpenSuspension(job);
			if (!openSuspension) throw new UserError('This background task cannot be resumed');
			if (
				!(await this.jobRepository.resumeIfPaused(
					job.id,
					job.pauseRequestId,
					'suspended',
					openSuspension.expiresAt,
					reservationTimeoutAt,
					{},
				))
			) {
				throw new UserError('This background task has already resumed');
			}
			await this.jobService.notifyResumed(job.id);
			return;
		}
		const workspace = metadata.sharedWorkspace
			? metadata.sharedWorkspaceEgress !== undefined
				? await this.workspaceService.getAgentWorkspace(
						context.projectId,
						job.parentAgentId,
						scope.principalHash,
						{ sandboxEgress: metadata.sharedWorkspaceEgress },
					)
				: await this.workspaceService.getAgentWorkspace(
						context.projectId,
						job.parentAgentId,
						scope.principalHash,
					)
			: undefined;
		const controller = new AbortController();
		const started = createDeferredPromise();
		const expected: ExpectedBackgroundJobState = { status: 'running' };
		const pauseRequestId = job.pauseRequestId;
		let claimed = false;
		let admitted = false;
		void this.dispatch(
			job.id,
			controller,
			expected,
			async () => {
				return await this.runner.resumePaused(
					{
						subAgentId: metadata.resumeContext.agentId,
						childThreadId: job.childThreadId ?? undefined,
						parentThreadId: job.parentThreadId,
						childRunId: suspension.runId,
						taskPath: metadata.taskPath,
						resumeContext: metadata.resumeContext,
					},
					{
						...context,
						planTask:
							job.planId && job.planTaskId
								? { planId: job.planId, planTaskId: job.planTaskId }
								: undefined,
						abortSignal: controller.signal,
						selfDelegationDifficulty: metadata.difficulty,
						runtimeSnapshot: metadata.runtimeSnapshot,
						parentWorkspaceHandle: workspace?.handle,
						rootSessionId: job.parentThreadId,
						budgetForwarded: true,
						backgroundJobId: job.id,
						shouldPause: async () => await this.jobService.shouldPause(job.id),
						beforeResume: async () => {
							const current = await this.jobRepository.findById(job.id, {});
							if (
								current?.status !== 'suspended' ||
								current.pauseRequestId !== pauseRequestId ||
								current.timeoutAt?.getTime() !== reservationTimeoutAt.getTime()
							) {
								throw new UserError('This background task has already resumed');
							}
						},
						onResumeClaimed: async () => {
							const timeoutAt = new Date(Date.now() + SUB_AGENT_BACKGROUND_TIMEOUT_MS);
							this.jobService.registerAbortController(job.id, controller, {
								status: 'running',
								timeoutAt,
							});
							if (
								!(await this.jobRepository.resumeIfPaused(
									job.id,
									pauseRequestId,
									'running',
									timeoutAt,
									reservationTimeoutAt,
									{},
								))
							) {
								throw new UserError('This background task has already ended');
							}
							claimed = true;
							expected.timeoutAt = timeoutAt;
							await this.jobService.notifyResumed(job.id);
							admitted = true;
							started.resolve();
						},
					},
				);
			},
			() => claimed,
		)
			.then(() => {
				if (!admitted) started.reject(new UserError('This background task could not be resumed'));
			})
			.catch((error: unknown) => {
				started.reject(ensureError(error));
				this.logger.warn('Failed to resume paused background task', { jobId: job.id, error });
			});
		await started.promise;
	}

	private async dispatch(
		jobId: string,
		controller: AbortController,
		expected: ExpectedBackgroundJobState,
		run: () => Promise<SubAgentRunResult>,
		ownsRun: () => boolean = () => true,
	): Promise<void> {
		const timeout = setTimeout(() => {
			if (!ownsRun()) {
				controller.abort();
				return;
			}
			void this.jobService
				.settle(
					jobId,
					{
						status: 'failed',
						error: `Timed out after ${Math.round(SUB_AGENT_BACKGROUND_TIMEOUT_MS / 60_000)} minutes`,
					},
					expected,
				)
				.catch((error: unknown) => {
					this.logger.error('Failed to settle timed-out background job', { jobId, error });
				})
				.finally(() => controller.abort());
		}, SUB_AGENT_BACKGROUND_TIMEOUT_MS);
		timeout.unref();
		try {
			let result: SubAgentRunResult;
			try {
				result = await run();
			} catch (error) {
				if (!ownsRun()) throw error;
				await this.jobService.settle(
					jobId,
					{ status: 'failed', error: error instanceof Error ? error.message : String(error) },
					expected,
				);
				return;
			}
			clearTimeout(timeout);
			if (result.status === 'paused') {
				await this.jobService.settlePausedSubAgent(jobId, expected);
				return;
			}
			if (result.status === 'suspended' && (await this.jobService.suspend(jobId))) return;
			await this.jobService.settle(jobId, settlementFor(result), expected);
		} finally {
			clearTimeout(timeout);
			this.jobService.unregisterAbortController(jobId, controller);
		}
	}
}

function settlementFor(result: SubAgentRunResult): AgentBackgroundJobSettlement {
	// The parent can read these files even when the child failed, so list them for every status.
	return { ...outcomeFor(result), ...(result.files?.length ? { files: result.files } : {}) };
}

function outcomeFor(result: SubAgentRunResult): AgentBackgroundJobSettlement {
	const output = formatSubAgentToolOutput(result);
	if (output.status === 'completed') {
		return { status: 'completed', result: output.answer };
	}
	if (output.status === 'suspended') {
		return {
			status: 'failed',
			error: 'The background task requested an unsupported interaction',
		};
	}
	return {
		status: output.status === 'cancelled' ? 'cancelled' : 'failed',
		error: output.error ?? null,
	};
}
