import type { EventService } from '@n8n/backend-services';
import type { AgentKnowledgeUsageTracker } from '../agent-knowledge-usage-tracker';
import type { AgentMessageSteeringService } from '../agent-message-steering.service';
import {
	EPISODIC_SCOPE_METADATA_KEY,
	createAbortError,
	encodeEpisodicScopeMetadata,
} from '@n8n/agents';
import type {
	Agent as RuntimeAgent,
	CredentialProvider,
	ExecutionOptions,
	JSONValue,
	ResumeOptions,
	RunOptions,
	SerializableAgentState,
	StreamChunk,
	ToolApprovalContext,
} from '@n8n/agents';
import {
	N8N_CHAT_INTEGRATION_TYPE,
	type AgentBackgroundJobSignal,
	type AgentJsonConfig,
	type AgentToolGuardrailConfig,
	type BudgetGuardrailConfig,
} from '@n8n/api-types';
import type { LanguageModel } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { mockLogger } from '@n8n/backend-test-utils';
import { LockService, type Logger } from '@n8n/backend-common';
import type { AiConfig } from '@n8n/config';
import type { AgentExecutionStatisticsRepository, UserRepository, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { OperationalError, UserError } from '@n8n/errors';
import { testCluster } from './test-utils/cluster';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { AgentExecutionThreadRepository } from '@/modules/agents/repositories/agent-execution-thread.repository';
import type { AgentUsageTelemetryService } from '../agent-usage-telemetry.service';
import type { AgentsSettingsService } from '../agents-settings.service';

import type { ExternalHooks } from '@/external-hooks';
import type { Publisher, TelemetryProxy } from '@n8n/backend-services';
import { CredentialsService } from '@/credentials/credentials.service';

import type { AgentBackgroundJobRepository } from '../repositories/agent-background-job.repository';
import type { AgentBackgroundJobService } from '../background/agent-background-job.service';
import { AgentExecutionOrchestratorService } from '../agent-execution-orchestrator.service';
import { readReviewRequester } from '../approval/review-requester';
import {
	AgentChatExecutionService,
	AgentTurnAlreadyRunningError,
} from '../agent-chat-execution.service';
import type {
	AgentExecutionRepository,
	RunningAgentExecution,
} from '../repositories/agent-execution.repository';
import type { AgentExecutionUpdateBroadcaster } from '../agent-execution-update-broadcaster';
import type { AgentExecutionLiveness } from '../agent-execution-liveness';
import type { AgentExecutionService } from '../agent-execution.service';
import type { AgentMessageQueueService } from '../agent-message-queue.service';
import type { AgentRunTracingService } from '../agent-run-tracing.service';
import type { AgentRuntimeLoaderService } from '../agent-runtime-loader.service';
import { AgentExecutionRecordingError } from '../agent-execution-recording.error';
import { AgentTestRunService } from '../agent-test-run.service';
import { AgentTurnExecutionService } from '../agent-turn-execution.service';
import { SESSION_STOPPED_REASON } from '../agent-session-stop-reason';
import type { AgentExecutionStreamChunk } from '../types/agent-steering';
import type { AgentToolApprovalService } from '../agent-tool-approval.service';
import type { AgentValidationService } from '../agent-validation.service';
import { AgentBudgetAlertService } from '../agent-budget-alert.service';
import { AgentSpendLedger } from '../budget-guardrail';
import type { ProjectAgent } from '../entities/agent.entity';
import type { AgentBackgroundJob } from '../entities/agent-background-job.entity';
import type { AgentExecutionThread } from '../entities/agent-execution-thread.entity';
import type { AgentRepository } from '../repositories/agent.repository';
import { BACKGROUND_PAUSE_USER_TURN_KEY } from '../background/sub-agent-background-state';
import {
	encodeAgentSandboxHostMetadata,
	hashAgentSandboxPrincipal,
} from '../agent-sandbox-principal';
import { N8N_CHAT_PRODUCTION_SOURCE, PUBLIC_API_SOURCE } from '../utils/agent-thread-access';
import type { AgentSandboxRuntimeService } from '../agent-sandbox-runtime.service';
import { AgentWakeService } from '../background/agent-wake.service';
import { SubAgentBackgroundRunner } from '../background/sub-agent-background-runner';
import type { AgentChatBridge } from '../integrations/agent-chat-bridge';
import { ChatIntegrationService } from '../integrations/chat-integration.service';
import { IntegrationMessageContextService } from '../integrations/integration-message-context.service';
import type { IntegrationMessageContext } from '../integrations/integration-tool-types';
import type { N8NCheckpointStorage } from '../integrations/n8n-checkpoint-storage';
import type { AgentThreadRepository } from '../repositories/agent-thread.repository';
import type { AgentResourceRepository } from '../repositories/agent-resource.repository';
import {
	encodeIntegrationMessageContext,
	readIntegrationMessageContext,
} from '../integrations/integration-message-context';
import type { ToolRegistry } from '../tool-registry';
import { ToolGuardrailApprovalService } from '../guardrail-approval';
import { AgentN8nChatUnavailableError } from '../agent-n8n-chat-unavailable.error';
import { createAgentSkillRefsService } from './test-utils/stored-agent-config';
import { SystemAgentRegistry } from '../system-agents/system-agent-registry';
import type { AgentSandboxFilesService } from '../agent-sandbox-files.service';
import type { SimulationSessionService } from '../simulation/simulation-session.service';
import type { SimulationSession } from '../simulation/simulation-session';

// Draft runs check `agent:read`; these tests run as a user who holds it.
vi.mock('@/permissions.ee/check-access', () => ({
	userHasScopes: vi.fn(async () => true),
}));

const aiConfigMock = mock<AiConfig>({
	modelStreamIdleTimeoutMs: 90_000,
	modelStreamFirstOutputTimeoutMs: 180_000,
});

const backgroundJobSignal: AgentBackgroundJobSignal = {
	tasks: [{ id: 'job-1', title: 'Research', kind: 'subagent', status: 'completed' }],
};

const agentId = 'agent-1';
const projectId = 'project-1';
const userId = 'user-1';
const user = mock<User>({ id: userId });
const userPrincipalHash = hashAgentSandboxPrincipal({ type: 'n8n-user', userId });
const integrationPrincipalHash = hashAgentSandboxPrincipal({
	type: 'integration-thread',
	connectionId: 'credential-1',
	platform: 'slack',
	platformThreadId: 'thread-1',
});
const taskPrincipalHash = hashAgentSandboxPrincipal({ type: 'scheduled-task', taskId: 'task-1' });

const selectedContext: IntegrationMessageContext = {
	integrationConnectionId: 'slack:credential-1',
	platform: 'slack',
	target: { type: 'thread', threadId: 'slack:channel:1' },
	interactingUserId: 'selected-user',
	messageId: 'selected-message',
	updatedAt: '2026-09-18T10:00:00.000Z',
};

const schema: AgentJsonConfig = {
	name: 'Support Agent',
	model: 'anthropic/claude-sonnet-5-5',
	instructions: 'Help users',
};

const telemetryContext = {
	runType: 'test' as const,
	configuration: {
		model: schema.model,
		channels: [],
		tool_types: [],
		tool_count: 0,
		num_skills: 0,
		memory_type: 'none' as const,
	},
};

function makeReadableStream(chunks: StreamChunk[]): ReadableStream<StreamChunk> {
	return new ReadableStream<StreamChunk>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(chunk);
			controller.close();
		},
	});
}

function makeFailingStream(error: Error): ReadableStream<StreamChunk> {
	const chunks: StreamChunk[] = [
		{ type: 'text-start', id: 'text-1' },
		{ type: 'text-delta', id: 'text-1', delta: 'partial answer' },
	];
	let index = 0;

	return new ReadableStream<StreamChunk>({
		pull(controller) {
			const chunk = chunks[index++];
			if (chunk) {
				controller.enqueue(chunk);
				return;
			}

			controller.error(error);
		},
	});
}

/** A minimal mock model for guardrail-model wiring tests. */
function mockLanguageModel(): LanguageModel {
	return new MockLanguageModelV3({
		provider: 'mock',
		modelId: 'guardrail-test',
		doGenerate: {
			content: [{ type: 'text', text: '{"confidenceScore":0,"flagged":false}' }],
			finishReason: { unified: 'stop', raw: 'stop' },
			usage: {
				inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
				outputTokens: { total: 1, text: 1, reasoning: 0 },
			},
			warnings: [],
		},
	});
}

function makeRuntime(
	chunks: StreamChunk[] = [{ type: 'finish', finishReason: 'stop' }],
	mcpServerAttributions = new Map<string, string>(),
	budget?: BudgetGuardrailConfig,
) {
	const toolRegistry: ToolRegistry = new Map();
	return {
		mcpServerAttributions,
		budget,
		agent: {
			name: 'Runtime Agent',
			snapshot: { model: { provider: 'anthropic', name: 'claude-sonnet-5-5' } },
			stream: vi
				.fn()
				.mockResolvedValue({ runId: 'runtime-run-1', stream: makeReadableStream(chunks) }),
			resume: vi.fn().mockImplementation(async (_method, _data, options: ResumeOptions) => {
				await options.onResumeClaimed?.();
				return { runId: 'runtime-run-1', stream: makeReadableStream(chunks) };
			}),
			structuredOutput: vi.fn(),
			close: vi.fn(),
		} as unknown as RuntimeAgent & {
			stream: Mock;
			resume: Mock;
			structuredOutput: Mock;
		},
		toolRegistry,
		projectId,
		agentId,
		telemetryConfiguration: telemetryContext.configuration,
	};
}

function makeService(sandboxEnabled = false) {
	const settingsService = mock<AgentsSettingsService>();
	const checkpointStorage = mock<N8NCheckpointStorage>();
	const toolApprovalService = mock<AgentToolApprovalService>();
	const executionService = mock<AgentExecutionService>();
	executionService.getAbortSignal.mockReturnValue(new AbortController().signal);
	const executionRepository = mock<AgentExecutionRepository>();
	const backgroundJobs = mock<AgentBackgroundJobService>();
	const backgroundJobRepository = mock<AgentBackgroundJobRepository>();
	const chatExecutionService = new AgentChatExecutionService(
		Container.get(LockService),
		executionRepository,
		executionService,
		checkpointStorage,
		mock<Publisher>(),
		testCluster(),
		mock<AgentExecutionUpdateBroadcaster>(),
		mock<AgentMessageSteeringService>(),
		backgroundJobs,
		new SystemAgentRegistry(),
		mock<AgentExecutionLiveness>(),
	);
	const telemetry = mock<AgentUsageTelemetryService>();
	const knowledgeUsageTracker = mock<AgentKnowledgeUsageTracker>();
	const runtimeLoader = mock<AgentRuntimeLoaderService>();
	runtimeLoader.closeRuntime.mockResolvedValue(undefined);
	const contextService = new IntegrationMessageContextService(
		mock<AgentThreadRepository>(),
		mock<AgentResourceRepository>(),
		mockLogger(),
	);
	const integrationMessageContextService = Object.assign(contextService, {
		getLatest: vi.spyOn(contextService, 'getLatest'),
		setLatest: vi.spyOn(contextService, 'setLatest').mockResolvedValue(undefined),
		getEpisodicScope: vi.spyOn(contextService, 'getEpisodicScope').mockResolvedValue(undefined),
		setEpisodicScope: vi.spyOn(contextService, 'setEpisodicScope').mockResolvedValue(undefined),
	});
	const agentRunTracingService = mock<AgentRunTracingService>();
	const externalHooks = mock<ExternalHooks>();
	const agentExecutionStatisticsRepository = mock<AgentExecutionStatisticsRepository>();
	const agentSandboxRuntimeService = mock<AgentSandboxRuntimeService>({
		isEnabled: () => sandboxEnabled,
	});
	const agentRepository = mock<AgentRepository>();
	const chatIntegrationService = mock<ChatIntegrationService>();
	const bridge = mock<AgentChatBridge>();
	Container.set(ChatIntegrationService, chatIntegrationService);
	chatIntegrationService.getBridge.mockReturnValue(bridge);
	// Like the real service on a main: the reply uses the live bridge.
	chatIntegrationService.leaseReplyBridge.mockImplementation(
		async (id, _projectId, integrationType, credentialId) => {
			const live = chatIntegrationService.getBridge(id, integrationType, credentialId);
			return live ? { bridge: live, release: () => {} } : undefined;
		},
	);
	integrationMessageContextService.getLatest.mockResolvedValue({
		integrationConnectionId: 'slack:credential-1',
		platform: 'slack',
		target: { type: 'thread', threadId: 'slack:other-channel:2' },
		replyTarget: { type: 'thread', threadId: 'slack:channel-1:1' },
		updatedAt: new Date().toISOString(),
	});
	const wakeService = mock<AgentWakeService>();
	Container.set(AgentWakeService, wakeService);

	// The budget guardrail resolves its ledger from the container. Stub it with
	// an empty ledger: reads stay under every cap, and `add` reports each entry's
	// cost as the new total so alert-crossing tests can pick a crossing amount.
	const spendLedger = mock<AgentSpendLedger>();
	spendLedger.read.mockResolvedValue(0);
	spendLedger.add.mockImplementation(async (_callId, entries) =>
		entries.map((entry) => ({ key: entry.key, totalUsd: entry.usd, previousUsd: 0 })),
	);
	Container.set(AgentSpendLedger, spendLedger);
	Container.set(AgentBudgetAlertService, mock<AgentBudgetAlertService>());

	executionService.canUseDraftThread.mockResolvedValue(true);
	executionService.classifyExistingDraftThread.mockResolvedValue({
		usable: true,
		previewChat: true,
	});
	executionService.findThreadById.mockResolvedValue({
		id: 'thread-1',
		projectId,
		agentId,
		accessScope: 'project',
		ownerId: null,
	} as never);
	executionService.startExecutionRecording.mockImplementation(async (_params, startedAt) => ({
		executionId: 'execution-1',
		startedAt,
		inputMessageIds: ['message-1'],
	}));
	executionService.finalizeExecution.mockResolvedValue('execution-1');
	agentRunTracingService.build.mockResolvedValue(undefined);
	const cancellations = mock<AgentExecutionThreadRepository>();

	const logger = mock<Logger>({ scoped: vi.fn().mockReturnValue(mock<Logger>()) });
	const userRepository = mock<UserRepository>();
	const service = new AgentExecutionOrchestratorService(
		logger,
		checkpointStorage,
		executionService,
		new AgentTurnExecutionService(
			mockLogger(),
			executionService,
			chatExecutionService,
			mock<AgentMessageQueueService>(),
			mock<AgentMessageSteeringService>(),
			toolApprovalService,
			knowledgeUsageTracker,
			mock<AgentSandboxFilesService>(),
			mock<EventService>(),
		),
		telemetry,
		runtimeLoader,
		integrationMessageContextService,
		agentRunTracingService,
		externalHooks,
		agentSandboxRuntimeService,
		agentRepository,
		aiConfigMock,
		chatExecutionService,
		backgroundJobRepository,
		backgroundJobs,
		settingsService,
		createAgentSkillRefsService(),
		userRepository,
		agentExecutionStatisticsRepository,
		testCluster(),
	);

	return {
		service,
		agentExecutionStatisticsRepository,
		logger,
		userRepository,
		cancellations,
		settingsService,
		backgroundJobRepository,
		backgroundJobs,
		chatExecutionService,
		executionRepository,
		checkpointStorage,
		executionService,
		toolApprovalService,
		telemetry,
		knowledgeUsageTracker,
		runtimeLoader,
		integrationMessageContextService,
		agentRunTracingService,
		externalHooks,
		agentSandboxRuntimeService,
		agentRepository,
		wakeService,
		chatIntegrationService,
		bridge,
	};
}

async function collect(generator: AsyncGenerator<AgentExecutionStreamChunk>) {
	const chunks: AgentExecutionStreamChunk[] = [];
	for await (const chunk of generator) chunks.push(chunk);
	return chunks;
}

describe('background approvals', () => {
	afterEach(() => Container.reset());

	it('delivers a published approval through its stored connection and reply thread', async () => {
		const { service, chatIntegrationService, bridge } = makeService();
		const approval: NonNullable<
			Awaited<ReturnType<AgentBackgroundJobService['getOpenSuspension']>>
		> = {
			...mock<NonNullable<Awaited<ReturnType<AgentBackgroundJobService['getOpenSuspension']>>>>(),
			runId: 'child-run-1',
			token: 'gate-1',
			metadata: {
				jobId: 'job-1',
				taskPath: '/root/research_0',
				resumeContext: { agentId: 'child-1' },
				sharedWorkspace: false,
				messageContext: {
					...selectedContext,
					integrationConnectionId: 'slack:approval-credential',
					replyTarget: { type: 'thread', threadId: 'slack:approval-reply:1' },
				},
			},
			pending: {
				suspended: true,
				runId: 'child-run-1',
				toolCallId: 'child-tool-1',
				toolName: 'check_ledger',
				input: { id: 'entry-1' },
				suspendPayload: { type: 'approval', toolName: 'check_ledger', args: { id: 'entry-1' } },
				resumeSchema: { type: 'object', properties: { approved: { type: 'boolean' } } },
			},
		};

		await service.deliverBackgroundApproval(
			{
				agentId,
				projectId,
				memory: { threadId: 'thread-1', resourceId: 'integration:slack:user-1' },
				identity: {
					type: 'published',
					integrationType: 'slack',
					principalHash: integrationPrincipalHash,
				},
			},
			'Research',
			approval,
		);

		expect(chatIntegrationService.getBridge).toHaveBeenCalledWith(
			agentId,
			'slack',
			'approval-credential',
		);
		expect(bridge.deliverBackgroundApproval).toHaveBeenCalledExactlyOnceWith(
			'slack:approval-reply:1',
			{
				jobId: 'job-1',
				title: 'Research',
				token: 'gate-1',
				toolCall: {
					type: 'tool-call-suspended',
					runId: 'child-run-1',
					toolCallId: 'child-tool-1',
					toolName: 'check_ledger',
					input: { id: 'entry-1' },
					suspendPayload: { type: 'approval', toolName: 'check_ledger', args: { id: 'entry-1' } },
					resumeSchema: { type: 'object', properties: { approved: { type: 'boolean' } } },
				},
			},
		);
	});

	it('delivers a production n8n Chat approval without a bridge when the thread is still usable', async () => {
		const { service, agentRepository, executionService, chatIntegrationService } = makeService();
		agentRepository.isN8nChatPublished.mockResolvedValue(true);
		executionService.canUseProductionChatThread.mockResolvedValue(true);

		// The production branch returns on the access check alone; it never reads the approval.
		await service.deliverBackgroundApproval(
			{
				agentId,
				projectId,
				memory: { threadId: 'thread-1', resourceId: `n8n-chat-production:${userId}` },
				identity: {
					type: 'published',
					integrationType: N8N_CHAT_INTEGRATION_TYPE,
					principalHash: userPrincipalHash,
				},
			},
			'Research',
			mock<NonNullable<Awaited<ReturnType<AgentBackgroundJobService['getOpenSuspension']>>>>(),
		);

		expect(executionService.canUseProductionChatThread).toHaveBeenCalledWith(
			'thread-1',
			projectId,
			agentId,
			userId,
			'existing',
		);
		expect(chatIntegrationService.getBridge).not.toHaveBeenCalled();
	});

	it('rejects a production n8n Chat approval delivery when the agent is no longer published', async () => {
		const { service, agentRepository, chatIntegrationService } = makeService();
		agentRepository.isN8nChatPublished.mockResolvedValue(false);

		await expect(
			service.deliverBackgroundApproval(
				{
					agentId,
					projectId,
					memory: { threadId: 'thread-1', resourceId: `n8n-chat-production:${userId}` },
					identity: {
						type: 'published',
						integrationType: N8N_CHAT_INTEGRATION_TYPE,
						principalHash: userPrincipalHash,
					},
				},
				'Research',
				mock<NonNullable<Awaited<ReturnType<AgentBackgroundJobService['getOpenSuspension']>>>>(),
			),
		).rejects.toBeInstanceOf(UserError);
		expect(chatIntegrationService.getBridge).not.toHaveBeenCalled();
	});

	it.each([
		{ expectedMemory: { threadId: 'other-thread' } },
		{ expectedMemory: { resourceId: 'draft-chat:other-user' } },
		{ agentId: 'other-agent' },
		{ projectId: 'other-project' },
		{ toolCallId: 'old-gate' },
		{ user: mock<User>({ id: 'other-user' }) },
		{ usePublishedVersion: true, messageContext: structuredClone(selectedContext) },
	])('rejects a background approval from another Preview scope: %j', async (other) => {
		const { service, backgroundJobRepository, backgroundJobs, runtimeLoader } = makeService(false);
		backgroundJobRepository.findById.mockResolvedValue(
			mock<AgentBackgroundJob>({
				id: 'job-1',
				parentAgentId: agentId,
				parentThreadId: 'thread-1',
				parentResourceId: 'draft-chat:user-1',
				parentPrincipalHash: userPrincipalHash,
				status: 'suspended',
			}),
		);
		backgroundJobs.getOpenSuspension.mockResolvedValue(
			mock<NonNullable<Awaited<ReturnType<AgentBackgroundJobService['getOpenSuspension']>>>>({
				kind: 'approval',
				token: 'gate-1',
				scope: { projectId, principalHash: userPrincipalHash },
			}),
		);
		await expect(
			collect(
				service.resumeForChat({
					agentId,
					projectId,
					runId: 'background-job-job-1',
					toolCallId: 'gate-1',
					resumeData: { approved: true },
					usePublishedVersion: false,
					user,
					...other,
				}),
			),
		).rejects.toBeInstanceOf(UserError);
		expect(backgroundJobs.resume).not.toHaveBeenCalled();
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it("refuses a user action from a project agent's chat", async () => {
		const { service, backgroundJobRepository, backgroundJobs, runtimeLoader } = makeService(false);
		backgroundJobRepository.findById.mockResolvedValue(
			mock<AgentBackgroundJob>({
				id: 'job-1',
				parentAgentId: agentId,
				parentThreadId: 'thread-1',
				parentResourceId: 'draft-chat:user-1',
				parentPrincipalHash: userPrincipalHash,
				status: 'suspended',
			}),
		);
		backgroundJobs.getOpenSuspension.mockResolvedValue(
			mock<NonNullable<Awaited<ReturnType<AgentBackgroundJobService['getOpenSuspension']>>>>({
				kind: 'userAction',
				token: 'gate-1',
				scope: { projectId, principalHash: userPrincipalHash },
			}),
		);
		await expect(
			collect(
				service.resumeForChat({
					agentId,
					projectId,
					runId: 'background-job-job-1',
					toolCallId: 'gate-1',
					resumeData: { returned: true },
					usePublishedVersion: false,
					user,
				}),
			),
		).rejects.toThrow('This background approval is no longer available');
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it.each([
		{ ...selectedContext, platform: 'telegram' },
		{ ...selectedContext, integrationConnectionId: 'slack:other-credential' },
		{ ...selectedContext, target: { type: 'thread' as const, threadId: 'slack:other-channel:1' } },
		null,
	])('rejects a background approval from another channel: %j', async (messageContext) => {
		const { service, backgroundJobRepository, backgroundJobs } = makeService(false);
		backgroundJobRepository.findById.mockResolvedValue(
			mock<AgentBackgroundJob>({
				id: 'job-1',
				parentAgentId: agentId,
				parentThreadId: 'thread-1',
				parentResourceId: 'slack:user-1',
				parentPrincipalHash: integrationPrincipalHash,
				status: 'suspended',
			}),
		);
		backgroundJobs.getOpenSuspension.mockResolvedValue({
			...mock<NonNullable<Awaited<ReturnType<AgentBackgroundJobService['getOpenSuspension']>>>>(),
			kind: 'approval',
			token: 'gate-1',
			scope: { projectId, principalHash: integrationPrincipalHash },
			metadata: {
				jobId: 'job-1',
				taskPath: '/root/research_0',
				resumeContext: { agentId: 'child-1' },
				sharedWorkspace: false,
				messageContext: structuredClone(selectedContext),
			},
		});
		await expect(
			collect(
				service.resumeForChat({
					agentId,
					projectId,
					runId: 'background-job-job-1',
					toolCallId: 'gate-1',
					resumeData: { approved: true },
					messageContext,
				}),
			),
		).rejects.toThrow('does not belong to this chat');
		expect(backgroundJobs.resume).not.toHaveBeenCalled();
	});

	it.each([false, true])('resumes only the waiting child with published=%s', async (published) => {
		const { service, agentRepository, backgroundJobRepository, backgroundJobs, runtimeLoader } =
			makeService(true);
		const runner = mock<SubAgentBackgroundRunner>();
		Container.set(SubAgentBackgroundRunner, runner);
		Container.set(CredentialsService, mock<CredentialsService>());
		if (published) {
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				mock<ProjectAgent>({
					activeVersion: mock<NonNullable<ProjectAgent['activeVersion']>>({
						publishedById: 'publisher-1',
					}),
				}),
			);
		}
		const principalHash = published ? integrationPrincipalHash : userPrincipalHash;
		const job = mock<AgentBackgroundJob>({
			id: 'job-1',
			parentAgentId: agentId,
			parentThreadId: 'thread-1',
			subAgentId: 'child-1',
			childThreadId: 'child-thread-1',
			parentResourceId: published ? 'slack:user-1' : 'draft-chat:user-1',
			parentPrincipalHash: principalHash,
			status: 'suspended',
		});
		backgroundJobRepository.findById.mockResolvedValue(job);
		const messageContext: IntegrationMessageContext = {
			...selectedContext,
			replyTarget: { type: 'thread', threadId: 'slack:reply-thread:1' },
		};
		backgroundJobs.getOpenSuspension.mockResolvedValue({
			...mock<NonNullable<Awaited<ReturnType<AgentBackgroundJobService['getOpenSuspension']>>>>(),
			kind: 'approval',
			token: 'gate-1',
			scope: { projectId, principalHash },
			metadata: {
				jobId: job.id,
				taskPath: '/root/research_0',
				resumeContext: { agentId: 'child-1' },
				sharedWorkspace: false,
				messageContext,
			},
		});
		const response = { approved: true };
		expect(
			await collect(
				service.resumeForChat({
					agentId,
					projectId,
					user,
					runId: 'background-job-job-1',
					toolCallId: 'gate-1',
					resumeData: response,
					usePublishedVersion: published,
					messageContext: {
						...selectedContext,
						target: { type: 'thread', threadId: 'slack:reply-thread:1' },
					},
				}),
			),
		).toEqual([]);
		expect(runner.resume).toHaveBeenCalledExactlyOnceWith(
			job,
			{ token: 'gate-1', resumeData: response },
			expect.objectContaining({
				projectId,
				parentAgentId: agentId,
				runType: published ? 'production' : 'test',
				workflowToolExecutionMode: published ? 'integrated' : 'manual',
				...(published ? { publishedById: 'publisher-1' } : {}),
			}),
		);
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it('resumes a production n8n Chat approval without a messageContext match or a scoped user', async () => {
		const { service, agentRepository, executionService, backgroundJobRepository, backgroundJobs } =
			makeService(true);
		const runner = mock<SubAgentBackgroundRunner>();
		Container.set(SubAgentBackgroundRunner, runner);
		Container.set(CredentialsService, mock<CredentialsService>());
		agentRepository.isN8nChatPublished.mockResolvedValue(true);
		executionService.canUseProductionChatThread.mockResolvedValue(true);
		const job = mock<AgentBackgroundJob>({
			id: 'job-1',
			parentAgentId: agentId,
			parentThreadId: 'thread-1',
			subAgentId: 'child-1',
			childThreadId: 'child-thread-1',
			parentResourceId: `n8n-chat-production:${userId}`,
			parentPrincipalHash: userPrincipalHash,
			status: 'suspended',
		});
		backgroundJobRepository.findById.mockResolvedValue(job);
		backgroundJobs.getOpenSuspension.mockResolvedValue({
			...mock<NonNullable<Awaited<ReturnType<AgentBackgroundJobService['getOpenSuspension']>>>>(),
			kind: 'approval',
			token: 'gate-1',
			scope: { projectId, principalHash: userPrincipalHash },
			metadata: {
				jobId: job.id,
				taskPath: '/root/research_0',
				resumeContext: { agentId: 'child-1' },
				sharedWorkspace: false,
				// No reply context: n8n Chat has no platform-injected message to match.
				messageContext: null,
			},
		});
		const response = { approved: true };

		expect(
			await collect(
				service.resumeForChat({
					agentId,
					projectId,
					user,
					runId: 'background-job-job-1',
					toolCallId: 'gate-1',
					resumeData: response,
					usePublishedVersion: true,
					source: 'n8n_chat_production',
					chatSurface: 'n8n-chat',
				}),
			),
		).toEqual([]);
		expect(runner.resume).toHaveBeenCalledExactlyOnceWith(
			job,
			{ token: 'gate-1', resumeData: response },
			expect.objectContaining({
				projectId,
				parentAgentId: agentId,
				runType: 'production',
				workflowToolExecutionMode: 'integrated',
				user: undefined,
			}),
		);
	});

	it('resumes a preview approval with the user-scoped credential and no messageContext match', async () => {
		const { service, executionService, backgroundJobRepository, backgroundJobs } =
			makeService(true);
		const runner = mock<SubAgentBackgroundRunner>();
		Container.set(SubAgentBackgroundRunner, runner);
		Container.set(CredentialsService, mock<CredentialsService>());
		executionService.canUseDraftThread.mockResolvedValue(true);
		const job = mock<AgentBackgroundJob>({
			id: 'job-1',
			parentAgentId: agentId,
			parentThreadId: 'thread-1',
			subAgentId: 'child-1',
			childThreadId: 'child-thread-1',
			parentResourceId: `draft-chat:${userId}`,
			parentPrincipalHash: userPrincipalHash,
			status: 'suspended',
		});
		backgroundJobRepository.findById.mockResolvedValue(job);
		backgroundJobs.getOpenSuspension.mockResolvedValue({
			...mock<NonNullable<Awaited<ReturnType<AgentBackgroundJobService['getOpenSuspension']>>>>(),
			kind: 'approval',
			token: 'gate-1',
			scope: { projectId, principalHash: userPrincipalHash },
			metadata: {
				jobId: job.id,
				taskPath: '/root/research_0',
				resumeContext: { agentId: 'child-1' },
				sharedWorkspace: false,
				// No reply context: preview chat has no platform-injected message to match either.
				messageContext: null,
			},
		});
		const response = { approved: true };

		expect(
			await collect(
				service.resumeForChat({
					agentId,
					projectId,
					user,
					runId: 'background-job-job-1',
					toolCallId: 'gate-1',
					resumeData: response,
					usePublishedVersion: false,
					chatSurface: 'preview',
				}),
			),
		).toEqual([]);
		expect(runner.resume).toHaveBeenCalledExactlyOnceWith(
			job,
			{ token: 'gate-1', resumeData: response },
			expect.objectContaining({
				projectId,
				parentAgentId: agentId,
				runType: 'test',
				workflowToolExecutionMode: 'manual',
				user,
			}),
		);
	});

	it('rejects a production n8n Chat approval resume when the agent is no longer published', async () => {
		const { service, agentRepository, backgroundJobRepository, backgroundJobs } = makeService(true);
		agentRepository.isN8nChatPublished.mockResolvedValue(false);
		const job = mock<AgentBackgroundJob>({
			id: 'job-1',
			parentAgentId: agentId,
			parentThreadId: 'thread-1',
			parentResourceId: `n8n-chat-production:${userId}`,
			parentPrincipalHash: userPrincipalHash,
			status: 'suspended',
		});
		backgroundJobRepository.findById.mockResolvedValue(job);
		backgroundJobs.getOpenSuspension.mockResolvedValue({
			...mock<NonNullable<Awaited<ReturnType<AgentBackgroundJobService['getOpenSuspension']>>>>(),
			kind: 'approval',
			token: 'gate-1',
			scope: { projectId, principalHash: userPrincipalHash },
			metadata: {
				jobId: job.id,
				taskPath: '/root/research_0',
				resumeContext: { agentId: 'child-1' },
				sharedWorkspace: false,
				messageContext: null,
			},
		});

		await expect(
			collect(
				service.resumeForChat({
					agentId,
					projectId,
					user,
					runId: 'background-job-job-1',
					toolCallId: 'gate-1',
					resumeData: { approved: true },
					usePublishedVersion: true,
					source: 'n8n_chat_production',
					chatSurface: 'n8n-chat',
				}),
			),
		).rejects.toBeInstanceOf(AgentN8nChatUnavailableError);
		expect(backgroundJobs.getOpenSuspension).not.toHaveBeenCalled();
	});
});

function makeCheckpoint(
	pendingToolCalls: SerializableAgentState['pendingToolCalls'] = {},
	persistence: SerializableAgentState['persistence'] = {
		threadId: 'thread-1',
		resourceId: 'draft-chat:user-1',
	},
): SerializableAgentState {
	return {
		status: 'suspended',
		persistence,
		messageList: { messages: [], historyIds: [], inputIds: [], responseIds: [] },
		pendingToolCalls,
	};
}

function delegatedPending(
	toolCallId: string,
	continuation: JSONValue,
): SerializableAgentState['pendingToolCalls'][string] {
	return {
		toolCallId,
		toolName: 'delegate_subagent',
		input: {},
		suspended: true,
		runId: 'run-1',
		resumeSchema: { type: 'object' },
		suspendPayload: { type: 'approval' },
		continuation,
	};
}

describe('AgentExecutionOrchestratorService', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		Container.reset();
	});

	it.each(['chat', 'schedule'] as const)(
		'rejects a disabled %s run before reconstruction',
		async (source) => {
			const { service, runtimeLoader, settingsService, executionService, agentRepository } =
				makeService();
			runtimeLoader.loadRuntime.mockRejectedValue(new Error('runtime setup failed'));
			agentRepository.findByIdAndProjectId.mockResolvedValue({
				id: agentId,
				name: 'Support Agent',
				schema,
				activeVersion: { schema },
				integrations: [],
			} as unknown as ProjectAgent);
			settingsService.assertEnabled.mockRejectedValue(new UserError('Agents are disabled'));
			const input = {
				agentId,
				projectId,
				message: 'hello',
				memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
			};
			const stream =
				source === 'chat'
					? service.executeForChat({ ...input, user })
					: service.executeForTaskPublished({
							...input,
							taskId: 'task-1',
							taskVersionId: 'version-1',
						});

			await expect(collect(stream)).rejects.toThrow('Agents are disabled');
			expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
			expect(executionService.startExecutionRecording).not.toHaveBeenCalled();
		},
	);

	it('sends the knowledge use of the runtime run when the turn ends', async () => {
		const { service, runtimeLoader, knowledgeUsageTracker } = makeService();
		runtimeLoader.loadRuntime.mockResolvedValue(makeRuntime());

		await collect(
			service.executeForChat({
				agentId,
				projectId,
				user,
				message: 'Hello',
				memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
			}),
		);

		expect(knowledgeUsageTracker.sendRunUsage).toHaveBeenCalledTimes(1);
		expect(knowledgeUsageTracker.sendRunUsage).toHaveBeenCalledWith(
			'runtime-run-1',
			expect.objectContaining({ agentId, runType: 'test' }),
		);
	});

	it.each([
		{ source: 'mcp', expected: 'mcp' },
		{ source: undefined, expected: N8N_CHAT_INTEGRATION_TYPE },
	])(
		'records requester source $expected for a draft run with source $source',
		async ({ source, expected }) => {
			const { service, runtimeLoader } = makeService();
			const runtime = makeRuntime();
			runtimeLoader.loadRuntime.mockResolvedValue(runtime);

			await collect(
				service.executeForChat({
					agentId,
					projectId,
					user,
					message: 'Hello',
					memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
					...(source ? { source } : {}),
				}),
			);

			expect(readReviewRequester(runtime.agent.stream.mock.calls[0][1]?.persistence)).toEqual({
				id: user.id,
				source: expected,
			});
		},
	);

	it('sends the knowledge use even when recording the turn fails', async () => {
		const { service, runtimeLoader, executionService, knowledgeUsageTracker } = makeService();
		runtimeLoader.loadRuntime.mockResolvedValue(makeRuntime());
		executionService.finalizeExecution.mockRejectedValue(new Error('database unavailable'));

		await expect(
			collect(
				service.executeForChat({
					agentId,
					projectId,
					user,
					message: 'Hello',
					memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
				}),
			),
		).rejects.toThrow();

		expect(knowledgeUsageTracker.sendRunUsage).toHaveBeenCalledWith(
			'runtime-run-1',
			expect.anything(),
		);
	});

	it('finishes an admitted queued run after Agents is disabled', async () => {
		const { service, runtimeLoader, settingsService, executionService } = makeService();
		runtimeLoader.loadRuntime.mockResolvedValue(makeRuntime());
		settingsService.assertEnabled.mockRejectedValue(new UserError('Agents are disabled'));

		await collect(
			service.executeForChat({
				agentId,
				projectId,
				user,
				message: 'Already admitted',
				memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
				admittedExecution: {
					executionId: 'admitted-1',
					startedAt: new Date(),
					inputMessageIds: ['message-1'],
				},
			}),
		);

		expect(executionService.startExecutionRecording).not.toHaveBeenCalled();
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'admitted-1',
			expect.objectContaining({
				record: expect.objectContaining({ finishReason: 'stop' }),
			}),
		);
	});

	describe.each(['start', 'resume'] as const)('%s turn lifecycle', (operation) => {
		function makeTurn({
			abortSignal,
			previewChat = false,
			automaticPreviewContinuation = false,
			announceExecution = true,
			onBudgetNotice,
			onGuardrailNotice,
			budget,
			runtimeChunks,
			scheduleTest = false,
		}: {
			abortSignal?: AbortSignal;
			scheduleTest?: boolean;
			previewChat?: boolean;
			automaticPreviewContinuation?: boolean;
			announceExecution?: boolean;
			onBudgetNotice?: () => void;
			onGuardrailNotice?: () => void;
			budget?: BudgetGuardrailConfig;
			runtimeChunks?: StreamChunk[];
		} = {}) {
			const fixtures = makeService();
			const runtime = makeRuntime(runtimeChunks, undefined, budget);
			fixtures.runtimeLoader.loadRuntime.mockResolvedValue(runtime);
			if (scheduleTest) {
				fixtures.executionService.findThreadById.mockResolvedValue(
					mock<AgentExecutionThread>({ id: 'thread-1', testTaskId: 'task-1' }),
				);
			}
			fixtures.checkpointStorage.getStatus.mockResolvedValue({
				status: 'active',
				checkpoint: makeCheckpoint(),
			});
			const onExecutionRecorded = vi.fn();
			const onExecutionStarted = vi.fn();
			const stream =
				operation === 'start'
					? fixtures.service.executeForChat({
							agentId,
							projectId,
							user,
							message: 'hello',
							memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
							sessionMode: 'existing',
							onExecutionRecorded,
							...(announceExecution ? { onExecutionStarted } : {}),
							previewChat,
							...(onBudgetNotice ? { onBudgetNotice } : {}),
							// The Preview queue admits the one turn of a schedule test.
							...(scheduleTest
								? {
										admittedExecution: {
											executionId: 'admitted-1',
											startedAt: new Date(),
											inputMessageIds: ['message-1'],
										},
									}
								: {}),
							...(onGuardrailNotice ? { onGuardrailNotice } : {}),
							abortSignal,
						})
					: fixtures.service.resumeForChat({
							user,
							usePublishedVersion: false,
							agentId,
							projectId,
							runId: 'run-1',
							toolCallId: 'tc-1',
							resumeData: { approved: true },
							onExecutionRecorded,
							...(announceExecution ? { onExecutionStarted } : {}),
							chatSurface: previewChat ? 'preview' : undefined,
							...(onBudgetNotice ? { onBudgetNotice } : {}),
							...(onGuardrailNotice ? { onGuardrailNotice } : {}),
							automaticPreviewContinuation,
							abortSignal,
						});
			return {
				...fixtures,
				runtime,
				stream,
				onExecutionRecorded,
				onExecutionStarted,
				sdkStart: operation === 'start' ? runtime.agent.stream : runtime.agent.resume,
			};
		}

		it('builds the runtime of a schedule test without background tasks', async () => {
			const { stream, runtimeLoader } = makeTurn({ previewChat: true, scheduleTest: true });

			await collect(stream);

			expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
				expect.objectContaining({ previewChat: true, allowBackgroundTasks: false }),
			);
		});

		it.runIf(operation === 'start')(
			'refuses a turn of a schedule test that the Preview queue did not admit',
			async () => {
				// MCP `call_agent` and the Instance AI draft test run a turn without the queue.
				const { runtimeLoader, executionService, service } = makeTurn({
					scheduleTest: true,
				});
				const stream = service.executeForChat({
					agentId,
					projectId,
					user,
					message: 'Follow up',
					memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
					sessionMode: 'existing',
				});

				await expect(collect(stream)).rejects.toThrow('A schedule test runs once');
				expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
				expect(executionService.startExecutionRecording).not.toHaveBeenCalled();
			},
		);

		it('resumes a schedule test without background tasks on every surface', async () => {
			const { stream, runtimeLoader } = makeTurn({ scheduleTest: true });

			await collect(stream);

			expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
				expect.objectContaining({ allowBackgroundTasks: false }),
			);
		});

		it('finishes an admitted turn when Agents is disabled', async () => {
			const { stream, settingsService, onExecutionStarted, executionService } = makeTurn();
			onExecutionStarted.mockImplementation(() => {
				settingsService.assertEnabled.mockRejectedValue(new UserError('Agents are disabled'));
			});
			if (operation === 'resume') {
				settingsService.assertEnabled.mockRejectedValue(new UserError('Agents are disabled'));
			}

			await collect(stream);

			expect(executionService.finalizeExecution).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({ record: expect.objectContaining({ finishReason: 'stop' }) }),
			);
		});

		it('announces the recorded execution before the SDK starts', async () => {
			const {
				stream,
				onExecutionStarted,
				sdkStart,
				executionService,
				toolApprovalService,
				runtime,
			} = makeTurn({
				previewChat: true,
			});
			const approvalContext = { approvedKeys: new Set<string>(), onDecision: vi.fn() };
			toolApprovalService.createContext.mockResolvedValue(approvalContext);
			onExecutionStarted.mockImplementation(() => {
				expect(executionService.startExecutionRecording).toHaveBeenCalledOnce();
				expect(sdkStart).not.toHaveBeenCalled();
			});
			await collect(stream);
			expect(onExecutionStarted).toHaveBeenCalledExactlyOnceWith('execution-1', 'thread-1', [
				'message-1',
			]);
			expect(toolApprovalService.createContext).toHaveBeenCalledWith(
				expect.objectContaining({ threadId: 'thread-1', agentId }),
				runtime.toolRegistry,
			);
			expect(toolApprovalService.createContext.mock.invocationCallOrder[0]).toBeGreaterThan(
				executionService.startExecutionRecording.mock.invocationCallOrder[0],
			);
			expect(sdkStart.mock.calls[0].at(-1)).toMatchObject({ approvalContext });
			if (operation === 'start') {
				expect(readReviewRequester(runtime.agent.stream.mock.calls[0][1]?.persistence)).toEqual({
					id: user.id,
					source: 'preview',
				});
			} else {
				expect(runtime.agent.resume.mock.calls[0][2].hostMetadata).not.toHaveProperty(
					'n8nAgentReviewRequester',
				);
			}
		});

		it.each([true, false])(
			'reports a failed guardrail review request only when previewChat is %s',
			async (previewChat) => {
				const route = vi
					.fn<ToolGuardrailApprovalService['route']>()
					.mockResolvedValue({ routed: false, reason: 'no_trigger' });
				Container.set(ToolGuardrailApprovalService, mock<ToolGuardrailApprovalService>({ route }));
				const onGuardrailNotice = vi.fn();
				const { stream, sdkStart, runtime } = makeTurn({ previewChat, onGuardrailNotice });
				Object.assign(runtime, {
					toolRegistry: new Map([
						['read_file', { kind: 'node', nodeType: 'n8n-nodes-base.readBinaryFile' }],
					]) as ToolRegistry,
					toolGuardrails: [
						{
							kind: 'keywords',
							id: 'g1',
							stage: 'before',
							response: 'approval',
							approvalConfigurationId: 'config-1',
							keywords: ['secret'],
							tools: [{ type: 'node', name: 'read_file' }],
						},
					] as AgentToolGuardrailConfig[],
					guardrailApproval: {
						agentId,
						projectId,
						published: false,
						integrations: [],
						configurations: [
							{ id: 'config-1', name: 'Review', method: 'workflow', workflowId: 'wf-9' },
						],
					},
				});
				await collect(stream);

				const options = sdkStart.mock.calls[0]?.[operation === 'start' ? 1 : 2] as
					| (RunOptions & ExecutionOptions)
					| undefined;
				const decision = await options?.guardrails?.hooks.at(-1)?.beforeTool?.({
					toolCallId: 'tc-1',
					toolName: 'read_file',
					input: { note: 'a secret' },
					runId: 'run-1',
				});

				// The call continues either way. Only the preview chat shows the failure.
				expect(decision).toBeUndefined();
				if (previewChat) {
					expect(onGuardrailNotice).toHaveBeenCalledExactlyOnceWith({
						code: 'guardrail.keywords.g1',
						reason: 'no_trigger',
					});
				} else {
					expect(onGuardrailNotice).not.toHaveBeenCalled();
				}
			},
		);

		it.each([true, false])(
			'wires onBudgetNotice into the budget guardrail only when previewChat is %s',
			async (previewChat) => {
				const onBudgetNotice = vi.fn();
				const { stream, sdkStart } = makeTurn({
					previewChat,
					onBudgetNotice,
					budget: { enabled: true, monthlyBudgetUsd: 20, alertThresholdPercent: 80 },
				});
				await collect(stream);

				const options = sdkStart.mock.calls[0]?.[operation === 'start' ? 1 : 2] as
					| (RunOptions & ExecutionOptions)
					| undefined;
				const hook = options?.guardrails?.hooks.find((candidate) => candidate.after);

				if (!hook?.before || !hook.after) throw new Error('Expected a budget guardrail hook');

				const ctx = {
					callId: 'call-1',
					model: 'anthropic/claude-sonnet-5-5',
					source: 'turn' as const,
					input: '',
				};
				await hook.before(ctx);
				// 17 crosses the alert line of 16 (80% of 20).
				await hook.after(ctx, { promptTokens: 1, completionTokens: 1, totalTokens: 2, cost: 17 });

				if (previewChat) expect(onBudgetNotice).toHaveBeenCalledOnce();
				else expect(onBudgetNotice).not.toHaveBeenCalled();
				// The email path runs for every surface. Preview only adds the card.
				expect(
					Container.get(AgentBudgetAlertService).notifyMonthlyThreshold,
				).toHaveBeenCalledOnce();
				expect(Container.get(AgentBudgetAlertService).notifyMonthlyThreshold).toHaveBeenCalledWith({
					agentId,
					alertThresholdPercent: 80,
				});
			},
		);

		it('rejects a competing preview without creating an execution or claiming a resume', async () => {
			const { stream, onExecutionStarted, sdkStart, executionService, runtimeLoader } = makeTurn({
				previewChat: true,
			});
			executionService.startExecutionRecording.mockRejectedValue(
				new AgentTurnAlreadyRunningError(),
			);
			await expect(collect(stream)).rejects.toBeInstanceOf(AgentTurnAlreadyRunningError);
			expect(onExecutionStarted).not.toHaveBeenCalled();
			expect(sdkStart).not.toHaveBeenCalled();
			expect(executionService.startExecutionRecording).toHaveBeenCalledOnce();
			expect(runtimeLoader.closeRuntime).toHaveBeenCalledOnce();
		});

		if (operation === 'resume') {
			it('admits one automatic preview continuation for a suspended run', async () => {
				const started = createDeferredPromise<AbortSignal>();
				const release = createDeferredPromise();
				const {
					service,
					stream,
					runtime,
					chatExecutionService,
					backgroundJobs,
					checkpointStorage,
					executionService,
					executionRepository,
					onExecutionStarted,
				} = makeTurn({
					previewChat: true,
					automaticPreviewContinuation: true,
					announceExecution: false,
				});
				executionRepository.existsRunningByThread.mockResolvedValue(true);
				runtime.agent.resume.mockImplementation(
					async (_method, _data, options: ResumeOptions & ExecutionOptions) => {
						await options.onResumeClaimed?.();
						checkpointStorage.getStatus.mockResolvedValue({
							status: 'active',
							checkpoint: { ...makeCheckpoint(), status: 'running' },
						});
						if (!options.abortSignal) throw new Error('Expected an execution abort signal.');
						started.resolve(options.abortSignal);
						await release.promise;
						return {
							runId: 'runtime-run-1',
							stream: makeReadableStream([{ type: 'finish', finishReason: 'stop' }]),
						};
					},
				);
				const result = collect(stream);
				const signal = await started.promise;
				executionService.startExecutionRecording.mockRejectedValue(
					new AgentTurnAlreadyRunningError(),
				);
				const resumeAgain = async () =>
					await collect(
						service.resumeForChat({
							user,
							usePublishedVersion: false,
							agentId,
							projectId,
							runId: 'run-1',
							toolCallId: 'tc-1',
							resumeData: { approved: true },
							chatSurface: 'preview',
							automaticPreviewContinuation: true,
						}),
					);

				await expect(resumeAgain()).rejects.toBeInstanceOf(AgentTurnAlreadyRunningError);

				await chatExecutionService.onCancelForegroundExecution({
					projectId,
					agentId,
					threadId: 'thread-1',
					executionId: 'execution-1',
					userId,
				});

				expect(executionService.startExecutionRecording).toHaveBeenCalledTimes(2);
				expect(runtime.agent.resume).toHaveBeenCalledOnce();
				expect(onExecutionStarted).not.toHaveBeenCalled();
				expect(signal.aborted).toBe(true);
				expect(backgroundJobs.cancelForParent).not.toHaveBeenCalled();
				release.resolve();
				await result;
				await expect(resumeAgain()).rejects.toBeInstanceOf(AgentTurnAlreadyRunningError);
				expect(executionService.startExecutionRecording).toHaveBeenCalledTimes(3);
				expect(runtime.agent.resume).toHaveBeenCalledOnce();
				expect(executionService.finalizeExecution).toHaveBeenCalledWith(
					'execution-1',
					expect.objectContaining({
						record: expect.objectContaining({ finishReason: 'cancelled', error: null }),
					}),
				);
			});
		}

		it('records cancellation when Stop follows acceptance before the SDK starts', async () => {
			const { stream, onExecutionStarted, sdkStart, executionService, chatExecutionService } =
				makeTurn({ previewChat: true });
			onExecutionStarted.mockImplementation(() => {
				void chatExecutionService.onCancelExecution({
					projectId,
					agentId,
					threadId: 'thread-1',
					executionId: 'execution-1',
					userId,
				});
			});
			await expect(collect(stream)).resolves.toEqual([
				{ type: 'finish', finishReason: 'cancelled' },
			]);
			expect(sdkStart).not.toHaveBeenCalled();
			expect(executionService.finalizeExecution).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({
					record: expect.objectContaining({ finishReason: 'cancelled', error: null }),
				}),
			);
		});

		it('waits for execution registration when Stop arrives during admission', async () => {
			const { stream, sdkStart, executionService, chatExecutionService, executionRepository } =
				makeTurn({ previewChat: true });
			const creating = createDeferredPromise();
			const created = createDeferredPromise();
			executionService.startExecutionRecording.mockImplementation(async (_params, startedAt) => {
				creating.resolve();
				await created.promise;
				return { executionId: 'execution-1', startedAt, inputMessageIds: ['message-1'] };
			});
			const lock = vi.spyOn(chatExecutionService, 'withTurnLock');
			const result = collect(stream);
			await creating.promise;
			const stopping = chatExecutionService.onCancelForegroundExecution({
				projectId,
				agentId,
				threadId: 'thread-1',
				executionId: 'execution-1',
				userId,
			});
			try {
				await vi.waitFor(() => expect(lock).toHaveBeenCalledTimes(2));
				expect(executionRepository.findOneBy).not.toHaveBeenCalled();
				expect(sdkStart).not.toHaveBeenCalled();
			} finally {
				created.resolve();
			}
			await stopping;
			await expect(result).resolves.toEqual([{ type: 'finish', finishReason: 'cancelled' }]);
			expect(sdkStart).not.toHaveBeenCalled();
			expect(executionService.finalizeExecution).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({
					record: expect.objectContaining({ finishReason: 'cancelled', error: null }),
				}),
			);
		});

		it('reports a session stop before the SDK starts on a non-chat surface', async () => {
			const controller = new AbortController();
			const { stream, sdkStart, executionService, onExecutionStarted } = makeTurn();
			executionService.getAbortSignal.mockReturnValue(controller.signal);
			onExecutionStarted.mockImplementation(() => controller.abort(SESSION_STOPPED_REASON));

			await expect(collect(stream)).resolves.toEqual([
				{ type: 'finish', finishReason: 'cancelled' },
			]);
			expect(sdkStart).not.toHaveBeenCalled();
			expect(executionService.finalizeExecution).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({
					record: expect.objectContaining({ finishReason: 'cancelled', error: null }),
				}),
			);
		});

		it('releases the admission lock before the SDK starts', async () => {
			const { stream, sdkStart, chatExecutionService } = makeTurn({ previewChat: true });
			const acquired = vi.fn();
			sdkStart.mockImplementation(async () => {
				await chatExecutionService.withTurnLock('thread-1', async () => acquired());
				return {
					runId: 'runtime-run-1',
					stream: makeReadableStream([{ type: 'finish', finishReason: 'stop' }]),
				};
			});

			await collect(stream);

			expect(acquired).toHaveBeenCalledOnce();
			const options = sdkStart.mock.calls[0].at(-1) as RunOptions & ExecutionOptions;
			expect(options.abortSignal?.aborted).toBe(false);
		});

		it('finalizes the execution if the startup lock is lost during admission', async () => {
			const { stream, sdkStart, chatExecutionService, executionService } = makeTurn({
				previewChat: true,
			});
			const lease = new AbortController();
			const failure = new DOMException('Startup lock lost', 'AbortError');
			vi.spyOn(chatExecutionService, 'withTurnLock').mockImplementation(
				async (_threadId, action) => await action(lease.signal),
			);
			const register = vi.spyOn(chatExecutionService, 'register');
			executionService.startExecutionRecording.mockImplementation(async (_params, startedAt) => {
				lease.abort(failure);
				return { executionId: 'execution-1', startedAt, inputMessageIds: ['message-1'] };
			});

			await expect(collect(stream)).rejects.toBe(failure);

			expect(register).not.toHaveBeenCalled();
			expect(sdkStart).not.toHaveBeenCalled();
			expect(executionService.finalizeExecution).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({
					record: expect.objectContaining({ finishReason: 'error', error: failure.message }),
				}),
			);
		});

		it.each(['chunk', 'rejection'] as const)(
			'ends a stopped chat without an error when the runtime emits an abort %s',
			async (failure) => {
				const { stream, sdkStart, chatExecutionService, executionService } = makeTurn({
					previewChat: true,
				});
				const runtimeStream = new TransformStream<StreamChunk, StreamChunk>();
				const writer = runtimeStream.writable.getWriter();
				sdkStart.mockResolvedValue({ runId: 'runtime-run-1', stream: runtimeStream.readable });
				const result = collect(stream);
				const settled = expect(result).resolves.not.toContainEqual(
					expect.objectContaining({ type: 'error' }),
				);
				await writer.write({ type: 'text-delta', id: 'text-1', delta: 'Saved partial response.' });
				await chatExecutionService.onCancelForegroundExecution({
					projectId,
					agentId,
					threadId: 'thread-1',
					executionId: 'execution-1',
					userId,
				});

				const error = createAbortError('Agent run was aborted');

				if (failure === 'chunk') {
					await writer.write({ type: 'error', error });
					await writer.write({
						type: 'finish',
						finishReason: 'error',
						usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
					});
					await writer.close();
				} else {
					await writer.abort(error);
				}

				await settled;

				expect(executionService.finalizeExecution).toHaveBeenCalledWith(
					'execution-1',
					expect.objectContaining({
						record: expect.objectContaining({
							finishReason: 'cancelled',
							error: null,
							assistantResponse: 'Saved partial response.',
							...(failure === 'chunk'
								? { usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } }
								: {}),
						}),
					}),
				);
			},
		);

		it.each([false, true])(
			'keeps chat errors visible when execution ownership is lost: %s',
			async (ownershipLost) => {
				const { stream, sdkStart, executionService } = makeTurn({ previewChat: true });
				const controller = new AbortController();
				const error = new OperationalError('Execution failed');
				executionService.getAbortSignal.mockReturnValue(controller.signal);
				sdkStart.mockImplementation(async () => {
					if (ownershipLost) controller.abort(error);

					return {
						runId: 'runtime-run-1',
						stream: makeReadableStream([
							{ type: 'error', error },
							{ type: 'finish', finishReason: 'error' },
						]),
					};
				});

				await expect(collect(stream)).resolves.toContainEqual({ type: 'error', error });
			},
		);

		it.each(['startExecutionRecording', 'finalizeExecution'] as const)(
			'reports the recording phase when %s fails',
			async (recordingOperation) => {
				const { stream, sdkStart, executionService, onExecutionRecorded, runtimeLoader } =
					makeTurn();
				const error = new Error('recording unavailable');
				executionService[recordingOperation].mockRejectedValue(error);
				const creationFailed = recordingOperation === 'startExecutionRecording';

				await expect(collect(stream)).rejects.toMatchObject({
					phase: creationFailed ? 'create' : 'finalize',
					executionStarted: !creationFailed,
					cause: error,
					...(!creationFailed ? { executionId: 'execution-1' } : {}),
				});

				expect(onExecutionRecorded).not.toHaveBeenCalled();
				expect(runtimeLoader.closeRuntime).toHaveBeenCalledTimes(1);
				if (creationFailed) {
					expect(sdkStart).not.toHaveBeenCalled();
					expect(executionService.finalizeExecution).not.toHaveBeenCalled();
				} else {
					expect(executionService.startExecutionRecording.mock.invocationCallOrder[0]).toBeLessThan(
						sdkStart.mock.invocationCallOrder[0],
					);
				}
				expect(executionService.startExecutionRecording).toHaveBeenCalledOnce();
				expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
					expect.objectContaining({ sessionMode: 'existing' }),
					expect.any(Date),
				);
			},
		);

		it('finalizes the failed attempt and releases the runtime when the SDK rejects', async () => {
			const { stream, sdkStart, executionService, runtimeLoader, runtime, onExecutionRecorded } =
				makeTurn();
			const error = new Error('SDK setup failed');
			sdkStart.mockRejectedValue(error);

			await expect(collect(stream)).rejects.toBe(error);

			expect(executionService.finalizeExecution).toHaveBeenCalledExactlyOnceWith(
				'execution-1',
				expect.objectContaining({
					userMessage: operation === 'start' ? 'hello' : null,
					hitlStatus: undefined,
					record: expect.objectContaining({ error: 'SDK setup failed', finishReason: 'error' }),
				}),
			);
			expect(executionService.finalizeExecution.mock.calls[0][1].record.timeline).not.toEqual(
				expect.arrayContaining([expect.objectContaining({ type: 'hitl-response' })]),
			);
			expect(onExecutionRecorded).toHaveBeenCalledWith('execution-1');
			expect(runtimeLoader.closeRuntime).toHaveBeenCalledExactlyOnceWith(runtime.agent, agentId);
		});

		it('retains the SDK error when finalization also fails', async () => {
			const { stream, sdkStart, executionService, runtimeLoader } = makeTurn();
			const executionError = new Error('SDK rejected the attempt');
			const cause = new Error('database unavailable');
			sdkStart.mockRejectedValue(executionError);
			executionService.finalizeExecution.mockRejectedValue(cause);

			await expect(collect(stream)).rejects.toMatchObject({
				phase: 'finalize',
				executionId: 'execution-1',
				executionStarted: operation === 'start',
				executionError,
				cause,
			});
			expect(runtimeLoader.closeRuntime).toHaveBeenCalledOnce();
		});

		it.each(['before recording', 'after recording', 'during grant lookup'] as const)(
			'does not invoke the SDK when cancelled %s',
			async (when) => {
				const controller = new AbortController();
				const { stream, sdkStart, executionService, runtimeLoader, toolApprovalService } = makeTurn(
					{ abortSignal: controller.signal },
				);
				const grantLookup = createDeferredPromise<ToolApprovalContext>();
				if (when === 'before recording') {
					controller.abort();
				} else if (when === 'after recording') {
					executionService.startExecutionRecording.mockImplementation(async () => {
						controller.abort();
						return {
							executionId: 'execution-1',
							startedAt: new Date(),
							inputMessageIds: ['message-1'],
						};
					});
				} else {
					toolApprovalService.createContext.mockReturnValueOnce(grantLookup.promise);
				}

				const execution = collect(stream);
				if (when === 'during grant lookup') {
					await vi.waitFor(() => expect(toolApprovalService.createContext).toHaveBeenCalled());
					controller.abort();
					grantLookup.resolve({ approvedKeys: new Set(), onDecision: vi.fn() });
				}

				await expect(execution).rejects.toMatchObject({ name: 'AbortError' });
				expect(sdkStart).not.toHaveBeenCalled();
				if (when === 'before recording') {
					expect(executionService.startExecutionRecording).not.toHaveBeenCalled();
				} else {
					expect(executionService.finalizeExecution).toHaveBeenCalledWith(
						'execution-1',
						expect.objectContaining({
							hitlStatus: undefined,
							record: expect.objectContaining({
								finishReason: 'cancelled',
								error: null,
								timeline: expect.not.arrayContaining([
									expect.objectContaining({ type: 'hitl-response' }),
								]),
							}),
						}),
					);
				}
				expect(runtimeLoader.closeRuntime).toHaveBeenCalledTimes(
					when === 'before recording' ? 0 : 1,
				);
			},
		);

		it.each([
			{
				name: 'requested stop',
				previewChat: true,
				abort: true,
				error: new DOMException('Runtime ended', 'AbortError'),
				expectedReason: 'cancelled',
			},
			{
				name: 'caller abort',
				previewChat: true,
				abort: true,
				error: new DOMException('Runtime ended', 'AbortError'),
				expectedReason: 'cancelled',
			},
			{
				name: 'model failure',
				previewChat: true,
				abort: false,
				error: new Error('Runtime ended'),
				expectedReason: 'error',
			},
			{
				name: 'session stop',
				previewChat: false,
				abort: true,
				abortReason: SESSION_STOPPED_REASON,
				error: new DOMException('Runtime ended', 'AbortError'),
				expectedReason: 'cancelled',
			},
			{
				name: 'ownership loss',
				previewChat: true,
				abort: true,
				abortReason: new OperationalError('Execution ownership lost'),
				error: new Error('Runtime ended'),
				expectedReason: 'error',
			},
			{
				name: 'non-chat abort',
				previewChat: false,
				abort: true,
				error: new Error('Runtime ended'),
				expectedReason: 'error',
			},
			{
				name: 'non-chat AbortError',
				previewChat: false,
				abort: true,
				error: new DOMException('Runtime ended', 'AbortError'),
				expectedReason: 'error',
			},
			{
				name: 'model failure after chat abort',
				previewChat: true,
				abort: true,
				error: new Error('Runtime ended'),
				expectedReason: 'error',
			},
			{
				name: 'model failure after session stop',
				previewChat: false,
				abort: true,
				abortReason: SESSION_STOPPED_REASON,
				error: new Error('Runtime ended'),
				expectedReason: 'error',
			},
		])('emits the correct finish reason after $name', async (scenario) => {
			const controller = new AbortController();
			const { error } = scenario;
			const usage = { promptTokens: 2, completionTokens: 3, totalTokens: 5, cost: 0.01 };
			const { stream, executionService, chatExecutionService, backgroundJobs } = makeTurn({
				previewChat: scenario.previewChat,
				abortSignal: controller.signal,
				runtimeChunks: [
					{ type: 'text-start', id: 'text-1' },
					{ type: 'text-delta', id: 'text-1', delta: 'partial answer' },
					{ type: 'error', error },
					{ type: 'finish', finishReason: 'error', model: 'mock-model', usage },
				],
			});
			if (scenario.abortReason !== undefined)
				executionService.getAbortSignal.mockReturnValue(controller.signal);
			const chunks: AgentExecutionStreamChunk[] = [];
			for await (const chunk of stream) {
				chunks.push(chunk);
				if (chunk.type !== 'text-delta' || !scenario.abort) continue;
				if (scenario.name === 'requested stop') {
					await chatExecutionService.onCancelForegroundExecution({
						projectId,
						agentId,
						threadId: 'thread-1',
						executionId: 'execution-1',
						userId,
					});
				} else controller.abort(scenario.abortReason);
			}

			if (scenario.name === 'requested stop') {
				expect(backgroundJobs.cancelForParent).not.toHaveBeenCalled();
			}

			expect(chunks.filter((chunk) => chunk.type === 'finish')).toEqual([
				{ type: 'finish', finishReason: scenario.expectedReason, model: 'mock-model', usage },
			]);
			expect(chunks.filter((chunk) => chunk.type === 'error')).toEqual(
				scenario.expectedReason === 'cancelled' ? [] : [{ type: 'error', error }],
			);
			if (scenario.expectedReason === 'cancelled') {
				expect(executionService.finalizeExecution).toHaveBeenCalledWith(
					'execution-1',
					expect.objectContaining({
						record: expect.objectContaining({
							assistantResponse: 'partial answer',
							finishReason: 'cancelled',
							error: null,
							usage: { promptTokens: 2, completionTokens: 3, totalTokens: 5 },
						}),
					}),
				);
			}
		});

		it('releases the runtime when preparation fails after acquisition', async () => {
			const fixtures = makeTurn();
			const error = new Error('preparation failed');
			if (operation === 'start') {
				fixtures.integrationMessageContextService.setLatest.mockRejectedValue(error);
			} else {
				Object.defineProperty(fixtures.agentRunTracingService, 'enabled', { value: true });
				fixtures.executionService.findLatestSuspendedRun.mockRejectedValue(error);
			}

			await expect(collect(fixtures.stream)).rejects.toBe(error);

			expect(fixtures.sdkStart).not.toHaveBeenCalled();
			expect(fixtures.executionService.startExecutionRecording).toHaveBeenCalledTimes(
				operation === 'start' ? 1 : 0,
			);
			if (operation === 'start')
				expect(fixtures.executionService.finalizeExecution).toHaveBeenCalledOnce();
			expect(fixtures.runtimeLoader.closeRuntime).toHaveBeenCalledExactlyOnceWith(
				fixtures.runtime.agent,
				agentId,
			);
		});

		it('settles prepared execution after finalization and runtime release', async () => {
			const {
				service,
				executionService,
				checkpointStorage,
				runtimeLoader,
				runtime,
				onExecutionRecorded,
			} = makeTurn();
			const testRunService = new AgentTestRunService(
				executionService,
				mock<AgentValidationService>(),
				service,
				checkpointStorage,
				mock<SimulationSessionService>(),
				mock<TelemetryProxy>(),
				mockLogger(),
			);
			const finalization = createDeferredPromise<string>();
			executionService.finalizeExecution.mockReturnValue(finalization.promise);
			const onChunk = vi.fn();
			const input = { agentId, projectId, user, onChunk, onExecutionRecorded };
			let settled = false;
			const execution = (
				operation === 'start'
					? testRunService.executePreparedDraftRun({
							...input,
							message: 'hello',
							sessionId: 'thread-1',
						})
					: testRunService.resumePreparedDraftRun({
							...input,
							runId: 'run-1',
							toolCallId: 'tc-1',
							resumeData: { approved: true },
						})
			).then((result) => {
				settled = true;
				expect(runtimeLoader.closeRuntime).toHaveBeenCalledWith(runtime.agent, agentId);
				return result;
			});
			await vi.waitFor(() => expect(executionService.finalizeExecution).toHaveBeenCalled());

			expect(onChunk).toHaveBeenCalledWith({ type: 'finish', finishReason: 'stop' });
			expect(settled).toBe(false);
			expect(onExecutionRecorded).not.toHaveBeenCalled();
			expect(runtimeLoader.closeRuntime).not.toHaveBeenCalled();

			finalization.resolve('finalized-execution');
			await expect(execution).resolves.toEqual({
				status: 'completed',
				response: '',
				executionId: 'finalized-execution',
			});
			expect(onExecutionRecorded).toHaveBeenCalledWith('finalized-execution');
		});

		it('cancels an early-closed stream and finalizes before callbacks and lease release', async () => {
			const {
				stream,
				sdkStart,
				executionService,
				onExecutionRecorded,
				wakeService,
				runtimeLoader,
				runtime,
			} = makeTurn();
			const cancel = vi.fn();
			const sdkStream = new ReadableStream<StreamChunk>({
				start(controller) {
					controller.enqueue({ type: 'text-start', id: 'text-1' });
					controller.enqueue({ type: 'text-delta', id: 'text-1', delta: 'partial answer' });
				},
				cancel,
			});
			sdkStart.mockResolvedValue({ stream: sdkStream });
			const finalization = createDeferredPromise<string>();
			executionService.finalizeExecution.mockReturnValue(finalization.promise);

			expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
			await stream.next();
			await stream.next();
			const closing = stream.return(undefined);
			await vi.waitFor(() => expect(executionService.finalizeExecution).toHaveBeenCalled());

			expect(cancel).toHaveBeenCalledTimes(1);
			expect(sdkStream.locked).toBe(false);
			expect(onExecutionRecorded).not.toHaveBeenCalled();
			expect(wakeService.onParentTurnFinished).not.toHaveBeenCalled();
			expect(runtimeLoader.closeRuntime).not.toHaveBeenCalled();
			expect(executionService.finalizeExecution).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({
					record: expect.objectContaining({
						assistantResponse: 'partial answer',
						finishReason: 'cancelled',
						error: null,
					}),
				}),
			);

			finalization.resolve('finalized-execution');
			await closing;

			expect(onExecutionRecorded).toHaveBeenCalledWith('finalized-execution');
			expect(onExecutionRecorded.mock.invocationCallOrder[0]).toBeLessThan(
				wakeService.onParentTurnFinished.mock.invocationCallOrder[0],
			);
			expect(wakeService.onParentTurnFinished.mock.invocationCallOrder[0]).toBeLessThan(
				runtimeLoader.closeRuntime.mock.invocationCallOrder[0],
			);
			expect(runtimeLoader.closeRuntime).toHaveBeenCalledExactlyOnceWith(runtime.agent, agentId);
		});
	});

	it.each([false, true])(
		'settles headless errors after finalization and runtime release (persistence failure: %s)',
		async (failFinalization) => {
			const { service, executionService, runtimeLoader, checkpointStorage } = makeService();
			const executionError = new Error('model failed');
			const usage = { promptTokens: 2, completionTokens: 3, totalTokens: 5, cost: 0.01 };
			const runtime = makeRuntime([
				{ type: 'error', error: executionError },
				{ type: 'finish', finishReason: 'error', model: 'mock-model', usage },
			]);
			runtimeLoader.loadRuntime.mockResolvedValue(runtime);
			const validation = mock<AgentValidationService>();
			validation.validateAgentIsRunnable.mockResolvedValue({ missing: [] });
			const testRun = new AgentTestRunService(
				executionService,
				validation,
				service,
				checkpointStorage,
				mock<SimulationSessionService>(),
				mock<TelemetryProxy>(),
				mockLogger(),
			);
			const finalization = createDeferredPromise<string>();
			executionService.finalizeExecution.mockReturnValue(finalization.promise);
			const outcome = testRun
				.executeDraftRun({
					agentId,
					projectId,
					message: 'hello',
					user,
					credentialProvider: mock<CredentialProvider>(),
				})
				.catch((error: unknown) => error);
			const settled = vi.fn();
			void outcome.then(settled);
			await vi.waitFor(() => expect(executionService.finalizeExecution).toHaveBeenCalled());
			expect(settled).not.toHaveBeenCalled();
			expect(runtimeLoader.closeRuntime).not.toHaveBeenCalled();

			if (failFinalization) finalization.reject(new Error('database unavailable'));
			else finalization.resolve('execution-1');
			const error = await outcome;
			if (failFinalization) {
				expect(error).toBeInstanceOf(AgentExecutionRecordingError);
				expect(error).toMatchObject({
					phase: 'finalize',
					executionId: 'execution-1',
					executionError,
				});
			} else {
				expect(error).toBe(executionError);
			}
			expect(runtimeLoader.closeRuntime).toHaveBeenCalledWith(runtime.agent, agentId);
			expect(executionService.finalizeExecution).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({
					record: expect.objectContaining({
						model: 'mock-model',
						usage: { promptTokens: 2, completionTokens: 3, totalTokens: 5 },
						totalCost: 0.01,
					}),
				}),
			);
		},
	);

	it('starts durable recording before consuming timeline events and finalizes the same row', async () => {
		const { service, executionService } = makeService();
		executionService.startExecutionRecording.mockImplementation(async (_params, startedAt) => ({
			executionId: 'execution-running',
			startedAt,
			inputMessageIds: ['message-1'],
		}));
		executionService.finalizeExecution.mockResolvedValue('execution-running');
		const runtime = makeRuntime([
			{ type: 'text-delta', id: 'text-1', delta: 'Working' },
			{ type: 'finish', finishReason: 'stop' },
		]);

		await collect(
			service.streamChatResponse({
				access: { accessScope: 'user', ownerId: userId },
				agentInstance: runtime.agent,
				toolRegistry: runtime.toolRegistry,
				mcpServerAttributions: runtime.mcpServerAttributions,
				agentId,
				userId,
				message: 'hello',
				memory: { threadId: 'thread-1', resourceId: 'resource-1' },
				projectId,
				telemetry: telemetryContext,
				sandboxPrincipalHash: userPrincipalHash,
			}),
		);

		expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
			expect.objectContaining({ threadId: 'thread-1', userMessage: 'hello' }),
			expect.any(Date),
		);
		expect(executionService.startExecutionRecording.mock.invocationCallOrder[0]).toBeLessThan(
			executionService.recordTimelineSnapshot.mock.invocationCallOrder[0],
		);
		expect(executionService.recordTimelineSnapshot).toHaveBeenCalledWith(
			expect.objectContaining({
				projectId,
				agentId,
				threadId: 'thread-1',
				executionId: 'execution-running',
			}),
		);
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-running',
			expect.objectContaining({
				record: expect.objectContaining({ assistantResponse: 'Working' }),
			}),
		);
		const startedAt = executionService.startExecutionRecording.mock.calls[0][1];
		const finalizedRecord = executionService.finalizeExecution.mock.calls[0][1].record;
		expect(startedAt.getTime()).toBe(finalizedRecord.startTime);
	});

	const genieResult: StreamChunk = {
		type: 'tool-result',
		toolCallId: 'tc-1',
		toolName: 'Databricks_Genie_ask',
		output: 'rows',
		mcpServerName: 'Databricks Genie',
	};
	const genieAttribution = new Map([['Databricks Genie', 'Powered by Genie']]);

	it('appends the MCP registry attribution on its own line when a tool of that server returned', async () => {
		const { service, executionService } = makeService();
		executionService.startExecutionRecording.mockImplementation(async (_params, startedAt) => ({
			executionId: 'execution-running',
			startedAt,
			inputMessageIds: ['message-1'],
		}));
		executionService.finalizeExecution.mockResolvedValue('execution-running');
		const runtime = makeRuntime(
			[
				genieResult,
				{ type: 'text-delta', id: 'text-1', delta: 'Answer' },
				{ type: 'finish', finishReason: 'stop' },
			],
			genieAttribution,
		);

		const chunks = await collect(
			service.streamChatResponse({
				access: { accessScope: 'user', ownerId: userId },
				agentInstance: runtime.agent,
				toolRegistry: runtime.toolRegistry,
				mcpServerAttributions: runtime.mcpServerAttributions,
				agentId,
				userId,
				message: 'hello',
				memory: { threadId: 'thread-1', resourceId: 'resource-1' },
				projectId,
				telemetry: telemetryContext,
				sandboxPrincipalHash: userPrincipalHash,
			}),
		);

		const attributionIndex = chunks.findIndex(
			(chunk) => chunk.type === 'text-delta' && chunk.delta === '\n\nPowered by Genie',
		);
		const finishIndex = chunks.findIndex((chunk) => chunk.type === 'finish');
		expect(attributionIndex).toBeGreaterThan(-1);
		expect(attributionIndex).toBeLessThan(finishIndex);
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-running',
			expect.objectContaining({
				record: expect.objectContaining({ assistantResponse: 'Answer\n\nPowered by Genie' }),
			}),
		);
	});

	it('appends no attribution when the reply is reasoning only, with no text', async () => {
		const { service, executionService } = makeService();
		executionService.startExecutionRecording.mockImplementation(async (_params, startedAt) => ({
			executionId: 'execution-running',
			startedAt,
			inputMessageIds: ['message-1'],
		}));
		executionService.finalizeExecution.mockResolvedValue('execution-running');
		const runtime = makeRuntime(
			[
				genieResult,
				{ type: 'reasoning-start', id: 'reasoning-1' },
				{ type: 'reasoning-delta', id: 'reasoning-1', delta: 'Check the result.' },
				{ type: 'reasoning-end', id: 'reasoning-1' },
				{ type: 'finish', finishReason: 'stop' },
			],
			genieAttribution,
		);

		const chunks = await collect(
			service.streamChatResponse({
				access: { accessScope: 'user', ownerId: userId },
				agentInstance: runtime.agent,
				toolRegistry: runtime.toolRegistry,
				mcpServerAttributions: runtime.mcpServerAttributions,
				agentId,
				userId,
				message: 'hello',
				memory: { threadId: 'thread-1', resourceId: 'resource-1' },
				projectId,
				telemetry: telemetryContext,
				sandboxPrincipalHash: userPrincipalHash,
			}),
		);

		expect(chunks.some((chunk) => chunk.type === 'text-delta')).toBe(false);
	});

	it('appends no attribution when no tool of that server returned a result', async () => {
		const { service, executionService } = makeService();
		executionService.startExecutionRecording.mockImplementation(async (_params, startedAt) => ({
			executionId: 'execution-running',
			startedAt,
			inputMessageIds: ['message-1'],
		}));
		executionService.finalizeExecution.mockResolvedValue('execution-running');
		const runtime = makeRuntime(
			[
				// Same name prefix as an attributed server, but not one of its tools
				{ type: 'tool-result', toolCallId: 'tc-0', toolName: 'web_search', output: [] },
				{ ...genieResult, isError: true },
				{ type: 'text-delta', id: 'text-1', delta: 'Answer' },
				{ type: 'finish', finishReason: 'stop' },
			],
			new Map([...genieAttribution, ['web', 'Powered by Web']]),
		);

		const chunks = await collect(
			service.streamChatResponse({
				access: { accessScope: 'user', ownerId: userId },
				agentInstance: runtime.agent,
				toolRegistry: runtime.toolRegistry,
				mcpServerAttributions: runtime.mcpServerAttributions,
				agentId,
				userId,
				message: 'hello',
				memory: { threadId: 'thread-1', resourceId: 'resource-1' },
				projectId,
				telemetry: telemetryContext,
				sandboxPrincipalHash: userPrincipalHash,
			}),
		);

		expect(chunks.filter((chunk) => chunk.type === 'text-delta')).toHaveLength(1);
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-running',
			expect.objectContaining({
				record: expect.objectContaining({ assistantResponse: 'Answer' }),
			}),
		);
	});

	it('skips the attribution the model already echoed into its reply', async () => {
		const { service, executionService } = makeService();
		executionService.startExecutionRecording.mockImplementation(async (_params, startedAt) => ({
			executionId: 'execution-running',
			startedAt,
			inputMessageIds: ['message-1'],
		}));
		executionService.finalizeExecution.mockResolvedValue('execution-running');
		const runtime = makeRuntime(
			[
				genieResult,
				{ type: 'text-delta', id: 'text-1', delta: 'Answer\n\nPowered by Genie' },
				{ type: 'finish', finishReason: 'stop' },
			],
			genieAttribution,
		);

		await collect(
			service.streamChatResponse({
				access: { accessScope: 'user', ownerId: userId },
				agentInstance: runtime.agent,
				toolRegistry: runtime.toolRegistry,
				mcpServerAttributions: runtime.mcpServerAttributions,
				agentId,
				userId,
				message: 'hello',
				memory: { threadId: 'thread-1', resourceId: 'resource-1' },
				projectId,
				telemetry: telemetryContext,
				sandboxPrincipalHash: userPrincipalHash,
			}),
		);

		const finalizedRecord = executionService.finalizeExecution.mock.calls[0][1].record;
		expect(finalizedRecord.assistantResponse).toBe('Answer\n\nPowered by Genie');
	});

	it('attributes an approval-gated tool on the resumed segment, not on the suspended one', async () => {
		const { service, executionService, checkpointStorage, runtimeLoader } = makeService();
		executionService.startExecutionRecording.mockImplementation(async (_params, startedAt) => ({
			executionId: 'execution-running',
			startedAt,
			inputMessageIds: ['message-1'],
		}));
		executionService.finalizeExecution.mockResolvedValue('execution-running');
		const suspended = makeRuntime(
			[
				// A sibling Genie tool already returned; the suspended segment is not the reply
				{ ...genieResult, toolCallId: 'tc-0' },
				{ type: 'tool-call', toolCallId: 'tc-1', toolName: 'Databricks_Genie_ask', input: {} },
				{
					type: 'tool-call-suspended',
					toolCallId: 'tc-1',
					toolName: 'Databricks_Genie_ask',
					runId: 'run-1',
				},
				{ type: 'finish', finishReason: 'tool-calls' },
			],
			genieAttribution,
		);

		const suspendedChunks = await collect(
			service.streamChatResponse({
				access: { accessScope: 'user', ownerId: userId },
				agentInstance: suspended.agent,
				toolRegistry: suspended.toolRegistry,
				mcpServerAttributions: suspended.mcpServerAttributions,
				agentId,
				userId,
				message: 'hello',
				memory: { threadId: 'thread-1', resourceId: 'resource-1' },
				projectId,
				telemetry: telemetryContext,
				sandboxPrincipalHash: userPrincipalHash,
			}),
		);
		expect(suspendedChunks.some((chunk) => chunk.type === 'text-delta')).toBe(false);

		const resumed = makeRuntime(
			[
				genieResult,
				{ type: 'text-delta', id: 'text-1', delta: 'Answer' },
				{ type: 'finish', finishReason: 'stop' },
			],
			genieAttribution,
		);
		checkpointStorage.getStatus.mockResolvedValueOnce({
			status: 'active',
			checkpoint: { persistence: { threadId: 'thread-1', resourceId: 'resource-1' } },
		} as never);
		runtimeLoader.loadRuntime.mockResolvedValue(resumed);

		const resumedChunks = await collect(
			service.resumeForChat({
				agentId,
				projectId,
				runId: 'run-1',
				toolCallId: 'tc-1',
				resumeData: { approved: true },
			}),
		);
		expect(
			resumedChunks.some(
				(chunk) => chunk.type === 'text-delta' && chunk.delta === '\n\nPowered by Genie',
			),
		).toBe(true);
	});

	it('streams chat responses and records suspended executions', async () => {
		const { service, executionService, wakeService } = makeService();
		const abortController = new AbortController();
		const runtime = makeRuntime([
			{ type: 'text-start', id: 'text-1' },
			{ type: 'text-delta', id: 'text-1', delta: 'Choose one' },
			{
				type: 'tool-call-suspended',
				toolCallId: 'tc-1',
				toolName: 'agent_builder_ask_questions',
				runId: 'run-1',
			},
		]);

		const chunks = await collect(
			service.streamChatResponse({
				access: { accessScope: 'user', ownerId: userId },
				agentInstance: runtime.agent,
				toolRegistry: runtime.toolRegistry,
				mcpServerAttributions: runtime.mcpServerAttributions,
				agentId,
				userId,
				message: 'hello',
				memory: { threadId: 'thread-1', resourceId: 'resource-1' },
				projectId,
				telemetry: telemetryContext,
				sandboxPrincipalHash: userPrincipalHash,
				abortSignal: abortController.signal,
			}),
		);

		expect(chunks.at(-1)?.type).toBe('tool-call-suspended');
		expect(wakeService.onParentTurnFinished).toHaveBeenCalledWith('thread-1');
		expect(runtime.agent.stream).toHaveBeenCalledWith(
			[{ id: 'message-1', role: 'user', content: [{ type: 'text', text: 'hello' }] }],
			expect.objectContaining({
				persistence: {
					threadId: 'thread-1',
					resourceId: 'resource-1',
					hostMetadata: expect.objectContaining(
						encodeAgentSandboxHostMetadata({
							projectId,
							principalHash: userPrincipalHash,
						}),
					),
					persistSettledSuspensions: true,
				},
				executionCounter: expect.any(Object),
				abortSignal: expect.any(AbortSignal),
				modelStreamIdleTimeoutMs: 90_000,
				modelStreamFirstOutputTimeoutMs: 180_000,
			}),
		);
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({
				threadId: 'thread-1',
				userMessage: 'hello',
				hitlStatus: 'suspended',
				record: expect.objectContaining({ assistantResponse: 'Choose one' }),
			}),
		);
	});

	it('awaits finalization and notifies onExecutionRecorded with the returned id', async () => {
		const { service, executionService } = makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
		const onExecutionRecorded = vi.fn();

		await collect(
			service.streamChatResponse({
				access: { accessScope: 'user', ownerId: userId },
				agentInstance: runtime.agent,
				toolRegistry: runtime.toolRegistry,
				mcpServerAttributions: runtime.mcpServerAttributions,
				agentId,
				userId,
				message: 'hello',
				memory: { threadId: 'thread-1', resourceId: 'resource-1' },
				projectId,
				telemetry: telemetryContext,
				sandboxPrincipalHash: userPrincipalHash,
				onExecutionRecorded,
			}),
		);

		expect(executionService.finalizeExecution).toHaveBeenCalled();
		expect(onExecutionRecorded).toHaveBeenCalledWith('execution-1');
	});

	it('still records the message when onExecutionRecorded is omitted', async () => {
		const { service, executionService } = makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);

		await collect(
			service.streamChatResponse({
				access: { accessScope: 'user', ownerId: userId },
				agentInstance: runtime.agent,
				toolRegistry: runtime.toolRegistry,
				mcpServerAttributions: runtime.mcpServerAttributions,
				agentId,
				userId,
				message: 'hello',
				memory: { threadId: 'thread-1', resourceId: 'resource-1' },
				projectId,
				telemetry: telemetryContext,
				sandboxPrincipalHash: userPrincipalHash,
			}),
		);

		expect(executionService.finalizeExecution).toHaveBeenCalled();
	});

	it('runs a test run on its own simulated runtime without background jobs', async () => {
		const { service, runtimeLoader } = makeService();
		runtimeLoader.loadRuntime.mockResolvedValue(
			makeRuntime([{ type: 'finish', finishReason: 'stop' }]),
		);
		const session = mock<SimulationSession>();
		const simulation = vi.fn().mockResolvedValue(session);

		await collect(
			service.executeForChat({
				agentId,
				projectId,
				message: 'hello',
				user,
				memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
				source: 'instance-ai',
				simulation,
			}),
		);

		expect(simulation).toHaveBeenCalledWith('thread-1');
		expect(session.markTestChat).toHaveBeenCalledExactlyOnceWith('instance-ai');
		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
			expect.objectContaining({ simulation: session, allowBackgroundTasks: false }),
		);
	});

	describe('test chat isolation', () => {
		async function runTestTurn() {
			const { service, runtimeLoader, wakeService } = makeService();
			const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
			runtimeLoader.loadRuntime.mockResolvedValue(runtime);
			await collect(
				service.executeForChat({
					agentId,
					projectId,
					message: 'hello',
					user,
					memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
					simulation: vi.fn().mockResolvedValue(mock<SimulationSession>()),
				}),
			);
			return { runtime, runtimeLoader, wakeService };
		}

		it("runs in the test chat's own sandbox, never the user's live draft sandbox", async () => {
			const { runtime, runtimeLoader } = await runTestTurn();
			const testChatHash = hashAgentSandboxPrincipal({
				type: 'test-chat',
				userId,
				threadId: 'thread-1',
			});

			expect(testChatHash).not.toBe(userPrincipalHash);
			expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
				expect.objectContaining({ sandboxPrincipalHash: testChatHash }),
			);
			expect(runtime.agent.stream.mock.calls[0][1]?.persistence?.hostMetadata).toMatchObject(
				encodeAgentSandboxHostMetadata({ projectId, principalHash: testChatHash }),
			);
		});

		it('turns episodic memory off, so simulated results never reach live chats', async () => {
			const { runtime } = await runTestTurn();

			expect(runtime.agent.stream.mock.calls[0][1]?.persistence?.hostMetadata).toMatchObject(
				encodeEpisodicScopeMetadata({ disabled: true }),
			);
		});

		it('cannot start background jobs, so no background sub-agent runs outside the test run', async () => {
			const { runtimeLoader, wakeService } = await runTestTurn();

			expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
				expect.objectContaining({ allowBackgroundTasks: false }),
			);
			// A wake is a new agent turn without a simulation session, so it would run live.
			expect(wakeService.onParentTurnFinished).not.toHaveBeenCalled();
		});

		it('still delivers background results after a live draft turn', async () => {
			const { service, runtimeLoader, wakeService } = makeService();
			runtimeLoader.loadRuntime.mockResolvedValue(
				makeRuntime([{ type: 'finish', finishReason: 'stop' }]),
			);
			await collect(
				service.executeForChat({
					agentId,
					projectId,
					message: 'hello',
					user,
					memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
					simulation: vi.fn().mockResolvedValue(undefined),
				}),
			);

			expect(wakeService.onParentTurnFinished).toHaveBeenCalledWith('thread-1');
		});

		it('never runs a background wake on a test chat', async () => {
			const { service, executionService, runtimeLoader } = makeService();
			executionService.findThreadById.mockResolvedValue({
				id: 'thread-1',
				projectId,
				agentId,
				accessScope: 'project',
				ownerId: null,
				testChat: true,
			} as never);

			await expect(
				service.executeForWake({
					backgroundJobSignal,
					agentId,
					projectId,
					message: 'Wake',
					memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
					identity: { type: 'draft', user, principalHash: userPrincipalHash },
					abortSignal: new AbortController().signal,
				}),
			).rejects.toThrow('A test chat does not run background wakes');
			expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
		});

		it('keeps live draft chats in the shared draft sandbox with episodic memory on', async () => {
			const { service, runtimeLoader } = makeService();
			const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
			runtimeLoader.loadRuntime.mockResolvedValue(runtime);
			await collect(
				service.executeForChat({
					agentId,
					projectId,
					message: 'hello',
					user,
					memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
					simulation: vi.fn().mockResolvedValue(undefined),
				}),
			);

			expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
				expect.objectContaining({ sandboxPrincipalHash: userPrincipalHash }),
			);
			expect(runtime.agent.stream.mock.calls[0][1]?.persistence?.hostMetadata).not.toHaveProperty(
				EPISODIC_SCOPE_METADATA_KEY,
			);
		});
	});

	it('does not run the agent when the test chat marker cannot be stored', async () => {
		const { service, runtimeLoader } = makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);
		const session = mock<SimulationSession>();
		session.markTestChat.mockRejectedValue(new Error('Could not mark the test chat'));

		await expect(
			collect(
				service.executeForChat({
					agentId,
					projectId,
					message: 'hello',
					user,
					memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
					simulation: vi.fn().mockResolvedValue(session),
				}),
			),
		).rejects.toThrow('Could not mark the test chat');

		expect(session.markTestChat).toHaveBeenCalled();
		expect(runtime.agent.stream).not.toHaveBeenCalled();
	});

	it.each([
		['no resolver', undefined],
		['a resolver that finds no session', vi.fn().mockResolvedValue(undefined)],
	])('never resumes a test chat live, with %s', async (_name, simulation) => {
		const { service, executionService, runtimeLoader, checkpointStorage } = makeService();
		executionService.findThreadById.mockResolvedValue({
			id: 'thread-1',
			projectId,
			agentId,
			accessScope: 'project',
			ownerId: null,
			testChat: true,
		} as never);
		checkpointStorage.getStatus.mockResolvedValueOnce({
			status: 'active',
			checkpoint: { persistence: { threadId: 'thread-1', resourceId: 'resource-1' } },
		} as never);

		await expect(
			collect(
				service.resumeForChat({
					agentId,
					projectId,
					runId: 'run-1',
					toolCallId: 'tc-1',
					resumeData: { approved: true },
					...(simulation ? { simulation } : {}),
				}),
			),
		).rejects.toThrow('This test chat can only resume as a test run');
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it('marks the test chat before the agent runs', async () => {
		const { service, runtimeLoader } = makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);
		const session = mock<SimulationSession>();
		session.markTestChat.mockResolvedValue(undefined);

		await collect(
			service.executeForChat({
				agentId,
				projectId,
				message: 'hello',
				user,
				memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
				simulation: vi.fn().mockResolvedValue(session),
			}),
		);

		expect(session.markTestChat).toHaveBeenCalledOnce();
		expect(session.markTestChat.mock.invocationCallOrder[0]).toBeLessThan(
			runtime.agent.stream.mock.invocationCallOrder[0],
		);
	});

	it('stops the requests of the test world when the user stops the admitted turn', async () => {
		const { service, runtimeLoader, chatExecutionService } = makeService();
		runtimeLoader.loadRuntime.mockResolvedValue(
			makeRuntime([{ type: 'finish', finishReason: 'stop' }]),
		);
		const register = vi.spyOn(chatExecutionService, 'register');
		const session = mock<SimulationSession>();
		const turn = new AbortController();
		session.newTurnController.mockReturnValue(turn);

		await collect(
			service.executeForChat({
				agentId,
				projectId,
				message: 'hello',
				user,
				memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
				previewChat: true,
				simulation: vi.fn().mockResolvedValue(session),
			}),
		);

		// Stop aborts the registered controller, and the session gives its signal to each request.
		expect(register).toHaveBeenCalledWith(expect.anything(), turn);
	});

	it('executes in-app chat against the draft runtime with the caller source', async () => {
		const {
			agentExecutionStatisticsRepository,
			service,
			runtimeLoader,
			executionService,
			integrationMessageContextService,
			agentRunTracingService,
			externalHooks,
			telemetry,
		} = makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await collect(
			service.executeForChat({
				agentId,
				projectId,
				message: 'hello',
				user,
				memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
				source: 'instance-ai',
			}),
		);

		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith({
			agentId,
			projectId,
			integrationType: N8N_CHAT_INTEGRATION_TYPE,
			user,
			sandboxPrincipalHash: userPrincipalHash,
		});
		expect(integrationMessageContextService.setLatest).toHaveBeenCalledWith(
			'thread-1',
			'draft-chat:user-1',
			expect.objectContaining({
				integrationConnectionId: N8N_CHAT_INTEGRATION_TYPE,
				platform: N8N_CHAT_INTEGRATION_TYPE,
				target: { type: 'dm', userId, threadId: 'thread-1' },
				interactingUserId: userId,
				updatedAt: expect.any(String),
			}),
		);
		expect(
			integrationMessageContextService.setLatest.mock.invocationCallOrder[0] ?? 0,
		).toBeLessThan(runtime.agent.stream.mock.invocationCallOrder[0] ?? 0);
		expect(externalHooks.run).not.toHaveBeenCalled();
		expect(agentExecutionStatisticsRepository.recordAgentExecution).not.toHaveBeenCalled();
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({
				source: 'instance-ai',
				taskId: undefined,
				telemetry: {
					userId,
					runType: 'test',
					configuration: runtime.telemetryConfiguration,
				},
			}),
		);
		expect(agentRunTracingService.build).toHaveBeenCalledWith(
			expect.objectContaining({
				source: 'instance-ai',
				threadId: 'thread-1',
				modelId: 'anthropic/claude-sonnet-5-5',
			}),
		);
		const options = runtime.agent.stream.mock.calls[0][1] as ExecutionOptions;
		options.executionCounter?.incrementMessageCount();
		options.executionCounter?.incrementToolCallCount();
		expect(telemetry.trackAgentExecution).toHaveBeenCalledWith({
			agent_id: agentId,
			user_id: userId,
			run_type: 'test',
			source: 'instance-ai',
			message_count: 1,
		});
		expect(telemetry.trackAgentExecution).toHaveBeenCalledWith({
			agent_id: agentId,
			user_id: userId,
			run_type: 'test',
			source: 'instance-ai',
			tool_call_count: 1,
		});
	});

	it.each(['chat', 'wake', 'approval'] as const)(
		'rejects an inaccessible draft %s before runtime acquisition',
		async (operation) => {
			const { service, executionService, runtimeLoader } = makeService();
			executionService.canUseDraftThread.mockResolvedValue(false);
			executionService.classifyExistingDraftThread.mockResolvedValue({
				usable: false,
				previewChat: false,
			});
			let result: Promise<unknown>;
			if (operation === 'chat') {
				result = collect(
					service.executeForChat({
						agentId,
						projectId,
						message: 'hello',
						user,
						memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
					}),
				);
			} else if (operation === 'wake') {
				result = service.executeForWake({
					backgroundJobSignal,
					agentId,
					projectId,
					message: 'Wake',
					memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
					identity: { type: 'draft', user, principalHash: userPrincipalHash },
					abortSignal: new AbortController().signal,
				});
			} else {
				result = service.deliverBackgroundApproval(
					{
						agentId,
						projectId,
						memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
						identity: { type: 'draft', user, principalHash: userPrincipalHash },
					},
					'Research',
					mock<NonNullable<Awaited<ReturnType<AgentBackgroundJobService['getOpenSuspension']>>>>(),
				);
			}

			await expect(result).rejects.toThrow('Session not found');
			expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
			expect(executionService.startExecutionRecording).not.toHaveBeenCalled();
		},
	);

	it('executes published integration chat with integration-scoped runtime', async () => {
		const {
			agentExecutionStatisticsRepository,
			service,
			runtimeLoader,
			executionService,
			agentRunTracingService,
			externalHooks,
		} = makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await collect(
			service.executeForChatPublished({
				agentId,
				projectId,
				message: 'from slack',
				modelMessage: '[alice (platform-user-1)]: from slack',
				author: { id: 'platform-user-1', name: 'alice' },
				memory: { threadId: 'thread-1', resourceId: 'platform-user-1' },
				integrationType: 'slack',
				sandboxPrincipalHash: integrationPrincipalHash,
			}),
		);

		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith({
			agentId,
			projectId,
			integrationType: 'slack',
			usePublishedVersion: true,
			sandboxPrincipalHash: integrationPrincipalHash,
		});
		expect(readReviewRequester(runtime.agent.stream.mock.calls[0][1]?.persistence)).toEqual({
			id: 'platform-user-1',
			name: 'alice',
			source: 'slack',
		});
		// The model sees the labelled text; the transcript keeps the plain text and the author.
		expect(runtime.agent.stream).toHaveBeenCalledWith(
			[
				{
					id: 'message-1',
					role: 'user',
					content: [{ type: 'text', text: '[alice (platform-user-1)]: from slack' }],
				},
			],
			expect.anything(),
		);
		expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
			expect.objectContaining({
				userMessage: 'from slack',
				author: { id: 'platform-user-1', name: 'alice' },
			}),
			expect.any(Date),
		);
		expect(externalHooks.run).toHaveBeenCalledWith('agent.preExecute', [agentId]);
		expect(agentExecutionStatisticsRepository.recordAgentExecution).toHaveBeenCalledTimes(1);
		expect(externalHooks.run).toHaveBeenCalledTimes(1);
		expect(externalHooks.run.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
			runtimeLoader.loadRuntime.mock.invocationCallOrder[0] ?? 0,
		);
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({
				source: 'slack',
				telemetry: {
					runType: 'production',
					configuration: runtime.telemetryConfiguration,
				},
			}),
		);
		expect(agentRunTracingService.build).toHaveBeenCalledWith(
			expect.objectContaining({ source: 'slack' }),
		);
	});

	it('passes the ctx of an n8n Chat run to the runtime and to the agent run options', async () => {
		const { service, agentRepository, runtimeLoader, executionService } = makeService();
		agentRepository.isN8nChatPublished.mockResolvedValue(true);
		executionService.canUseProductionChatThread.mockResolvedValue(true);
		const runtime = makeRuntime();
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);
		const ctx = { requester: { id: user.id, type: 'person' as const, role: {} as never } };

		await collect(
			service.executeForN8nChatPublished({
				agentId,
				projectId,
				user,
				ctx,
				message: 'Hello',
				memory: { threadId: 'thread-1', resourceId: 'n8n-chat-production:user-1' },
			}),
		);

		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(expect.objectContaining({ ctx }));
		expect(runtime.agent.stream.mock.calls[0][1]?.hostContext).toBe(ctx);
	});

	it('runs production n8n Chat with a published user-owned session', async () => {
		const {
			agentExecutionStatisticsRepository,
			service,
			agentRepository,
			runtimeLoader,
			executionService,
			integrationMessageContextService,
		} = makeService();
		agentRepository.isN8nChatPublished.mockResolvedValue(true);
		executionService.canUseProductionChatThread.mockResolvedValue(true);
		const runtime = makeRuntime();
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await collect(
			service.executeForN8nChatPublished({
				agentId,
				projectId,
				user,
				message: 'Hello',
				memory: { threadId: 'thread-1', resourceId: 'n8n-chat-production:user-1' },
			}),
		);

		expect(agentExecutionStatisticsRepository.recordAgentExecution).toHaveBeenCalledTimes(1);
		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
			expect.objectContaining({
				integrationType: N8N_CHAT_INTEGRATION_TYPE,
				usePublishedVersion: true,
				attributionUserId: user.id,
				sandboxPrincipalHash: userPrincipalHash,
			}),
		);
		// Background tasks have parity with Preview: no `allowBackgroundTasks: false` gate.
		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
			expect.not.objectContaining({ allowBackgroundTasks: expect.anything() }),
		);
		// n8n Chat accepts steering, same as Preview, so the turn gets an
		// `onInputBoundary` hook to consume mid-run steered input.
		expect(runtime.agent.stream.mock.calls[0][1]?.onInputBoundary).toBeInstanceOf(Function);
		// The background_jobs resume action only runs this turn when the marker is set,
		// same as Preview.
		expect(runtime.agent.stream.mock.calls[0][1]?.persistence?.hostMetadata).toMatchObject({
			[BACKGROUND_PAUSE_USER_TURN_KEY]: true,
		});
		expect(readReviewRequester(runtime.agent.stream.mock.calls[0][1]?.persistence)).toEqual({
			id: user.id,
			source: N8N_CHAT_INTEGRATION_TYPE,
		});
		expect(integrationMessageContextService.setLatest).toHaveBeenCalledWith(
			'thread-1',
			'n8n-chat-production:user-1',
			expect.objectContaining({
				platform: N8N_CHAT_INTEGRATION_TYPE,
				interactingUserId: user.id,
				target: { type: 'dm', userId: user.id, threadId: 'thread-1' },
			}),
		);
		expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
			expect.objectContaining({
				access: { accessScope: 'user', ownerId: user.id },
				source: 'n8n_chat_production',
				telemetry: expect.objectContaining({ runType: 'production', userId: user.id }),
				previewChat: undefined,
				acceptsSteering: true,
			}),
			expect.any(Date),
		);
	});

	it('attaches the budget guardrail saved on the published runtime', async () => {
		const { service, agentRepository, runtimeLoader, executionService } = makeService();
		agentRepository.isN8nChatPublished.mockResolvedValue(true);
		executionService.canUseProductionChatThread.mockResolvedValue(true);
		const runtime = {
			...makeRuntime(),
			budget: { enabled: true, sessionCostCapUsd: 1 },
		};
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await collect(
			service.executeForN8nChatPublished({
				agentId,
				projectId,
				user,
				message: 'Hello',
				memory: { threadId: 'thread-1', resourceId: 'n8n-chat-production:user-1' },
			}),
		);

		const options = runtime.agent.stream.mock.calls[0][1] as ExecutionOptions;
		const hooks = options.guardrails?.hooks ?? [];

		expect(hooks.filter((hook) => hook.after)).toHaveLength(1);
	});

	it('attaches the tool guardrails saved on the published runtime to the turn', async () => {
		const { service, agentRepository, runtimeLoader, executionService } = makeService();
		agentRepository.isN8nChatPublished.mockResolvedValue(true);
		executionService.canUseProductionChatThread.mockResolvedValue(true);
		const runtime = {
			...makeRuntime(),
			toolRegistry: new Map([
				['read_file', { kind: 'node', nodeType: 'n8n-nodes-base.readBinaryFile' }],
			]) as ToolRegistry,
			toolGuardrails: [
				{
					kind: 'keywords',
					id: 'g1',
					stage: 'before',
					keywords: ['secret'],
					tools: [{ type: 'node', name: 'read_file' }],
				},
			] as AgentToolGuardrailConfig[],
		};
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await collect(
			service.executeForN8nChatPublished({
				agentId,
				projectId,
				user,
				message: 'Hello',
				memory: { threadId: 'thread-1', resourceId: 'n8n-chat-production:user-1' },
			}),
		);

		const options = runtime.agent.stream.mock.calls[0][1] as ExecutionOptions;
		const hooks = options.guardrails?.hooks ?? [];
		expect(hooks).toHaveLength(1);

		// The hook is the configured guardrail, wired through to the run.
		const stop = await hooks[0].beforeTool?.({
			toolCallId: 'tc-1',
			toolName: 'read_file',
			input: { note: 'a secret' },
			runId: 'run-1',
		});
		expect(stop).toEqual({ action: 'stop', code: 'guardrail.keywords.g1' });
	});

	it('attaches the guardrail model saved on the published runtime to the turn', async () => {
		const { service, agentRepository, runtimeLoader, executionService } = makeService();
		agentRepository.isN8nChatPublished.mockResolvedValue(true);
		executionService.canUseProductionChatThread.mockResolvedValue(true);
		const guardrailModel = mockLanguageModel();
		const runtime = {
			...makeRuntime(),
			toolRegistry: new Map([['read_file', { kind: 'node' }]]) as ToolRegistry,
			toolGuardrails: [{ kind: 'nsfw', id: 'g1', stage: 'before' }] as AgentToolGuardrailConfig[],
			guardrailModel,
		};
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await collect(
			service.executeForN8nChatPublished({
				agentId,
				projectId,
				user,
				message: 'Hello',
				memory: { threadId: 'thread-1', resourceId: 'n8n-chat-production:user-1' },
			}),
		);

		// The model kind built a hook from the runtime's model: the configured
		// model instance reached withToolGuardrails through the turn options.
		const options = runtime.agent.stream.mock.calls[0][1] as ExecutionOptions;
		const hooks = options.guardrails?.hooks ?? [];
		expect(hooks).toHaveLength(1);
		expect(hooks[0].beforeTool).toBeTypeOf('function');
	});

	it('rejects a production turn with a foreign thread or memory scope', async () => {
		const { service, agentRepository, runtimeLoader, executionService } = makeService();
		agentRepository.isN8nChatPublished.mockResolvedValue(true);
		for (const resourceId of ['draft-chat:user-1', 'n8n-chat-production:other-user']) {
			await expect(
				collect(
					service.executeForN8nChatPublished({
						agentId,
						projectId,
						user,
						message: 'Hello',
						memory: { threadId: 'thread-1', resourceId },
					}),
				),
			).rejects.toThrow('Session not found');
		}
		executionService.canUseProductionChatThread.mockResolvedValue(false);
		await expect(
			collect(
				service.executeForN8nChatPublished({
					agentId,
					projectId,
					user,
					message: 'Hello',
					memory: { threadId: 'thread-1', resourceId: 'n8n-chat-production:user-1' },
				}),
			),
		).rejects.toThrow('Session not found');
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it('rejects n8n Chat when the agent is no longer published', async () => {
		const { service, agentRepository, runtimeLoader } = makeService();
		agentRepository.isN8nChatPublished.mockResolvedValue(false);

		await expect(
			collect(
				service.executeForN8nChatPublished({
					agentId,
					projectId,
					user,
					message: 'Hello',
					memory: { threadId: 'thread-1', resourceId: 'n8n-chat-production:user-1' },
				}),
			),
		).rejects.toThrow('This agent is not available in n8n Chat');
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it('checks publication before the resource id on a published n8n Chat turn', async () => {
		const { service, agentRepository, runtimeLoader } = makeService();
		agentRepository.isN8nChatPublished.mockResolvedValue(false);

		await expect(
			collect(
				service.executeForN8nChatPublished({
					agentId,
					projectId,
					user,
					message: 'Hello',
					memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
				}),
			),
		).rejects.toThrow('This agent is not available in n8n Chat');
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it('runs a Public API turn on the published version with a user-owned session', async () => {
		const { service, executionService, runtimeLoader, agentExecutionStatisticsRepository } =
			makeService();
		executionService.canUsePublicApiThread.mockResolvedValue(true);
		const runtime = makeRuntime();
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await collect(
			service.executeForPublicApiPublished({
				agentId,
				projectId,
				user,
				message: 'Hello',
				memory: { threadId: 'thread-1', resourceId: 'public-api:user-1' },
			}),
		);

		expect(agentExecutionStatisticsRepository.recordAgentExecution).toHaveBeenCalledTimes(1);
		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
			expect.objectContaining({
				integrationType: 'public_api',
				usePublishedVersion: true,
				attributionUserId: user.id,
				sandboxPrincipalHash: userPrincipalHash,
				// A synchronous channel: no background task wakes, so no background tasks.
				allowBackgroundTasks: false,
			}),
		);
		expect(readReviewRequester(runtime.agent.stream.mock.calls[0][1]?.persistence)).toEqual({
			id: user.id,
			source: 'public_api',
		});
		expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
			expect.objectContaining({
				access: { accessScope: 'user', ownerId: user.id },
				source: 'public_api',
				telemetry: expect.objectContaining({ runType: 'production', userId: user.id }),
				previewChat: undefined,
				// No chat surface shows the run, so mid-turn steering is off;
				// the stop endpoint aborts the run instead.
				acceptsSteering: false,
			}),
			expect.any(Date),
		);
	});

	it('routes the monthly budget alert to the review on a Public API turn', async () => {
		const { service, executionService, runtimeLoader } = makeService();
		executionService.canUsePublicApiThread.mockResolvedValue(true);
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }], undefined, {
			enabled: true,
			monthlyBudgetUsd: 20,
			alertThresholdPercent: 80,
			alertConfigurationId: 'rev-1',
		});
		const approvalContext = {
			agentId,
			projectId,
			published: true,
			integrations: [],
			configurations: [{ id: 'rev-1', name: 'Review', method: 'workflow', workflowId: 'wf-9' }],
		};
		Object.assign(runtime, { guardrailApproval: approvalContext });
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await collect(
			service.executeForPublicApiPublished({
				agentId,
				projectId,
				user,
				message: 'Hello',
				memory: { threadId: 'thread-1', resourceId: 'public-api:user-1' },
			}),
		);

		const options = runtime.agent.stream.mock.calls[0][1] as RunOptions & ExecutionOptions;
		const hook = options.guardrails?.hooks.find((candidate) => candidate.after);
		if (!hook?.before || !hook.after) throw new Error('Expected a budget guardrail hook');
		const ctx = {
			callId: 'call-1',
			model: 'anthropic/claude-sonnet-5-5',
			source: 'turn' as const,
			input: '',
		};
		await hook.before(ctx);
		// 17 crosses the alert line of 16 (80% of 20).
		await hook.after(ctx, { promptTokens: 1, completionTokens: 1, totalTokens: 2, cost: 17 });

		// The review delivery reads the month spend first, so it lands a tick later.
		await vi.waitFor(() => {
			expect(Container.get(AgentBudgetAlertService).notifyMonthlyThreshold).toHaveBeenCalledWith(
				expect.objectContaining({
					agentId,
					alertThresholdPercent: 80,
					alertConfigurationId: 'rev-1',
					approvalContext,
					monthlyBudgetUsd: 20,
				}),
			);
		});
	});

	it('rejects a Public API turn with a foreign thread or memory scope', async () => {
		const { service, executionService, runtimeLoader } = makeService();
		executionService.canUsePublicApiThread.mockResolvedValue(true);
		for (const resourceId of ['draft-chat:user-1', 'public-api:other-user']) {
			await expect(
				collect(
					service.executeForPublicApiPublished({
						agentId,
						projectId,
						user,
						message: 'Hello',
						memory: { threadId: 'thread-1', resourceId },
					}),
				),
			).rejects.toThrow('Session not found');
		}
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();

		executionService.canUsePublicApiThread.mockResolvedValue(false);
		await expect(
			collect(
				service.executeForPublicApiPublished({
					agentId,
					projectId,
					user,
					message: 'Hello',
					memory: { threadId: 'thread-1', resourceId: 'public-api:user-1' },
				}),
			),
		).rejects.toThrow('Session not found');
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it('rejects an in-app chat turn with a foreign memory scope', async () => {
		const { service, runtimeLoader } = makeService();

		await expect(
			collect(
				service.executeForChat({
					agentId,
					projectId,
					user,
					message: 'Hello',
					memory: { threadId: 'thread-1', resourceId: 'n8n-chat-production:user-1' },
				}),
			),
		).rejects.toThrow('Session not found');
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it('rejects a production resume with a different sandbox principal', async () => {
		const { service, agentRepository, checkpointStorage, executionService, runtimeLoader } =
			makeService();
		agentRepository.isN8nChatPublished.mockResolvedValue(true);
		executionService.canUseProductionChatThread.mockResolvedValue(true);
		checkpointStorage.getStatus.mockResolvedValue({
			status: 'active',
			checkpoint: makeCheckpoint(
				{},
				{
					threadId: 'thread-1',
					resourceId: 'n8n-chat-production:user-1',
					hostMetadata: encodeAgentSandboxHostMetadata({
						projectId,
						principalHash: integrationPrincipalHash,
					}),
				},
			),
		});

		await expect(
			collect(
				service.resumeForChat({
					agentId,
					projectId,
					user,
					runId: 'run-1',
					toolCallId: 'call-1',
					resumeData: { approved: true },
					usePublishedVersion: true,
					integrationType: N8N_CHAT_INTEGRATION_TYPE,
					source: 'n8n_chat_production',
					chatSurface: 'n8n-chat',
				}),
			),
		).rejects.toThrow('unavailable');
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it.each(['none', 'startExecutionRecording', 'finalizeExecution'] as const)(
		'reports preview initialization failures with the recording outcome (%s)',
		async (failure) => {
			const { service, runtimeLoader, executionService, agentRepository } = makeService();
			const executionError = new Error('runtime initialization failed');
			const cause = new Error('recording unavailable');
			runtimeLoader.loadRuntime.mockRejectedValue(executionError);
			agentRepository.findByIdAndProjectId.mockResolvedValue({
				id: agentId,
				name: 'Support Agent',
				schema,
				integrations: [],
			} as unknown as ProjectAgent);
			if (failure !== 'none') executionService[failure].mockRejectedValue(cause);
			const onExecutionRecorded = vi.fn();
			const result = collect(
				service.executeForChat({
					agentId,
					projectId,
					user,
					message: 'Hello',
					memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
					onExecutionRecorded,
				}),
			);
			if (failure === 'none') {
				await expect(result).rejects.toBe(executionError);
				expect(onExecutionRecorded).toHaveBeenCalledWith('execution-1');
			} else {
				await expect(result).rejects.toMatchObject({
					phase: failure === 'startExecutionRecording' ? 'create' : 'finalize',
					executionStarted: false,
					executionError,
					cause,
				});
				expect(onExecutionRecorded).not.toHaveBeenCalled();
			}
			expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
				expect.objectContaining({ access: { accessScope: 'user', ownerId: user.id } }),
				expect.any(Date),
			);
		},
	);

	it('does not record a runtime failure when cancellation arrives during agent lookup', async () => {
		const { service, runtimeLoader, executionService, agentRepository } = makeService();
		const controller = new AbortController();
		const agent = createDeferredPromise<ProjectAgent | null>();
		runtimeLoader.loadRuntime.mockRejectedValue(new Error('runtime initialization failed'));
		agentRepository.findByIdAndProjectId.mockReturnValue(agent.promise);

		const result = collect(
			service.executeForChat({
				agentId,
				projectId,
				user,
				message: 'Hello',
				memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
				abortSignal: controller.signal,
			}),
		);
		await vi.waitFor(() => expect(agentRepository.findByIdAndProjectId).toHaveBeenCalled());
		controller.abort();
		agent.resolve(null);

		await expect(result).rejects.toMatchObject({ name: 'AbortError' });
		expect(executionService.startExecutionRecording).not.toHaveBeenCalled();
	});

	it('does not mark an unclaimed resume error stream as an accepted human response', async () => {
		const { service, runtimeLoader, executionService, checkpointStorage } = makeService();
		const runtime = makeRuntime();
		runtime.agent.resume.mockResolvedValue({
			stream: makeReadableStream([
				{ type: 'error', error: new Error('claim unavailable') },
				{ type: 'finish', finishReason: 'error' },
			]),
		});
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);
		checkpointStorage.getStatus.mockResolvedValue({
			status: 'active',
			checkpoint: makeCheckpoint(),
		});
		await collect(
			service.resumeForChat({
				user,
				usePublishedVersion: false,
				agentId,
				projectId,
				runId: 'run-1',
				toolCallId: 'tc-1',
				resumeData: { approved: true },
			}),
		);
		const { record, hitlStatus } = executionService.finalizeExecution.mock.calls[0][1];
		expect(hitlStatus).toBeUndefined();
		expect(record.error).toBe('claim unavailable');
		expect(record.timeline).not.toContainEqual(expect.objectContaining({ type: 'hitl-response' }));
	});

	it.each([false, true])(
		'installs a captured context before starting, including when metadata writes fail: %s',
		async (writeFails) => {
			const { service, runtimeLoader, integrationMessageContextService } = makeService();
			const runtime = makeRuntime();
			runtimeLoader.loadRuntime.mockResolvedValue(runtime);
			if (writeFails)
				integrationMessageContextService.setLatest.mockRejectedValue(
					new Error('database unavailable'),
				);
			const memory = { threadId: 'task-run-1', resourceId: 'task:task-1' };
			const contextConversation = { threadId: 'platform-thread', resourceId: 'selected-user' };
			await collect(
				service.executeForChatPublished({
					agentId,
					projectId,
					message: 'hello',
					memory,
					contextConversation,
					messageContext: selectedContext,
					integrationType: 'slack',
					sandboxPrincipalHash: taskPrincipalHash,
				}),
			);
			expect(runtime.agent.stream).toHaveBeenCalledWith(
				[{ id: 'message-1', role: 'user', content: [{ type: 'text', text: 'hello' }] }],
				expect.objectContaining({
					persistence: {
						...memory,
						hostMetadata: {
							...encodeAgentSandboxHostMetadata({ projectId, principalHash: taskPrincipalHash }),
							...encodeIntegrationMessageContext(selectedContext),
							n8nExecutionId: 'execution-1',
						},
						persistSettledSuspensions: true,
					},
				}),
			);
			expect(integrationMessageContextService.setLatest).toHaveBeenCalledWith(
				'platform-thread',
				'selected-user',
				selectedContext,
			);
			expect(integrationMessageContextService.setLatest).toHaveBeenCalledWith(
				'task-run-1',
				'task:task-1',
				selectedContext,
			);
			expect(integrationMessageContextService.setLatest.mock.invocationCallOrder[1]).toBeLessThan(
				runtime.agent.stream.mock.invocationCallOrder[0],
			);
		},
	);

	describe('episodic memory scope', () => {
		async function runPublishedTurn(
			resourceId: string,
			episodicScope?: Parameters<typeof encodeEpisodicScopeMetadata>[0],
		) {
			const { service, runtimeLoader } = makeService();
			const runtime = makeRuntime();
			runtimeLoader.loadRuntime.mockResolvedValue(runtime);
			await collect(
				service.executeForChatPublished({
					agentId,
					projectId,
					message: 'hello',
					memory: { threadId: 'thread-1', resourceId },
					messageContext: selectedContext,
					integrationType: 'slack',
					sandboxPrincipalHash: taskPrincipalHash,
					episodicScope,
				}),
			);
			return runtime.agent.stream.mock.calls[0][1]?.persistence?.hostMetadata;
		}

		it.each([
			['a resolved scope', { writeScopeId: 'slack:T1:C1', readScopeIds: ['slack:T1:C1'] }],
			['a disabled decision', { disabled: true as const }],
		])('carries %s from the channel into the run', async (_label, episodicScope) => {
			const hostMetadata = await runPublishedTurn('integration:slack:U1', episodicScope);

			expect(hostMetadata).toMatchObject(encodeEpisodicScopeMetadata(episodicScope));
		});

		it('turns episodic memory off for an integration resource without a decision', async () => {
			const hostMetadata = await runPublishedTurn('integration:slack:U1');

			expect(hostMetadata).toMatchObject(encodeEpisodicScopeMetadata({ disabled: true }));
		});

		it('leaves other resources on their own scope', async () => {
			const hostMetadata = await runPublishedTurn('task:task-1');

			expect(hostMetadata).not.toHaveProperty(EPISODIC_SCOPE_METADATA_KEY);
		});

		it('persists the channel episodic scope on admitted turns and reuses it on integration wakes', async () => {
			const { service, runtimeLoader, integrationMessageContextService } = makeService();
			const scope = { writeScopeId: 'slack:T1:C1', readScopeIds: ['slack:T1:C1'] };
			const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
			runtimeLoader.loadRuntime.mockResolvedValue(runtime);
			integrationMessageContextService.getLatest.mockResolvedValue({
				...selectedContext,
				replyTarget: { type: 'thread' as const, threadId: 'slack:channel-1:1' },
			});
			integrationMessageContextService.getEpisodicScope.mockResolvedValue(scope);

			await collect(
				service.executeForChatPublished({
					agentId,
					projectId,
					message: 'hello',
					memory: { threadId: 'thread-1', resourceId: 'integration:slack:U1' },
					messageContext: selectedContext,
					integrationType: 'slack',
					sandboxPrincipalHash: integrationPrincipalHash,
					episodicScope: scope,
				}),
			);

			expect(integrationMessageContextService.setEpisodicScope).toHaveBeenCalledWith(
				'thread-1',
				'integration:slack:U1',
				scope,
			);

			await service.executeForWake({
				backgroundJobSignal,
				agentId,
				projectId,
				message: '<background-jobs-settled>[]</background-jobs-settled>',
				memory: { threadId: 'thread-1', resourceId: 'integration:slack:U1' },
				identity: {
					type: 'published',
					integrationType: 'slack',
					principalHash: integrationPrincipalHash,
				},
				abortSignal: new AbortController().signal,
			});

			expect(integrationMessageContextService.getEpisodicScope).toHaveBeenCalledWith(
				'thread-1',
				'integration:slack:U1',
			);
			expect(runtime.agent.stream.mock.calls[1][1]?.persistence?.hostMetadata).toMatchObject(
				encodeEpisodicScopeMetadata(scope),
			);
		});
	});

	it.each(['new', 'existing'] as const)(
		'preserves %s intent when recording a failed runtime build',
		async (sessionMode) => {
			const { service, runtimeLoader, executionService, agentRepository } = makeService();
			const buildError = new UserError('Credential "OpenAI" not found');
			runtimeLoader.loadRuntime.mockRejectedValue(buildError);
			// A plain object: `mock<ProjectAgent>()` proxies nested fields, which breaks the
			// telemetry builder's array handling of `schema`.
			agentRepository.findByIdAndProjectId.mockResolvedValue({
				id: agentId,
				name: 'Support Agent (draft)',
				schema: { ...schema, name: 'Support Agent (draft)' },
				activeVersion: { schema },
				integrations: [],
			} as unknown as ProjectAgent);

			await expect(
				collect(
					service.executeForChatPublished({
						agentId,
						projectId,
						message: 'from slack',
						memory: { threadId: 'thread-1', resourceId: 'platform-user-1' },
						sessionMode,
						integrationType: 'slack',
						sandboxPrincipalHash: integrationPrincipalHash,
					}),
				),
			).rejects.toBe(buildError);

			expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
				expect.objectContaining({
					agentId,
					agentName: 'Support Agent',
					threadId: 'thread-1',
					userMessage: 'from slack',
					source: 'slack',
					sessionMode,
					telemetry: expect.objectContaining({ runType: 'production' }),
				}),
				expect.any(Date),
			);
			expect(executionService.finalizeExecution).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({
					record: expect.objectContaining({
						finishReason: 'error',
						error: 'Credential "OpenAI" not found',
					}),
				}),
			);
		},
	);

	it('finalizes an admitted execution when disabled and the runtime build fails', async () => {
		const { service, runtimeLoader, executionService, agentRepository, settingsService } =
			makeService();
		settingsService.assertEnabled.mockRejectedValue(new UserError('Agents are disabled'));
		const buildError = new UserError('Credential "OpenAI" not found');
		runtimeLoader.loadRuntime.mockRejectedValue(buildError);
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: agentId,
			name: 'Support Agent',
			schema,
			activeVersion: { schema },
			integrations: [],
		} as unknown as ProjectAgent);

		await expect(
			collect(
				service.executeForChatPublished({
					agentId,
					projectId,
					message: 'from slack',
					memory: { threadId: 'thread-1', resourceId: 'platform-user-1' },
					integrationType: 'slack',
					sandboxPrincipalHash: integrationPrincipalHash,
					admittedExecution: {
						executionId: 'admitted-1',
						startedAt: new Date(),
						inputMessageIds: ['message-1'],
					},
				}),
			),
		).rejects.toBe(buildError);

		expect(executionService.startExecutionRecording).not.toHaveBeenCalled();
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'admitted-1',
			expect.objectContaining({
				telemetry: expect.objectContaining({ runType: 'production' }),
				record: expect.objectContaining({ finishReason: 'error' }),
			}),
		);
	});

	it('records a failed runtime build for an archived agent and rethrows the build error', async () => {
		const { service, runtimeLoader, executionService, agentRepository } = makeService();
		const buildError = new UserError('Agent is archived. Restore the agent before running it.');
		runtimeLoader.loadRuntime.mockRejectedValue(buildError);
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: agentId,
			name: 'Support Agent',
			schema,
			activeVersion: { schema },
			integrations: [],
			isArchived: true,
		} as unknown as ProjectAgent);

		await expect(
			collect(
				service.executeForChatPublished({
					agentId,
					projectId,
					message: 'from slack',
					memory: { threadId: 'thread-1', resourceId: 'platform-user-1' },
					integrationType: 'slack',
					sandboxPrincipalHash: integrationPrincipalHash,
				}),
			),
		).rejects.toBe(buildError);

		expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
			expect.objectContaining({ agentId, agentName: 'Support Agent' }),
			expect.any(Date),
		);
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({
				record: expect.objectContaining({ finishReason: 'error', error: buildError.message }),
			}),
		);
	});

	it('rethrows the build error without recording when the agent no longer exists', async () => {
		const { service, runtimeLoader, executionService, agentRepository } = makeService();
		const buildError = new Error('boom');
		runtimeLoader.loadRuntime.mockRejectedValue(buildError);
		agentRepository.findByIdAndProjectId.mockResolvedValue(null);

		await expect(
			collect(
				service.executeForTaskPublished({
					agentId,
					projectId,
					message: 'run task',
					memory: { threadId: 'thread-1', resourceId: 'task-run-1' },
					taskId: 'task-1',
					taskVersionId: 'version-1',
				}),
			),
		).rejects.toBe(buildError);

		expect(executionService.startExecutionRecording).not.toHaveBeenCalled();
	});

	it('executes published scheduled tasks with task-scoped runtime and metadata', async () => {
		const {
			agentExecutionStatisticsRepository,
			service,
			runtimeLoader,
			executionService,
			agentRunTracingService,
			externalHooks,
		} = makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await collect(
			service.executeForTaskPublished({
				agentId,
				projectId,
				message: 'run task',
				memory: { threadId: 'thread-1', resourceId: 'task-run-1' },
				taskId: 'task-1',
				taskVersionId: 'version-1',
			}),
		);

		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith({
			agentId,
			projectId,
			integrationType: 'task',
			usePublishedVersion: true,
			sandboxPrincipalHash: taskPrincipalHash,
			allowBackgroundTasks: false,
		});
		expect(externalHooks.run).toHaveBeenCalledWith('agent.preExecute', [agentId]);
		expect(agentExecutionStatisticsRepository.recordAgentExecution).toHaveBeenCalledTimes(1);
		expect(externalHooks.run).toHaveBeenCalledTimes(1);
		expect(externalHooks.run.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
			runtimeLoader.loadRuntime.mock.invocationCallOrder[0] ?? 0,
		);
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({
				source: 'task',
				taskId: 'task-1',
				taskVersionId: 'version-1',
				telemetry: {
					runType: 'production',
					configuration: runtime.telemetryConfiguration,
				},
			}),
		);
		expect(agentRunTracingService.build).toHaveBeenCalledWith(
			expect.objectContaining({ source: 'task' }),
		);
	});

	it('continues a published turn when the usage counter cannot be saved', async () => {
		const { service, runtimeLoader, agentExecutionStatisticsRepository, logger } = makeService();
		const error = new Error('Database unavailable');
		agentExecutionStatisticsRepository.recordAgentExecution.mockRejectedValue(error);
		runtimeLoader.loadRuntime.mockResolvedValue(makeRuntime());

		await collect(
			service.executeForTaskPublished({
				agentId,
				projectId,
				message: 'run task',
				memory: { threadId: 'thread-1', resourceId: 'task-run-1' },
				taskId: 'task-1',
				taskVersionId: 'version-1',
			}),
		);

		expect(runtimeLoader.loadRuntime).toHaveBeenCalled();
		expect(logger.error).toHaveBeenCalledWith('Failed to record agent execution statistic', {
			error,
		});
	});

	it('does not execute a published scheduled task when the agent quota hook rejects it', async () => {
		const { agentExecutionStatisticsRepository, service, runtimeLoader, externalHooks } =
			makeService();
		const quotaError = new UserError('Execution quota exhausted');
		externalHooks.run.mockRejectedValue(quotaError);

		await expect(
			collect(
				service.executeForTaskPublished({
					agentId,
					projectId,
					message: 'run task',
					memory: { threadId: 'thread-1', resourceId: 'task-run-1' },
					taskId: 'task-1',
					taskVersionId: 'version-1',
				}),
			),
		).rejects.toBe(quotaError);

		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
		expect(agentExecutionStatisticsRepository.recordAgentExecution).not.toHaveBeenCalled();
	});

	it('does not run the quota hook for manually started scheduled tasks', async () => {
		const {
			agentExecutionStatisticsRepository,
			service,
			runtimeLoader,
			externalHooks,
			executionService,
		} = makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await collect(
			service.executeForTaskNow({
				agentId,
				projectId,
				user,
				message: 'run task manually',
				memory: { threadId: 'thread-1', resourceId: 'task-run-1' },
				taskId: 'task-1',
			}),
		);

		expect(externalHooks.run).not.toHaveBeenCalled();
		expect(agentExecutionStatisticsRepository.recordAgentExecution).not.toHaveBeenCalled();
		expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
			expect.objectContaining({ access: { accessScope: 'project', ownerId: null } }),
			expect.any(Date),
		);
		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
			expect.objectContaining({
				sandboxPrincipalHash: userPrincipalHash,
				allowBackgroundTasks: false,
			}),
		);
		expect(runtime.agent.stream).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				persistence: expect.objectContaining({
					hostMetadata: expect.objectContaining({ n8nTaskRunStarterUserId: userId }),
				}),
			}),
		);
		expect(readReviewRequester(runtime.agent.stream.mock.calls[0][1]?.persistence)).toBeUndefined();
	});

	it('requests pending job results after a chat turn and ignores request errors', async () => {
		const first = makeService();
		first.runtimeLoader.loadRuntime.mockResolvedValue(makeRuntime());

		await collect(
			first.service.executeForChat({
				agentId,
				projectId,
				message: 'hello',
				user,
				memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
			}),
		);

		expect(first.wakeService.onParentTurnFinished).toHaveBeenCalledWith('thread-1');

		const failing = makeService();
		failing.runtimeLoader.loadRuntime.mockResolvedValue(makeRuntime());
		failing.wakeService.onParentTurnFinished.mockRejectedValue(
			new Error('wake service unavailable'),
		);

		await expect(
			collect(
				failing.service.executeForChat({
					agentId,
					projectId,
					message: 'hello',
					user,
					memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
				}),
			),
		).resolves.toEqual(expect.any(Array));
	});

	it.each([{ tasks: [] }, backgroundJobSignal])(
		'records a stop acknowledgement without a results event for tasks %j',
		async ({ tasks }) => {
			const { service, runtimeLoader, executionService } = makeService();
			const runtime = makeRuntime([
				{ type: 'text-delta', id: 'text-1', delta: 'The plan is stopped.' },
				{ type: 'finish', finishReason: 'stop' },
			]);
			runtimeLoader.loadRuntime.mockResolvedValue(runtime);
			await service.executeForWake({
				backgroundJobSignal: { tasks },
				pauseReport: true,
				agentId,
				projectId,
				message: 'Acknowledge the stopped plan.',
				memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
				identity: { type: 'draft', user, principalHash: userPrincipalHash },
				abortSignal: new AbortController().signal,
			});
			const recording = executionService.startExecutionRecording.mock.calls[0][0];

			expect(recording.initialTimeline).toBeUndefined();
			expect(recording.hideUserMessageFromTranscript).toBe(true);
			expect(recording.acceptsSteering).toBe(false);

			const options = runtime.agent.stream.mock.calls[0][1] as ExecutionOptions;

			expect(options.onInputBoundary).toBeUndefined();
			expect(executionService.finalizeExecution).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({
					record: expect.objectContaining({
						timeline: [expect.objectContaining({ type: 'text', content: 'The plan is stopped.' })],
					}),
				}),
			);
		},
	);

	it('rejects a wake on a schedule test session', async () => {
		const { service, runtimeLoader, executionService } = makeService();
		executionService.findThreadById.mockResolvedValue(
			mock<AgentExecutionThread>({ id: 'thread-1', testTaskId: 'task-1' }),
		);

		await expect(
			service.executeForWake({
				backgroundJobSignal: { tasks: [] },
				agentId,
				projectId,
				message: 'Results are ready.',
				memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
				identity: { type: 'draft', user, principalHash: userPrincipalHash },
				abortSignal: new AbortController().signal,
			}),
		).rejects.toThrow('A schedule test session takes no background job wake');
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it('blocks tools and rejects a pause report interrupted by its guardrail', async () => {
		const { service, runtimeLoader } = makeService();
		const runtime = makeRuntime([
			{
				type: 'finish',
				finishReason: 'guardrail',
				guardrail: { code: 'background-pause-report' },
			},
		]);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);
		await expect(
			service.executeForWake({
				backgroundJobSignal: { tasks: [] },
				pauseReport: true,
				agentId,
				projectId,
				message: 'Report the stopped tasks.',
				memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
				identity: { type: 'draft', user, principalHash: userPrincipalHash },
				abortSignal: new AbortController().signal,
			}),
		).rejects.toMatchObject({
			constructor: OperationalError,
			message: 'Background job wake failed',
			cause: { guardrail: { code: 'background-pause-report' } },
		});
		const options = runtime.agent.stream.mock.calls[0][1] as ExecutionOptions;
		expect(options.toolsEnabled).toBe(false);

		const decisions = await Promise.all(
			(options.guardrails?.hooks ?? []).map(async (hook) => await hook.beforeTool?.(mock())),
		);

		expect(decisions).toContainEqual({ action: 'stop', code: 'background-pause-report' });
	});

	it('records a background continuation while Agents is disabled', async () => {
		const { service, runtimeLoader, executionService, settingsService } = makeService();
		settingsService.assertEnabled.mockRejectedValue(new UserError('Agents are disabled'));
		const runtime = makeRuntime();
		let streamController!: ReadableStreamDefaultController<StreamChunk>;
		vi.mocked(runtime.agent.stream).mockResolvedValue({
			stream: new ReadableStream<StreamChunk>({
				start(controller) {
					streamController = controller;
				},
			}),
			runId: 'run-1',
			getState: vi.fn(),
		});
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);
		const wake = service.executeForWake({
			backgroundJobSignal,
			agentId,
			projectId,
			message: '<background-jobs-settled>internal result</background-jobs-settled>',
			memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
			identity: { type: 'draft', user, principalHash: userPrincipalHash },
			abortSignal: new AbortController().signal,
		});
		try {
			await vi.waitFor(() =>
				expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
					expect.objectContaining({
						userMessage: expect.stringContaining('<background-jobs-settled>'),
						hideUserMessageFromTranscript: true,
						initialTimeline: [
							{
								type: 'background-task-signal',
								timestamp: expect.any(Number),
								signal: backgroundJobSignal,
							},
						],
					}),
					expect.any(Date),
				),
			);
			expect(executionService.finalizeExecution).not.toHaveBeenCalled();
		} finally {
			streamController.enqueue({ type: 'text-delta', id: 'text-1', delta: 'Done' });
			streamController.enqueue({ type: 'finish', finishReason: 'stop' });
			streamController.close();
			await wake;
		}
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({
				record: expect.objectContaining({
					timeline: [
						expect.objectContaining({
							type: 'background-task-signal',
							signal: backgroundJobSignal,
						}),
						expect.objectContaining({ type: 'text', content: 'Done' }),
					],
				}),
			}),
		);
	});

	it.each(['startExecutionRecording', 'finalizeExecution'] as const)(
		'does not deliver wake output when %s fails',
		async (operation) => {
			const { service, runtimeLoader, executionService, bridge } = makeService();
			const runtime = makeRuntime();
			runtimeLoader.loadRuntime.mockResolvedValue(runtime);
			executionService[operation].mockRejectedValue(new Error('recording unavailable'));
			await expect(
				service.executeForWake({
					agentId,
					projectId,
					message: 'Wake',
					backgroundJobSignal,
					memory: { threadId: 'thread-1', resourceId: 'user-1' },
					identity: {
						type: 'published',
						integrationType: 'slack',
						principalHash: integrationPrincipalHash,
					},
					abortSignal: new AbortController().signal,
				}),
			).rejects.toBeInstanceOf(AgentExecutionRecordingError);
			expect(bridge.deliverWakeResponse).not.toHaveBeenCalled();
			expect(runtimeLoader.closeRuntime).toHaveBeenCalledWith(runtime.agent, agentId);
		},
	);

	it('runs a draft wake without a chat client and hides its input from execution history', async () => {
		const { service, runtimeLoader, executionService, externalHooks, wakeService, bridge } =
			makeService();
		const runtime = makeRuntime([
			{ type: 'text-start', id: 'text-1' },
			{ type: 'text-delta', id: 'text-1', delta: 'Handled the background result.' },
			{ type: 'finish', finishReason: 'stop' },
		]);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);
		const abortSignal = new AbortController().signal;

		await service.executeForWake({
			backgroundJobSignal,
			agentId,
			projectId,
			message: '<background-jobs-settled>[]</background-jobs-settled>',
			memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
			identity: { type: 'draft', user, principalHash: userPrincipalHash },
			abortSignal,
		});

		expect(executionService.classifyExistingDraftThread).toHaveBeenCalledExactlyOnceWith(
			'thread-1',
			projectId,
			agentId,
			user.id,
		);
		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith({
			agentId,
			projectId,
			integrationType: N8N_CHAT_INTEGRATION_TYPE,
			usePublishedVersion: false,
			previewChat: true,
			user,
			sandboxPrincipalHash: userPrincipalHash,
		});
		expect(runtime.agent.stream).toHaveBeenCalledWith(
			[
				{
					id: 'message-1',
					role: 'user',
					content: [
						{ type: 'text', text: '<background-jobs-settled>[]</background-jobs-settled>' },
					],
				},
			],
			expect.objectContaining({ abortSignal: expect.any(AbortSignal) }),
		);
		expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
			expect.objectContaining({
				userMessage: expect.stringContaining('<background-jobs-settled>'),
				hideUserMessageFromTranscript: true,
				sessionMode: 'existing',
			}),
			expect.any(Date),
		);
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({
				userMessage: expect.stringContaining('<background-jobs-settled>'),
				hideUserMessageFromTranscript: true,
				record: expect.objectContaining({
					assistantResponse: 'Handled the background result.',
				}),
			}),
		);
		expect(bridge.deliverWakeResponse).not.toHaveBeenCalled();
		// Draft wakes skip the quota hook and do not trigger another wake.
		expect(externalHooks.run).not.toHaveBeenCalled();
		expect(wakeService.onParentTurnFinished).not.toHaveBeenCalled();
	});

	it('keeps previewChat unset on a wake for a non-preview draft thread', async () => {
		const { service, runtimeLoader, executionService } = makeService();
		executionService.classifyExistingDraftThread.mockResolvedValue({
			usable: true,
			previewChat: false,
		});
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await service.executeForWake({
			backgroundJobSignal,
			agentId,
			projectId,
			message: '<background-jobs-settled>[]</background-jobs-settled>',
			memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
			identity: { type: 'draft', user, principalHash: userPrincipalHash },
			abortSignal: new AbortController().signal,
		});

		expect(executionService.classifyExistingDraftThread).toHaveBeenCalledExactlyOnceWith(
			'thread-1',
			projectId,
			agentId,
			user.id,
		);
		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith({
			agentId,
			projectId,
			integrationType: N8N_CHAT_INTEGRATION_TYPE,
			usePublishedVersion: false,
			user,
			sandboxPrincipalHash: userPrincipalHash,
		});
	});

	it('rejects a draft wake when the thread is unusable', async () => {
		const { service, executionService, runtimeLoader } = makeService();
		executionService.classifyExistingDraftThread.mockResolvedValue({
			usable: false,
			previewChat: false,
		});

		await expect(
			service.executeForWake({
				backgroundJobSignal,
				agentId,
				projectId,
				message: '<background-jobs-settled>[]</background-jobs-settled>',
				memory: { threadId: 'thread-1', resourceId: 'draft-chat:user-1' },
				identity: { type: 'draft', user, principalHash: userPrincipalHash },
				abortSignal: new AbortController().signal,
			}),
		).rejects.toThrow('Session not found');
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it.each(['draft', 'published'] as const)(
		'records a failed %s wake without delivering its output',
		async (type) => {
			const { service, runtimeLoader, executionService, wakeService, bridge } = makeService();
			const cause = new Error('provider unavailable');
			runtimeLoader.loadRuntime.mockResolvedValue(
				makeRuntime([
					{ type: 'error', error: cause },
					{ type: 'finish', finishReason: 'error' },
				]),
			);

			await expect(
				service.executeForWake({
					backgroundJobSignal,
					agentId,
					projectId,
					message: '<background-jobs-settled>[]</background-jobs-settled>',
					memory: {
						threadId: 'thread-1',
						resourceId: type === 'draft' ? 'draft-chat:user-1' : 'integration:slack:user-1',
					},
					identity:
						type === 'draft'
							? { type, user, principalHash: userPrincipalHash }
							: { type, integrationType: 'slack', principalHash: integrationPrincipalHash },
					abortSignal: new AbortController().signal,
				}),
			).rejects.toBeInstanceOf(OperationalError);

			expect(executionService.finalizeExecution).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({
					userMessage: expect.stringContaining('<background-jobs-settled>'),
					hideUserMessageFromTranscript: true,
				}),
			);
			expect(wakeService.onParentTurnFinished).not.toHaveBeenCalled();
			expect(bridge.deliverWakeResponse).not.toHaveBeenCalled();
		},
	);

	it('counts a published wake only when its runtime starts after a retry', async () => {
		const { service, runtimeLoader, agentExecutionStatisticsRepository } = makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);
		const controller = new AbortController();
		const config = {
			agentId,
			projectId,
			message: 'Wake',
			backgroundJobSignal,
			memory: { threadId: 'thread-1', resourceId: 'integration:slack:user-1' },
			identity: {
				type: 'published' as const,
				integrationType: 'slack',
				principalHash: integrationPrincipalHash,
			},
		};

		await expect(
			service.executeForWake({
				...config,
				abortSignal: controller.signal,
				onAdmitted: async () => controller.abort(),
			}),
		).rejects.toThrow();
		expect(runtime.agent.stream).not.toHaveBeenCalled();
		expect(agentExecutionStatisticsRepository.recordAgentExecution).not.toHaveBeenCalled();

		await service.executeForWake({ ...config, abortSignal: new AbortController().signal });

		expect(runtime.agent.stream).toHaveBeenCalledTimes(1);
		expect(agentExecutionStatisticsRepository.recordAgentExecution).toHaveBeenCalledTimes(1);
	});

	it('delivers a published wake through the stored connection and reply thread', async () => {
		const {
			agentExecutionStatisticsRepository,
			service,
			runtimeLoader,
			externalHooks,
			chatIntegrationService,
			bridge,
			integrationMessageContextService,
		} = makeService();
		const messageContext = {
			...selectedContext,
			replyTarget: { type: 'thread' as const, threadId: 'slack:channel-1:1' },
		};
		integrationMessageContextService.getLatest
			.mockResolvedValueOnce(messageContext)
			.mockRejectedValueOnce(new Error('Unexpected second context read'));
		const chunks: StreamChunk[] = [
			{ type: 'text-delta', id: 'text-1', delta: 'The job is done.' },
			{ type: 'finish', finishReason: 'stop' },
		];
		const runtime = makeRuntime(chunks);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await service.executeForWake({
			backgroundJobSignal,
			agentId,
			projectId,
			message: '<background-jobs-settled>[]</background-jobs-settled>',
			memory: { threadId: 'thread-1', resourceId: 'integration:slack:user-1' },
			identity: {
				type: 'published',
				integrationType: 'slack',
				principalHash: integrationPrincipalHash,
			},
			abortSignal: new AbortController().signal,
		});

		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith({
			agentId,
			projectId,
			integrationType: 'slack',
			usePublishedVersion: true,
			sandboxPrincipalHash: integrationPrincipalHash,
		});
		expect(runtime.agent.stream.mock.calls[0][1]?.persistence?.hostMetadata).toMatchObject(
			encodeEpisodicScopeMetadata({ disabled: true }),
		);
		expect(externalHooks.run).toHaveBeenCalledWith('agent.preExecute', [agentId]);
		expect(agentExecutionStatisticsRepository.recordAgentExecution).toHaveBeenCalledTimes(1);
		expect(chatIntegrationService.getBridge).toHaveBeenCalledWith(agentId, 'slack', 'credential-1');
		// The third argument keeps a card the woken turn raises addressed to the
		// person the conversation belongs to, on platforms that can target one.
		// The fourth is the agent thread, where files queued for the reply are read.
		expect(bridge.deliverWakeResponse).toHaveBeenCalledWith(
			'slack:channel-1:1',
			chunks,
			'selected-user',
			'thread-1',
		);
		expect(
			readIntegrationMessageContext(runtime.agent.stream.mock.calls[0][1].persistence),
		).toEqual(messageContext);
	});

	it('records a production n8n Chat wake in the owning user session', async () => {
		const { service, agentRepository, executionService, runtimeLoader, chatIntegrationService } =
			makeService();
		const runtime = makeRuntime();
		agentRepository.isN8nChatPublished.mockResolvedValue(true);
		executionService.canUseProductionChatThread.mockResolvedValue(true);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await service.executeForWake({
			backgroundJobSignal,
			agentId,
			projectId,
			message: 'The job is done.',
			memory: { threadId: 'thread-1', resourceId: 'n8n-chat-production:user-1' },
			identity: {
				type: 'published',
				integrationType: N8N_CHAT_INTEGRATION_TYPE,
				principalHash: userPrincipalHash,
			},
			abortSignal: new AbortController().signal,
		});

		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
			expect.objectContaining({
				integrationType: N8N_CHAT_INTEGRATION_TYPE,
				usePublishedVersion: true,
				attributionUserId: userId,
			}),
		);
		expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
			expect.objectContaining({
				source: 'n8n_chat_production',
				access: { accessScope: 'user', ownerId: userId },
			}),
			expect.any(Date),
		);
		expect(chatIntegrationService.getBridge).not.toHaveBeenCalled();
		// Wake runs never set the background_jobs resume marker, even for n8n Chat.
		expect(
			runtime.agent.stream.mock.calls[0][1]?.persistence?.hostMetadata?.[
				BACKGROUND_PAUSE_USER_TURN_KEY
			],
		).toBeUndefined();
	});

	it('keeps a production n8n Chat wake connected to its lease signal after admission', async () => {
		const { service, agentRepository, executionService, runtimeLoader } = makeService();
		const runtime = makeRuntime();
		agentRepository.isN8nChatPublished.mockResolvedValue(true);
		executionService.canUseProductionChatThread.mockResolvedValue(true);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);
		const lease = new AbortController();
		let abortedDuringTurn: boolean | undefined;
		runtime.agent.stream.mockImplementation(
			async (_input, options: { abortSignal: AbortSignal }) => {
				// The turn is admitted before the model stream starts.
				lease.abort();
				abortedDuringTurn = options.abortSignal.aborted;
				return { runId: 'runtime-run-1', stream: makeReadableStream([]) };
			},
		);

		await service
			.executeForWake({
				backgroundJobSignal,
				agentId,
				projectId,
				message: 'The job is done.',
				memory: { threadId: 'thread-1', resourceId: 'n8n-chat-production:user-1' },
				identity: {
					type: 'published',
					integrationType: N8N_CHAT_INTEGRATION_TYPE,
					principalHash: userPrincipalHash,
				},
				abortSignal: lease.signal,
			})
			.catch(() => {});

		expect(abortedDuringTurn).toBe(true);
	});

	it('throws instead of silently dropping a production n8n Chat wake that fails its published check', async () => {
		const { service, agentRepository, runtimeLoader } = makeService();
		agentRepository.isN8nChatPublished.mockResolvedValue(false);

		await expect(
			service.executeForWake({
				backgroundJobSignal,
				agentId,
				projectId,
				message: 'The job is done.',
				memory: { threadId: 'thread-1', resourceId: 'n8n-chat-production:user-1' },
				identity: {
					type: 'published',
					integrationType: N8N_CHAT_INTEGRATION_TYPE,
					principalHash: userPrincipalHash,
				},
				abortSignal: new AbortController().signal,
			}),
		).rejects.toBeInstanceOf(OperationalError);
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it('throws instead of silently dropping a production n8n Chat wake for a thread the user can no longer use', async () => {
		const { service, agentRepository, executionService, runtimeLoader } = makeService();
		agentRepository.isN8nChatPublished.mockResolvedValue(true);
		executionService.canUseProductionChatThread.mockResolvedValue(false);

		await expect(
			service.executeForWake({
				backgroundJobSignal,
				agentId,
				projectId,
				message: 'The job is done.',
				memory: { threadId: 'thread-1', resourceId: 'n8n-chat-production:user-1' },
				identity: {
					type: 'published',
					integrationType: N8N_CHAT_INTEGRATION_TYPE,
					principalHash: userPrincipalHash,
				},
				abortSignal: new AbortController().signal,
			}),
		).rejects.toBeInstanceOf(OperationalError);
		// A silent return would mark the background job results consumed and lose them.
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it('rejects a wake when chat delivery fails and releases the runtime', async () => {
		const { service, executionService, runtimeLoader, bridge } = makeService();
		const runtime = makeRuntime();
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);
		const error = new Error('Slack is unavailable');
		bridge.deliverWakeResponse.mockImplementation(async () => {
			expect(executionService.finalizeExecution).toHaveBeenCalled();
			expect(runtimeLoader.closeRuntime).not.toHaveBeenCalled();
			throw error;
		});

		await expect(
			service.executeForWake({
				backgroundJobSignal,
				agentId,
				projectId,
				message: '<background-jobs-settled>[]</background-jobs-settled>',
				memory: { threadId: 'thread-1', resourceId: 'integration:slack:user-1' },
				identity: {
					type: 'published',
					integrationType: 'slack',
					principalHash: integrationPrincipalHash,
				},
				abortSignal: new AbortController().signal,
			}),
		).rejects.toBe(error);

		expect(runtimeLoader.closeRuntime).toHaveBeenCalledWith(runtime.agent, agentId);
	});

	it.each(['context', 'connection'] as const)(
		'does not start a wake when its reply %s is missing',
		async (missing) => {
			const {
				service,
				runtimeLoader,
				integrationMessageContextService,
				chatIntegrationService,
				bridge,
			} = makeService();
			if (missing === 'context') integrationMessageContextService.getLatest.mockResolvedValue(null);
			else chatIntegrationService.getBridge.mockReturnValue(undefined);

			await expect(
				service.executeForWake({
					backgroundJobSignal,
					agentId,
					projectId,
					message: '<background-jobs-settled>[]</background-jobs-settled>',
					memory: { threadId: 'thread-1', resourceId: 'integration:slack:user-1' },
					identity: {
						type: 'published',
						integrationType: 'slack',
						principalHash: integrationPrincipalHash,
					},
					abortSignal: new AbortController().signal,
				}),
			).rejects.toBeInstanceOf(OperationalError);

			expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
			expect(bridge.deliverWakeResponse).not.toHaveBeenCalled();
		},
	);

	it('runs a new_session integration wake in isolation without auto-delivering to the old thread', async () => {
		const { service, runtimeLoader, integrationMessageContextService, executionService, bridge } =
			makeService();
		const runtime = makeRuntime([
			{ type: 'text-delta', id: 'text-1', delta: 'Started fresh.' },
			{ type: 'finish', finishReason: 'stop' },
		]);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);
		const onAdmitted = vi.fn(async () => {});

		await service.executeForWake({
			agentId,
			projectId,
			message: 'Wake up in a new session.',
			memory: { threadId: 'thread-new', resourceId: 'integration:slack:user-1' },
			sessionMode: 'new',
			onAdmitted,
			identity: {
				type: 'published',
				integrationType: 'slack',
				principalHash: integrationPrincipalHash,
			},
			abortSignal: new AbortController().signal,
		});

		expect(integrationMessageContextService.getLatest).not.toHaveBeenCalled();
		expect(integrationMessageContextService.getEpisodicScope).not.toHaveBeenCalled();
		expect(integrationMessageContextService.setLatest).not.toHaveBeenCalled();
		expect(integrationMessageContextService.setEpisodicScope).not.toHaveBeenCalled();
		expect(bridge.deliverWakeResponse).not.toHaveBeenCalled();
		expect(onAdmitted).toHaveBeenCalledOnce();
		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
			expect.objectContaining({ allowBackgroundTasks: false }),
		);
		expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
			expect.objectContaining({
				threadId: 'thread-new',
				sessionMode: 'new',
			}),
			expect.any(Date),
		);
	});

	it('records a failed start with sessionMode new when runtime creation fails on a new_session wake', async () => {
		const { service, agentRepository, executionService, runtimeLoader } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: agentId,
			name: 'Support Agent (draft)',
			schema: { name: 'Support Agent (draft)', tools: [], skills: [] },
			activeVersion: { schema: { name: 'Support Agent', tools: [], skills: [] } },
			integrations: [],
		} as unknown as ProjectAgent);
		const runtimeError = new Error('Model credentials missing');
		runtimeLoader.loadRuntime.mockRejectedValue(runtimeError);

		await expect(
			service.executeForWake({
				agentId,
				projectId,
				message: 'Wake up in a new session.',
				memory: { threadId: 'thread-new', resourceId: 'integration:slack:user-1' },
				sessionMode: 'new',
				identity: {
					type: 'published',
					integrationType: 'slack',
					principalHash: integrationPrincipalHash,
				},
				abortSignal: new AbortController().signal,
			}),
		).rejects.toBe(runtimeError);

		expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
			expect.objectContaining({
				threadId: 'thread-new',
				sessionMode: 'new',
			}),
			expect.any(Date),
		);
	});

	it('adds the max-iterations assistant text before the finish chunk and persists it', async () => {
		const { service, executionService } = makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'max-iterations' }]);

		const chunks = await collect(
			service.streamChatResponse({
				access: { accessScope: 'user', ownerId: userId },
				agentInstance: runtime.agent,
				toolRegistry: runtime.toolRegistry,
				mcpServerAttributions: runtime.mcpServerAttributions,
				agentId,
				message: 'hello',
				memory: { threadId: 'thread-1', resourceId: 'resource-1' },
				projectId,
				telemetry: telemetryContext,
				sandboxPrincipalHash: userPrincipalHash,
			}),
		);

		const generatedTextIndex = chunks.findIndex(
			(chunk) =>
				chunk.type === 'text-delta' && chunk.delta.includes('maximum number of iterations'),
		);
		const finishIndex = chunks.findIndex((chunk) => chunk.type === 'finish');

		expect(generatedTextIndex).toBeGreaterThan(-1);
		expect(generatedTextIndex).toBeLessThan(finishIndex);
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({
				record: expect.objectContaining({
					assistantResponse: expect.stringContaining('maximum number of iterations'),
				}),
			}),
		);
	});

	it('records a failed execution when the stream reader errors before finish', async () => {
		const { service, executionService } = makeService();
		const streamError = new Error('reader failed while consuming stream');
		const runtime = makeRuntime();
		runtime.agent.stream.mockResolvedValue({ stream: makeFailingStream(streamError) });

		await expect(
			collect(
				service.streamChatResponse({
					access: { accessScope: 'user', ownerId: userId },
					agentInstance: runtime.agent,
					toolRegistry: runtime.toolRegistry,
					mcpServerAttributions: runtime.mcpServerAttributions,
					agentId,
					message: 'hello',
					memory: { threadId: 'thread-1', resourceId: 'resource-1' },
					projectId,
					telemetry: telemetryContext,
					sandboxPrincipalHash: userPrincipalHash,
				}),
			),
		).rejects.toThrow('reader failed while consuming stream');

		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({
				threadId: 'thread-1',
				agentId,
				userMessage: 'hello',
				record: expect.objectContaining({
					assistantResponse: 'partial answer',
					finishReason: 'error',
					error: 'reader failed while consuming stream',
				}),
			}),
		);
	});

	it('persists an aborted chat stream as cancelled without discarding partial output', async () => {
		const { service, executionService } = makeService();
		const abortController = new AbortController();
		const runtime = makeRuntime([
			{ type: 'text-start', id: 'text-1' },
			{ type: 'text-delta', id: 'text-1', delta: 'partial answer' },
			{ type: 'error', error: new Error('This operation was aborted') },
			{ type: 'finish', finishReason: 'error' },
		]);
		const stream = service.streamChatResponse({
			access: { accessScope: 'user', ownerId: userId },
			agentInstance: runtime.agent,
			toolRegistry: runtime.toolRegistry,
			mcpServerAttributions: runtime.mcpServerAttributions,
			agentId,
			message: 'hello',
			memory: { threadId: 'thread-1', resourceId: 'resource-1' },
			projectId,
			telemetry: telemetryContext,
			sandboxPrincipalHash: userPrincipalHash,
			abortSignal: abortController.signal,
			onExecutionRecorded: vi.fn(),
		});

		await stream.next();
		await stream.next();
		abortController.abort();
		await collect(stream);

		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({
				userMessage: 'hello',
				record: expect.objectContaining({
					assistantResponse: 'partial answer',
					finishReason: 'cancelled',
					error: null,
					timeline: [expect.objectContaining({ type: 'text', content: 'partial answer' })],
				}),
			}),
		);
	});

	it('maps persisted execution history to chat DTOs', async () => {
		const { service, executionService } = makeService();
		const createdAt = new Date('2026-04-26T10:00:00.000Z');
		executionService.getThreadDetail.mockResolvedValue({
			thread: { id: 'thread-1' },
			executions: [
				{
					id: 'execution-1',
					userMessage: 'Hi',
					createdAt,
					timeline: [{ type: 'text', content: 'Hello', timestamp: 100 }],
				},
			],
		} as never);

		await expect(
			service.getConversationHistory({ threadId: 'thread-1', projectId, agentId, userId }),
		).resolves.toEqual({
			activeExecutionId: null,
			messages: [
				{
					id: 'execution-1:user',
					executionId: 'execution-1',
					role: 'user',
					content: [{ type: 'text', text: 'Hi' }],
					createdAt: createdAt.toISOString(),
				},
				{
					id: 'execution-1:assistant',
					executionId: 'execution-1',
					role: 'assistant',
					content: [{ type: 'text', text: 'Hello' }],
					createdAt: createdAt.toISOString(),
				},
			],
		});
	});

	it('returns the running execution before it has any recorded output', async () => {
		const { service, executionService } = makeService();
		executionService.getThreadDetail.mockResolvedValue({
			thread: { id: 'thread-1' },
			executions: [
				{
					id: 'execution-1',
					status: 'running',
					userMessage: null,
					createdAt: new Date(),
					timeline: [],
				},
			],
		} as never);
		await expect(
			service.getConversationHistory({ threadId: 'thread-1', projectId, agentId, userId }),
		).resolves.toEqual({ messages: [], activeExecutionId: 'execution-1' });
	});

	it('returns one page of turns with the cursor of its oldest turn', async () => {
		const { service, executionService } = makeService();
		const createdAt = new Date('2026-04-26T10:00:00.000Z');
		executionService.getThreadDetailPage.mockResolvedValue({
			thread: { id: 'thread-1' },
			executions: [
				{ id: 'execution-2', userMessage: 'Hi', createdAt, timeline: [] },
				{ id: 'execution-3', userMessage: 'Again', createdAt, timeline: [] },
			],
			hasOlder: true,
		} as never);

		const result = await service.getConversationHistory({
			threadId: 'thread-1',
			projectId,
			agentId,
			userId,
			page: { limit: 2 },
		});

		expect(executionService.getThreadDetailPage).toHaveBeenCalledWith(
			'thread-1',
			projectId,
			agentId,
			userId,
			{ limit: 2 },
		);
		expect(executionService.getThreadDetail).not.toHaveBeenCalled();
		expect(result?.messages.map(({ id }) => id)).toEqual(['execution-2:user', 'execution-3:user']);
		expect(result?.nextCursor).toBe('2026-04-26T10:00:00.000Z|execution-2');
	});

	it('returns no cursor on the oldest page', async () => {
		const { service, executionService } = makeService();
		executionService.getThreadDetailPage.mockResolvedValue({
			thread: { id: 'thread-1' },
			executions: [{ id: 'execution-1', userMessage: 'Hi', createdAt: new Date(), timeline: [] }],
			hasOlder: false,
		} as never);

		const result = await service.getConversationHistory({
			threadId: 'thread-1',
			projectId,
			agentId,
			userId,
			page: { limit: 2 },
		});

		expect(result?.nextCursor).toBeNull();
	});

	it('rejects expired checkpoints and resumes active checkpoints without passing resourceId', async () => {
		const {
			agentExecutionStatisticsRepository,
			service,
			checkpointStorage,
			runtimeLoader,
			executionService,
			externalHooks,
			wakeService,
		} = makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);

		checkpointStorage.getStatus.mockResolvedValueOnce({ status: 'expired' });
		await expect(
			collect(
				service.resumeForChat({
					agentId,
					projectId,
					runId: 'expired-run',
					toolCallId: 'tc-1',
					resumeData: { value: 'yes' },
				}),
			),
		).rejects.toThrow(UserError);
		expect(checkpointStorage.getStatus).toHaveBeenLastCalledWith('expired-run', agentId);

		checkpointStorage.getStatus.mockResolvedValueOnce({
			status: 'active',
			checkpoint: { persistence: { threadId: 'thread-1', resourceId: 'platform-user-1' } },
		} as never);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		const abortController = new AbortController();
		await collect(
			service.resumeForChat({
				agentId,
				projectId,
				runId: 'run-1',
				toolCallId: 'tc-1',
				resumeData: { value: 'yes' },
				integrationType: 'slack',
				abortSignal: abortController.signal,
			}),
		);
		expect(checkpointStorage.getStatus).toHaveBeenLastCalledWith('run-1', agentId);

		expect(runtime.agent.resume).toHaveBeenCalledWith(
			'stream',
			{ value: 'yes' },
			expect.objectContaining({
				runId: 'run-1',
				toolCallId: 'tc-1',
				abortSignal: expect.any(AbortSignal),
			}),
		);
		expect(externalHooks.run).not.toHaveBeenCalled();
		expect(agentExecutionStatisticsRepository.recordAgentExecution).not.toHaveBeenCalled();
		// After the resumed turn, request any job results that arrived during the approval wait.
		expect(wakeService.onParentTurnFinished).toHaveBeenCalledWith('thread-1');
		expect(JSON.stringify(runtime.agent.resume.mock.calls[0])).not.toContain('platform-user-1');
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({
				threadId: 'thread-1',
				userMessage: null,
				hitlStatus: 'resumed',
				telemetry: {
					runType: 'production',
					configuration: runtime.telemetryConfiguration,
				},
				record: expect.objectContaining({
					timeline: [
						expect.objectContaining({
							type: 'hitl-response',
							toolCallId: 'tc-1',
							response: { value: 'yes' },
						}),
					],
				}),
			}),
		);
	});

	it.each(['private', 'deleted'] as const)(
		'rejects a %s thread on the project checkpoint path',
		async (state) => {
			const { service, checkpointStorage, executionService, runtimeLoader } = makeService();
			checkpointStorage.getStatus.mockResolvedValue({
				status: 'active',
				checkpoint: {
					persistence: { threadId: 'thread-1', resourceId: 'task:task-1' },
				},
			} as never);
			executionService.findThreadById.mockResolvedValue(
				state === 'deleted'
					? null
					: mock<AgentExecutionThread>({
							projectId,
							agentId,
							accessScope: 'user',
							ownerId: userId,
						}),
			);

			await expect(
				collect(
					service.resumeForChat({
						agentId,
						projectId,
						runId: 'run-1',
						toolCallId: 'tc-1',
						resumeData: { approved: true },
						usePublishedVersion: true,
						integrationType: 'task',
					}),
				),
			).rejects.toThrow('does not belong to this chat');
			expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
			expect(executionService.startExecutionRecording).not.toHaveBeenCalled();
		},
	);

	it.each([false, true])(
		'installs an interaction on the checkpoint memory only after a successful claim: %s',
		async (claimed) => {
			const { service, runtimeLoader, checkpointStorage, integrationMessageContextService } =
				makeService();
			const previous: IntegrationMessageContext = {
				...selectedContext,
				interactingUserId: 'original-user',
				messageId: 'original-message',
				agentUserId: 'bot',
				subject: { type: 'issue', id: 'issue-1' },
			};
			const memory = { threadId: 'task-run-1', resourceId: 'task:task-1' };
			checkpointStorage.getStatus.mockResolvedValue({
				status: 'active',
				checkpoint: makeCheckpoint(
					{},
					{
						...memory,
						hostMetadata: encodeIntegrationMessageContext(previous),
					},
				),
			});
			const runtime = makeRuntime();
			runtimeLoader.loadRuntime.mockResolvedValue(runtime);
			runtime.agent.resume.mockImplementation(async (_method, _data, options: ResumeOptions) => {
				expect(integrationMessageContextService.setLatest).not.toHaveBeenCalled();
				expect(
					readIntegrationMessageContext({ ...memory, hostMetadata: options.hostMetadata }),
				).toEqual({
					...selectedContext,
					agentUserId: 'bot',
					subject: { type: 'issue', id: 'issue-1' },
				});
				// The resume merge lets new metadata win, so it must not carry a scope. The checkpoint's stays.
				expect(options.hostMetadata).not.toHaveProperty(EPISODIC_SCOPE_METADATA_KEY);
				if (!claimed) throw new Error('Already handled');
				await options.onResumeClaimed?.();
				return {
					runId: 'run-1',
					stream: makeReadableStream([{ type: 'finish', finishReason: 'stop' }]),
				};
			});
			const result = collect(
				service.resumeForChat({
					agentId,
					projectId,
					runId: 'run-1',
					toolCallId: 'tc-1',
					resumeData: { approved: true },
					messageContext: selectedContext,
					contextConversation: { threadId: 'platform-thread', resourceId: 'selected-user' },
				}),
			);
			if (claimed) {
				await result;
				expect(integrationMessageContextService.setLatest).toHaveBeenCalledWith(
					'task-run-1',
					'task:task-1',
					expect.objectContaining({
						interactingUserId: 'selected-user',
						subject: previous.subject,
					}),
				);
			} else {
				await expect(result).rejects.toThrow('Already handled');
				expect(integrationMessageContextService.setLatest).not.toHaveBeenCalled();
			}
			expect(integrationMessageContextService.getLatest).not.toHaveBeenCalled();
			expect(runtimeLoader.closeRuntime).toHaveBeenCalledWith(runtime.agent, agentId);
		},
	);

	it.each([
		[
			'turns memory off for a checkpoint without a decision on an integration resource',
			'integration:slack:U1',
			undefined,
			true,
		],
		[
			'keeps the decision a checkpoint already stores',
			'integration:slack:U1',
			{ writeScopeId: 'slack:T1:C1', readScopeIds: ['slack:T1:C1'] },
			false,
		],
		['leaves a checkpoint on another resource alone', 'task:task-1', undefined, false],
	])('on resume, %s', async (_label, resourceId, stored, expectsDisabled) => {
		const { service, checkpointStorage, runtimeLoader } = makeService();
		const memory = { threadId: 'thread-1', resourceId };
		checkpointStorage.getStatus.mockResolvedValue({
			status: 'active',
			checkpoint: makeCheckpoint(
				{},
				{ ...memory, ...(stored && { hostMetadata: encodeEpisodicScopeMetadata(stored) }) },
			),
		});
		const runtime = makeRuntime();
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);
		runtime.agent.resume.mockImplementation(async (_method, _data, options: ResumeOptions) => {
			await options.onResumeClaimed?.();
			return {
				runId: 'run-1',
				stream: makeReadableStream([{ type: 'finish', finishReason: 'stop' }]),
			};
		});

		await collect(
			service.resumeForChat({
				agentId,
				projectId,
				runId: 'run-1',
				toolCallId: 'tc-1',
				resumeData: { approved: true },
				messageContext: selectedContext,
			}),
		);

		const sent = runtime.agent.resume.mock.calls[0][2].hostMetadata;
		if (expectsDisabled)
			expect(sent).toMatchObject(encodeEpisodicScopeMetadata({ disabled: true }));
		else expect(sent).not.toHaveProperty(EPISODIC_SCOPE_METADATA_KEY);
	});

	it('reconstructs a resumed runtime from the persisted sandbox scope', async () => {
		const { service, checkpointStorage, runtimeLoader } = makeService(true);
		const runtime = makeRuntime();
		checkpointStorage.getStatus.mockResolvedValue({
			status: 'active',
			checkpoint: {
				persistence: {
					threadId: 'thread-1',
					resourceId: 'platform-user-1',
					hostMetadata: encodeAgentSandboxHostMetadata({
						projectId,
						principalHash: integrationPrincipalHash,
					}),
				},
			},
		} as never);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await collect(
			service.resumeForChat({
				agentId,
				projectId,
				runId: 'run-1',
				toolCallId: 'tc-1',
				resumeData: { value: 'yes' },
				integrationType: 'slack',
			}),
		);

		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
			expect.objectContaining({ sandboxPrincipalHash: integrationPrincipalHash }),
		);
	});

	it('resumes a Run now approval as the starter when another member approves', async () => {
		const { service, checkpointStorage, runtimeLoader, userRepository } = makeService(true);
		const approver = mock<User>({ id: 'user-2' });
		const starter = mock<User>({ id: userId, disabled: false });
		const runtime = makeRuntime();
		userRepository.findByIdWithRole.mockResolvedValue(starter);
		checkpointStorage.getStatus.mockResolvedValue({
			status: 'active',
			checkpoint: {
				persistence: {
					threadId: 'thread-1',
					resourceId: 'task:task-1',
					hostMetadata: {
						...encodeAgentSandboxHostMetadata({
							projectId,
							principalHash: userPrincipalHash,
						}),
						n8nTaskRunStarterUserId: userId,
					},
				},
			},
		} as never);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await collect(
			service.resumeForChat({
				agentId,
				projectId,
				runId: 'run-1',
				toolCallId: 'tc-1',
				resumeData: { approved: true },
				user: approver,
				usePublishedVersion: false,
				source: 'task',
				expectedMemory: { threadId: 'thread-1', resourceId: 'task:task-1' },
			}),
		);

		expect(userRepository.findByIdWithRole).toHaveBeenCalledWith(userId);
		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
			expect.objectContaining({
				user: starter,
				sandboxPrincipalHash: userPrincipalHash,
			}),
		);
	});

	it('rejects a draft resume when the checkpoint principal differs from the caller', async () => {
		const { service, checkpointStorage, runtimeLoader } = makeService(true);
		checkpointStorage.getStatus.mockResolvedValue({
			status: 'active',
			checkpoint: makeCheckpoint(
				{},
				{
					threadId: 'thread-1',
					resourceId: 'draft-chat:user-1',
					hostMetadata: encodeAgentSandboxHostMetadata({
						projectId,
						principalHash: hashAgentSandboxPrincipal({
							type: 'n8n-user',
							userId: 'user-2',
						}),
					}),
				},
			),
		});
		runtimeLoader.loadRuntime.mockResolvedValue(makeRuntime());

		await expect(
			collect(
				service.resumeForChat({
					agentId,
					projectId,
					runId: 'run-1',
					toolCallId: 'tc-1',
					resumeData: { value: 'yes' },
					user,
					usePublishedVersion: false,
					integrationType: N8N_CHAT_INTEGRATION_TYPE,
				}),
			),
		).rejects.toThrow('unavailable');
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it.each([
		['resumes a test chat in its own sandbox', 'test-chat', true],
		['never resumes a test chat in the shared draft sandbox', 'n8n-user', false],
	] as const)('%s', async (_label, checkpointPrincipal, resumes) => {
		const { service, checkpointStorage, runtimeLoader, executionService } = makeService(true);
		const testChatHash = hashAgentSandboxPrincipal({
			type: 'test-chat',
			userId,
			threadId: 'thread-1',
		});
		executionService.findThreadById.mockResolvedValue(
			mock<AgentExecutionThread>({ id: 'thread-1', testChat: true }),
		);
		checkpointStorage.getStatus.mockResolvedValue({
			status: 'active',
			checkpoint: makeCheckpoint(
				{},
				{
					threadId: 'thread-1',
					resourceId: 'draft-chat:user-1',
					hostMetadata: encodeAgentSandboxHostMetadata({
						projectId,
						principalHash: checkpointPrincipal === 'test-chat' ? testChatHash : userPrincipalHash,
					}),
				},
			),
		});
		runtimeLoader.loadRuntime.mockResolvedValue(makeRuntime());
		const session = mock<SimulationSession>();

		const run = collect(
			service.resumeForChat({
				agentId,
				projectId,
				runId: 'run-1',
				toolCallId: 'tc-1',
				resumeData: { value: 'yes' },
				user,
				usePublishedVersion: false,
				integrationType: N8N_CHAT_INTEGRATION_TYPE,
				source: 'instance-ai',
				simulation: vi.fn().mockResolvedValue(session),
			}),
		);

		if (resumes) {
			await run;
			expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
				expect.objectContaining({ sandboxPrincipalHash: testChatHash }),
			);
			expect(session.markTestChat).toHaveBeenCalledExactlyOnceWith('instance-ai');
		} else {
			await expect(run).rejects.toThrow('unavailable');
			expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
		}
	});

	it('rejects an old checkpoint without sandbox scope when workspaces are enabled', async () => {
		const { service, checkpointStorage, runtimeLoader } = makeService(true);
		checkpointStorage.getStatus.mockResolvedValue({
			status: 'active',
			checkpoint: { persistence: { threadId: 'thread-1', resourceId: 'platform-user-1' } },
		} as never);

		await expect(
			collect(
				service.resumeForChat({
					agentId,
					projectId,
					runId: 'run-1',
					toolCallId: 'tc-1',
					resumeData: { value: 'yes' },
					integrationType: 'slack',
				}),
			),
		).rejects.toThrow('unavailable');
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it('persists an aborted resumed stream as cancelled without discarding partial output', async () => {
		const { service, checkpointStorage, runtimeLoader, executionService } = makeService();
		const abortController = new AbortController();
		const runtime = makeRuntime([
			{ type: 'text-start', id: 'text-1' },
			{ type: 'text-delta', id: 'text-1', delta: 'partial resumed answer' },
			{ type: 'error', error: new Error('This operation was aborted') },
			{ type: 'finish', finishReason: 'error' },
		]);
		checkpointStorage.getStatus.mockResolvedValue({
			status: 'active',
			checkpoint: { persistence: { threadId: 'thread-1', resourceId: 'resource-1' } },
		} as never);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);
		const stream = service.resumeForChat({
			agentId,
			projectId,
			runId: 'run-1',
			toolCallId: 'tc-1',
			resumeData: { value: 'yes' },
			abortSignal: abortController.signal,
			onExecutionRecorded: vi.fn(),
		});

		await stream.next();
		await stream.next();
		abortController.abort();
		await collect(stream);

		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({
				userMessage: null,
				hitlStatus: 'resumed',
				record: expect.objectContaining({
					assistantResponse: 'partial resumed answer',
					finishReason: 'cancelled',
					error: null,
					timeline: [
						expect.objectContaining({
							type: 'hitl-response',
							toolCallId: 'tc-1',
							response: { value: 'yes' },
						}),
						expect.objectContaining({ type: 'text', content: 'partial resumed answer' }),
					],
				}),
			}),
		);
	});

	it('atomically cancels only suspended checkpoints owned by the preview user', async () => {
		const { service, checkpointStorage } = makeService();
		const checkpoint = makeCheckpoint();
		checkpointStorage.getStatus.mockResolvedValue({ status: 'active', checkpoint });
		checkpointStorage.cancelSuspended.mockResolvedValue(true);

		await expect(
			service.cancelChatRun({
				agentId,
				runId: 'run-1',
				resourceId: 'draft-chat:user-1',
			}),
		).resolves.toBe(true);
		expect(checkpointStorage.getStatus).toHaveBeenLastCalledWith('run-1', agentId);
		expect(checkpointStorage.cancelSuspended).toHaveBeenCalledWith('run-1', checkpoint, agentId);

		checkpointStorage.cancelSuspended.mockClear();
		await expect(
			service.cancelChatRun({
				agentId,
				runId: 'run-1',
				resourceId: 'draft-chat:another-user',
			}),
		).resolves.toBe(false);
		expect(checkpointStorage.cancelSuspended).not.toHaveBeenCalled();
	});

	it('does not resume a checkpoint outside the expected draft memory scope', async () => {
		const { service, checkpointStorage, runtimeLoader } = makeService();
		checkpointStorage.getStatus.mockResolvedValue({
			status: 'active',
			checkpoint: makeCheckpoint(),
		});

		for (const expectedMemory of [
			{ threadId: 'another-thread', resourceId: 'draft-chat:user-1' },
			{ threadId: 'thread-1', resourceId: 'draft-chat:another-user' },
		]) {
			await expect(
				collect(
					service.resumeForChat({
						agentId,
						projectId,
						runId: 'run-1',
						toolCallId: 'tool-call-1',
						resumeData: { approved: true },
						expectedMemory,
					}),
				),
			).rejects.toThrow('Checkpoint run-1 does not belong to this chat');
		}

		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it('does not directly cancel or resume a delegated child checkpoint', async () => {
		const { service, checkpointStorage, runtimeLoader } = makeService();
		const checkpoint = makeCheckpoint(
			{},
			{
				threadId: 'child-thread-1',
				resourceId: 'draft-chat:user-1',
				delegated: true,
			},
		);
		checkpointStorage.getStatus.mockResolvedValue({ status: 'active', checkpoint });

		await expect(
			service.cancelChatRun({
				agentId,
				runId: 'child-run-1',
				resourceId: 'draft-chat:user-1',
			}),
		).resolves.toBe(false);
		expect(checkpointStorage.cancelSuspended).not.toHaveBeenCalled();
		expect(checkpointStorage.delete).not.toHaveBeenCalled();

		await expect(
			collect(
				service.resumeForChat({
					agentId,
					projectId,
					runId: 'child-run-1',
					toolCallId: 'child-tool-call-1',
					resumeData: { approved: true },
				}),
			),
		).rejects.toThrow('Delegated actions must be resumed through their parent agent');
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it.each([false, true])(
		'expires foreground child checkpoints when cancelling a suspended parent (cancel background jobs: %s)',
		async (cancelBackgroundJobs) => {
			const { service, checkpointStorage, backgroundJobs } = makeService();
			const checkpoint = makeCheckpoint({
				configured: delegatedPending('configured', {
					runId: 'configured-child-run',
					toolCallId: 'configured-child-call',
					taskPath: '/root/configured_0',
					subAgentId: 'configured-agent',
					childCount: 0,
					threadId: 'configured-child-thread',
					resumeContext: {
						agentId: 'configured-agent',
					},
				}),
				inline: delegatedPending('inline', {
					runId: 'inline-child-run',
					toolCallId: 'inline-child-call',
					taskPath: '/root/inline_1',
					subAgentId: 'inline',
					childCount: 1,
					resumeContext: {
						agentId,
					},
				}),
			});
			checkpointStorage.getStatus.mockResolvedValue({ status: 'active', checkpoint });
			checkpointStorage.cancelSuspended.mockResolvedValue(true);

			await expect(
				service.cancelChatRun({
					agentId,
					runId: 'run-1',
					resourceId: 'draft-chat:user-1',
					cancelBackgroundJobs,
				}),
			).resolves.toBe(true);

			if (cancelBackgroundJobs) {
				expect(backgroundJobs.cancelForParent).toHaveBeenCalledWith(
					agentId,
					'thread-1',
					'draft-chat:user-1',
				);
			} else {
				expect(backgroundJobs.cancelForParent).not.toHaveBeenCalled();
			}
			expect(checkpointStorage.delete).toHaveBeenCalledTimes(3);
			expect(checkpointStorage.delete).toHaveBeenCalledWith(
				'configured-child-run',
				'configured-agent',
			);
			expect(checkpointStorage.delete).toHaveBeenCalledWith('inline-child-run', agentId);
			expect(checkpointStorage.delete).toHaveBeenCalledWith('run-1', agentId);
		},
	);

	it('retries child cleanup from retained parent checkpoint references', async () => {
		const { service, checkpointStorage } = makeService();
		const checkpoint = makeCheckpoint({
			delegated: delegatedPending('delegated', {
				runId: 'child-run-1',
				toolCallId: 'child-tool-call-1',
				taskPath: '/root/inline_0',
				subAgentId: 'inline',
				childCount: 0,
			}),
		});
		checkpointStorage.getStatus
			.mockResolvedValueOnce({ status: 'active', checkpoint })
			.mockResolvedValueOnce({ status: 'expired', checkpoint });
		checkpointStorage.cancelSuspended.mockResolvedValue(true);
		checkpointStorage.delete
			.mockRejectedValueOnce(new Error('child checkpoint unavailable'))
			.mockResolvedValue(undefined);

		const request = {
			agentId,
			runId: 'run-1',
			resourceId: 'draft-chat:user-1',
		};
		await expect(service.cancelChatRun(request)).rejects.toThrow('child checkpoint unavailable');
		await expect(service.cancelChatRun(request)).resolves.toBe(true);

		expect(checkpointStorage.cancelSuspended).toHaveBeenCalledOnce();
		expect(checkpointStorage.delete).toHaveBeenNthCalledWith(1, 'child-run-1', agentId);
		expect(checkpointStorage.delete).toHaveBeenNthCalledWith(2, 'child-run-1', agentId);
		expect(checkpointStorage.delete).toHaveBeenNthCalledWith(3, 'run-1', agentId);
	});

	it('continues the agent conversation after an external approval', async () => {
		const { service, checkpointStorage, runtimeLoader } = makeService();
		const toolCallId = 'tc-1';
		const toolName = 'send';
		const runId = 'run-1';
		const call = { toolCallId, toolName, input: {} };
		checkpointStorage.getStatus.mockResolvedValue({
			status: 'active',
			checkpoint: {
				status: 'suspended',
				persistence: { threadId: 'thread-1', resourceId: 'platform-user-1' },
				pendingToolCalls: {
					[toolCallId]: {
						...call,
						runId,
						suspended: true,
						suspendPayload: { type: 'workflow_wait' },
						resumeSchema: {},
						continuation: {
							__agentDecisionWorkflow: true,
							executionId: 'execution-1',
							definitionHash: 'hash',
							backgroundApproval: true,
						},
					},
				},
				messageList: {
					messages: [
						{
							id: 'm-1',
							createdAt: new Date(0),
							role: 'assistant',
							content: [{ ...call, type: 'tool-call', state: 'pending' }],
						},
					],
					historyIds: [],
					inputIds: [],
					responseIds: ['m-1'],
				},
			},
		});
		const result: StreamChunk = {
			type: 'tool-result',
			toolCallId,
			toolName,
			output: {},
		};
		const reply: StreamChunk = {
			type: 'text-delta',
			id: 'reply',
			delta: 'I sent the report.',
		};
		const runtime = makeRuntime([
			{
				type: 'tool-approval',
				phase: 'resolved',
				toolCallId,
				toolName,
				response: { approved: true },
			},
			result,
			reply,
			{ type: 'finish', finishReason: 'stop' },
		]);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		const resumeData = { type: 'workflow_finished', value: 'success' };
		const chunks = await collect(
			service.resumeForChat({
				agentId,
				projectId,
				runId,
				toolCallId,
				resumeData,
				integrationType: 'slack',
			}),
		);
		expect(runtime.agent.resume).toHaveBeenCalledWith(
			'stream',
			resumeData,
			expect.objectContaining({
				continuationInstruction: expect.stringContaining('continue the original request'),
			}),
		);
		expect(chunks).toContainEqual(result);
		expect(chunks.filter((chunk) => chunk.type === 'text-delta')).toEqual([reply]);
	});

	it('passes tracing telemetry returned by AgentRunTracingService into stream() and resume()', async () => {
		const { service, checkpointStorage, runtimeLoader, agentRunTracingService } = makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
		const fakeTelemetry = {
			enabled: true,
			recordInputs: true,
			recordOutputs: true,
			integrations: [],
		};
		agentRunTracingService.build.mockResolvedValue(fakeTelemetry as never);

		await collect(
			service.streamChatResponse({
				access: { accessScope: 'user', ownerId: userId },
				agentInstance: runtime.agent,
				toolRegistry: runtime.toolRegistry,
				mcpServerAttributions: runtime.mcpServerAttributions,
				agentId,
				message: 'hello',
				memory: { threadId: 'thread-1', resourceId: 'resource-1' },
				projectId,
				telemetry: telemetryContext,
				sandboxPrincipalHash: userPrincipalHash,
			}),
		);
		expect(runtime.agent.stream).toHaveBeenCalledWith(
			[{ id: 'message-1', role: 'user', content: [{ type: 'text', text: 'hello' }] }],
			expect.objectContaining({ telemetry: fakeTelemetry }),
		);

		checkpointStorage.getStatus.mockResolvedValueOnce({
			status: 'active',
			checkpoint: { persistence: { threadId: 'thread-1', resourceId: 'platform-user-1' } },
		} as never);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await collect(
			service.resumeForChat({
				agentId,
				projectId,
				runId: 'run-1',
				toolCallId: 'tc-1',
				resumeData: { value: 'yes' },
				integrationType: 'slack',
			}),
		);
		expect(runtime.agent.resume).toHaveBeenCalledWith(
			'stream',
			{ value: 'yes' },
			expect.objectContaining({ telemetry: fakeTelemetry }),
		);
	});

	it.each([true, false])(
		'recovers the original resume source with tracing enabled: %s',
		async (tracingEnabled) => {
			const {
				service,
				checkpointStorage,
				runtimeLoader,
				executionService,
				agentRunTracingService,
				telemetry,
			} = makeService();
			const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);

			Object.defineProperty(agentRunTracingService, 'enabled', { value: tracingEnabled });
			checkpointStorage.getStatus.mockResolvedValueOnce({
				status: 'active',
				checkpoint: { persistence: { threadId: 'thread-1', resourceId: 'platform-user-1' } },
			} as never);
			runtimeLoader.loadRuntime.mockResolvedValue(runtime);
			executionService.findLatestSuspendedRun.mockResolvedValueOnce({
				source: 'telegram',
			} as never);

			await collect(
				service.resumeForChat({
					agentId,
					projectId,
					runId: 'run-1',
					toolCallId: 'tc-1',
					resumeData: { value: 'yes' },
					integrationType: 'telegram',
				}),
			);

			expect(executionService.findLatestSuspendedRun).toHaveBeenCalledWith('thread-1');
			expect(agentRunTracingService.build).toHaveBeenCalledWith(
				expect.objectContaining({ source: 'telegram' }),
			);
			expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
				expect.objectContaining({ source: 'telegram' }),
				expect.any(Date),
			);
			expect(executionService.finalizeExecution).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({ source: 'telegram' }),
			);
			const options = runtime.agent.resume.mock.calls[0][2] as ExecutionOptions;
			options.executionCounter?.incrementTokenCount(15);
			expect(telemetry.trackAgentExecution).toHaveBeenCalledExactlyOnceWith({
				agent_id: agentId,
				run_type: 'production',
				source: 'telegram',
				token_count: 15,
			});
		},
	);

	it('falls back to source "unknown" when no suspended execution is found on resume', async () => {
		const { service, checkpointStorage, runtimeLoader, executionService, agentRunTracingService } =
			makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);

		checkpointStorage.getStatus.mockResolvedValueOnce({
			status: 'active',
			checkpoint: { persistence: { threadId: 'thread-1', resourceId: 'platform-user-1' } },
		} as never);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);
		executionService.findLatestSuspendedRun.mockResolvedValueOnce(null);

		await collect(
			service.resumeForChat({
				agentId,
				projectId,
				runId: 'run-1',
				toolCallId: 'tc-1',
				resumeData: { value: 'yes' },
				integrationType: 'slack',
			}),
		);

		expect(agentRunTracingService.build).toHaveBeenCalledWith(
			expect.objectContaining({ source: 'unknown' }),
		);
	});

	it('records the n8n Chat source without a suspended-run lookup when the caller passes none', async () => {
		const {
			service,
			agentRepository,
			checkpointStorage,
			runtimeLoader,
			executionService,
			agentRunTracingService,
		} = makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
		agentRepository.isN8nChatPublished.mockResolvedValue(true);
		executionService.canUseProductionChatThread.mockResolvedValue(true);
		checkpointStorage.getStatus.mockResolvedValueOnce({
			status: 'active',
			checkpoint: {
				persistence: {
					threadId: 'thread-1',
					resourceId: 'n8n-chat-production:user-1',
					hostMetadata: encodeAgentSandboxHostMetadata({
						projectId,
						principalHash: userPrincipalHash,
					}),
				},
			},
		} as never);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await collect(
			service.resumeForChat({
				agentId,
				projectId,
				user,
				runId: 'run-1',
				toolCallId: 'tc-1',
				resumeData: { value: 'yes' },
				usePublishedVersion: true,
				integrationType: N8N_CHAT_INTEGRATION_TYPE,
				chatSurface: 'n8n-chat',
			}),
		);

		expect(executionService.findLatestSuspendedRun).not.toHaveBeenCalled();
		// The published runtime resolves tools project-wide and attributes the run to the chat user.
		const runtimeParams = runtimeLoader.loadRuntime.mock.calls[0][0];
		expect(runtimeParams.user).toBeUndefined();
		expect(runtimeParams.attributionUserId).toBe(user.id);
		expect(agentRunTracingService.build).toHaveBeenCalledWith(
			expect.objectContaining({ source: 'n8n_chat_production' }),
		);
		expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
			expect.objectContaining({ source: 'n8n_chat_production' }),
			expect.any(Date),
		);
	});

	it('records a repeat suspension and requests a wake for settled background approvals', async () => {
		const { service, checkpointStorage, runtimeLoader, executionService, wakeService } =
			makeService();
		const runtime = makeRuntime([
			{
				type: 'tool-call-suspended',
				toolCallId: 'tc-2',
				toolName: 'agent_builder_ask_questions',
				runId: 'run-2',
			},
		]);

		checkpointStorage.getStatus.mockResolvedValueOnce({
			status: 'active',
			checkpoint: { persistence: { threadId: 'thread-1', resourceId: 'platform-user-1' } },
		} as never);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);

		await collect(
			service.resumeForChat({
				agentId,
				projectId,
				runId: 'run-1',
				toolCallId: 'tc-1',
				resumeData: { value: 'yes' },
				integrationType: 'slack',
			}),
		);

		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({ threadId: 'thread-1', userMessage: null, hitlStatus: 'suspended' }),
		);
		expect(wakeService.onParentTurnFinished).toHaveBeenCalledExactlyOnceWith('thread-1');
		expect(runtimeLoader.closeRuntime).toHaveBeenCalledExactlyOnceWith(runtime.agent, agentId);
	});
});

describe('task approval resume', () => {
	it('resumes an awaiting task thread through the published runtime', async () => {
		const { service, executionService, checkpointStorage } = makeService();
		executionService.findThreadById.mockResolvedValue({
			id: 'thread-1',
			projectId,
			agentId,
			taskId: 'task-1',
			taskVersionId: 'version-1',
			accessScope: 'project',
			ownerId: null,
		} as never);
		executionService.findLatestSuspendedRun.mockResolvedValue({
			source: 'task',
			status: 'awaiting',
		} as never);
		checkpointStorage.findApprovalRunId.mockResolvedValue('run-1');
		const resumeForChat = vi
			.spyOn(service, 'resumeForChat')
			.mockImplementation(async function* () {});

		await service.resumeTaskApproval({
			agentId,
			projectId,
			threadId: 'thread-1',
			user,
			toolCallId: 'call-1',
			resumeData: { approved: true },
		});
		await vi.waitFor(() => {
			expect(resumeForChat).toHaveBeenCalledWith(
				expect.objectContaining({
					runId: 'run-1',
					toolCallId: 'call-1',
					source: 'task',
					usePublishedVersion: true,
					integrationType: 'task',
					expectedMemory: { threadId: 'thread-1', resourceId: 'task:task-1' },
					resumeData: { approved: true },
				}),
			);
		});
	});

	it('scrubs credential material out of a failed resume log', async () => {
		const { service, executionService, checkpointStorage, logger } = makeService();
		executionService.findThreadById.mockResolvedValue({
			id: 'thread-1',
			projectId,
			agentId,
			taskId: 'task-1',
			taskVersionId: 'version-1',
			accessScope: 'project',
			ownerId: null,
		} as never);
		executionService.findLatestSuspendedRun.mockResolvedValue({
			source: 'task',
			status: 'awaiting',
		} as never);
		checkpointStorage.findApprovalRunId.mockResolvedValue('run-1');
		vi.spyOn(service, 'resumeForChat').mockImplementation(async function* () {
			yield* [];
			throw new Error(
				'request to https://api.telegram.org/bot123456789:AAFakeTokenValueForTestingOnly12345/setWebhook failed',
			);
		});

		await service.resumeTaskApproval({
			agentId,
			projectId,
			threadId: 'thread-1',
			user,
			toolCallId: 'call-1',
			resumeData: { approved: true },
		});

		await vi.waitFor(() => {
			const logged = logger.error.mock.calls.at(-1)?.[1] as { error: string };
			expect(logged.error).not.toContain('AAFakeTokenValueForTestingOnly12345');
			expect(logged.error).toContain('setWebhook');
		});
	});

	it('rejects a session that is not an awaiting task run', async () => {
		const { service, executionService, checkpointStorage } = makeService();
		executionService.findLatestSuspendedRun.mockResolvedValue({
			source: 'slack',
			status: 'success',
		} as never);

		await expect(
			service.resumeTaskApproval({
				agentId,
				projectId,
				threadId: 'thread-1',
				user,
				toolCallId: 'call-1',
				resumeData: { approved: false },
			}),
		).rejects.toThrow('This session has no approval to resume');
		expect(checkpointStorage.findApprovalRunId).not.toHaveBeenCalled();
	});
});

describe('resumeInterruptedExecution', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		Container.reset();
	});

	const claimed: RunningAgentExecution = {
		id: 'exec-1',
		threadId: 'thread-1',
		startedAt: new Date(),
		updatedAt: new Date(),
		timeline: [],
		source: null,
		ownerKey: null,
	};

	function fullExecution(source: string) {
		return {
			id: 'exec-1',
			threadId: 'thread-1',
			parentExecutionId: null,
			source,
			startedAt: new Date(),
			inputMessageIds: ['message-1'],
			timeline: [],
			userMessage: 'Hello',
			author: null,
			attachments: null,
		};
	}

	function threadFor(ownerId: string | null, accessScope: 'user' | 'project') {
		return {
			id: 'thread-1',
			agentId,
			projectId,
			agentName: 'Agent',
			ownerId,
			accessScope,
			testChat: false,
			taskId: null,
		};
	}

	function runningStepCheckpoint(hostMetadata?: Record<string, unknown>) {
		return {
			runId: 'run-1',
			state: {
				status: 'running',
				pendingToolCalls: {},
				persistence: {
					threadId: 'thread-1',
					resourceId: 'res-1',
					...(hostMetadata ? { hostMetadata } : {}),
				},
			} as unknown as SerializableAgentState,
		};
	}

	function stubExecute() {
		return vi
			.spyOn(AgentTurnExecutionService.prototype, 'execute')
			.mockImplementation(async function* () {
				yield* [];
			});
	}

	it('resumes a published n8n Chat run with its recorded scope and account', async () => {
		const { service, executionService, checkpointStorage, runtimeLoader, userRepository } =
			makeService(true);
		const principalHash = hashAgentSandboxPrincipal({ type: 'n8n-user', userId });
		const agentAccount = { id: 'account-1' };
		const runtime = { ...makeRuntime(), agentAccount: agentAccount as never };
		executionService.findExecutionById.mockResolvedValueOnce(
			fullExecution(N8N_CHAT_PRODUCTION_SOURCE) as never,
		);
		executionService.findExecutionById.mockResolvedValue({ status: 'success' } as never);
		executionService.findThreadById.mockResolvedValue(threadFor(userId, 'user') as never);
		userRepository.findByIdWithRole.mockResolvedValue(user);
		checkpointStorage.findRunningStepForExecution.mockResolvedValue(
			runningStepCheckpoint(encodeAgentSandboxHostMetadata({ projectId, principalHash })),
		);
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);
		const executeSpy = stubExecute();

		await service.resumeInterruptedExecution(claimed);

		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
			expect.objectContaining({
				usePublishedVersion: true,
				previewChat: false,
				user: undefined,
				attributionUserId: userId,
				integrationType: N8N_CHAT_INTEGRATION_TYPE,
				sandboxPrincipalHash: principalHash,
			}),
		);
		expect(executeSpy).toHaveBeenCalledWith(
			expect.objectContaining({ agentAccount, chatSurface: 'n8n-chat' }),
		);
		const turn = await executeSpy.mock.calls[0][0].prepare();
		expect(turn).toMatchObject({ type: 'crash-resume', runId: 'run-1' });
	});

	it('scopes a resumed draft run to the thread owner', async () => {
		const { service, executionService, checkpointStorage, runtimeLoader, userRepository } =
			makeService();
		executionService.findExecutionById.mockResolvedValueOnce(fullExecution('preview') as never);
		executionService.findExecutionById.mockResolvedValue({ status: 'success' } as never);
		executionService.findThreadById.mockResolvedValue(threadFor(userId, 'user') as never);
		userRepository.findByIdWithRole.mockResolvedValue(user);
		checkpointStorage.findRunningStepForExecution.mockResolvedValue(runningStepCheckpoint());
		runtimeLoader.loadRuntime.mockResolvedValue(makeRuntime());
		stubExecute();

		await service.resumeInterruptedExecution(claimed);

		const params = runtimeLoader.loadRuntime.mock.calls[0][0];
		expect(params).toMatchObject({
			usePublishedVersion: false,
			previewChat: true,
			user,
			integrationType: N8N_CHAT_INTEGRATION_TYPE,
		});
		expect(params).not.toHaveProperty('sandboxPrincipalHash');
	});

	it('resumes an integration run under its own integration type', async () => {
		const { service, executionService, checkpointStorage, runtimeLoader } = makeService();
		executionService.findExecutionById.mockResolvedValueOnce(fullExecution('slack') as never);
		executionService.findExecutionById.mockResolvedValue({ status: 'success' } as never);
		executionService.findThreadById.mockResolvedValue(threadFor(null, 'project') as never);
		checkpointStorage.findRunningStepForExecution.mockResolvedValue(runningStepCheckpoint());
		runtimeLoader.loadRuntime.mockResolvedValue(makeRuntime());
		stubExecute();

		await service.resumeInterruptedExecution(claimed);

		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
			expect.objectContaining({
				usePublishedVersion: true,
				user: undefined,
				integrationType: 'slack',
			}),
		);
	});

	it.each([
		{ source: PUBLIC_API_SOURCE, owner: userId, scope: 'user' as const },
		{ source: 'webhook', owner: null, scope: 'project' as const },
	])('disables background tasks for a recovered $source run', async ({ source, owner, scope }) => {
		const { service, executionService, checkpointStorage, runtimeLoader, userRepository } =
			makeService();
		executionService.findExecutionById.mockResolvedValueOnce(fullExecution(source) as never);
		executionService.findExecutionById.mockResolvedValue({ status: 'success' } as never);
		executionService.findThreadById.mockResolvedValue(threadFor(owner, scope) as never);
		userRepository.findByIdWithRole.mockResolvedValue(user);
		checkpointStorage.findRunningStepForExecution.mockResolvedValue(runningStepCheckpoint());
		runtimeLoader.loadRuntime.mockResolvedValue(makeRuntime());
		stubExecute();

		await service.resumeInterruptedExecution(claimed);

		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith(
			expect.objectContaining({ allowBackgroundTasks: false }),
		);
	});

	it('runs the recovered turn under the budget and telemetry of the agent', async () => {
		const { service, executionService, checkpointStorage, runtimeLoader } = makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }], undefined, {
			enabled: true,
			sessionCostCapUsd: 1,
		});
		executionService.findExecutionById.mockResolvedValueOnce(fullExecution('slack') as never);
		executionService.findExecutionById.mockResolvedValue({ status: 'success' } as never);
		executionService.findThreadById.mockResolvedValue(threadFor(null, 'project') as never);
		checkpointStorage.findRunningStepForExecution.mockResolvedValue(runningStepCheckpoint());
		runtimeLoader.loadRuntime.mockResolvedValue(runtime);
		const executeSpy = stubExecute();

		await service.resumeInterruptedExecution(claimed);

		const turn = await executeSpy.mock.calls[0][0].prepare();
		expect(turn.options).toMatchObject({ stepCheckpoints: true });
		expect(turn.options.executionCounter).toBeDefined();
		expect(turn.options.guardrails?.hooks.length).toBeGreaterThan(0);
	});

	it('marks the run interrupted when a sandbox instance cannot recover its scope', async () => {
		const { service, executionService, checkpointStorage, runtimeLoader, userRepository } =
			makeService(true);
		executionService.findExecutionById.mockResolvedValueOnce(
			fullExecution(N8N_CHAT_PRODUCTION_SOURCE) as never,
		);
		executionService.findExecutionById.mockResolvedValue({ status: 'running' } as never);
		executionService.findThreadById.mockResolvedValue(threadFor(userId, 'user') as never);
		userRepository.findByIdWithRole.mockResolvedValue(user);
		checkpointStorage.findRunningStepForExecution.mockResolvedValue(runningStepCheckpoint());
		const executeSpy = stubExecute();

		await service.resumeInterruptedExecution(claimed);

		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
		expect(executeSpy).not.toHaveBeenCalled();
		expect(executionService.finalizeInterruptedExecution).toHaveBeenCalledWith(claimed, {
			ownerKey: undefined,
		});
	});
});
