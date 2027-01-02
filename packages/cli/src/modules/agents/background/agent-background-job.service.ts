import type { SerializableAgentState } from '@n8n/agents';
import { isRecord } from '@n8n/utils/is-record';
import {
	TOOL_CATALOG_CALL_TOOL_NAME,
	type AgentBackgroundJobDto,
	type AgentBuilderOpenSuspension,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { AgentsConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { OnPubSubEvent } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import type { ExecutionStatus, IRunData, TerminalExecutionStatus } from 'n8n-workflow';
import { isTerminalExecutionStatus, WorkflowOperationError } from 'n8n-workflow';
import { createHash } from 'node:crypto';
import { v7 as uuidv7 } from 'uuid';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { EventService, Publisher } from '@n8n/backend-services';
import {
	collectResultData,
	collectResultItems,
} from '@/workflows/callable/callable-workflow-result';

import { AgentExecutionUpdateBroadcaster } from '../agent-execution-update-broadcaster';
import { decodeAgentSandboxHostMetadata } from '../agent-sandbox-principal';
import { AgentFileBridge } from '../agent-file-bridge.service';
import { APPROVAL_EXPIRED_ERROR, hasApprovalExpired } from '../approval/approval-expiry';
import { getBackgroundApproval } from '../approval/decision-continuation';
import { readReviewRequester, type AgentReviewRequester } from '../approval/review-requester';
import type { AgentBackgroundJob } from '../entities/agent-background-job.entity';
import { N8NCheckpointStorage } from '../integrations/n8n-checkpoint-storage';
import { SystemAgentRegistry } from '../system-agents/system-agent-registry';
import {
	AgentBackgroundJobRepository,
	type AgentBackgroundJobSettlement,
	type ExpectedBackgroundJobState,
	type BackgroundJobGroupItem,
	type NewSubAgentJob,
	type NewWorkflowJob,
} from '../repositories/agent-background-job.repository';
import { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';
import { AgentExecutionRepository } from '../repositories/agent-execution.repository';
import { AgentMessageRepository } from '../repositories/agent-message.repository';
import { AgentPlanRepository } from '../repositories/agent-plan.repository';
import {
	expiredMessage,
	getOpenSuspensionKind,
	getSuspensionDeadline,
	type BackgroundJobOpenSuspensionKind,
} from './background-job-open-suspension';
import { userIdFromSystemChatMemoryResourceId } from '../utils/agent-memory-scope';
import { formatPauseHandoff, REPLACED_PAUSE_GROUP_NOTICE } from './background-job-messages';
import {
	BACKGROUND_APPROVAL_RUN_PREFIX,
	readBackgroundSubAgentState,
} from './sub-agent-background-state';

/** Bounds live sub-agent runs per thread. Workflow jobs are parked executions and are exempt. */
export const MAX_RUNNING_JOBS_PER_THREAD = 5;
export const SUB_AGENT_BACKGROUND_TIMEOUT_MS = 30 * Time.minutes.toMilliseconds;
export const SETTLED_JOB_RETENTION_MS = 30 * Time.days.toMilliseconds;
export const EXPIRED_BACKGROUND_CHECKPOINT_ERROR =
	'This background task checkpoint has expired and cannot be resumed';

export type BackgroundJobReceipt =
	| { status: 'started'; jobId: string }
	| { status: 'limit-reached' };

export type BackgroundJobView = Pick<
	AgentBackgroundJob,
	| 'id'
	| 'kind'
	| 'title'
	| 'status'
	| 'result'
	| 'error'
	| 'files'
	| 'skippedFiles'
	| 'createdAt'
	| 'timeoutAt'
	| 'settledAt'
	| 'notifiedAt'
	| 'childExecutionId'
	| 'pauseRequestId'
	| 'planId'
	| 'planTaskId'
>;

/** A job of a thread, with the approval or the user action that it waits for, if any. */
export type BackgroundJobWithSuspension = BackgroundJobGroupItem &
	Pick<AgentBackgroundJobDto, 'approval' | 'userAction'>;

type JobOutputFiles = Required<Pick<AgentBackgroundJobSettlement, 'files' | 'skippedFiles'>>;

const NO_OUTPUT_FILES: JobOutputFiles = { files: null, skippedFiles: null };

/** Cap on the result text persisted on a workflow job row. */
export const WORKFLOW_JOB_RESULT_MAX_CHARS = 8000;

/**
 * Error recorded on a job whose execution vanished before its outcome was
 * read.
 */
export const EXECUTION_OUTCOME_UNKNOWN_ERROR =
	'The workflow execution was not retained (check the workflow’s save settings), so its outcome is unknown — it may have completed. Do not run the workflow again without checking for its effects.';

/** Completed workflow execution status -> job status */
export function settlementStatusForExecution(
	status: TerminalExecutionStatus,
): 'completed' | 'failed' | 'cancelled' {
	if (status === 'success') return 'completed';
	if (status === 'canceled') return 'cancelled';
	return 'failed';
}

/**
 * Serialize a workflow's result data for the job row, with truncation.
 */
export function serializeWorkflowJobResult(
	resultData: Record<string, unknown> | undefined,
): string | null {
	if (!resultData || Object.keys(resultData).length === 0) return null;

	let serialized: string;
	try {
		serialized = JSON.stringify(resultData);
	} catch {
		return null;
	}
	if (serialized.length <= WORKFLOW_JOB_RESULT_MAX_CHARS) return serialized;
	return `${serialized.slice(0, WORKFLOW_JOB_RESULT_MAX_CHARS)}… [truncated, full data on execution]`;
}

function latestStopGroup(jobs: AgentBackgroundJob[]): AgentBackgroundJob[] {
	// UUIDv7 IDs sort by creation time. Index 14 holds the UUID version.
	// Prefer v7 IDs, then sort descending to select the latest stop group.
	const latestId = jobs
		.flatMap((job) => (job.pauseRequestId ? [job.pauseRequestId] : []))
		.sort((a, b) => Number(b[14] === '7') - Number(a[14] === '7') || b.localeCompare(a))[0];
	return latestId ? jobs.filter((job) => job.pauseRequestId === latestId) : [];
}

/** `already-settled`: the job ended before the cancel request. */
export type CancelBackgroundJobOutcome = 'cancelled' | 'not-found' | 'already-settled';

/** How a cancel reports the cancelled job to the parent agent. */
interface CancelOptions {
	/** Wake the parent agent so it hears about the cancel. A cancel that the user asked for does this. */
	wakeParent?: boolean;
}

/** A sub-agent job whose insert has not finished yet. */
interface PendingSubAgentJob {
	params: Pick<NewSubAgentJob, 'parentAgentId' | 'parentThreadId' | 'parentResourceId'>;
	/** Set when a cancel came before the insert finished. */
	cancelRequest?: CancelOptions;
}

/**
 * Registry of durable background jobs dispatched by top-level agents. The job
 * row is the receipt handed to the model and the single source of truth for
 * status checks.
 */
@Service()
export class AgentBackgroundJobService {
	private readonly abortControllers = new Map<
		string,
		{ controller: AbortController; expected?: ExpectedBackgroundJobState }
	>();
	private readonly pendingSubAgentJobs = new Set<PendingSubAgentJob>();

	constructor(
		private readonly threadRepository: AgentExecutionThreadRepository,
		private readonly jobRepository: AgentBackgroundJobRepository,
		private readonly executionRepository: AgentExecutionRepository,
		private readonly executionPersistence: ExecutionPersistence,
		private readonly publisher: Publisher,
		private readonly logger: Logger,
		private readonly agentsConfig: AgentsConfig,
		private readonly updateBroadcaster: AgentExecutionUpdateBroadcaster,
		private readonly checkpointStorage: N8NCheckpointStorage,
		private readonly messageRepository: AgentMessageRepository,
		private readonly plans: AgentPlanRepository,
		private readonly fileBridge: AgentFileBridge,
		private readonly eventService: EventService,
		private readonly systemAgents: SystemAgentRegistry,
	) {
		this.logger = this.logger.scoped('agents');
	}

	/**
	 * Register a sub-agent job. The receipt follows the spawn contract:
	 * `limit-reached` when the thread already has the maximum running sub-agent
	 * jobs, else `started`.
	 */
	async registerSubAgentJob(
		params: Omit<NewSubAgentJob, 'kind' | 'timeoutAt'>,
	): Promise<BackgroundJobReceipt> {
		const registration: PendingSubAgentJob = { params };
		this.pendingSubAgentJobs.add(registration);
		try {
			const inserted = await this.jobRepository.insertSubAgentJobIfCapacity(
				{
					...params,
					kind: 'subagent',
					timeoutAt: new Date(Date.now() + SUB_AGENT_BACKGROUND_TIMEOUT_MS),
				},
				MAX_RUNNING_JOBS_PER_THREAD,
				{},
			);
			if (!inserted) return { status: 'limit-reached' };
			if (registration.cancelRequest) {
				await this.cancel(params.parentThreadId, params.id, undefined, registration.cancelRequest);
			}
			this.updateBroadcaster.notifyBackgroundJobsUpdated(
				params.parentAgentId,
				params.parentThreadId,
			);

			return { status: 'started', jobId: params.id };
		} finally {
			this.pendingSubAgentJobs.delete(registration);
		}
	}

	/**
	 * Register a workflow execution parked at a Wait node as a background job.
	 */
	async registerWorkflowJob(
		params: Omit<NewWorkflowJob, 'kind' | 'childExecutionId'> & {
			executionId: string;
			kind?: 'workflow' | 'approval';
		},
	): Promise<BackgroundJobReceipt> {
		const { executionId, ...job } = params;

		const outcome = await this.jobRepository.insertWorkflowJobOrGetExisting(
			{
				...job,
				kind: job.kind ?? 'workflow',
				childExecutionId: executionId,
			},
			{},
		);
		if (outcome.inserted) {
			this.updateBroadcaster.notifyBackgroundJobsUpdated(
				params.parentAgentId,
				params.parentThreadId,
			);
		}

		return { status: 'started', jobId: outcome.inserted ? params.id : outcome.existing.id };
	}

	/** Settle the workflow job tracking the given execution; no-op without a running row. */
	async settleWorkflowJobByExecutionId(
		executionId: string,
		settlement: AgentBackgroundJobSettlement,
		runData?: IRunData,
		connections?: import('n8n-workflow').IConnections,
		binaryDataAccess?: string[],
	): Promise<boolean> {
		const job = await this.jobRepository.findRunningWorkflowJobByExecutionId(executionId, {});
		if (!job) return false;
		if (hasApprovalExpired(job)) {
			return await this.settle(job.id, { status: 'failed', error: APPROVAL_EXPIRED_ERROR });
		}
		if (job.kind === 'approval' && settlement.status === 'completed' && runData) {
			try {
				const { collectAgentDecision } = await import('../approval/decision-result.js');
				settlement = {
					...settlement,
					result: JSON.stringify(collectAgentDecision(runData, connections)),
				};
			} catch (error) {
				settlement = {
					status: 'failed',
					error: error instanceof Error ? error.message : String(error),
				};
			}
		}

		if (job.pauseRequestId && runData) {
			settlement = {
				...settlement,
				result: serializeWorkflowJobResult(collectResultData(runData, true)),
			};
		}
		let storedFiles: JobOutputFiles['files'] = null;
		if (settlement.status === 'completed' && runData && settlement.files === undefined) {
			const output = await this.storeOutputFiles(job, runData, binaryDataAccess);
			storedFiles = output.files;
			settlement = { ...settlement, ...output };
		}
		const settled = await this.settle(job.id, settlement);
		if (!settled) await this.deleteUnusedFiles(job.id, storedFiles);
		return settled;
	}

	/**
	 * Store the binary output as files of the parent thread. Use the same nodes
	 * as the job result: all nodes for a job that a stop request paused, else the last node. The job keeps the file list,
	 * so the wake message and the background jobs check can show the file IDs.
	 * The job also keeps the files that were too large to store, so the model
	 * knows that they are missing. Each list is null when it is empty.
	 * A storage error must not block the settle, so it logs and returns no files.
	 */
	async storeOutputFiles(
		job: Pick<
			AgentBackgroundJob,
			| 'id'
			| 'parentAgentId'
			| 'parentThreadId'
			| 'parentResourceId'
			| 'pauseRequestId'
			| 'workflowId'
		>,
		runData: IRunData,
		binaryDataAccess?: string[],
	): Promise<JobOutputFiles> {
		const items = Object.values(collectResultItems(runData, Boolean(job.pauseRequestId))).flat();
		if (!items.some((item) => item.binary) || !job.parentResourceId) return NO_OUTPUT_FILES;
		try {
			const projectId = await this.threadRepository.findProjectId(job.parentThreadId);
			if (!projectId) return NO_OUTPUT_FILES;
			const { files, skippedFiles } = await this.fileBridge.adoptFromItems(items, {
				agentId: job.parentAgentId,
				projectId,
				threadId: job.parentThreadId,
				resourceId: job.parentResourceId,
				workflowId: job.workflowId ?? undefined,
				...(binaryDataAccess?.length ? { binaryDataAccess } : {}),
			});
			return {
				files: files.length > 0 ? files : null,
				skippedFiles: skippedFiles.length > 0 ? skippedFiles : null,
			};
		} catch (error) {
			this.logger.warn('Failed to store background job output files', { jobId: job.id, error });
			return NO_OUTPUT_FILES;
		}
	}

	/**
	 * Another writer settled the job first, so the job does not refer to these files.
	 * The live callback and reconciliation can both store the same output.
	 */
	private async deleteUnusedFiles(jobId: string, files: JobOutputFiles['files']): Promise<void> {
		if (!files) return;
		try {
			await this.fileBridge.deleteFiles(files.map(({ fileId }) => fileId));
		} catch (error) {
			this.logger.warn('Failed to delete unused background job output files', { jobId, error });
		}
	}

	async settle(
		jobId: string,
		settlement: AgentBackgroundJobSettlement,
		expected?: ExpectedBackgroundJobState,
	): Promise<boolean> {
		const controller = this.abortControllers.get(jobId)?.controller;
		let releaseController = true;

		try {
			const settled = await this.jobRepository.settleIfActive(jobId, settlement, expected, {});
			releaseController = settled;

			const job = await this.findJob(jobId);

			if (job && job.status !== 'running' && job.status !== 'suspended' && job.status !== 'paused')
				await this.clearChildCheckpoint(job);

			if (!settled || !job) {
				if (job?.status === 'cancelled' && settlement.status === 'completed' && settlement.result) {
					await this.jobRepository.preserveLateCompletedResult(jobId, settlement.result, {});
					this.notifyJobUpdate(job);
				}

				return settled;
			}

			if (job.pauseRequestId) await this.retainLatestStopGroup(job);

			this.reportJobEnded(job);
			this.notifyJobUpdate(job);
			if (job.kind !== 'approval') await this.requestWakeSafely(job.parentThreadId);
			return true;
		} finally {
			// Drop the handle even when the write throws — a leaked entry would
			// shield the still-running row from orphan reconciliation forever.
			if (controller && releaseController) this.unregisterAbortController(jobId, controller);
		}
	}

	async getCheckpoint(job: AgentBackgroundJob) {
		if (
			job.kind !== 'subagent' ||
			!job.subAgentId ||
			!job.childThreadId ||
			!['running', 'suspended', 'paused'].includes(job.status)
		)
			return undefined;
		const suspension = await this.checkpointStorage.findDelegatedSuspensionForThread(
			job.subAgentId,
			job.childThreadId,
		);
		if (!suspension) return undefined;
		const { checkpoint } = suspension;
		const metadata = readBackgroundSubAgentState(checkpoint);
		const scope = decodeAgentSandboxHostMetadata(checkpoint.persistence?.hostMetadata);
		if (
			!scope ||
			metadata?.jobId !== job.id ||
			metadata.resumeContext.agentId !== job.subAgentId ||
			checkpoint.persistence?.resourceId !== job.parentResourceId ||
			scope.principalHash !== job.parentPrincipalHash
		)
			return undefined;
		return { ...suspension, metadata, scope };
	}

	/** The suspended tool call of the job that the user answers: an approval or a user action. */
	async getOpenSuspension(job: AgentBackgroundJob) {
		const stored = await this.getCheckpoint(job);
		if (!stored) return undefined;
		const { checkpoint } = stored;
		const pending = Object.values(checkpoint.pendingToolCalls).find(
			(call) => call.suspended && getOpenSuspensionKind(call.suspendPayload) !== undefined,
		);
		const kind = pending?.suspended ? getOpenSuspensionKind(pending.suspendPayload) : undefined;
		if (!pending?.suspended || !kind || pending.runId !== stored.runId) return undefined;
		// Only the chat of a system agent can show a user action. For another agent, the job fails.
		if (kind === 'userAction' && !this.systemAgents.has(job.parentAgentId)) return undefined;
		// Bind responses to this checkpoint revision, including repeated gates on the same tool.
		const token = createHash('sha256')
			.update(stored.serializedState)
			.update(stored.updatedAt.toISOString())
			.digest('base64url')
			.slice(0, 22);
		// The deadline is a fixed time, so a stop and resume does not extend it.
		const deadline = getSuspensionDeadline(pending.suspendPayload);
		const expiresAt = deadline && deadline < stored.expiresAt ? deadline : stored.expiresAt;
		return { ...stored, pending, token, kind, expiresAt };
	}

	/**
	 * Fails each suspended or paused job that waits for something the old process held in memory,
	 * so the answer of the user can no longer work. `isEnded` decides this from the called tool
	 * and from what the job waits for: an approval or a user action.
	 */
	async failSuspensionsOfEndedTools(
		isEnded: (toolName: string, kind: BackgroundJobOpenSuspensionKind) => boolean,
		error: string,
	) {
		for (const job of await this.jobRepository.findWaitingSubAgentJobs({})) {
			if (job.status !== 'suspended' && job.status !== 'paused') continue;
			try {
				const open = await this.getOpenSuspension(job);
				if (!open || !isEnded(calledToolName(open.pending), open.kind)) continue;
				await this.settle(
					job.id,
					{ status: 'failed', error },
					{ status: job.status, timeoutAt: job.timeoutAt },
				);
			} catch (caught) {
				this.logger.error('Failed to fail the open suspension of a background job', {
					jobId: job.id,
					error: caught,
				});
			}
		}
	}

	async requestPause(
		parentAgentId: string,
		parentThreadId: string,
		parentResourceId: string,
		pauseRequestId = uuidv7(),
		jobIds?: string[],
	): Promise<void> {
		await this.pruneExpiredPausedJobs(parentThreadId);

		if (jobIds) {
			await this.jobRepository.requestPauseForCapturedJobs(
				parentAgentId,
				parentThreadId,
				parentResourceId,
				pauseRequestId,
				jobIds,
				{},
			);
		} else {
			await this.jobRepository.requestPauseForActiveJobs(
				parentAgentId,
				parentThreadId,
				parentResourceId,
				pauseRequestId,
				{},
			);
		}

		this.updateBroadcaster.notifyBackgroundJobsUpdated(parentAgentId, parentThreadId);

		const jobs = await this.jobRepository.findByParentThread(parentThreadId, undefined, {});
		const selected = jobs.filter(
			(job) =>
				(jobIds === undefined || jobIds.includes(job.id)) &&
				job.parentAgentId === parentAgentId &&
				job.parentResourceId === parentResourceId &&
				job.pauseRequestId &&
				!job.notifiedAt,
		);
		const results = await Promise.allSettled(
			selected.map(async (job) => {
				if ((job.kind === 'workflow' || job.kind === 'approval') && job.status === 'running')
					await this.cancelWorkflowJob(job);
				else if (job.kind === 'subagent' && job.status === 'suspended') await this.pause(job.id);
			}),
		);
		await this.requestWakeSafely(parentThreadId);
		const failure = results.find((result) => result.status === 'rejected');
		if (failure) throw failure.reason;
	}

	async shouldPause(jobId: string): Promise<boolean> {
		const job = await this.jobRepository.findById(jobId, {});
		return Boolean(job?.pauseRequestId);
	}

	async preparePausedResume(
		parentAgentId: string,
		parentThreadId: string,
		parentResourceId: string,
		executionId: string,
		selection?: { planId: string; taskIds?: string[] },
	) {
		const execution = await this.executionRepository.findExecution(executionId);

		if (execution?.threadId !== parentThreadId || execution.status !== 'running') {
			return { status: 'unavailable' as const, jobs: [] };
		}

		const inputs =
			(await this.messageRepository.findExecutionInputs([executionId])).get(executionId) ?? [];
		const userInput = inputs
			.filter(
				(message) =>
					message.role === 'user' &&
					!message.origin?.hidden &&
					message.threadId === parentThreadId &&
					message.resourceId === parentResourceId,
			)
			.at(-1);

		if (!userInput) return { status: 'unavailable' as const, jobs: [] };

		await this.pruneExpiredPausedJobs(parentThreadId);
		await this.releaseStaleResumeReservations(
			parentAgentId,
			parentThreadId,
			parentResourceId,
			execution.startedAt ?? execution.createdAt,
		);

		const planStop = await this.threadRepository.findTaskStop(parentThreadId);
		const planSelection = selection ?? (planStop?.planId ? { planId: planStop.planId } : undefined);

		if (planSelection) {
			const selected = await this.plans.selectStoppedTasks(
				parentThreadId,
				planSelection.planId,
				planSelection.taskIds,
			);

			if (selected.status !== 'selected') return { status: selected.status, jobs: [] };

			if (
				selected.jobs.some(
					(job) => job.status === 'running' || job.status === 'suspended' || !job.notifiedAt,
				)
			)
				return { status: 'stopping' as const, jobs: [] };

			const paused = selected.jobs.filter(
				(job) => job.kind === 'subagent' && job.status === 'paused',
			);
			const timeoutAt = new Date(Date.now() + SUB_AGENT_BACKGROUND_TIMEOUT_MS);
			const admission = await this.jobRepository.reservePlanJobs(
				parentThreadId,
				selected.stopId,
				paused.map((job) => job.id),
				timeoutAt,
				MAX_RUNNING_JOBS_PER_THREAD,
				{},
			);

			if (admission !== 'reserved')
				return {
					status:
						admission === 'limit-reached' ? ('limit-reached' as const) : ('stopping' as const),
					jobs: [],
				};

			return {
				status: 'ready' as const,
				jobs: paused,
				timeoutAt,
				selection: { planId: selected.planId, stopId: selected.stopId, taskIds: selected.taskIds },
				blocked: selected.blocked,
				failed: selected.jobs
					.filter((job) => job.status === 'failed')
					.map((job) => ({ jobId: job.id, planTaskId: job.planTaskId, error: job.error })),
				workflowsToRestart: selected.jobs
					.filter((job) => job.kind === 'workflow' && job.status === 'cancelled')
					.map((job) => ({
						jobId: job.id,
						title: job.title,
						workflowId: job.workflowId,
						previousExecutionId: job.childExecutionId,
						planTask:
							job.planId && job.planTaskId
								? { planId: job.planId, planTaskId: job.planTaskId }
								: undefined,
					})),
			};
		}

		const newPlanRequest = Boolean(
			planStop?.pause.reportedAt && !planStop.generation.executionIds.includes(executionId),
		);
		const jobs = (
			await this.jobRepository.findByParentThread(parentThreadId, undefined, {})
		).filter(
			(job) =>
				job.parentAgentId === parentAgentId &&
				job.parentResourceId === parentResourceId &&
				job.pauseRequestId,
		);

		if (
			jobs.some(
				(job) =>
					job.status === 'running' ||
					job.status === 'suspended' ||
					!job.notifiedAt ||
					(!newPlanRequest && userInput.createdAt <= job.notifiedAt),
			)
		) {
			return { status: 'stopping' as const, jobs: [] };
		}

		const stoppedGroup = latestStopGroup(jobs);
		const workflowsToRestart = stoppedGroup
			.filter((job) => job.kind === 'workflow' && job.status === 'cancelled')
			.map((job) => ({
				jobId: job.id,
				title: job.title,
				workflowId: job.workflowId,
				previousExecutionId: job.childExecutionId,
			}));
		const paused = stoppedGroup.filter((job) => job.kind === 'subagent' && job.status === 'paused');
		const latestId = paused[0]?.pauseRequestId;
		const timeoutAt = new Date(Date.now() + SUB_AGENT_BACKGROUND_TIMEOUT_MS);

		if (!latestId) {
			if (
				workflowsToRestart.length === 0 &&
				stoppedGroup.some((job) => job.error === EXPIRED_BACKGROUND_CHECKPOINT_ERROR)
			)
				return { status: 'expired' as const, jobs: [] };

			return { status: 'ready' as const, jobs: [], timeoutAt, workflowsToRestart };
		}

		const admission = await this.jobRepository.reservePausedGroup(
			parentThreadId,
			latestId,
			paused.map((job) => job.id),
			timeoutAt,
			MAX_RUNNING_JOBS_PER_THREAD,
			{},
		);

		if (admission === 'limit-reached') return { status: 'limit-reached' as const, jobs: [] };

		if (admission !== 'reserved') return { status: 'stopping' as const, jobs: [] };

		return { status: 'ready' as const, jobs: paused, timeoutAt, workflowsToRestart };
	}

	async finishPlanResume(
		parentAgentId: string,
		threadId: string,
		selection: { planId: string; stopId: string; taskIds: string[] },
	) {
		await this.plans.releaseStoppedTasks(
			threadId,
			selection.planId,
			selection.stopId,
			selection.taskIds,
		);

		this.updateBroadcaster.notifyBackgroundJobsUpdated(parentAgentId, threadId);
	}

	private async releaseStaleResumeReservations(
		parentAgentId: string,
		parentThreadId: string,
		parentResourceId: string,
		executionStartedAt: Date,
	): Promise<void> {
		const requested = await this.jobRepository.findRequestedPauses(parentThreadId, {});
		let restored = false;
		for (const job of requested) {
			if (
				job.parentAgentId === parentAgentId &&
				job.parentResourceId === parentResourceId &&
				job.status === 'suspended' &&
				job.pauseRequestId &&
				job.notifiedAt &&
				job.timeoutAt &&
				job.updatedAt < executionStartedAt
			)
				restored = (await this.releaseResumeReservations([job], job.timeoutAt)) || restored;
		}
		if (restored) await this.pruneExpiredPausedJobs(parentThreadId);
	}

	async releaseResumeReservations(jobs: AgentBackgroundJob[], timeoutAt: Date): Promise<boolean> {
		let released = false;
		for (const job of jobs) {
			if (!job.pauseRequestId) continue;
			try {
				if (
					await this.jobRepository.releasePausedResume(job.id, job.pauseRequestId, timeoutAt, {})
				) {
					this.notifyJobUpdate(job);
					released = true;
				}
			} catch (error) {
				this.logger.warn('Failed to release background resume capacity', { jobId: job.id, error });
			}
		}
		return released;
	}

	/** Fails paused jobs whose checkpoint expired. Stops before the next job once `signal` aborts. */
	async pruneExpiredPausedJobs(parentThreadId?: string, signal?: AbortSignal): Promise<void> {
		const cutoff = new Date(
			Date.now() - this.agentsConfig.checkpointTtlSeconds * Time.seconds.toMilliseconds,
		);
		for (const job of await this.jobRepository.findPausedWithoutCheckpoint(
			cutoff,
			parentThreadId,
			{},
		)) {
			if (signal?.aborted) {
				return;
			}
			await this.settle(
				job.id,
				{ status: 'failed', error: EXPIRED_BACKGROUND_CHECKPOINT_ERROR },
				{ status: 'paused', pauseRequestId: job.pauseRequestId },
			);
		}
	}

	async retainLatestStopGroup(job: AgentBackgroundJob): Promise<void> {
		const replaced = await this.jobRepository.retainLatestStopGroup(
			job.parentAgentId,
			job.parentThreadId,
			job.parentResourceId,
			REPLACED_PAUSE_GROUP_NOTICE,
			{},
		);
		for (const previous of replaced) await this.clearChildCheckpoint(previous);
	}

	async notifyResumed(jobId: string): Promise<void> {
		const job = await this.findJob(jobId);
		if (!job) return;
		this.notifyJobUpdate(job);
		if (job.status === 'suspended') await this.requestWakeSafely(job.parentThreadId);
	}

	async pause(jobId: string): Promise<boolean> {
		const job = await this.jobRepository.findById(jobId, {});
		if (
			!job?.pauseRequestId ||
			job.notifiedAt ||
			(job.status !== 'running' && job.status !== 'suspended')
		)
			return false;
		let suspension = await this.getCheckpoint(job);
		if (!suspension || !job.subAgentId) return false;
		if (suspension.checkpoint.finishReason !== 'paused') {
			if (!(await this.getOpenSuspension(job))) return false;
			if (!(await this.checkpointStorage.markUserPaused(job.subAgentId, suspension))) return false;
			suspension = await this.getCheckpoint(job);
			if (!suspension) return false;
		}
		const paused = await this.jobRepository.pauseIfRequested(
			job,
			formatPauseHandoff(suspension.checkpoint),
			suspension.runId,
			suspension.serializedState,
			{},
		);
		if (paused) {
			await this.retainLatestStopGroup(job);
			this.notifyJobUpdate(job);
			await this.requestWakeSafely(job.parentThreadId);
		}
		return paused;
	}

	async suspend(jobId: string): Promise<boolean> {
		if (await this.pause(jobId)) return true;
		const job = await this.jobRepository.findById(jobId, {});
		if (!job) return false;
		if (job.status !== 'running') {
			if (job.status !== 'suspended' && job.status !== 'paused')
				await this.clearChildCheckpoint(job);
			return false;
		}
		const openSuspension = await this.getOpenSuspension(job);
		if (!openSuspension) return false;
		if (
			!(await this.jobRepository.suspendIfRunning(
				jobId,
				openSuspension.expiresAt,
				openSuspension.runId,
				openSuspension.serializedState,
				{},
			))
		) {
			const latest = await this.jobRepository.findById(jobId, {});
			if (
				latest &&
				latest.status !== 'running' &&
				latest.status !== 'suspended' &&
				latest.status !== 'paused'
			)
				await this.clearChildCheckpoint(latest);
			return false;
		}
		this.notifyJobUpdate(job);
		await this.requestWakeSafely(job.parentThreadId);
		return true;
	}

	async settlePausedSubAgent(jobId: string, expected: ExpectedBackgroundJobState): Promise<void> {
		if (await this.suspend(jobId)) return;
		const job = await this.jobRepository.findById(jobId, {});
		if (job?.kind !== 'subagent' || job.status !== expected.status || !job.childThreadId) return;
		if (await this.executionRepository.existsRunningByThread(job.childThreadId)) return;
		if (await this.getCheckpoint(job)) return;
		await this.settle(
			jobId,
			{ status: 'failed', error: EXPIRED_BACKGROUND_CHECKPOINT_ERROR },
			expected,
		);
	}

	async resume(jobId: string, timeoutAt: Date): Promise<boolean> {
		const resumed = await this.jobRepository.resumeIfSuspended(jobId, timeoutAt, {});
		if (resumed) await this.notifyJobUpdateById(jobId);
		return resumed;
	}

	private async clearChildCheckpoint(job: AgentBackgroundJob): Promise<void> {
		if (job.kind !== 'subagent' || !job.subAgentId || !job.childThreadId) return;
		try {
			await this.checkpointStorage.deleteDelegatedForThread(job.subAgentId, job.childThreadId);
		} catch (error) {
			// Reconciliation retries while the terminal job retains a checkpoint.
			this.logger.warn('Failed to clear background child checkpoints', { jobId: job.id, error });
		} finally {
			// The job ended, so the run of its child thread cannot continue.
			this.eventService.emit('agent-run-ended', { threadId: job.childThreadId });
		}
	}

	async markMailConsumed(
		parentThreadId: string,
		jobIds: string[],
		includePauseReports = false,
	): Promise<number> {
		const { AgentWakeService } = await import('./agent-wake.service.js');
		// A tool can read these results during a wake. Wait for chat delivery before marking them.
		if (Container.get(AgentWakeService).isWakeActive(parentThreadId)) return 0;
		return await this.consumeMail(parentThreadId, jobIds, includePauseReports);
	}

	private async consumeMail(
		parentThreadId: string,
		jobIds: string[],
		includePauseReports = false,
	): Promise<number> {
		const count = await this.jobRepository.markMailConsumed(
			parentThreadId,
			jobIds,
			includePauseReports,
			{},
		);
		// Clear pending cards when a foreground turn consumes results without a signal.
		if (count > 0 && jobIds[0]) await this.notifyJobUpdateById(jobIds[0]);
		return count;
	}

	registerAbortController(
		jobId: string,
		controller: AbortController,
		expected?: ExpectedBackgroundJobState,
	): void {
		this.abortControllers.set(jobId, { controller, expected });
		this.localRunsChanged();
	}

	unregisterAbortController(jobId: string, controller: AbortController): void {
		if (this.abortControllers.get(jobId)?.controller === controller) {
			this.abortControllers.delete(jobId);
		}
		this.localRunsChanged();
	}

	/** Background jobs that run in this process now. */
	get localRunCount(): number {
		return this.abortControllers.size;
	}

	/**
	 * Called with the new count each time a local background job starts or
	 * stops. An agent worker counts these runs against its concurrency.
	 */
	onLocalRunsChange(listener: (count: number) => void): void {
		this.localRunsListener = listener;
	}

	private localRunsListener?: (count: number) => void;

	/**
	 * Fails the background sub-agents that still run in this process, then stops
	 * them. The shutdown drain calls this when the jobs do not finish in time, so
	 * that no job row stays `running` after the process exits. Returns the count
	 * of rows that this call settled.
	 */
	async stopLocalRuns(error: string): Promise<number> {
		let settled = 0;
		for (const [jobId, entry] of [...this.abortControllers]) {
			// Skip a run that already ended locally while an earlier shutdown settle waited;
			// another process may have resumed the same job ID since the snapshot.
			if (this.abortControllers.get(jobId)?.controller !== entry.controller) continue;
			const expected: ExpectedBackgroundJobState =
				entry.expected?.timeoutAt !== undefined
					? { status: 'running', timeoutAt: entry.expected.timeoutAt }
					: { status: 'running' };
			try {
				if (await this.settle(jobId, { status: 'failed', error }, expected)) {
					settled++;
				}
			} catch (settleError) {
				// The orphan check fails the job later, from the status of its child execution.
				this.logger.warn('Failed to settle a background job on shutdown', {
					jobId,
					error: settleError,
				});
			} finally {
				entry.controller.abort();
			}
		}
		return settled;
	}

	private localRunsChanged(): void {
		try {
			this.localRunsListener?.(this.abortControllers.size);
		} catch (error) {
			this.logger.warn('Failed to report the count of local background jobs', { error });
		}
	}

	/**
	 * Jobs of the given thread, with running rows reconciled first.
	 */
	async listForThread(parentThreadId: string, ids?: string[]): Promise<BackgroundJobView[]> {
		await this.pruneExpiredPausedJobs(parentThreadId);
		let jobs = await this.jobRepository.findByParentThread(parentThreadId, ids, {});

		const settledSubAgents = await this.failOrphanedSubAgentJobs(jobs);
		const settledWorkflows = await this.settleFinishedWorkflowJobs(jobs);
		if (settledSubAgents || settledWorkflows) {
			jobs = await this.jobRepository.findByParentThread(parentThreadId, ids, {});
		}

		return jobs.map((job) => this.toJobView(job));
	}

	private toJobView(job: AgentBackgroundJob): BackgroundJobView {
		return {
			id: job.id,
			kind: job.kind,
			title: job.title,
			status: job.status,
			result: job.result,
			error: job.error,
			files: job.files,
			skippedFiles: job.skippedFiles,
			createdAt: job.createdAt,
			timeoutAt: job.timeoutAt,
			settledAt: job.settledAt,
			notifiedAt: job.notifiedAt,
			childExecutionId: job.childExecutionId,
			pauseRequestId: job.pauseRequestId,
			planId: job.planId,
			planTaskId: job.planTaskId,
		};
	}

	/**
	 * A group contains jobs whose execution periods overlap. A gap with no running jobs starts a new group.
	 * Return only the latest group while any job runs or has results that await consumption.
	 * The preview can show completed jobs alongside jobs that still run.
	 */
	async listCurrentGroupForThread(
		parentAgentId: string,
		parentThreadId: string,
		options: { includePaused?: boolean } = {},
	): Promise<BackgroundJobWithSuspension[]> {
		const candidates = await this.jobRepository.findGroupCandidates(
			parentAgentId,
			parentThreadId,
			{},
		);
		const stoppingRequests = new Set(
			candidates
				.filter(
					(job) =>
						job.pauseRequestId &&
						!job.notifiedAt &&
						(job.status === 'running' || job.status === 'suspended'),
				)
				.map((job) => job.pauseRequestId),
		);
		const jobs = candidates
			.filter(
				(job) =>
					options.includePaused ||
					(job.pauseRequestId ? stoppingRequests.has(job.pauseRequestId) : job.status !== 'paused'),
			)
			.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
		let group: BackgroundJobGroupItem[] = [];
		let groupEndsAt = Number.NEGATIVE_INFINITY;

		for (const job of jobs) {
			const startedAt = job.createdAt.getTime();
			// A gap with no running jobs starts a new group.
			if (startedAt > groupEndsAt) group = [];
			group.push(job);
			groupEndsAt = Math.max(
				groupEndsAt,
				job.status === 'running' ||
					job.status === 'suspended' ||
					(options.includePaused && job.status === 'paused')
					? Number.POSITIVE_INFINITY
					: (job.settledAt?.getTime() ?? startedAt),
			);
		}

		// Keep stop outcomes visible in Preview after the parent consumes the report.
		if (
			!group.some(
				(job) =>
					job.status === 'running' ||
					job.status === 'suspended' ||
					(options.includePaused && (job.status === 'paused' || job.pauseRequestId)) ||
					!job.notifiedAt,
			)
		)
			return [];

		return await Promise.all(
			group.map(async (job) => {
				if (job.status !== 'suspended' || job.pauseRequestId) return job;
				const row = await this.jobRepository.findById(job.id, {});
				const openSuspension = row && (await this.getOpenSuspension(row));
				if (!openSuspension) return job;
				const suspensionDto: AgentBuilderOpenSuspension = {
					runId: `${BACKGROUND_APPROVAL_RUN_PREFIX}${job.id}`,
					toolCallId: openSuspension.token,
					suspendPayload: openSuspension.pending.suspendPayload,
				};
				return {
					...job,
					...(openSuspension.kind === 'approval' && { approval: suspensionDto }),
					...(openSuspension.kind === 'userAction' && { userAction: suspensionDto }),
				};
			}),
		);
	}

	/**
	 * Cancel a job. A sub-agent row is claimed as cancelled first and its live
	 * run aborted second, so the aborted run's own settle write loses to the
	 * claim. Abort the local handle and relay to other mains, which may hold
	 * a resumed run. A workflow job stops its execution first instead; see
	 * `cancelWorkflowJob`.
	 */
	async cancel(
		parentThreadId: string,
		jobId: string,
		expected?: ExpectedBackgroundJobState,
		options: CancelOptions = {},
	): Promise<CancelBackgroundJobOutcome> {
		const [job] = await this.jobRepository.findByParentThread(parentThreadId, [jobId], {});
		return job ? await this.cancelJob(job, expected, options) : 'not-found';
	}

	/**
	 * Cancel a job for the user. The result is not marked as delivered, so the
	 * wake tells the parent agent that the user cancelled the job.
	 */
	async cancelForUser(
		parentAgentId: string,
		parentThreadId: string,
		jobId: string,
	): Promise<CancelBackgroundJobOutcome> {
		const job = await this.findJobOfThread(parentAgentId, parentThreadId, jobId);
		if (!job) return 'not-found';
		return await this.cancelJob(job, undefined, { wakeParent: true });
	}

	/** The job, when the agent started it on the thread. */
	async findJobOfThread(
		parentAgentId: string,
		parentThreadId: string,
		jobId: string,
	): Promise<AgentBackgroundJob | undefined> {
		const [job] = await this.jobRepository.findByParentThread(parentThreadId, [jobId], {});
		return job?.parentAgentId === parentAgentId ? job : undefined;
	}

	async cancelFromTool(
		parentThreadId: string,
		jobId: string,
		requester: AgentReviewRequester | undefined,
	): Promise<CancelBackgroundJobOutcome> {
		const [job] = await this.jobRepository.findByParentThread(parentThreadId, [jobId], {});
		if (!job) return 'not-found';
		if (job.kind === 'approval') {
			if (!job.parentRunId || !job.childExecutionId || !requester) return 'not-found';
			const status = await this.checkpointStorage.getStatus(job.parentRunId, job.parentAgentId);
			if (
				status.status === 'not-found' ||
				!status.checkpoint ||
				getBackgroundApproval(status.checkpoint, { includeClaimed: true })?.executionId !==
					job.childExecutionId
			)
				return 'not-found';
			const original = readReviewRequester(status.checkpoint.persistence);
			if (original?.id !== requester.id || original.source !== requester.source) return 'not-found';
			if (job.notifiedAt !== null || status.checkpoint.status !== 'suspended')
				return 'already-settled';

			// Claim the suspension before stopping the workflow. Stopping can trigger its resume hook.
			if (
				status.status === 'active' &&
				!(await this.expireBackgroundApproval(job, status.checkpoint))
			)
				return 'already-settled';
			const result = await this.cancelJob(job);
			await this.consumeCancelledApproval(job, job.childExecutionId);
			return status.status === 'active' ? 'cancelled' : result;
		}
		return await this.cancelJob(job);
	}

	private async cancelJob(
		job: AgentBackgroundJob,
		expected?: ExpectedBackgroundJobState,
		options: CancelOptions = {},
	): Promise<'cancelled' | 'already-settled'> {
		const { id: jobId } = job;
		if (job.status !== 'running' && job.status !== 'suspended' && job.status !== 'paused')
			return 'already-settled';

		if (job.kind === 'workflow' || job.kind === 'approval')
			return await this.cancelWorkflowJob(job, options);

		const claimed = await this.jobRepository.settleIfActive(
			jobId,
			{ status: 'cancelled' },
			expected,
			{},
		);
		if (!claimed) return 'already-settled';
		this.reportJobEnded({ ...job, status: 'cancelled', settledAt: new Date() });
		this.updateBroadcaster.notifyBackgroundJobsUpdated(job.parentAgentId, job.parentThreadId);

		const controller = this.abortControllers.get(jobId)?.controller;
		if (controller) {
			controller.abort();
			this.abortControllers.delete(jobId);
			this.localRunsChanged();
		}
		// publishCommand is a no-op outside queue mode.
		// The row is already claimed, so a relay failure must not become a tool error.
		try {
			await this.publisher.publishCommand({
				command: 'cancel-agent-background-job',
				payload: { jobId },
			});
		} catch (error) {
			this.logger.warn('Failed to relay background job cancellation', { jobId, error });
		}

		await this.clearChildCheckpoint(job);
		await this.reportCancel(job, options);
		return 'cancelled';
	}

	/** Stop the running approval of a parent run, for example when its checkpoint is discarded. */
	async cancelApprovalByExecutionId(
		executionId: string,
		parentAgentId: string,
		parentRunId: string,
	): Promise<void> {
		const job = await this.jobRepository.findRunningWorkflowJobByExecutionId(executionId, {});
		if (
			job?.kind !== 'approval' ||
			job.parentAgentId !== parentAgentId ||
			job.parentRunId !== parentRunId
		)
			return;
		await this.cancelWorkflowJob(job);
	}

	async cancelForParent(
		parentAgentId: string,
		parentThreadId: string,
		parentResourceId: string,
	): Promise<void> {
		await this.cancelChildren(parentAgentId, parentThreadId, parentResourceId);
	}

	/**
	 * Cancel every active job of the session. With `wakeParent`, as for a stop by the user, the
	 * results are not marked as delivered, so the wake tells the parent agent.
	 */
	async cancelForSession(
		parentAgentId: string,
		parentThreadId: string,
		options: CancelOptions = {},
	): Promise<void> {
		await this.cancelChildren(parentAgentId, parentThreadId, undefined, options);
	}

	requestCancelForSession(parentAgentId: string, parentThreadId: string): void {
		this.markPendingChildrenCancelled(parentAgentId, parentThreadId);
	}

	private async cancelChildren(
		parentAgentId: string,
		parentThreadId: string,
		parentResourceId?: string,
		options: CancelOptions = {},
	): Promise<void> {
		this.markPendingChildrenCancelled(parentAgentId, parentThreadId, parentResourceId, options);
		const jobs = await this.jobRepository.findByParentThread(parentThreadId, undefined, {});
		for (const job of jobs) {
			if (
				job.parentAgentId !== parentAgentId ||
				(parentResourceId !== undefined && job.parentResourceId !== parentResourceId)
			)
				continue;

			const { status } = job;
			const activeStatus = status === 'running' || status === 'suspended' ? status : undefined;
			if (job.kind === 'approval' && job.childExecutionId && job.notifiedAt === null) {
				// An approval that settled just before Stop may still be waiting to resume.
				const checkpointClosed = await this.closeBackgroundApprovalCheckpoint(job);
				if (activeStatus)
					await this.cancel(parentThreadId, job.id, { status: activeStatus }, options);
				if (checkpointClosed) {
					await this.consumeCancelledApproval(job, job.childExecutionId);
				}
			} else if ((job.kind === 'subagent' || job.kind === 'approval') && activeStatus) {
				await this.cancel(parentThreadId, job.id, { status: activeStatus }, options);
			}
		}
	}

	private async consumeCancelledApproval(
		job: AgentBackgroundJob,
		executionId: string,
	): Promise<void> {
		await this.jobRepository.consumeApprovalJob(executionId, {});
		this.updateBroadcaster.notifyBackgroundJobsUpdated(job.parentAgentId, job.parentThreadId);
	}

	private async closeBackgroundApprovalCheckpoint(job: AgentBackgroundJob): Promise<boolean> {
		if (!job.parentRunId) return false;
		const status = await this.checkpointStorage.getStatus(job.parentRunId, job.parentAgentId);
		if (status.status !== 'active') return true;
		// Foreground approvals still need the receipt to resume and close the wait.
		return await this.expireBackgroundApproval(job, status.checkpoint);
	}

	private async expireBackgroundApproval(
		job: AgentBackgroundJob,
		checkpoint: SerializableAgentState,
	): Promise<boolean> {
		if (!job.parentRunId || !job.childExecutionId) return false;
		if (getBackgroundApproval(checkpoint)?.executionId !== job.childExecutionId) return false;
		return await this.checkpointStorage.cancelSuspended(
			job.parentRunId,
			checkpoint,
			job.parentAgentId,
			{
				allowConcurrentTurn: true,
			},
		);
	}

	private markPendingChildrenCancelled(
		parentAgentId: string,
		parentThreadId: string,
		parentResourceId?: string,
		options: CancelOptions = {},
	): void {
		// A pending insert can finish after the query. Keep its cancellation intent until registration ends.
		for (const registration of this.pendingSubAgentJobs) {
			const { params } = registration;
			if (
				params.parentAgentId === parentAgentId &&
				params.parentThreadId === parentThreadId &&
				(parentResourceId === undefined || params.parentResourceId === parentResourceId)
			)
				// A stop by the user wins, so the parent hears about the job also when another cancel came first.
				registration.cancelRequest = {
					wakeParent: options.wakeParent || registration.cancelRequest?.wakeParent,
				};
		}
	}

	/** Call only after the write that settled the job, so the agent hears it once. */
	private reportJobEnded(job: AgentBackgroundJob) {
		const provider = this.systemAgents.get(job.parentAgentId);
		const userId = userIdFromSystemChatMemoryResourceId(job.parentResourceId);
		if (!provider?.onBackgroundJobEnded || !userId) return;
		try {
			provider.onBackgroundJobEnded({ userId, threadId: job.parentThreadId }, job);
		} catch (error) {
			this.logger.warn('Failed to report the end of a background job', { jobId: job.id, error });
		}
	}

	private async findJob(jobId: string): Promise<AgentBackgroundJob | null> {
		try {
			return await this.jobRepository.findById(jobId, {});
		} catch (error) {
			this.logger.warn('Failed to resolve background job update', { jobId, error });
			return null;
		}
	}

	private notifyJobUpdate(job: AgentBackgroundJob): void {
		try {
			this.updateBroadcaster.notifyBackgroundJobsUpdated(job.parentAgentId, job.parentThreadId);
		} catch (error) {
			this.logger.warn('Failed to notify background job update', { jobId: job.id, error });
		}
	}

	private async notifyJobUpdateById(jobId: string): Promise<void> {
		const job = await this.findJob(jobId);
		if (job) this.notifyJobUpdate(job);
	}

	private async requestWakeSafely(parentThreadId: string): Promise<void> {
		try {
			const { AgentWakeService } = await import('./agent-wake.service.js');
			await Container.get(AgentWakeService).requestWake(parentThreadId);
		} catch (error) {
			this.logger.warn('Failed to request a parent wake for a settled background job', {
				parentThreadId,
				error,
			});
		}
	}

	// Not main-only: in agent queue mode a background job runs on the agent
	// worker that ran the turn which started it.
	@OnPubSubEvent('cancel-agent-background-job')
	handleCancelRelay({ jobId }: { jobId: string }): void {
		const controller = this.abortControllers.get(jobId)?.controller;
		if (!controller) return;

		controller.abort();
		this.abortControllers.delete(jobId);
		this.localRunsChanged();
		this.logger.debug('Aborted background job after relayed cancellation', { jobId });
	}

	/**
	 * Resolve job rows that no live process will ever settle. Called from the
	 * interrupted-execution sweep; every write goes through the guarded settle,
	 * so overlapping sweeps on multiple mains converge on the first writer.
	 */
	async reconcile(signal?: AbortSignal): Promise<void> {
		if (signal?.aborted) return;
		for (const job of await this.jobRepository.findSettledSubAgentsWithCheckpoints({})) {
			if (signal?.aborted) return;
			await this.clearChildCheckpoint(job);
		}
		for (const job of await this.jobRepository.findRequestedPauses(undefined, {})) {
			if (signal?.aborted) return;
			if (job.status === 'suspended' && job.notifiedAt && job.timeoutAt) {
				if (
					(await this.executionRepository.findRunningByThread(job.parentThreadId, {})).length === 0
				)
					await this.releaseResumeReservations([job], job.timeoutAt);
			} else if (job.status === 'paused') {
				await this.retainLatestStopGroup(job);
			} else {
				await this.pause(job.id);
			}
		}
		if (signal?.aborted) return;
		await this.failJobsPastTimeout(signal);
		if (signal?.aborted) return;
		await this.pruneExpiredPausedJobs();
		if (signal?.aborted) return;
		await this.failOrphanedSubAgentJobs(
			await this.jobRepository.findRunningJobs('subagent', {}),
			signal,
		);
		if (signal?.aborted) return;
		await this.reconcileWorkflowJobs(signal);
	}

	/**
	 * Reconcile workflow outcomes and pending stops even when the feature flag
	 * is off. Jobs created while the flag was on must still settle.
	 */
	async reconcileWorkflowJobs(signal?: AbortSignal): Promise<void> {
		if (signal?.aborted) return;
		for (const job of await this.jobRepository.findUnconsumedApprovalsPastTimeout(new Date(), {})) {
			if (signal?.aborted) return;
			try {
				await this.expireApprovalJob(job);
			} catch (error) {
				this.logger.warn('Failed to expire an approval request', { jobId: job.id, error });
			}
		}
		if (signal?.aborted) return;
		const jobs = [
			...(await this.jobRepository.findRunningJobs('workflow', {})),
			...(await this.jobRepository.findRunningJobs('approval', {})),
		];
		await this.settleFinishedWorkflowJobs(jobs, signal);
		await this.reconcileSettledApprovals({ signal });
		for (const job of jobs) {
			if (signal?.aborted) return;
			if (!job.pauseRequestId) continue;
			try {
				await this.cancelWorkflowJob(job);
			} catch (error) {
				this.logger.warn('Failed to finish a requested workflow stop', { jobId: job.id, error });
			}
		}

		if (signal?.aborted) return;
		await this.jobRepository.deleteSettledBefore(
			new Date(Date.now() - SETTLED_JOB_RETENTION_MS),
			{},
		);
	}

	async consumeSettledApprovals(parentRunId: string, parentAgentId: string): Promise<void> {
		const checkpoint = await this.checkpointStorage.getStatus(parentRunId, parentAgentId);
		// A missing checkpoint can mean that the first suspension has not been saved yet.
		if (checkpoint.status === 'not-found') return;
		// A running step checkpoint means the run is between steps. The suspension
		// that a settled approval waits for is not saved yet, so the missing
		// pending call below must not read as consumed.
		if (checkpoint.status === 'active' && checkpoint.checkpoint.status !== 'suspended') return;
		for (const job of await this.jobRepository.findUnconsumedSettledApprovals(
			{
				runId: parentRunId,
				agentId: parentAgentId,
			},
			{},
		)) {
			if (
				job.parentRunId !== parentRunId ||
				job.parentAgentId !== parentAgentId ||
				!job.childExecutionId
			)
				continue;
			if (checkpoint.status === 'active') {
				const pending = Object.values(checkpoint.checkpoint.pendingToolCalls);
				if (
					pending.some(
						(call) =>
							call.suspended &&
							isRecord(call.continuation) &&
							call.continuation.__agentDecisionWorkflow === true &&
							call.continuation.executionId === job.childExecutionId,
					)
				)
					continue;
			}
			await this.jobRepository.consumeApprovalJob(job.childExecutionId, {});
		}
	}

	async reconcileSettledApprovals({
		signal,
		threadId,
	}: { signal?: AbortSignal; threadId?: string } = {}): Promise<void> {
		const jobs = await this.jobRepository.findUnconsumedSettledApprovals(
			threadId ? { threadId } : undefined,
			{},
		);
		for (const job of jobs) {
			if (signal?.aborted) return;
			if (!job.childExecutionId || !job.parentRunId) continue;
			try {
				const execution = await this.executionPersistence.findSingleExecution(
					job.childExecutionId,
					{ includeData: true, unflattenData: true },
				);
				const parent = execution?.data.parentAgentRun;
				if (
					!parent ||
					parent.agentId !== job.parentAgentId ||
					parent.runId !== job.parentRunId ||
					parent.threadId !== job.parentThreadId
				)
					continue;
				await this.consumeSettledApprovals(parent.runId, parent.agentId);
				const checkpoint = await this.checkpointStorage.getStatus(parent.runId, parent.agentId);
				if (
					checkpoint.status !== 'active' ||
					checkpoint.checkpoint.status !== 'suspended' ||
					!checkpoint.checkpoint.pendingToolCalls[parent.toolCallId]
				)
					continue;
				const { AgentWorkflowToolResumeService } = await import(
					'../agent-workflow-tool-resume.service.js'
				);
				await Container.get(AgentWorkflowToolResumeService).resumeIfSuspended(
					parent,
					execution.status,
				);
			} catch (error) {
				this.logger.warn('Failed to reconcile an approval result', { jobId: job.id, error });
			}
		}
	}

	/** Stop expired waits and use the existing workflow continuation path. */
	async expireApprovalJob(
		job: AgentBackgroundJob,
		options: { resumeAgent?: boolean } = {},
	): Promise<void> {
		if (!hasApprovalExpired(job) || (job.status !== 'running' && job.status !== 'failed')) return;
		const finished = await this.findDecisionFinishedInTime(job);
		if (finished) {
			await this.settleFinishedWorkflowJob(finished.job, finished.status, finished.stoppedAt);
			return;
		}
		await this.stopWorkflowJobExecution(job);
		await this.settle(
			job.id,
			{ status: 'failed', error: APPROVAL_EXPIRED_ERROR },
			{ status: 'running', timeoutAt: job.timeoutAt },
		);
		const settled = await this.jobRepository.findById(job.id, {});
		if (settled?.status !== 'failed' || settled.error !== APPROVAL_EXPIRED_ERROR) return;
		if (options.resumeAgent === false) return;
		if (!job.childExecutionId) return;
		const execution = await this.executionPersistence.findSingleExecution(job.childExecutionId, {
			includeData: true,
			unflattenData: true,
		});
		if (!execution) return;
		const agentRun = execution.data.parentAgentRun;
		if (
			!agentRun ||
			agentRun.agentId !== job.parentAgentId ||
			agentRun.runId !== job.parentRunId ||
			agentRun.threadId !== job.parentThreadId
		)
			return;
		const checkpoint = await this.checkpointStorage.getStatus(agentRun.runId, agentRun.agentId);
		if (checkpoint.status !== 'active') {
			await this.jobRepository.consumeApprovalJob(job.childExecutionId, {});
			return;
		}
		const { AgentWorkflowToolResumeService } = await import(
			'../agent-workflow-tool-resume.service.js'
		);
		await Container.get(AgentWorkflowToolResumeService).resumeIfSuspended(
			agentRun,
			execution.status,
		);
	}

	/**
	 * Stop the execution first, then claim the row. A workflow job has no
	 * timeout, so a row claimed before a failed stop would tell the model the
	 * workflow stopped while it keeps waiting. An unexpected stop failure is
	 * rethrown with the row still running, so the cancel can be retried. An
	 * execution that already finished (or is gone) is left to reconciliation,
	 * which records its real outcome.
	 */
	private async cancelWorkflowJob(
		job: AgentBackgroundJob,
		options: CancelOptions = {},
	): Promise<'cancelled' | 'already-settled'> {
		if (!(await this.stopWorkflowJobExecution(job))) {
			if (job.pauseRequestId || job.kind === 'approval')
				await this.settleFinishedWorkflowJobs([job]);
			return 'already-settled';
		}

		if (job.pauseRequestId) {
			await this.settle(job.id, {
				status: 'cancelled',
				result: job.childExecutionId
					? (await this.loadExecutionOutput(job, job.childExecutionId, 'cancelled', true)).result
					: null,
			});
			return 'cancelled';
		}

		// The stopped execution's settle hook may have written `cancelled` first;
		// either way the job is cancelled.
		const settled = await this.jobRepository.settleIfActive(
			job.id,
			{ status: 'cancelled' },
			undefined,
			{},
		);
		if (settled) {
			this.reportJobEnded({ ...job, status: 'cancelled', settledAt: new Date() });
			this.updateBroadcaster.notifyBackgroundJobsUpdated(job.parentAgentId, job.parentThreadId);
		}
		// Reconciliation still needs the receipt to close a suspended approval call.
		if (job.kind !== 'approval') await this.reportCancel(job, options);
		return 'cancelled';
	}

	/**
	 * A cancel that the parent did not ask for, such as one from the user, wakes it.
	 * Otherwise the parent already knows, so the result is marked as delivered.
	 */
	private async reportCancel(job: AgentBackgroundJob, options: CancelOptions): Promise<void> {
		if (options.wakeParent) await this.requestWakeSafely(job.parentThreadId);
		else await this.consumeCancelledMail(job.parentThreadId, job.id);
	}

	/**
	 * Mark the cancellation result as delivered after the child stops.
	 * If this write fails, a later wake can repeat the result.
	 */
	private async consumeCancelledMail(parentThreadId: string, jobId: string): Promise<void> {
		try {
			await this.consumeMail(parentThreadId, [jobId]);
		} catch (error) {
			this.logger.warn('Failed to mark the cancelled job result as delivered', { jobId, error });
		}
	}

	/**
	 * Settle running workflow jobs whose execution already reached a terminal
	 * state — the settle hook never ran (crash) or lost the registration race.
	 * A completed execution's output is read back from the executions table so
	 * whichever writer wins the guarded settle carries the result. An execution
	 * that no longer exists was hard-deleted per the workflow's save settings,
	 * which seals the outcome as unknowable — the job fails with wording that
	 * says so. Returns whether any row was settled.
	 */
	private async settleFinishedWorkflowJobs(
		jobs: AgentBackgroundJob[],
		signal?: AbortSignal,
	): Promise<boolean> {
		const candidates = jobs.filter(
			(job): job is AgentBackgroundJob & { childExecutionId: string } =>
				(job.kind === 'workflow' || job.kind === 'approval') &&
				job.status === 'running' &&
				job.childExecutionId !== null,
		);
		if (candidates.length === 0) return false;

		let statuses: Map<string, ExecutionStatus>;
		try {
			const rows = await this.executionPersistence.findStatusesByIds(
				candidates.map((job) => job.childExecutionId),
			);
			statuses = new Map(rows.map((row) => [row.id, row.status]));
		} catch (error) {
			this.logger.error('Failed to read execution statuses for workflow background jobs', {
				error,
			});
			return false;
		}

		let settledAny = false;
		for (const job of candidates) {
			if (signal?.aborted) break;
			settledAny =
				(await this.settleFinishedWorkflowJob(job, statuses.get(job.childExecutionId))) ||
				settledAny;
		}

		return settledAny;
	}

	/** Read retained output when the execution data is not in memory. */
	private async loadExecutionOutput(
		job: AgentBackgroundJob,
		executionId: string,
		status: AgentBackgroundJobSettlement['status'],
		allOutputs = false,
	): Promise<{ result: string | null } & JobOutputFiles> {
		// A failed data read must not block the settle: workflow jobs have no
		// timeout, so a row skipped here could stay running forever.
		try {
			const execution = await this.executionPersistence.findSingleExecution(executionId, {
				includeData: true,
				unflattenData: true,
			});

			const runData = execution?.data?.resultData?.runData;
			if (!runData) return { result: null, ...NO_OUTPUT_FILES };
			if (job.kind === 'approval') {
				const { collectAgentDecision } = await import('../approval/decision-result.js');
				return {
					result: JSON.stringify(
						collectAgentDecision(runData, execution?.workflowData.connections),
					),
					...NO_OUTPUT_FILES,
				};
			}

			return {
				result: serializeWorkflowJobResult(collectResultData(runData, allOutputs)),
				...(status === 'completed'
					? await this.storeOutputFiles(job, runData, execution.data?.binaryDataAccess)
					: NO_OUTPUT_FILES),
			};
		} catch (error) {
			this.logger.warn('Failed to read a finished execution’s data for its job result', {
				executionId,
				error: error instanceof Error ? error.message : String(error),
			});
			return { result: null, ...NO_OUTPUT_FILES };
		}
	}

	private async failJobsPastTimeout(signal?: AbortSignal): Promise<void> {
		const timedOut = await this.jobRepository.findActivePastTimeout(new Date(), {});
		for (const job of timedOut) {
			if (signal?.aborted) return;
			if (job.kind === 'approval') continue;
			if (job.status !== 'running' && job.status !== 'suspended') continue;
			if (job.status === 'suspended' && job.pauseRequestId && job.notifiedAt && job.timeoutAt) {
				await this.releaseResumeReservations([job], job.timeoutAt);
				continue;
			}
			if (job.status === 'running' && (await this.suspend(job.id))) continue;
			// Settle first so the timeout is recorded as the reason — an abort-first
			// order would race the aborted run's own settle write. Grab the handle
			// before settle drops it from the map.
			const controller =
				job.status === 'running' ? this.abortControllers.get(job.id)?.controller : undefined;
			let abort = true;

			try {
				const kind =
					job.status === 'suspended' ? (await this.getOpenSuspension(job))?.kind : undefined;
				const settled = await this.settle(
					job.id,
					{
						status: 'failed',
						error:
							job.status === 'suspended'
								? expiredMessage(kind)
								: `Timed out after ${Math.round(SUB_AGENT_BACKGROUND_TIMEOUT_MS / 60_000)} minutes`,
					},
					{ status: job.status, timeoutAt: job.timeoutAt },
				);
				abort = settled;
				if (settled) {
					this.logger.debug('Failed background job past its timeout', { jobId: job.id });
				}
			} catch (error) {
				this.logger.error('Failed to settle background job past its timeout', {
					jobId: job.id,
					error,
				});
			} finally {
				// The job is past its timeout either way — one failing settle write
				// must not leave this run alive or starve the rest of the batch.
				if (abort) controller?.abort();
			}
		}
	}

	/**
	 * Fail running sub-agent jobs whose child execution already ended in
	 * `interrupted` or `error` while no live handle exists in this process —
	 * the spawning process died before settling. Early detection; the timeout
	 * would also catch these. Returns whether any row was settled.
	 */
	private async failOrphanedSubAgentJobs(
		jobs: AgentBackgroundJob[],
		signal?: AbortSignal,
	): Promise<boolean> {
		const orphans = jobs.flatMap((job) =>
			job.kind === 'subagent' &&
			job.status === 'running' &&
			job.childThreadId !== null &&
			!this.abortControllers.has(job.id)
				? [{ job, childThreadId: job.childThreadId }]
				: [],
		);
		if (orphans.length === 0) return false;

		const statuses = await this.executionRepository.findLatestStatusesByThreadIds(
			orphans.map(({ childThreadId }) => childThreadId),
			{ includeTimeline: false },
		);
		let settledAny = false;
		for (const { job, childThreadId } of orphans) {
			if (signal?.aborted) break;
			const childStatus = statuses.get(childThreadId)?.status;
			if (childStatus !== 'running' && (await this.suspend(job.id))) {
				settledAny = true;
				continue;
			}
			if (childStatus !== 'interrupted' && childStatus !== 'error') continue;
			const settled = await this.settle(
				job.id,
				{
					status: 'failed',
					error: `Sub-agent run ended with status "${childStatus}" and its result was not recovered`,
				},
				{ status: 'running', timeoutAt: job.timeoutAt },
			);
			settledAny ||= settled;
		}
		return settledAny;
	}

	private async stopWorkflowJobExecution(job: AgentBackgroundJob): Promise<boolean> {
		if (job.childExecutionId === null || job.workflowId === null) return true;
		// Lazy: ExecutionService is a heavy dependency this service otherwise
		// never needs — workers load this class for the settle path alone.
		const { ExecutionService } = await import('@/executions/execution.service.js');
		const { MissingExecutionStopError } = await import('@/errors/missing-execution-stop.error.js');
		try {
			await Container.get(ExecutionService).stop(job.childExecutionId, [job.workflowId]);
		} catch (error) {
			if (error instanceof MissingExecutionStopError || error instanceof WorkflowOperationError) {
				this.logger.debug('Workflow job execution was already beyond stopping', {
					jobId: job.id,
					executionId: job.childExecutionId,
				});
				return false;
			}

			this.logger.error('Failed to stop a workflow job execution — it may still be running', {
				jobId: job.id,
				executionId: job.childExecutionId,
				error: error instanceof Error ? error.message : String(error),
			});

			throw error;
		}
		return true;
	}

	/**
	 * A decision can finish before its deadline while its settle hook is lost,
	 * for example in a crash. Returns the execution outcome in that case.
	 */
	private async findDecisionFinishedInTime(job: AgentBackgroundJob) {
		const { childExecutionId, timeoutAt } = job;
		if (job.kind !== 'approval' || job.status !== 'running' || !childExecutionId || !timeoutAt)
			return undefined;
		const execution = await this.executionPersistence.findSingleExecution(childExecutionId);
		if (!execution?.stoppedAt || !isTerminalExecutionStatus(execution.status)) return undefined;
		const stoppedAt = new Date(execution.stoppedAt);
		// An invalid date gives NaN, which fails this check.
		if (!(stoppedAt.getTime() < timeoutAt.getTime())) return undefined;
		return { job: { ...job, childExecutionId }, status: execution.status, stoppedAt };
	}

	/** `settledAt` is the execution end time of a decision that finished before its deadline. */
	private async settleFinishedWorkflowJob(
		job: AgentBackgroundJob & { childExecutionId: string },
		executionStatus: ExecutionStatus | undefined,
		settledAt?: Date,
	): Promise<boolean> {
		const executionId = job.childExecutionId;
		try {
			if (!settledAt && hasApprovalExpired(job)) {
				await this.expireApprovalJob(job);
				return true;
			}
			if (executionStatus === undefined) {
				return await this.settle(job.id, {
					status: 'failed',
					error: EXECUTION_OUTCOME_UNKNOWN_ERROR,
				});
			}
			if (!isTerminalExecutionStatus(executionStatus)) return false;
			const status = settlementStatusForExecution(executionStatus);
			const output =
				status === 'completed' || job.pauseRequestId
					? await this.loadExecutionOutput(job, executionId, status, Boolean(job.pauseRequestId))
					: { result: null, ...NO_OUTPUT_FILES };
			const settled = await this.settle(job.id, {
				status,
				...output,
				error: executionStatus === 'success' ? null : `Execution ${executionStatus}`,
				...(settledAt && { settledAt }),
			});
			if (!settled) await this.deleteUnusedFiles(job.id, output.files);
			return settled;
		} catch (error) {
			this.logger.error('Failed to reconcile workflow background job', {
				jobId: job.id,
				executionId,
				error,
			});
			return false;
		}
	}
}

/**
 * The name of the tool that a call runs. A call through the tool catalog is stored as
 * `call_tool`, with the name of the tool it runs in its input.
 */
function calledToolName({ toolName, input }: { toolName: string; input: unknown }): string {
	if (toolName !== TOOL_CATALOG_CALL_TOOL_NAME) return toolName;
	return isRecord(input) && typeof input.tool === 'string' ? input.tool : toolName;
}
