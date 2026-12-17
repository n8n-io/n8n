import type { AgentPlanService } from '../agent-plan.service';
import type { AgentTaskService } from '../agent-task.service';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import type { SerializableAgentState } from '@n8n/agents';
import type { AgentsConfig } from '@n8n/config';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import express from 'express';
import type { Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { FileNotFoundError } from 'n8n-core';

import type { AgentTaskCancellationService } from '@/modules/agents/agent-task-cancellation.service';
import type { CredentialsService } from '@/credentials/credentials.service';
import { BadRequestError, NotFoundError } from '@n8n/errors';

import type { AgentChatAttachmentService } from '../agent-chat-attachment.service';
import type { AgentGoalBasedTelemetryService } from '../agent-goal-based-telemetry.service';
import { AgentChatController } from '../agent-chat.controller';
import type { AgentExecutionOrchestratorService } from '../agent-execution-orchestrator.service';
import { mockLogger } from '@n8n/backend-test-utils';
import { testCluster } from './test-utils/cluster';
import type { Publisher, Subscriber } from '@n8n/backend-services';
import type { AgentMessageQueueService } from '../agent-message-queue.service';
import { AgentQueuedTestStreamService } from '../agent-queued-test-stream.service';
import type { AgentStreamChannel } from '../queue/agent-stream-channel.service';
import type { AgentMessageQueueRepository } from '../repositories/agent-message-queue.repository';
import type { AgentMessageQueue } from '../entities/agent-message-queue.entity';
import type { AgentExecutionService } from '../agent-execution.service';
import { AgentTurnAlreadyRunningError } from '../agent-chat-execution.service';
import type { AgentChatExecutionService } from '../agent-chat-execution.service';
import { AgentN8nChatUnavailableError } from '../agent-n8n-chat-unavailable.error';
import type { AgentValidationService } from '../agent-validation.service';
import type { AgentBackgroundJobService } from '../background/agent-background-job.service';
import type { AgentExecutionThread } from '../entities/agent-execution-thread.entity';
import type { AgentChatAttachment } from '../entities/agent-chat-attachment.entity';
import type { FlushableResponse } from '../agent-sse-stream';
import type { AgentTestChatService } from '../agent-test-chat.service';
import { AgentTestRunService } from '../agent-test-run.service';
import type { AgentTestScenariosService } from '../agent-test-scenarios.service';
import { AgentChatRelayService } from '../agent-chat-relay.service';
import { AgentChatResumeService } from '../agent-chat-resume.service';
import type { AgentTurnGate } from '../queue/agent-turn-gate.service';
import type { AgentTurnPlacement } from '../queue/agent-turn-placement.service';
import { AgentRemoteTurnService } from '../queue/agent-remote-turn.service';
import type { AgentTurnQueue } from '../queue/agent-turn-queue.service';
import type { AgentTurnRequestRepository } from '../repositories/agent-turn-request.repository';
import type { UserRepository } from '@n8n/db';
import type { AgentsService } from '../agents.service';
import type { N8NCheckpointStorage } from '../integrations/n8n-checkpoint-storage';
import {
	expectProjectScopedAgentRoutes,
	getRoutesByHandlerName,
} from './test-utils/controller-route-metadata';
import { productionChatMemoryResourceId } from '../utils/agent-memory-scope';
import { N8N_CHAT_PRODUCTION_SOURCE } from '../utils/agent-thread-access';
import {
	createLargeTempFile,
	disconnectBeforeResponse,
	readWholeBody,
	startServer,
	waitForClose,
} from '@test/file-stream-server';
import type { SimulationSessionService } from '../simulation/simulation-session.service';

// Draft runs check `agent:read`; these tests run as a user who holds it.
vi.mock('@/permissions.ee/check-access', () => ({
	userHasScopes: vi.fn(async () => true),
}));

function makeController() {
	const agentsService =
		mock<
			Pick<
				AgentsService,
				'findById' | 'findByProjectId' | 'findByProjectIdPaginated' | 'isN8nChatPublished'
			>
		>();
	const agentExecutionOrchestratorService = mock<AgentExecutionOrchestratorService>();
	const checkpointStorage = mock<N8NCheckpointStorage>();
	const agentChatAttachmentService = mock<AgentChatAttachmentService>();
	agentChatAttachmentService.deleteByIds.mockResolvedValue(undefined);
	agentChatAttachmentService.storeInbound.mockResolvedValue(
		mock<AgentChatAttachment>({
			id: 'att-1',
			fileName: 'notes.txt',
			mimeType: 'text/plain',
			fileSizeBytes: 5,
		}),
	);
	const agentExecutionService = mock<AgentExecutionService>();
	const agentValidationService = mock<AgentValidationService>();
	const backgroundJobService = mock<AgentBackgroundJobService>();
	const chatExecutionService = mock<AgentChatExecutionService>();
	const agentsConfig = mock<AgentsConfig>({ backgroundTasksEnabled: true });
	agentExecutionService.findThreadById.mockResolvedValue(null);
	agentExecutionService.canUseDraftThread.mockResolvedValue(true);
	agentExecutionService.canUseProductionChatThread.mockResolvedValue(true);
	agentValidationService.validateAgentIsRunnable.mockResolvedValue({ missing: [] });
	const agentTestRunService = new AgentTestRunService(
		agentExecutionService,
		agentValidationService,
		agentExecutionOrchestratorService,
		mock<N8NCheckpointStorage>(),
		mock<SimulationSessionService>(),
	);

	const messageQueue = mock<AgentMessageQueueService>();
	messageQueue.enqueue.mockImplementation(async (_input, onInserted) => {
		onInserted?.('queue-1');

		return { status: 'accepted', item: mock<AgentMessageQueue>({ id: 'queue-1' }) };
	});
	const previewStreams = new AgentQueuedTestStreamService(
		mock<Publisher>(),
		testCluster(),
		mock<AgentMessageQueueRepository>(),
		mockLogger(),
		mock<Subscriber>(),
		mock<AgentStreamChannel>({ enabled: false }),
	);

	const taskCancellation = mock<AgentTaskCancellationService>();
	const plans = mock<AgentPlanService>();
	const goalBasedTelemetry = mock<AgentGoalBasedTelemetryService>();
	goalBasedTelemetry.isEnabled.mockReturnValue(true);
	const agentTestScenariosService = mock<AgentTestScenariosService>();
	const agentTaskService = mock<AgentTaskService>();
	const agentTestChatService = mock<AgentTestChatService>();
	const controller = new AgentChatController(
		taskCancellation,
		agentExecutionOrchestratorService,
		agentTestRunService,
		agentTestChatService,
		checkpointStorage,
		mock<CredentialsService>(),
		agentsService as unknown as AgentsService,
		agentChatAttachmentService,
		agentExecutionService,
		backgroundJobService,
		chatExecutionService,
		messageQueue,
		new AgentChatRelayService(
			messageQueue,
			previewStreams,
			agentChatAttachmentService,
			mock<AgentTurnPlacement>({ queueFull: async () => false }),
			mock<AgentTurnGate>({
				enterIntake: async () => () => {},
				openStream: () => () => {},
			}),
		),
		plans,
		goalBasedTelemetry,
		agentTestScenariosService,
		agentTaskService,
		new AgentChatResumeService(
			mock<UserRepository>(),
			agentTestRunService,
			agentExecutionOrchestratorService,
			new AgentRemoteTurnService(
				mockLogger(),
				agentsConfig,
				testCluster(),
				mock<AgentTurnPlacement>({ dispatchEnabled: false }),
				mock<AgentTurnGate>({ waitForRoom: async () => ({ admitted: true }) }),
				mock<AgentTurnQueue>(),
				mock<AgentTurnRequestRepository>(),
				previewStreams,
			),
		),
	);

	return {
		plans,
		agentTestChatService,
		agentTestScenariosService,
		agentTaskService,
		taskCancellation,
		controller,
		agentsConfig,
		goalBasedTelemetry,
		messageQueue,
		previewStreams,
		chatExecutionService,
		checkpointStorage,
		agentExecutionService,
		backgroundJobService,
		agentExecutionOrchestratorService,
		agentTestRunService,
		agentChatAttachmentService,
		agentsService: {
			findById: agentsService.findById,
			isN8nChatPublished: agentsService.isN8nChatPublished,
			getConversationHistory: agentExecutionOrchestratorService.getConversationHistory,
		} as Mocked<
			Pick<AgentsService, 'findById' | 'isN8nChatPublished'> &
				Pick<AgentExecutionOrchestratorService, 'getConversationHistory'>
		>,
	};
}

function makeSseResponse(
	writes: string[],
	beforeWrite?: (chunk: string) => void,
): FlushableResponse {
	const emitter = new EventEmitter();
	const res = Object.assign(emitter, {
		socket: {
			setTimeout: vi.fn(),
			setNoDelay: vi.fn(),
			setKeepAlive: vi.fn(),
		},
		setHeader: vi.fn(),
		flushHeaders: vi.fn(),
		write: vi.fn((chunk: string) => {
			beforeWrite?.(chunk);
			writes.push(String(chunk));
			return true;
		}),
		flush: vi.fn(),
		end: vi.fn(),
		writableEnded: false,
		destroyed: false,
	});
	res.end.mockImplementation(() => {
		res.writableEnded = true;
		emitter.emit('finish');
	});

	return res as unknown as FlushableResponse;
}

describe('AgentChatController route access scopes', () => {
	expectProjectScopedAgentRoutes(AgentChatController);

	const routes = getRoutesByHandlerName(AgentChatController);

	it.each([
		['productionChat', 'agent:execute'],
		['productionChatResume', 'agent:execute'],
		['cancelProductionChatExecution', 'agent:execute'],
		['cancelProductionChatRun', 'agent:execute'],
		// The n8n Chat audience (`project:chatUser`) holds `agent:execute`, not
		// `agent:read` — these three stay reachable to a chat-only member reading
		// their own thread. See the ownership tests below `requireProductionThread`.
		['getProductionChatMessages', 'agent:execute'],
		['getProductionChatAttachment', 'agent:execute'],
		['getProductionSessionFiles', 'agent:execute'],
		['getProductionQueuedMessages', 'agent:execute'],
		['updateProductionQueuedMessage', 'agent:execute'],
		['reorderProductionQueuedMessage', 'agent:execute'],
		['steerProductionQueuedMessage', 'agent:execute'],
		['removeProductionQueuedMessage', 'agent:execute'],
		['deleteProductionChatThread', 'agent:execute'],
		['chat', 'agent:execute'],
		['chatResume', 'agent:execute'],
		['cancelChatRun', 'agent:execute'],
		['cancelChatExecution', 'agent:execute'],
		['getChatMessages', 'agent:read'],
		['getQueuedMessages', 'agent:read'],
		['removeQueuedMessage', 'agent:execute'],
		['updateQueuedMessage', 'agent:execute'],
		['reorderQueuedMessage', 'agent:execute'],
		['steerQueuedMessage', 'agent:execute'],
		['getBackgroundJobs', 'agent:read'],
		['getSessionFiles', 'agent:read'],
		['stopBackgroundJobs', 'agent:execute'],
		['getProductionBackgroundJobs', 'agent:execute'],
		['stopProductionBackgroundJobs', 'agent:execute'],
		['resumeProductionBackgroundJob', 'agent:execute'],
		['cancelTasks', 'agent:execute'],
		['streamTaskCancellation', 'agent:execute'],
		['getTaskCancellation', 'agent:execute'],
		['cancelProductionTasks', 'agent:execute'],
		['streamProductionTaskCancellation', 'agent:execute'],
		['getProductionTaskCancellation', 'agent:execute'],
		['getPlan', 'agent:execute'],
		['getProductionPlan', 'agent:execute'],
		['getTestChatMessages', 'agent:read'],
		['clearTestChatMessages', 'agent:update'],
		['generateTestScenarios', 'agent:execute'],
	])('%s uses %s', (handlerName, scope) => {
		expect(routes.get(handlerName)?.accessScope?.scope).toBe(scope);
	});
});

describe('AgentChatController.generateTestScenarios', () => {
	it('delegates to AgentTestScenariosService with params, user, and payload', async () => {
		const { controller, agentTestScenariosService } = makeController();
		const scenarios = [
			{ prompt: 'Scenario A', source: { type: 'chat' as const } },
			{ prompt: 'Scenario B', source: { type: 'chat' as const } },
		];
		agentTestScenariosService.generateTestScenarios.mockResolvedValue({ scenarios });

		const result = await controller.generateTestScenarios(
			{
				params: { projectId: 'project-1', agentId: 'agent-1' },
				user: { id: 'user-1' },
			} as never,
			{},
			{ previousScenarios: ['Old scenario'] },
		);

		expect(result).toEqual({ scenarios });
		expect(agentTestScenariosService.generateTestScenarios).toHaveBeenCalledWith(
			{ id: 'user-1' },
			'project-1',
			'agent-1',
			{ previousScenarios: ['Old scenario'] },
		);
	});
});

describe('AgentChatController queue mutations', () => {
	it.each([
		['updateQueuedMessage', 'updatePending', { message: 'Edited message' }, 'preview'],
		[
			'reorderQueuedMessage',
			'reorderPending',
			{ targetQueueId: '2', expectedQueueIds: ['1', '2'] },
			'preview',
		],
		['steerQueuedMessage', 'steer', { executionId: 'execution-1' }, 'preview'],
		['updateProductionQueuedMessage', 'updatePending', { message: 'Edited message' }, 'n8n_chat'],
		[
			'reorderProductionQueuedMessage',
			'reorderPending',
			{ targetQueueId: '2', expectedQueueIds: ['1', '2'] },
			'n8n_chat',
		],
		['steerProductionQueuedMessage', 'steer', { executionId: 'execution-1' }, 'n8n_chat'],
	] as const)(
		'%s reads the body after the request and response arguments',
		async (handler, operation, payload, kind) => {
			const { controller, agentsService, messageQueue } = makeController();
			agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			const params = {
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				queueId: '1',
			};

			await Reflect.apply(controller[handler], controller, [
				{ params, user: { id: 'user-1' } },
				makeSseResponse([]),
				payload,
			]);

			expect(messageQueue[operation]).toHaveBeenCalledWith({
				...params,
				userId: 'user-1',
				...payload,
				kind,
			});
		},
	);
});

describe('AgentChatController background tasks', () => {
	const thread = mock<AgentExecutionThread>({
		id: 'thread-1',
		projectId: 'project-1',
		agentId: 'agent-1',
		accessScope: 'user',
		ownerId: 'user-1',
	});
	const request = {
		params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
		user: { id: 'user-1' },
	};

	it('stops only an owned Preview conversation', async () => {
		const { controller, agentsService, agentExecutionService, backgroundJobService } =
			makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentExecutionService.findThreadById.mockResolvedValue(thread);
		backgroundJobService.listCurrentGroupForThread.mockResolvedValue([
			{
				id: 'job-1',
				kind: 'subagent',
				title: 'Check escalations',
				status: 'running',
				pauseRequestId: 'pause-1',
				createdAt: new Date('2026-09-09T10:00:00Z'),
			},
		] as never);
		agentExecutionService.canUseDraftThread.mockResolvedValueOnce(false);
		await expect(controller.stopBackgroundJobs(request as never)).rejects.toThrow(NotFoundError);
		expect(backgroundJobService.requestPause).not.toHaveBeenCalled();
		await expect(controller.stopBackgroundJobs(request as never)).resolves.toEqual({
			pendingTaskIds: [],
			tasks: [
				{
					id: 'job-1',
					kind: 'subagent',
					title: 'Check escalations',
					status: 'running',
					pauseRequested: true,
					startedAt: '2026-09-09T10:00:00.000Z',
				},
			],
		});
		expect(backgroundJobService.requestPause).toHaveBeenCalledExactlyOnceWith(
			'agent-1',
			'thread-1',
			'draft-chat:user-1',
		);
		expect(agentExecutionService.canUseDraftThread).toHaveBeenCalledWith(
			'thread-1',
			'project-1',
			'agent-1',
			'user-1',
			{ previewChat: true, sessionMode: 'existing' },
		);
	});

	it('scrubs task titles in the response', async () => {
		const { controller, agentsService, agentExecutionService, backgroundJobService } =
			makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentExecutionService.findThreadById.mockResolvedValue(thread);
		backgroundJobService.listCurrentGroupForThread.mockResolvedValue([
			{
				id: 'job-1',
				title: 'Check api_key=example-value',
				kind: 'subagent',
				status: 'running',
				createdAt: new Date(),
			},
		] as never);
		const response = await controller.getBackgroundJobs(request as never);
		expect(response.tasks[0].title).toBe('Check [REDACTED]');
	});

	it('returns the files of a job with scrubbed file names', async () => {
		const { controller, agentsService, agentExecutionService, backgroundJobService } =
			makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentExecutionService.findThreadById.mockResolvedValue(thread);
		backgroundJobService.listCurrentGroupForThread.mockResolvedValue([
			{
				id: 'job-1',
				title: 'Make report',
				kind: 'subagent',
				status: 'completed',
				createdAt: new Date(),
				files: [
					{
						fileId: 'file-1',
						fileName: 'api_key=example-value.pdf',
						mimeType: 'application/pdf',
						sizeBytes: 3,
					},
				],
			},
		] as never);
		const response = await controller.getBackgroundJobs(request as never);
		expect(response.tasks[0].files).toEqual([
			{
				fileId: 'file-1',
				fileName: '[REDACTED]',
				mimeType: 'application/pdf',
				sizeBytes: 3,
			},
		]);
	});

	it('returns current group statuses without consuming results', async () => {
		const { controller, agentsService, agentExecutionService, backgroundJobService } =
			makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentExecutionService.findThreadById.mockResolvedValue(thread);
		backgroundJobService.listCurrentGroupForThread.mockResolvedValue([
			{
				id: 'job-1',
				kind: 'subagent',
				title: 'Check escalations',
				status: 'running',
				pauseRequestId: 'pause-1',
				createdAt: new Date('2026-09-09T10:00:00Z'),
			},
			{
				id: 'job-2',
				kind: 'workflow',
				title: 'Wait for reply',
				status: 'running',
				createdAt: new Date('2026-09-09T10:01:00Z'),
			},
			{
				id: 'job-3',
				kind: 'subagent',
				title: 'Completed job',
				status: 'completed',
				createdAt: new Date('2026-09-09T10:02:00Z'),
				settledAt: new Date('2026-09-09T10:05:00Z'),
				notifiedAt: null,
			},
			{
				id: 'job-4',
				kind: 'subagent',
				title: 'Failed job',
				status: 'failed',
				createdAt: new Date('2026-09-09T10:03:00Z'),
				notifiedAt: null,
			},
			{
				id: 'job-5',
				kind: 'subagent',
				title: 'Canceled job',
				status: 'cancelled',
				createdAt: new Date('2026-09-09T10:04:00Z'),
				notifiedAt: new Date('2026-09-09T10:05:00Z'),
			},
		] as never);
		expect(await controller.getBackgroundJobs(request as never)).toEqual({
			pendingTaskIds: ['job-3', 'job-4'],
			tasks: [
				{
					id: 'job-1',
					kind: 'subagent',
					title: 'Check escalations',
					status: 'running',
					pauseRequested: true,
					startedAt: '2026-09-09T10:00:00.000Z',
				},
				{
					id: 'job-2',
					kind: 'workflow',
					title: 'Wait for reply',
					status: 'running',
					startedAt: '2026-09-09T10:01:00.000Z',
				},
				{
					id: 'job-3',
					kind: 'subagent',
					title: 'Completed job',
					status: 'completed',
					startedAt: '2026-09-09T10:02:00.000Z',
					settledAt: '2026-09-09T10:05:00.000Z',
				},
				{
					id: 'job-4',
					kind: 'subagent',
					title: 'Failed job',
					status: 'failed',
					startedAt: '2026-09-09T10:03:00.000Z',
				},
				{
					id: 'job-5',
					kind: 'subagent',
					title: 'Canceled job',
					status: 'cancelled',
					startedAt: '2026-09-09T10:04:00.000Z',
				},
			],
		});
		expect(backgroundJobService.listCurrentGroupForThread).toHaveBeenCalledWith(
			'agent-1',
			'thread-1',
			{ includePaused: true },
		);
		expect(backgroundJobService.markMailConsumed).not.toHaveBeenCalled();
	});

	it.each([
		{ projectId: 'other-project' },
		{ agentId: 'other-agent' },
		{ ownerId: 'other-user' },
		{ ownerId: null },
	])('rejects an unrelated thread: %s', async (overrides) => {
		const { controller, agentsService, agentExecutionService, backgroundJobService } =
			makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentExecutionService.findThreadById.mockResolvedValue({ ...thread, ...overrides });
		await expect(controller.getBackgroundJobs(request as never)).rejects.toThrow(NotFoundError);
		expect(backgroundJobService.listCurrentGroupForThread).not.toHaveBeenCalled();
	});

	it('returns no tasks for a new session and rejects an unknown agent', async () => {
		const { controller, agentsService, agentExecutionService, backgroundJobService } =
			makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentExecutionService.findThreadById.mockResolvedValue(null);
		expect(await controller.getBackgroundJobs(request as never)).toEqual({ tasks: [] });
		expect(backgroundJobService.listCurrentGroupForThread).not.toHaveBeenCalled();
		agentsService.findById.mockResolvedValue(null);
		await expect(controller.getBackgroundJobs(request as never)).rejects.toThrow(NotFoundError);
	});
});

describe('AgentChatController session files', () => {
	const thread = mock<AgentExecutionThread>({
		id: 'thread-1',
		projectId: 'project-1',
		agentId: 'agent-1',
		accessScope: 'user',
		ownerId: 'user-1',
	});
	const request = {
		params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
		user: { id: 'user-1' },
	};

	beforeEach(() => vi.clearAllMocks());

	it('lists the files of an owned session without production chat files', async () => {
		const { controller, agentsService, agentExecutionService, agentChatAttachmentService } =
			makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentExecutionService.findThreadById.mockResolvedValue(thread);
		agentExecutionService.canUseDraftThread.mockResolvedValue(true as never);
		const files = [
			{
				fileId: 'f-1',
				fileName: 'reports/q1.csv',
				mimeType: 'text/csv',
				sizeBytes: 3,
				source: 'sandbox',
				createdAt: '2026-10-29T10:00:00.000Z',
			},
		];
		agentChatAttachmentService.listForSession.mockResolvedValue(files);

		await expect(controller.getSessionFiles(request as never)).resolves.toEqual({ files });
		expect(agentExecutionService.canUseDraftThread).toHaveBeenCalledWith(
			'thread-1',
			'project-1',
			'agent-1',
			'user-1',
			{ previewChat: true, sessionMode: 'existing' },
		);
		expect(agentChatAttachmentService.listForSession).toHaveBeenCalledWith(
			{ projectId: 'project-1', threadId: 'thread-1' },
			'n8n_chat_production',
		);
	});

	it('rejects a session that is not a preview thread of the user', async () => {
		const { controller, agentsService, agentExecutionService, agentChatAttachmentService } =
			makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentExecutionService.findThreadById.mockResolvedValue(thread);
		agentExecutionService.canUseDraftThread.mockResolvedValue(false as never);

		await expect(controller.getSessionFiles(request as never)).rejects.toThrow(NotFoundError);
		expect(agentChatAttachmentService.listForSession).not.toHaveBeenCalled();
	});

	it('rejects a project-scoped session with a checkpoint of a user draft', async () => {
		const {
			controller,
			agentsService,
			agentExecutionService,
			checkpointStorage,
			agentChatAttachmentService,
		} = makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentExecutionService.findThreadById.mockResolvedValue(
			mock<AgentExecutionThread>({
				projectId: 'project-1',
				agentId: 'agent-1',
				accessScope: 'project',
				ownerId: null,
				testTaskId: null,
			}),
		);
		checkpointStorage.findSuspendedForThread.mockResolvedValue(
			mock<SerializableAgentState>({
				persistence: { threadId: 'thread-1', resourceId: 'draft-chat:user-2' },
			}),
		);

		await expect(controller.getSessionFiles(request as never)).rejects.toThrow(NotFoundError);
		expect(agentChatAttachmentService.listForSession).not.toHaveBeenCalled();
	});

	it('returns no files for a new session and rejects an unrelated thread', async () => {
		const { controller, agentsService, agentExecutionService, agentChatAttachmentService } =
			makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentExecutionService.findThreadById.mockResolvedValue(null);
		await expect(controller.getSessionFiles(request as never)).resolves.toEqual({ files: [] });

		agentExecutionService.findThreadById.mockResolvedValue({ ...thread, ownerId: 'other-user' });
		await expect(controller.getSessionFiles(request as never)).rejects.toThrow(NotFoundError);
		expect(agentChatAttachmentService.listForSession).not.toHaveBeenCalled();
	});
});

describe('AgentChatController n8n Chat session files', () => {
	const request = {
		params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
		user: { id: 'user-1' },
	};
	const thread = mock<AgentExecutionThread>({ id: 'thread-1' });

	beforeEach(() => vi.clearAllMocks());

	it('lists all files of the own production session', async () => {
		const { controller, agentsService, agentExecutionService, agentChatAttachmentService } =
			makeController();
		agentsService.isN8nChatPublished.mockResolvedValue(true);
		agentExecutionService.findThreadById.mockResolvedValue(thread);
		agentExecutionService.canUseProductionChatThread.mockResolvedValue(true);
		const files = [
			{
				fileId: 'f-1',
				fileName: 'report.pdf',
				mimeType: 'application/pdf',
				sizeBytes: 3,
				source: 'sandbox',
				createdAt: '2026-10-29T10:00:00.000Z',
			},
		];
		agentChatAttachmentService.listForSession.mockResolvedValue(files);

		await expect(controller.getProductionSessionFiles(request as never)).resolves.toEqual({
			files,
		});
		expect(agentExecutionService.canUseProductionChatThread).toHaveBeenCalledWith(
			'thread-1',
			'project-1',
			'agent-1',
			'user-1',
			'existing',
		);
		expect(agentChatAttachmentService.listForSession).toHaveBeenCalledWith({
			projectId: 'project-1',
			threadId: 'thread-1',
		});
	});

	it('returns no files for a new session', async () => {
		const { controller, agentsService, agentExecutionService, agentChatAttachmentService } =
			makeController();
		agentsService.isN8nChatPublished.mockResolvedValue(true);
		agentExecutionService.findThreadById.mockResolvedValue(null);

		await expect(controller.getProductionSessionFiles(request as never)).resolves.toEqual({
			files: [],
		});
		expect(agentChatAttachmentService.listForSession).not.toHaveBeenCalled();
	});

	// The production thread check fails for the thread of another user and for a builder session.
	it('404s a thread that is not an own production session', async () => {
		const { controller, agentsService, agentExecutionService, agentChatAttachmentService } =
			makeController();
		agentsService.isN8nChatPublished.mockResolvedValue(true);
		agentExecutionService.findThreadById.mockResolvedValue(thread);
		agentExecutionService.canUseProductionChatThread.mockResolvedValue(false);

		await expect(controller.getProductionSessionFiles(request as never)).rejects.toThrow(
			NotFoundError,
		);
		expect(agentChatAttachmentService.listForSession).not.toHaveBeenCalled();
	});

	it('404s when the agent is not in n8n Chat', async () => {
		const { controller, agentsService, agentChatAttachmentService } = makeController();
		agentsService.isN8nChatPublished.mockResolvedValue(false);

		await expect(controller.getProductionSessionFiles(request as never)).rejects.toThrow(
			NotFoundError,
		);
		expect(agentChatAttachmentService.listForSession).not.toHaveBeenCalled();
	});
});

describe('AgentChatController chat message history', () => {
	it('uses an owned checkpoint only when execution history is absent', async () => {
		const { controller, agentsService, checkpointStorage, agentExecutionService } =
			makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentsService.getConversationHistory.mockResolvedValue(null);
		const checkpoint = mock<SerializableAgentState>({
			persistence: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
			messageList: { messages: [] },
			pendingToolCalls: {},
		});
		checkpointStorage.findSuspendedForThread.mockResolvedValue(checkpoint);
		const request = {
			params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
			user: { id: 'user-1' },
		};
		expect(await controller.getChatMessages(request as never, mock<express.Response>())).toEqual({
			messages: [],
			openSuspensions: [],
			activeExecutionId: null,
		});
		await expect(
			controller.getChatMessages(
				{ ...request, user: { id: 'user-2' } } as never,
				mock<express.Response>(),
			),
		).rejects.toThrow(NotFoundError);
		agentExecutionService.findThreadById.mockResolvedValue(
			mock<AgentExecutionThread>({
				projectId: 'project-1',
				agentId: 'agent-1',
				accessScope: 'user',
				ownerId: null,
			}),
		);
		checkpointStorage.findSuspendedForThread.mockClear();
		await expect(
			controller.getChatMessages(request as never, mock<express.Response>()),
		).rejects.toThrow(NotFoundError);
		expect(checkpointStorage.findSuspendedForThread).not.toHaveBeenCalled();
	});

	it('reports the task that a schedule test session tests', async () => {
		const { controller, agentsService, agentExecutionService } = makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentsService.getConversationHistory.mockResolvedValue({
			messages: [],
			activeExecutionId: null,
		});
		agentExecutionService.findThreadById.mockResolvedValue(
			mock<AgentExecutionThread>({
				projectId: 'project-1',
				agentId: 'agent-1',
				accessScope: 'user',
				ownerId: 'user-1',
				testTaskId: 'task-1',
			}),
		);
		agentExecutionService.canUseDraftThread.mockResolvedValue(true);

		const result = await controller.getChatMessages(
			{
				user: { id: 'user-1' },
				params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
			} as never,
			mock<express.Response>(),
		);

		expect(result.testTaskId).toBe('task-1');
	});

	it.each([
		{ testChat: true, testChatSimulator: { simulator: 'gym' as const }, simulator: 'gym' },
		{
			testChat: true,
			testChatSimulator: { simulator: 'llm-mock' as const },
			simulator: 'llm-mock',
		},
		{ testChat: true, testChatSimulator: null, simulator: undefined },
		{ testChat: false, testChatSimulator: null, simulator: undefined },
	])(
		'reports the simulator $simulator of a chat with testChat $testChat',
		async ({ testChat, testChatSimulator, simulator }) => {
			const { controller, agentsService, agentExecutionService } = makeController();
			agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
			agentsService.getConversationHistory.mockResolvedValue({
				messages: [],
				activeExecutionId: null,
			});
			agentExecutionService.findThreadById.mockResolvedValue(
				mock<AgentExecutionThread>({
					projectId: 'project-1',
					agentId: 'agent-1',
					accessScope: 'user',
					ownerId: 'user-1',
					testTaskId: null,
					testChat,
					testChatSimulator,
				}),
			);
			agentExecutionService.canUseDraftThread.mockResolvedValue(true);

			const result = await controller.getChatMessages(
				{
					user: { id: 'user-1' },
					params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
				} as never,
				mock<express.Response>(),
			);

			expect(result.simulator).toBe(simulator);
		},
	);

	it('reports the simulator of the current test chat with its messages', async () => {
		const { controller, agentsService, agentExecutionService, agentTestChatService } =
			makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentTestChatService.getTestChatMessages.mockResolvedValue([]);
		agentExecutionService.findThreadById.mockResolvedValue(
			mock<AgentExecutionThread>({ testChat: true, testChatSimulator: { simulator: 'gym' } }),
		);

		const result = await controller.getTestChatMessages({
			user: { id: 'user-1' },
			params: { projectId: 'project-1', agentId: 'agent-1' },
		} as never);

		expect(result.simulator).toBe('gym');
	});

	it('reads one page of turns when the query has a limit', async () => {
		const { controller, agentsService } = makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentsService.getConversationHistory.mockResolvedValue({
			messages: [],
			activeExecutionId: null,
			nextCursor: '2026-05-07T10:00:00.000Z|execution-1',
		});
		const request = {
			params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
			user: { id: 'user-1' },
		};

		const result = await controller.getChatMessages(request as never, mock<express.Response>(), {
			limit: 20,
		});

		expect(agentsService.getConversationHistory).toHaveBeenCalledWith(
			expect.objectContaining({ threadId: 'thread-1', page: { limit: 20 } }),
		);
		expect(result.nextCursor).toBe('2026-05-07T10:00:00.000Z|execution-1');
	});

	describe('a page of older turns', () => {
		const olderPage = { limit: 20, cursor: '2026-05-07T10:00:00.000Z|execution-1' };
		const request = {
			params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
			user: { id: 'user-1' },
		};

		function setupProjectThread(resourceId: string) {
			const { controller, agentsService, checkpointStorage, agentExecutionService } =
				makeController();
			agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
			agentsService.getConversationHistory.mockResolvedValue({
				messages: [],
				activeExecutionId: null,
				nextCursor: null,
			});
			agentExecutionService.findThreadById.mockResolvedValue(
				mock<AgentExecutionThread>({
					projectId: 'project-1',
					agentId: 'agent-1',
					accessScope: 'project',
					ownerId: null,
					testTaskId: null,
				}),
			);
			checkpointStorage.findSuspendedForThread.mockResolvedValue({
				persistence: { threadId: 'thread-1', resourceId },
				pendingToolCalls: { 'tc-1': { toolCallId: 'tc-1', runId: 'run-1', suspended: true } },
				messageList: { messages: [] },
			} as never);
			return controller;
		}

		it('leaves out the open suspensions of the newest turn', async () => {
			const controller = setupProjectThread('integration:slack:user-1');

			const result = await controller.getChatMessages(
				request as never,
				mock<express.Response>(),
				olderPage,
			);

			expect(result).toEqual({
				messages: [],
				openSuspensions: [],
				activeExecutionId: null,
				nextCursor: null,
			});
		});

		it("rejects a project thread that holds another user's draft checkpoint", async () => {
			const controller = setupProjectThread('draft-chat:user-2');

			await expect(
				controller.getChatMessages(request as never, mock<express.Response>(), olderPage),
			).rejects.toThrow(NotFoundError);
		});
	});

	it('accepts only shared checkpoints for a project-scoped thread', async () => {
		const { controller, agentsService, checkpointStorage, agentExecutionService } =
			makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentsService.getConversationHistory.mockResolvedValue(null);
		agentExecutionService.findThreadById.mockResolvedValue(
			mock<AgentExecutionThread>({
				projectId: 'project-1',
				agentId: 'agent-1',
				accessScope: 'project',
				ownerId: null,
				testTaskId: null,
			}),
		);
		const request = {
			params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
			user: { id: 'user-1' },
		};
		const checkpoint = mock<SerializableAgentState>({
			persistence: { threadId: 'thread-1', resourceId: 'integration:slack:user-1' },
			messageList: { messages: [] },
			pendingToolCalls: {},
		});
		checkpointStorage.findSuspendedForThread.mockResolvedValue(checkpoint);

		await expect(
			controller.getChatMessages(request as never, mock<express.Response>()),
		).resolves.toEqual({
			messages: [],
			openSuspensions: [],
			activeExecutionId: null,
		});

		checkpointStorage.findSuspendedForThread.mockResolvedValue({
			...checkpoint,
			persistence: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
		});
		await expect(
			controller.getChatMessages(request as never, mock<express.Response>()),
		).rejects.toThrow(NotFoundError);
	});

	it('returns conversation history envelope from the execution orchestrator', async () => {
		const { controller, agentsService } = makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentsService.getConversationHistory.mockResolvedValue({
			activeExecutionId: null,
			messages: [
				{
					id: 'execution-1:user',
					role: 'user',
					content: [{ type: 'text', text: 'Hello' }],
				},
				{
					id: 'execution-1:assistant',
					role: 'assistant',
					content: [{ type: 'text', text: 'Hi there' }],
				},
			],
		});

		const result = await controller.getChatMessages(
			{
				user: { id: 'user-1' },
				params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
			} as never,
			mock<express.Response>(),
		);

		expect(result).toEqual({
			messages: [
				{
					id: 'execution-1:user',
					role: 'user',
					content: [{ type: 'text', text: 'Hello' }],
				},
				{
					id: 'execution-1:assistant',
					role: 'assistant',
					content: [{ type: 'text', text: 'Hi there' }],
				},
			],
			openSuspensions: [],
			activeExecutionId: null,
		});
		expect(agentsService.getConversationHistory).toHaveBeenCalledWith({
			userId: 'user-1',
			threadId: 'thread-1',
			projectId: 'project-1',
			agentId: 'agent-1',
		});
	});

	it('rejects missing conversation history', async () => {
		const { controller, agentsService } = makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentsService.getConversationHistory.mockResolvedValue(null);

		await expect(
			controller.getChatMessages(
				{
					user: { id: 'user-1' },
					params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
				} as never,
				mock<express.Response>(),
			),
		).rejects.toThrow(NotFoundError);
	});
});

describe('AgentChatController SSE done payload', () => {
	const operations = [
		{
			name: 'resumed production chat',
			method: 'resumeForChat' as const,
			start: async (controller: AgentChatController, res: FlushableResponse) =>
				await controller.productionChatResume(
					{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
					res,
					'agent-1',
					{ runId: 'run-1', toolCallId: 'tc-1', resumeData: { approved: true } } as never,
				),
			done: { type: 'done', executionId: 'exec-99' },
		},
		{
			name: 'resumed chat',
			method: 'resumeForChat' as const,
			start: async (controller: AgentChatController, res: FlushableResponse) =>
				await controller.chatResume(
					{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
					res,
					'agent-1',
					{ runId: 'run-1', toolCallId: 'tc-1', resumeData: { approved: true } } as never,
				),
			done: { type: 'done', executionId: 'exec-99' },
		},
	];

	it('does not start a chat after the response closes during preparation', async () => {
		const { controller, agentTestRunService, agentExecutionOrchestratorService } = makeController();
		let resolvePreparation = (_value: {
			status: 'ready';
			sessionId: string;
			sessionMode: 'new';
		}) => {};
		const prepareDraftRun = vi.spyOn(agentTestRunService, 'prepareDraftRun').mockReturnValue(
			new Promise((resolve) => {
				resolvePreparation = resolve;
			}),
		);

		const res = makeSseResponse([]);
		const request = controller.chat(
			{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
			res,
			'agent-1',
			{ message: 'hi' } as never,
		);
		await vi.waitFor(() => expect(prepareDraftRun).toHaveBeenCalled());

		(res as unknown as EventEmitter).emit('close');
		resolvePreparation({ status: 'ready', sessionId: 'thread-1', sessionMode: 'new' });
		await request;

		expect(agentExecutionOrchestratorService.executeForChat).not.toHaveBeenCalled();
	});

	it.each(operations)('sends done after the $name settles', async ({ method, start, done }) => {
		const { controller, agentExecutionOrchestratorService } = makeController();
		const finalization = createDeferredPromise();
		const finalizationStarted = createDeferredPromise();
		let receivedSignal: AbortSignal | undefined;
		agentExecutionOrchestratorService[method].mockImplementation(async function* (config) {
			receivedSignal = config.abortSignal;
			config.onExecutionStarted?.('exec-99', 'thread-1', ['message-1']);
			yield { type: 'finish', finishReason: 'stop' };
			finalizationStarted.resolve();
			await finalization.promise;
			config.onExecutionRecorded?.('exec-99');
		});

		const writes: string[] = [];
		const res = makeSseResponse(writes);
		const request = start(controller, res);
		await finalizationStarted.promise;
		expect(res.end).not.toHaveBeenCalled();
		expect(writes.some((line) => line.includes('"done"'))).toBe(false);
		finalization.resolve();
		await request;

		const events = writes
			.filter((line) => line.startsWith('data: '))
			.map((line) => JSON.parse(line.slice(6).trim()) as { type: string });

		expect(events[0]).toEqual({
			type: 'execution-started',
			inputMessageIds: ['message-1'],
			executionId: 'exec-99',
			sessionId: 'thread-1',
		});
		expect(events).toContainEqual(done);

		expect(res.end).toHaveBeenCalledOnce();
		res.emit('close');
		expect(receivedSignal).toBeUndefined();
	});

	it.each(operations)('does not send done for a suspended $name', async ({ method, start }) => {
		const { controller, agentExecutionOrchestratorService } = makeController();
		agentExecutionOrchestratorService[method].mockImplementation(async function* () {
			yield {
				type: 'tool-call-suspended',
				runId: 'run-1',
				toolCallId: 'tc-1',
				toolName: 'agent_builder_ask_questions',
			};
		});
		const writes: string[] = [];

		await start(controller, makeSseResponse(writes));

		const eventTypes = writes
			.filter((line) => line.startsWith('data: '))
			.map((line) => (JSON.parse(line.slice(6).trim()) as { type: string }).type);
		expect(eventTypes).toContain('tool-call-suspended');
		expect(eventTypes).not.toContain('done');
	});

	it.each(
		operations.flatMap((operation) =>
			[false, true].map((announced) => ({ ...operation, announced })),
		),
	)('continues $name on close (announced=$announced)', async ({ start, method, announced }) => {
		const { controller, agentExecutionOrchestratorService } = makeController();

		let receivedSignal: AbortSignal | undefined;
		let releaseRun = () => {};
		let markStarted = () => {};
		const runStarted = new Promise<void>((resolve) => {
			markStarted = resolve;
		});
		const runBlocked = new Promise<void>((resolve) => {
			releaseRun = resolve;
		});
		agentExecutionOrchestratorService[method].mockImplementation(async function* (config) {
			receivedSignal = config.abortSignal;
			if (announced) config.onExecutionStarted?.('exec-99', 'thread-1', ['message-1']);
			markStarted();
			await runBlocked;
			yield { type: 'finish', finishReason: 'stop' };
			config.onExecutionRecorded?.('exec-99');
		});

		const writes: string[] = [];
		const res = makeSseResponse(writes);
		const request = start(controller, res);
		await runStarted;
		const delivered = writes.length;
		(res as unknown as EventEmitter).emit('close');
		releaseRun();
		await request;

		expect(receivedSignal).toBeUndefined();
		expect(writes).toHaveLength(delivered);
	});

	it.each(
		operations.flatMap((operation) =>
			['execution-started', 'text-delta'].map((failedEvent) => ({ ...operation, failedEvent })),
		),
	)('settles $name after $failedEvent delivery fails', async ({ start, method, failedEvent }) => {
		const { controller, agentExecutionOrchestratorService } = makeController();
		const deliveryError = new Error('socket write failed');
		let receivedSignal: AbortSignal | undefined;
		const lifecycle: string[] = [];
		agentExecutionOrchestratorService[method].mockImplementation(async function* (config) {
			receivedSignal = config.abortSignal;
			config.onExecutionStarted?.('exec-99', 'thread-1', ['message-1']);
			try {
				yield { type: 'text-delta', id: 'text-1', delta: 'first' };
				lifecycle.push('continued');
				yield { type: 'text-delta', id: 'text-1', delta: 'second' };
			} finally {
				lifecycle.push('settled');
				config.onExecutionRecorded?.('exec-99');
			}
		});
		const res = makeSseResponse([], (chunk) => {
			if (chunk.includes(`"${failedEvent}"`)) throw deliveryError;
		});

		await start(controller, res);

		expect(receivedSignal).toBeUndefined();
		expect(lifecycle).toEqual(['continued', 'settled']);
		expect(res.end).toHaveBeenCalledTimes(1);
	});
	it.each(operations)(
		'returns a structured busy rejection for $name',
		async ({ start, method }) => {
			const { controller, agentExecutionOrchestratorService } = makeController();
			agentExecutionOrchestratorService[method].mockImplementation(() => {
				throw new AgentTurnAlreadyRunningError();
			});
			const writes: string[] = [];
			await start(controller, makeSseResponse(writes));
			expect(writes.join('')).toContain('"errorCode":"turn_already_running"');
			expect(writes.join('')).not.toContain('"execution-started"');
		},
	);
});

describe('AgentChatController budget notice', () => {
	it('emits a budget-notice event when the resumed preview run reports one', async () => {
		const { controller, agentExecutionOrchestratorService } = makeController();
		agentExecutionOrchestratorService.resumeForChat.mockImplementation(async function* (config) {
			config.onBudgetNotice?.({ code: 'budget.alert' });
			yield { type: 'finish', finishReason: 'stop' };
		});

		const writes: string[] = [];
		await controller.chatResume(
			{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
			makeSseResponse(writes),
			'agent-1',
			{ runId: 'run-1', toolCallId: 'tc-1', resumeData: { approved: true } } as never,
		);

		const events = writes
			.filter((line) => line.startsWith('data: '))
			.map((line) => JSON.parse(line.slice(6).trim()) as { type: string });
		expect(events).toContainEqual({ type: 'budget-notice', code: 'budget.alert' });
	});

	it('forwards a child budget stop code and owner on the budget-notice event', async () => {
		const { controller, agentExecutionOrchestratorService } = makeController();
		agentExecutionOrchestratorService.resumeForChat.mockImplementation(async function* (config) {
			config.onBudgetNotice?.({ code: 'budget.monthly', agentId: 'agent-2' });
			yield { type: 'finish', finishReason: 'stop' };
		});

		const writes: string[] = [];
		await controller.chatResume(
			{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
			makeSseResponse(writes),
			'agent-1',
			{ runId: 'run-1', toolCallId: 'tc-1', resumeData: { approved: true } } as never,
		);

		const events = writes
			.filter((line) => line.startsWith('data: '))
			.map((line) => JSON.parse(line.slice(6).trim()) as { type: string });
		expect(events).toContainEqual({
			type: 'budget-notice',
			code: 'budget.monthly',
			agentId: 'agent-2',
		});
	});
});

describe('AgentChatController guardrail notice', () => {
	it('emits a guardrail-notice event when the resumed preview run reports a failed review request', async () => {
		const { controller, agentExecutionOrchestratorService } = makeController();
		agentExecutionOrchestratorService.resumeForChat.mockImplementation(async function* (config) {
			config.onGuardrailNotice?.({ code: 'guardrail.keywords.g1', reason: 'no_trigger' });
			yield { type: 'finish', finishReason: 'stop' };
		});

		const writes: string[] = [];
		await controller.chatResume(
			{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
			makeSseResponse(writes),
			'agent-1',
			{ runId: 'run-1', toolCallId: 'tc-1', resumeData: { approved: true } } as never,
		);

		const events = writes
			.filter((line) => line.startsWith('data: '))
			.map((line) => JSON.parse(line.slice(6).trim()) as { type: string });
		expect(events).toContainEqual({
			type: 'guardrail-notice',
			code: 'guardrail.keywords.g1',
			outcome: 'approval-failed',
			reason: 'no_trigger',
		});
	});
});

describe('AgentChatController execution cancellation', () => {
	it.each([undefined, 'all', 'foreground'] as const)(
		'forwards scope %s for the current preview execution',
		async (scope) => {
			const { controller, chatExecutionService } = makeController();
			chatExecutionService.requestCancel.mockResolvedValue(true);
			await expect(
				controller.cancelChatExecution(
					{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
					{} as never,
					'agent-1',
					'thread-1',
					'execution-1',
					scope ? { scope } : undefined,
				),
			).resolves.toEqual({ cancelRequested: true });
			expect(chatExecutionService.requestCancel).toHaveBeenCalledWith({
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				executionId: 'execution-1',
				userId: 'user-1',
				surface: 'preview',
				...(scope ? { scope } : {}),
			});
		},
	);

	it.each([undefined, 'all', 'foreground'] as const)(
		'forwards scope %s for the current n8n Chat execution',
		async (scope) => {
			const { controller, chatExecutionService, agentsService, agentExecutionService } =
				makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			agentExecutionService.canUseProductionChatThread.mockResolvedValue(true);
			chatExecutionService.requestCancel.mockResolvedValue(true);

			await expect(
				controller.cancelProductionChatExecution(
					{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
					{} as never,
					'agent-1',
					'thread-1',
					'execution-1',
					scope ? { scope } : undefined,
				),
			).resolves.toEqual({ cancelRequested: true });
			expect(chatExecutionService.requestCancel).toHaveBeenCalledWith({
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				executionId: 'execution-1',
				userId: 'user-1',
				surface: 'n8n-chat',
				...(scope ? { scope } : {}),
			});
		},
	);
});

describe('AgentChatController HITL cancellation', () => {
	it.each([undefined, 'all', 'foreground'] as const)(
		'cancels a suspended run for the current preview user with scope %s',
		async (scope) => {
			const { controller, agentExecutionOrchestratorService, agentsService } = makeController();
			agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
			agentExecutionOrchestratorService.cancelChatRun.mockResolvedValue(true);

			await expect(
				controller.cancelChatRun(
					{
						params: { projectId: 'project-1' },
						user: { id: 'user-1' },
					} as never,
					{} as never,
					'agent-1',
					'run-1',
					scope ? { scope } : undefined,
				),
			).resolves.toEqual({ cancelled: true });

			expect(agentExecutionOrchestratorService.cancelChatRun).toHaveBeenCalledWith({
				agentId: 'agent-1',
				runId: 'run-1',
				resourceId: 'draft-chat:user-1',
				...(scope === 'foreground' ? { cancelBackgroundJobs: false } : {}),
			});
		},
	);

	it.each([undefined, 'all', 'foreground'] as const)(
		'cancels a suspended n8n Chat run with scope %s',
		async (scope) => {
			const { controller, agentExecutionOrchestratorService, agentsService } = makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			agentExecutionOrchestratorService.cancelChatRun.mockResolvedValue(true);

			await expect(
				controller.cancelProductionChatRun(
					{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
					{} as never,
					'agent-1',
					'run-1',
					scope ? { scope } : undefined,
				),
			).resolves.toEqual({ cancelled: true });

			expect(agentExecutionOrchestratorService.cancelChatRun).toHaveBeenCalledWith({
				agentId: 'agent-1',
				runId: 'run-1',
				resourceId: productionChatMemoryResourceId('user-1'),
				...(scope === 'foreground' ? { cancelBackgroundJobs: false } : {}),
			});
		},
	);
});

describe('AgentChatController task test turns', () => {
	function readEvents(writes: string[]) {
		return writes
			.filter((line) => line.startsWith('data: '))
			.map((line) => JSON.parse(line.slice(6).trim()) as { type: string; message?: string });
	}

	/** An accepted turn keeps its stream open, so the browser leaves once the turn is queued. */
	async function sendUntilQueued(
		controller: AgentChatController,
		messageQueue: ReturnType<typeof makeController>['messageQueue'],
		payload: Record<string, unknown>,
	) {
		const res = makeSseResponse([]);
		const request = controller.chat(
			{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
			res,
			'agent-1',
			payload as never,
		);
		await vi.waitFor(() => expect(messageQueue.enqueue).toHaveBeenCalled());
		(res as unknown as EventEmitter).emit('close');
		await request;
	}

	function prepareReady(agentTestRunService: AgentTestRunService) {
		vi.spyOn(agentTestRunService, 'prepareDraftRun').mockResolvedValue({
			status: 'ready',
			sessionId: 'thread-1',
			sessionMode: 'new',
		});
	}

	it('queues the task message and the task id for a task test', async () => {
		const { controller, agentTestRunService, agentTaskService, messageQueue } = makeController();
		prepareReady(agentTestRunService);
		agentTaskService.buildTaskTestMessage.mockResolvedValue(
			'Summarize\n\nCurrent date and time: …',
		);

		await sendUntilQueued(controller, messageQueue, {
			message: 'Summarize',
			newSession: true,
			testTaskId: 'task-1',
		});

		expect(agentTaskService.buildTaskTestMessage).toHaveBeenCalledWith(
			'agent-1',
			'task-1',
			'Summarize',
		);
		expect(messageQueue.enqueue).toHaveBeenCalledWith(
			expect.objectContaining({
				payload: expect.objectContaining({
					kind: 'preview',
					message: 'Summarize\n\nCurrent date and time: …',
					taskId: 'task-1',
				}),
			}),
			expect.any(Function),
		);
	});

	it('queues the message as typed without a task id', async () => {
		const { controller, agentTestRunService, agentTaskService, messageQueue } = makeController();
		prepareReady(agentTestRunService);

		await sendUntilQueued(controller, messageQueue, { message: 'hi' });

		expect(agentTaskService.buildTaskTestMessage).not.toHaveBeenCalled();
		const [input] = messageQueue.enqueue.mock.calls[0];
		expect(input.payload).toMatchObject({ message: 'hi' });
		expect(input.payload).not.toHaveProperty('taskId');
	});

	it('rejects a task of another agent without queueing a turn', async () => {
		const { controller, agentTestRunService, agentTaskService, messageQueue } = makeController();
		prepareReady(agentTestRunService);
		agentTaskService.buildTaskTestMessage.mockRejectedValue(
			new NotFoundError('Task "task-9" not found'),
		);
		const writes: string[] = [];

		await controller.chat(
			{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
			makeSseResponse(writes),
			'agent-1',
			{ message: 'Summarize', newSession: true, testTaskId: 'task-9' } as never,
		);

		expect(messageQueue.enqueue).not.toHaveBeenCalled();
		expect(readEvents(writes)).toContainEqual(
			expect.objectContaining({ type: 'error', message: 'Task "task-9" not found' }),
		);
	});
});

describe('AgentChatController attachment cleanup on failed turns', () => {
	const textAttachment = (fileName: string) => ({
		fileName,
		mimeType: 'text/plain',
		data: Buffer.from('hello').toString('base64'),
	});

	function makeCleanupSseResponse() {
		const writes: string[] = [];
		const res = makeSseResponse(writes);
		const events = () =>
			writes
				.filter((line) => line.startsWith('data: '))
				.map((line) => JSON.parse(line.slice(6).trim()) as { type: string; message?: string });
		return { res, events };
	}

	it('deletes stored attachments when queue acceptance fails', async () => {
		const { controller, messageQueue, agentChatAttachmentService } = makeController();
		messageQueue.enqueue.mockRejectedValue(new Error('database unavailable'));
		const { res, events } = makeCleanupSseResponse();
		await controller.chat(
			{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
			res,
			'agent-1',
			{ message: 'hi', attachments: [textAttachment('notes.txt')] } as never,
		);
		expect(events()).toContainEqual({ type: 'error', message: 'database unavailable' });
		expect(agentChatAttachmentService.deleteByIds).toHaveBeenCalledWith(['att-1']);
	});

	it.each([
		{ mode: 'test' as const, expected: { mode: 'test' } },
		{ mode: undefined, expected: {} },
	])('queues the chat mode with a preview message (mode: $mode)', async ({ mode, expected }) => {
		const { controller, messageQueue } = makeController();
		const { res } = makeCleanupSseResponse();
		const request = controller.chat(
			{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
			res,
			'agent-1',
			{
				message: 'hi',
				sessionId: 'thread-1',
				newSession: true,
				...(mode ? { mode } : {}),
			} as never,
		);
		await vi.waitFor(() => expect(messageQueue.enqueue).toHaveBeenCalled());

		const payload = messageQueue.enqueue.mock.calls[0][0].payload;
		expect(payload).toMatchObject({ kind: 'preview', ...expected });
		if (!mode) expect(payload).not.toHaveProperty('mode');
		res.emit('close');
		await request;
	});

	it('keeps accepted input and attachments when the waiting browser disconnects', async () => {
		const {
			controller,
			messageQueue,
			agentChatAttachmentService,
			agentExecutionOrchestratorService,
		} = makeController();
		const { res } = makeCleanupSseResponse();
		const request = controller.chat(
			{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
			res,
			'agent-1',
			{
				message: 'hi',
				sessionId: 'thread-1',
				newSession: true,
				attachments: [textAttachment('notes.txt')],
			} as never,
		);
		await vi.waitFor(() => expect(messageQueue.enqueue).toHaveBeenCalled());
		expect(messageQueue.enqueue).toHaveBeenCalledWith(
			expect.objectContaining({
				threadId: 'thread-1',
				sessionMode: 'new',
				source: 'chat',
				payload: expect.objectContaining({
					kind: 'preview',
					userId: 'user-1',
					message: 'hi',
					attachments: [expect.objectContaining({ id: 'att-1' })],
				}),
			}),
			expect.any(Function),
		);
		expect(res.end).not.toHaveBeenCalled();
		res.emit('close');
		await request;
		expect(agentExecutionOrchestratorService.executeForChat).not.toHaveBeenCalled();
		expect(agentChatAttachmentService.deleteByIds).not.toHaveBeenCalled();
	});

	it('completes a duplicate request without interrupting the accepted stream or its attachments', async () => {
		const { controller, messageQueue, previewStreams, agentChatAttachmentService } =
			makeController();
		const commit = createDeferredPromise();
		messageQueue.enqueue.mockImplementationOnce(async (_input, onInserted) => {
			onInserted?.('queue-1');
			await commit.promise;
			return { status: 'accepted', item: mock<AgentMessageQueue>({ id: 'queue-1' }) };
		});
		const { res, events } = makeCleanupSseResponse();
		const payload = {
			message: 'hi',
			sessionId: 'thread-1',
			messageId: 'c4b02d7b-2088-41ce-9c6b-faf8c7b83d8a',
			newSession: true as const,
			attachments: [textAttachment('notes.txt')],
		};
		const request = controller.chat(
			{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
			res,
			'agent-1',
			payload,
		);
		await vi.waitFor(() => expect(messageQueue.enqueue).toHaveBeenCalled());
		expect(events()).toEqual([]);
		commit.resolve();
		await vi.waitFor(() =>
			expect(events()).toContainEqual({
				type: 'message-queued',
				queueId: 'queue-1',
				sessionId: 'thread-1',
			}),
		);
		messageQueue.enqueue.mockResolvedValueOnce({ status: 'duplicate' });
		agentChatAttachmentService.storeInbound.mockResolvedValueOnce(
			mock<AgentChatAttachment>({
				id: 'duplicate-file',
				fileName: 'notes.txt',
				mimeType: 'text/plain',
				fileSizeBytes: 5,
			}),
		);
		const duplicate = makeCleanupSseResponse();
		await controller.chat(
			{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
			duplicate.res,
			'agent-1',
			payload,
		);
		expect(messageQueue.enqueue.mock.lastCall?.[0].payload).toMatchObject({
			messageId: payload.messageId,
			userId: 'user-1',
		});
		expect(duplicate.events()).toEqual([{ type: 'done' }]);
		expect(duplicate.res.end).toHaveBeenCalledOnce();
		expect(res.end).not.toHaveBeenCalled();
		expect(agentChatAttachmentService.deleteByIds).toHaveBeenCalledExactlyOnceWith([
			'duplicate-file',
		]);
		const started = {
			type: 'execution-started' as const,
			executionId: 'exec-1',
			sessionId: 'thread-1',
		};
		const done = { type: 'done' as const, executionId: 'exec-1', sessionId: 'thread-1' };
		previewStreams.handleRelay({ queueId: 'queue-1', sequence: 1, event: started });
		previewStreams.handleRelay({ queueId: 'queue-1', sequence: 1, event: started });
		previewStreams.handleRelay({ queueId: 'queue-1', sequence: 2, event: done });
		previewStreams.handleRelay({ queueId: 'queue-1', sequence: 3, event: null });
		await request;
		expect(events()).toEqual([
			{ type: 'message-queued', queueId: 'queue-1', sessionId: 'thread-1' },
			started,
			done,
		]);
		expect(res.end).toHaveBeenCalledOnce();
	});

	it('deletes earlier attachments when a later one in the same message fails to store', async () => {
		const { controller, agentExecutionOrchestratorService, agentChatAttachmentService } =
			makeController();
		agentChatAttachmentService.storeInbound
			.mockResolvedValueOnce({
				id: 'att-1',
				fileName: 'a.txt',
				mimeType: 'text/plain',
				fileSizeBytes: 5,
			} as never)
			.mockRejectedValueOnce(new Error('storage down'));
		const { res, events } = makeCleanupSseResponse();

		await controller.chat(
			{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
			res,
			'agent-1',
			{ message: 'hi', attachments: [textAttachment('a.txt'), textAttachment('b.txt')] } as never,
		);

		expect(events()).toContainEqual({ type: 'error', message: 'storage down' });
		expect(agentChatAttachmentService.deleteByIds).toHaveBeenCalledWith(['att-1']);
		expect(agentExecutionOrchestratorService.executeForChat).not.toHaveBeenCalled();
	});

	it('deletes stored attachments when the response closes during upload', async () => {
		const { controller, agentExecutionOrchestratorService, agentChatAttachmentService } =
			makeController();
		let finishUpload = (_value: unknown) => {};
		agentChatAttachmentService.storeInbound.mockReturnValue(
			new Promise((resolve) => {
				finishUpload = resolve;
			}),
		);
		agentChatAttachmentService.deleteByIds.mockResolvedValue(undefined);
		const { res } = makeCleanupSseResponse();
		const request = controller.chat(
			{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
			res,
			'agent-1',
			{ message: 'hi', attachments: [textAttachment('notes.txt')] } as never,
		);
		await vi.waitFor(() => expect(agentChatAttachmentService.storeInbound).toHaveBeenCalled());

		(res as unknown as EventEmitter).emit('close');
		finishUpload({
			id: 'att-1',
			fileName: 'notes.txt',
			mimeType: 'text/plain',
			fileSizeBytes: 5,
		});
		await request;

		expect(agentChatAttachmentService.deleteByIds).toHaveBeenCalledWith(['att-1']);
		expect(agentExecutionOrchestratorService.executeForChat).not.toHaveBeenCalled();
	});

	it.each([undefined, true])(
		'rejects an ineligible Preview session before uploading with newSession=%s',
		async (newSession) => {
			const {
				controller,
				messageQueue,
				agentExecutionService,
				agentChatAttachmentService,
				agentExecutionOrchestratorService,
			} = makeController();
			messageQueue.enqueue.mockResolvedValue({ status: 'duplicate' });
			agentExecutionService.canUseDraftThread.mockImplementation(
				async (_threadId, _projectId, _agentId, _userId, options) => !options?.previewChat,
			);
			const { res, events } = makeCleanupSseResponse();
			await controller.chat(
				{ params: { projectId: 'project-1' }, user: { id: 'user-2' } } as never,
				res,
				'agent-1',
				{
					sessionId: 'thread-1',
					messageId: 'c4b02d7b-2088-41ce-9c6b-faf8c7b83d8a',
					newSession,
					message: 'hi',
					attachments: [textAttachment('notes.txt')],
				} as never,
			);
			expect(events()).toContainEqual(expect.objectContaining({ type: 'error' }));
			expect(agentChatAttachmentService.storeInbound).not.toHaveBeenCalled();
			expect(messageQueue.enqueue).not.toHaveBeenCalled();
			expect(agentExecutionOrchestratorService.executeForChat).not.toHaveBeenCalled();
		},
	);
	it('rejects an empty attachment with a dedicated error message', async () => {
		const { controller, agentChatAttachmentService } = makeController();
		const { res, events } = makeCleanupSseResponse();

		await controller.chat(
			{ params: { projectId: 'project-1' }, user: { id: 'user-1' } } as never,
			res,
			'agent-1',
			{
				message: 'hi',
				attachments: [{ fileName: 'empty.txt', mimeType: 'text/plain', data: '' }],
			} as never,
		);

		expect(events()).toContainEqual({
			type: 'error',
			message: 'Attachment "empty.txt" is empty',
		});
		expect(agentChatAttachmentService.storeInbound).not.toHaveBeenCalled();
	});
});

describe('AgentChatController attachment download', () => {
	it('returns 404 when the attachment bytes are gone from storage', async () => {
		const { controller, agentsService, agentChatAttachmentService } = makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		agentChatAttachmentService.getForAgent.mockResolvedValue({
			id: 'att-1',
			mimeType: 'image/png',
			fileName: 'photo.png',
			fileSizeBytes: 33,
		} as never);
		agentChatAttachmentService.getStream.mockRejectedValue(
			new FileNotFoundError('filesystem-v2:agents/agent-1/attachments/att-1'),
		);

		const req = {
			params: { projectId: 'p1', agentId: 'agent-1', attachmentId: 'att-1' },
			query: {},
			user: { id: 'user-1' },
		} as never;
		const res = { setHeader: vi.fn() } as never;

		await expect(controller.getChatAttachment(req, res)).rejects.toThrow(NotFoundError);
		// Headers must not be written for a failed stream open.
		expect((res as { setHeader: ReturnType<typeof vi.fn> }).setHeader).not.toHaveBeenCalled();
	});

	it('passes the session thread so a sub-agent session can read granted files', async () => {
		const { controller, agentsService, agentChatAttachmentService } = makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent-2' } as never);
		agentChatAttachmentService.getForAgent.mockResolvedValue(null);

		const req = {
			params: { projectId: 'p1', agentId: 'agent-2', attachmentId: 'att-1' },
			query: { threadId: 'child' },
			user: { id: 'user-1' },
		} as never;

		await expect(controller.getChatAttachment(req, {} as never)).rejects.toThrow(NotFoundError);
		expect(agentChatAttachmentService.getForAgent).toHaveBeenCalledWith('att-1', {
			agentId: 'agent-2',
			projectId: 'p1',
			userId: 'user-1',
			threadId: 'child',
		});
	});

	describe('over a real connection', () => {
		let file: Awaited<ReturnType<typeof createLargeTempFile>>;
		let server: Awaited<ReturnType<typeof startServer>> | undefined;

		beforeAll(async () => {
			file = await createLargeTempFile();
		});

		afterEach(async () => {
			await server?.close();
			server = undefined;
		});

		afterAll(async () => {
			await file.remove();
		});

		const serveAttachment = async (getStream: () => Promise<Readable>) => {
			const { controller, agentsService, agentChatAttachmentService } = makeController();
			agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
			agentChatAttachmentService.getForAgent.mockResolvedValue({
				id: 'att-1',
				mimeType: 'application/octet-stream',
				fileName: 'file.bin',
				fileSizeBytes: file.sizeInBytes,
			} as never);
			agentChatAttachmentService.getStream.mockImplementation(getStream as never);
			const handled: Array<Promise<void>> = [];
			const responseClosed = createDeferredPromise();
			const app = express();
			app.get('/', (_req, res) => {
				res.once('close', () => responseClosed.resolve());
				const req = {
					params: { projectId: 'p1', agentId: 'agent-1', attachmentId: 'att-1' },
					query: {},
					user: { id: 'user-1' },
				} as never;
				handled.push(controller.getChatAttachment(req, res));
			});
			server = await startServer(app);
			return { url: server.url, handled, responseClosed: responseClosed.promise };
		};

		it('should send the whole file and close it', async () => {
			const stream = await file.openStream();
			const { url, handled } = await serveAttachment(async () => stream);

			expect(await readWholeBody(url)).toBe(file.sizeInBytes);
			await expect(handled[0]).resolves.toBeUndefined();
			expect(await waitForClose(stream)).toBe(true);
		});

		it('should close the file when the client disconnects before the download starts', async () => {
			const stream = await file.openStream();
			const streamRequested = createDeferredPromise();
			const releaseStream = createDeferredPromise();
			const { url, handled, responseClosed } = await serveAttachment(async () => {
				streamRequested.resolve();
				await releaseStream.promise;
				return stream;
			});

			await disconnectBeforeResponse(url, streamRequested.promise);
			await responseClosed;
			releaseStream.resolve();

			await expect(handled[0]).resolves.toBeUndefined();
			expect(await waitForClose(stream)).toBe(true);
		});
	});
});

describe('AgentChatController production n8n Chat', () => {
	const request = { params: { projectId: 'project-1' }, user: { id: 'user-1' } };

	it('rejects an unpublished channel before starting a turn', async () => {
		const { controller, agentsService, agentExecutionOrchestratorService } = makeController();
		agentsService.isN8nChatPublished.mockResolvedValue(false);
		const writes: string[] = [];
		await controller.productionChat(request as never, makeSseResponse(writes), 'agent-1', {
			message: 'hello',
		} as never);
		expect(writes).toContain(
			'data: {"type":"error","message":"This agent is not available in n8n Chat","errorCode":"agent_unavailable"}\n\n',
		);
		expect(agentExecutionOrchestratorService.executeForN8nChatPublished).not.toHaveBeenCalled();
	});

	it('queues a published turn with a user-owned memory resource and relays its stream', async () => {
		const { controller, agentsService, messageQueue, previewStreams } = makeController();
		agentsService.isN8nChatPublished.mockResolvedValue(true);
		const writes: string[] = [];
		const pending = controller.productionChat(
			request as never,
			makeSseResponse(writes),
			'agent-1',
			{ message: 'hello', messageId: 'c4b02d7b-2088-41ce-9c6b-faf8c7b83d8a' } as never,
		);
		await vi.waitFor(() => expect(messageQueue.enqueue).toHaveBeenCalled());
		expect(messageQueue.enqueue.mock.lastCall?.[0]).toMatchObject({
			agentId: 'agent-1',
			projectId: 'project-1',
			sessionMode: 'new',
			source: 'n8n_chat_production',
			payload: {
				kind: 'n8n_chat',
				message: 'hello',
				messageId: 'c4b02d7b-2088-41ce-9c6b-faf8c7b83d8a',
				userId: 'user-1',
				resourceId: 'n8n-chat-production:user-1',
			},
		});
		const threadId = messageQueue.enqueue.mock.lastCall![0].threadId;
		const started = {
			type: 'execution-started' as const,
			executionId: 'exec-99',
			sessionId: threadId,
			inputMessageIds: ['message-1'],
		};
		await vi.waitFor(() => expect(writes.join('')).toContain('message-queued'));
		previewStreams.handleRelay({ queueId: 'queue-1', sequence: 1, event: started });
		previewStreams.handleRelay({ queueId: 'queue-1', sequence: 2, event: null });
		await pending;
		expect(
			writes.filter((line) => line.startsWith('data:')).map((line) => JSON.parse(line.slice(6))),
		).toEqual([{ type: 'message-queued', queueId: 'queue-1', sessionId: threadId }, started]);
	});

	it('keeps the client session ID for a new session so a retry is a duplicate', async () => {
		const { controller, agentsService, agentExecutionService, messageQueue } = makeController();
		agentsService.isN8nChatPublished.mockResolvedValue(true);
		messageQueue.enqueue.mockResolvedValue({ status: 'duplicate' });
		const writes: string[] = [];
		await controller.productionChat(request as never, makeSseResponse(writes), 'agent-1', {
			message: 'hello',
			sessionId: 'thread-1',
			newSession: true,
		} as never);
		expect(agentExecutionService.canUseProductionChatThread).toHaveBeenCalledWith(
			'thread-1',
			'project-1',
			'agent-1',
			'user-1',
			'new',
		);
		expect(messageQueue.enqueue.mock.lastCall?.[0]).toMatchObject({
			threadId: 'thread-1',
			sessionMode: 'new',
		});
		expect(writes).toContain('data: {"type":"done"}\n\n');
	});

	it('rejects a foreign session before saving an attachment', async () => {
		const { controller, agentsService, agentExecutionService, agentChatAttachmentService } =
			makeController();
		agentsService.isN8nChatPublished.mockResolvedValue(true);
		agentExecutionService.canUseProductionChatThread.mockResolvedValue(false);
		const writes: string[] = [];
		await controller.productionChat(request as never, makeSseResponse(writes), 'agent-1', {
			message: 'hello',
			sessionId: 'foreign-thread',
			attachments: [
				{
					fileName: 'note.txt',
					mimeType: 'text/plain',
					data: Buffer.from('hi').toString('base64'),
				},
			],
		} as never);
		expect(agentChatAttachmentService.storeInbound).not.toHaveBeenCalled();
		expect(writes.some((line) => line.includes('Session not found'))).toBe(true);
	});

	it('passes the production checkpoint scope when resuming', async () => {
		const { controller, agentExecutionOrchestratorService } = makeController();
		agentExecutionOrchestratorService.resumeForChat.mockImplementation(async function* (config) {
			config.onExecutionStarted?.('exec-99', 'thread-1', ['message-1']);
			yield { type: 'text-delta', id: 'text-1', delta: 'Done' };
		});
		const writes: string[] = [];
		await controller.productionChatResume(request as never, makeSseResponse(writes), 'agent-1', {
			runId: 'run-1',
			toolCallId: 'call-1',
			resumeData: { approved: true },
		} as never);
		expect(agentExecutionOrchestratorService.resumeForChat).toHaveBeenCalledWith(
			expect.objectContaining({
				usePublishedVersion: true,
				chatSurface: 'n8n-chat',
				expectedMemory: { resourceId: 'n8n-chat-production:user-1' },
			}),
		);
		// The controller no longer stamps the source itself; the orchestrator
		// derives it from the chat surface.
		expect(agentExecutionOrchestratorService.resumeForChat).not.toHaveBeenCalledWith(
			expect.objectContaining({ source: expect.anything() }),
		);
		expect(
			writes.filter((line) => line.startsWith('data:')).map((line) => JSON.parse(line.slice(6))),
		).toContainEqual({
			type: 'execution-started',
			executionId: 'exec-99',
			sessionId: 'thread-1',
			inputMessageIds: ['message-1'],
		});
	});

	it('maps the agent becoming unavailable mid-resume to agent_unavailable', async () => {
		const { controller, agentExecutionOrchestratorService } = makeController();
		// eslint-disable-next-line require-yield
		agentExecutionOrchestratorService.resumeForChat.mockImplementation(async function* () {
			throw new AgentN8nChatUnavailableError();
		});
		const writes: string[] = [];
		await controller.productionChatResume(request as never, makeSseResponse(writes), 'agent-1', {
			runId: 'run-1',
			toolCallId: 'call-1',
			resumeData: { approved: true },
		} as never);

		expect(writes.some((line) => line.includes('agent_unavailable'))).toBe(true);
	});

	it('scopes the pending-message API to n8n Chat items', async () => {
		const { controller, agentsService, messageQueue } = makeController();
		agentsService.isN8nChatPublished.mockResolvedValue(true);
		const params = {
			projectId: 'project-1',
			agentId: 'agent-1',
			threadId: 'thread-1',
			queueId: '1',
		};
		const req = { params, user: { id: 'user-1' } } as never;
		await controller.getProductionQueuedMessages(req);
		await controller.updateProductionQueuedMessage(req, makeSseResponse([]), { message: 'Edited' });
		await controller.removeProductionQueuedMessage(req);
		const scope = { ...params, userId: 'user-1', kind: 'n8n_chat' };
		expect(messageQueue.listPending).toHaveBeenCalledWith(scope);
		expect(messageQueue.updatePending).toHaveBeenCalledWith({ ...scope, message: 'Edited' });
		expect(messageQueue.removePending).toHaveBeenCalledWith(scope);

		agentsService.isN8nChatPublished.mockResolvedValue(false);
		await expect(controller.getProductionQueuedMessages(req)).rejects.toThrow(NotFoundError);
		await expect(
			controller.updateProductionQueuedMessage(req, makeSseResponse([]), { message: 'x' }),
		).rejects.toThrow(NotFoundError);
		await expect(controller.removeProductionQueuedMessage(req)).rejects.toThrow(NotFoundError);
	});

	describe('background tasks', () => {
		const thread = mock<AgentExecutionThread>({
			id: 'thread-1',
			projectId: 'project-1',
			agentId: 'agent-1',
			accessScope: 'user',
			ownerId: 'user-1',
		});
		const req = {
			params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
			user: { id: 'user-1' },
		};

		it('lists the current group for an owned thread', async () => {
			const { controller, agentsService, agentExecutionService, backgroundJobService } =
				makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			agentExecutionService.findThreadById.mockResolvedValue(thread);
			backgroundJobService.listCurrentGroupForThread.mockResolvedValue([
				{
					id: 'job-1',
					kind: 'subagent',
					title: 'Check escalations',
					status: 'running',
					createdAt: new Date('2026-09-09T10:00:00Z'),
				},
			] as never);

			expect(await controller.getProductionBackgroundJobs(req as never)).toEqual({
				pendingTaskIds: [],
				tasks: [
					{
						id: 'job-1',
						kind: 'subagent',
						title: 'Check escalations',
						status: 'running',
						startedAt: '2026-09-09T10:00:00.000Z',
					},
				],
			});
		});

		it('stops background tasks scoped to the production resource', async () => {
			const { controller, agentsService, backgroundJobService } = makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			backgroundJobService.listCurrentGroupForThread.mockResolvedValue([]);

			await expect(controller.stopProductionBackgroundJobs(req as never)).resolves.toEqual({
				pendingTaskIds: [],
				tasks: [],
			});
			expect(backgroundJobService.requestPause).toHaveBeenCalledExactlyOnceWith(
				'agent-1',
				'thread-1',
				'n8n-chat-production:user-1',
			);
		});

		it('rejects stopping when the agent is unpublished or the thread is not owned', async () => {
			const { controller, agentsService, agentExecutionService, backgroundJobService } =
				makeController();

			agentsService.isN8nChatPublished.mockResolvedValueOnce(false);
			await expect(controller.stopProductionBackgroundJobs(req as never)).rejects.toThrow(
				NotFoundError,
			);

			agentsService.isN8nChatPublished.mockResolvedValue(true);
			agentExecutionService.canUseProductionChatThread.mockResolvedValueOnce(false);
			await expect(controller.stopProductionBackgroundJobs(req as never)).rejects.toThrow(
				NotFoundError,
			);

			expect(backgroundJobService.requestPause).not.toHaveBeenCalled();
		});

		it('resumes with the published production memory scope and surface', async () => {
			const { controller, agentsService, agentExecutionOrchestratorService } = makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			agentExecutionOrchestratorService.resumeBackgroundForChat.mockResolvedValue(true);

			await expect(
				controller.resumeProductionBackgroundJob(
					req as never,
					undefined as never,
					{
						runId: 'background-job-job-1',
						toolCallId: 'call-1',
						resumeData: { approved: true },
					} as never,
				),
			).resolves.toEqual({ resumed: true });

			expect(agentExecutionOrchestratorService.resumeBackgroundForChat).toHaveBeenCalledWith(
				expect.objectContaining({
					agentId: 'agent-1',
					projectId: 'project-1',
					runId: 'background-job-job-1',
					toolCallId: 'call-1',
					resumeData: { approved: true },
					usePublishedVersion: true,
					chatSurface: 'n8n-chat',
					integrationType: 'n8n_chat',
					expectedMemory: {
						threadId: 'thread-1',
						resourceId: 'n8n-chat-production:user-1',
					},
				}),
			);
			expect(agentExecutionOrchestratorService.resumeBackgroundForChat).not.toHaveBeenCalledWith(
				expect.objectContaining({ source: expect.anything() }),
			);
		});

		it('rejects when the background approval is no longer available', async () => {
			const { controller, agentsService, agentExecutionOrchestratorService } = makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			agentExecutionOrchestratorService.resumeBackgroundForChat.mockResolvedValue(false);

			await expect(
				controller.resumeProductionBackgroundJob(
					req as never,
					undefined as never,
					{
						runId: 'background-job-job-1',
						toolCallId: 'call-1',
						resumeData: { approved: true },
					} as never,
				),
			).rejects.toThrow(BadRequestError);
		});
	});

	describe('deleteProductionChatThread', () => {
		const req = {
			params: { projectId: 'project-1' },
			user: { id: 'user-1' },
		} as never;

		it("deletes the requesting user's own thread", async () => {
			const { controller, agentsService, agentExecutionService } = makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			agentExecutionService.deleteThread.mockResolvedValue(true);

			const result = await controller.deleteProductionChatThread(
				req,
				undefined as never,
				'agent-1',
				'thread-1',
			);

			expect(agentExecutionService.canUseProductionChatThread).toHaveBeenCalledWith(
				'thread-1',
				'project-1',
				'agent-1',
				'user-1',
				'existing',
			);
			expect(agentExecutionService.deleteThread).toHaveBeenCalledWith(
				'project-1',
				'agent-1',
				'thread-1',
				'user-1',
			);
			expect(result).toEqual({ success: true });
		});

		it('404s when the agent is not published to n8n Chat', async () => {
			const { controller, agentsService } = makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(false);

			await expect(
				controller.deleteProductionChatThread(req, undefined as never, 'agent-1', 'thread-1'),
			).rejects.toThrow(NotFoundError);
		});

		it('404s when the service finds nothing to delete', async () => {
			const { controller, agentsService, agentExecutionService } = makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			agentExecutionService.deleteThread.mockResolvedValue(false);

			await expect(
				controller.deleteProductionChatThread(req, undefined as never, 'agent-1', 'thread-1'),
			).rejects.toThrow(NotFoundError);
		});
	});
});

// Scope was lowered from `agent:read` to `agent:execute` on these three routes
// so a chat-only member (`project:chatUser`, which holds `agent:execute` but
// not `agent:read`) can read their own n8n Chat history. Each route's own
// ownership check (not the scope) is what keeps a chat-user out of someone
// else's thread — these tests prove that check still runs.
describe('AgentChatController n8n Chat read-route ownership', () => {
	const projectId = 'project-1';
	const agentId = 'agent-1';
	const userId = 'user-1';

	describe('getProductionChatMessages', () => {
		it("serves the requesting user's own thread", async () => {
			const { controller, agentsService, agentExecutionOrchestratorService, checkpointStorage } =
				makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			agentExecutionOrchestratorService.getConversationHistory.mockResolvedValue({
				messages: [],
				activeExecutionId: null,
			} as never);
			checkpointStorage.findSuspendedForThread.mockResolvedValue(null);

			const req = { params: { projectId, agentId, threadId: 'thread-1' }, user: { id: userId } };

			await expect(
				controller.getProductionChatMessages(req as never, mock<express.Response>()),
			).resolves.toMatchObject({
				activeExecutionId: null,
			});
		});

		it("404s another user's thread instead of serving it", async () => {
			const { controller, agentsService, agentExecutionService } = makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			agentExecutionService.canUseProductionChatThread.mockResolvedValue(false);

			const req = {
				params: { projectId, agentId, threadId: 'foreign-thread' },
				user: { id: userId },
			};

			await expect(
				controller.getProductionChatMessages(req as never, mock<express.Response>()),
			).rejects.toThrow(NotFoundError);
		});
	});

	describe('getProductionQueuedMessages', () => {
		it("serves the requesting user's own queue", async () => {
			const { controller, agentsService, messageQueue } = makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			messageQueue.listPending.mockResolvedValue({ items: [], steerableExecutionId: null });

			const req = { params: { projectId, agentId, threadId: 'thread-1' }, user: { id: userId } };

			await expect(controller.getProductionQueuedMessages(req as never)).resolves.toEqual({
				items: [],
				steerableExecutionId: null,
			});
		});

		it("propagates the service's rejection of another user's thread instead of swallowing it", async () => {
			const { controller, agentsService, messageQueue } = makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			messageQueue.listPending.mockRejectedValue(new NotFoundError('Session not found'));

			const req = {
				params: { projectId, agentId, threadId: 'foreign-thread' },
				user: { id: userId },
			};

			await expect(controller.getProductionQueuedMessages(req as never)).rejects.toThrow(
				NotFoundError,
			);
		});
	});

	describe('getProductionChatAttachment', () => {
		function makeAttachment(overrides: Record<string, unknown> = {}) {
			return {
				id: 'att-1',
				mimeType: 'text/plain',
				fileName: 'notes.txt',
				fileSizeBytes: 5,
				threadId: 'thread-1',
				source: N8N_CHAT_PRODUCTION_SOURCE,
				resourceId: productionChatMemoryResourceId(userId),
				...overrides,
			};
		}

		it("streams the requesting user's own attachment", async () => {
			const { controller, agentsService, agentChatAttachmentService } = makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			agentChatAttachmentService.getForAgent.mockResolvedValue(makeAttachment() as never);
			agentChatAttachmentService.getStream.mockResolvedValue(Readable.from(['hi']) as never);

			const req = {
				params: { projectId, agentId, attachmentId: 'att-1' },
				user: { id: userId },
			} as never;
			const res = Object.assign(new PassThrough(), { setHeader: vi.fn() }) as never;

			await controller.getProductionChatAttachment(req, res);
			expect(agentChatAttachmentService.getStream).toHaveBeenCalled();
		});

		it("streams an agent output file from the user's own thread", async () => {
			const { controller, agentsService, agentChatAttachmentService, agentExecutionService } =
				makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			agentChatAttachmentService.getForAgent.mockResolvedValue(
				makeAttachment({ source: 'tool', resourceId: null }) as never,
			);
			agentChatAttachmentService.getStream.mockResolvedValue(Readable.from(['hi']) as never);

			const req = {
				params: { projectId, agentId, attachmentId: 'att-1' },
				user: { id: userId },
			} as never;
			const res = Object.assign(new PassThrough(), { setHeader: vi.fn() }) as never;

			await controller.getProductionChatAttachment(req, res);
			expect(agentExecutionService.canUseProductionChatThread).toHaveBeenCalledWith(
				'thread-1',
				projectId,
				agentId,
				userId,
				'existing',
			);
			expect(agentChatAttachmentService.getStream).toHaveBeenCalled();
		});

		it("404s an agent output file from a thread that isn't the user's own", async () => {
			const { controller, agentsService, agentChatAttachmentService, agentExecutionService } =
				makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			agentChatAttachmentService.getForAgent.mockResolvedValue(
				makeAttachment({ source: 'tool', resourceId: null }) as never,
			);
			agentExecutionService.canUseProductionChatThread.mockResolvedValue(false);

			const req = {
				params: { projectId, agentId, attachmentId: 'att-1' },
				user: { id: userId },
			} as never;
			const res = { setHeader: vi.fn() } as never;

			await expect(controller.getProductionChatAttachment(req, res)).rejects.toThrow(NotFoundError);
			expect(agentChatAttachmentService.getStream).not.toHaveBeenCalled();
		});

		it("404s another user's attachment instead of streaming it", async () => {
			const { controller, agentsService, agentChatAttachmentService } = makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			agentChatAttachmentService.getForAgent.mockResolvedValue(
				makeAttachment({ resourceId: productionChatMemoryResourceId('other-user') }) as never,
			);

			const req = {
				params: { projectId, agentId, attachmentId: 'att-1' },
				user: { id: userId },
			} as never;
			const res = { setHeader: vi.fn() } as never;

			await expect(controller.getProductionChatAttachment(req, res)).rejects.toThrow(NotFoundError);
			expect(agentChatAttachmentService.getStream).not.toHaveBeenCalled();
		});

		it("404s when the attachment belongs to the user's thread but that thread isn't theirs anymore", async () => {
			const { controller, agentsService, agentChatAttachmentService, agentExecutionService } =
				makeController();
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			agentChatAttachmentService.getForAgent.mockResolvedValue(makeAttachment() as never);
			agentExecutionService.canUseProductionChatThread.mockResolvedValue(false);

			const req = {
				params: { projectId, agentId, attachmentId: 'att-1' },
				user: { id: userId },
			} as never;
			const res = { setHeader: vi.fn() } as never;

			await expect(controller.getProductionChatAttachment(req, res)).rejects.toThrow(NotFoundError);
			expect(agentChatAttachmentService.getStream).not.toHaveBeenCalled();
		});
	});
});

describe('AgentChatController task cancellation', () => {
	const request = {
		params: { projectId: 'project', agentId: 'agent', threadId: 'thread' },
		user: { id: 'user' },
	};

	it('reads the current plan after the existing thread access check', async () => {
		const { controller, agentsService, plans, agentExecutionService } = makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent' } as never);
		plans.findLatestPlan.mockResolvedValue(null);

		expect(await controller.getPlan(request as never)).toBeNull();
		expect(plans.findLatestPlan).toHaveBeenCalledWith('thread', {});
		expect(agentExecutionService.canUseDraftThread).toHaveBeenCalledWith(
			'thread',
			'project',
			'agent',
			'user',
			{ previewChat: true, sessionMode: 'existing' },
		);

		agentExecutionService.canUseDraftThread.mockResolvedValue(false);
		plans.findLatestPlan.mockClear();

		await expect(controller.getPlan(request as never)).rejects.toThrow('Session not found');
		expect(plans.findLatestPlan).not.toHaveBeenCalled();
	});

	it.each(['getPlan', 'getProductionPlan'] as const)(
		'%s reads the plan when task features are off',
		async (method) => {
			const { controller, agentsConfig, agentsService, agentExecutionService, plans } =
				makeController();
			agentsConfig.backgroundTasksEnabled = false;
			agentsConfig.planToolsEnabled = false;
			agentsService.findById.mockResolvedValue({ id: 'agent' } as never);
			agentsService.isN8nChatPublished.mockResolvedValue(true);
			agentExecutionService.canUseProductionChatThread.mockResolvedValue(true);
			plans.findLatestPlan.mockResolvedValue(null);

			expect(await controller[method](request as never)).toBeNull();
			expect(plans.findLatestPlan).toHaveBeenCalledWith('thread', {});
		},
	);

	it('checks published chat and thread access before reading its plan', async () => {
		const { controller, agentsService, plans, agentExecutionService } = makeController();
		agentsService.isN8nChatPublished.mockResolvedValue(true);
		agentExecutionService.canUseProductionChatThread.mockResolvedValue(true);
		plans.findLatestPlan.mockResolvedValue(null);

		expect(await controller.getProductionPlan(request as never)).toBeNull();
		expect(plans.findLatestPlan).toHaveBeenCalledWith('thread', {});

		plans.findLatestPlan.mockClear();
		agentExecutionService.canUseProductionChatThread.mockResolvedValue(false);

		await expect(controller.getProductionPlan(request as never)).rejects.toThrow(
			'Session not found',
		);
		expect(plans.findLatestPlan).not.toHaveBeenCalled();
	});

	it('stops the displayed plan without an automatic wake', async () => {
		const { controller, agentsService, taskCancellation } = makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent' } as never);
		const payload = { planId: 'plan' };
		await controller.cancelTasks(request as never, makeSseResponse([]), payload);

		expect(taskCancellation.request).toHaveBeenCalledWith('thread', 'plan');
	});

	it('rejects cancellation and state reads for a session the user cannot access', async () => {
		const { controller, agentsService, agentExecutionService, taskCancellation } = makeController();
		agentsService.findById.mockResolvedValue({ id: 'agent' } as never);
		agentExecutionService.canUseDraftThread.mockResolvedValue(false);

		await expect(
			controller.cancelTasks(request as never, makeSseResponse([]), {
				planId: null,
			}),
		).rejects.toThrow('Session not found');
		await expect(
			controller.streamTaskCancellation(request as never, makeSseResponse([]), { planId: null }),
		).rejects.toThrow('Session not found');
		await expect(controller.getTaskCancellation(request as never)).rejects.toThrow(
			'Session not found',
		);
		expect(taskCancellation.request).not.toHaveBeenCalled();
		expect(taskCancellation.state).not.toHaveBeenCalled();
	});

	it('stops the displayed plan of an n8n Chat conversation on the n8n Chat surface', async () => {
		const { controller, agentsService, agentExecutionService, taskCancellation } = makeController();
		agentsService.isN8nChatPublished.mockResolvedValue(true);
		agentExecutionService.canUseProductionChatThread.mockResolvedValue(true);

		await controller.cancelProductionTasks(request as never, makeSseResponse([]), {
			planId: 'plan',
		});
		await controller.streamProductionTaskCancellation(request as never, makeSseResponse([]), {
			planId: 'plan',
		});
		await controller.getProductionTaskCancellation(request as never);

		expect(taskCancellation.request).toHaveBeenCalledWith('thread', 'plan', undefined, 'n8n-chat');
		expect(taskCancellation.request).toHaveBeenCalledWith(
			'thread',
			'plan',
			expect.any(Function),
			'n8n-chat',
		);
		expect(taskCancellation.state).toHaveBeenCalledWith('thread');
	});

	it('rejects n8n Chat cancellation for a session the user cannot access', async () => {
		const { controller, agentsService, agentExecutionService, taskCancellation } = makeController();
		agentsService.isN8nChatPublished.mockResolvedValue(true);
		agentExecutionService.canUseProductionChatThread.mockResolvedValue(false);

		await expect(
			controller.cancelProductionTasks(request as never, makeSseResponse([]), { planId: null }),
		).rejects.toThrow('Session not found');
		await expect(
			controller.streamProductionTaskCancellation(request as never, makeSseResponse([]), {
				planId: null,
			}),
		).rejects.toThrow('Session not found');
		await expect(controller.getProductionTaskCancellation(request as never)).rejects.toThrow(
			'Session not found',
		);
		expect(taskCancellation.request).not.toHaveBeenCalled();
		expect(taskCancellation.state).not.toHaveBeenCalled();
	});

	it('tracks foreground and background-task stop telemetry on stop requests', async () => {
		const {
			controller,
			chatExecutionService,
			backgroundJobService,
			agentsService,
			checkpointStorage,
			agentExecutionOrchestratorService,
			goalBasedTelemetry,
		} = makeController();
		chatExecutionService.requestCancel.mockResolvedValueOnce(true);
		agentsService.findById.mockResolvedValue({ id: 'agent-1' } as never);
		backgroundJobService.listCurrentGroupForThread.mockResolvedValue([]);

		const req = {
			params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
			user: { id: 'user-1' },
		};

		await controller.cancelChatExecution(
			req as never,
			makeSseResponse([]),
			'agent-1',
			'thread-1',
			'exec-1',
		);

		expect(goalBasedTelemetry.trackUserStoppedRun).toHaveBeenCalledWith({
			agentId: 'agent-1',
			threadId: 'thread-1',
			userId: 'user-1',
			surface: 'preview',
			stopKind: 'foreground',
		});

		goalBasedTelemetry.trackUserStoppedRun.mockClear();

		await controller.stopBackgroundJobs(req as never);

		expect(goalBasedTelemetry.trackUserStoppedRun).toHaveBeenCalledWith({
			agentId: 'agent-1',
			threadId: 'thread-1',
			userId: 'user-1',
			surface: 'preview',
			stopKind: 'stop_background_tasks',
		});

		goalBasedTelemetry.isEnabled.mockReturnValue(false);
		agentExecutionOrchestratorService.cancelChatRun.mockResolvedValueOnce(true);
		await controller.cancelChatRun(req as never, makeSseResponse([]), 'agent-1', 'run-1');
		expect(checkpointStorage.getStatus).not.toHaveBeenCalled();
	});
});
