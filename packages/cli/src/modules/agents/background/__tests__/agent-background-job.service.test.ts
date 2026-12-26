import type { AgentPlanRepository } from '@/modules/agents/repositories/agent-plan.repository';
import type { Logger } from '@n8n/backend-common';
import type { AgentsConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import type { IExecutionResponse } from '@n8n/db';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { Mock } from 'vitest';
import { createRunExecutionData, WorkflowOperationError } from 'n8n-workflow';
import type { IDataObject, ITaskData } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { AgentExecutionThreadRepository } from '@/modules/agents/repositories/agent-execution-thread.repository';
import type { ExecutionPersistence } from '@/executions/execution-persistence';
import { ExecutionService } from '@/executions/execution.service';
import type { EventService, Publisher } from '@n8n/backend-services';

import type { N8NCheckpointStorage } from '../../integrations/n8n-checkpoint-storage';
import type { AgentBackgroundJob } from '../../entities/agent-background-job.entity';
import { AgentWorkflowToolResumeService } from '../../agent-workflow-tool-resume.service';
import { encodeReviewRequester } from '../../approval/review-requester';
import { APPROVAL_EXPIRED_ERROR } from '../../approval/approval-expiry';
import type { AgentExecutionUpdateBroadcaster } from '../../agent-execution-update-broadcaster';
import { AgentChatExecutionService } from '../../agent-chat-execution.service';
import type {
	AgentBackgroundJobRepository,
	ExpectedBackgroundJobState,
} from '../../repositories/agent-background-job.repository';
import type { AgentExecutionRepository } from '../../repositories/agent-execution.repository';
import type { AgentMessageRepository } from '../../repositories/agent-message.repository';
import type { AgentFileBridge } from '../../agent-file-bridge.service';
import type { SystemAgentRegistry } from '../../system-agents/system-agent-registry';
import type { SystemAgentProvider } from '../../system-agents/system-agent.types';
import type { AgentMessageEntity } from '../../entities/agent-message.entity';
import type { AgentExecution } from '../../entities/agent-execution.entity';
import {
	AgentBackgroundJobService,
	EXPIRED_BACKGROUND_CHECKPOINT_ERROR,
	MAX_RUNNING_JOBS_PER_THREAD,
	SETTLED_JOB_RETENTION_MS,
	SUB_AGENT_BACKGROUND_TIMEOUT_MS,
	WORKFLOW_JOB_RESULT_MAX_CHARS,
	serializeWorkflowJobResult,
	settlementStatusForExecution,
} from '../agent-background-job.service';
import { AgentWakeService } from '../agent-wake.service';

function makeWorkflowJob(overrides: Partial<AgentBackgroundJob> = {}): AgentBackgroundJob {
	return makeJob({
		id: 'wf-job-1',
		kind: 'workflow',
		subAgentId: null,
		childThreadId: null,
		childExecutionId: 'exec-1',
		workflowId: 'workflow-1',
		timeoutAt: null,
		...overrides,
	});
}

function makeJob(overrides: Partial<AgentBackgroundJob> = {}): AgentBackgroundJob {
	return {
		id: 'job-1',
		kind: 'subagent',
		status: 'running',
		parentAgentId: 'agent-1',
		parentThreadId: 'thread-1',
		parentResourceId: 'draft-chat:user-1',
		parentPrincipalHash: 'principal-hash',
		title: 'research',
		subAgentId: 'sub-1',
		childThreadId: 'child-thread-1',
		childExecutionId: null,
		workflowId: null,
		timeoutAt: new Date(Date.now() + SUB_AGENT_BACKGROUND_TIMEOUT_MS),
		result: null,
		error: null,
		settledAt: null,
		notifiedAt: null,
		createdAt: new Date(),
		updatedAt: new Date(),
		...overrides,
	} as AgentBackgroundJob;
}

function setup(options: { backgroundTasksEnabled?: boolean } = {}) {
	const jobRepository = mock<AgentBackgroundJobRepository>();
	const checkpointStorage = mock<N8NCheckpointStorage>();
	const executionRepository = mock<AgentExecutionRepository>();
	const messageRepository = mock<AgentMessageRepository>();
	const fileBridge = mock<AgentFileBridge>();
	const executionPersistence = mock<ExecutionPersistence>();
	const publisher = mock<Publisher>();
	const eventService = mock<EventService>();
	const logger = mock<Logger>();
	const updateBroadcaster = mock<AgentExecutionUpdateBroadcaster>();
	const agentsConfig = mock<AgentsConfig>({
		backgroundTasksEnabled: options.backgroundTasksEnabled ?? false,
		planToolsEnabled: false,
		checkpointTtlSeconds: 96 * 3600,
	});
	(logger.scoped as Mock).mockReturnValue(logger);

	jobRepository.insertSubAgentJobIfCapacity.mockResolvedValue(true);
	jobRepository.insertWorkflowJobOrGetExisting.mockResolvedValue({ inserted: true });
	jobRepository.settleIfActive.mockResolvedValue(true);
	jobRepository.findByParentThread.mockResolvedValue([]);
	jobRepository.findGroupCandidates.mockResolvedValue([]);
	jobRepository.findRunningJobs.mockResolvedValue([]);
	jobRepository.findActivePastTimeout.mockResolvedValue([]);
	jobRepository.findUnconsumedApprovalsPastTimeout.mockResolvedValue([]);
	jobRepository.findUnconsumedSettledApprovals.mockResolvedValue([]);
	jobRepository.findSettledSubAgentsWithCheckpoints.mockResolvedValue([]);
	jobRepository.findRequestedPauses.mockResolvedValue([]);
	jobRepository.findPausedWithoutCheckpoint.mockResolvedValue([]);
	jobRepository.retainLatestStopGroup.mockResolvedValue([]);
	jobRepository.reservePausedGroup.mockResolvedValue('reserved');
	executionRepository.findRunningByThread.mockResolvedValue([]);
	executionRepository.findLatestStatusesByThreadIds.mockResolvedValue(new Map());

	const cancellation = mock<AgentExecutionThreadRepository>();
	const plans = mock<AgentPlanRepository>();
	const systemAgents = mock<SystemAgentRegistry>();
	const service = new AgentBackgroundJobService(
		cancellation,
		jobRepository,
		executionRepository,
		executionPersistence,
		publisher,
		logger,
		agentsConfig,
		updateBroadcaster,
		checkpointStorage,
		messageRepository,
		plans,
		fileBridge,
		eventService,
		systemAgents,
	);
	cancellation.findProjectId.mockResolvedValue('project-1');

	return {
		plans,
		service,
		cancellation,
		threadRepository: cancellation,
		fileBridge,
		checkpointStorage,
		jobRepository,
		executionRepository,
		messageRepository,
		executionPersistence,
		publisher,
		logger,
		updateBroadcaster,
		eventService,
		systemAgents,
	};
}

const registerParams = {
	id: 'job-1',
	parentAgentId: 'agent-1',
	parentThreadId: 'thread-1',
	parentResourceId: 'draft-chat:user-1',
	parentPrincipalHash: 'principal-hash',
	title: 'research',
	subAgentId: 'sub-1',
	childThreadId: 'child-thread-1',
};

describe('markMailConsumed', () => {
	afterEach(() => Container.reset());

	it.each([true, false])(
		'defers delivery status only while a wake is active (%s)',
		async (active) => {
			const { service, jobRepository } = setup({ backgroundTasksEnabled: true });
			const wakeService = mock<AgentWakeService>();
			wakeService.isWakeActive.mockReturnValue(active);
			Container.set(AgentWakeService, wakeService);
			jobRepository.markMailConsumed.mockResolvedValue(1);

			const count = await service.markMailConsumed('thread-1', ['job-1']);

			expect(wakeService.isWakeActive).toHaveBeenCalledWith('thread-1');
			expect(count).toBe(active ? 0 : 1);
			if (active) expect(jobRepository.markMailConsumed).not.toHaveBeenCalled();
			else
				expect(jobRepository.markMailConsumed).toHaveBeenCalledWith(
					'thread-1',
					['job-1'],
					false,
					{},
				);
		},
	);
});

describe('user pause', () => {
	it.each([{ jobIds: [] }, { jobIds: ['job-1'] }])(
		'keeps the captured Stop selection $jobIds',
		async ({ jobIds }) => {
			const { service, jobRepository } = setup();

			await service.requestPause('agent-1', 'thread-1', 'draft-chat:user-1', 'stop-1', jobIds);

			expect(jobRepository.requestPauseForCapturedJobs).toHaveBeenCalledExactlyOnceWith(
				'agent-1',
				'thread-1',
				'draft-chat:user-1',
				'stop-1',
				jobIds,
				{},
			);
			expect(jobRepository.requestPauseForActiveJobs).not.toHaveBeenCalled();
		},
	);

	afterEach(() => Container.reset());

	it('attempts every selected workflow and keeps a failed cancellation available for retry', async () => {
		const { service, jobRepository, executionPersistence } = setup();
		const first = makeWorkflowJob({ pauseRequestId: 'stop-1' });
		const second = makeWorkflowJob({
			id: 'wf-job-2',
			childExecutionId: 'exec-2',
			pauseRequestId: 'stop-1',
		});
		const child = makeJob({ status: 'suspended', pauseRequestId: 'stop-1' });
		const jobs = [first, second, child];
		jobRepository.findByParentThread.mockResolvedValue([
			...jobs,
			makeWorkflowJob({ id: 'later', childExecutionId: 'later-execution' }),
			makeWorkflowJob({
				id: 'other-author',
				childExecutionId: 'other-execution',
				parentResourceId: 'draft-chat:other',
				pauseRequestId: 'other-stop',
			}),
		]);
		jobRepository.findById.mockImplementation(
			async (id) => jobs.find((job) => job.id === id) ?? null,
		);
		jobRepository.settleIfActive.mockImplementation(async (id, settlement) => {
			Object.assign(jobs.find((job) => job.id === id)!, settlement);
			return true;
		});
		const pause = vi.spyOn(service, 'pause').mockResolvedValue(true);
		const executionService = mock<ExecutionService>();
		executionService.stop.mockRejectedValueOnce(new Error('Stop failed'));
		Container.set(ExecutionService, executionService);
		executionPersistence.findSingleExecution.mockResolvedValue({
			data: {
				resultData: {
					runData: {
						Send: [{ data: { main: [[{ json: { sent: true } }]] } }],
						Wait: [{ data: { main: [[]] } }],
					},
				},
			},
		} as never);

		await expect(service.requestPause('agent-1', 'thread-1', 'draft-chat:user-1')).rejects.toThrow(
			'Stop failed',
		);
		expect(executionService.stop.mock.calls).toEqual([
			['exec-1', ['workflow-1']],
			['exec-2', ['workflow-1']],
		]);
		expect(jobRepository.requestPauseForActiveJobs.mock.invocationCallOrder[0]).toBeLessThan(
			executionService.stop.mock.invocationCallOrder[0],
		);
		expect(pause).toHaveBeenCalledWith(child.id);
		expect(first).toMatchObject({ status: 'running', pauseRequestId: 'stop-1', notifiedAt: null });
		expect(second).toMatchObject({
			status: 'cancelled',
			result: '{"Send":[{"sent":true}]}',
			notifiedAt: null,
		});
		expect(jobRepository.markMailConsumed).not.toHaveBeenCalled();

		await service.requestPause('agent-1', 'thread-1', 'draft-chat:user-1');
		expect(executionService.stop).toHaveBeenCalledTimes(3);
		expect(executionService.stop).toHaveBeenLastCalledWith('exec-1', ['workflow-1']);
		expect(first.status).toBe('cancelled');
	});

	it.each(['success', 'error'] as const)(
		'keeps a workflow outcome that reaches %s before cancellation',
		async (status) => {
			const { service, jobRepository, executionPersistence } = setup();
			const job = makeWorkflowJob({ pauseRequestId: 'stop-1' });
			jobRepository.findByParentThread.mockResolvedValue([job]);
			const executionService = mock<ExecutionService>();
			executionService.stop.mockRejectedValue(new WorkflowOperationError('Already finished'));
			Container.set(ExecutionService, executionService);
			executionPersistence.findStatusesByIds.mockResolvedValue([{ id: 'exec-1', status }]);

			await service.requestPause('agent-1', 'thread-1', 'draft-chat:user-1');

			expect(jobRepository.settleIfActive).toHaveBeenCalledExactlyOnceWith(
				job.id,
				expect.objectContaining({ status: status === 'success' ? 'completed' : 'failed' }),
				undefined,
				{},
			);
			expect(jobRepository.markMailConsumed).not.toHaveBeenCalled();
		},
	);

	it.each([
		{
			name: 'a retained checkpoint',
			checkpoint: true,
			active: false,
			status: 'running',
			expected: 'running',
		},
		{
			name: 'an active child',
			checkpoint: false,
			active: true,
			status: 'running',
			expected: 'running',
		},
		{
			name: 'an already paused job',
			checkpoint: false,
			active: false,
			status: 'paused',
			expected: 'paused',
		},
		{
			name: 'a lost checkpoint',
			checkpoint: false,
			active: false,
			status: 'running',
			expected: 'failed',
		},
	] as const)(
		'handles $name when a paused result cannot be recorded',
		async ({ checkpoint, active, status, expected }) => {
			const { service, jobRepository, executionRepository, checkpointStorage } = setup();
			const job = makeJob({ status, pauseRequestId: 'stop-1' });
			vi.spyOn(service, 'suspend').mockResolvedValue(false);
			vi.spyOn(service, 'getCheckpoint').mockResolvedValue(checkpoint ? mock() : undefined);
			executionRepository.existsRunningByThread.mockResolvedValue(active);
			jobRepository.findById.mockResolvedValue(job);
			jobRepository.settleIfActive.mockImplementation(async (_id, settlement) => {
				job.status = settlement.status;
				job.error = settlement.error ?? null;
				return true;
			});

			await service.settlePausedSubAgent(job.id, { status: 'running' });

			expect(job.status).toBe(expected);
			expect(job.error).toBe(expected === 'failed' ? EXPIRED_BACKGROUND_CHECKPOINT_ERROR : null);
			expect(checkpointStorage.deleteDelegatedForThread.mock.calls.length).toBe(
				expected === 'failed' ? 1 : 0,
			);
		},
	);

	it.each<{
		name: string;
		job?: Partial<AgentBackgroundJob>;
		receivedAt?: number;
		execution?: Partial<AgentExecution>;
		input?: Partial<AgentMessageEntity>;
		admission?: 'limit-reached';
		planStop?: boolean;
		expected: 'stopping' | 'ready' | 'unavailable' | 'limit-reached';
	}>([
		{
			name: 'a running job',
			job: { status: 'running', notifiedAt: null },
			expected: 'stopping',
		},
		{ name: 'an unreported pause', job: { notifiedAt: null }, expected: 'stopping' },
		{ name: 'input received before the report', receivedAt: 1000, expected: 'stopping' },
		{ name: 'input received after the report', expected: 'ready' },
		{
			name: 'Continue queued after a plan stop and before its report',
			receivedAt: 1000,
			planStop: true,
			expected: 'ready',
		},
		{
			name: 'a cancelled workflow after its report',
			job: {
				kind: 'workflow',
				status: 'cancelled',
				workflowId: 'workflow-1',
				childExecutionId: 'exec-1',
			},
			expected: 'ready',
		},
		{
			name: 'a cancelled workflow before its report',
			job: { kind: 'workflow', status: 'cancelled', notifiedAt: null },
			expected: 'stopping',
		},
		{
			name: 'a workflow Continue queued before the report',
			job: { kind: 'workflow', status: 'cancelled' },
			receivedAt: 1000,
			execution: { startedAt: new Date(4000) },
			expected: 'stopping',
		},
		{ name: 'too few active slots', admission: 'limit-reached', expected: 'limit-reached' },
		{
			name: 'a resume reservation from an earlier parent turn',
			job: { status: 'suspended', updatedAt: new Date(2500) },
			execution: { startedAt: new Date(4000) },
			expected: 'ready',
		},
		{
			name: 'a resume reservation from the current parent turn',
			job: { status: 'suspended', updatedAt: new Date(4500) },
			execution: { startedAt: new Date(4000) },
			expected: 'stopping',
		},
		{
			name: 'a finished parent execution',
			execution: { status: 'success' },
			expected: 'unavailable',
		},
		{
			name: 'a parent execution in another thread',
			execution: { threadId: 'other-thread' },
			expected: 'unavailable',
		},
		{
			name: 'only hidden input',
			input: { origin: { source: null, hidden: true } },
			expected: 'unavailable',
		},
		{
			name: 'input from another resource',
			input: { resourceId: 'draft-chat:other' },
			expected: 'unavailable',
		},
	])(
		'returns $expected for $name',
		async ({
			job: jobOverrides,
			receivedAt = 3000,
			execution,
			input,
			admission,
			expected,
			planStop,
		}) => {
			const { service, jobRepository, executionRepository, messageRepository, cancellation } =
				setup();

			if (planStop)
				cancellation.findTaskStop.mockResolvedValue({
					threadId: 'thread-1',
					planId: null,
					requestedAt: new Date().toISOString(),
					generation: { jobIds: [], threadIds: [], executionIds: [] },
					failures: [],
					pause: { id: 'plan-stop', reportedAt: new Date().toISOString() },
				});

			const job = makeJob({
				status: 'paused',
				pauseRequestId: 'stop-1',
				notifiedAt: new Date(2000),
				...jobOverrides,
			});
			jobRepository.findRequestedPauses.mockResolvedValue([job]);
			jobRepository.releasePausedResume.mockImplementation(async () => {
				job.status = 'paused';
				job.timeoutAt = null;
				return true;
			});
			jobRepository.findByParentThread.mockResolvedValue([
				job,
				makeJob({
					id: 'other-job',
					parentResourceId: 'draft-chat:other',
					pauseRequestId: 'stop-2',
				}),
			]);
			executionRepository.findExecution.mockResolvedValue(
				mock<AgentExecution>({ threadId: 'thread-1', status: 'running', ...execution }),
			);
			messageRepository.findExecutionInputs.mockResolvedValue(
				new Map([
					[
						'execution-1',
						[
							mock<AgentMessageEntity>({
								role: 'user',
								origin: null,
								threadId: 'thread-1',
								resourceId: 'draft-chat:user-1',
								createdAt: new Date(receivedAt),
								...input,
							}),
						],
					],
				]),
			);
			if (admission) jobRepository.reservePausedGroup.mockResolvedValue(admission);
			const result = await service.preparePausedResume(
				'agent-1',
				'thread-1',
				'draft-chat:user-1',
				'execution-1',
			);
			expect(result).toMatchObject({
				status: expected,
				jobs: expected === 'ready' && job.kind === 'subagent' ? [job] : [],
			});
			if (expected === 'ready' && job.kind === 'workflow') {
				expect(result).toMatchObject({
					workflowsToRestart: [
						{ jobId: job.id, workflowId: 'workflow-1', previousExecutionId: 'exec-1' },
					],
				});
				expect(jobRepository.reservePausedGroup).not.toHaveBeenCalled();
			}
			if (expected === 'stopping' || expected === 'unavailable')
				expect(jobRepository.reservePausedGroup).not.toHaveBeenCalled();
		},
	);

	it.each(['stop-1', 'stop-2'])('continues the latest stop group (%s)', async (pausedGroup) => {
		const { service, jobRepository, executionRepository, messageRepository } = setup();
		const paused = makeJob({
			status: 'paused',
			pauseRequestId: pausedGroup,
			notifiedAt: new Date(2000),
		});
		const workflow = makeWorkflowJob({
			status: 'cancelled',
			pauseRequestId: 'stop-2',
			notifiedAt: new Date(2000),
		});
		jobRepository.findByParentThread.mockResolvedValue([
			paused,
			workflow,
			makeWorkflowJob({
				id: 'old-workflow',
				status: 'cancelled',
				pauseRequestId: 'stop-1',
				notifiedAt: new Date(1000),
			}),
			makeWorkflowJob({
				id: 'completed-workflow',
				status: 'completed',
				pauseRequestId: 'stop-2',
				notifiedAt: new Date(2000),
			}),
			makeWorkflowJob({
				id: 'failed-workflow',
				status: 'failed',
				pauseRequestId: 'stop-2',
				notifiedAt: new Date(2000),
			}),
		]);
		executionRepository.findExecution.mockResolvedValue(
			mock<AgentExecution>({ threadId: 'thread-1', status: 'running' }),
		);
		messageRepository.findExecutionInputs.mockResolvedValue(
			new Map([
				[
					'execution-1',
					[
						mock<AgentMessageEntity>({
							role: 'user',
							origin: null,
							threadId: 'thread-1',
							resourceId: 'draft-chat:user-1',
							createdAt: new Date(3000),
						}),
					],
				],
			]),
		);

		const result = await service.preparePausedResume(
			'agent-1',
			'thread-1',
			'draft-chat:user-1',
			'execution-1',
		);

		expect(result).toMatchObject({
			status: 'ready',
			jobs: pausedGroup === 'stop-2' ? [paused] : [],
			workflowsToRestart: [
				{
					jobId: workflow.id,
					title: workflow.title,
					workflowId: workflow.workflowId,
					previousExecutionId: workflow.childExecutionId,
				},
			],
		});
		if (pausedGroup === 'stop-2') {
			expect(jobRepository.reservePausedGroup).toHaveBeenCalledWith(
				'thread-1',
				'stop-2',
				[paused.id],
				expect.any(Date),
				MAX_RUNNING_JOBS_PER_THREAD,
				{},
			);
		} else {
			expect(jobRepository.reservePausedGroup).not.toHaveBeenCalled();
		}
	});

	it('keeps stopped children visible until their stop group settles and retains other tasks', async () => {
		const { service, jobRepository } = setup();
		const stopping = makeJob({ pauseRequestId: 'stop-1', createdAt: new Date(1000) });
		const last = makeJob({
			id: 'job-2',
			status: 'suspended',
			pauseRequestId: 'stop-1',
			createdAt: new Date(2000),
		});
		const workflow = makeWorkflowJob({
			createdAt: new Date(3000),
			status: 'cancelled',
			pauseRequestId: 'stop-1',
			settledAt: new Date(4000),
		});
		jobRepository.findGroupCandidates.mockResolvedValue([stopping, last, workflow]);
		expect(await service.listCurrentGroupForThread('agent-1', 'thread-1')).toEqual([
			stopping,
			last,
			workflow,
		]);
		const paused = { ...stopping, status: 'paused' as const, settledAt: new Date(4000) };
		jobRepository.findGroupCandidates.mockResolvedValue([paused, last, workflow]);
		expect(await service.listCurrentGroupForThread('agent-1', 'thread-1')).toEqual([
			paused,
			last,
			workflow,
		]);
		const later = makeJob({ id: 'later', createdAt: new Date(5000) });
		for (const status of ['paused', 'completed', 'failed', 'cancelled'] as const) {
			jobRepository.findGroupCandidates.mockResolvedValue([
				paused,
				{ ...last, status },
				workflow,
				later,
			]);
			expect(await service.listCurrentGroupForThread('agent-1', 'thread-1')).toEqual([later]);
		}
		jobRepository.findGroupCandidates.mockResolvedValue([paused]);
		expect(await service.listCurrentGroupForThread('agent-1', 'thread-1')).toEqual([]);
		jobRepository.findGroupCandidates.mockResolvedValue([{ ...stopping, pauseRequestId: null }]);
		expect(await service.listCurrentGroupForThread('agent-1', 'thread-1')).toHaveLength(1);
	});
});

describe('background task notifications', () => {
	it('notifies after registration succeeds, but not after a limit or insert error', async () => {
		const { service, jobRepository, updateBroadcaster } = setup();
		await service.registerSubAgentJob(registerParams);
		expect(updateBroadcaster.notifyBackgroundJobsUpdated).toHaveBeenCalledWith(
			'agent-1',
			'thread-1',
		);
		expect(jobRepository.insertSubAgentJobIfCapacity.mock.invocationCallOrder[0]).toBeLessThan(
			updateBroadcaster.notifyBackgroundJobsUpdated.mock.invocationCallOrder[0],
		);
		jobRepository.insertSubAgentJobIfCapacity.mockResolvedValueOnce(false);
		await service.registerSubAgentJob(registerParams);
		jobRepository.insertSubAgentJobIfCapacity.mockRejectedValueOnce(new Error('insert failed'));
		await expect(service.registerSubAgentJob(registerParams)).rejects.toThrow('insert failed');
		expect(updateBroadcaster.notifyBackgroundJobsUpdated).toHaveBeenCalledOnce();
	});

	it.each(['completed', 'failed', 'cancelled'] as const)(
		'notifies after the task reaches %s',
		async (status) => {
			const { service, jobRepository, updateBroadcaster } = setup();
			jobRepository.findById.mockResolvedValue(makeJob({ status }));
			await service.settle('job-1', { status });
			expect(updateBroadcaster.notifyBackgroundJobsUpdated).toHaveBeenCalledWith(
				'agent-1',
				'thread-1',
			);
			jobRepository.settleIfActive.mockResolvedValueOnce(false);
			await service.settle('job-1', { status });
			expect(updateBroadcaster.notifyBackgroundJobsUpdated).toHaveBeenCalledOnce();
		},
	);

	it.each(['subagent', 'workflow'] as const)(
		'notifies after an external cancellation of a %s job',
		async (kind) => {
			const { service, jobRepository, updateBroadcaster } = setup();
			jobRepository.findByParentThread.mockResolvedValue([makeJob({ kind })]);
			await service.cancel('thread-1', 'job-1');
			expect(updateBroadcaster.notifyBackgroundJobsUpdated).toHaveBeenCalledWith(
				'agent-1',
				'thread-1',
			);
		},
	);

	it.each([
		['requester', 'slack', 'cancelled', false],
		['other-participant', 'slack', 'not-found', false],
		['requester', 'discord', 'not-found', false],
		['requester', 'slack', 'cancelled', 'background'],
		['requester', 'slack', 'not-found', 'foreground'],
	] as const)(
		'handles approval cancellation by %s on %s (%s, session stop: %s)',
		async (id, source, expected, stopSession) => {
			const { service, jobRepository, checkpointStorage } = setup();
			const job = makeWorkflowJob({
				kind: 'approval',
				parentRunId: 'run-1',
				...(stopSession === 'background' && { status: 'completed' }),
			});
			jobRepository.findByParentThread.mockResolvedValue([job]);
			checkpointStorage.cancelSuspended.mockResolvedValue(true);
			const requester = { source: 'slack', id: 'requester' };
			const pending = {
				toolCallId: 'call',
				toolName: 'write',
				input: {},
				suspended: true as const,
				runId: 'run-1',
				resumeSchema: {},
				suspendPayload: { type: 'workflow_wait' },
				continuation: {
					__agentDecisionWorkflow: true,
					executionId: 'exec-1',
					definitionHash: 'hash',
					backgroundApproval: stopSession === 'foreground' ? undefined : true,
				},
			};
			checkpointStorage.getStatus.mockResolvedValue({
				status: 'active',
				checkpoint: {
					status: 'suspended',
					persistence: {
						threadId: 'thread-1',
						resourceId: 'resource',
						hostMetadata: encodeReviewRequester(requester),
					},
					pendingToolCalls: { call: pending },
					messageList: {
						inputIds: [],
						historyIds: [],
						responseIds: ['response'],
						messages: [
							{
								id: 'response',
								createdAt: new Date(0),
								role: 'assistant',
								content: [
									{
										type: 'tool-call',
										state: 'pending',
										toolCallId: 'call',
										toolName: 'write',
										input: {},
									},
								],
							},
						],
					},
				},
			});
			const executions = mock<ExecutionService>();
			Container.set(ExecutionService, executions);

			if (stopSession) await service.cancelForSession(job.parentAgentId, 'thread-1');
			else {
				await expect(service.cancelFromTool('thread-1', job.id, { id, source })).resolves.toBe(
					expected,
				);
				expect(jobRepository.findByParentThread).toHaveBeenCalledWith('thread-1', [job.id], {});
			}
			expect(executions.stop).toHaveBeenCalledTimes(
				stopSession === 'foreground' || (!stopSession && expected === 'cancelled') ? 1 : 0,
			);
			expect(jobRepository.markMailConsumed).not.toHaveBeenCalled();
			if (expected === 'cancelled') {
				expect(checkpointStorage.cancelSuspended).toHaveBeenCalledWith(
					'run-1',
					expect.objectContaining({ status: 'suspended' }),
					job.parentAgentId,
					{ allowConcurrentTurn: true },
				);
				expect(jobRepository.consumeApprovalJob).toHaveBeenCalledWith('exec-1', {});
				if (!stopSession) {
					expect(checkpointStorage.cancelSuspended.mock.invocationCallOrder[0]).toBeLessThan(
						executions.stop.mock.invocationCallOrder[0],
					);
				}
			} else {
				expect(checkpointStorage.cancelSuspended).not.toHaveBeenCalled();
				expect(jobRepository.consumeApprovalJob).not.toHaveBeenCalled();
			}
		},
	);

	it('notifies when the timeout sweep ends a task', async () => {
		const { service, jobRepository, updateBroadcaster } = setup();
		const job = makeJob();
		jobRepository.findActivePastTimeout.mockResolvedValue([job]);
		jobRepository.findById.mockResolvedValue(job);
		await service.reconcile();
		expect(updateBroadcaster.notifyBackgroundJobsUpdated).toHaveBeenCalledWith(
			'agent-1',
			'thread-1',
		);
	});

	it('notifies when reconciliation ends a workflow job', async () => {
		const { service, jobRepository, executionPersistence, updateBroadcaster } = setup();
		const job = makeWorkflowJob();
		jobRepository.findRunningJobs.mockResolvedValue([job]);
		jobRepository.findById.mockResolvedValue(job);
		executionPersistence.findStatusesByIds.mockResolvedValue([
			{ id: 'exec-1', status: 'error' },
		] as never);
		await service.reconcileWorkflowJobs();
		expect(updateBroadcaster.notifyBackgroundJobsUpdated).toHaveBeenCalledWith(
			'agent-1',
			'thread-1',
		);
	});
});

describe('registerSubAgentJob', () => {
	it('records local cancellation during a pending insert without shared cleanup', async () => {
		const { service, jobRepository } = setup();
		const inserted = createDeferredPromise<boolean>();
		jobRepository.insertSubAgentJobIfCapacity.mockReturnValue(inserted.promise);
		const registration = service.registerSubAgentJob(registerParams);

		service.requestCancelForSession('agent-1', 'thread-1');
		expect(jobRepository.findByParentThread).not.toHaveBeenCalled();
		expect(jobRepository.settleIfActive).not.toHaveBeenCalled();

		jobRepository.findByParentThread.mockResolvedValue([makeJob()]);
		inserted.resolve(true);
		await registration;
		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'job-1',
			{ status: 'cancelled' },
			undefined,
			{},
		);
	});

	it.each([
		['the user stops all jobs', true],
		['the session ends', false],
	])(
		'tells the parent about a job that registers after a cancel only when %s',
		async (_, byUser) => {
			const { service, jobRepository } = setup();
			const wakeService = mock<AgentWakeService>();
			Container.set(AgentWakeService, wakeService);
			const inserted = createDeferredPromise<boolean>();
			jobRepository.insertSubAgentJobIfCapacity.mockReturnValue(inserted.promise);
			const registration = service.registerSubAgentJob(registerParams);

			await service.cancelForSession('agent-1', 'thread-1', { wakeParent: byUser });
			jobRepository.findByParentThread.mockResolvedValue([makeJob()]);
			jobRepository.settleIfActive.mockResolvedValue(true);
			inserted.resolve(true);
			await registration;

			expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
				'job-1',
				{ status: 'cancelled' },
				undefined,
				{},
			);
			if (byUser) {
				expect(wakeService.requestWake).toHaveBeenCalledWith('thread-1');
				expect(jobRepository.markMailConsumed).not.toHaveBeenCalled();
			} else {
				expect(wakeService.requestWake).not.toHaveBeenCalled();
				expect(jobRepository.markMailConsumed).toHaveBeenCalled();
			}
		},
	);

	it.each([false, true])(
		'handles a delayed registration after foreground Stop (cancel all: %s)',
		async (cancelAll) => {
			const { service, jobRepository } = setup();
			const chatExecutions = new AgentChatExecutionService(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				service,
				mock(),
				mock(),
			);
			const context = {
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				executionId: 'execution-1',
				userId: 'user-1',
			};
			const controller = new AbortController();
			chatExecutions.register({ ...context, surface: 'preview' }, controller);
			const inserted = createDeferredPromise<boolean>();
			jobRepository.insertSubAgentJobIfCapacity.mockReturnValue(inserted.promise);
			const registration = service.registerSubAgentJob(registerParams);

			await chatExecutions.onCancelForegroundExecution(context);
			const foregroundReason: unknown = controller.signal.reason;
			expect(foregroundReason).toMatchObject({ name: 'AbortError', message: 'Response stopped' });
			if (cancelAll) await chatExecutions.onCancelExecution(context);
			expect(controller.signal.reason).toBe(foregroundReason);
			expect(jobRepository.settleIfActive).not.toHaveBeenCalled();

			jobRepository.findByParentThread.mockResolvedValue([makeJob()]);
			inserted.resolve(true);
			await registration;

			if (cancelAll) {
				expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
					'job-1',
					{ status: 'cancelled' },
					undefined,
					{},
				);
			} else expect(jobRepository.settleIfActive).not.toHaveBeenCalled();

			jobRepository.settleIfActive.mockClear();
			await service.registerSubAgentJob({ ...registerParams, id: 'job-2' });
			expect(jobRepository.settleIfActive).not.toHaveBeenCalled();
		},
	);

	it.each([
		{ parentAgentId: 'other-agent' },
		{ parentThreadId: 'other-thread' },
		{ parentResourceId: 'draft-chat:other-user' },
	])('keeps an unrelated pending registration: %s', async (other) => {
		const { service, jobRepository } = setup();
		const inserted = createDeferredPromise<boolean>();
		jobRepository.insertSubAgentJobIfCapacity.mockReturnValue(inserted.promise);
		const registration = service.registerSubAgentJob({ ...registerParams, ...other });
		await service.cancelForParent('agent-1', 'thread-1', 'draft-chat:user-1');
		jobRepository.findByParentThread.mockResolvedValue([makeJob(other)]);
		inserted.resolve(true);
		await registration;
		expect(jobRepository.settleIfActive).not.toHaveBeenCalled();
	});

	it('returns started with the job id and a ~30min timeout', async () => {
		const { service, jobRepository } = setup();

		const receipt = await service.registerSubAgentJob(registerParams);

		expect(receipt).toEqual({ status: 'started', jobId: 'job-1' });
		const inserted = jobRepository.insertSubAgentJobIfCapacity.mock.calls[0][0];
		if (inserted.kind !== 'subagent') throw new Error('expected a subagent job insert');
		const expectedTimeout = Date.now() + SUB_AGENT_BACKGROUND_TIMEOUT_MS;
		expect(inserted.timeoutAt.getTime()).toBeGreaterThan(expectedTimeout - 5000);
		expect(inserted.timeoutAt.getTime()).toBeLessThanOrEqual(expectedTimeout);
		expect(jobRepository.insertSubAgentJobIfCapacity.mock.calls[0][1]).toBe(
			MAX_RUNNING_JOBS_PER_THREAD,
		);
	});

	it('returns limit-reached when the thread is at the running-job cap', async () => {
		const { service, jobRepository } = setup();
		jobRepository.insertSubAgentJobIfCapacity.mockResolvedValue(false);

		const receipt = await service.registerSubAgentJob(registerParams);

		expect(receipt).toEqual({ status: 'limit-reached' });
	});
});

describe('stopLocalRuns', () => {
	it('fails each local job, then stops it, also when one settle write fails', async () => {
		const { service } = setup();
		const first = new AbortController();
		const second = new AbortController();
		service.registerAbortController('job-1', first);
		service.registerAbortController('job-2', second);
		const settle = vi
			.spyOn(service, 'settle')
			.mockRejectedValueOnce(new Error('database closed'))
			.mockResolvedValueOnce(true);

		await expect(service.stopLocalRuns('shut down')).resolves.toBe(1);

		expect(settle).toHaveBeenCalledWith(
			'job-1',
			{ status: 'failed', error: 'shut down' },
			{ status: 'running' },
		);
		expect(settle).toHaveBeenCalledWith(
			'job-2',
			{ status: 'failed', error: 'shut down' },
			{ status: 'running' },
		);
		expect(first.signal.aborted).toBe(true);
		expect(second.signal.aborted).toBe(true);
	});

	it('guards each shutdown settle with the run expected state and skips jobs already unregistered', async () => {
		const { service } = setup();
		const first = new AbortController();
		const second = new AbortController();
		const third = new AbortController();
		const firstTimeout = new Date('2026-12-22T12:00:00.000Z');
		const secondTimeout = new Date('2026-12-22T12:05:00.000Z');
		const firstExpected: ExpectedBackgroundJobState = {
			status: 'running',
			timeoutAt: firstTimeout,
		};
		const secondExpected: ExpectedBackgroundJobState = {
			status: 'running',
			timeoutAt: secondTimeout,
		};
		const thirdExpected: ExpectedBackgroundJobState = {
			status: 'running',
			timeoutAt: new Date('2026-12-22T12:10:00.000Z'),
		};

		service.registerAbortController('job-1', first, firstExpected);
		service.registerAbortController('job-2', second, secondExpected);
		service.registerAbortController('job-3', third, thirdExpected);

		const settle = vi.spyOn(service, 'settle').mockImplementation(async (jobId) => {
			if (jobId === 'job-1') {
				// While job-1 is settling, job-2 finishes its local run (e.g., suspends and
				// resumes on another process) and unregisters its controller.
				service.unregisterAbortController('job-2', second);
			}
			return true;
		});

		await expect(service.stopLocalRuns('shut down')).resolves.toBe(2);

		expect(settle).toHaveBeenCalledTimes(2);
		expect(settle).toHaveBeenCalledWith(
			'job-1',
			{ status: 'failed', error: 'shut down' },
			{ status: 'running', timeoutAt: firstTimeout },
		);
		expect(settle).not.toHaveBeenCalledWith('job-2', expect.anything(), expect.anything());
		expect(settle).toHaveBeenCalledWith(
			'job-3',
			{ status: 'failed', error: 'shut down' },
			{ status: 'running', timeoutAt: thirdExpected.timeoutAt },
		);
		expect(first.signal.aborted).toBe(true);
		expect(second.signal.aborted).toBe(false);
		expect(third.signal.aborted).toBe(true);
	});
});

describe('settle', () => {
	afterEach(() => {
		Container.reset();
	});

	it('requests a parent wake after the job settles', async () => {
		const { service, jobRepository } = setup({ backgroundTasksEnabled: true });
		const wakeService = mock<AgentWakeService>();
		Container.set(AgentWakeService, wakeService);
		jobRepository.findById.mockResolvedValue(makeJob({ status: 'completed' }));

		await expect(service.settle('job-1', { status: 'completed', result: 'done' })).resolves.toBe(
			true,
		);

		expect(wakeService.requestWake).toHaveBeenCalledWith('thread-1');
	});

	it('settles the job even when the wake request fails', async () => {
		const failing = setup({ backgroundTasksEnabled: true });
		const wakeService = mock<AgentWakeService>();
		wakeService.requestWake.mockRejectedValue(new Error('pubsub unavailable'));
		Container.set(AgentWakeService, wakeService);
		failing.jobRepository.findById.mockResolvedValue(makeJob({ status: 'completed' }));
		await expect(
			failing.service.settle('job-1', { status: 'completed', result: 'done' }),
		).resolves.toBe(true);
		expect(failing.updateBroadcaster.notifyBackgroundJobsUpdated).toHaveBeenCalledWith(
			'agent-1',
			'thread-1',
		);
	});

	it('drops the abort handle even when the settle write throws', async () => {
		const { service, jobRepository, executionRepository } = setup();
		jobRepository.settleIfActive.mockRejectedValueOnce(new Error('db down'));
		service.registerAbortController('job-1', new AbortController());

		await expect(service.settle('job-1', { status: 'completed', result: 'done' })).rejects.toThrow(
			'db down',
		);

		// A leaked handle would shield the row from orphan reconciliation:
		// with the handle gone, listing consults the child execution status.
		jobRepository.findByParentThread.mockResolvedValue([makeJob()]);
		await service.listForThread('thread-1');
		expect(executionRepository.findLatestStatusesByThreadIds).toHaveBeenCalledWith(
			['child-thread-1'],
			{ includeTimeline: false },
		);
	});

	it('keeps the active abort handle when a stale settlement loses', async () => {
		const { service, jobRepository } = setup();
		const job = makeJob();
		jobRepository.findById.mockResolvedValue(job);
		jobRepository.findByParentThread.mockResolvedValue([job]);
		jobRepository.settleIfActive.mockResolvedValueOnce(false);
		const controller = new AbortController();
		service.registerAbortController('job-1', controller);

		const settled = await service.settle(
			'job-1',
			{ status: 'failed' },
			{ status: 'suspended', timeoutAt: new Date(0) },
		);

		expect(settled).toBe(false);
		expect(controller.signal.aborted).toBe(false);
		expect(await service.cancel('thread-1', 'job-1')).toBe('cancelled');
		expect(controller.signal.aborted).toBe(true);
	});
});

describe('pruneExpiredPausedJobs', () => {
	it('stops settling paused jobs once the signal aborts', async () => {
		const { service, jobRepository } = setup();
		const controller = new AbortController();
		jobRepository.findPausedWithoutCheckpoint.mockResolvedValue([
			makeJob({ id: 'job-1', status: 'paused', pauseRequestId: 'pause-1' }),
			makeJob({ id: 'job-2', status: 'paused', pauseRequestId: 'pause-1' }),
		]);
		jobRepository.settleIfActive.mockImplementation(async () => {
			controller.abort();
			return true;
		});

		await service.pruneExpiredPausedJobs(undefined, controller.signal);

		expect(jobRepository.settleIfActive).toHaveBeenCalledTimes(1);
	});
});

describe('listForThread', () => {
	it('settles a running sub-agent job whose child run was interrupted and no live handle exists', async () => {
		const { service, jobRepository, executionRepository } = setup();
		const stale = makeJob();
		const settledView = makeJob({ status: 'failed', error: 'boom' });
		jobRepository.findByParentThread
			.mockResolvedValueOnce([stale])
			.mockResolvedValueOnce([settledView]);
		executionRepository.findLatestStatusesByThreadIds.mockResolvedValue(
			new Map([['child-thread-1', { status: 'interrupted', timeline: null }]]),
		);

		const jobs = await service.listForThread('thread-1');

		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'job-1',
			expect.objectContaining({ status: 'failed' }),
			expect.objectContaining({ status: 'running', timeoutAt: expect.any(Date) }),
			{},
		);
		expect(jobs[0].status).toBe('failed');
	});

	it('leaves a running job alone when this process holds its live handle', async () => {
		const { service, jobRepository, executionRepository } = setup();
		jobRepository.findByParentThread.mockResolvedValue([makeJob()]);
		service.registerAbortController('job-1', new AbortController());

		const jobs = await service.listForThread('thread-1');

		expect(executionRepository.findLatestStatusesByThreadIds).not.toHaveBeenCalled();
		expect(jobs[0].status).toBe('running');
	});
});

describe('listCurrentGroupForThread', () => {
	it.each(['completed', 'failed', 'cancelled'] as const)(
		'keeps a stopped %s workflow visible in Preview after report delivery',
		async (status) => {
			const { service, jobRepository } = setup();
			const stopped = makeWorkflowJob({
				status,
				pauseRequestId: 'stop-group',
				createdAt: new Date(1000),
				settledAt: new Date(2000),
				notifiedAt: new Date(3000),
			});
			jobRepository.findGroupCandidates.mockResolvedValue([stopped]);

			expect(
				await service.listCurrentGroupForThread('agent-1', 'thread-1', { includePaused: true }),
			).toEqual([stopped]);
			expect(await service.listCurrentGroupForThread('agent-1', 'thread-1')).toEqual([]);

			const next = makeJob({ id: 'next', createdAt: new Date(4000) });
			jobRepository.findGroupCandidates.mockResolvedValue([stopped, next]);

			expect(
				await service.listCurrentGroupForThread('agent-1', 'thread-1', { includePaused: true }),
			).toEqual([next]);
		},
	);

	it.each(['completed', 'failed', 'cancelled'] as const)(
		'keeps a %s job until every job is terminal and its results are consumed',
		async (status) => {
			const { service, jobRepository } = setup();
			const finished = makeJob({
				status,
				createdAt: new Date(1000),
				settledAt: new Date(3000),
			});
			const running = makeJob({ id: 'job-2', createdAt: new Date(2000) });
			const list = jobRepository.findGroupCandidates.mockResolvedValue([running, finished]);
			expect(await service.listCurrentGroupForThread('agent-1', 'thread-1')).toEqual([
				expect.objectContaining({ id: finished.id }),
				expect.objectContaining({ id: running.id }),
			]);
			expect(list).toHaveBeenCalledWith('agent-1', 'thread-1', {});
			const terminal = { ...running, status, settledAt: new Date(4000) };
			list.mockResolvedValue([finished, terminal]);
			expect(await service.listCurrentGroupForThread('agent-1', 'thread-1')).toEqual([
				expect.objectContaining({ id: finished.id, status }),
				expect.objectContaining({ id: terminal.id, status }),
			]);
			list.mockResolvedValue(
				[finished, terminal].map((job) => ({ ...job, notifiedAt: new Date(5000) })),
			);
			expect(await service.listCurrentGroupForThread('agent-1', 'thread-1')).toEqual([]);
		},
	);

	it('restores all overlapping jobs in the current group and excludes an earlier group', async () => {
		const { service, jobRepository } = setup();
		const earlier = makeJob({
			id: 'earlier',
			status: 'completed',
			createdAt: new Date(1000),
			settledAt: new Date(2000),
		});
		const first = makeJob({
			id: 'first',
			status: 'completed',
			createdAt: new Date(3000),
			settledAt: new Date(5000),
		});
		const second = makeJob({
			id: 'second',
			status: 'failed',
			createdAt: new Date(4000),
			settledAt: new Date(7000),
		});
		const running = makeWorkflowJob({ id: 'running', createdAt: new Date(6000) });
		jobRepository.findGroupCandidates.mockResolvedValue([running, earlier, second, first]);
		expect(await service.listCurrentGroupForThread('agent-1', 'thread-1')).toEqual(
			[first, second, running].map(({ id }) => expect.objectContaining({ id })),
		);
	});

	it('starts a fresh group after a gap with no running jobs', async () => {
		const { service, jobRepository } = setup();
		const finished = makeJob({
			status: 'completed',
			createdAt: new Date(1000),
			settledAt: new Date(2000),
		});
		const next = makeJob({ id: 'next', createdAt: new Date(3000) });
		jobRepository.findGroupCandidates.mockResolvedValue([finished, next]);
		expect(await service.listCurrentGroupForThread('agent-1', 'thread-1')).toEqual([
			expect.objectContaining({ id: next.id }),
		]);
	});

	it('returns no group when the thread has no jobs', async () => {
		const { service } = setup();
		expect(await service.listCurrentGroupForThread('agent-1', 'thread-1')).toEqual([]);
	});
});

describe('open suspension', () => {
	const approvalPayload = { type: 'approval', toolName: 'browser_navigate' };
	const userActionPayload = { type: 'userAction', reason: 'Sign in to Todoist.' };
	const expiresAt = new Date('2030-01-05T00:00:00Z');

	afterEach(() => vi.useRealTimers());

	/** A job of a system agent, or of a project agent, whose run waits on one call with this payload. */
	function waitFor(
		suspendPayload: unknown,
		{
			systemAgent = true,
			toolName = 'browser_click',
			input = {},
		}: { systemAgent?: boolean; toolName?: string; input?: unknown } = {},
	) {
		const context = setup();
		context.systemAgents.has.calledWith('agent-1').mockReturnValue(systemAgent);
		vi.spyOn(context.service, 'getCheckpoint').mockResolvedValue({
			runId: 'child-run',
			serializedState: 'state',
			updatedAt: new Date(0),
			expiresAt,
			checkpoint: {
				pendingToolCalls: {
					call: {
						suspended: true,
						runId: 'child-run',
						toolCallId: 'call',
						toolName,
						input,
						suspendPayload,
					},
				},
				messageList: { messages: [] },
			},
		} as never);
		return context;
	}

	it.each([
		['an approval of a system agent', approvalPayload, true, 'approval'],
		['an approval of a project agent', approvalPayload, false, 'approval'],
		['a user action of a system agent', userActionPayload, true, 'userAction'],
		['a user action of a project agent', userActionPayload, false, undefined],
		['a workflow wait', { type: 'workflow_wait' }, true, undefined],
	])('reads %s', async (_, payload, systemAgent, kind) => {
		const { service } = waitFor(payload, { systemAgent });

		const input = await service.getOpenSuspension(makeJob({ status: 'suspended' }));

		expect(input?.kind).toBe(kind);
	});

	it.each([
		['an approval until its checkpoint expires', approvalPayload, expiresAt],
		[
			'a user action without a time limit until its checkpoint expires',
			userActionPayload,
			expiresAt,
		],
		[
			'a user action until its deadline',
			{ ...userActionPayload, expiresAt: '2030-01-01T00:30:00.000Z' },
			new Date('2030-01-01T00:30:00Z'),
		],
		[
			'a user action no longer than its checkpoint is kept',
			{ ...userActionPayload, expiresAt: '2030-01-20T00:00:00.000Z' },
			expiresAt,
		],
		[
			'an approval until its deadline',
			{ ...approvalPayload, expiresAt: '2030-01-01T00:30:00.000Z' },
			new Date('2030-01-01T00:30:00Z'),
		],
		[
			'an approval whose deadline is not a date until its checkpoint expires',
			{ ...approvalPayload, expiresAt: 'soon' },
			expiresAt,
		],
	])('suspends a job that waits for %s', async (_, payload, deadline) => {
		vi.useFakeTimers({ now: new Date('2030-01-01T00:00:00Z'), toFake: ['Date'] });
		const { service, jobRepository } = waitFor(payload);
		jobRepository.findById.mockResolvedValue(makeJob());
		jobRepository.suspendIfRunning.mockResolvedValue(true);

		expect(await service.suspend('job-1')).toBe(true);
		expect(jobRepository.suspendIfRunning).toHaveBeenCalledWith(
			'job-1',
			deadline,
			'child-run',
			'state',
			{},
		);
	});

	it('keeps the deadline of a user action when the job is read again later', async () => {
		vi.useFakeTimers({ now: new Date('2030-01-01T00:00:00Z'), toFake: ['Date'] });
		const { service } = waitFor({ ...userActionPayload, expiresAt: '2030-01-01T00:30:00.000Z' });
		const job = makeJob({ status: 'suspended' });

		const first = await service.getOpenSuspension(job);
		vi.setSystemTime(new Date('2030-01-01T00:20:00Z'));
		const second = await service.getOpenSuspension(job);

		expect(first?.expiresAt).toEqual(new Date('2030-01-01T00:30:00Z'));
		expect(second?.expiresAt).toEqual(first?.expiresAt);
	});

	it.each([
		['an approval', approvalPayload, 'Approval expired'],
		['a user action', userActionPayload, 'User action expired'],
	])('ends a timed out job that waits for %s with its own message', async (_, payload, error) => {
		const { service, jobRepository } = waitFor(payload);
		const job = makeJob({ status: 'suspended', timeoutAt: new Date(1000) });
		jobRepository.findActivePastTimeout.mockResolvedValue([job]);
		jobRepository.findById.mockResolvedValue(job);

		await service.reconcile();

		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'job-1',
			{ status: 'failed', error },
			{ status: 'suspended', timeoutAt: job.timeoutAt },
			{},
		);
	});

	it.each([
		[
			'fails a job that waits for a user action of an ended tool',
			'suspended',
			userActionPayload,
			'browser_click',
			true,
		],
		[
			'fails a stopped job that waited for a user action of an ended tool',
			'paused',
			userActionPayload,
			'browser_click',
			true,
		],
		[
			'keeps a job that waits for a user action of another tool',
			'suspended',
			userActionPayload,
			'send_email',
			false,
		],
		[
			'keeps a job that waits for an approval',
			'suspended',
			approvalPayload,
			'browser_click',
			false,
		],
		// A tool from the tool catalog suspends under `call_tool`, with its own name in the input.
		[
			'fails a job that waits for a user action of an ended tool from the tool catalog',
			'suspended',
			userActionPayload,
			'call_tool',
			true,
			{ tool: 'browser_request_user_action', arguments: { reason: 'Sign in' } },
		],
		[
			'keeps a job that waits for a user action of another tool from the tool catalog',
			'suspended',
			userActionPayload,
			'call_tool',
			false,
			{ tool: 'send_email', arguments: {} },
		],
	] as const)('%s', async (_, status, payload, toolName, fails, input: unknown = {}) => {
		const { service, jobRepository } = waitFor(payload, { toolName, input });
		const job = makeJob({ status, timeoutAt: new Date(1000) });
		jobRepository.findWaitingSubAgentJobs.mockResolvedValue([job]);
		jobRepository.findById.mockResolvedValue(job);

		await service.failSuspensionsOfEndedTools(
			(name, kind) => kind === 'userAction' && name.startsWith('browser_'),
			'The browser closed.',
		);

		if (fails) {
			expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
				'job-1',
				{ status: 'failed', error: 'The browser closed.' },
				{ status, timeoutAt: job.timeoutAt },
				{},
			);
		} else {
			expect(jobRepository.settleIfActive).not.toHaveBeenCalled();
		}
	});

	it.each([
		['an approval', approvalPayload, 'approval'],
		['a user action', userActionPayload, 'userAction'],
	] as const)(
		'gives the called tool and %s to the check of an ended tool',
		async (_, payload, kind) => {
			const { service, jobRepository } = waitFor(payload, {
				toolName: 'browser_create_credential',
			});
			const job = makeJob({ status: 'suspended', timeoutAt: new Date(1000) });
			jobRepository.findWaitingSubAgentJobs.mockResolvedValue([job]);
			jobRepository.findById.mockResolvedValue(job);
			const isEnded = vi.fn().mockReturnValue(true);

			await service.failSuspensionsOfEndedTools(isEnded, 'The browser closed.');

			expect(isEnded).toHaveBeenCalledWith('browser_create_credential', kind);
			expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
				'job-1',
				{ status: 'failed', error: 'The browser closed.' },
				{ status: 'suspended', timeoutAt: job.timeoutAt },
				{},
			);
		},
	);

	it.each([
		['does not suspend', 'running', undefined],
		['does not pause after Stop all', 'running', 'stop-1'],
	])('%s a job of a project agent that waits for a user action', async (_, status, stop) => {
		const { service, jobRepository, checkpointStorage } = waitFor(userActionPayload, {
			systemAgent: false,
		});
		jobRepository.findById.mockResolvedValue(
			makeJob({ status: status as 'running', pauseRequestId: stop ?? null }),
		);
		jobRepository.suspendIfRunning.mockResolvedValue(true);
		jobRepository.pauseIfRequested.mockResolvedValue(true);
		checkpointStorage.markUserPaused.mockResolvedValue(true);

		expect(await service.suspend('job-1')).toBe(false);
		expect(checkpointStorage.markUserPaused).not.toHaveBeenCalled();
		expect(jobRepository.suspendIfRunning).not.toHaveBeenCalled();
	});

	it.each([
		['an approval', approvalPayload],
		['a user action', userActionPayload],
	])('pauses a job of a system agent that waits for %s after Stop all', async (_, payload) => {
		const { service, jobRepository, checkpointStorage } = waitFor(payload);
		jobRepository.findById.mockResolvedValue(
			makeJob({ status: 'running', pauseRequestId: 'stop-1' }),
		);
		checkpointStorage.markUserPaused.mockResolvedValue(true);
		jobRepository.pauseIfRequested.mockResolvedValue(true);

		expect(await service.suspend('job-1')).toBe(true);
		expect(checkpointStorage.markUserPaused).toHaveBeenCalledTimes(1);
		expect(jobRepository.pauseIfRequested).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'job-1' }),
			expect.any(String),
			'child-run',
			'state',
			{},
		);
		expect(jobRepository.suspendIfRunning).not.toHaveBeenCalled();
	});

	it.each([
		['an approval', approvalPayload, 'approval', 'userAction'],
		['a user action', userActionPayload, 'userAction', 'approval'],
	])('lists %s in its own field', async (_, payload, shown, absent) => {
		const { service, jobRepository } = waitFor(payload);
		const job = makeJob({ status: 'suspended' });
		jobRepository.findGroupCandidates.mockResolvedValue([job]);
		jobRepository.findById.mockResolvedValue(job);

		const [listed] = await service.listCurrentGroupForThread('agent-1', 'thread-1');

		expect(listed).toMatchObject({
			[shown]: { runId: 'background-job-job-1', suspendPayload: payload },
		});
		expect(listed).not.toHaveProperty(absent);
	});
});

describe('result consumption updates', () => {
	afterEach(() => Container.reset());

	it('broadcasts after a foreground turn consumes results', async () => {
		const { service, jobRepository, updateBroadcaster } = setup();
		const wakeService = mock<AgentWakeService>();
		wakeService.isWakeActive.mockReturnValue(false);
		Container.set(AgentWakeService, wakeService);
		jobRepository.findById.mockResolvedValue(makeJob());
		jobRepository.markMailConsumed.mockResolvedValue(1);
		await service.markMailConsumed('thread-1', ['job-1']);
		expect(updateBroadcaster.notifyBackgroundJobsUpdated).toHaveBeenCalledWith(
			'agent-1',
			'thread-1',
		);
		expect(jobRepository.markMailConsumed.mock.invocationCallOrder[0]).toBeLessThan(
			updateBroadcaster.notifyBackgroundJobsUpdated.mock.invocationCallOrder[0],
		);
	});

	it('broadcasts after cancellation consumes results without a parent wake', async () => {
		const { service, jobRepository, updateBroadcaster } = setup();
		const job = makeJob();
		jobRepository.findByParentThread.mockResolvedValue([job]);
		jobRepository.findById.mockResolvedValue(job);
		jobRepository.markMailConsumed.mockResolvedValue(1);
		service.registerAbortController(job.id, new AbortController());
		await service.cancel('thread-1', job.id);
		expect(updateBroadcaster.notifyBackgroundJobsUpdated).toHaveBeenCalledTimes(2);
		expect(jobRepository.markMailConsumed.mock.invocationCallOrder[0]).toBeLessThan(
			updateBroadcaster.notifyBackgroundJobsUpdated.mock.invocationCallOrder[1],
		);
	});
});

describe('the end of a job, for the system agent that started it', () => {
	afterEach(() => Container.reset());

	const systemAgentJob = (overrides: Partial<AgentBackgroundJob> = {}) =>
		makeJob({ parentResourceId: 'system-chat:user-1', ...overrides });

	const setupWithSystemAgent = () => {
		const context = setup();
		const onBackgroundJobEnded = vi.fn();
		context.systemAgents.get.calledWith('agent-1').mockReturnValue({
			onBackgroundJobEnded,
		} as unknown as SystemAgentProvider);
		Container.set(AgentWakeService, mock<AgentWakeService>());
		return { ...context, onBackgroundJobEnded };
	};

	it('tells the system agent once, with the settled job', async () => {
		const { service, jobRepository, onBackgroundJobEnded } = setupWithSystemAgent();
		const settledJob = systemAgentJob({ status: 'completed' });
		jobRepository.findById.mockResolvedValue(settledJob);

		await service.settle('job-1', { status: 'completed', result: 'done' });

		expect(onBackgroundJobEnded.mock.calls).toEqual([
			[{ userId: 'user-1', threadId: 'thread-1' }, settledJob],
		]);
	});

	it('does not tell the system agent when another writer settled the job first', async () => {
		const { service, jobRepository, onBackgroundJobEnded } = setupWithSystemAgent();
		jobRepository.settleIfActive.mockResolvedValue(false);
		jobRepository.findById.mockResolvedValue(systemAgentJob({ status: 'completed' }));

		await service.settle('job-1', { status: 'completed', result: 'done' });

		expect(onBackgroundJobEnded).not.toHaveBeenCalled();
	});

	it('tells the system agent that a job it cancelled ended', async () => {
		const { service, jobRepository, onBackgroundJobEnded } = setupWithSystemAgent();
		jobRepository.findByParentThread.mockResolvedValue([systemAgentJob()]);

		await service.cancelForUser('agent-1', 'thread-1', 'job-1');

		expect(onBackgroundJobEnded).toHaveBeenCalledTimes(1);
		expect(onBackgroundJobEnded).toHaveBeenCalledWith(
			{ userId: 'user-1', threadId: 'thread-1' },
			expect.objectContaining({ id: 'job-1', status: 'cancelled', settledAt: expect.any(Date) }),
		);
	});

	it('settles the job when the system agent hook fails', async () => {
		const { service, jobRepository, onBackgroundJobEnded } = setupWithSystemAgent();
		onBackgroundJobEnded.mockImplementation(() => {
			throw new Error('telemetry down');
		});
		jobRepository.findById.mockResolvedValue(systemAgentJob({ status: 'completed' }));

		await expect(service.settle('job-1', { status: 'completed', result: 'done' })).resolves.toBe(
			true,
		);
	});
});

describe('cancel', () => {
	afterEach(() => Container.reset());

	it('tells that the run of a suspended sub-agent job ended when the job is cancelled', async () => {
		const { service, jobRepository, eventService } = setup();
		const job = makeJob({ id: 'suspended', status: 'suspended', childThreadId: 'child-thread-9' });
		jobRepository.findByParentThread.mockResolvedValue([job]);
		jobRepository.settleIfActive.mockResolvedValue(true);

		await service.cancelForSession('agent-1', 'thread-1');

		expect(eventService.emit.mock.calls).toEqual([
			['agent-run-ended', { threadId: 'child-thread-9' }],
		]);
	});

	it.each([false, true])('settles cancellable jobs (resource scoped: %s)', async (scoped) => {
		const { service, jobRepository, checkpointStorage } = setup();
		checkpointStorage.getStatus.mockResolvedValue({ status: 'not-found' });
		const executionService = mock<ExecutionService>();
		Container.set(ExecutionService, executionService);
		const jobs = [
			makeJob({ id: 'running', parentResourceId: 'integration:thread-1' }),
			makeJob({ id: 'suspended', status: 'suspended' }),
			makeWorkflowJob({ id: 'ordinary-workflow', childExecutionId: 'ordinary-execution' }),
			makeWorkflowJob({ id: 'approval', kind: 'approval', parentRunId: 'run-1' }),
			makeJob({ id: 'other-agent', parentAgentId: 'other-agent' }),
			makeJob({ id: 'paused', status: 'paused' }),
		];
		jobRepository.findByParentThread.mockImplementation(async (_threadId, ids) =>
			ids ? jobs.filter(({ id }) => ids.includes(id)) : jobs,
		);
		jobRepository.settleIfActive.mockResolvedValue(true);

		if (scoped) await service.cancelForParent('agent-1', 'thread-1', 'draft-chat:user-1');
		else await service.cancelForSession('agent-1', 'thread-1');

		expect(executionService.stop).toHaveBeenCalledExactlyOnceWith('exec-1', ['workflow-1']);
		expect(jobRepository.consumeApprovalJob).toHaveBeenCalledExactlyOnceWith('exec-1', {});
		expect(
			jobRepository.settleIfActive.mock.calls.map(([id, settlement]) => [id, settlement.status]),
		).toEqual(
			(scoped ? ['suspended', 'approval'] : ['running', 'suspended', 'approval']).map((id) => [
				id,
				'cancelled',
			]),
		);
	});

	it.each([false, true])(
		'retains paused tasks when the parent reply is cancelled (stale snapshot: %s)',
		async (staleSnapshot) => {
			const { service, jobRepository, checkpointStorage } = setup();
			const paused = makeJob({
				id: 'paused',
				status: 'paused',
				pauseRequestId: 'stop-1',
				childThreadId: 'paused-thread',
			});
			const jobs = [
				paused,
				...(['running', 'suspended'] as const).map((status) =>
					makeJob({ id: status, status, childThreadId: status }),
				),
			];
			jobRepository.findByParentThread.mockImplementation(async (_threadId, ids) => {
				if (ids) return jobs.filter((job) => ids.includes(job.id));
				return jobs.map((job) => ({
					...job,
					status: staleSnapshot && job.id === paused.id ? 'running' : job.status,
				}));
			});
			jobRepository.settleIfActive.mockImplementation(async (id, settlement, expected) => {
				const job = jobs.find((candidate) => candidate.id === id);
				if (!job || (expected && job.status !== expected.status)) return false;
				job.status = settlement.status;
				return true;
			});

			await service.cancelForParent('agent-1', 'thread-1', 'draft-chat:user-1');

			expect(jobs.map((job) => job.status)).toEqual(['paused', 'cancelled', 'cancelled']);
			expect(
				checkpointStorage.deleteDelegatedForThread.mock.calls.map(([, threadId]) => threadId),
			).toEqual(['running', 'suspended']);
			expect(await service.cancel('thread-1', paused.id)).toBe('cancelled');
			expect(paused.status).toBe('cancelled');
			expect(checkpointStorage.deleteDelegatedForThread).toHaveBeenLastCalledWith(
				'sub-1',
				'paused-thread',
			);
		},
	);

	it('aborts a resumed run on another main when a local handle still exists', async () => {
		const { service, jobRepository, publisher } = setup();
		const { service: resumedService } = setup();
		jobRepository.findByParentThread.mockResolvedValue([makeJob()]);
		const controller = new AbortController();
		const resumedController = new AbortController();
		service.registerAbortController('job-1', controller);
		resumedService.registerAbortController('job-1', resumedController);
		publisher.publishCommand.mockImplementation(async (command) => {
			if (command.command === 'cancel-agent-background-job') {
				resumedService.handleCancelRelay(command.payload);
			}
		});

		const outcome = await service.cancel('thread-1', 'job-1');

		expect(outcome).toBe('cancelled');
		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'job-1',
			{ status: 'cancelled' },
			undefined,
			{},
		);
		expect(jobRepository.markMailConsumed).toHaveBeenCalledWith('thread-1', ['job-1'], false, {});
		expect(controller.signal.aborted).toBe(true);
		expect(resumedController.signal.aborted).toBe(true);
		expect(publisher.publishCommand).toHaveBeenCalledWith({
			command: 'cancel-agent-background-job',
			payload: { jobId: 'job-1' },
		});
	});

	it('stops the child and reports cancellation when marking the result as delivered fails', async () => {
		const { service, jobRepository } = setup();
		jobRepository.findByParentThread.mockResolvedValue([makeJob()]);
		jobRepository.markMailConsumed.mockRejectedValue(new Error('database unavailable'));
		const controller = new AbortController();
		service.registerAbortController('job-1', controller);

		expect(await service.cancel('thread-1', 'job-1')).toBe('cancelled');
		expect(controller.signal.aborted).toBe(true);
	});

	describe('cancelForUser', () => {
		it('cancels the job, keeps its result for the parent and requests a wake', async () => {
			const { service, jobRepository } = setup();
			jobRepository.findByParentThread.mockResolvedValue([makeJob()]);
			jobRepository.settleIfActive.mockResolvedValue(true);
			const wakeService = mock<AgentWakeService>();
			Container.set(AgentWakeService, wakeService);
			const controller = new AbortController();
			service.registerAbortController('job-1', controller);

			expect(await service.cancelForUser('agent-1', 'thread-1', 'job-1')).toBe('cancelled');
			expect(jobRepository.findByParentThread).toHaveBeenCalledWith('thread-1', ['job-1'], {});
			expect(controller.signal.aborted).toBe(true);
			expect(jobRepository.markMailConsumed).not.toHaveBeenCalled();
			expect(wakeService.requestWake).toHaveBeenCalledWith('thread-1');
		});

		it('keeps the result of a stopped workflow job for the parent and requests a wake', async () => {
			const { service, jobRepository } = setup();
			jobRepository.findByParentThread.mockResolvedValue([makeWorkflowJob()]);
			jobRepository.settleIfActive.mockResolvedValue(true);
			const executionService = mock<ExecutionService>();
			Container.set(ExecutionService, executionService);
			const wakeService = mock<AgentWakeService>();
			Container.set(AgentWakeService, wakeService);

			expect(await service.cancelForUser('agent-1', 'thread-1', 'wf-job-1')).toBe('cancelled');
			expect(executionService.stop).toHaveBeenCalledWith('exec-1', ['workflow-1']);
			expect(jobRepository.markMailConsumed).not.toHaveBeenCalled();
			expect(wakeService.requestWake).toHaveBeenCalledWith('thread-1');
		});

		it('does not find a job that the thread does not have', async () => {
			const { service, jobRepository } = setup();
			jobRepository.findByParentThread.mockResolvedValue([]);

			expect(await service.cancelForUser('agent-1', 'thread-1', 'job-1')).toBe('not-found');
			expect(jobRepository.settleIfActive).not.toHaveBeenCalled();
		});

		it('does not find a job of another agent', async () => {
			const { service, jobRepository } = setup();
			jobRepository.findByParentThread.mockResolvedValue([makeJob({ parentAgentId: 'other' })]);

			expect(await service.cancelForUser('agent-1', 'thread-1', 'job-1')).toBe('not-found');
			expect(jobRepository.settleIfActive).not.toHaveBeenCalled();
		});

		it.each([
			['the user stops all jobs', true],
			['the session ends', false],
		])('cancels the active jobs of the agent when %s', async (_, byUser) => {
			const { service, jobRepository } = setup();
			const jobs = [
				makeJob({ id: 'running' }),
				makeJob({ id: 'suspended', status: 'suspended' }),
				makeJob({ id: 'done', status: 'completed' }),
				makeJob({ id: 'other-agent', parentAgentId: 'other-agent' }),
			];
			jobRepository.findByParentThread.mockImplementation(async (_threadId, ids) =>
				ids ? jobs.filter(({ id }) => ids.includes(id)) : jobs,
			);
			jobRepository.settleIfActive.mockResolvedValue(true);
			const wakeService = mock<AgentWakeService>();
			Container.set(AgentWakeService, wakeService);

			await service.cancelForSession('agent-1', 'thread-1', { wakeParent: byUser });

			expect(jobRepository.settleIfActive.mock.calls.map(([id]) => id)).toEqual([
				'running',
				'suspended',
			]);
			// A stop by the user keeps the results, so the wake tells the parent agent.
			if (byUser) {
				expect(wakeService.requestWake).toHaveBeenCalledWith('thread-1');
				expect(jobRepository.markMailConsumed).not.toHaveBeenCalled();
			} else {
				expect(wakeService.requestWake).not.toHaveBeenCalled();
				expect(jobRepository.markMailConsumed).toHaveBeenCalled();
			}
		});

		it('requests no wake for a job that already ended', async () => {
			const { service, jobRepository } = setup();
			jobRepository.findByParentThread.mockResolvedValue([makeJob({ status: 'completed' })]);
			const wakeService = mock<AgentWakeService>();
			Container.set(AgentWakeService, wakeService);

			expect(await service.cancelForUser('agent-1', 'thread-1', 'job-1')).toBe('already-settled');
			expect(wakeService.requestWake).not.toHaveBeenCalled();
		});
	});

	it('still reports cancelled when the pubsub relay fails — the row is already claimed', async () => {
		const { service, jobRepository, publisher } = setup();
		jobRepository.findByParentThread.mockResolvedValue([makeJob()]);
		publisher.publishCommand.mockRejectedValue(new Error('redis down'));

		expect(await service.cancel('thread-1', 'job-1')).toBe('cancelled');
	});

	it('relays the abort via pubsub when the live handle is on another main', async () => {
		const { service, jobRepository, publisher } = setup();
		jobRepository.findByParentThread.mockResolvedValue([makeJob()]);

		const outcome = await service.cancel('thread-1', 'job-1');

		expect(outcome).toBe('cancelled');
		expect(publisher.publishCommand).toHaveBeenCalledWith({
			command: 'cancel-agent-background-job',
			payload: { jobId: 'job-1' },
		});
	});

	it('returns not-found for a job of another thread', async () => {
		const { service, jobRepository } = setup();
		jobRepository.findByParentThread.mockResolvedValue([]);

		expect(await service.cancel('thread-other', 'job-1')).toBe('not-found');
		expect(jobRepository.settleIfActive).not.toHaveBeenCalled();
	});

	it('returns already-settled when the claim loses', async () => {
		const { service, jobRepository, publisher } = setup();
		jobRepository.findByParentThread.mockResolvedValue([makeJob()]);
		jobRepository.settleIfActive.mockResolvedValue(false);
		const controller = new AbortController();
		service.registerAbortController('job-1', controller);

		expect(await service.cancel('thread-1', 'job-1')).toBe('already-settled');
		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'job-1',
			{ status: 'cancelled' },
			undefined,
			{},
		);
		expect(controller.signal.aborted).toBe(false);
		expect(publisher.publishCommand).not.toHaveBeenCalled();
	});
});

describe('handleCancelRelay', () => {
	it('aborts the local handle of the relayed job and nothing else', () => {
		const { service } = setup();
		const target = new AbortController();
		const other = new AbortController();
		service.registerAbortController('job-1', target);
		service.registerAbortController('job-2', other);

		service.handleCancelRelay({ jobId: 'job-1' });

		expect(target.signal.aborted).toBe(true);
		expect(other.signal.aborted).toBe(false);
	});

	it('is a no-op on a main that never held the handle', () => {
		const { service } = setup();

		expect(() => service.handleCancelRelay({ jobId: 'job-unknown' })).not.toThrow();
	});
});

describe('reconcile', () => {
	it('prunes settled rows past the retention cutoff', async () => {
		const { service, jobRepository } = setup();

		await service.reconcile();

		const cutoff = jobRepository.deleteSettledBefore.mock.calls[0][0];
		const expected = Date.now() - SETTLED_JOB_RETENTION_MS;
		expect(cutoff.getTime()).toBeGreaterThan(expected - 5000);
		expect(cutoff.getTime()).toBeLessThanOrEqual(expected);
	});

	it('fails jobs past their timeout and aborts their live handles', async () => {
		const { service, jobRepository } = setup();
		jobRepository.findActivePastTimeout.mockResolvedValue([makeJob()]);
		const controller = new AbortController();
		service.registerAbortController('job-1', controller);

		await service.reconcile();

		expect(controller.signal.aborted).toBe(true);
		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'job-1',
			expect.objectContaining({ status: 'failed', error: expect.stringContaining('Timed out') }),
			expect.objectContaining({ status: 'running', timeoutAt: expect.any(Date) }),
			{},
		);
	});

	it('still aborts a timed-out run and the rest of the batch when one settle write fails', async () => {
		const { service, jobRepository } = setup();
		const failing = makeJob({ id: 'job-1' });
		const next = makeJob({ id: 'job-2', childThreadId: 'child-thread-2' });
		jobRepository.findActivePastTimeout.mockResolvedValue([failing, next]);
		jobRepository.settleIfActive.mockRejectedValueOnce(new Error('db blip'));
		const failingController = new AbortController();
		const nextController = new AbortController();
		service.registerAbortController('job-1', failingController);
		service.registerAbortController('job-2', nextController);

		await service.reconcile();

		expect(failingController.signal.aborted).toBe(true);
		expect(nextController.signal.aborted).toBe(true);
		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'job-2',
			expect.objectContaining({ status: 'failed' }),
			expect.objectContaining({ status: 'running', timeoutAt: expect.any(Date) }),
			{},
		);
	});

	it('fails orphaned sub-agent jobs whose child run errored', async () => {
		const { service, jobRepository, executionRepository } = setup();
		jobRepository.findRunningJobs.mockImplementation(async (kind) =>
			kind === 'subagent' ? [makeJob()] : [],
		);
		executionRepository.findLatestStatusesByThreadIds.mockResolvedValue(
			new Map([['child-thread-1', { status: 'error', timeline: null }]]),
		);

		await service.reconcile();

		expect(jobRepository.findRunningJobs).toHaveBeenCalledWith('subagent', {});
		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'job-1',
			expect.objectContaining({ status: 'failed' }),
			expect.objectContaining({ status: 'running', timeoutAt: expect.any(Date) }),
			{},
		);
	});

	it('leaves orphaned jobs alone while their child run is still running', async () => {
		const { service, jobRepository, executionRepository } = setup();
		jobRepository.findRunningJobs.mockResolvedValue([makeJob()]);
		executionRepository.findLatestStatusesByThreadIds.mockResolvedValue(
			new Map([['child-thread-1', { status: 'running', timeline: null }]]),
		);

		await service.reconcile();

		expect(jobRepository.settleIfActive).not.toHaveBeenCalled();
	});

	it('stops between timed-out rows once the run is told to abort', async () => {
		const { service, jobRepository } = setup();
		const first = makeJob({ id: 'job-1' });
		const second = makeJob({ id: 'job-2', childThreadId: 'child-thread-2' });
		jobRepository.findActivePastTimeout.mockResolvedValue([first, second]);
		const firstHandle = new AbortController();
		const secondHandle = new AbortController();
		service.registerAbortController('job-1', firstHandle);
		service.registerAbortController('job-2', secondHandle);
		const run = new AbortController();
		jobRepository.settleIfActive.mockImplementation(async () => {
			run.abort();
			return true;
		});

		await service.reconcile(run.signal);

		expect(jobRepository.settleIfActive).toHaveBeenCalledTimes(1);
		expect(firstHandle.signal.aborted).toBe(true);
		expect(secondHandle.signal.aborted).toBe(false);
	});

	it('stops between orphaned rows once the run is told to abort', async () => {
		const { service, jobRepository, executionRepository } = setup();
		jobRepository.findRunningJobs.mockResolvedValue([
			makeJob({ id: 'job-1', childThreadId: 'child-thread-1' }),
			makeJob({ id: 'job-2', childThreadId: 'child-thread-2' }),
		]);
		executionRepository.findLatestStatusesByThreadIds.mockResolvedValue(
			new Map([
				['child-thread-1', { status: 'error', timeline: null }],
				['child-thread-2', { status: 'error', timeline: null }],
			]),
		);
		const run = new AbortController();
		jobRepository.settleIfActive.mockImplementation(async () => {
			run.abort();
			return true;
		});

		await service.reconcile(run.signal);

		expect(jobRepository.settleIfActive).toHaveBeenCalledTimes(1);
	});

	it('stops between requested workflow stops once the run is told to abort', async () => {
		const { service, jobRepository } = setup();
		jobRepository.findRunningJobs.mockResolvedValue([
			makeWorkflowJob({ id: 'wf-job-1', childExecutionId: null, pauseRequestId: 'stop-1' }),
			makeWorkflowJob({ id: 'wf-job-2', childExecutionId: null, pauseRequestId: 'stop-1' }),
		]);
		const run = new AbortController();
		jobRepository.settleIfActive.mockImplementation(async () => {
			run.abort();
			return true;
		});

		await service.reconcileWorkflowJobs(run.signal);

		expect(jobRepository.settleIfActive).toHaveBeenCalledTimes(1);
		expect(jobRepository.deleteSettledBefore).not.toHaveBeenCalled();
	});

	it('does nothing once the run is already aborted', async () => {
		const { service, jobRepository } = setup();
		const run = new AbortController();
		run.abort();

		await service.reconcile(run.signal);

		expect(jobRepository.findActivePastTimeout).not.toHaveBeenCalled();
		expect(jobRepository.deleteSettledBefore).not.toHaveBeenCalled();
	});
});

describe('registerWorkflowJob', () => {
	const workflowParams = {
		id: 'wf-job-1',
		parentAgentId: 'agent-1',
		parentThreadId: 'thread-1',
		parentResourceId: 'draft-chat:user-1',
		parentPrincipalHash: 'principal-hash',
		title: 'My Workflow',
		workflowId: 'workflow-1',
		executionId: 'exec-1',
	};

	it('allows a workflow handoff after the stop snapshot', async () => {
		const { service } = setup();
		const pause = vi.spyOn(service, 'requestPause');
		const cancel = vi.spyOn(service, 'cancel');

		await expect(service.registerWorkflowJob(workflowParams)).resolves.toEqual({
			status: 'started',
			jobId: 'wf-job-1',
		});
		expect(pause).not.toHaveBeenCalled();
		expect(cancel).not.toHaveBeenCalled();
	});

	it('registers a running workflow job keyed to its execution', async () => {
		const { service, jobRepository, updateBroadcaster } = setup();

		const receipt = await service.registerWorkflowJob(workflowParams);

		expect(receipt).toEqual({ status: 'started', jobId: 'wf-job-1' });
		expect(updateBroadcaster.notifyBackgroundJobsUpdated).toHaveBeenCalledWith(
			'agent-1',
			'thread-1',
		);
		expect(jobRepository.insertWorkflowJobOrGetExisting).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: 'workflow',
				childExecutionId: 'exec-1',
				workflowId: 'workflow-1',
			}),
			{},
		);
		// No timeout: the execution's own lifecycle governs how long it may wait.
		expect(jobRepository.insertWorkflowJobOrGetExisting.mock.calls[0][0]).not.toHaveProperty(
			'timeoutAt',
		);
		expect(jobRepository.countActiveSubAgentsByParentThread).not.toHaveBeenCalled();
	});

	it('converges a replayed registration on the job already tracking the execution', async () => {
		const { service, jobRepository, updateBroadcaster } = setup();
		jobRepository.insertWorkflowJobOrGetExisting.mockResolvedValue({
			inserted: false,
			existing: makeWorkflowJob({ id: 'wf-existing' }),
		});

		const receipt = await service.registerWorkflowJob(workflowParams);

		expect(receipt).toEqual({ status: 'started', jobId: 'wf-existing' });
		expect(updateBroadcaster.notifyBackgroundJobsUpdated).not.toHaveBeenCalled();
	});

	it('converges on the existing job even after it settled', async () => {
		const { service, jobRepository } = setup();
		jobRepository.insertWorkflowJobOrGetExisting.mockResolvedValue({
			inserted: false,
			existing: makeWorkflowJob({ id: 'wf-settled', status: 'completed' }),
		});

		const receipt = await service.registerWorkflowJob(workflowParams);

		expect(receipt).toEqual({ status: 'started', jobId: 'wf-settled' });
	});
});

describe('settleWorkflowJobByExecutionId', () => {
	it('retains partial progress when the workflow hook settles a selected cancellation', async () => {
		const { service, jobRepository } = setup();
		jobRepository.findRunningWorkflowJobByExecutionId.mockResolvedValue(
			makeWorkflowJob({ pauseRequestId: 'stop-1' }),
		);

		await service.settleWorkflowJobByExecutionId(
			'exec-1',
			{ status: 'cancelled', result: null },
			{
				Send: [{ data: { main: [[{ json: { sent: true } }]] } } as never],
				Wait: [{ data: { main: [[]] } } as never],
			},
		);

		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'wf-job-1',
			{
				status: 'cancelled',
				result: '{"Send":[{"sent":true}]}',
			},
			undefined,
			{},
		);
	});

	it('settles the running job tracking the execution', async () => {
		const { service, jobRepository } = setup();
		jobRepository.findRunningWorkflowJobByExecutionId.mockResolvedValue(makeWorkflowJob());

		const settled = await service.settleWorkflowJobByExecutionId('exec-1', {
			status: 'completed',
			result: '{"Set":[{"ok":true}]}',
		});

		expect(settled).toBe(true);
		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'wf-job-1',
			{
				status: 'completed',
				result: '{"Set":[{"ok":true}]}',
			},
			undefined,
			{},
		);
	});

	describe('output files', () => {
		const file = { fileId: 'file-1', fileName: 'chart.png', mimeType: 'image/png', sizeBytes: 3 };
		const binaryItem = {
			json: { ok: true },
			binary: { data: { data: '', mimeType: 'image/png' } },
		};
		const runData = { Chart: [{ data: { main: [[binaryItem]] } } as never] };

		it('stores the binary output of a completed job as files of the parent thread', async () => {
			const { service, jobRepository, fileBridge } = setup();
			jobRepository.findRunningWorkflowJobByExecutionId.mockResolvedValue(makeWorkflowJob());
			fileBridge.adoptFromItems.mockResolvedValue({ items: [], files: [file], skippedFiles: [] });

			await service.settleWorkflowJobByExecutionId('exec-1', { status: 'completed' }, runData);

			expect(fileBridge.adoptFromItems).toHaveBeenCalledWith([binaryItem], {
				agentId: 'agent-1',
				projectId: 'project-1',
				threadId: 'thread-1',
				resourceId: 'draft-chat:user-1',
				workflowId: 'workflow-1',
			});
			expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
				'wf-job-1',
				{ status: 'completed', files: [file], skippedFiles: null },
				undefined,
				{},
			);
		});

		it('stores the files of all nodes for a job that a stop request paused', async () => {
			const { service, jobRepository, fileBridge } = setup();
			const firstItem = {
				json: { first: true },
				binary: { data: { data: '', mimeType: 'image/png' } },
			};
			jobRepository.findRunningWorkflowJobByExecutionId.mockResolvedValue(
				makeWorkflowJob({ pauseRequestId: 'stop-1' }),
			);
			fileBridge.adoptFromItems.mockResolvedValue({ items: [], files: [file], skippedFiles: [] });

			await service.settleWorkflowJobByExecutionId(
				'exec-1',
				{ status: 'completed' },
				{
					Download: [{ data: { main: [[firstItem]] } } as never],
					...runData,
				},
			);

			expect(fileBridge.adoptFromItems).toHaveBeenCalledWith(
				[firstItem, binaryItem],
				expect.anything(),
			);
		});

		it('keeps the files that are too large to store', async () => {
			const { service, jobRepository, fileBridge } = setup();
			const skipped = { fileName: 'video.mp4', reason: 'The file is larger than 50 MB.' };
			jobRepository.findRunningWorkflowJobByExecutionId.mockResolvedValue(makeWorkflowJob());
			fileBridge.adoptFromItems.mockResolvedValue({
				items: [],
				files: [],
				skippedFiles: [skipped],
			});

			await service.settleWorkflowJobByExecutionId('exec-1', { status: 'completed' }, runData);

			expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
				'wf-job-1',
				{ status: 'completed', files: null, skippedFiles: [skipped] },
				undefined,
				{},
			);
		});

		it('stores no files for a failed job', async () => {
			const { service, jobRepository, fileBridge } = setup();
			jobRepository.findRunningWorkflowJobByExecutionId.mockResolvedValue(makeWorkflowJob());

			await service.settleWorkflowJobByExecutionId('exec-1', { status: 'failed' }, runData);

			expect(fileBridge.adoptFromItems).not.toHaveBeenCalled();
		});

		it('settles without files when the files cannot be stored', async () => {
			const { service, jobRepository, threadRepository } = setup();
			jobRepository.findRunningWorkflowJobByExecutionId.mockResolvedValue(makeWorkflowJob());
			threadRepository.findProjectId.mockRejectedValue(new Error('db down'));

			const settled = await service.settleWorkflowJobByExecutionId(
				'exec-1',
				{ status: 'completed' },
				runData,
			);

			expect(settled).toBe(true);
			expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
				'wf-job-1',
				{ status: 'completed', files: null, skippedFiles: null },
				undefined,
				{},
			);
		});

		it('deletes the stored files when another writer settled the job first', async () => {
			const { service, jobRepository, fileBridge } = setup();
			jobRepository.findRunningWorkflowJobByExecutionId.mockResolvedValue(makeWorkflowJob());
			jobRepository.settleIfActive.mockResolvedValue(false);
			fileBridge.adoptFromItems.mockResolvedValue({ items: [], files: [file], skippedFiles: [] });

			await service.settleWorkflowJobByExecutionId('exec-1', { status: 'completed' }, runData);

			expect(fileBridge.deleteFiles).toHaveBeenCalledWith(['file-1']);
		});

		it('keeps the files that the caller stored when another writer settled the job first', async () => {
			const { service, jobRepository, fileBridge } = setup();
			jobRepository.findRunningWorkflowJobByExecutionId.mockResolvedValue(makeWorkflowJob());
			jobRepository.settleIfActive.mockResolvedValue(false);

			await service.settleWorkflowJobByExecutionId(
				'exec-1',
				{ status: 'completed', files: [file] },
				runData,
			);

			expect(fileBridge.deleteFiles).not.toHaveBeenCalled();
		});

		it('deletes the stored files when reconciliation loses the settle', async () => {
			const { service, jobRepository, executionPersistence, fileBridge } = setup();
			jobRepository.findRunningJobs.mockImplementation(async (kind) =>
				kind === 'workflow' ? [makeWorkflowJob()] : [],
			);
			jobRepository.settleIfActive.mockResolvedValue(false);
			executionPersistence.findStatusesByIds.mockResolvedValue([
				{ id: 'exec-1', status: 'success' },
			]);
			executionPersistence.findSingleExecution.mockResolvedValue({
				status: 'success',
				data: { resultData: { runData } },
			} as never);
			fileBridge.adoptFromItems.mockResolvedValue({ items: [], files: [file], skippedFiles: [] });

			await service.reconcile();

			expect(fileBridge.deleteFiles).toHaveBeenCalledWith(['file-1']);
		});

		it('stores the files when reconciliation settles a finished job', async () => {
			const { service, jobRepository, executionPersistence, fileBridge } = setup();
			jobRepository.findRunningJobs.mockImplementation(async (kind) =>
				kind === 'workflow' ? [makeWorkflowJob()] : [],
			);
			executionPersistence.findStatusesByIds.mockResolvedValue([
				{ id: 'exec-1', status: 'success' },
			]);
			executionPersistence.findSingleExecution.mockResolvedValue({
				status: 'success',
				data: { resultData: { runData } },
			} as never);
			fileBridge.adoptFromItems.mockResolvedValue({ items: [], files: [file], skippedFiles: [] });

			await service.reconcile();

			expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
				'wf-job-1',
				expect.objectContaining({ status: 'completed', files: [file] }),
				undefined,
				{},
			);
		});
	});

	it('is a no-op when no running job tracks the execution', async () => {
		const { service, jobRepository } = setup();
		jobRepository.findRunningWorkflowJobByExecutionId.mockResolvedValue(null);

		const settled = await service.settleWorkflowJobByExecutionId('exec-1', { status: 'failed' });

		expect(settled).toBe(false);
		expect(jobRepository.settleIfActive).not.toHaveBeenCalled();
	});
});

describe('cancel — workflow jobs', () => {
	afterEach(() => {
		Container.reset();
	});

	it('stops the execution, then claims the row', async () => {
		const { service, jobRepository } = setup();
		jobRepository.findByParentThread.mockResolvedValue([makeWorkflowJob()]);
		const executionService = mock<ExecutionService>();
		Container.set(ExecutionService, executionService);

		const outcome = await service.cancel('thread-1', 'wf-job-1');

		expect(outcome).toBe('cancelled');
		expect(executionService.stop).toHaveBeenCalledWith('exec-1', ['workflow-1']);
		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'wf-job-1',
			{ status: 'cancelled' },
			undefined,
			{},
		);
		expect(executionService.stop.mock.invocationCallOrder[0]).toBeLessThan(
			jobRepository.settleIfActive.mock.invocationCallOrder[0],
		);
	});

	it('reports already-settled and leaves the row to reconciliation when the execution already finished', async () => {
		const { service, jobRepository } = setup();
		jobRepository.findByParentThread.mockResolvedValue([makeWorkflowJob()]);
		const executionService = mock<ExecutionService>();
		executionService.stop.mockRejectedValue(new WorkflowOperationError('already finished'));
		Container.set(ExecutionService, executionService);

		expect(await service.cancel('thread-1', 'wf-job-1')).toBe('already-settled');
		expect(jobRepository.settleIfActive).not.toHaveBeenCalled();
	});

	it('logs and rethrows an unexpected stop failure with the row still running', async () => {
		const { service, jobRepository, logger } = setup();
		jobRepository.findByParentThread.mockResolvedValue([makeWorkflowJob()]);
		const executionService = mock<ExecutionService>();
		executionService.stop.mockRejectedValue(new Error('db down'));
		Container.set(ExecutionService, executionService);

		await expect(service.cancel('thread-1', 'wf-job-1')).rejects.toThrow('db down');
		expect(jobRepository.settleIfActive).not.toHaveBeenCalled();
		expect(logger.error).toHaveBeenCalledWith(
			expect.stringContaining('may still be running'),
			expect.objectContaining({ jobId: 'wf-job-1', executionId: 'exec-1', error: 'db down' }),
		);
	});

	it('reports already-settled for a row that is no longer running', async () => {
		const { service, jobRepository } = setup();
		jobRepository.findByParentThread.mockResolvedValue([makeWorkflowJob({ status: 'completed' })]);
		const executionService = mock<ExecutionService>();
		Container.set(ExecutionService, executionService);

		expect(await service.cancel('thread-1', 'wf-job-1')).toBe('already-settled');
		expect(executionService.stop).not.toHaveBeenCalled();
	});

	it('claims a row that lost its execution id without attempting a stop', async () => {
		const { service, jobRepository } = setup();
		jobRepository.findByParentThread.mockResolvedValue([
			makeWorkflowJob({ childExecutionId: null }),
		]);
		const executionService = mock<ExecutionService>();
		Container.set(ExecutionService, executionService);

		const outcome = await service.cancel('thread-1', 'wf-job-1');

		expect(outcome).toBe('cancelled');
		expect(executionService.stop).not.toHaveBeenCalled();
	});
});

describe('reconcile — workflow jobs', () => {
	afterEach(() => Container.reset());

	it('retries persisted workflow stops after restart even with background tasks disabled', async () => {
		const { service, jobRepository, executionPersistence } = setup();
		const jobs = [
			makeWorkflowJob({ pauseRequestId: 'stop-1' }),
			makeWorkflowJob({ id: 'wf-job-2', childExecutionId: 'exec-2', pauseRequestId: 'stop-1' }),
			makeWorkflowJob({ id: 'other-job', childExecutionId: 'other-execution' }),
		];
		jobRepository.findRunningJobs.mockImplementation(async (kind) =>
			jobs.filter((job) => job.kind === kind),
		);
		executionPersistence.findStatusesByIds.mockResolvedValue(
			jobs.map((job) => ({ id: job.childExecutionId!, status: 'waiting' })),
		);
		const executionService = mock<ExecutionService>();
		executionService.stop.mockRejectedValueOnce(new Error('Worker unavailable'));
		Container.set(ExecutionService, executionService);

		await service.reconcileWorkflowJobs();

		expect(executionService.stop.mock.calls).toEqual([
			['exec-1', ['workflow-1']],
			['exec-2', ['workflow-1']],
		]);
		expect(jobRepository.settleIfActive).toHaveBeenCalledExactlyOnceWith(
			'wf-job-2',
			{ status: 'cancelled', result: null },
			undefined,
			{},
		);
		expect(jobRepository.markMailConsumed).not.toHaveBeenCalled();
	});

	it.each([true, false])(
		'restores a completed approval decision after restart: %s',
		async (approved) => {
			const { service, jobRepository, executionPersistence, fileBridge, logger } = setup();
			const job = makeWorkflowJob({ kind: 'approval' });
			jobRepository.findRunningJobs.mockImplementation(async (kind) =>
				kind === 'approval' ? [job] : [],
			);
			executionPersistence.findStatusesByIds.mockResolvedValue([
				{ id: 'exec-1', status: 'success' },
			]);
			executionPersistence.findSingleExecution.mockResolvedValue({
				status: 'success',
				workflowData: { connections: {} },
				data: createRunExecutionData({
					resultData: {
						runData: {
							Review: [
								{
									executionTime: 0,
									startTime: 0,
									executionIndex: 0,
									source: [],
									data: { main: [[{ json: { approved } }]] },
								},
							],
						},
					},
				}),
			} as IExecutionResponse);

			await service.reconcileWorkflowJobs();

			expect(logger.warn).not.toHaveBeenCalled();
			expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
				job.id,
				expect.objectContaining({ status: 'completed', result: JSON.stringify({ approved }) }),
				undefined,
				{},
			);
			expect(fileBridge.adoptFromItems).not.toHaveBeenCalled();
		},
	);

	it('settles a job whose execution already reached a terminal state, carrying its output', async () => {
		const { service, jobRepository, executionPersistence } = setup();
		jobRepository.findRunningJobs.mockImplementation(async (kind) =>
			kind === 'workflow' ? [makeWorkflowJob()] : [],
		);
		executionPersistence.findStatusesByIds.mockResolvedValue([{ id: 'exec-1', status: 'success' }]);
		executionPersistence.findSingleExecution.mockResolvedValue({
			status: 'success',
			data: {
				resultData: { runData: { Set: [{ data: { main: [[{ json: { ok: true } }]] } }] } },
			},
		} as never);

		await service.reconcile();

		expect(executionPersistence.findStatusesByIds).toHaveBeenCalledTimes(1);
		expect(executionPersistence.findStatusesByIds).toHaveBeenCalledWith(['exec-1']);
		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'wf-job-1',
			expect.objectContaining({ status: 'completed', result: '{"Set":[{"ok":true}]}' }),
			undefined,
			{},
		);
	});

	it('fails a job whose execution no longer exists, saying the outcome is unknown', async () => {
		const { service, jobRepository, executionPersistence } = setup();
		jobRepository.findRunningJobs.mockImplementation(async (kind) =>
			kind === 'workflow' ? [makeWorkflowJob()] : [],
		);
		executionPersistence.findStatusesByIds.mockResolvedValue([]);

		await service.reconcile();

		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'wf-job-1',
			expect.objectContaining({
				status: 'failed',
				error: expect.stringContaining('outcome is unknown'),
			}),
			undefined,
			{},
		);
	});

	it('settles with a null result when the finished execution’s data cannot be read', async () => {
		const { service, jobRepository, executionPersistence } = setup();
		jobRepository.findRunningJobs.mockImplementation(async (kind) =>
			kind === 'workflow' ? [makeWorkflowJob()] : [],
		);
		executionPersistence.findStatusesByIds.mockResolvedValue([{ id: 'exec-1', status: 'success' }]);
		executionPersistence.findSingleExecution.mockRejectedValue(new Error('data bundle unreadable'));

		await service.reconcile();

		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'wf-job-1',
			expect.objectContaining({ status: 'completed', result: null }),
			undefined,
			{},
		);
	});

	it('reads all candidate statuses in one batch and settles the rest when one settle fails', async () => {
		const { service, jobRepository, executionPersistence } = setup();
		jobRepository.findRunningJobs.mockImplementation(async (kind) =>
			kind === 'workflow'
				? [makeWorkflowJob(), makeWorkflowJob({ id: 'wf-job-2', childExecutionId: 'exec-2' })]
				: [],
		);
		executionPersistence.findStatusesByIds.mockResolvedValue([
			{ id: 'exec-1', status: 'error' },
			{ id: 'exec-2', status: 'error' },
		]);
		jobRepository.settleIfActive.mockImplementation(async (id) => {
			if (id === 'wf-job-1') throw new Error('db down');
			return true;
		});

		await service.reconcile();

		expect(executionPersistence.findStatusesByIds).toHaveBeenCalledWith(['exec-1', 'exec-2']);
		expect(jobRepository.settleIfActive).toHaveBeenCalledTimes(2);
		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'wf-job-2',
			expect.objectContaining({ status: 'failed' }),
			undefined,
			{},
		);
	});

	it('settles nothing when the batched status read fails', async () => {
		const { service, jobRepository, executionPersistence } = setup();
		jobRepository.findRunningJobs.mockImplementation(async (kind) =>
			kind === 'workflow' ? [makeWorkflowJob()] : [],
		);
		executionPersistence.findStatusesByIds.mockRejectedValue(new Error('db down'));

		await service.reconcile();

		expect(jobRepository.settleIfActive).not.toHaveBeenCalled();
	});

	it('leaves a still-waiting execution alone — workflow jobs have no timeout', async () => {
		const { service, jobRepository, executionPersistence } = setup();
		jobRepository.findRunningJobs.mockImplementation(async (kind) =>
			kind === 'workflow' ? [makeWorkflowJob()] : [],
		);
		executionPersistence.findStatusesByIds.mockResolvedValue([{ id: 'exec-1', status: 'waiting' }]);

		await service.reconcile();

		expect(jobRepository.settleIfActive).not.toHaveBeenCalled();
	});
});

describe('listForThread — workflow jobs', () => {
	it('settles a running workflow row whose execution finished (settle-on-check)', async () => {
		const { service, jobRepository, executionPersistence } = setup();
		jobRepository.findByParentThread
			.mockResolvedValueOnce([makeWorkflowJob()])
			.mockResolvedValueOnce([makeWorkflowJob({ status: 'cancelled' })]);
		executionPersistence.findStatusesByIds.mockResolvedValue([
			{ id: 'exec-1', status: 'canceled' },
		]);

		const jobs = await service.listForThread('thread-1');

		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'wf-job-1',
			expect.objectContaining({ status: 'cancelled' }),
			undefined,
			{},
		);
		expect(jobs[0].status).toBe('cancelled');
		expect(jobs[0].childExecutionId).toBe('exec-1');
	});
});

describe('settlementStatusForExecution', () => {
	it('maps terminal execution statuses onto job settlement statuses', () => {
		expect(settlementStatusForExecution('success')).toBe('completed');
		expect(settlementStatusForExecution('canceled')).toBe('cancelled');
		expect(settlementStatusForExecution('error')).toBe('failed');
		expect(settlementStatusForExecution('crashed')).toBe('failed');
	});
});

describe('serializeWorkflowJobResult', () => {
	it('serializes result data and bounds its size', () => {
		expect(serializeWorkflowJobResult(undefined)).toBeNull();
		expect(serializeWorkflowJobResult({})).toBeNull();
		expect(serializeWorkflowJobResult({ Set: [{ ok: true }] })).toBe('{"Set":[{"ok":true}]}');

		const oversized = serializeWorkflowJobResult({ Set: ['x'.repeat(20_000)] });
		expect(oversized?.length).toBeLessThan(WORKFLOW_JOB_RESULT_MAX_CHARS + 100);
		expect(oversized).toContain('truncated');
	});

	it('truncates exactly at the cap and leaves a result at the cap untouched', () => {
		const atCap = { S: 'x'.repeat(WORKFLOW_JOB_RESULT_MAX_CHARS - '{"S":""}'.length) };
		const atCapSerialized = JSON.stringify(atCap);
		expect(atCapSerialized.length).toBe(WORKFLOW_JOB_RESULT_MAX_CHARS);
		expect(serializeWorkflowJobResult(atCap)).toBe(atCapSerialized);

		const overCap = { S: 'x'.repeat(WORKFLOW_JOB_RESULT_MAX_CHARS) };
		const overCapSerialized = JSON.stringify(overCap);
		expect(serializeWorkflowJobResult(overCap)).toBe(
			`${overCapSerialized.slice(0, WORKFLOW_JOB_RESULT_MAX_CHARS)}… [truncated, full data on execution]`,
		);
	});
});

describe('background task update failures', () => {
	afterEach(() => Container.reset());

	it('reads orphan candidates without reconciliation or notifications', async () => {
		const { service, jobRepository, executionRepository, executionPersistence, updateBroadcaster } =
			setup({ backgroundTasksEnabled: true });
		const wake = mock<AgentWakeService>();
		Container.set(AgentWakeService, wake);
		jobRepository.findGroupCandidates.mockResolvedValue([makeJob(), makeWorkflowJob()]);
		executionRepository.findLatestStatusesByThreadIds.mockResolvedValue(
			new Map([['child-thread-1', { status: 'error', timeline: null }]]),
		);
		executionPersistence.findStatusesByIds.mockResolvedValue([{ id: 'exec-1', status: 'success' }]);

		expect(await service.listCurrentGroupForThread('agent-1', 'thread-1')).toHaveLength(2);
		expect(executionRepository.findLatestStatusesByThreadIds).not.toHaveBeenCalled();
		expect(executionPersistence.findStatusesByIds).not.toHaveBeenCalled();
		expect(jobRepository.settleIfActive).not.toHaveBeenCalled();
		expect(updateBroadcaster.notifyBackgroundJobsUpdated).not.toHaveBeenCalled();
		expect(wake.requestWake).not.toHaveBeenCalled();
	});

	it('uses the start time when a terminal job has no settlement time and orders ties by ID', async () => {
		const { service, jobRepository } = setup();
		jobRepository.findGroupCandidates.mockResolvedValue([
			makeJob({ id: 'b', createdAt: new Date(1000), status: 'completed' }),
			makeJob({ id: 'a', createdAt: new Date(1000), status: 'failed' }),
		]);
		expect(
			(await service.listCurrentGroupForThread('agent-1', 'thread-1')).map(({ id }) => id),
		).toEqual(['a', 'b']);
		jobRepository.findGroupCandidates.mockResolvedValue([
			makeJob({ id: 'a', createdAt: new Date(1000), status: 'completed' }),
			makeJob({ id: 'b', createdAt: new Date(2000), status: 'completed' }),
		]);
		expect(
			(await service.listCurrentGroupForThread('agent-1', 'thread-1')).map(({ id }) => id),
		).toEqual(['b']);
	});

	it('preserves settlement when the job lookup fails', async () => {
		const { service, jobRepository, updateBroadcaster } = setup({ backgroundTasksEnabled: true });
		const wake = mock<AgentWakeService>();
		Container.set(AgentWakeService, wake);
		jobRepository.findById.mockRejectedValue(new Error('lookup failed'));
		await expect(service.settle('job-1', { status: 'completed' })).resolves.toBe(true);
		expect(jobRepository.findById).toHaveBeenCalledOnce();
		expect(updateBroadcaster.notifyBackgroundJobsUpdated).not.toHaveBeenCalled();
		expect(wake.requestWake).not.toHaveBeenCalled();
	});

	it('requests a wake when notification fails after a successful lookup', async () => {
		const { service, jobRepository, updateBroadcaster } = setup({ backgroundTasksEnabled: true });
		const wake = mock<AgentWakeService>();
		Container.set(AgentWakeService, wake);
		jobRepository.findById.mockResolvedValue(makeJob());
		updateBroadcaster.notifyBackgroundJobsUpdated.mockImplementation(() => {
			throw new Error('notification failed');
		});
		await expect(service.settle('job-1', { status: 'completed' })).resolves.toBe(true);
		expect(jobRepository.findById).toHaveBeenCalledOnce();
		expect(wake.requestWake).toHaveBeenCalledWith('thread-1');
	});

	it('skips notification when no results are consumed', async () => {
		const { service, jobRepository, updateBroadcaster } = setup();
		const wakeService = mock<AgentWakeService>();
		wakeService.isWakeActive.mockReturnValue(false);
		Container.set(AgentWakeService, wakeService);
		jobRepository.markMailConsumed.mockResolvedValue(0);
		await expect(service.markMailConsumed('thread-1', ['job-1'])).resolves.toBe(0);
		expect(jobRepository.findById).not.toHaveBeenCalled();
		expect(updateBroadcaster.notifyBackgroundJobsUpdated).not.toHaveBeenCalled();
	});

	it.each(['success', 'zero', 'consume-error', 'lookup-error'] as const)(
		'notifies workflow cancellation when consumption has outcome %s',
		async (outcome) => {
			const { service, jobRepository, updateBroadcaster } = setup();
			const job = makeWorkflowJob();
			Container.set(ExecutionService, mock<ExecutionService>());
			jobRepository.findByParentThread.mockResolvedValue([job]);
			jobRepository.findById.mockResolvedValue(job);
			jobRepository.markMailConsumed.mockResolvedValue(outcome === 'zero' ? 0 : 1);
			if (outcome === 'consume-error')
				jobRepository.markMailConsumed.mockRejectedValue(new Error('consume failed'));
			if (outcome === 'lookup-error')
				jobRepository.findById.mockRejectedValue(new Error('lookup failed'));
			await expect(service.cancel('thread-1', job.id)).resolves.toBe('cancelled');
			expect(updateBroadcaster.notifyBackgroundJobsUpdated).toHaveBeenCalledWith(
				'agent-1',
				'thread-1',
			);
			expect(updateBroadcaster.notifyBackgroundJobsUpdated).toHaveBeenCalledTimes(
				outcome === 'success' ? 2 : 1,
			);
		},
	);
});

describe('approval request expiry', () => {
	afterEach(() => Container.reset());

	function expiredApproval() {
		const fixture = setup();
		const job = makeWorkflowJob({
			kind: 'approval',
			parentRunId: 'run-1',
			timeoutAt: new Date(Date.now() - 1000),
		});
		const marker = {
			agentId: job.parentAgentId,
			projectId: 'project',
			threadId: job.parentThreadId,
			runId: 'run-1',
			toolCallId: 'call',
			integrationType: 'n8n_chat',
			userId: 'user',
		};
		const executionService = mock<ExecutionService>();
		const resumes = mock<AgentWorkflowToolResumeService>();
		Container.set(ExecutionService, executionService);
		Container.set(AgentWorkflowToolResumeService, resumes);
		fixture.jobRepository.findUnconsumedApprovalsPastTimeout.mockResolvedValue([job]);
		fixture.jobRepository.findById.mockResolvedValue({
			...job,
			status: 'failed',
			error: APPROVAL_EXPIRED_ERROR,
			settledAt: new Date(),
		});
		fixture.checkpointStorage.getStatus.mockResolvedValue({
			status: 'active',
			checkpoint: { status: 'suspended' },
		} as never);
		fixture.executionPersistence.findSingleExecution.mockResolvedValue(
			mock<IExecutionResponse>({
				status: 'canceled',
				data: { ...createRunExecutionData(), parentAgentRun: marker },
			}),
		);
		return { ...fixture, job, marker, executionService, resumes };
	}

	it('stops an expired wait and resumes the same Agent when background tasks are disabled', async () => {
		const { service, jobRepository, job, marker, executionService, resumes } = expiredApproval();
		await service.reconcileWorkflowJobs();
		expect(executionService.stop).toHaveBeenCalledWith('exec-1', ['workflow-1']);
		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			job.id,
			{ status: 'failed', error: APPROVAL_EXPIRED_ERROR },
			{ status: 'running', timeoutAt: job.timeoutAt },
			{},
		);
		expect(resumes.resumeIfSuspended).toHaveBeenCalledWith(marker, 'canceled');
		expect(executionService.stop.mock.invocationCallOrder[0]).toBeLessThan(
			jobRepository.settleIfActive.mock.invocationCallOrder[0],
		);
	});

	it('keeps a failed stop retryable for the next reconciliation', async () => {
		const { service, jobRepository, executionService, resumes } = expiredApproval();
		executionService.stop.mockRejectedValueOnce(new Error('Stop unavailable'));
		await service.reconcileWorkflowJobs();
		expect(jobRepository.settleIfActive).not.toHaveBeenCalled();
		expect(resumes.resumeIfSuspended).not.toHaveBeenCalled();
		await service.reconcileWorkflowJobs();
		expect(executionService.stop).toHaveBeenCalledTimes(2);
		expect(resumes.resumeIfSuspended).toHaveBeenCalledOnce();
	});

	it('retries a missed resume after the request has already expired', async () => {
		const { service, job, jobRepository, executionService, resumes } = expiredApproval();
		job.status = 'failed';
		job.settledAt = new Date();
		executionService.stop.mockRejectedValue(
			new WorkflowOperationError('Execution already stopped'),
		);
		jobRepository.settleIfActive.mockResolvedValue(false);
		await service.reconcileWorkflowJobs();
		expect(resumes.resumeIfSuspended).toHaveBeenCalledOnce();
	});

	it('keeps a decision that won the settlement race before its deadline', async () => {
		const { service, job, jobRepository, resumes } = expiredApproval();
		jobRepository.settleIfActive.mockResolvedValue(false);
		jobRepository.findById.mockResolvedValue({
			...job,
			status: 'completed',
			error: null,
			settledAt: new Date((job.timeoutAt?.getTime() ?? 0) - 1000),
			result: '{"approved":true}',
		});
		await service.expireApprovalJob(job);
		expect(resumes.resumeIfSuspended).not.toHaveBeenCalled();
	});

	it('releases an expired receipt when the Agent checkpoint is gone', async () => {
		const { service, job, checkpointStorage, jobRepository, resumes } = expiredApproval();
		checkpointStorage.getStatus.mockResolvedValue({ status: 'not-found' });
		await service.expireApprovalJob(job);
		expect(jobRepository.consumeApprovalJob).toHaveBeenCalledWith('exec-1', {});
		expect(resumes.resumeIfSuspended).not.toHaveBeenCalled();
	});

	it('does not expire a request without a deadline', async () => {
		const { service, job, executionService, resumes } = expiredApproval();
		job.timeoutAt = null;
		await service.expireApprovalJob(job);
		expect(executionService.stop).not.toHaveBeenCalled();
		expect(resumes.resumeIfSuspended).not.toHaveBeenCalled();
	});

	it('does not resume a marker from another run', async () => {
		const { service, job, resumes } = expiredApproval();
		job.parentRunId = 'another-run';
		await service.expireApprovalJob(job);
		expect(resumes.resumeIfSuspended).not.toHaveBeenCalled();
	});

	it('rejects a successful workflow that completes after the deadline', async () => {
		const { service, jobRepository, job } = expiredApproval();
		jobRepository.findRunningWorkflowJobByExecutionId.mockResolvedValue(job);
		await service.settleWorkflowJobByExecutionId('exec-1', {
			status: 'completed',
			result: '{"approved":true}',
		});
		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			job.id,
			{ status: 'failed', error: APPROVAL_EXPIRED_ERROR },
			undefined,
			{},
		);
	});

	it('persists a configured approval deadline when it registers the job', async () => {
		const { service, jobRepository, job } = expiredApproval();
		await service.registerWorkflowJob({
			id: job.id,
			kind: 'approval',
			parentRunId: 'run-1',
			parentAgentId: job.parentAgentId,
			parentThreadId: job.parentThreadId,
			parentResourceId: job.parentResourceId,
			parentPrincipalHash: job.parentPrincipalHash,
			title: job.title,
			workflowId: 'workflow-1',
			executionId: 'exec-1',
			timeoutAt: job.timeoutAt ?? undefined,
		});
		expect(jobRepository.insertWorkflowJobOrGetExisting).toHaveBeenCalledWith(
			expect.objectContaining({ kind: 'approval', timeoutAt: job.timeoutAt }),
			{},
		);
	});
});

it('reserves selected plan jobs and releases tasks after they resume', async () => {
	const {
		service,
		plans,
		cancellation,
		executionRepository,
		messageRepository,
		jobRepository,
		updateBroadcaster,
	} = setup();
	cancellation.findTaskStop.mockResolvedValue({
		threadId: 'thread-1',
		planId: 'saved-plan',
		requestedAt: new Date().toISOString(),
		generation: { jobIds: [], threadIds: [], executionIds: [] },
		failures: [],
		pause: { id: 'stop' },
	});
	executionRepository.findExecution.mockResolvedValue(
		mock<AgentExecution>({ threadId: 'thread-1', status: 'running' }),
	);
	messageRepository.findExecutionInputs.mockResolvedValue(
		new Map([
			[
				'execution-1',
				[
					mock<AgentMessageEntity>({
						role: 'user',
						origin: null,
						threadId: 'thread-1',
						resourceId: 'draft-chat:user-1',
						createdAt: new Date(),
					}),
				],
			],
		]),
	);

	const job = makeJob({
		status: 'paused',
		notifiedAt: new Date(),
		pauseRequestId: 'stop',
		planId: 'saved-plan',
		planTaskId: 'task-1',
	});
	plans.selectStoppedTasks.mockResolvedValue({
		status: 'selected',
		planId: 'saved-plan',
		stopId: 'stop',
		taskIds: ['task-1', 'task-2'],
		jobs: [job],
		blocked: [],
	});
	jobRepository.reservePlanJobs.mockResolvedValue('reserved');

	const result = await service.preparePausedResume(
		'agent-1',
		'thread-1',
		'draft-chat:user-1',
		'execution-1',
	);

	expect(plans.selectStoppedTasks).toHaveBeenCalledWith('thread-1', 'saved-plan', undefined);
	expect(jobRepository.reservePlanJobs).toHaveBeenCalledWith(
		'thread-1',
		'stop',
		[job.id],
		expect.any(Date),
		MAX_RUNNING_JOBS_PER_THREAD,
		{},
	);
	expect(result).toMatchObject({
		status: 'ready',
		jobs: [job],
		selection: { planId: 'saved-plan', stopId: 'stop', taskIds: ['task-1', 'task-2'] },
	});

	await service.finishPlanResume('agent-1', 'thread-1', {
		planId: 'saved-plan',
		stopId: 'stop',
		taskIds: ['task-1', 'task-2'],
	});

	expect(plans.releaseStoppedTasks).toHaveBeenCalledWith('thread-1', 'saved-plan', 'stop', [
		'task-1',
		'task-2',
	]);
	expect(updateBroadcaster.notifyBackgroundJobsUpdated).toHaveBeenCalledWith('agent-1', 'thread-1');
});

describe('approval receipt retention', () => {
	it.each(['not-found', 'expired', 'pending', 'consumed', 'running'] as const)(
		'releases a receipt only after checkpoint consumption: %s',
		async (state) => {
			const { service, jobRepository, checkpointStorage } = setup();
			const job = makeWorkflowJob({ kind: 'approval', status: 'completed', parentRunId: 'run-1' });
			jobRepository.findUnconsumedSettledApprovals.mockImplementation(async (parent) =>
				parent && 'runId' in parent && parent.runId === 'run-1' && parent.agentId === 'agent-1'
					? [job]
					: [],
			);
			checkpointStorage.getStatus.mockResolvedValue(
				state === 'not-found' || state === 'expired'
					? { status: state }
					: ({
							status: 'active',
							checkpoint: {
								status: state === 'running' ? 'running' : 'suspended',
								pendingToolCalls:
									state === 'pending'
										? {
												call: {
													suspended: true,
													continuation: { __agentDecisionWorkflow: true, executionId: 'exec-1' },
												},
											}
										: {},
							},
						} as never),
			);
			await service.consumeSettledApprovals('run-1', 'agent-1');
			// A running step checkpoint means the suspension is not saved yet: the
			// job list is not even read, same as a missing checkpoint.
			if (state !== 'not-found' && state !== 'running') {
				expect(jobRepository.findUnconsumedSettledApprovals).toHaveBeenCalledWith(
					{ runId: 'run-1', agentId: 'agent-1' },
					{},
				);
			}
			expect(jobRepository.consumeApprovalJob).toHaveBeenCalledTimes(
				state === 'expired' || state === 'consumed' ? 1 : 0,
			);
		},
	);
});

it('recovers a decision that finishes before the Agent checkpoint is saved', async () => {
	const { service, jobRepository, executionPersistence, checkpointStorage } = setup();
	const parent = {
		agentId: 'agent-1',
		projectId: 'project-1',
		threadId: 'thread-1',
		runId: 'run-1',
		toolCallId: 'call',
		integrationType: 'slack',
	};
	const job = makeWorkflowJob({
		kind: 'approval',
		status: 'completed',
		parentRunId: parent.runId,
		result: '{"approved":true}',
	});
	jobRepository.findUnconsumedSettledApprovals.mockResolvedValue([job]);
	executionPersistence.findSingleExecution.mockResolvedValue({
		status: 'success',
		data: { parentAgentRun: parent },
	} as never);
	const resume = mock<AgentWorkflowToolResumeService>();
	Container.set(AgentWorkflowToolResumeService, resume);
	checkpointStorage.getStatus.mockResolvedValue({ status: 'not-found' });
	await service.reconcileWorkflowJobs();
	expect(resume.resumeIfSuspended).not.toHaveBeenCalled();
	expect(jobRepository.consumeApprovalJob).not.toHaveBeenCalled();
	checkpointStorage.getStatus.mockResolvedValue({
		status: 'active',
		checkpoint: {
			status: 'suspended',
			pendingToolCalls: {
				call: {
					suspended: true,
					continuation: { __agentDecisionWorkflow: true, executionId: 'exec-1' },
				},
			},
		},
	} as never);
	await service.reconcileWorkflowJobs();
	expect(resume.resumeIfSuspended).toHaveBeenCalledWith(parent, 'success');
	expect(jobRepository.consumeApprovalJob).not.toHaveBeenCalled();
});

describe('approval jobs', () => {
	afterEach(() => Container.reset());

	function reviewOutput(json: IDataObject): ITaskData {
		return {
			executionTime: 0,
			startTime: 0,
			executionIndex: 0,
			source: [],
			data: { main: [[{ json }]] },
		};
	}

	it('stops a running approval when the user stops background tasks', async () => {
		const { service, jobRepository } = setup();
		const job = makeWorkflowJob({ kind: 'approval', pauseRequestId: 'stop-1' });
		jobRepository.findByParentThread.mockResolvedValue([job]);
		const executionService = mock<ExecutionService>();
		Container.set(ExecutionService, executionService);

		await service.requestPause('agent-1', 'thread-1', 'draft-chat:user-1');

		expect(executionService.stop).toHaveBeenCalledWith('exec-1', ['workflow-1']);
		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			job.id,
			expect.objectContaining({ status: 'cancelled' }),
			undefined,
			{},
		);
	});

	it('stores the decision when the live completion settles an approval', async () => {
		const { service, jobRepository } = setup();
		jobRepository.findRunningWorkflowJobByExecutionId.mockResolvedValue(
			makeWorkflowJob({ kind: 'approval' }),
		);

		await service.settleWorkflowJobByExecutionId(
			'exec-1',
			{ status: 'completed', result: null },
			{ Review: [reviewOutput({ approved: true })] },
			{},
		);

		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'wf-job-1',
			expect.objectContaining({ status: 'completed', result: '{"approved":true}' }),
			undefined,
			{},
		);
	});

	it.each([
		{ name: 'no output', runData: {} },
		{
			name: 'two terminal nodes',
			runData: {
				A: [reviewOutput({ approved: true })],
				B: [reviewOutput({ approved: false })],
			},
		},
		{ name: 'an invalid decision', runData: { Review: [reviewOutput({ approved: 'yes' })] } },
	])('fails an approval whose decision workflow returns $name', async ({ runData }) => {
		const { service, jobRepository } = setup();
		jobRepository.findRunningWorkflowJobByExecutionId.mockResolvedValue(
			makeWorkflowJob({ kind: 'approval' }),
		);

		await service.settleWorkflowJobByExecutionId(
			'exec-1',
			{ status: 'completed', result: null },
			runData as never,
			{},
		);

		expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
			'wf-job-1',
			expect.objectContaining({ status: 'failed', error: expect.any(String) }),
			undefined,
			{},
		);
	});

	describe('decision that finished before its deadline', () => {
		function finishedApproval(stoppedAt: Date) {
			const fixture = setup();
			const timeoutAt = new Date(Date.now() - 60_000);
			const job = makeWorkflowJob({ kind: 'approval', parentRunId: 'run-1', timeoutAt });
			const executionService = mock<ExecutionService>();
			const resumes = mock<AgentWorkflowToolResumeService>();
			Container.set(ExecutionService, executionService);
			Container.set(AgentWorkflowToolResumeService, resumes);
			fixture.executionPersistence.findSingleExecution.mockResolvedValue({
				status: 'success',
				stoppedAt,
				workflowData: { connections: {} },
				data: createRunExecutionData({
					resultData: { runData: { Review: [reviewOutput({ approved: true })] } },
				}),
			} as unknown as IExecutionResponse);
			return { ...fixture, job, timeoutAt, executionService, resumes };
		}

		it('settles the decision with the execution end time instead of expiring it', async () => {
			const stoppedAt = new Date(Date.now() - 120_000);
			const { service, job, jobRepository, executionService } = finishedApproval(stoppedAt);

			await service.expireApprovalJob(job);

			expect(executionService.stop).not.toHaveBeenCalled();
			expect(jobRepository.settleIfActive).toHaveBeenCalledExactlyOnceWith(
				job.id,
				expect.objectContaining({
					status: 'completed',
					result: '{"approved":true}',
					settledAt: stoppedAt,
				}),
				undefined,
				{},
			);
		});

		it('settles the decision during reconciliation', async () => {
			const stoppedAt = new Date(Date.now() - 120_000);
			const { service, job, jobRepository, executionPersistence } = finishedApproval(stoppedAt);
			jobRepository.findRunningJobs.mockImplementation(async (kind) =>
				kind === 'approval' ? [job] : [],
			);
			executionPersistence.findStatusesByIds.mockResolvedValue([
				{ id: 'exec-1', status: 'success' },
			]);

			await service.reconcileWorkflowJobs();

			expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
				job.id,
				expect.objectContaining({ status: 'completed', settledAt: stoppedAt }),
				undefined,
				{},
			);
			expect(jobRepository.settleIfActive).not.toHaveBeenCalledWith(
				job.id,
				{ status: 'failed', error: APPROVAL_EXPIRED_ERROR },
				expect.anything(),
				expect.anything(),
			);
		});

		it('expires a decision that finished after its deadline', async () => {
			const { service, job, jobRepository, executionService } = finishedApproval(new Date());

			await service.expireApprovalJob(job);

			expect(executionService.stop).toHaveBeenCalledWith('exec-1', ['workflow-1']);
			expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
				job.id,
				{ status: 'failed', error: APPROVAL_EXPIRED_ERROR },
				{ status: 'running', timeoutAt: job.timeoutAt },
				{},
			);
		});
	});

	describe('cancelApprovalByExecutionId', () => {
		it('stops the running approval of the parent run', async () => {
			const { service, jobRepository } = setup();
			const job = makeWorkflowJob({ kind: 'approval', parentRunId: 'run-1' });
			jobRepository.findRunningWorkflowJobByExecutionId.mockResolvedValue(job);
			const executionService = mock<ExecutionService>();
			Container.set(ExecutionService, executionService);

			await service.cancelApprovalByExecutionId('exec-1', 'agent-1', 'run-1');

			expect(executionService.stop).toHaveBeenCalledWith('exec-1', ['workflow-1']);
			expect(jobRepository.settleIfActive).toHaveBeenCalledWith(
				job.id,
				{ status: 'cancelled' },
				undefined,
				{},
			);
		});

		it.each([
			{ name: 'a workflow job', overrides: { kind: 'workflow' as const } },
			{ name: 'another Agent', overrides: { parentAgentId: 'agent-2' } },
			{ name: 'another run', overrides: { parentRunId: 'run-2' } },
		])('does not stop $name', async ({ overrides }) => {
			const { service, jobRepository } = setup();
			jobRepository.findRunningWorkflowJobByExecutionId.mockResolvedValue(
				makeWorkflowJob({ kind: 'approval', parentRunId: 'run-1', ...overrides }),
			);
			const executionService = mock<ExecutionService>();
			Container.set(ExecutionService, executionService);

			await service.cancelApprovalByExecutionId('exec-1', 'agent-1', 'run-1');

			expect(executionService.stop).not.toHaveBeenCalled();
		});
	});
});
