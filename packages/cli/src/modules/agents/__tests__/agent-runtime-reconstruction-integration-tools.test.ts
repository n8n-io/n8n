import type { AgentCollectionTelemetryService } from '../agent-collection-telemetry.service';
import type { SafeTestingFlagGate } from '../simulation/safe-testing-flag-gate';
import type { BuiltTool, InterruptibleToolContext, Tool } from '@n8n/agents';
import type { WorkflowsInSkillsFlagGate } from '@/modules/skills';
import type { FolderService } from '@/services/folder.service';
import type { SharedPersonalCredentialsFlagGate } from '@/services/shared-personal-credentials-flag-gate';
import type { AgentPublishHistoryRepository } from '../repositories/agent-publish-history.repository';
import { SlackIntegration } from '../integrations/platforms/slack/slack-integration';
import { N8nChatIntegration } from '../integrations/platforms/n8n-chat/n8n-chat-integration';
import type {
	CredentialsFinderService,
	EventService,
	NodeTypesProxy,
	ProjectScopeService,
	Publisher,
	TelemetryProxy,
	UrlService,
} from '@n8n/backend-services';
import type { AgentMessageSteeringService } from '../agent-message-steering.service';
import type { Mocked } from 'vitest';
import { N8N_CHAT_INTEGRATION_TYPE, type AgentJsonConfig } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { CustomFetch, HttpTransport, OutboundHttp } from '@n8n/backend-network';
import { mockLogger } from '@n8n/backend-test-utils';
import type { AiConfig } from '@n8n/config';
import type {
	CredentialsRepository,
	AgentExecutionStatisticsRepository,
	ServiceAccountRepository,
	TransactionRunner,
	Person,
	UserRepository,
	CredentialsEntity,
	ProjectRelationRepository,
	ProjectRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';
import type { InstanceSettings } from 'n8n-core';

import type { N8nChatFlagService } from '../integrations/platforms/n8n-chat/n8n-chat-flag.service';
import type { AgentsSettingsService } from '../agents-settings.service';

import type { ActiveExecutions } from '@/active-executions';
import type { ExternalHooks } from '@/external-hooks';
import { CredentialsService } from '@/credentials/credentials.service';
import type { EphemeralNodeExecutor } from '@/node-execution';
import type { OauthService } from '@/oauth/oauth.service';
import type { AiGatewayService } from '@/services/ai-gateway.service';
import type { AiService } from '@/services/ai.service';
import type { TagService } from '@/services/tag.service';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import type { AgentChatAttachmentService } from '../agent-chat-attachment.service';
import { AgentConfigPreparationService } from '../agent-config-preparation.service';
import { AgentConfigService } from '../agent-config.service';
import type { NodeToolAiGatewayService } from '../json-config/node-tool-ai-gateway.service';
import type { AgentBackgroundJobRepository } from '../repositories/agent-background-job.repository';
import type { AgentBackgroundJobService } from '../background/agent-background-job.service';
import { AgentExecutionOrchestratorService } from '../agent-execution-orchestrator.service';
import type { AgentExecutionService } from '../agent-execution.service';
import type { AgentMessageQueueService } from '../agent-message-queue.service';
import type { AgentChatExecutionService } from '../agent-chat-execution.service';
import { AgentIntegrationPersistenceService } from '../agent-integration-persistence.service';
import type { KnowledgeStorageUsageService } from '@/modules/knowledge/files/knowledge-storage-usage.service';
import type { KnowledgeRetrievalService } from '@/modules/knowledge/retrieval/knowledge-retrieval.service';
import type { AgentModificationTelemetryService } from '../agent-modification-telemetry.service';
import type { AgentKnowledgeService } from '../agent-knowledge.service';
import { AgentPublishService } from '../agent-publish.service';
import type { AgentSetupCompletionService } from '../agent-setup-completion.service';
import type { AgentRunTracingService } from '../agent-run-tracing.service';
import type { AgentGoalBasedFlagGate } from '../agent-goal-based-flag-gate';
import { AgentRuntimeLoaderService } from '../agent-runtime-loader.service';
import { AgentTurnExecutionService } from '../agent-turn-execution.service';
import type { AgentToolApprovalService } from '../agent-tool-approval.service';
import { AgentRuntimeReconstructionService } from '../agent-runtime-reconstruction.service';
import type { AgentKnowledgeUsageTracker } from '../agent-knowledge-usage-tracker';
import type { AgentSandboxRuntimeService } from '../agent-sandbox-runtime.service';
import { AgentSaveCompletionService } from '../agent-save-completion.service';
import type { AgentSkillVersionTelemetryService } from '../agent-skill-version-telemetry.service';
import { AgentDefinitionService } from '../agent-definition.service';
import type { AgentServiceAccountService } from '../agent-service-account.service';
import type { AgentUpdateBroadcaster } from '../agent-update-broadcaster';
import type { AgentUsageTelemetryService } from '../agent-usage-telemetry.service';

import type { AgentTaskService } from '../agent-task.service';
import { AgentsService } from '../agents.service';
import { AgentTestChatService } from '../agent-test-chat.service';
import { AgentValidationService } from '../agent-validation.service';
import type { AgentWorkspaceService } from '../agent-workspace.service';
import type { AgentHistory } from '../entities/agent-history.entity';
import type { AgentTaskSnapshot } from '../entities/agent-task-snapshot.entity';
import type { Agent } from '../entities/agent.entity';
import { ChatIntegrationRegistry } from '../integrations/agent-chat-integration';
import { ChatIntegrationActionExecutor } from '../integrations/integration-action-executor';
import { ChatIntegrationContextQueryExecutor } from '../integrations/integration-context-query-executor';
import { IntegrationMessageContextService } from '../integrations/integration-message-context.service';
import type { N8NCheckpointStorage } from '../integrations/n8n-checkpoint-storage';
import type { N8nMemory } from '../integrations/n8n-memory';
import type { KnowledgeFileRepository } from '@/modules/knowledge/repositories/knowledge-file.repository';
import type { AgentHistoryRepository } from '../repositories/agent-history.repository';
import type { AgentTaskSnapshotRepository } from '../repositories/agent-task-snapshot.repository';
import type { AgentTaskRepository } from '../repositories/agent-task.repository';
import type { AgentRepository } from '../repositories/agent.repository';
import type { AgentSecureRuntime } from '../runtime/agent-secure-runtime';
import { SubAgentRunner } from '../sub-agents/sub-agent-runner';
import type { SubAgentCleanupService } from '../sub-agents/sub-agent-cleanup.service';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { AgentPolicyService } from '@/modules/agents/agent-policy.service';
import { makeKnowledgeAvailabilityService } from '@/modules/knowledge/__tests__/test-utils/knowledge-availability.service';
import { createAgentSkillRefsService } from './test-utils/stored-agent-config';
import type { AgentSandboxFilesService } from '../agent-sandbox-files.service';
import type { CustomFieldValuesProxyService } from '@/services/custom-field-values-proxy.service';

const agentId = 'agent-1';
const projectId = 'project-1';
const userId = 'user-1';
const versionId = 'v1';
type N8nMemoryImplementation = ReturnType<N8nMemory['getImplementation']>;
const testPerson = { id: userId, firstName: 'Test', lastName: 'User' } as Person;
const testUserAuthor = `${testPerson.firstName} ${testPerson.lastName}`;
let credentialsService: Mocked<CredentialsService>;

function makeAgent(overrides: Partial<Agent> = {}): Agent {
	return {
		id: agentId,
		versionId,
		schema: null,
		activeVersionId: null,
		activeVersion: null,
		integrations: [],
		tools: {},
		skills: {},
		updatedAt: new Date(),
		...overrides,
	} as unknown as Agent;
}

function makeAgentHistory(overrides: Partial<AgentHistory> = {}): AgentHistory {
	return {
		versionId,
		agentId,
		schema: null,
		tools: null,
		skills: null,
		publishedById: null,
		author: testUserAuthor,
		...overrides,
	} as unknown as AgentHistory;
}

function makeRuntimeReconstructionService(
	_modules: string[] = [],
): AgentRuntimeReconstructionService {
	const transport = mock<HttpTransport>();
	transport.asCustomFetch.mockReturnValue(vi.fn() as unknown as CustomFetch);
	const outboundHttp = mock<OutboundHttp>();
	outboundHttp.transport.mockReturnValue(transport);
	return new AgentRuntimeReconstructionService(
		mock<Logger>(),
		mock<AgentRepository>(),
		mock<ActiveExecutions>(),
		mock<WorkflowRepository>(),
		mock<N8NCheckpointStorage>(),
		mock<AgentSecureRuntime>(),
		mock<EphemeralNodeExecutor>(),
		mock<N8nMemory>(),
		mock<OauthService>(),
		mock(),
		mock<AgentSandboxRuntimeService>(),
		mock<AiService>(),
		outboundHttp,
		mock<AgentWorkspaceService>(),
		mock<KnowledgeRetrievalService>(),
		mock<CredentialsFinderService>(),
		mock<WorkflowFinderService>(),
		mock<AgentChatAttachmentService>(),
		mock<CredentialsService>(),
		mock<AgentKnowledgeUsageTracker>(),
		makeKnowledgeAvailabilityService(),
		mock<AgentSandboxFilesService>(),
		mock<WorkflowsInSkillsFlagGate>(),
		mock<KnowledgeStorageUsageService>(),
		enabledSharedPersonalCredentialsFlagGate(),
	);
}

function enabledSharedPersonalCredentialsFlagGate(): SharedPersonalCredentialsFlagGate {
	const gate = mock<SharedPersonalCredentialsFlagGate>();
	gate.isEnabled.mockResolvedValue(true);
	return gate;
}

function makeTaskSnapshot(overrides: Partial<AgentTaskSnapshot> = {}): AgentTaskSnapshot {
	return {
		versionId: 'published-version-id',
		taskId: 'keep',
		enabled: true,
		name: 'Keep',
		objective: 'Keep objective',
		cronExpression: '0 9 * * *',
		...overrides,
	} as AgentTaskSnapshot;
}

function mockProjectCredentials(credentialIds: string[]): void {
	credentialsService.findAllCredentialIdsForProject.mockResolvedValue(
		credentialIds.map(
			(id) =>
				({
					id,
					name: id,
					type: 'openAiApi',
				}) as CredentialsEntity,
		),
	);
	credentialsService.findAllGlobalCredentialIds.mockResolvedValue([]);
}

// Publish/unpublish/delete call into AgentTaskService via the DI container; the
// hooks await `requestReconcile(...)`, so the mock must resolve.
function mockAgentTaskService(): ReturnType<typeof mock<AgentTaskService>> {
	const taskService = mock<AgentTaskService>();
	taskService.requestReconcile.mockResolvedValue(undefined);
	taskService.registerEnabledForAgent.mockResolvedValue(undefined);
	return taskService;
}

function markSharedTestSetupAsUsed(...values: unknown[]) {
	return values.length;
}

describe('AgentRuntimeReconstructionService integration tools', () => {
	let service: AgentExecutionOrchestratorService;

	let agentRepository: Mocked<AgentRepository>;
	let agentTaskRepository: Mocked<AgentTaskRepository>;
	let agentTaskSnapshotRepository: Mocked<AgentTaskSnapshotRepository>;
	let agentHistoryRepository: Mocked<AgentHistoryRepository>;
	let n8nMemory: Mocked<N8nMemory>;
	let memoryBackend: Mocked<N8nMemoryImplementation>;
	let n8nCheckpointStorage: Mocked<N8NCheckpointStorage>;
	let agentExecutionService: Mocked<AgentExecutionService>;
	let agentKnowledgeService: Mocked<AgentKnowledgeService>;
	let publisher: Mocked<Publisher>;
	let telemetry: Mocked<TelemetryProxy>;
	let runtimeLoader: AgentRuntimeLoaderService;
	let agentConfigService: AgentConfigService;
	let agentExecutionOrchestratorService: AgentExecutionOrchestratorService;
	let agentIntegrationPersistenceService: AgentIntegrationPersistenceService;
	let agentPublishService: AgentPublishService;
	let agentTestChatService: AgentTestChatService;
	let agentValidationService: AgentValidationService;
	let agentsService: AgentsService;

	beforeEach(() => {
		vi.clearAllMocks();

		agentRepository = mock<AgentRepository>();
		agentTaskRepository = mock<AgentTaskRepository>();
		agentTaskSnapshotRepository = mock<AgentTaskSnapshotRepository>();
		agentTaskSnapshotRepository.findByVersionId.mockResolvedValue([]);
		agentHistoryRepository = mock<AgentHistoryRepository>();
		n8nMemory = mock<N8nMemory>();
		memoryBackend = mock<N8nMemoryImplementation>();
		n8nMemory.getImplementation.mockReturnValue(memoryBackend);
		n8nCheckpointStorage = mock<N8NCheckpointStorage>();
		agentExecutionService = mock<AgentExecutionService>();
		agentExecutionService.getAbortSignal.mockReturnValue(new AbortController().signal);
		agentKnowledgeService = mock<AgentKnowledgeService>();
		publisher = mock<Publisher>();
		publisher.publishCommand.mockResolvedValue();
		telemetry = mock<TelemetryProxy>();
		const logger = mockLogger();

		credentialsService = mock<CredentialsService>();
		Container.set(CredentialsService, credentialsService);
		const projectRelationRepository = mock<ProjectRelationRepository>();
		const agentRuntimeReconstructionService = mock<AgentRuntimeReconstructionService>();
		const chatIntegrationRegistry = mock<ChatIntegrationRegistry>();
		const agentSandboxRuntimeService = mock<AgentSandboxRuntimeService>({
			isEnabled: () => false,
		});

		const skillRefs = createAgentSkillRefsService();
		const goalBasedFlags = mock<AgentGoalBasedFlagGate>();
		goalBasedFlags.resolveFlags.mockResolvedValue({
			planToolsEnabled: false,
			backgroundTasksEnabled: false,
		});
		runtimeLoader = new AgentRuntimeLoaderService(
			logger,
			agentRepository,
			agentRuntimeReconstructionService,
			credentialsService,
			agentSandboxRuntimeService,
			skillRefs,
			goalBasedFlags,
			mock<ServiceAccountRepository>(),
			mock<AgentCollectionTelemetryService>(),
			mock<SafeTestingFlagGate>(),
		);
		Container.set(AgentRuntimeLoaderService, runtimeLoader);
		const modificationTelemetry = mock<AgentModificationTelemetryService>();
		const skillVersionTelemetry = mock<AgentSkillVersionTelemetryService>();
		const agentUpdateBroadcaster = mock<AgentUpdateBroadcaster>();
		const saveCompletion = new AgentSaveCompletionService(
			mock<EventService>(),
			agentUpdateBroadcaster,
			modificationTelemetry,
			skillVersionTelemetry,
		);
		const transactionRunner = mock<TransactionRunner>();
		transactionRunner.run.mockImplementation(async (ctx, fn) => await fn(ctx));
		agentRepository.hasRevision.mockResolvedValue(true);
		const definitionService = new AgentDefinitionService(
			agentTaskRepository,
			agentHistoryRepository,
			agentTaskSnapshotRepository,
			agentRepository,
			transactionRunner,
			skillRefs,
		);
		agentConfigService = new AgentConfigService(
			logger,
			agentRepository,
			agentTaskRepository,
			new AgentConfigPreparationService(
				credentialsService,
				mock<WorkflowRepository>(),
				mock<NodeToolAiGatewayService>(),
				agentRepository,
				agentTaskRepository,
				skillRefs,
				new AgentPolicyService(new PolicyEnforcementService(), mock<AgentRepository>()),
				mock<CredentialsFinderService>({
					findCredentialForUser: async (id: string) => ({ id }) as never,
				}),
				enabledSharedPersonalCredentialsFlagGate(),
			),
			mock<AgentSetupCompletionService>(),
			transactionRunner,
			saveCompletion,
			skillRefs,
			mock<ChatIntegrationRegistry>(),
			mock<AgentDefinitionService>(),
			skillVersionTelemetry,
			mock<CustomFieldValuesProxyService>(),
		);
		agentExecutionOrchestratorService = new AgentExecutionOrchestratorService(
			logger,
			n8nCheckpointStorage,
			agentExecutionService,
			new AgentTurnExecutionService(
				logger,
				agentExecutionService,
				mock<AgentChatExecutionService>(),
				mock<AgentMessageQueueService>(),
				mock<AgentMessageSteeringService>(),
				mock<AgentToolApprovalService>(),
				mock<AgentKnowledgeUsageTracker>(),
				mock<AgentSandboxFilesService>(),
				mock<EventService>(),
			),
			mock<AgentUsageTelemetryService>(),
			runtimeLoader,
			mock<IntegrationMessageContextService>(),
			mock<AgentRunTracingService>(),
			mock<ExternalHooks>(),
			agentSandboxRuntimeService,
			agentRepository,
			mock<AiConfig>(),
			mock<AgentChatExecutionService>(),
			mock<AgentBackgroundJobRepository>(),
			mock<AgentBackgroundJobService>(),
			mock<AgentsSettingsService>(),
			skillRefs,
			mock<UserRepository>(),
			mock<AgentExecutionStatisticsRepository>(),
		);
		agentIntegrationPersistenceService = new AgentIntegrationPersistenceService(
			agentRepository,
			chatIntegrationRegistry,
			mock<EventService>(),
			modificationTelemetry,
			credentialsService,
			mock<AgentSetupCompletionService>(),
			skillRefs,
			mock<N8nChatFlagService>(),
			mock<AgentDefinitionService>(),
			transactionRunner,
			mock<UrlService>(),
			skillVersionTelemetry,
		);
		agentValidationService = new AgentValidationService(
			agentRepository,
			definitionService,
			mock<NodeTypesProxy>(),
			mock<WorkflowRepository>(),
			chatIntegrationRegistry,
			mock<AiGatewayService>(),
			skillRefs,
			// No enforcement implementation is registered, so every evaluation comes back clear.
			new AgentPolicyService(new PolicyEnforcementService(), mock<AgentRepository>()),
			mock<WorkflowsInSkillsFlagGate>(),
			mock<WorkflowFinderService>(),
		);
		agentPublishService = new AgentPublishService(
			logger,
			agentRepository,
			agentHistoryRepository,
			agentValidationService,
			credentialsService,
			telemetry,
			mock<EventService>(),
			mock<AgentSetupCompletionService>(),
			mock<AgentUpdateBroadcaster>(),
			transactionRunner,
			saveCompletion,
			definitionService,
			new AgentPolicyService(new PolicyEnforcementService(), mock<AgentRepository>()),
			skillRefs,
			mock<KnowledgeFileRepository>({
				getKnowledgeTotals: async () => ({ fileCount: 0, totalBytes: 0 }),
			}),
			mock<AgentPublishHistoryRepository>(),
			makeKnowledgeAvailabilityService(),
			skillVersionTelemetry,
			mock<InstanceSettings>(),
			mock<CredentialsRepository>(),
			mock<KnowledgeStorageUsageService>({
				getAgentUsedBytes: async () => 0,
			}),
		);
		agentTestChatService = new AgentTestChatService(n8nMemory, mock<AgentChatAttachmentService>());
		agentsService = new AgentsService(
			logger,
			agentRepository,
			projectRelationRepository,
			mock<ProjectRepository>(),
			mock<AgentChatAttachmentService>(),
			agentKnowledgeService,
			agentTestChatService,
			agentTaskRepository,
			mock<SubAgentCleanupService>(),
			mock<EventService>(),
			agentExecutionService,
			credentialsService,
			mock<ProjectScopeService>(),
			mock<AgentsSettingsService>(),
			new AgentPolicyService(new PolicyEnforcementService(), mock<AgentRepository>()),
			skillRefs,
			transactionRunner,
			mock<AgentConfigPreparationService>(),
			saveCompletion,
			mock<AgentSetupCompletionService>(),
			mock<N8nChatFlagService>(),
			mock<AgentDefinitionService>(),
			mock(),
			mock<TagService>(),
			mock<FolderService>(),
			mock(),
			mock<AgentServiceAccountService>(),
			skillVersionTelemetry,
			mock<CustomFieldValuesProxyService>(),
		);
		service = agentExecutionOrchestratorService;
		markSharedTestSetupAsUsed(
			makeAgent,
			makeAgentHistory,
			makeRuntimeReconstructionService,
			makeTaskSnapshot,
			mockProjectCredentials,
			mockAgentTaskService,
			service,
			agentConfigService,
			agentIntegrationPersistenceService,
			agentPublishService,
			agentValidationService,
			agentsService,
		);
	});

	afterEach(() => {
		Container.reset();
	});

	describe('integration runtime tools', () => {
		beforeEach(() => {
			Container.set(SubAgentRunner, mock<SubAgentRunner>());
		});

		it.each([false, true])(
			'attaches eager conversation tools with n8n Chat=%s',
			async (n8nChat) => {
				const registry = new ChatIntegrationRegistry();
				registry.register(new SlackIntegration(mock<AgentRepository>(), mock()));
				registry.register(new N8nChatIntegration(mock()));
				Container.set(ChatIntegrationRegistry, registry);
				Container.set(IntegrationMessageContextService, mock<IntegrationMessageContextService>());
				Container.set(ChatIntegrationActionExecutor, mock<ChatIntegrationActionExecutor>());
				Container.set(
					ChatIntegrationContextQueryExecutor,
					mock<ChatIntegrationContextQueryExecutor>(),
				);
				const attachedEager: BuiltTool[] = [];
				const attachedDeferred: Array<{ tool: BuiltTool; options?: unknown }> = [];
				const pushBuilt = (
					target: BuiltTool[],
					tools: Tool | BuiltTool | Array<Tool | BuiltTool>,
				) => {
					for (const tool of Array.isArray(tools) ? tools : [tools]) {
						target.push(
							'build' in tool && typeof tool.build === 'function'
								? tool.build()
								: (tool as BuiltTool),
						);
					}
				};
				// Like Agent.tool / Agent.deferredTool: takes builders or built tools.
				const agent = {
					tool: (tools: Tool | BuiltTool | Array<Tool | BuiltTool>) => {
						pushBuilt(attachedEager, tools);
					},
					deferredTool: (tools: Tool | BuiltTool | Array<Tool | BuiltTool>, options?: unknown) => {
						const built: BuiltTool[] = [];
						pushBuilt(built, tools);
						for (const tool of built) attachedDeferred.push({ tool, options });
					},
				};
				await (
					makeRuntimeReconstructionService() as unknown as {
						attachIntegrationTools(params: Record<string, unknown>): Promise<void>;
					}
				).attachIntegrationTools({
					agent,
					agentId,
					projectId,
					integrationType: n8nChat ? N8N_CHAT_INTEGRATION_TYPE : undefined,
					credentialIntegrations: n8nChat
						? []
						: [
								{ type: 'slack', credentialId: 'cred-a' },
								{ type: 'slack', credentialId: 'cred-b' },
							],
				});
				const attached = [...attachedDeferred.map(({ tool }) => tool), ...attachedEager];
				expect(attachedDeferred.map(({ tool }) => tool.name)).toEqual(
					n8nChat
						? ['chat_context', 'chat_action']
						: ['slack_context', 'slack_action', 'slack_2_context', 'slack_2_action'],
				);
				expect(attachedEager.map(({ name }) => name)).toEqual(n8nChat ? [] : ['do_not_respond']);
				for (const { options } of attachedDeferred) {
					expect(options).toEqual({
						group: n8nChat ? N8N_CHAT_INTEGRATION_TYPE : 'slack',
						groupDescription: expect.stringContaining(
							n8nChat ? `${N8N_CHAT_INTEGRATION_TYPE} channel tools` : 'slack channel tools',
						),
					});
				}
				// A test run tells integration tools apart by this tag.
				for (const tool of attached) expect(tool.metadata).toEqual({ kind: 'integration' });
				const actions = attached.filter(({ name }) => name.endsWith('_action'));
				for (const action of actions) {
					expect(action.systemInstruction).toContain('Search your tools');
					expect(action.systemInstruction).toContain('rich messages');
					expect(action.systemInstruction).toContain(action.name);
					expect(action.description).toContain('Generic card examples:');
				}
				for (const tool of attached.filter(({ name }) => name === 'do_not_respond')) {
					expect(tool.providerOptions).toEqual({
						anthropic: { deferLoading: false },
						openai: { deferLoading: false },
					});
				}
			},
		);

		it.each([true, false])(
			'adds approval guidance only for supported actions (match: %s)',
			async (matches) => {
				const registry = new ChatIntegrationRegistry();
				registry.register(new SlackIntegration(mock<AgentRepository>(), mock()));
				Container.set(ChatIntegrationRegistry, registry);
				Container.set(IntegrationMessageContextService, mock<IntegrationMessageContextService>());
				const executor = mock<ChatIntegrationActionExecutor>();
				executor.execute.mockResolvedValue({ ok: true });
				Container.set(ChatIntegrationActionExecutor, executor);
				Container.set(
					ChatIntegrationContextQueryExecutor,
					mock<ChatIntegrationContextQueryExecutor>(),
				);
				const attached: BuiltTool[] = [];
				await (
					makeRuntimeReconstructionService() as unknown as {
						attachIntegrationTools(params: Record<string, unknown>): Promise<void>;
					}
				).attachIntegrationTools({
					agent: {
						tool: (tool: BuiltTool) => attached.push(tool),
						deferredTool: (tool: BuiltTool) => attached.push(tool),
					},
					agentId,
					projectId,
					credentialIntegrations: [
						{
							type: 'slack',
							credentialId: 'cred-a',
							approval: {
								mode: 'selected',
								tools: [matches ? 'send_channel_message' : 'send_template'],
							},
						},
					],
				});
				const action = attached.find(({ name }) => name === 'slack_action')!;
				const suspend = vi.fn();
				const ctx: InterruptibleToolContext = { suspend, resumeData: undefined };
				if (matches) {
					expect(action.description).toContain(
						'Actions that require approval: send_channel_message. Call each of these actions on its own.',
					);
					expect(action.inputSchema).toHaveProperty('properties.__approvalDescription');
					expect(action.inputSchema).not.toMatchObject({
						required: expect.arrayContaining(['__approvalDescription']),
					});
					const sendToChannel = {
						action: 'send_channel_message',
						input: { channelId: 'slack:C999', message: { text: 'Hi' } },
					};
					await expect(action.handler!(sendToChannel, ctx)).rejects.toThrow(
						'Include __approvalDescription',
					);
					await action.handler!(
						{ ...sendToChannel, __approvalDescription: 'Send a channel message.' },
						ctx,
					);
					expect(suspend).toHaveBeenCalledWith(
						expect.objectContaining({ type: 'approval', description: 'Send a channel message.' }),
						expect.anything(),
					);
					expect(executor.execute).not.toHaveBeenCalled();
					suspend.mockClear();
				} else {
					expect(action.description).not.toContain('Actions that require approval:');
					expect(action.inputSchema).not.toHaveProperty('properties.__approvalDescription');
				}
				await action.handler!(
					{ action: 'send_dm', input: { userId: 'slack:U1', message: { text: 'Hi' } } },
					ctx,
				);
				expect(suspend).not.toHaveBeenCalled();
				expect(executor.execute).toHaveBeenCalledWith(
					expect.objectContaining({ action: 'send_dm' }),
				);
			},
		);

		it('injects each credential integration context/action tool only once', async () => {
			const integrationRegistry = new ChatIntegrationRegistry();
			Container.set(ChatIntegrationRegistry, integrationRegistry);
			Container.set(IntegrationMessageContextService, mock<IntegrationMessageContextService>());
			Container.set(ChatIntegrationActionExecutor, mock<ChatIntegrationActionExecutor>());
			Container.set(
				ChatIntegrationContextQueryExecutor,
				mock<ChatIntegrationContextQueryExecutor>(),
			);

			const deferredToolNames: string[] = [];
			const runtimeAgent = {
				toolDeferral: vi.fn(),
				tool: vi.fn(),
				deferredTool: vi.fn((tool: { name?: string } | Array<{ name?: string }>) => {
					for (const item of Array.isArray(tool) ? tool : [tool]) {
						if (item.name) deferredToolNames.push(item.name);
					}
				}),
				on: vi.fn(),
				hasCheckpointStorage: vi.fn().mockReturnValue(true),
				checkpoint: vi.fn(),
				fileStore: vi.fn(),
			};

			const reconstructionService = makeRuntimeReconstructionService();
			await (
				reconstructionService as unknown as {
					injectRuntimeDependencies(params: {
						agent: typeof runtimeAgent;
						agentId: string;
						projectId: string;
						credentialProvider: unknown;
						runtimeProfile: 'top-level';
						config: AgentJsonConfig;
						subAgentDelegation: {
							sourcesById: Record<string, never>;
							availableSubAgents: [];
						};
						parentAgentIdForDelegation: string;
						credentialIntegrations: Array<{ type: string; credentialId: string }>;
					}): Promise<void>;
				}
			).injectRuntimeDependencies({
				agent: runtimeAgent,
				agentId,
				projectId,
				credentialProvider: mock(),
				runtimeProfile: 'top-level',
				config: {
					name: 'Test Agent',
					model: 'anthropic/claude-sonnet-5-5',
					instructions: 'Be helpful',
				},
				parentAgentIdForDelegation: agentId,
				subAgentDelegation: {
					sourcesById: {},
					availableSubAgents: [],
				},
				credentialIntegrations: [{ type: 'slack', credentialId: 'cred-slack' }],
			});

			expect(runtimeAgent.toolDeferral).toHaveBeenCalledWith({ mode: 'tool-catalog' });

			expect(deferredToolNames.filter((name) => name === 'slack_context')).toHaveLength(1);
			expect(deferredToolNames.filter((name) => name === 'slack_action')).toHaveLength(1);
		});

		it('injects no channel tools for the webhook channel', async () => {
			Container.set(ChatIntegrationRegistry, new ChatIntegrationRegistry());
			Container.set(IntegrationMessageContextService, mock<IntegrationMessageContextService>());
			Container.set(ChatIntegrationActionExecutor, mock<ChatIntegrationActionExecutor>());
			Container.set(
				ChatIntegrationContextQueryExecutor,
				mock<ChatIntegrationContextQueryExecutor>(),
			);
			const runtimeAgent = {
				toolDeferral: vi.fn(),
				tool: vi.fn(),
				deferredTool: vi.fn(),
				on: vi.fn(),
				hasCheckpointStorage: vi.fn().mockReturnValue(true),
				checkpoint: vi.fn(),
				fileStore: vi.fn(),
			};

			await (
				makeRuntimeReconstructionService() as unknown as {
					injectRuntimeDependencies(params: Record<string, unknown>): Promise<void>;
				}
			).injectRuntimeDependencies({
				agent: runtimeAgent,
				agentId,
				projectId,
				credentialProvider: mock(),
				runtimeProfile: 'top-level',
				config: { name: 'Test Agent', model: 'anthropic/claude-sonnet-5-5', instructions: 'Hi' },
				parentAgentIdForDelegation: agentId,
				subAgentDelegation: { sourcesById: {}, availableSubAgents: [] },
				credentialIntegrations: [
					{ type: 'webhook', credentialId: '', settings: { authentication: 'none' } },
				],
			});

			// Each call passes one tool or an array of tools.
			const toolNames = runtimeAgent.tool.mock.calls
				.flat(2)
				.map((tool: { name?: string }) => tool.name);
			expect(toolNames.filter((name) => name?.startsWith('webhook'))).toEqual([]);
		});
	});
});
