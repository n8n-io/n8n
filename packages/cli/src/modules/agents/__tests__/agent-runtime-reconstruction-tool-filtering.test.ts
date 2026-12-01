import type * as agents from '@n8n/agents';
import type { CredentialProvider } from '@n8n/agents';
import {
	N8N_CHAT_INTEGRATION_TYPE,
	AI_GATEWAY_MANAGED_TAG,
	type AgentIntegrationConfig,
	type AgentJsonConfig,
	type AgentJsonSkillConfig,
	type AgentJsonToolConfig,
} from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { CustomFetch, HttpTransport, OutboundHttp } from '@n8n/backend-network';
import { AgentsConfig } from '@n8n/config';
import type {
	CredentialsEntity,
	PersonRepository,
	User,
	WorkflowEntity,
	WorkflowHistory,
	WorkflowRepository,
} from '@n8n/db';
import type { INode } from 'n8n-workflow';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { WorkflowsInSkillsFlagGate } from '@/modules/skills';
import type { ActiveExecutions } from '@/active-executions';
import type {
	CredentialsFinderService,
	ExecutionRedactionServiceProxy,
} from '@n8n/backend-services';
import { SubworkflowPolicyChecker } from '@/executions/pre-execution-checks';
import type { EphemeralNodeExecutor } from '@/node-execution';
import type { OauthService } from '@/oauth/oauth.service';
import { userHasScopes } from '@/permissions.ee/check-access';
import type { AiService } from '@/services/ai.service';
import { WorkflowRunner } from '@/workflow-runner';
import type { CredentialsService } from '@/credentials/credentials.service';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { CallableWorkflowLoader } from '@/workflows/callable/callable-workflow-loader.service';
import { CallableWorkflowUnavailableError } from '@/workflows/callable/callable-workflow-unavailable.error';
import { makeKnowledgeAvailabilityService } from '@/modules/knowledge/__tests__/test-utils/knowledge-availability.service';

import { AgentsCredentialProvider } from '../adapters/agents-credential-provider';
import type { AgentChatAttachmentService } from '../agent-chat-attachment.service';
import type { KnowledgeRetrievalService } from '@/modules/knowledge/retrieval/knowledge-retrieval.service';
import { AgentRuntimeReconstructionService } from '../agent-runtime-reconstruction.service';
import { AgentSkillWorkflowTelemetry } from '../agent-skill-workflow-telemetry.service';
import { AgentDecisionWorkflowService } from '../approval/agent-decision-workflow.service';
import type { AgentKnowledgeUsageTracker } from '../agent-knowledge-usage-tracker';
import type { AgentSandboxRuntimeService } from '../agent-sandbox-runtime.service';
import type { AgentWorkspaceService } from '../agent-workspace.service';
import type { ProjectAgent } from '../entities/agent.entity';
import { resolveAgentRunSource, type AgentRunSource } from '../utils/agent-published-snapshot';
import { createAgentSkillRefsService, storedAgentConfig } from './test-utils/stored-agent-config';
import type { AgentCredentialProvider } from '../agent-credential-provider.contracts';
import { ChatIntegrationRegistry } from '../integrations/agent-chat-integration';
import { ChatIntegrationActionExecutor } from '../integrations/integration-action-executor';
import { ChatIntegrationContextQueryExecutor } from '../integrations/integration-context-query-executor';
import { IntegrationMessageContextService } from '../integrations/integration-message-context.service';
import type { N8NCheckpointStorage } from '../integrations/n8n-checkpoint-storage';
import type { N8nMemory } from '../integrations/n8n-memory';
import { N8nChatIntegration } from '../integrations/platforms/n8n-chat/n8n-chat-integration';
import type * as IntegrationTools from '../integrations/integration-tools';
import type * as FromJsonConfig from '../json-config/from-json-config';
import type { BuildFromJsonOptions, ToolExecutor } from '../json-config/from-json-config';
import type { AgentRepository } from '../repositories/agent.repository';
import type { AgentSecureRuntime } from '../runtime/agent-secure-runtime';
import { SubAgentRunner } from '../sub-agents/sub-agent-runner';
import type * as WorkflowToolFactory from '../tools/workflow-tool-factory';
import type { AgentSandboxFilesService } from '../agent-sandbox-files.service';

vi.mock('@/permissions.ee/check-access', () => ({
	userHasScopes: vi.fn(),
}));

const integrationDescriptorsMock = vi.fn().mockReturnValue([]);
vi.mock('../integrations/integration-tools', async () => {
	const actual = await vi.importActual<typeof IntegrationTools>(
		'../integrations/integration-tools',
	);
	return {
		...actual,
		getIntegrationToolConnectionDescriptors: (...args: unknown[]) =>
			integrationDescriptorsMock(...args),
	};
});

const resolveWorkflowToolMock = vi.fn();
vi.mock('../tools/workflow-tool-factory', async () => {
	const actual = await vi.importActual<typeof WorkflowToolFactory>(
		'../tools/workflow-tool-factory',
	);
	return {
		...actual,
		resolveWorkflowTool: (...args: unknown[]) => resolveWorkflowToolMock(...args),
	};
});

const projectId = 'project-1';
const userId = 'user-1';
const testUser = mock<User>({ id: userId });

const nodeToolWithCredential: Extract<AgentJsonToolConfig, { type: 'node' }> = {
	type: 'node',
	name: 'Send Slack message',
	node: {
		nodeType: 'n8n-nodes-base.slack',
		nodeTypeVersion: 1,
		nodeParameters: {},
		credentials: { slackApi: { id: 'cred-1', name: 'Prod Slack' } },
	},
};

const nodeToolWithoutCredential: Extract<AgentJsonToolConfig, { type: 'node' }> = {
	type: 'node',
	name: 'Get date',
	node: {
		nodeType: 'n8n-nodes-base.dateTime',
		nodeTypeVersion: 1,
		nodeParameters: {},
	},
};

const workflowTool: Extract<AgentJsonToolConfig, { type: 'workflow' }> = {
	type: 'workflow',
	workflowId: 'wf-1',
	workflow: 'Lookup customer',
};

const customTool: Extract<AgentJsonToolConfig, { type: 'custom' }> = {
	type: 'custom',
	id: 'custom_tool',
};

// Mock buildFromJson so reconstruction doesn't try to actually build an agent;
// capture the config it receives so tests can assert on which tool refs survived filtering.
const builtAgent = mock<agents.Agent>();
builtAgent.hasCheckpointStorage.mockReturnValue(true);
const buildFromJsonMock = vi.fn().mockImplementation(async () => builtAgent);
vi.mock('../json-config/from-json-config', async () => {
	const actual = await vi.importActual<typeof FromJsonConfig>('../json-config/from-json-config');
	return {
		...actual,
		buildFromJson: (...args: unknown[]) => buildFromJsonMock(...args),
	};
});

function makeAgentEntity(tools: AgentJsonToolConfig[]): AgentRunSource {
	const schema: AgentJsonConfig = {
		name: 'Test Agent',
		model: 'anthropic/claude-sonnet-5-5',
		instructions: 'Be helpful',
		tools,
	};
	const agent = {
		id: 'agent-1',
		projectId,
		schema,
		tools: { custom_tool: { descriptor: { name: 'custom_tool' }, code: '' } },
	} as unknown as ProjectAgent;
	return { agent, skillRefs: undefined, skills: {} };
}

function makeService(overrides: {
	credentialsFinderService?: ReturnType<typeof mock<CredentialsFinderService>>;
	workflowFinderService?: ReturnType<typeof mock<WorkflowFinderService>>;
	workflowRepository?: ReturnType<typeof mock<WorkflowRepository>>;
	credentialsService?: ReturnType<typeof mock<CredentialsService>>;
	executionRedaction?: ReturnType<typeof mock<ExecutionRedactionServiceProxy>>;
}) {
	const secureRuntime = mock<AgentSecureRuntime>();
	secureRuntime.createToolExecutor.mockReturnValue(mock<ToolExecutor>());
	const transport = mock<HttpTransport>();
	transport.asCustomFetch.mockReturnValue(vi.fn() as unknown as CustomFetch);
	const outboundHttp = mock<OutboundHttp>();
	outboundHttp.transport.mockReturnValue(transport);

	const credentialsFinderService =
		overrides.credentialsFinderService ?? mock<CredentialsFinderService>();
	const workflowFinderService = overrides.workflowFinderService ?? mock<WorkflowFinderService>();
	const workflowRepository = overrides.workflowRepository ?? mock<WorkflowRepository>();
	const credentialsService = overrides.credentialsService ?? mock<CredentialsService>();
	const workflowsInSkillsFlagGate = mock<WorkflowsInSkillsFlagGate>();
	const executionRedaction = overrides.executionRedaction ?? mock<ExecutionRedactionServiceProxy>();

	const service = new AgentRuntimeReconstructionService(
		mock<Logger>(),
		mock<AgentRepository>(),
		mock<ActiveExecutions>(),
		workflowRepository,
		mock<N8NCheckpointStorage>(),
		secureRuntime,
		mock<EphemeralNodeExecutor>(),
		mock<N8nMemory>(),
		mock<OauthService>(),
		mock(),
		mock<AgentSandboxRuntimeService>(),
		mock<AiService>(),
		outboundHttp,
		mock<AgentWorkspaceService>(),
		mock<KnowledgeRetrievalService>(),
		credentialsFinderService,
		workflowFinderService,
		mock<AgentChatAttachmentService>(),
		credentialsService,
		mock<AgentKnowledgeUsageTracker>(),
		makeKnowledgeAvailabilityService(),
		mock<AgentSandboxFilesService>(),
		workflowsInSkillsFlagGate,
		executionRedaction,
	);

	return {
		service,
		workflowsInSkillsFlagGate,
		credentialsFinderService,
		workflowFinderService,
		workflowRepository,
		credentialsService,
	};
}

/** Routes every tool ref through `resolveTool`, as the real `buildFromJson` does. */
function buildFromJsonResolvingTools(resolved: Array<agents.BuiltTool | null | undefined>) {
	// The workflow tool context is assembled from the container.
	Container.set(CallableWorkflowLoader, mock<CallableWorkflowLoader>());
	Container.set(WorkflowRunner, mock<WorkflowRunner>());
	Container.set(SubworkflowPolicyChecker, mock<SubworkflowPolicyChecker>());
	buildFromJsonMock.mockImplementationOnce(
		async (config: AgentJsonConfig, _descriptors: unknown, options: BuildFromJsonOptions) => {
			for (const ref of config.tools ?? []) resolved.push(await options.resolveTool?.(ref));
			return builtAgent;
		},
	);
}

function setupN8nChatToolDependencies() {
	const registry = new ChatIntegrationRegistry();
	registry.register(new N8nChatIntegration(mock<PersonRepository>()));
	Container.set(ChatIntegrationRegistry, registry);
	Container.set(IntegrationMessageContextService, mock<IntegrationMessageContextService>());
	Container.set(ChatIntegrationActionExecutor, mock<ChatIntegrationActionExecutor>());
	Container.set(ChatIntegrationContextQueryExecutor, mock<ChatIntegrationContextQueryExecutor>());
}

function toolNamesPassedToBuildFromJson(): string[] {
	const [config] = buildFromJsonMock.mock.calls.at(-1) as [AgentJsonConfig];
	return (config.tools ?? []).map((ref) =>
		ref.type === 'custom' ? ref.id : ref.type === 'workflow' ? ref.workflow : ref.name,
	);
}

describe('AgentRuntimeReconstructionService — per-user tool filtering', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		builtAgent.hasCheckpointStorage.mockReturnValue(true);
		Container.set(SubAgentRunner, mock<SubAgentRunner>());
	});

	afterEach(() => {
		Container.reset();
	});

	it.each([
		{ run: 'draft', usePublishedVersion: false },
		{ run: 'published', usePublishedVersion: true },
	])(
		'builds a $run runtime with the skill refs of the same $run',
		async ({ usePublishedVersion }) => {
			const { service } = makeService({});
			const draftRefs: AgentJsonSkillConfig[] = [
				{ type: 'skill', id: 'zeta' },
				{ type: 'skill', id: 'alpha', versionId: '0b2c6f1e-7d3a-4c1b-9f2e-5a6b7c8d9e0f' },
			];
			const publishedRefs: AgentJsonSkillConfig[] = [
				{ type: 'skill', id: 'mid' },
				{ type: 'skill', id: 'zeta' },
			];
			const baseConfig = {
				name: 'Test Agent',
				model: 'anthropic/claude-sonnet-5-5',
				instructions: 'Be helpful',
			};
			const agent = {
				id: 'agent-1',
				projectId,
				schema: storedAgentConfig({ ...baseConfig, skills: draftRefs }),
				tools: {},
				skills: {},
				activeVersion: {
					versionId: 'version-1',
					schema: storedAgentConfig({ ...baseConfig, skills: publishedRefs }),
					tools: {},
					skills: {},
				},
			} as unknown as ProjectAgent;

			const runSource = await resolveAgentRunSource(
				agent,
				usePublishedVersion,
				createAgentSkillRefsService(),
				{},
			);
			await service.reconstructFromAgentEntity(runSource, mock<CredentialProvider>(), 'test');

			const [config] = buildFromJsonMock.mock.calls.at(-1) as [AgentJsonConfig];
			expect(config.skills).toEqual(usePublishedVersion ? publishedRefs : draftRefs);
		},
	);

	it('rejects an archived agent with a user error', async () => {
		const agent = { id: 'agent-1', isArchived: true } as unknown as ProjectAgent;

		await expect(
			resolveAgentRunSource(agent, false, createAgentSkillRefsService(), {}),
		).rejects.toThrow(UserError);
	});

	it('does not filter tools when no user is supplied (published/integration runs)', async () => {
		const { service } = makeService({});
		const entity = makeAgentEntity([nodeToolWithCredential, workflowTool, customTool]);
		const credentialProvider = mock<CredentialProvider>();

		await service.reconstructFromAgentEntity(entity, credentialProvider, 'production');

		expect(userHasScopes).not.toHaveBeenCalled();
		expect(toolNamesPassedToBuildFromJson()).toEqual(
			expect.arrayContaining(['Send Slack message', 'Lookup customer', 'custom_tool']),
		);
	});

	it('resolves a guardrail model only when a model kind is configured', async () => {
		const { service } = makeService({});
		const resolveAiGatewayCredential = vi.fn().mockResolvedValue({ apiKey: 'gw-key' });
		const credentialProvider = {
			list: vi.fn().mockResolvedValue([]),
			resolve: vi.fn().mockResolvedValue({}),
			resolveAiGatewayModelCredential: resolveAiGatewayCredential,
		} as unknown as AgentCredentialProvider;
		Container.set(CallableWorkflowLoader, mock<CallableWorkflowLoader>());

		// Pattern kinds only: no model is resolved even though the agent has one.
		const patternOnly = makeAgentEntity([]);
		(patternOnly.agent as ProjectAgent).schema = storedAgentConfig({
			name: 'Test Agent',
			model: 'anthropic/claude-sonnet-5-5',
			instructions: 'Be helpful',
			credential: AI_GATEWAY_MANAGED_TAG,
			config: {
				guardrails: {
					tools: [{ kind: 'keywords', id: 'g1', stage: 'before', keywords: ['secret'] }],
				},
			},
		});

		const withoutModelKind = await service.reconstructFromAgentEntity(
			patternOnly,
			credentialProvider,
			'test',
		);
		expect(withoutModelKind.guardrailModel).toBeUndefined();
		expect(resolveAiGatewayCredential).not.toHaveBeenCalled();

		// A model kind resolves through the Gateway credential path, using the
		// agent's own model id.
		const withModelKind = makeAgentEntity([]);
		(withModelKind.agent as ProjectAgent).schema = storedAgentConfig({
			name: 'Test Agent',
			model: 'anthropic/claude-sonnet-5-5',
			instructions: 'Be helpful',
			credential: AI_GATEWAY_MANAGED_TAG,
			config: {
				guardrails: {
					tools: [{ kind: 'jailbreak', id: 'g2', stage: 'before' }],
				},
			},
		});

		const runtime = await service.reconstructFromAgentEntity(
			withModelKind,
			credentialProvider,
			'test',
		);
		expect(resolveAiGatewayCredential).toHaveBeenCalledWith('anthropic');
		expect(runtime.guardrailModel).toBeDefined();
		expect(runtime.guardrailModelId).toBe('anthropic/claude-sonnet-5-5');
	});

	it('forwards the production n8n Chat marker to workflow tools', async () => {
		const { service } = makeService({});
		setupN8nChatToolDependencies();
		buildFromJsonResolvingTools([]);
		await service.reconstructFromAgentEntity(
			makeAgentEntity([workflowTool]),
			mock<CredentialProvider>(),
			'production',
			N8N_CHAT_INTEGRATION_TYPE,
			undefined,
			undefined,
			'manual',
			undefined,
			{ attributionUserId: userId },
		);

		expect(resolveWorkflowToolMock).toHaveBeenCalledWith(
			workflowTool,
			expect.objectContaining({
				integrationType: N8N_CHAT_INTEGRATION_TYPE,
				userId,
				publishedN8nChat: true,
			}),
		);
	});

	it('uses the AI Gateway token refresh fetch of the credential provider for models', async () => {
		const { service } = makeService({});
		buildFromJsonResolvingTools([]);
		const credentialProvider = new AgentsCredentialProvider(mock<CredentialsService>(), projectId);
		const refreshFetch = vi.fn<typeof fetch>();
		vi.spyOn(credentialProvider, 'createAiGatewayTokenRefreshFetch').mockReturnValue(refreshFetch);

		await service.reconstructFromAgentEntity(makeAgentEntity([]), credentialProvider, 'test');

		const [, , options] = buildFromJsonMock.mock.calls.at(-1) as [
			unknown,
			unknown,
			BuildFromJsonOptions,
		];
		expect(options.modelFetch).toBe(refreshFetch);
	});

	it('forwards the preview marker to workflow tools', async () => {
		const { service } = makeService({});
		setupN8nChatToolDependencies();
		buildFromJsonResolvingTools([]);
		await service.reconstructFromAgentEntity(
			makeAgentEntity([workflowTool]),
			mock<CredentialProvider>(),
			'test',
			N8N_CHAT_INTEGRATION_TYPE,
			undefined,
			undefined,
			'manual',
			undefined,
			{ previewChat: true },
		);

		expect(resolveWorkflowToolMock).toHaveBeenCalledWith(
			workflowTool,
			expect.objectContaining({ previewChat: true, publishedN8nChat: false }),
		);
	});

	it('drops node and workflow tools for a user without workflow:execute, keeps custom tools', async () => {
		vi.mocked(userHasScopes).mockResolvedValue(false);
		const { service } = makeService({});
		const entity = makeAgentEntity([nodeToolWithCredential, workflowTool, customTool]);
		const credentialProvider = mock<CredentialProvider>();

		await service.reconstructFromAgentEntity(
			entity,
			credentialProvider,
			'production',
			undefined,
			testUser,
		);

		expect(userHasScopes).toHaveBeenCalledWith(testUser, ['workflow:execute'], false, {
			projectId,
		});
		expect(toolNamesPassedToBuildFromJson()).toEqual(['custom_tool']);
	});

	it('drops a node tool when the user lacks credential:read on a baked credential', async () => {
		vi.mocked(userHasScopes).mockResolvedValue(true);
		const credentialsFinderService = mock<CredentialsFinderService>();
		credentialsFinderService.findCredentialForUser.mockResolvedValue(null);
		const { service } = makeService({ credentialsFinderService });
		const entity = makeAgentEntity([nodeToolWithCredential, nodeToolWithoutCredential]);
		const credentialProvider = mock<CredentialProvider>();

		await service.reconstructFromAgentEntity(
			entity,
			credentialProvider,
			'production',
			undefined,
			testUser,
		);

		expect(credentialsFinderService.findCredentialForUser).toHaveBeenCalledWith(
			'cred-1',
			testUser,
			['credential:read'],
		);
		expect(toolNamesPassedToBuildFromJson()).toEqual(['Get date']);
	});

	describe('with credentials not supported by agents', () => {
		function makeReadableCredentialFinder() {
			const credentialsFinderService = mock<CredentialsFinderService>();
			credentialsFinderService.findCredentialForUser.mockResolvedValue(
				mock<CredentialsEntity>({ id: 'cred-1' }),
			);
			return credentialsFinderService;
		}

		it('drops a node tool whose credential the project list leaves out', async () => {
			vi.mocked(userHasScopes).mockResolvedValue(true);
			const credentialsService = mock<CredentialsService>();
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);
			const { service } = makeService({
				credentialsFinderService: makeReadableCredentialFinder(),
				credentialsService,
			});
			const entity = makeAgentEntity([nodeToolWithCredential, nodeToolWithoutCredential]);

			const result = await service.reconstructFromAgentEntity(
				entity,
				mock<CredentialProvider>(),
				'production',
				undefined,
				testUser,
			);

			expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).toHaveBeenCalledWith(
				testUser,
				{ projectId, excludePersonalRoute: true, excludeResolvable: true },
			);
			expect(toolNamesPassedToBuildFromJson()).toEqual(['Get date']);
			expect(result.userToolAccessSnapshot?.credentialIds).toEqual([]);
		});

		it('keeps a node tool whose credential is in the project list', async () => {
			vi.mocked(userHasScopes).mockResolvedValue(true);
			const credentialsService = mock<CredentialsService>();
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
				{ id: 'cred-1' },
			] as never);
			const { service } = makeService({
				credentialsFinderService: makeReadableCredentialFinder(),
				credentialsService,
			});
			const entity = makeAgentEntity([nodeToolWithCredential, nodeToolWithoutCredential]);

			await service.reconstructFromAgentEntity(
				entity,
				mock<CredentialProvider>(),
				'production',
				undefined,
				testUser,
			);

			expect(toolNamesPassedToBuildFromJson()).toEqual(['Send Slack message', 'Get date']);
		});

		it('refuses a cached runtime whose credential the project list now leaves out', async () => {
			vi.mocked(userHasScopes).mockResolvedValue(true);
			const credentialsService = mock<CredentialsService>();
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);
			const { service } = makeService({
				credentialsFinderService: makeReadableCredentialFinder(),
				credentialsService,
			});

			await expect(
				service.userStillHasToolAccess(
					{ credentialIds: ['cred-1'], workflowIds: [] },
					projectId,
					testUser,
				),
			).resolves.toBe(false);
		});

		it('accepts a cached runtime whose credential is in the project list', async () => {
			vi.mocked(userHasScopes).mockResolvedValue(true);
			const credentialsService = mock<CredentialsService>();
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
				{ id: 'cred-1' },
			] as never);
			const { service } = makeService({
				credentialsFinderService: makeReadableCredentialFinder(),
				credentialsService,
			});

			await expect(
				service.userStillHasToolAccess(
					{ credentialIds: ['cred-1'], workflowIds: [] },
					projectId,
					testUser,
				),
			).resolves.toBe(true);
		});
	});

	it('skips disabled tools before looking up user access', async () => {
		vi.mocked(userHasScopes).mockResolvedValue(true);
		const { service, credentialsFinderService, workflowFinderService, workflowRepository } =
			makeService({});
		const entity = makeAgentEntity([
			{ ...nodeToolWithCredential, enabled: false },
			{ ...workflowTool, enabled: false },
			customTool,
		]);

		await service.reconstructFromAgentEntity(
			entity,
			mock<CredentialProvider>(),
			'test',
			undefined,
			testUser,
		);

		expect(toolNamesPassedToBuildFromJson()).toEqual(['custom_tool']);
		expect(credentialsFinderService.findCredentialForUser).not.toHaveBeenCalled();
		expect(workflowFinderService.findWorkflowForUser).not.toHaveBeenCalled();
		expect(workflowRepository.findOneByAgentToolReference).not.toHaveBeenCalled();
	});

	it('drops a workflow tool the user cannot access, keeps one they can', async () => {
		vi.mocked(userHasScopes).mockResolvedValue(true);
		const workflowRepository = mock<WorkflowRepository>();
		workflowRepository.findOneByAgentToolReference.mockResolvedValue(
			mock<WorkflowEntity>({ id: 'wf-1' }),
		);
		const workflowFinderService = mock<WorkflowFinderService>();
		workflowFinderService.findWorkflowForUser.mockResolvedValue(null);
		const { service } = makeService({ workflowRepository, workflowFinderService });
		const entity = makeAgentEntity([workflowTool]);
		const credentialProvider = mock<CredentialProvider>();

		await service.reconstructFromAgentEntity(
			entity,
			credentialProvider,
			'production',
			undefined,
			testUser,
		);

		expect(workflowRepository.findOneByAgentToolReference).toHaveBeenCalledWith(
			projectId,
			{ workflowId: 'wf-1', workflowName: 'Lookup customer' },
			{ withActiveVersion: false },
		);
		expect(workflowFinderService.findWorkflowForUser).toHaveBeenCalledWith('wf-1', testUser, [
			'workflow:execute',
		]);
		expect(toolNamesPassedToBuildFromJson()).toEqual([]);
	});

	it('keeps node and workflow tools for a fully-privileged user', async () => {
		vi.mocked(userHasScopes).mockResolvedValue(true);
		const credentialsFinderService = mock<CredentialsFinderService>();
		credentialsFinderService.findCredentialForUser.mockResolvedValue(
			mock<CredentialsEntity>({ id: 'cred-1' }),
		);
		const workflowRepository = mock<WorkflowRepository>();
		workflowRepository.findOneByAgentToolReference.mockResolvedValue(
			mock<WorkflowEntity>({ id: 'wf-1' }),
		);
		const workflowFinderService = mock<WorkflowFinderService>();
		workflowFinderService.findWorkflowForUser.mockResolvedValue(
			mock<Awaited<ReturnType<WorkflowFinderService['findWorkflowForUser']>>>({ id: 'wf-1' }),
		);
		const credentialsService = mock<CredentialsService>();
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
			{ id: 'cred-1' },
		] as never);
		const { service } = makeService({
			credentialsFinderService,
			workflowFinderService,
			workflowRepository,
			credentialsService,
		});
		const entity = makeAgentEntity([nodeToolWithCredential, workflowTool, customTool]);
		const credentialProvider = mock<CredentialProvider>();

		await service.reconstructFromAgentEntity(
			entity,
			credentialProvider,
			'production',
			undefined,
			testUser,
		);

		expect(toolNamesPassedToBuildFromJson()).toEqual(
			expect.arrayContaining(['Send Slack message', 'Lookup customer', 'custom_tool']),
		);
	});

	it('returns the granted credential and workflow ids so cached runtimes can re-check them', async () => {
		vi.mocked(userHasScopes).mockResolvedValue(true);
		const credentialsFinderService = mock<CredentialsFinderService>();
		credentialsFinderService.findCredentialForUser.mockResolvedValue(
			mock<CredentialsEntity>({ id: 'cred-1' }),
		);
		const workflowRepository = mock<WorkflowRepository>();
		workflowRepository.findOneByAgentToolReference.mockResolvedValue(
			mock<WorkflowEntity>({ id: 'wf-1' }),
		);
		const workflowFinderService = mock<WorkflowFinderService>();
		workflowFinderService.findWorkflowForUser.mockResolvedValue(
			mock<Awaited<ReturnType<WorkflowFinderService['findWorkflowForUser']>>>({ id: 'wf-1' }),
		);
		const credentialsService = mock<CredentialsService>();
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
			{ id: 'cred-1' },
		] as never);
		const { service } = makeService({
			credentialsFinderService,
			workflowFinderService,
			workflowRepository,
			credentialsService,
		});
		const entity = makeAgentEntity([nodeToolWithCredential, workflowTool, customTool]);

		const result = await service.reconstructFromAgentEntity(
			entity,
			mock<CredentialProvider>(),
			'production',
			undefined,
			testUser,
		);

		expect(result.userToolAccessSnapshot).toEqual({
			credentialIds: ['cred-1'],
			workflowIds: ['wf-1'],
			workflowToolExecutionMode: 'manual',
		});
	});

	describe('with a workflow that redacts its execution data', () => {
		/** Marks every processed execution as redacted, with the given reveal right. */
		function redactingProxy(canReveal: boolean) {
			const executionRedaction = mock<ExecutionRedactionServiceProxy>();
			executionRedaction.processExecutions.mockImplementation(async (executions) => {
				for (const execution of executions) {
					execution.data.redactionInfo = {
						isRedacted: true,
						reason: 'workflow_redaction_policy',
						canReveal,
					};
				}
			});
			return executionRedaction;
		}

		function accessibleWorkflow() {
			const workflowRepository = mock<WorkflowRepository>();
			workflowRepository.findOneByAgentToolReference.mockResolvedValue(
				mock<WorkflowEntity>({ id: 'wf-1', settings: { redactionPolicy: 'all' }, nodes: [] }),
			);
			const workflowFinderService = mock<WorkflowFinderService>();
			workflowFinderService.findWorkflowForUser.mockResolvedValue(
				mock<Awaited<ReturnType<WorkflowFinderService['findWorkflowForUser']>>>({
					id: 'wf-1',
					settings: { redactionPolicy: 'all' },
					nodes: [],
				}),
			);
			return { workflowRepository, workflowFinderService };
		}

		it('should drop the workflow tool for a user who cannot reveal its data', async () => {
			vi.mocked(userHasScopes).mockResolvedValue(true);
			const executionRedaction = redactingProxy(false);
			const { service } = makeService({ ...accessibleWorkflow(), executionRedaction });

			await service.reconstructFromAgentEntity(
				makeAgentEntity([workflowTool, customTool]),
				mock<CredentialProvider>(),
				'production',
				undefined,
				testUser,
				undefined,
				'integrated',
			);

			expect(toolNamesPassedToBuildFromJson()).toEqual(['custom_tool']);
			const [[standIns, options]] = executionRedaction.processExecutions.mock.calls;
			expect(standIns).toEqual([
				expect.objectContaining({ mode: 'integrated', workflowId: 'wf-1' }),
			]);
			expect(options).toEqual({ user: testUser });
		});

		it('should keep the workflow tool for a user who can reveal its data', async () => {
			vi.mocked(userHasScopes).mockResolvedValue(true);
			const { service } = makeService({
				...accessibleWorkflow(),
				executionRedaction: redactingProxy(true),
			});

			await service.reconstructFromAgentEntity(
				makeAgentEntity([workflowTool]),
				mock<CredentialProvider>(),
				'production',
				undefined,
				testUser,
			);

			expect(toolNamesPassedToBuildFromJson()).toEqual(['Lookup customer']);
		});

		it('should refuse a cached runtime when the user can no longer reveal the workflow data', async () => {
			vi.mocked(userHasScopes).mockResolvedValue(true);
			const { service } = makeService({
				...accessibleWorkflow(),
				executionRedaction: redactingProxy(false),
			});

			await expect(
				service.userStillHasToolAccess(
					{ credentialIds: [], workflowIds: ['wf-1'], workflowToolExecutionMode: 'manual' },
					projectId,
					testUser,
				),
			).resolves.toBe(false);
		});

		it('should pin a checked workflow tool to its workflow id', async () => {
			vi.mocked(userHasScopes).mockResolvedValue(true);
			const { service } = makeService({
				...accessibleWorkflow(),
				executionRedaction: redactingProxy(true),
			});

			await service.reconstructFromAgentEntity(
				makeAgentEntity([{ type: 'workflow', workflow: 'Lookup customer' }]),
				mock<CredentialProvider>(),
				'production',
				undefined,
				testUser,
			);

			const [config] = buildFromJsonMock.mock.calls.at(-1) as [AgentJsonConfig];
			expect(config.tools).toEqual([expect.objectContaining({ workflowId: 'wf-1' })]);
		});

		it('should check a legacy manual-only policy as all, with the nodes of the active version', async () => {
			const executionRedaction = redactingProxy(true);
			const workflowRepository = mock<WorkflowRepository>();
			const activeNodes = [mock<INode>({ name: 'Published' })];
			workflowRepository.findOneByAgentToolReference.mockResolvedValue(
				mock<WorkflowEntity>({
					id: 'wf-1',
					settings: { redactionPolicy: 'manual-only' },
					nodes: [],
					activeVersion: mock<WorkflowHistory>({ nodes: activeNodes }),
				}),
			);
			const { service } = makeService({ workflowRepository, executionRedaction });

			await service.reconstructFromAgentEntity(
				makeAgentEntity([workflowTool]),
				mock<CredentialProvider>(),
				'production',
				undefined,
				undefined,
				undefined,
				'integrated',
				undefined,
				{ outputReader: testUser },
			);

			expect(workflowRepository.findOneByAgentToolReference).toHaveBeenCalledWith(
				projectId,
				expect.anything(),
				{ withActiveVersion: true },
			);
			const [[standIns]] = executionRedaction.processExecutions.mock.calls;
			expect(standIns[0].workflowData).toEqual({
				settings: { redactionPolicy: 'all' },
				nodes: activeNodes,
			});
		});

		it('should drop the workflow tool for the output reader of a run without a user', async () => {
			const executionRedaction = redactingProxy(false);
			const { service } = makeService({ ...accessibleWorkflow(), executionRedaction });

			const result = await service.reconstructFromAgentEntity(
				makeAgentEntity([workflowTool, customTool]),
				mock<CredentialProvider>(),
				'production',
				undefined,
				undefined,
				undefined,
				'integrated',
				undefined,
				{ outputReader: testUser },
			);

			expect(toolNamesPassedToBuildFromJson()).toEqual(['custom_tool']);
			expect(vi.mocked(userHasScopes)).not.toHaveBeenCalled();
			const [[standIns, options]] = executionRedaction.processExecutions.mock.calls;
			expect(standIns).toEqual([
				expect.objectContaining({ mode: 'integrated', workflowId: 'wf-1' }),
			]);
			expect(options).toEqual({ user: testUser });
			expect(result.userToolAccessSnapshot).toBeUndefined();
		});

		async function reconstructForOutputReader(
			service: AgentRuntimeReconstructionService,
			tools: AgentJsonToolConfig[],
		) {
			return await service.reconstructFromAgentEntity(
				makeAgentEntity(tools),
				mock<CredentialProvider>(),
				'production',
				undefined,
				undefined,
				undefined,
				'integrated',
				undefined,
				{ outputReader: testUser },
			);
		}

		it('should pin a workflow tool that names its workflow for the output reader', async () => {
			const { service } = makeService({
				...accessibleWorkflow(),
				executionRedaction: redactingProxy(true),
			});

			await reconstructForOutputReader(service, [
				{ type: 'workflow', workflow: 'Lookup customer' },
			]);

			const [config] = buildFromJsonMock.mock.calls.at(-1) as [AgentJsonConfig];
			expect(config.tools).toEqual([expect.objectContaining({ workflowId: 'wf-1' })]);
		});

		it.each([
			['is missing', null],
			[
				'has no active version',
				mock<WorkflowEntity>({ id: 'wf-1', settings: {}, nodes: [], activeVersion: null }),
			],
		])(
			'should leave out a workflow tool whose workflow %s for the output reader',
			async (_, found) => {
				const workflowRepository = mock<WorkflowRepository>();
				workflowRepository.findOneByAgentToolReference.mockResolvedValue(found);
				const { service } = makeService({
					workflowRepository,
					executionRedaction: redactingProxy(true),
				});

				await reconstructForOutputReader(service, [workflowTool, customTool]);

				expect(toolNamesPassedToBuildFromJson()).toEqual(['custom_tool']);
			},
		);

		it('should keep the workflow tool when the output reader can reveal its data', async () => {
			const { service } = makeService({
				...accessibleWorkflow(),
				executionRedaction: redactingProxy(true),
			});

			const result = await service.reconstructFromAgentEntity(
				makeAgentEntity([workflowTool]),
				mock<CredentialProvider>(),
				'production',
				undefined,
				undefined,
				undefined,
				'integrated',
				undefined,
				{ outputReader: testUser },
			);

			expect(toolNamesPassedToBuildFromJson()).toEqual(['Lookup customer']);
			expect(result.userToolAccessSnapshot).toEqual({
				credentialIds: [],
				workflowIds: ['wf-1'],
				requiresWorkflowExecute: false,
				workflowToolExecutionMode: 'integrated',
			});
		});

		it('should report when the output reader can no longer reveal the workflow data', async () => {
			const { service, workflowRepository } = makeService({
				...accessibleWorkflow(),
				executionRedaction: redactingProxy(false),
			});

			await expect(
				service.outputReaderStillSeesWorkflowOutputs(
					{ credentialIds: [], workflowIds: ['wf-1'], workflowToolExecutionMode: 'integrated' },
					projectId,
					testUser,
				),
			).resolves.toBe(false);
			// The re-check reads the active version, the same as the build.
			expect(workflowRepository.findOneByAgentToolReference).toHaveBeenCalledWith(
				projectId,
				{ workflowName: 'wf-1', workflowId: 'wf-1' },
				{ withActiveVersion: true },
			);
		});
	});

	it('stubs a workflow tool that cannot be built so a call reports the reason', async () => {
		const { service } = makeService({});
		resolveWorkflowToolMock.mockRejectedValue(
			new CallableWorkflowUnavailableError('not_found', 'Workflow "Lookup customer" not found'),
		);
		const resolved: Array<agents.BuiltTool | null | undefined> = [];
		buildFromJsonResolvingTools(resolved);

		await service.reconstructFromAgentEntity(
			makeAgentEntity([workflowTool]),
			mock<CredentialProvider>(),
			'production',
		);

		expect(resolved).toHaveLength(1);
		expect(resolved[0]?.name).toBe('lookup-customer');
		// The stub reloads the workflow on call; the container's loader mock finds none.
		await expect(resolved[0]?.handler?.({}, mock())).rejects.toThrow(
			'Workflow "Lookup customer" is no longer accessible',
		);
	});

	describe('credential integrations', () => {
		const slackIntegration = (credentialId: string) =>
			({ type: 'slack', credentialId, settings: {} }) as unknown as AgentIntegrationConfig;

		function makeEntityWithIntegrations(): AgentRunSource {
			const runSource = makeAgentEntity([]);
			runSource.agent.integrations = [slackIntegration('cred-hidden'), slackIntegration('cred-1')];
			return runSource;
		}

		function integrationsPassedToDescriptors(): AgentIntegrationConfig[] {
			const [integrations] = integrationDescriptorsMock.mock.calls.at(-1) as [
				AgentIntegrationConfig[],
			];
			return integrations;
		}

		it('drops a draft integration whose credential the user cannot use', async () => {
			const credentialsService = mock<CredentialsService>();
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
				{ id: 'cred-1' },
			] as never);
			const { service } = makeService({ credentialsService });
			setupN8nChatToolDependencies();

			await service.reconstructFromAgentEntity(
				makeEntityWithIntegrations(),
				mock<CredentialProvider>(),
				'test',
				undefined,
				testUser,
			);

			expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).toHaveBeenCalledWith(
				testUser,
				{ projectId, excludePersonalRoute: true, excludeResolvable: true },
			);
			expect(integrationsPassedToDescriptors()).toEqual([slackIntegration('cred-1')]);
		});

		it('records the kept integration credential so cached runtimes re-check it', async () => {
			const credentialsService = mock<CredentialsService>();
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
				{ id: 'cred-1' },
			] as never);
			const { service } = makeService({ credentialsService });
			setupN8nChatToolDependencies();

			const result = await service.reconstructFromAgentEntity(
				makeEntityWithIntegrations(),
				mock<CredentialProvider>(),
				'test',
				undefined,
				testUser,
			);

			expect(result.userToolAccessSnapshot).toEqual({
				credentialIds: [],
				workflowIds: [],
				integrationCredentialIds: ['cred-1'],
				requiresWorkflowExecute: false,
			});
		});

		it('refuses a cached runtime whose integration credential is no longer usable', async () => {
			const credentialsService = mock<CredentialsService>();
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);
			const { service } = makeService({ credentialsService });

			await expect(
				service.userStillHasToolAccess(
					{
						credentialIds: [],
						workflowIds: [],
						integrationCredentialIds: ['cred-1'],
						requiresWorkflowExecute: false,
					},
					projectId,
					testUser,
				),
			).resolves.toBe(false);
			expect(userHasScopes).not.toHaveBeenCalled();
		});

		it('keeps every integration of a published run', async () => {
			const credentialsService = mock<CredentialsService>();
			const { service } = makeService({ credentialsService });
			setupN8nChatToolDependencies();

			await service.reconstructFromAgentEntity(
				makeEntityWithIntegrations(),
				mock<CredentialProvider>(),
				'production',
				undefined,
				testUser,
			);

			expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).not.toHaveBeenCalled();
			expect(integrationsPassedToDescriptors()).toEqual([
				slackIntegration('cred-hidden'),
				slackIntegration('cred-1'),
			]);
		});
	});

	it('still fails the build for any other workflow tool error', async () => {
		const { service } = makeService({});
		resolveWorkflowToolMock.mockRejectedValue(new Error('runner unavailable'));
		buildFromJsonResolvingTools([]);

		await expect(
			service.reconstructFromAgentEntity(
				makeAgentEntity([workflowTool]),
				mock<CredentialProvider>(),
				'production',
			),
		).rejects.toThrow('runner unavailable');
	});
});

describe('AgentRuntimeReconstructionService.reconstructFromResolvedSource — per-user tool filtering', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		builtAgent.hasCheckpointStorage.mockReturnValue(true);
		Container.set(SubAgentRunner, mock<SubAgentRunner>());
	});

	afterEach(() => {
		Container.reset();
	});

	function makeResolvedSourceConfig(tools: AgentJsonToolConfig[]): AgentJsonConfig {
		return {
			name: 'Child Agent',
			model: 'anthropic/claude-sonnet-5-5',
			instructions: 'Be helpful',
			tools,
		};
	}

	it('filters sub-agent tools by the delegating user access when a user is present', async () => {
		vi.mocked(userHasScopes).mockResolvedValue(false);
		const { service } = makeService({});
		const config = makeResolvedSourceConfig([nodeToolWithCredential, workflowTool, customTool]);

		await service.reconstructFromResolvedSource({
			config,
			memoryOwnerAgentId: 'child-1',
			projectId,
			credentialProvider: mock<CredentialProvider>(),
			toolDescriptors: {},
			toolCodeByName: {},
			skills: {},
			runtimeProfile: 'sub-agent',
			runType: 'test',
			user: testUser,
		});

		expect(userHasScopes).toHaveBeenCalledWith(testUser, ['workflow:execute'], false, {
			projectId,
		});
		expect(toolNamesPassedToBuildFromJson()).toEqual(['custom_tool']);
	});

	it('drops sub-agent workflow tools whose output the reader of the parent run cannot reveal', async () => {
		const workflowRepository = mock<WorkflowRepository>();
		workflowRepository.findOneByAgentToolReference.mockResolvedValue(
			mock<WorkflowEntity>({ id: 'wf-1', settings: { redactionPolicy: 'all' }, nodes: [] }),
		);
		const executionRedaction = mock<ExecutionRedactionServiceProxy>();
		executionRedaction.processExecutions.mockImplementation(async (executions) => {
			for (const execution of executions) {
				execution.data.redactionInfo = {
					isRedacted: true,
					reason: 'workflow_redaction_policy',
					canReveal: false,
				};
			}
		});
		const { service } = makeService({ workflowRepository, executionRedaction });

		await service.reconstructFromResolvedSource({
			config: makeResolvedSourceConfig([nodeToolWithCredential, workflowTool, customTool]),
			memoryOwnerAgentId: 'child-1',
			projectId,
			credentialProvider: mock<CredentialProvider>(),
			toolDescriptors: {},
			toolCodeByName: {},
			skills: {},
			runtimeProfile: 'sub-agent',
			runType: 'production',
			workflowToolExecutionMode: 'integrated',
			outputReader: testUser,
		});

		expect(userHasScopes).not.toHaveBeenCalled();
		expect(toolNamesPassedToBuildFromJson()).toEqual(['Send Slack message', 'custom_tool']);
	});

	it('does not filter sub-agent tools when no user is present (published/integration parents)', async () => {
		const { service } = makeService({});
		const config = makeResolvedSourceConfig([nodeToolWithCredential, workflowTool, customTool]);

		await service.reconstructFromResolvedSource({
			config,
			memoryOwnerAgentId: 'child-1',
			projectId,
			credentialProvider: mock<CredentialProvider>(),
			toolDescriptors: {},
			toolCodeByName: {},
			skills: {},
			runtimeProfile: 'sub-agent',
			runType: 'production',
		});

		expect(userHasScopes).not.toHaveBeenCalled();
		expect(toolNamesPassedToBuildFromJson()).toEqual(
			expect.arrayContaining(['Send Slack message', 'Lookup customer', 'custom_tool']),
		);
	});

	describe('configured review routes', () => {
		const route = { type: 'configuration' as const, configurationIds: ['review-1'] };
		const ref: AgentJsonToolConfig = { ...customTool, approvalRoute: route };

		async function wrapWith(params: {
			runtimeProfile: 'top-level' | 'sub-agent';
			supportsHitl?: boolean;
		}) {
			const decisionWorkflows = mock<AgentDecisionWorkflowService>();
			const reviewed = { name: 'reviewed', description: 'Reviewed' } as agents.BuiltTool;
			decisionWorkflows.wrap.mockReturnValue(reviewed);
			Container.set(AgentDecisionWorkflowService, decisionWorkflows);
			const { service } = makeService({});
			await service.reconstructFromResolvedSource({
				config: makeResolvedSourceConfig([ref]),
				memoryOwnerAgentId: 'agent-1',
				projectId,
				credentialProvider: mock<CredentialProvider>(),
				toolDescriptors: {},
				toolCodeByName: {},
				skills: {},
				runType: 'production',
				...params,
			});
			const [, , options] = buildFromJsonMock.mock.calls.at(-1) as [
				AgentJsonConfig,
				unknown,
				BuildFromJsonOptions,
			];
			const handler = vi.fn().mockResolvedValue('done');
			const tool = { name: 'write', description: 'Write data', handler } as agents.BuiltTool;
			return { wrapped: options.wrapApproval?.(tool, ref), decisionWorkflows, handler };
		}

		it.each([
			{ runtimeProfile: 'top-level' as const, supportsHitl: false },
			{ runtimeProfile: 'sub-agent' as const, supportsHitl: undefined },
		])(
			'returns a tool that fails with a user error for $runtimeProfile runs with supportsHitl $supportsHitl',
			async (params) => {
				const { wrapped, decisionWorkflows, handler } = await wrapWith(params);

				expect(decisionWorkflows.wrap).not.toHaveBeenCalled();
				const call = wrapped?.handler?.({}, mock());
				await expect(call).rejects.toThrow(UserError);
				await expect(call).rejects.toThrow('Human review needs a run that can pause');
				expect(handler).not.toHaveBeenCalled();
			},
		);

		it('installs the review wrapper for runs that can resume', async () => {
			const { wrapped, decisionWorkflows } = await wrapWith({
				runtimeProfile: 'top-level',
				supportsHitl: true,
			});

			expect(decisionWorkflows.wrap).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'write' }),
				route,
				expect.anything(),
				expect.objectContaining({ agentId: 'agent-1', projectId }),
				{},
			);
			expect(wrapped?.name).toBe('reviewed');
		});
	});
});

describe('AgentRuntimeReconstructionService — workflow tool attribution', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		// Earlier tests leave a rejecting implementation behind.
		resolveWorkflowToolMock.mockReset();
		builtAgent.hasCheckpointStorage.mockReturnValue(true);
		Container.set(SubAgentRunner, mock<SubAgentRunner>());
	});

	afterEach(() => {
		Container.reset();
	});

	function enableAgentServiceAccounts() {
		Container.get(AgentsConfig).serviceAccountsEnabled = true;
	}

	function agentWithIdentity(identityId: string | null): AgentRunSource {
		const runSource = makeAgentEntity([workflowTool]);
		return { ...runSource, agent: Object.assign(runSource.agent, { identityId }) };
	}

	function workflowToolContext() {
		expect(resolveWorkflowToolMock).toHaveBeenCalledTimes(1);
		return resolveWorkflowToolMock.mock.calls[0][1] as Record<string, unknown>;
	}

	async function reconstructSubAgent(
		service: AgentRuntimeReconstructionService,
		params: Partial<
			Parameters<AgentRuntimeReconstructionService['reconstructFromResolvedSource']>[0]
		>,
	) {
		return await service.reconstructFromResolvedSource({
			config: {
				name: 'Child Agent',
				model: 'anthropic/claude-sonnet-4-5',
				instructions: 'Be helpful',
				tools: [workflowTool],
			},
			memoryOwnerAgentId: 'child-1',
			projectId,
			credentialProvider: mock<CredentialProvider>(),
			toolDescriptors: {},
			toolCodeByName: {},
			skills: {},
			runtimeProfile: 'sub-agent',
			runType: 'test',
			...params,
		});
	}

	it('gives workflow tools the agent service account when agent service accounts are on', async () => {
		enableAgentServiceAccounts();
		const { service } = makeService({});
		buildFromJsonResolvingTools([]);

		await service.reconstructFromAgentEntity(
			agentWithIdentity('sa-1'),
			mock<CredentialProvider>(),
			'test',
		);

		const context = workflowToolContext();
		expect(context).toMatchObject({ agentId: 'agent-1', agentServiceAccountId: 'sa-1' });
		expect(context.delegatingAgentId).toBeUndefined();
	});

	it('gives workflow tools no service account when agent service accounts are off', async () => {
		const { service } = makeService({});
		buildFromJsonResolvingTools([]);

		await service.reconstructFromAgentEntity(
			agentWithIdentity('sa-1'),
			mock<CredentialProvider>(),
			'test',
		);

		expect(workflowToolContext().agentServiceAccountId).toBeUndefined();
	});

	it('gives workflow tools no service account when the agent has none', async () => {
		enableAgentServiceAccounts();
		const { service } = makeService({});
		buildFromJsonResolvingTools([]);

		await service.reconstructFromAgentEntity(
			agentWithIdentity(null),
			mock<CredentialProvider>(),
			'test',
		);

		expect(workflowToolContext().agentServiceAccountId).toBeUndefined();
	});

	it('gives the tools of a sub-agent its own service account and the delegating agent', async () => {
		enableAgentServiceAccounts();
		const { service } = makeService({});
		buildFromJsonResolvingTools([]);

		await reconstructSubAgent(service, {
			parentAgentIdForDelegation: 'agent-1',
			agentServiceAccountId: 'sa-child',
		});

		expect(workflowToolContext()).toMatchObject({
			agentId: 'child-1',
			agentServiceAccountId: 'sa-child',
			delegatingAgentId: 'agent-1',
		});
	});

	it('names the agent as its own delegating agent when it delegates to itself', async () => {
		enableAgentServiceAccounts();
		const { service } = makeService({});
		buildFromJsonResolvingTools([]);

		await reconstructSubAgent(service, {
			memoryOwnerAgentId: 'agent-1',
			parentAgentIdForDelegation: 'agent-1',
			agentServiceAccountId: 'sa-1',
		});

		expect(workflowToolContext()).toMatchObject({
			agentId: 'agent-1',
			delegatingAgentId: 'agent-1',
		});
	});

	it('gives the workflow tools of an inline agent no service account', async () => {
		enableAgentServiceAccounts();
		const { service } = makeService({});
		buildFromJsonResolvingTools([]);

		await reconstructSubAgent(service, { runtimeProfile: 'inline' });

		const context = workflowToolContext();
		expect(context.agentServiceAccountId).toBeUndefined();
		expect(context.delegatingAgentId).toBeUndefined();
	});
});

describe('AgentRuntimeReconstructionService — workflows that skills mention', () => {
	const mentionedTool = {
		type: 'workflow',
		workflowId: 'wf-mentioned',
		workflow: 'Get code',
		name: 'workflow_wf-mentioned',
		description:
			'Run the workflow "Get code" that the skill "Lucky code" mentions. Workflow ID: wf-mentioned.',
	};

	function makeSkillAgentEntity(tools: AgentJsonToolConfig[] = []): AgentRunSource {
		const source = makeAgentEntity(tools);
		return {
			...source,
			skillRefs: [{ type: 'skill', id: 'skill-1' }],
			skills: {
				'skill-1': {
					name: 'Lucky code',
					description: 'Returns a code',
					instructions: 'Call [Get code](n8n://workflow/wf-mentioned) and reply with the code.',
				},
			},
		};
	}

	beforeEach(() => {
		vi.clearAllMocks();
		builtAgent.hasCheckpointStorage.mockReturnValue(true);
		Container.set(SubAgentRunner, mock<SubAgentRunner>());
		const skillWorkflowTelemetry = mock<AgentSkillWorkflowTelemetry>();
		skillWorkflowTelemetry.withRunTracking.mockImplementation((tool) => tool);
		Container.set(AgentSkillWorkflowTelemetry, skillWorkflowTelemetry);
	});

	afterEach(() => {
		Container.reset();
	});

	it('builds a workflow tool for a link that a skill body mentions', async () => {
		const { service, workflowsInSkillsFlagGate } = makeService({});
		workflowsInSkillsFlagGate.isEnabled.mockResolvedValue(true);
		buildFromJsonResolvingTools([]);

		await service.reconstructFromAgentEntity(
			makeSkillAgentEntity(),
			mock<CredentialProvider>(),
			'production',
		);

		expect(resolveWorkflowToolMock).toHaveBeenCalledTimes(1);
		expect(resolveWorkflowToolMock).toHaveBeenCalledWith(mentionedTool, expect.anything());
	});

	it('tracks the runs of a mentioned workflow tool, and not of a direct tool', async () => {
		const skillWorkflowTelemetry = mock<AgentSkillWorkflowTelemetry>();
		const tracked = mock<agents.BuiltTool>({ name: 'tracked' });
		skillWorkflowTelemetry.withRunTracking.mockReturnValue(tracked);
		Container.set(AgentSkillWorkflowTelemetry, skillWorkflowTelemetry);
		const { service, workflowsInSkillsFlagGate } = makeService({});
		workflowsInSkillsFlagGate.isEnabled.mockResolvedValue(true);
		const built = mock<agents.BuiltTool>({ name: 'workflow_wf-mentioned' });
		resolveWorkflowToolMock.mockResolvedValueOnce(built).mockResolvedValueOnce(built);
		const resolved: Array<agents.BuiltTool | null | undefined> = [];
		buildFromJsonResolvingTools(resolved);
		const direct: AgentJsonToolConfig = {
			type: 'workflow',
			workflowId: 'wf-direct',
			workflow: 'Other',
		};

		await service.reconstructFromAgentEntity(
			makeSkillAgentEntity([direct]),
			mock<CredentialProvider>(),
			'production',
		);

		expect(skillWorkflowTelemetry.withRunTracking).toHaveBeenCalledTimes(1);
		expect(skillWorkflowTelemetry.withRunTracking).toHaveBeenCalledWith(built, {
			agent_id: expect.any(String),
			workflow_id: 'wf-mentioned',
			skill_ids: ['skill-1'],
			run_type: 'production',
		});
		expect(resolved).toEqual([built, tracked]);
	});

	it('tracks the stub of a mentioned workflow that n8n cannot run, with the user of a sub-agent run', async () => {
		const skillWorkflowTelemetry = mock<AgentSkillWorkflowTelemetry>();
		skillWorkflowTelemetry.withRunTracking.mockImplementation((tool) => tool);
		Container.set(AgentSkillWorkflowTelemetry, skillWorkflowTelemetry);
		const { service, workflowsInSkillsFlagGate } = makeService({});
		workflowsInSkillsFlagGate.isEnabled.mockResolvedValue(true);
		resolveWorkflowToolMock.mockRejectedValueOnce(
			new CallableWorkflowUnavailableError('not_published', 'Workflow "Get code" is not published'),
		);
		buildFromJsonResolvingTools([]);
		const { agent, skills } = makeSkillAgentEntity();

		await service.reconstructFromResolvedSource({
			config: { ...agent.schema!, skills: [{ type: 'skill', id: 'skill-1' }] },
			memoryOwnerAgentId: 'agent-1',
			projectId,
			credentialProvider: mock<CredentialProvider>(),
			toolDescriptors: {},
			toolCodeByName: {},
			skills,
			runtimeProfile: 'sub-agent',
			runType: 'test',
			attributionUserId: 'user-9',
		});

		expect(skillWorkflowTelemetry.withRunTracking).toHaveBeenCalledWith(
			expect.objectContaining({ name: 'workflow_wf-mentioned' }),
			{
				agent_id: 'agent-1',
				user_id: 'user-9',
				workflow_id: 'wf-mentioned',
				skill_ids: ['skill-1'],
				run_type: 'test',
			},
		);
	});

	it('builds a workflow tool for a mention in a resolved sub-agent source', async () => {
		const { service, workflowsInSkillsFlagGate } = makeService({});
		workflowsInSkillsFlagGate.isEnabled.mockResolvedValue(true);
		buildFromJsonResolvingTools([]);
		const { agent, skills } = makeSkillAgentEntity();

		await service.reconstructFromResolvedSource({
			config: { ...agent.schema!, skills: [{ type: 'skill', id: 'skill-1' }] },
			memoryOwnerAgentId: 'agent-1',
			projectId,
			credentialProvider: mock<CredentialProvider>(),
			toolDescriptors: {},
			toolCodeByName: {},
			skills,
			runtimeProfile: 'sub-agent',
			runType: 'production',
		});

		expect(resolveWorkflowToolMock).toHaveBeenCalledWith(mentionedTool, expect.anything());
	});

	it('adds no tool for a mention in an inline agent', async () => {
		const { service, workflowsInSkillsFlagGate } = makeService({});
		workflowsInSkillsFlagGate.isEnabled.mockResolvedValue(true);
		buildFromJsonResolvingTools([]);
		const { agent, skills } = makeSkillAgentEntity();

		await service.reconstructFromResolvedSource({
			config: { ...agent.schema!, skills: [{ type: 'skill', id: 'skill-1' }] },
			memoryOwnerAgentId: 'agent-1',
			projectId,
			credentialProvider: mock<CredentialProvider>(),
			toolDescriptors: {},
			toolCodeByName: {},
			skills,
			runtimeProfile: 'inline',
			runType: 'production',
		});

		expect(toolNamesPassedToBuildFromJson()).toEqual([]);
	});

	it('uses the direct tool when the workflow is also attached directly', async () => {
		const { service, workflowsInSkillsFlagGate } = makeService({});
		workflowsInSkillsFlagGate.isEnabled.mockResolvedValue(true);
		buildFromJsonResolvingTools([]);
		const direct: AgentJsonToolConfig = {
			type: 'workflow',
			workflowId: 'wf-mentioned',
			workflow: 'Get code',
			requireApproval: true,
		};

		await service.reconstructFromAgentEntity(
			makeSkillAgentEntity([direct]),
			mock<CredentialProvider>(),
			'production',
		);

		expect(resolveWorkflowToolMock).toHaveBeenCalledTimes(1);
		expect(resolveWorkflowToolMock).toHaveBeenCalledWith(
			{ ...direct, description: 'Execute the "Get code" workflow. Workflow ID: wf-mentioned.' },
			expect.anything(),
		);
	});

	it('uses a legacy direct tool that names the mentioned workflow', async () => {
		const workflowRepository = mock<WorkflowRepository>();
		workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
			mock<WorkflowEntity>({ id: 'wf-mentioned', name: 'Get code' }),
		]);
		const { service, workflowsInSkillsFlagGate } = makeService({ workflowRepository });
		workflowsInSkillsFlagGate.isEnabled.mockResolvedValue(true);
		buildFromJsonResolvingTools([]);
		const direct: AgentJsonToolConfig = { type: 'workflow', workflow: 'Get code' };

		await service.reconstructFromAgentEntity(
			makeSkillAgentEntity([direct]),
			mock<CredentialProvider>(),
			'production',
		);

		expect(workflowRepository.findManyByAgentToolReferences).toHaveBeenCalledWith(
			projectId,
			[],
			['Get code'],
		);
		expect(resolveWorkflowToolMock).toHaveBeenCalledTimes(1);
		expect(resolveWorkflowToolMock).toHaveBeenCalledWith(
			{ ...direct, description: 'Execute the "Get code" workflow. Workflow ID: wf-mentioned.' },
			expect.anything(),
		);
	});

	it('checks that the user can run a mentioned workflow', async () => {
		vi.mocked(userHasScopes).mockResolvedValue(true);
		const workflowRepository = mock<WorkflowRepository>();
		workflowRepository.findOneByAgentToolReference.mockResolvedValue(
			mock<WorkflowEntity>({ id: 'wf-mentioned', name: 'Get code' }),
		);
		const workflowFinderService = mock<WorkflowFinderService>();
		workflowFinderService.findWorkflowForUser.mockResolvedValue(null);
		const { service, workflowsInSkillsFlagGate } = makeService({
			workflowRepository,
			workflowFinderService,
		});
		workflowsInSkillsFlagGate.isEnabled.mockResolvedValue(true);

		await service.reconstructFromAgentEntity(
			makeSkillAgentEntity(),
			mock<CredentialProvider>(),
			'test',
			undefined,
			testUser,
		);

		expect(workflowFinderService.findWorkflowForUser).toHaveBeenCalledWith(
			'wf-mentioned',
			testUser,
			['workflow:execute'],
		);
		expect(toolNamesPassedToBuildFromJson()).toEqual([]);
	});

	it('leaves out a missing mentioned workflow for a user', async () => {
		vi.mocked(userHasScopes).mockResolvedValue(true);
		const workflowRepository = mock<WorkflowRepository>();
		workflowRepository.findOneByAgentToolReference.mockResolvedValue(null);
		const { service, workflowsInSkillsFlagGate } = makeService({ workflowRepository });
		workflowsInSkillsFlagGate.isEnabled.mockResolvedValue(true);

		const result = await service.reconstructFromAgentEntity(
			makeSkillAgentEntity(),
			mock<CredentialProvider>(),
			'test',
			undefined,
			testUser,
		);

		// A missing workflow is not checked, so a workflow created later must not take its place.
		expect(toolNamesPassedToBuildFromJson()).toEqual([]);
		expect(result.userToolAccessSnapshot).toBeUndefined();
	});

	it('adds no tool while the flag is off', async () => {
		const { service, workflowsInSkillsFlagGate } = makeService({});
		workflowsInSkillsFlagGate.isEnabled.mockResolvedValue(false);

		await service.reconstructFromAgentEntity(
			makeSkillAgentEntity(),
			mock<CredentialProvider>(),
			'production',
		);

		expect(toolNamesPassedToBuildFromJson()).toEqual([]);
	});

	function skillInstructionsPassedToBuildFromJson(): string | undefined {
		const [, , options] = buildFromJsonMock.mock.calls.at(-1) as [
			AgentJsonConfig,
			unknown,
			BuildFromJsonOptions,
		];
		return options.skills?.['skill-1']?.instructions;
	}

	it('adds the workflow hint to the instructions of a skill that mentions a workflow', async () => {
		const { service, workflowsInSkillsFlagGate } = makeService({});
		workflowsInSkillsFlagGate.isEnabled.mockResolvedValue(true);
		buildFromJsonResolvingTools([]);

		await service.reconstructFromAgentEntity(
			makeSkillAgentEntity(),
			mock<CredentialProvider>(),
			'production',
		);

		expect(skillInstructionsPassedToBuildFromJson()).toMatch(
			/^Call \[Get code\]\(n8n:\/\/workflow\/wf-mentioned\) and reply with the code\.\n\n.*If you cannot find or run the workflow, say so first and stop\. Do not make up its result\.$/,
		);
	});

	it('adds the workflow hint when only a reference of the skill mentions a workflow', async () => {
		const { service, workflowsInSkillsFlagGate } = makeService({});
		workflowsInSkillsFlagGate.isEnabled.mockResolvedValue(true);
		buildFromJsonResolvingTools([]);
		const source = makeSkillAgentEntity();
		source.skills['skill-1'] = {
			...source.skills['skill-1'],
			instructions: 'Read the reference.',
			references: [
				{ path: 'references/run.md', content: 'Call [Get code](n8n://workflow/wf-mentioned).' },
			],
		};

		await service.reconstructFromAgentEntity(source, mock<CredentialProvider>(), 'production');

		expect(skillInstructionsPassedToBuildFromJson()).toMatch(
			/^Read the reference\.\n\n.*If you cannot find or run the workflow, say so first and stop\. Do not make up its result\.$/,
		);
	});

	it('adds the workflow hint to the skills of a sub-agent', async () => {
		const { service, workflowsInSkillsFlagGate } = makeService({});
		workflowsInSkillsFlagGate.isEnabled.mockResolvedValue(true);
		buildFromJsonResolvingTools([]);
		const { skillRefs, skills } = makeSkillAgentEntity();

		await service.reconstructFromResolvedSource({
			config: {
				name: 'Child Agent',
				model: 'anthropic/claude-sonnet-5-5',
				instructions: 'Be helpful',
				skills: skillRefs,
			},
			memoryOwnerAgentId: 'child-1',
			projectId,
			credentialProvider: mock<CredentialProvider>(),
			toolDescriptors: {},
			toolCodeByName: {},
			skills,
			runtimeProfile: 'sub-agent',
			runType: 'test',
		});

		expect(skillInstructionsPassedToBuildFromJson()).toMatch(
			/^Call \[Get code\]\(n8n:\/\/workflow\/wf-mentioned\) and reply with the code\.\n\n.*say so first and stop\. Do not make up its result\.$/,
		);
	});

	it('keeps the skill instructions while the flag is off', async () => {
		const { service, workflowsInSkillsFlagGate } = makeService({});
		workflowsInSkillsFlagGate.isEnabled.mockResolvedValue(false);

		await service.reconstructFromAgentEntity(
			makeSkillAgentEntity(),
			mock<CredentialProvider>(),
			'production',
		);

		expect(skillInstructionsPassedToBuildFromJson()).toBe(
			'Call [Get code](n8n://workflow/wf-mentioned) and reply with the code.',
		);
	});
});
