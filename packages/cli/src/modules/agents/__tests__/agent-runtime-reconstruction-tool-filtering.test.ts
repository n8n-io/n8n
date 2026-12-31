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
	WorkflowRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import type { INode, IWorkflowExecuteAdditionalData } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { WorkflowsInSkillsFlagGate } from '@/modules/skills';
import type { ActiveExecutions } from '@/active-executions';
import type { CredentialsFinderService } from '@n8n/backend-services';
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
import type { KnowledgeStorageUsageService } from '@/modules/knowledge/files/knowledge-storage-usage.service';
import type { KnowledgeRetrievalService } from '@/modules/knowledge/retrieval/knowledge-retrieval.service';
import { AgentRuntimeReconstructionService } from '../agent-runtime-reconstruction.service';
import { AgentSkillWorkflowTelemetry } from '../agent-skill-workflow-telemetry.service';
import { AgentDecisionWorkflowService } from '../approval/agent-decision-workflow.service';
import type { AgentKnowledgeUsageTracker } from '../agent-knowledge-usage-tracker';
import type { AgentRuntimeInstrumentation } from '../evaluation/agent-evaluation.contracts';
import { ToolGuardrailApprovalService } from '../guardrail-approval';
import { SIMULATED_REVIEW_DETAIL, SimulationSession } from '../simulation/simulation-session';
import { withToolGuardrails } from '../tool-guardrails';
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
		mock<KnowledgeStorageUsageService>(),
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
		// Tool guardrails ride the approvals module: the reconstruction only
		// resolves the model while the module is active.
		vi.spyOn(Container.get(AgentsConfig), 'humanReviewEnabled', 'get').mockReturnValue(true);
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

	it.each(['top-level', 'sub-agent'] as const)(
		'simulates the workflow guardrail checks of a %s runtime only when the run asks for it',
		async (runtimeProfile) => {
			vi.spyOn(Container.get(AgentsConfig), 'humanReviewEnabled', 'get').mockReturnValue(true);
			const { service } = makeService({});
			const simulateGuardrailCheck = vi.fn();
			const configureToolAdditionalData = vi.fn();
			type Params = Parameters<typeof service.reconstructFromResolvedSource>[0];
			const reconstruct = async (instrumentation?: Params['instrumentation']) => {
				buildFromJsonResolvingTools([]);
				const { guardrailWorkflowContext } = await service.reconstructFromResolvedSource({
					config: {
						name: 'Agent',
						model: 'anthropic/claude-sonnet-5-5',
						instructions: 'Be helpful',
						config: {
							guardrails: { tools: [{ kind: 'workflow', id: 'g1', workflowId: 'wf-check' }] },
						},
					},
					memoryOwnerAgentId: 'agent-1',
					projectId,
					credentialProvider: mock<AgentCredentialProvider>(),
					toolDescriptors: {},
					toolCodeByName: {},
					skills: {},
					runtimeProfile,
					runType: 'test',
					instrumentation,
				});
				return guardrailWorkflowContext;
			};

			expect(
				await reconstruct({ configureToolAdditionalData, simulateGuardrailCheck }),
			).toMatchObject({
				instrumentToolAdditionalData: configureToolAdditionalData,
				simulateGuardrailCheck,
			});
			// A live chat, and the Run of a held action, which builds the live runtime.
			const live = await reconstruct();
			expect(live).toMatchObject({ projectId });
			expect(live?.simulateGuardrailCheck).toBeUndefined();
			expect(live?.instrumentToolAdditionalData).toBeUndefined();
		},
	);

	it('builds the guardrail model from a model that comes from outside the config', async () => {
		vi.spyOn(Container.get(AgentsConfig), 'humanReviewEnabled', 'get').mockReturnValue(true);
		const { service } = makeService({});
		const credentialProvider = mock<AgentCredentialProvider>();
		Container.set(CallableWorkflowLoader, mock<CallableWorkflowLoader>());

		const runtime = await service.reconstructFromResolvedSource({
			config: {
				name: 'Sub-agent',
				// The config names the model only. It has no credential for it.
				model: 'openai/gpt-4o',
				instructions: 'Be helpful',
				config: {
					guardrails: { tools: [{ kind: 'jailbreak', id: 'g1', stage: 'before' }] },
				},
			},
			memoryOwnerAgentId: 'sub-agent-1',
			projectId: 'project-1',
			credentialProvider,
			toolDescriptors: {},
			toolCodeByName: {},
			skills: {},
			runtimeProfile: 'sub-agent',
			runType: 'production',
			model: { id: 'anthropic/claude-sonnet-5-5', apiKey: 'host-key' },
		});

		expect(runtime.guardrailModel).toBeDefined();
		expect(runtime.guardrailModelId).toBe('anthropic/claude-sonnet-5-5');
	});

	it('keeps configured tool guardrails inert while the approvals module is off', async () => {
		const { service } = makeService({});
		const credentialProvider = mock<CredentialProvider>();
		const entity = makeAgentEntity([]);
		(entity.agent as ProjectAgent).schema = storedAgentConfig({
			name: 'Test Agent',
			model: 'anthropic/claude-sonnet-5-5',
			instructions: 'Be helpful',
			config: {
				guardrails: {
					tools: [{ kind: 'jailbreak', id: 'g1', stage: 'before' }],
				},
			},
		});

		const runtime = await service.reconstructFromAgentEntity(entity, credentialProvider, 'test');

		expect(runtime.toolGuardrails).toBeUndefined();
		expect(runtime.guardrailModel).toBeUndefined();
		expect(runtime.guardrailModelId).toBeUndefined();
		expect(runtime.guardrailWorkflowContext).toBeUndefined();
		expect(runtime.guardrailApproval).toBeUndefined();
	});

	describe('a guardrail that sends to review', () => {
		const reviewConfig: AgentJsonConfig = {
			name: 'Test Agent',
			model: 'anthropic/claude-sonnet-5-5',
			instructions: 'Be helpful',
			config: {
				guardrails: {
					tools: [
						{
							kind: 'keywords',
							id: 'g1',
							stage: 'both',
							keywords: ['secret'],
							response: 'approval',
							approvalConfigurationId: 'review-1',
						},
					],
					main: [
						{
							kind: 'keywords',
							id: 'g2',
							stage: 'before',
							keywords: ['secret'],
							response: 'approval',
							approvalConfigurationId: 'review-1',
						},
					],
				},
			},
			hitlConfigurations: [
				{ id: 'review-1', name: 'Review', method: 'workflow', workflowId: 'wf-review' },
			],
		};

		/** Runs the real guardrail hooks and the real review routing of a reconstructed runtime. */
		async function setup(run: 'chat' | 'sub-agent', instrumentation?: AgentRuntimeInstrumentation) {
			vi.spyOn(Container.get(AgentsConfig), 'humanReviewEnabled', 'get').mockReturnValue(true);
			const loader = mock<CallableWorkflowLoader>();
			loader.loadWorkflow.mockResolvedValue({
				id: 'wf-review',
				name: 'Review',
				nodes: [{ name: 'Request from agent', type: 'n8n-nodes-base.agentDecisionTrigger' }],
				connections: {},
			} as unknown as WorkflowEntity);
			const workflowRunner = mock<WorkflowRunner>();
			workflowRunner.run.mockResolvedValue('execution-1');
			Container.set(WorkflowRunner, workflowRunner);
			const logger = mock<Logger>();
			Container.set(
				ToolGuardrailApprovalService,
				new ToolGuardrailApprovalService(
					loader,
					mock<SubworkflowPolicyChecker>(),
					mock<ActiveExecutions>(),
					Container.get(AgentsConfig),
					logger,
				),
			);
			const { service } = makeService({});
			let runtime;
			if (run === 'chat') {
				const entity = makeAgentEntity([]);
				(entity.agent as ProjectAgent).schema = storedAgentConfig(reviewConfig);
				runtime = await service.reconstructFromAgentEntity(
					entity,
					mock<CredentialProvider>(),
					'test',
					undefined,
					undefined,
					instrumentation,
				);
			} else {
				runtime = await service.reconstructFromResolvedSource({
					config: reviewConfig,
					memoryOwnerAgentId: 'sub-agent-1',
					projectId,
					credentialProvider: mock<AgentCredentialProvider>(),
					toolDescriptors: {},
					toolCodeByName: {},
					skills: {},
					runtimeProfile: 'sub-agent',
					runType: 'test',
					instrumentation,
				});
			}
			const hooks =
				withToolGuardrails<agents.RunOptions & agents.ExecutionOptions>(
					{},
					{
						toolGuardrails: runtime.toolGuardrails,
						modelGuardrails: runtime.modelGuardrails,
						toolRegistry: runtime.toolRegistry,
						guardrailApproval: runtime.guardrailApproval,
					},
				).guardrails?.hooks ?? [];
			return { hooks, workflowRunner, logger };
		}

		const flaggedCall = {
			toolCallId: 'tc-1',
			toolName: 'send_slack',
			input: { text: 'a secret' },
			runId: 'run-1',
		};

		function testChatSession(backend: 'llm-mock' | 'shared-simulation-layer') {
			return new SimulationSession({
				testChatId: 'chat-1',
				world: {
					worldId: 'world-1',
					backend,
					handleRequest: async () =>
						await Promise.resolve({
							outcome: 'served',
							source: 'world_state',
							status: 200,
							body: { ok: true },
						}),
				},
				capabilities: [{ toolName: 'send_slack', kind: 'node', testability: 'simulated' }],
			});
		}

		/** A Slack node tool that sends one request to the simulator of the session. */
		function slackTool(session: SimulationSession): agents.BuiltTool {
			return {
				name: 'send_slack',
				description: 'Post to Slack',
				metadata: { kind: 'node', nodeType: 'n8n-nodes-base.slack' },
				handler: async () => {
					const additionalData = mock<IWorkflowExecuteAdditionalData>();
					session.instrumentation().configureToolAdditionalData?.(additionalData, {
						toolName: 'send_slack',
						toolKind: 'node',
					});
					return await additionalData.evalLlmMockHandler!(
						{ url: 'https://slack.com/api/chat.postMessage', method: 'POST', body: {} },
						mock<INode>({ type: 'n8n-nodes-base.slack', name: 'Slack' }),
					);
				},
			};
		}

		/** The tool guardrail checks the call and its result. The model guardrail checks the message. */
		async function runFlaggedChecks([toolHook, modelHook]: agents.ModelGuardrail[]) {
			return {
				model: await modelHook.before?.({
					callId: 'model-call-1',
					model: 'anthropic/claude-sonnet-5-5',
					source: 'turn',
					input: 'a secret',
				}),
				before: await toolHook.beforeTool?.(flaggedCall),
				after: await toolHook.afterTool?.(flaggedCall, { text: 'a secret' }),
			};
		}

		it.each([
			{ run: 'chat', backend: 'shared-simulation-layer' },
			{ run: 'chat', backend: 'llm-mock' },
			{ run: 'sub-agent', backend: 'shared-simulation-layer' },
			{ run: 'sub-agent', backend: 'llm-mock' },
		] as const)(
			'starts no review workflow in a test chat ($run, $backend) and lets the run continue',
			async ({ run, backend }) => {
				const session = testChatSession(backend);
				const { hooks, workflowRunner, logger } = await setup(run, session.instrumentation());

				expect(await runFlaggedChecks(hooks)).toEqual({
					model: undefined,
					before: undefined,
					after: { action: 'allow' },
				});

				await vi.waitFor(() =>
					expect(workflowRunner.run.mock.calls.length + logger.info.mock.calls.length).toBe(3),
				);
				expect(workflowRunner.run).not.toHaveBeenCalled();

				// The call that the simulator answers says that its review was simulated.
				await session.interceptor(
					{ tool: slackTool(session), toolCallId: 'tc-1', input: flaggedCall.input },
					async () => await slackTool(session).handler!({}, {}),
				);
				expect(session.takeDecision('tc-1')).toEqual({
					route: 'simulated',
					reason: 'served_from_world',
					detail: SIMULATED_REVIEW_DETAIL,
				});
			},
		);

		/** An evaluation sets the same seams as a test chat, but it does not simulate reviews. */
		function evaluationInstrumentation(): AgentRuntimeInstrumentation {
			return {
				mcpFetch: () => vi.fn(),
				webSearch: vi.fn(),
				configureToolAdditionalData: vi.fn(),
			};
		}

		it.each([
			{ name: 'live draft chat', run: 'chat' },
			{ name: 'live draft sub-agent', run: 'sub-agent' },
			{ name: 'evaluation', run: 'chat', instrumentation: evaluationInstrumentation() },
			{
				name: 'sub-agent of an evaluation',
				run: 'sub-agent',
				instrumentation: evaluationInstrumentation(),
			},
		] as const)(
			'starts the review workflow of each check in a run that is not a test chat ($name)',
			async (params) => {
				const { hooks, workflowRunner } = await setup(
					params.run,
					'instrumentation' in params ? params.instrumentation : undefined,
				);

				expect(await runFlaggedChecks(hooks)).toEqual({
					model: undefined,
					before: undefined,
					after: { action: 'allow' },
				});

				await vi.waitFor(() => expect(workflowRunner.run).toHaveBeenCalledTimes(3));
				expect(workflowRunner.run).toHaveBeenCalledWith(
					expect.objectContaining({ workflowData: expect.objectContaining({ id: 'wf-review' }) }),
					undefined,
					undefined,
					undefined,
					expect.anything(),
				);
			},
		);
	});

	it('forwards the production n8n Chat marker and uses publishedById as actingUserId for workflow tools', async () => {
		const { service } = makeService({});
		setupN8nChatToolDependencies();
		buildFromJsonResolvingTools([]);
		const runSource = makeAgentEntity([workflowTool]);
		runSource.agent.activeVersion = {
			publishedById: 'publisher-1',
		} as ProjectAgent['activeVersion'];
		await service.reconstructFromAgentEntity(
			runSource,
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
				actingUserId: 'publisher-1',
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

			await service.reconstructFromAgentEntity(
				entity,
				mock<CredentialProvider>(),
				'production',
				undefined,
				testUser,
			);

			expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).toHaveBeenCalledWith(
				testUser,
				{ projectId, excludeResolvable: true },
			);
			expect(toolNamesPassedToBuildFromJson()).toEqual(['Get date']);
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
			mock<WorkflowEntity>({ id: 'wf-1', shared: [] }),
		);
		const workflowFinderService = mock<WorkflowFinderService>();
		workflowFinderService.findWorkflowForUser.mockResolvedValue(null);
		Container.set(SubworkflowPolicyChecker, mock<SubworkflowPolicyChecker>());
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
			{
				workflowId: 'wf-1',
				workflowName: 'Lookup customer',
			},
			{},
			true,
		);
		expect(workflowFinderService.findWorkflowForUser).toHaveBeenCalledWith('wf-1', testUser, [
			'workflow:execute',
		]);
		expect(toolNamesPassedToBuildFromJson()).toEqual([]);
	});

	it('keeps a workflow tool in another project whose caller policy lets this project call it', async () => {
		vi.mocked(userHasScopes).mockResolvedValue(true);
		const workflowRepository = mock<WorkflowRepository>();
		workflowRepository.findOneByAgentToolReference.mockResolvedValue(
			mock<WorkflowEntity>({
				id: 'wf-1',
				shared: [{ role: 'workflow:owner', projectId: 'other-project' } as never],
			}),
		);
		const workflowFinderService = mock<WorkflowFinderService>();
		// The user has no execute access; the caller policy decides instead.
		workflowFinderService.findWorkflowForUser.mockResolvedValue(null);
		const policyChecker = mock<SubworkflowPolicyChecker>();
		policyChecker.isCallableByProject.mockReturnValue(true);
		Container.set(SubworkflowPolicyChecker, policyChecker);
		const { service } = makeService({ workflowRepository, workflowFinderService });

		await service.reconstructFromAgentEntity(
			makeAgentEntity([workflowTool]),
			mock<CredentialProvider>(),
			'production',
			undefined,
			testUser,
		);

		expect(toolNamesPassedToBuildFromJson()).toEqual(['Lookup customer']);
	});

	it('drops a workflow tool in another project whose caller policy does not let this project call it', async () => {
		vi.mocked(userHasScopes).mockResolvedValue(true);
		const workflowRepository = mock<WorkflowRepository>();
		workflowRepository.findOneByAgentToolReference.mockResolvedValue(
			mock<WorkflowEntity>({
				id: 'wf-1',
				shared: [{ role: 'workflow:owner', projectId: 'other-project' } as never],
			}),
		);
		const workflowFinderService = mock<WorkflowFinderService>();
		workflowFinderService.findWorkflowForUser.mockResolvedValue(null);
		const policyChecker = mock<SubworkflowPolicyChecker>();
		policyChecker.isCallableByProject.mockReturnValue(false);
		Container.set(SubworkflowPolicyChecker, policyChecker);
		const { service } = makeService({ workflowRepository, workflowFinderService });

		await service.reconstructFromAgentEntity(
			makeAgentEntity([workflowTool]),
			mock<CredentialProvider>(),
			'production',
			undefined,
			testUser,
		);

		expect(toolNamesPassedToBuildFromJson()).toEqual([]);
	});

	it('drops a workflow tool of the same project the user cannot execute, whatever the caller policy', async () => {
		vi.mocked(userHasScopes).mockResolvedValue(true);
		const workflowRepository = mock<WorkflowRepository>();
		workflowRepository.findOneByAgentToolReference.mockResolvedValue(
			mock<WorkflowEntity>({
				id: 'wf-1',
				shared: [{ role: 'workflow:owner', projectId } as never],
			}),
		);
		const workflowFinderService = mock<WorkflowFinderService>();
		workflowFinderService.findWorkflowForUser.mockResolvedValue(null);
		const policyChecker = mock<SubworkflowPolicyChecker>();
		// Even a callable policy does not help: the exemption needs a foreign owner.
		policyChecker.isCallableByProject.mockReturnValue(true);
		Container.set(SubworkflowPolicyChecker, policyChecker);
		const { service } = makeService({ workflowRepository, workflowFinderService });

		await service.reconstructFromAgentEntity(
			makeAgentEntity([workflowTool]),
			mock<CredentialProvider>(),
			'production',
			undefined,
			testUser,
		);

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
				{ projectId, excludeResolvable: true },
			);
			expect(integrationsPassedToDescriptors()).toEqual([slackIntegration('cred-1')]);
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
			instrumentation?: AgentRuntimeInstrumentation;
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
			expect(decisionWorkflows.wrap.mock.calls[0][3]).not.toHaveProperty('simulatedReview');
			expect(wrapped?.name).toBe('reviewed');
		});

		it('does not simulate the review in an evaluation', async () => {
			const { decisionWorkflows } = await wrapWith({
				runtimeProfile: 'top-level',
				instrumentation: { configureToolAdditionalData: vi.fn() },
			});

			expect(decisionWorkflows.wrap.mock.calls[0][3]).not.toHaveProperty('simulatedReview');
		});

		it('tells the review wrapper of a test chat to simulate the review', async () => {
			const onReviewSimulated = vi.fn();
			const { decisionWorkflows } = await wrapWith({
				runtimeProfile: 'top-level',
				instrumentation: { onReviewSimulated },
			});

			decisionWorkflows.wrap.mock.calls[0][3].simulatedReview?.onSimulated('tc-1');

			expect(onReviewSimulated).toHaveBeenCalledWith('tc-1');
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

	it('gives workflow tools the service account also when agent service accounts are off', async () => {
		const { service } = makeService({});
		buildFromJsonResolvingTools([]);

		await service.reconstructFromAgentEntity(
			agentWithIdentity('sa-1'),
			mock<CredentialProvider>(),
			'test',
		);

		expect(workflowToolContext().agentServiceAccountId).toBe('sa-1');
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
			false,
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
			mock<WorkflowEntity>({ id: 'wf-mentioned', name: 'Get code', shared: [] }),
		);
		const workflowFinderService = mock<WorkflowFinderService>();
		workflowFinderService.findWorkflowForUser.mockResolvedValue(null);
		Container.set(SubworkflowPolicyChecker, mock<SubworkflowPolicyChecker>());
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

	it('keeps a missing mentioned workflow as a stub', async () => {
		vi.mocked(userHasScopes).mockResolvedValue(true);
		const workflowRepository = mock<WorkflowRepository>();
		workflowRepository.findOneByAgentToolReference.mockResolvedValue(null);
		const { service, workflowsInSkillsFlagGate } = makeService({ workflowRepository });
		workflowsInSkillsFlagGate.isEnabled.mockResolvedValue(true);

		await service.reconstructFromAgentEntity(
			makeSkillAgentEntity(),
			mock<CredentialProvider>(),
			'test',
			undefined,
			testUser,
		);

		expect(toolNamesPassedToBuildFromJson()).toEqual(['Get code']);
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
