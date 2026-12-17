import { N8N_CHAT_INTEGRATION_TYPE } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { User, UserRepository } from '@n8n/db';
import type { WorkflowExecuteAfterContext } from '@n8n/decorators';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { InstanceSettings } from 'n8n-core';
import type { IRun, RelatedAgentRun } from 'n8n-workflow';
import { createRunExecutionData } from 'n8n-workflow';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { Publisher } from '@n8n/backend-services';

import { AgentTurnAlreadyRunningError } from '../agent-turn-already-running.error';
import type { AgentExecutionUpdateBroadcaster } from '../agent-execution-update-broadcaster';
import type { AgentExecutionOrchestratorService } from '../agent-execution-orchestrator.service';
import type { AgentRepository } from '../repositories/agent.repository';
import type { AgentTestRunService } from '../agent-test-run.service';
import { AgentWorkflowToolResumeService } from '../agent-workflow-tool-resume.service';
import type { AgentBackgroundJobService } from '../background/agent-background-job.service';
import type { AgentChatBridge } from '../integrations/agent-chat-bridge';
import type { ChatIntegrationService } from '../integrations/chat-integration.service';
import type { IntegrationMessageContextService } from '../integrations/integration-message-context.service';
import { encodeIntegrationMessageContext } from '../integrations/integration-message-context';
import type { N8NCheckpointStorage } from '../integrations/n8n-checkpoint-storage';
import { AgentTurnPlacement } from '../queue/agent-turn-placement.service';
import { testCluster, type TestClusterOptions } from './test-utils/cluster';
import { testTurns } from './test-utils/turns';

const agentRun: RelatedAgentRun = {
	agentId: 'agent-1',
	projectId: 'project-1',
	threadId: 'agent-1:slack:C123',
	runId: 'run-1',
	toolCallId: 'call-1',
	integrationType: 'slack',
};

const previewRun: RelatedAgentRun = {
	...agentRun,
	integrationType: N8N_CHAT_INTEGRATION_TYPE,
	userId: 'user-1',
};

interface SetupOptions {
	cluster?: TestClusterOptions;
	placement?: { dispatchEnabled?: boolean; runsTurnsOnWorker?: boolean };
	/** Whether an agent worker is up. Defaults to `placement.dispatchEnabled`. */
	workers?: boolean;
}

function setup(options: SetupOptions = {}) {
	const logger = mock<Logger>();
	(logger.scoped as Mock).mockReturnValue(logger);
	const bridge = mock<AgentChatBridge>();
	const chatIntegrationService = mock<ChatIntegrationService>();
	// Like the real service on a main: the reply uses the live bridge.
	chatIntegrationService.leaseReplyBridge.mockImplementation(
		async (agentId, _projectId, integrationType, credentialId) => {
			const live = chatIntegrationService.getBridge(agentId, integrationType, credentialId);
			return live ? { bridge: live, release: () => {} } : undefined;
		},
	);
	const userRepository = mock<UserRepository>();
	const agentTestRunService = mock<AgentTestRunService>();
	const broadcaster = mock<AgentExecutionUpdateBroadcaster>();
	const messageContextService = mock<IntegrationMessageContextService>();
	messageContextService.getLatest.mockResolvedValue(null);
	const checkpointStorage = mock<N8NCheckpointStorage>();
	const publisher = mock<Publisher>();
	const instanceSettings = mock<InstanceSettings>({ isWorker: false });
	// Default to a genuinely parked run; tests that care override it.
	checkpointStorage.getStatus.mockResolvedValue({
		status: 'active',
		checkpoint: {
			status: 'suspended',
			persistence: { threadId: agentRun.threadId, resourceId: 'user-1' },
		},
	} as never);
	const backgroundJobService = mock<AgentBackgroundJobService>();
	const orchestratorService = mock<AgentExecutionOrchestratorService>();
	const agentRepository = mock<AgentRepository>();
	const cluster = testCluster(options.cluster);
	const placement = mock<AgentTurnPlacement>({
		dispatchEnabled: options.placement?.dispatchEnabled ?? false,
		runsTurnsOnWorker: options.placement?.runsTurnsOnWorker ?? false,
		sendsJobs:
			(options.placement?.dispatchEnabled ?? false) ||
			(options.placement?.runsTurnsOnWorker ?? false),
	});
	placement.isWorkerKind.mockImplementation((kind, platform) =>
		AgentTurnPlacement.prototype.isWorkerKind.call(placement, kind, platform),
	);
	const workers = options.workers ?? options.placement?.dispatchEnabled ?? false;
	placement.workersAvailable.mockResolvedValue(workers);
	placement.retryAfterSeconds.mockResolvedValue(15);
	const turns = testTurns({ cluster, placement });
	// The job reaches the queue. The worker side is tested in the queued runner tests.
	const sentToWorker = vi.spyOn(turns.queued, 'start').mockResolvedValue();
	const service = new AgentWorkflowToolResumeService(
		logger,
		userRepository,
		agentTestRunService,
		chatIntegrationService,
		messageContextService,
		broadcaster,
		checkpointStorage,
		instanceSettings,
		publisher,
		backgroundJobService,
		orchestratorService,
		agentRepository,
		cluster,
		placement,
		turns.dispatcher,
		turns.handlers,
	);
	/** Run the registered handler, as the runner of a worker does. */
	const runHandler = async (status: string, run: RelatedAgentRun = agentRun) =>
		await turns.handlers.run(
			{ kind: 'workflow-tool-resume', agentRun: run, status },
			{ turnId: 'turn-1', abortSignal: new AbortController().signal },
			() => {},
		);
	return {
		sentToWorker,
		registeredMode: turns.handlers.modeOf('workflow-tool-resume'),
		runHandler,
		inProcess: turns.inProcess,
		service,
		logger,
		bridge,
		chatIntegrationService,
		userRepository,
		agentTestRunService,
		broadcaster,
		checkpointStorage,
		publisher,
		instanceSettings,
		messageContextService,
		backgroundJobService,
		orchestratorService,
		agentRepository,
	};
}

describe('AgentWorkflowToolResumeService production n8n Chat', () => {
	it('resumes the published runtime for the owning user', async () => {
		const { service, userRepository, agentRepository, orchestratorService, agentTestRunService } =
			setup();
		userRepository.findOneBy.mockResolvedValue({ id: 'user-1' } as User);
		agentRepository.isN8nChatPublished.mockResolvedValue(true);
		orchestratorService.resumeForChat.mockImplementation(async function* () {});
		await service.resume({ ...previewRun, publishedN8nChat: true }, 'success');
		expect(agentTestRunService.resumeDraftRun).not.toHaveBeenCalled();
		expect(orchestratorService.resumeForChat).toHaveBeenCalledWith(
			expect.objectContaining({
				usePublishedVersion: true,
				chatSurface: 'n8n-chat',
				user: expect.objectContaining({ id: 'user-1' }),
				expectedMemory: {
					threadId: previewRun.threadId,
					resourceId: 'n8n-chat-production:user-1',
				},
			}),
		);
		// The caller no longer stamps the source itself; the orchestrator
		// derives it from the chat surface.
		expect(orchestratorService.resumeForChat).not.toHaveBeenCalledWith(
			expect.objectContaining({ source: expect.anything() }),
		);
	});

	it('does not resume an unpublished agent', async () => {
		const { service, userRepository, agentRepository, orchestratorService } = setup();
		userRepository.findOneBy.mockResolvedValue({ id: 'user-1' } as User);
		agentRepository.isN8nChatPublished.mockResolvedValue(false);
		await service.resume({ ...previewRun, publishedN8nChat: true }, 'success');
		expect(orchestratorService.resumeForChat).not.toHaveBeenCalled();
	});
});

/** A `workflowExecuteAfter` context for a sub-execution carrying an agent marker. */
function afterContext(
	status: IRun['status'],
	parentAgentRun?: RelatedAgentRun,
	executedInThisProcess = true,
): WorkflowExecuteAfterContext {
	const data = createRunExecutionData({ resultData: { runData: {} } });
	return mock<WorkflowExecuteAfterContext>({
		executionId: 'exec-1',
		executedInThisProcess,
		runData: {
			status,
			// The engine stamps this only on runs that ended without error or wait.
			finished: status === 'success',
			data: { ...data, ...(parentAgentRun ? { parentAgentRun } : {}) },
		} as IRun,
	});
}

describe('AgentWorkflowToolResumeService → lifecycle wiring', () => {
	it('does nothing on the process that only enqueued the sub-workflow', async () => {
		const { service, bridge, chatIntegrationService, backgroundJobService } = setup();
		chatIntegrationService.getBridge.mockReturnValue(bridge);

		await service.handleWorkflowExecuteAfter(afterContext('success', agentRun, false));

		expect(bridge.resumeInAgentThread).not.toHaveBeenCalled();
		expect(backgroundJobService.settleWorkflowJobByExecutionId).not.toHaveBeenCalled();
	});

	it('resumes the agent run once the sub-workflow finishes', async () => {
		const { service, bridge, chatIntegrationService } = setup();
		chatIntegrationService.getBridge.mockReturnValue(bridge);

		await service.handleWorkflowExecuteAfter(afterContext('success', agentRun));

		expect(bridge.resumeInAgentThread).toHaveBeenCalledWith(
			'agent-1:slack:C123',
			'run-1',
			'call-1',
			{ type: 'workflow_finished', value: 'success' },
			{ messageContext: null, allowLegacyThreadId: true },
		);
	});

	it('keeps the settled approval available when another chat turn owns the thread', async () => {
		const { service, bridge, chatIntegrationService, backgroundJobService } = setup();
		chatIntegrationService.getBridge.mockReturnValue(bridge);
		bridge.resumeInAgentThread.mockRejectedValueOnce(new AgentTurnAlreadyRunningError());

		await service.handleWorkflowExecuteAfter(afterContext('success', agentRun));
		expect(backgroundJobService.consumeSettledApprovals).not.toHaveBeenCalled();

		await service.resumeIfSuspended(agentRun, 'success');
		expect(bridge.resumeInAgentThread).toHaveBeenCalledTimes(2);
		expect(backgroundJobService.consumeSettledApprovals).toHaveBeenCalledWith(
			agentRun.runId,
			agentRun.agentId,
		);
	});

	it.each([
		// Parked at a Wait node — the workflow has not finished.
		['the execution is still waiting', 'waiting' as const, agentRun],
		// Every unrelated execution in the instance reaches this handler.
		['there is no agent marker', 'success' as const, undefined],
	])('does nothing when %s', async (_label, status, marker) => {
		const { service, chatIntegrationService } = setup();

		await service.handleWorkflowExecuteAfter(afterContext(status, marker));

		expect(chatIntegrationService.getBridge).not.toHaveBeenCalled();
	});

	// Every sub-execution carries the marker, so without this an ordinary
	// workflow-tool call would drive a resume that can only fail.
	it.each([
		['no checkpoint exists', { status: 'not-found' as const }],
		['the run is not suspended', { status: 'active' as const, checkpoint: { status: 'running' } }],
	])('does not resume when %s', async (_label, status) => {
		const { service, chatIntegrationService, checkpointStorage } = setup();
		checkpointStorage.getStatus.mockResolvedValue(status as never);

		await service.handleWorkflowExecuteAfter(afterContext('success', agentRun));

		expect(chatIntegrationService.getBridge).not.toHaveBeenCalled();
	});

	// In queue mode this hook runs on a worker, which holds no chat connections.
	it('hands the resume to the mains when running on a worker', async () => {
		const { service, chatIntegrationService, publisher, instanceSettings } = setup();
		Object.assign(instanceSettings, { isWorker: true });

		await service.handleWorkflowExecuteAfter(afterContext('success', agentRun));

		expect(chatIntegrationService.getBridge).not.toHaveBeenCalled();
		expect(publisher.publishCommand).toHaveBeenCalledWith({
			command: 'resume-agent-workflow-tool',
			payload: { agentRun, status: 'success' },
		});
	});

	it('resumes on a main when the relayed command arrives', async () => {
		const { service, bridge, chatIntegrationService } = setup();
		chatIntegrationService.getBridge.mockReturnValue(bridge);

		await service.handleResumeRelay({ agentRun, status: 'success' });

		expect(bridge.resumeInAgentThread).toHaveBeenCalled();
	});

	it('never lets a failed resume disturb the execution that triggered it', async () => {
		const { service, logger, bridge, chatIntegrationService } = setup();
		chatIntegrationService.getBridge.mockReturnValue(bridge);
		bridge.resumeInAgentThread.mockRejectedValueOnce(new Error('bridge is gone'));

		await expect(
			service.handleWorkflowExecuteAfter(afterContext('success', agentRun)),
		).resolves.toBeUndefined();

		expect(logger.error).toHaveBeenCalledWith(
			'Failed to resume agent run after sub-workflow completed',
			expect.objectContaining({ agentId: 'agent-1', error: 'bridge is gone' }),
		);
	});
});

describe('AgentWorkflowToolResumeService → agent queue mode', () => {
	const discordRun: RelatedAgentRun = { ...agentRun, integrationType: 'discord' };

	it('registers a detached handler that runs the resume', async () => {
		const { registeredMode, runHandler, chatIntegrationService, bridge } = setup();
		chatIntegrationService.getBridge.mockReturnValue(bridge);

		expect(registeredMode).toBe('detached');
		await expect(runHandler('success')).resolves.toEqual({ outcome: 'done' });

		expect(bridge.resumeInAgentThread).toHaveBeenCalled();
	});

	it('sends the resume to a worker from a main that dispatches', async () => {
		const { service, sentToWorker, chatIntegrationService } = setup({
			cluster: { queue: true },
			placement: { dispatchEnabled: true },
		});

		await service.handleWorkflowExecuteAfter(afterContext('success', agentRun));

		expect(sentToWorker).toHaveBeenCalledWith({
			turnId: expect.any(String),
			payload: { kind: 'workflow-tool-resume', agentRun, status: 'success' },
			mustRun: true,
		});
		expect(chatIntegrationService.getBridge).not.toHaveBeenCalled();
	});

	it('runs the resume here when no worker is up', async () => {
		const { service, sentToWorker, inProcess, chatIntegrationService, bridge } = setup({
			cluster: { queue: true },
			placement: { dispatchEnabled: true },
			workers: false,
		});
		chatIntegrationService.getBridge.mockReturnValue(bridge);

		await service.handleWorkflowExecuteAfter(afterContext('success', agentRun));
		await inProcess.whenIdle();

		expect(sentToWorker).not.toHaveBeenCalled();
		expect(bridge.resumeInAgentThread).toHaveBeenCalled();
	});

	it('keeps a main-only platform on the mains', async () => {
		const { service, sentToWorker, publisher, instanceSettings } = setup({
			cluster: { queue: true, instanceType: 'worker' },
			placement: { runsTurnsOnWorker: true },
		});
		Object.assign(instanceSettings, { isWorker: true });

		await service.handleWorkflowExecuteAfter(afterContext('success', discordRun));

		expect(sentToWorker).not.toHaveBeenCalled();
		expect(publisher.publishCommand).toHaveBeenCalledWith({
			command: 'resume-agent-workflow-tool',
			payload: { agentRun: discordRun, status: 'success' },
		});
	});

	it('sends the job only from the leader when a plain worker relays the resume', async () => {
		const leader = setup({ cluster: { queue: true }, placement: { dispatchEnabled: true } });
		const follower = setup({
			cluster: { queue: true, isLeader: false },
			placement: { dispatchEnabled: true },
		});

		await leader.service.handleResumeRelay({ agentRun, status: 'success' });
		await follower.service.handleResumeRelay({ agentRun, status: 'success' });

		expect(leader.sentToWorker).toHaveBeenCalledTimes(1);
		expect(follower.sentToWorker).not.toHaveBeenCalled();
		expect(follower.chatIntegrationService.getBridge).not.toHaveBeenCalled();
	});

	it('resumes a chat platform turn on a worker over a leased bridge', async () => {
		const { runHandler, chatIntegrationService, messageContextService, bridge } = setup({
			cluster: { queue: true, instanceType: 'worker' },
			placement: { runsTurnsOnWorker: true },
		});
		messageContextService.getLatest.mockResolvedValue({
			integrationConnectionId: 'slack:cred-2',
			platform: 'slack',
		} as never);
		const release = vi.fn();
		chatIntegrationService.leaseReplyBridge.mockResolvedValue({ bridge, release });

		await runHandler('success');

		expect(chatIntegrationService.leaseReplyBridge).toHaveBeenCalledWith(
			'agent-1',
			'project-1',
			'slack',
			'cred-2',
		);
		expect(bridge.resumeInAgentThread).toHaveBeenCalled();
		expect(release).toHaveBeenCalled();
	});
});

describe('AgentWorkflowToolResumeService → chat platforms', () => {
	it('reports the failure to the model when the sub-workflow errored', async () => {
		const { service, bridge, chatIntegrationService } = setup();
		chatIntegrationService.getBridge.mockReturnValue(bridge);

		await service.resume(agentRun, 'error');

		expect(bridge.resumeInAgentThread).toHaveBeenCalledWith(
			expect.any(String),
			expect.any(String),
			expect.any(String),
			{ type: 'workflow_finished', value: 'error' },
			{ messageContext: null, allowLegacyThreadId: true },
		);
	});

	// A successful action can move the turn to another platform. The continuation
	// must use the platform and connection saved in the checkpoint.
	it('uses the checkpoint platform, connection, and destination for a task continuation', async () => {
		const { service, bridge, chatIntegrationService, messageContextService, checkpointStorage } =
			setup();
		const messageContext = {
			integrationConnectionId: 'discord:cred-2',
			platform: 'discord',
			target: { type: 'thread' as const, threadId: 'discord:outbound:1' },
			replyTarget: { type: 'thread' as const, threadId: 'discord:inbound:2' },
			updatedAt: '2026-09-18T10:00:00.000Z',
		};
		checkpointStorage.getStatus.mockResolvedValue({
			status: 'active',
			checkpoint: {
				status: 'suspended',
				persistence: {
					threadId: 'task-run-1',
					resourceId: 'task:task-1',
					hostMetadata: encodeIntegrationMessageContext(messageContext),
				},
			},
		} as never);
		messageContextService.getLatest.mockResolvedValue({
			...messageContext,
			integrationConnectionId: 'slack:other',
		});
		chatIntegrationService.getBridge.mockReturnValue(bridge);

		await service.resume({ ...agentRun, threadId: 'task-run-1' }, 'success');

		expect(messageContextService.getLatest).not.toHaveBeenCalled();
		expect(chatIntegrationService.getBridge).toHaveBeenCalledWith('agent-1', 'discord', 'cred-2');
		expect(bridge.resumeInAgentThread).toHaveBeenCalledWith(
			'task-run-1',
			'run-1',
			'call-1',
			{ type: 'workflow_finished', value: 'success' },
			{ messageContext, allowLegacyThreadId: false },
		);
	});

	it.each([
		null,
		{ platform: 'slack' },
		{
			integrationConnectionId: 'slack',
			platform: 'slack',
			target: { type: 'thread', threadId: 'slack:C1:1' },
			updatedAt: '2026-09-18T10:00:00.000Z',
		},
	])('keeps the run suspended when its saved reply context is incomplete: %j', async (snapshot) => {
		const { service, chatIntegrationService, messageContextService, checkpointStorage } = setup();
		checkpointStorage.getStatus.mockResolvedValue({
			status: 'active',
			checkpoint: {
				status: 'suspended',
				persistence: {
					threadId: 'task-run-1',
					resourceId: 'task:task-1',
					hostMetadata: { n8nIntegrationMessageContext: snapshot },
				},
			},
		} as never);

		await service.resume({ ...agentRun, threadId: 'task-run-1' }, 'success');

		expect(messageContextService.getLatest).not.toHaveBeenCalled();
		expect(chatIntegrationService.getBridge).not.toHaveBeenCalled();
	});

	it('resolves the bridge by the credential the thread came in on', async () => {
		const { service, bridge, chatIntegrationService, messageContextService } = setup();
		messageContextService.getLatest.mockResolvedValue({
			integrationConnectionId: 'slack:cred-2',
			platform: 'slack',
		} as never);
		chatIntegrationService.getBridge.mockReturnValue(bridge);

		await service.resume(agentRun, 'success');

		expect(chatIntegrationService.getBridge).toHaveBeenCalledWith('agent-1', 'slack', 'cred-2');
	});

	it.each([
		['there is no message context', null, null],
		[
			'the context belongs to another platform',
			{ integrationConnectionId: 'discord:c', platform: 'discord' },
			null,
		],
		[
			'no credential is bound yet',
			{ integrationConnectionId: 'slack', platform: 'slack' },
			{ integrationConnectionId: 'slack', platform: 'slack' },
		],
	])('falls back to any ingress bridge when %s', async (_label, context, expectedContext) => {
		const { service, bridge, chatIntegrationService, messageContextService } = setup();
		messageContextService.getLatest.mockResolvedValue(context as never);
		chatIntegrationService.getBridge.mockReturnValue(bridge);

		await service.resume(agentRun, 'success');

		expect(chatIntegrationService.getBridge).toHaveBeenCalledWith('agent-1', 'slack', undefined);
		expect(bridge.resumeInAgentThread).toHaveBeenCalledWith(
			'agent-1:slack:C123',
			'run-1',
			'call-1',
			{ type: 'workflow_finished', value: 'success' },
			{ messageContext: expectedContext, allowLegacyThreadId: true },
		);
	});

	it('does nothing for a run with no chat surface at all', async () => {
		const { service, logger, chatIntegrationService } = setup();
		const { integrationType: _integrationType, ...withoutIntegration } = agentRun;

		await service.resume(withoutIntegration, 'success');

		expect(chatIntegrationService.getBridge).not.toHaveBeenCalled();
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('warns instead of throwing when no bridge is connected', async () => {
		const { service, logger, bridge, chatIntegrationService } = setup();
		chatIntegrationService.getBridge.mockReturnValue(undefined);

		await expect(service.resume(agentRun, 'success')).resolves.toBeUndefined();

		expect(bridge.resumeInAgentThread).not.toHaveBeenCalled();
		expect(logger.warn).toHaveBeenCalledWith(
			'No live chat bridge to resume the agent run into',
			expect.objectContaining({ agentId: 'agent-1', runId: 'run-1' }),
		);
	});
});

describe('AgentWorkflowToolResumeService → preview chat', () => {
	const completed = {
		status: 'completed' as const,
		response: '',
		sessionId: 's',
		executionId: 'exec-42',
	};

	// The preview's SSE stream closed when the run suspended, so the resume runs
	// with nothing attached — recording the turn is what puts it in the transcript.
	it('drives the resume headlessly against the draft version', async () => {
		const { service, userRepository, agentTestRunService, chatIntegrationService } = setup();
		userRepository.findByIdWithRole.mockResolvedValue(mock<User>({ id: 'user-1' }));
		agentTestRunService.resumeDraftRun.mockResolvedValue(completed);

		await service.resume(previewRun, 'success');

		expect(chatIntegrationService.getBridge).not.toHaveBeenCalled();
		expect(agentTestRunService.resumeDraftRun).toHaveBeenCalledWith(
			expect.objectContaining({
				agentId: 'agent-1',
				projectId: 'project-1',
				sessionId: 'agent-1:slack:C123',
				runId: 'run-1',
				toolCallId: 'call-1',
				resumeData: { type: 'workflow_finished', value: 'success' },
				automaticPreviewContinuation: true,
			}),
		);
	});

	// MCP and AI Assistant test runs are `n8n_chat` too. They must resume on the
	// runtime they started on, without the preview chat's extra instructions.
	it.each([
		['the preview chat', { ...previewRun, previewChat: true }, 'preview' as const],
		['another draft surface', previewRun, undefined],
	])('carries the preview flag of %s into the resume', async (_label, run, expected) => {
		const { service, userRepository, agentTestRunService } = setup();
		userRepository.findByIdWithRole.mockResolvedValue(mock<User>({ id: 'user-1' }));
		agentTestRunService.resumeDraftRun.mockResolvedValue(completed);

		await service.resume(run, 'success');

		expect(agentTestRunService.resumeDraftRun).toHaveBeenCalledWith(
			expect.objectContaining({ chatSurface: expected }),
		);
	});

	it.each([
		['a completed turn', completed],
		[
			'a turn that suspended again',
			{ ...completed, status: 'suspended' as const, suspensions: [] },
		],
	])('pushes the recorded execution after %s', async (_label, result) => {
		const { service, userRepository, agentTestRunService, broadcaster } = setup();
		userRepository.findByIdWithRole.mockResolvedValue(mock<User>({ id: 'user-1' }));
		const execution = createDeferredPromise<typeof result>();
		agentTestRunService.resumeDraftRun.mockReturnValue(execution.promise);

		const resume = service.resume(previewRun, 'success');
		await vi.waitFor(() => expect(agentTestRunService.resumeDraftRun).toHaveBeenCalled());
		expect(broadcaster.notify).not.toHaveBeenCalled();
		execution.resolve(result);
		await resume;

		expect(broadcaster.notify).toHaveBeenCalledWith({
			projectId: 'project-1',
			agentId: 'agent-1',
			threadId: 'agent-1:slack:C123',
			executionId: 'exec-42',
		});
	});

	it('does not push when the session could not be resumed', async () => {
		const { service, logger, userRepository, agentTestRunService, broadcaster } = setup();
		userRepository.findByIdWithRole.mockResolvedValue(mock<User>({ id: 'user-1' }));
		agentTestRunService.resumeDraftRun.mockResolvedValue({ status: 'session_not_found' });

		await service.resume(previewRun, 'success');

		expect(broadcaster.notify).not.toHaveBeenCalled();
		expect(logger.warn).toHaveBeenCalledWith(
			'Preview chat run could not be resumed',
			expect.objectContaining({ status: 'session_not_found' }),
		);
	});

	// Without the user the draft rebuild drops user-gated tools and the resume
	// would fail on the pending tool call, so it is not attempted.
	it.each([
		['the marker carries no user', undefined, null],
		['the user no longer exists', 'user-1', null],
	])('warns and stops when %s', async (_label, userId, found) => {
		const { service, logger, userRepository, agentTestRunService } = setup();
		userRepository.findByIdWithRole.mockResolvedValue(found);

		await service.resume({ ...previewRun, userId }, 'success');

		expect(agentTestRunService.resumeDraftRun).not.toHaveBeenCalled();
		expect(logger.warn).toHaveBeenCalledWith(
			'Cannot resume preview chat run without its user',
			expect.objectContaining({ runId: 'run-1' }),
		);
	});
});

describe('AgentWorkflowToolResumeService → background job settlement', () => {
	/** The sub-workflow connection map that decision collection reads. */
	const subWorkflowConnections = () => ({
		Fetch: { main: [[{ node: 'Set', type: 'main' as const, index: 0 }]] },
	});

	/** Like {@link afterContext}, with node output the settle serializes. */
	function afterContextWithOutput(status: IRun['status']): WorkflowExecuteAfterContext {
		const ctx = afterContext(status, agentRun);
		ctx.runData.data.resultData.runData = {
			Fetch: [{ data: { main: [[{ json: { page: 1 } }]] } } as never],
			Set: [{ data: { main: [[{ json: { ok: true } }]] } } as never],
		};
		Object.assign(ctx, { workflow: { connections: subWorkflowConnections() } });
		return ctx;
	}

	it('settles the job with only the last node’s output serialized', async () => {
		const { service, backgroundJobService } = setup();
		const ctx = afterContextWithOutput('success');

		await service.handleWorkflowExecuteAfter(ctx);

		expect(backgroundJobService.settleWorkflowJobByExecutionId).toHaveBeenCalledWith(
			'exec-1',
			{ status: 'completed', result: '{"Set":[{"ok":true}]}', error: null },
			ctx.runData.data.resultData.runData,
			subWorkflowConnections(),
		);
	});

	it('does not settle a success callback for a run that has not finished', async () => {
		const { service, backgroundJobService } = setup();
		const ctx = afterContextWithOutput('success');
		Object.assign(ctx.runData, { finished: false });

		await service.handleWorkflowExecuteAfter(ctx);

		expect(backgroundJobService.settleWorkflowJobByExecutionId).not.toHaveBeenCalled();
	});

	it('settles a failed execution with its error and no result', async () => {
		const { service, backgroundJobService } = setup();
		const ctx = afterContextWithOutput('error');
		ctx.runData.data.resultData.error = { message: 'boom' } as never;

		await service.handleWorkflowExecuteAfter(ctx);

		expect(backgroundJobService.settleWorkflowJobByExecutionId).toHaveBeenCalledWith(
			'exec-1',
			{ status: 'failed', result: null, error: 'boom' },
			ctx.runData.data.resultData.runData,
			subWorkflowConnections(),
		);
	});

	it('does not settle while the execution is still waiting', async () => {
		const { service, backgroundJobService } = setup();

		await service.handleWorkflowExecuteAfter(afterContext('waiting', agentRun));

		expect(backgroundJobService.settleWorkflowJobByExecutionId).not.toHaveBeenCalled();
	});

	it('still resumes a suspended run after settling — the two paths coexist', async () => {
		const { service, bridge, chatIntegrationService, backgroundJobService } = setup();
		chatIntegrationService.getBridge.mockReturnValue(bridge);

		await service.handleWorkflowExecuteAfter(afterContext('success', agentRun));

		expect(backgroundJobService.settleWorkflowJobByExecutionId).toHaveBeenCalled();
		expect(bridge.resumeInAgentThread).toHaveBeenCalled();
	});

	it('never lets a failing settle disturb the resume path', async () => {
		const { service, bridge, chatIntegrationService, backgroundJobService } = setup();
		chatIntegrationService.getBridge.mockReturnValue(bridge);
		backgroundJobService.settleWorkflowJobByExecutionId.mockRejectedValue(new Error('db down'));

		await service.handleWorkflowExecuteAfter(afterContext('success', agentRun));

		expect(bridge.resumeInAgentThread).toHaveBeenCalled();
	});
});

describe('expired workflow approval continuation', () => {
	it('resumes only while the original Agent is suspended', async () => {
		const { service, checkpointStorage } = setup();
		const resume = vi.spyOn(service, 'resume').mockResolvedValue();
		await service.resumeIfSuspended(previewRun, 'canceled');
		expect(resume).toHaveBeenCalledOnce();
		checkpointStorage.getStatus.mockResolvedValue({ status: 'not-found' });
		await service.resumeIfSuspended(previewRun, 'canceled');
		expect(resume).toHaveBeenCalledOnce();
	});
});

describe('AgentWorkflowToolResumeService tasks', () => {
	it.each([true, false])(
		'resumes a task in its original session (published=%s)',
		async (published) => {
			const {
				service,
				checkpointStorage,
				orchestratorService,
				chatIntegrationService,
				userRepository,
			} = setup();
			const taskRun = {
				...agentRun,
				integrationType: 'task',
				published,
				userId: published ? undefined : 'user-1',
			};
			checkpointStorage.getStatus.mockResolvedValue({
				status: 'active',
				checkpoint: {
					status: 'suspended',
					persistence: { threadId: agentRun.threadId, resourceId: 'task:task-1' },
				},
			} as never);
			userRepository.findOneBy.mockResolvedValue(mock<User>({ id: 'user-1' }));
			orchestratorService.resumeForChat.mockImplementation(async function* () {});
			await service.resume(taskRun, 'success');
			expect(orchestratorService.resumeForChat).toHaveBeenCalledWith(
				expect.objectContaining({
					usePublishedVersion: published,
					integrationType: 'task',
					source: 'task',
					allowBackgroundTasks: false,
					expectedMemory: { threadId: agentRun.threadId, resourceId: 'task:task-1' },
				}),
			);
			expect(chatIntegrationService.getBridge).not.toHaveBeenCalled();
		},
	);
	it.each(['other-thread', 'integration:channel'])(
		'rejects a task checkpoint outside its scope: %s',
		async (invalid) => {
			const { service, checkpointStorage, orchestratorService } = setup();
			checkpointStorage.getStatus.mockResolvedValue({
				status: 'active',
				checkpoint: {
					status: 'suspended',
					persistence: {
						threadId: invalid === 'other-thread' ? invalid : agentRun.threadId,
						resourceId: invalid === 'other-thread' ? 'task:task-1' : invalid,
					},
				},
			} as never);
			await service.resume({ ...agentRun, integrationType: 'task', published: true }, 'success');
			expect(orchestratorService.resumeForChat).not.toHaveBeenCalled();
		},
	);
	it('retains a draft task when its initiating user is unavailable', async () => {
		const { service, checkpointStorage, orchestratorService, userRepository } = setup();
		checkpointStorage.getStatus.mockResolvedValue({
			status: 'active',
			checkpoint: {
				status: 'suspended',
				persistence: { threadId: agentRun.threadId, resourceId: 'task:task-1' },
			},
		} as never);
		userRepository.findOneBy.mockResolvedValue(null);
		await service.resume(
			{ ...agentRun, integrationType: 'task', published: false, userId: 'missing' },
			'success',
		);
		expect(orchestratorService.resumeForChat).not.toHaveBeenCalled();
	});
});
