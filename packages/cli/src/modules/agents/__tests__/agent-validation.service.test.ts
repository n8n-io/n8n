import type { AgentHistoryRepository } from '../repositories/agent-history.repository';
import type { CredentialProvider } from '@n8n/agents';
import { AI_GATEWAY_MANAGED_TAG, type AgentJsonConfig } from '@n8n/api-types';
import { AgentsConfig } from '@n8n/config';
import type { TransactionRunner, User, WorkflowRepository, WorkflowEntity } from '@n8n/db';
import type { PolicyViolation } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { mock, mockDeep } from 'vitest-mock-extended';

import type { NodeTypesProxy } from '@n8n/backend-services';
import type { WorkflowsInSkillsFlagGate } from '@/modules/skills';
import type { AiGatewayService } from '@/services/ai-gateway.service';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import type { ErrorWorkflowValidationService } from '@/workflows/error-workflow-validation.service';
import { CredentialTypes } from '@/credential-types';
import { NodeTypes } from '@/node-types';
import { NodeConnectionTypes, type INodeType } from 'n8n-workflow';

import type { AgentSkillsService } from '../agent-skills.service';
import { AgentDefinitionService } from '../agent-definition.service';
import type { AgentPolicyService } from '../agent-policy.service';
import { AgentValidationService } from '../agent-validation.service';
import type { ProjectAgent } from '../entities/agent.entity';
import type { ChatIntegrationRegistry } from '../integrations/agent-chat-integration';
import { WebhookIntegration } from '../integrations/platforms/webhook/webhook-integration';
import type { AgentTaskSnapshotRepository } from '../repositories/agent-task-snapshot.repository';
import type { AgentTaskRepository } from '../repositories/agent-task.repository';
import type { AgentRepository } from '../repositories/agent.repository';
import { createAgentSkillRefsService, storedSkillRefs } from './test-utils/stored-agent-config';

const agentId = 'agent-1';
const projectId = 'project-1';

const runnableConfig: AgentJsonConfig = {
	name: 'Support Agent',
	model: 'openai/gpt-4o',
	credential: 'openai-main',
	instructions: 'Help users',
	tools: [],
	skills: [],
};

const executeWorkflowTriggerNode = {
	id: 'trigger-node-id',
	name: 'When Executed by Another Workflow',
	type: 'n8n-nodes-base.executeWorkflowTrigger',
	typeVersion: 1.1,
	position: [0, 0],
	parameters: { inputSource: 'passthrough' },
};

function makeAgent(
	config: AgentJsonConfig | null = runnableConfig,
	skills = {},
	overrides: Partial<ProjectAgent> = {},
): ProjectAgent {
	return {
		id: agentId,
		projectId,
		schema: config,
		skills,
		tools: {},
		integrations: [],
		revision: 0,
		...overrides,
	} as unknown as ProjectAgent;
}

function makeCredentialProvider(
	credentials: Array<{ id: string; type: string }> = [],
	resolveImpl?: (id: string) => Record<string, unknown>,
) {
	return {
		list: vi.fn().mockResolvedValue(credentials),
		resolve: vi.fn().mockImplementation(async (id: string) => resolveImpl?.(id) ?? {}),
	} as unknown as CredentialProvider;
}

/**
 * Tool guardrail validation runs only with the approvals module active. Set it
 * explicitly, because other suites in this file may have left the flag on.
 */
function setToolGuardrailsEnabled(enabled: boolean) {
	vi.spyOn(Container.get(AgentsConfig), 'humanReviewEnabled', 'get').mockReturnValue(enabled);
}

function makeService() {
	const skillRefs = createAgentSkillRefsService();
	const agentRepository = mock<AgentRepository>();
	agentRepository.hasRevision.mockResolvedValue(true);
	const agentSkillsService = mock<AgentSkillsService>();
	const agentTaskRepository = mock<AgentTaskRepository>();
	agentTaskRepository.findByAgentId.mockResolvedValue([]);
	const agentTaskSnapshotRepository = mock<AgentTaskSnapshotRepository>();
	agentTaskSnapshotRepository.findByVersionId.mockResolvedValue([]);
	const nodeTypes = mock<NodeTypesProxy>();
	const workflowRepository = mock<WorkflowRepository>();
	workflowRepository.findManyByAgentToolReferences.mockResolvedValue([]);
	agentRepository.findByIdsAndProjectId.mockResolvedValue([]);
	const chatIntegrationRegistry = mock<ChatIntegrationRegistry>();
	chatIntegrationRegistry.get.mockReturnValue(undefined);
	const aiGatewayService = mock<AiGatewayService>();
	const agentPolicyService = mock<AgentPolicyService>();
	agentPolicyService.evaluatePublish.mockResolvedValue({ violations: [] });
	const workflowsInSkillsFlagGate = mock<WorkflowsInSkillsFlagGate>();
	const workflowFinderService = mock<WorkflowFinderService>();
	const errorWorkflowValidationService = mock<ErrorWorkflowValidationService>();
	errorWorkflowValidationService.findProblemForAgent.mockResolvedValue(undefined);
	return {
		service: new AgentValidationService(
			agentRepository,
			new AgentDefinitionService(
				agentTaskRepository,
				mock<AgentHistoryRepository>(),
				agentTaskSnapshotRepository,
				agentRepository,
				mock<TransactionRunner>(),
				skillRefs,
			),
			nodeTypes,
			workflowRepository,
			chatIntegrationRegistry,
			aiGatewayService,
			skillRefs,
			agentPolicyService,
			workflowsInSkillsFlagGate,
			workflowFinderService,
			errorWorkflowValidationService,
		),
		skillRefs,
		agentRepository,
		agentSkillsService,
		agentTaskRepository,
		agentTaskSnapshotRepository,
		nodeTypes,
		workflowRepository,
		chatIntegrationRegistry,
		aiGatewayService,
		agentPolicyService,
		workflowsInSkillsFlagGate,
		workflowFinderService,
		errorWorkflowValidationService,
	};
}

describe('AgentValidationService', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('reports missing essentials when the agent or runnable config is absent', async () => {
		const { service, agentRepository } = makeService();
		const credentials = makeCredentialProvider();

		agentRepository.findByIdAndProjectId.mockResolvedValue(null);
		await expect(service.validateAgentIsRunnable(agentId, projectId, credentials)).resolves.toEqual(
			{
				missing: ['agent'],
			},
		);

		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent(null));
		await expect(service.validateAgentIsRunnable(agentId, projectId, credentials)).resolves.toEqual(
			{
				missing: ['instructions', 'model', 'credential'],
			},
		);
	});

	it('accepts a complete runnable draft with an accessible credential', async () => {
		const { service, agentRepository } = makeService();

		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());

		await expect(
			service.validateAgentIsRunnable(
				agentId,
				projectId,
				makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
			),
		).resolves.toEqual({ missing: [] });
	});
});

describe('AgentValidationService — structured issues', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it.each(['runtime', 'publish'] as const)(
		'skips disabled readiness checks in %s and preserves issue indexes',
		async (scope) => {
			const { service, agentRepository, workflowRepository, nodeTypes } = makeService();
			const config: AgentJsonConfig = {
				...runnableConfig,
				tools: [
					{ type: 'custom', id: 'missing_custom', enabled: false },
					{ type: 'workflow', workflow: 'Missing workflow', enabled: false },
					{
						type: 'node',
						name: 'Slack',
						enabled: false,
						node: { nodeType: 'n8n-nodes-base.slackTool', nodeTypeVersion: 1, nodeParameters: {} },
					},
					{ type: 'custom', id: 'active_missing' },
				],
				subAgents: { agents: [{ agentId: 'missing_subagent', enabled: false }] },
			};
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent(config));
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: { properties: [], credentials: [{ name: 'slackApi', required: true }] },
			} as never);
			const credentials = makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]);

			const result = await service.validateAgentConfiguration(
				agentId,
				projectId,
				credentials,
				scope,
			);
			expect(result.issues).toEqual([
				{
					code: 'missing_reference',
					path: 'tools.3.id',
					capability: { kind: 'tool', id: 'active_missing', index: 3, toolType: 'custom' },
				},
			]);
			expect(workflowRepository.findManyByAgentToolReferences).not.toHaveBeenCalled();
			expect(agentRepository.findByIdsAndProjectId).toHaveBeenCalledWith([], projectId);
			expect(nodeTypes.getByNameAndVersion).not.toHaveBeenCalled();

			config.tools![3].enabled = false;
			await expect(
				service.validateAgentConfiguration(agentId, projectId, credentials, scope),
			).resolves.toEqual({
				status: 'valid',
				issues: [],
			});

			for (const ref of config.tools!) ref.enabled = true;
			// A skill has no on/off state: an attached ref to a missing skill is an issue.
			config.skills = [{ type: 'skill', id: 'missing_skill' }];
			config.subAgents!.agents![0].enabled = true;
			const reactivated = await service.validateAgentConfiguration(
				agentId,
				projectId,
				credentials,
				scope,
			);
			expect(reactivated.issues.map(({ path }) => path)).toEqual(
				expect.arrayContaining([
					'tools.0.id',
					'tools.1.workflow',
					'tools.2.node.credentials.slackApi',
					'tools.3.id',
					'skill:missing_skill',
					'subAgents.agents.0.agentId',
				]),
			);
		},
	);

	it('warns about skill names that are hard to tell apart without failing validation', async () => {
		const { service, agentRepository, skillRefs } = makeService();
		const body = { description: 'A skill', instructions: 'Do it.' };
		skillRefs.bodies.brand = { ...body, name: 'Brand voice' };
		skillRefs.bodies.brand_copy = { ...body, name: 'brand-voice' };
		skillRefs.bodies.pricing = { ...body, name: 'Pricing' };
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				skills: [
					{ type: 'skill', id: 'brand' },
					{ type: 'skill', id: 'pricing' },
					{ type: 'skill', id: 'brand_copy' },
				],
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.status).toBe('valid');
		expect(result.warnings).toEqual([
			{
				code: 'similar_skill_names',
				capability: { kind: 'skill' },
				names: ['Brand voice', 'brand-voice'],
			},
		]);
	});

	it('flags a main model credential whose provider does not match the configured model, but not when the model itself is invalid', async () => {
		const { service, agentRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent(runnableConfig));

		const mismatchResult = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'anthropicApi' }]),
		);

		expect(mismatchResult.status).toBe('invalid');
		expect(mismatchResult.issues, 'a built-in model gives no reason').toEqual([
			{ code: 'incompatible_credential', path: 'credential', capability: { kind: 'agent' } },
		]);

		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({ ...runnableConfig, model: 'not-a-model' }),
		);

		const invalidModelResult = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(invalidModelResult.issues).toEqual(
			expect.arrayContaining([expect.objectContaining({ code: 'invalid_value', path: 'model' })]),
		);
		expect(invalidModelResult.issues).not.toEqual(
			expect.arrayContaining([
				expect.objectContaining({ code: 'incompatible_credential', path: 'credential' }),
			]),
		);
	});

	it('accepts a community model only with a credential that an installed chat model node reads', async () => {
		const credentialTypes = mock<CredentialTypes>();
		credentialTypes.getSupportedNodes.mockImplementation((type) =>
			type === 'vendorApi' ? ['n8n-nodes-vendor.vendorChatModel'] : [],
		);
		Container.set(CredentialTypes, credentialTypes);
		const nodeTypes = mock<NodeTypes>();
		nodeTypes.getByNameAndVersion.mockReturnValue({
			description: {
				version: 1,
				outputs: [NodeConnectionTypes.AiLanguageModel],
				properties: [],
			} as unknown as INodeType['description'],
			supplyData: vi.fn(),
		});
		Container.set(NodeTypes, nodeTypes);
		const { service, agentRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({ ...runnableConfig, model: 'community/mistral-small-4' }),
		);

		const supported = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'vendorApi' }]),
		);
		const unsupported = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(supported.issues).not.toEqual(
			expect.arrayContaining([expect.objectContaining({ code: 'incompatible_credential' })]),
		);
		expect(unsupported.issues).toContainEqual({
			code: 'incompatible_credential',
			path: 'credential',
			capability: { kind: 'agent' },
			reason: 'chat_model_node_not_installed',
		});
	});

	it('accepts Azure OpenAI and AWS Bedrock credentials paired with their own provider models', async () => {
		const { service, agentRepository } = makeService();

		const azureConfig: AgentJsonConfig = {
			...runnableConfig,
			model: 'azure-openai/gpt-4o',
			credential: 'azure-main',
		};
		const foundry = () => ({ endpointType: 'foundry' });
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent(azureConfig));
		const azureResult = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'azure-main', type: 'azureOpenAiApi' }], foundry),
		);
		expect(azureResult).toEqual({ status: 'valid', issues: [] });

		const azureEntraConfig: AgentJsonConfig = {
			...runnableConfig,
			model: 'azure-openai/gpt-4o',
			credential: 'azure-entra',
		};
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent(azureEntraConfig));
		const azureEntraResult = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider(
				[{ id: 'azure-entra', type: 'azureEntraCognitiveServicesOAuth2Api' }],
				foundry,
			),
		);
		expect(azureEntraResult).toEqual({ status: 'valid', issues: [] });

		const bedrockConfig: AgentJsonConfig = {
			...runnableConfig,
			model: 'aws-bedrock/anthropic.claude-3-sonnet',
			credential: 'bedrock-main',
		};
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent(bedrockConfig));
		const bedrockResult = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'bedrock-main', type: 'aws' }]),
		);
		expect(bedrockResult).toEqual({ status: 'valid', issues: [] });
	});

	it.each(['runtime', 'publish'] as const)(
		'validates each Vertex model slot before %s',
		async (scope) => {
			const { service, agentRepository } = makeService();
			const model = {
				model: 'google-vertex/gemini-2.5-pro',
				credential: 'vertex',
			};
			const config: AgentJsonConfig = {
				...runnableConfig,
				...model,
				memory: {
					enabled: true,
					storage: 'n8n',
					observationalMemory: { observerModel: model, reflectorModel: model },
					episodicMemory: {
						enabled: true,
						credential: 'embedding-credential',
						reflectorModel: model,
					},
				},
				subAgents: { modelsByDifficulty: { low: model, medium: model, high: model } },
			};
			const paths = [
				'',
				'memory.observationalMemory.observerModel.',
				'memory.observationalMemory.reflectorModel.',
				'memory.episodicMemory.reflectorModel.',
				'subAgents.modelsByDifficulty.low.',
				'subAgents.modelsByDifficulty.medium.',
				'subAgents.modelsByDifficulty.high.',
			];
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent(config));
			const invalid = await service.validateAgentConfiguration(
				agentId,
				projectId,
				makeCredentialProvider([{ id: 'vertex', type: 'googleApi' }]),
				scope,
			);
			for (const path of paths) {
				expect(invalid.issues).toContainEqual(
					expect.objectContaining({ code: 'incompatible_credential', path: `${path}credential` }),
				);
			}

			await expect(
				service.validateAgentConfiguration(
					agentId,
					projectId,
					makeCredentialProvider([{ id: 'vertex', type: 'googleVertexAiApi' }]),
					scope,
				),
			).resolves.toEqual({ status: 'valid', issues: [] });
		},
	);

	it('does not require a Vertex credential for disabled memory workers', async () => {
		const { service, agentRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				memory: {
					enabled: false,
					storage: 'n8n',
					observationalMemory: {
						observerModel: { model: 'google-vertex/gemini-3-flash-preview', credential: '' },
					},
				},
			}),
		);
		await expect(
			service.validateAgentConfiguration(
				agentId,
				projectId,
				makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
			),
		).resolves.toEqual({ status: 'valid', issues: [] });
	});

	it('flags a classic Azure OpenAI credential on publish only', async () => {
		const { service, agentRepository } = makeService();
		const azureConfig: AgentJsonConfig = {
			...runnableConfig,
			model: 'azure-openai/gpt-4o',
			credential: 'azure-main',
		};
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent(azureConfig));
		const credentialProvider = makeCredentialProvider(
			[{ id: 'azure-main', type: 'azureOpenAiApi' }],
			() => ({ endpointType: 'classic' }),
		);

		const publish = await service.validateAgentConfiguration(
			agentId,
			projectId,
			credentialProvider,
			'publish',
		);
		const runtime = await service.validateAgentConfiguration(
			agentId,
			projectId,
			credentialProvider,
			'runtime',
		);

		expect(publish.status).toBe('invalid');
		expect(publish.issues).toContainEqual({
			code: 'incompatible_credential',
			path: 'credential',
			capability: { kind: 'agent' },
			reason: 'azure_classic_endpoint',
		});
		expect(runtime).toEqual({ status: 'valid', issues: [] });
	});

	it('does not flag the Azure endpoint when the credential resolve fails', async () => {
		const { service, agentRepository } = makeService();
		const azureConfig: AgentJsonConfig = {
			...runnableConfig,
			model: 'azure-openai/gpt-4o',
			credential: 'azure-main',
		};
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent(azureConfig));

		const credentialProvider = makeCredentialProvider(
			[{ id: 'azure-main', type: 'azureOpenAiApi' }],
			() => {
				throw new Error('transient');
			},
		);

		const result = await service.validateAgentConfiguration(agentId, projectId, credentialProvider);

		expect(result).toEqual({ status: 'valid', issues: [] });
	});

	it('flags a cross-provider mismatch between an Azure OpenAI credential and an OpenAI model', async () => {
		const { service, agentRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({ ...runnableConfig, credential: 'azure-main' }),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'azure-main', type: 'azureOpenAiApi' }]),
		);

		expect(result.status).toBe('invalid');
		expect(result.issues).toEqual([
			expect.objectContaining({
				code: 'incompatible_credential',
				path: 'credential',
				capability: { kind: 'agent' },
			}),
		]);
	});

	it.each([
		['openai/gpt-4o', 'openAiApi'],
		['google-vertex/gemini-2.5-pro', 'googleVertexAiApi'],
	])(
		'validates the managed main credential against cached gateway support for %s',
		async (model, credentialType) => {
			const { service, agentRepository, aiGatewayService } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({ ...runnableConfig, model, credential: AI_GATEWAY_MANAGED_TAG }),
			);

			aiGatewayService.getCredentialTypeForProviderCached.mockReturnValue(credentialType);
			const served = await service.validateAgentConfiguration(
				agentId,
				projectId,
				makeCredentialProvider([]),
			);
			expect(served).toEqual({ status: 'valid', issues: [] });

			aiGatewayService.getCredentialTypeForProviderCached.mockReturnValue(null);
			const unserved = await service.validateAgentConfiguration(
				agentId,
				projectId,
				makeCredentialProvider([]),
			);
			expect(unserved).toEqual({
				status: 'invalid',
				issues: [
					{
						code: 'incompatible_credential',
						path: 'credential',
						capability: { kind: 'agent' },
					},
				],
			});
		},
	);

	it.each(['openai/gpt-4o', 'google-vertex/gemini-2.5-pro'])(
		'validates Vertex child credentials when gateway support is unknown for %s',
		async (model) => {
			const { service, agentRepository, aiGatewayService } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({
					...runnableConfig,
					model,
					credential: AI_GATEWAY_MANAGED_TAG,
					subAgents: {
						modelsByDifficulty: {
							low: { model: 'google-vertex/gemini-2.5-pro', credential: 'missing-vertex' },
						},
					},
				}),
			);
			aiGatewayService.getCredentialTypeForProviderCached.mockReturnValue(undefined);

			const result = await service.validateAgentConfiguration(
				agentId,
				projectId,
				makeCredentialProvider([]),
			);

			expect(result).toEqual({
				status: 'invalid',
				issues: [
					{
						code: 'invalid_credential',
						path: 'subAgents.modelsByDifficulty.low.credential',
						capability: { kind: 'agent' },
					},
				],
			});
		},
	);

	it('flags a node tool missing a required credential slot but accepts one with the slot configured and accessible', async () => {
		const { service, agentRepository, nodeTypes } = makeService();
		nodeTypes.getByNameAndVersion.mockReturnValue({
			description: {
				credentials: [{ name: 'linearOAuth2Api', required: true }],
				properties: [],
			},
		} as never);
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tools: [
					{
						type: 'node',
						name: 'create_issue',
						node: {
							nodeType: 'n8n-nodes-base.linear',
							nodeTypeVersion: 1,
							nodeParameters: {},
						},
					},
					{
						type: 'node',
						name: 'update_issue',
						node: {
							nodeType: 'n8n-nodes-base.linear',
							nodeTypeVersion: 1,
							nodeParameters: {},
							credentials: { linearOAuth2Api: { id: 'linear-1', name: 'Linear' } },
						},
					},
				],
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([
				{ id: 'openai-main', type: 'openAiApi' },
				{ id: 'linear-1', type: 'linearOAuth2Api' },
			]),
		);

		expect(result.status).toBe('invalid');
		expect(result.issues).toEqual([
			expect.objectContaining({
				code: 'missing_credential',
				path: 'tools.0.node.credentials.linearOAuth2Api',
				capability: { kind: 'tool', id: 'create_issue', index: 0, toolType: 'node' },
			}),
		]);
	});

	it('ignores a conditionally required node-tool credential when its display options are inactive', async () => {
		const { service, agentRepository, nodeTypes } = makeService();
		nodeTypes.getByNameAndVersion.mockReturnValue({
			description: {
				credentials: [
					{
						name: 'httpSslAuth',
						required: true,
						displayOptions: { show: { provideSslCertificates: [true] } },
					},
				],
				properties: [],
			},
		} as never);
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tools: [
					{
						type: 'node',
						name: 'make_request',
						node: {
							nodeType: 'n8n-nodes-base.httpRequest',
							nodeTypeVersion: 1,
							nodeParameters: { provideSslCertificates: false },
						},
					},
				],
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result).toEqual({ status: 'valid', issues: [] });
	});

	it('treats an n8n Connect managed node-tool credential as satisfied when the gateway covers it', async () => {
		const { service, agentRepository, nodeTypes, aiGatewayService } = makeService();
		nodeTypes.getByNameAndVersion.mockReturnValue({
			description: { credentials: [{ name: 'slackApi', required: true }], properties: [] },
		} as never);
		aiGatewayService.isAvailable.mockResolvedValue({
			available: true,
			config: {
				nodes: ['n8n-nodes-base.slack'],
				credentialTypes: ['slackApi'],
				providerConfig: {},
			},
		} as never);
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tools: [
					{
						type: 'node',
						name: 'send_message',
						node: {
							nodeType: 'n8n-nodes-base.slackTool',
							nodeTypeVersion: 1,
							nodeParameters: {},
							credentials: {
								slackApi: { id: null, name: 'n8n credits', __aiGatewayManaged: true },
							},
						},
					},
				],
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result).toEqual({ status: 'valid', issues: [] });
	});

	it('flags an n8n Connect managed node-tool credential when the config no longer covers the node', async () => {
		const { service, agentRepository, nodeTypes, aiGatewayService } = makeService();
		nodeTypes.getByNameAndVersion.mockReturnValue({
			description: { credentials: [{ name: 'slackApi', required: true }], properties: [] },
		} as never);
		aiGatewayService.isAvailable.mockResolvedValue({
			available: true,
			config: {
				nodes: ['n8n-nodes-base.notion'],
				credentialTypes: ['notionApi'],
				providerConfig: {},
			},
		} as never);
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tools: [
					{
						type: 'node',
						name: 'send_message',
						node: {
							nodeType: 'n8n-nodes-base.slackTool',
							nodeTypeVersion: 1,
							nodeParameters: {},
							credentials: {
								slackApi: { id: null, name: 'n8n credits', __aiGatewayManaged: true },
							},
						},
					},
				],
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.status).toBe('invalid');
		expect(result.issues).toContainEqual(
			expect.objectContaining({
				code: 'invalid_credential',
				path: 'tools.0.node.credentials.slackApi',
			}),
		);
	});

	it('flags an n8n Connect managed node-tool credential when the feature is disabled', async () => {
		const { service, agentRepository, nodeTypes, aiGatewayService } = makeService();
		nodeTypes.getByNameAndVersion.mockReturnValue({
			description: { credentials: [{ name: 'slackApi', required: true }], properties: [] },
		} as never);
		aiGatewayService.isAvailable.mockResolvedValue({ available: false } as never);
		aiGatewayService.isEnabled.mockReturnValue(false);
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tools: [
					{
						type: 'node',
						name: 'send_message',
						node: {
							nodeType: 'n8n-nodes-base.slackTool',
							nodeTypeVersion: 1,
							nodeParameters: {},
							credentials: {
								slackApi: { id: null, name: 'n8n credits', __aiGatewayManaged: true },
							},
						},
					},
				],
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.status).toBe('invalid');
		expect(result.issues).toContainEqual(
			expect.objectContaining({
				code: 'invalid_credential',
				path: 'tools.0.node.credentials.slackApi',
			}),
		);
	});

	it('does not flag a managed node-tool credential when the gateway is enabled but its config is unavailable', async () => {
		// Indeterminate gateway state (e.g. transient config fetch failure) must
		// not fail closed, mirroring the managed main-credential policy.
		const { service, agentRepository, nodeTypes, aiGatewayService } = makeService();
		nodeTypes.getByNameAndVersion.mockReturnValue({
			description: { credentials: [{ name: 'slackApi', required: true }], properties: [] },
		} as never);
		aiGatewayService.isAvailable.mockResolvedValue({ available: false } as never);
		aiGatewayService.isEnabled.mockReturnValue(true);
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tools: [
					{
						type: 'node',
						name: 'send_message',
						node: {
							nodeType: 'n8n-nodes-base.slackTool',
							nodeTypeVersion: 1,
							nodeParameters: {},
							credentials: {
								slackApi: { id: null, name: 'n8n credits', __aiGatewayManaged: true },
							},
						},
					},
				],
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result).toEqual({ status: 'valid', issues: [] });
	});

	it("applies the node's default authentication when the selector is absent", async () => {
		const { service, agentRepository, nodeTypes } = makeService();
		nodeTypes.getByNameAndVersion.mockReturnValue({
			description: {
				properties: [
					{
						displayName: 'Authentication',
						name: 'authentication',
						type: 'options',
						options: [{ name: 'Service Account', value: 'serviceAccount' }],
						default: 'serviceAccount',
					},
				],
				credentials: [
					{
						name: 'googleApi',
						required: true,
						displayOptions: { show: { authentication: ['serviceAccount'] } },
					},
				],
			},
		} as never);
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tools: [
					{
						type: 'node',
						name: 'read_sheet',
						node: {
							nodeType: 'n8n-nodes-base.googleSheets',
							nodeTypeVersion: 1,
							nodeParameters: {},
						},
					},
				],
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.status).toBe('invalid');
		expect(result.issues).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					code: 'missing_credential',
					path: 'tools.0.node.credentials.googleApi',
					capability: { kind: 'tool', id: 'read_sheet', index: 0, toolType: 'node' },
				}),
			]),
		);
	});

	it('validates a multi-auth node tool against its default authentication only, not every auth branch', async () => {
		const { service, agentRepository, nodeTypes } = makeService();
		nodeTypes.getByNameAndVersion.mockReturnValue({
			description: {
				properties: [
					{
						displayName: 'Authentication',
						name: 'authentication',
						type: 'options',
						options: [
							{ name: 'OAuth2 (recommended)', value: 'oAuth2' },
							{ name: 'Service Account', value: 'serviceAccount' },
						],
						default: 'oAuth2',
					},
				],
				credentials: [
					{
						name: 'googleApi',
						required: true,
						displayOptions: { show: { authentication: ['serviceAccount'] } },
					},
					{
						name: 'gmailOAuth2',
						required: true,
						displayOptions: { show: { authentication: ['oAuth2'] } },
					},
				],
			},
		} as never);
		const gmailNode = {
			nodeType: 'n8n-nodes-base.gmail',
			nodeTypeVersion: 2.2,
			nodeParameters: {},
		};
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tools: [
					{
						type: 'node',
						name: 'send_email',
						node: {
							...gmailNode,
							credentials: { gmailOAuth2: { id: 'gmail-1', name: 'Gmail' } },
						},
					},
					{
						type: 'node',
						name: 'send_email_unconfigured',
						node: gmailNode,
					},
				],
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([
				{ id: 'openai-main', type: 'openAiApi' },
				{ id: 'gmail-1', type: 'gmailOAuth2' },
			]),
		);

		expect(result.status).toBe('invalid');
		expect(result.issues).toEqual([
			expect.objectContaining({
				code: 'missing_credential',
				path: 'tools.1.node.credentials.gmailOAuth2',
				capability: { kind: 'tool', id: 'send_email_unconfigured', index: 1, toolType: 'node' },
			}),
		]);
	});

	it('flags MCP servers with missing or incompatible credential authentication', async () => {
		const { service, agentRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				mcpServers: [
					{
						name: 'github',
						url: 'https://example.com/mcp',
						transport: 'streamableHttp',
						authentication: 'bearerAuth',
					},
					{
						name: 'jira',
						url: 'https://example.com/mcp',
						transport: 'streamableHttp',
						authentication: 'bearerAuth',
						credential: 'wrong-type-cred',
					},
					{
						name: 'notion',
						url: 'https://example.com/mcp',
						transport: 'streamableHttp',
						authentication: 'notionMcpOAuth2Api',
						credential: 'generic-oauth-cred',
					},
				],
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([
				{ id: 'openai-main', type: 'openAiApi' },
				{ id: 'wrong-type-cred', type: 'httpHeaderAuth' },
				{ id: 'generic-oauth-cred', type: 'mcpOAuth2Api' },
			]),
		);

		expect(result.status).toBe('invalid');
		expect(result.issues).toEqual([
			expect.objectContaining({
				code: 'missing_credential',
				path: 'mcpServers.0.credential',
				capability: { kind: 'mcpServer', id: 'github', index: 0 },
			}),
			expect.objectContaining({
				code: 'incompatible_credential',
				path: 'mcpServers.1.credential',
				capability: { kind: 'mcpServer', id: 'jira', index: 1 },
			}),
			expect.objectContaining({
				code: 'incompatible_credential',
				path: 'mcpServers.2.credential',
				capability: { kind: 'mcpServer', id: 'notion', index: 2 },
			}),
		]);
	});

	it('accepts an MCP server whose credential type exactly matches a registry-specific OAuth2 authentication', async () => {
		const { service, agentRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				mcpServers: [
					{
						name: 'notion',
						url: 'https://example.com/mcp',
						transport: 'streamableHttp',
						authentication: 'notionMcpOAuth2Api',
						credential: 'notion-oauth-cred',
					},
				],
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([
				{ id: 'openai-main', type: 'openAiApi' },
				{ id: 'notion-oauth-cred', type: 'notionMcpOAuth2Api' },
			]),
		);

		expect(result).toEqual({ status: 'valid', issues: [] });
	});

	it('flags channels with a missing credential or a credential type the integration does not support', async () => {
		const { service, agentRepository, chatIntegrationRegistry } = makeService();
		chatIntegrationRegistry.get.mockReturnValue({
			type: 'slack',
			credentialTypes: ['slackOAuth2Api'],
			acceptedCredentialTypes: () => ['slackOAuth2Api'],
		} as never);
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent(
				runnableConfig,
				{},
				{
					integrations: [
						{ type: 'slack', credentialId: '' },
						{ type: 'slack', credentialId: 'wrong-cred' },
					],
				},
			),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([
				{ id: 'openai-main', type: 'openAiApi' },
				{ id: 'wrong-cred', type: 'httpHeaderAuth' },
			]),
		);

		expect(result.status).toBe('invalid');
		expect(result.issues).toEqual([
			expect.objectContaining({
				code: 'missing_credential',
				path: 'integrations.0.credentialId',
				capability: { kind: 'channel', id: 'slack', index: 0 },
			}),
			expect.objectContaining({
				code: 'incompatible_credential',
				path: 'integrations.1.credentialId',
				capability: { kind: 'channel', id: 'slack', index: 1 },
			}),
		]);
	});

	it('checks a webhook credential against its authentication, and skips authentication none', async () => {
		const { service, agentRepository, chatIntegrationRegistry } = makeService();
		chatIntegrationRegistry.get.mockReturnValue(new WebhookIntegration());
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent(
				runnableConfig,
				{},
				{
					integrations: [
						{ type: 'webhook', credentialId: '', settings: { authentication: 'none' } },
						{
							type: 'webhook',
							credentialId: 'jwt-cred',
							settings: { authentication: 'headerAuth' },
						},
						{ type: 'webhook', credentialId: 'jwt-cred' },
					],
				},
			),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([
				{ id: 'openai-main', type: 'openAiApi' },
				{ id: 'jwt-cred', type: 'jwtAuth' },
			]),
		);

		expect(result.issues).toEqual([
			expect.objectContaining({
				code: 'incompatible_credential',
				path: 'integrations.1.credentialId',
			}),
			expect.objectContaining({ code: 'missing_credential', path: 'integrations.2.credentialId' }),
		]);
	});

	it('accepts credential-free n8n Chat without relaxing other channel checks', async () => {
		const { service, agentRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent(runnableConfig, {}, { integrations: [{ type: 'n8n_chat', credentialId: '' }] }),
		);
		const credentials = makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]);

		await expect(
			service.validateAgentConfiguration(agentId, projectId, credentials),
		).resolves.toEqual({ status: 'valid', issues: [] });

		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent(
				runnableConfig,
				{},
				{
					integrations: [
						{ type: 'n8n_chat', credentialId: '' },
						{ type: 'slack', credentialId: '' },
					],
				},
			),
		);
		const result = await service.validateAgentConfiguration(agentId, projectId, credentials);

		expect(result.status).toBe('invalid');
		expect(result.issues).toEqual([
			expect.objectContaining({
				code: 'missing_credential',
				path: 'integrations.1.credentialId',
				capability: { kind: 'channel', id: 'slack', index: 1 },
			}),
		]);
	});

	it('flags a custom tool without a saved body', async () => {
		const { service, agentRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tools: [{ type: 'custom', id: 'missing_tool' }],
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.issues).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					code: 'missing_reference',
					path: 'tools.0.id',
					capability: { kind: 'tool', id: 'missing_tool', index: 0, toolType: 'custom' },
				}),
			]),
		);
	});

	it('flags a vector store whose derived tool name collides with a configured tool', async () => {
		const { service, agentRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tools: [{ type: 'workflow', workflow: 'wf-1', name: 'search_product-docs' }],
				vectorStores: [
					{
						provider: 'qdrant',
						name: 'product-docs',
						credential: 'qdrant-cred',
						useWhen: 'Search product docs',
						embedding: {
							model: 'openai/text-embedding-3-small',
							credential: 'embed-cred',
						},
						collectionName: 'product-docs',
					},
				],
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.status).toBe('invalid');
		expect(result.issues).toEqual(
			expect.arrayContaining([
				{
					code: 'invalid_value',
					path: 'vectorStores.0.name',
					capability: { kind: 'vectorStore', id: 'product-docs', index: 0 },
				},
			]),
		);
	});

	it.each(['publish', 'runtime'] as const)(
		'flags a tool guardrail ref that points at no configured tool (%s scope)',
		async (scope) => {
			setToolGuardrailsEnabled(true);
			const { service, agentRepository } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({
					...runnableConfig,
					config: {
						guardrails: {
							tools: [
								{
									kind: 'keywords',
									id: 'guard_1',
									stage: 'before',
									keywords: ['secret'],
									tools: [{ type: 'workflow', workflowId: 'wf-missing' }],
								},
							],
						},
					},
				}),
			);

			const result = await service.validateAgentConfiguration(
				agentId,
				projectId,
				makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
				scope,
			);

			expect(result.status).toBe('invalid');
			expect(result.issues).toEqual(
				expect.arrayContaining([
					{
						code: 'invalid_value',
						path: 'config.guardrails.tools.0.tools.0',
						capability: { kind: 'guardrail', id: 'guard_1' },
					},
				]),
			);
		},
	);

	it('reports no guardrail issue when every guardrail ref resolves', async () => {
		setToolGuardrailsEnabled(true);
		const { service, agentRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tools: [{ type: 'workflow', workflow: 'My Workflow', workflowId: 'wf-1' }],
				config: {
					guardrails: {
						tools: [
							{
								kind: 'nsfw',
								id: 'guard_1',
								stage: 'after',
								tools: [{ type: 'workflow', workflowId: 'wf-1' }],
							},
						],
					},
				},
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.issues.filter((i) => i.path.startsWith('config.guardrails.tools'))).toEqual([]);
	});

	it.each(['publish', 'runtime'] as const)(
		'flags a workflow guardrail whose check workflow is missing (%s scope)',
		async (scope) => {
			setToolGuardrailsEnabled(true);
			const { service, agentRepository } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({
					...runnableConfig,
					config: {
						guardrails: {
							tools: [{ kind: 'workflow', id: 'guard_1', workflowId: 'wf-missing' }],
						},
					},
				}),
			);

			const result = await service.validateAgentConfiguration(
				agentId,
				projectId,
				makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
				scope,
			);

			expect(result.status).toBe('invalid');
			expect(result.issues).toEqual(
				expect.arrayContaining([
					{
						code: 'missing_reference',
						path: 'config.guardrails.tools.0.workflowId',
						capability: { kind: 'guardrail', id: 'guard_1' },
					},
				]),
			);
		},
	);

	it('flags an incompatible check workflow at every scope and an unpublished one at publish scope only', async () => {
		setToolGuardrailsEnabled(true);
		const { service, agentRepository, workflowRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				config: {
					guardrails: {
						tools: [
							{ kind: 'workflow', id: 'guard_broken', workflowId: 'wf-broken' },
							{ kind: 'workflow', id: 'guard_draft', workflowId: 'wf-draft' },
						],
					},
				},
			}),
		);
		workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
			{
				id: 'wf-broken',
				name: 'Broken Check',
				activeVersionId: 'v1',
				nodes: [{ ...executeWorkflowTriggerNode, type: 'n8n-nodes-base.manualTrigger' }],
			},
			{
				id: 'wf-draft',
				name: 'Draft Check',
				activeVersionId: null,
				nodes: [executeWorkflowTriggerNode],
			},
		] as never);
		const credentials = makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]);

		const publishResult = await service.validateAgentConfiguration(
			agentId,
			projectId,
			credentials,
			'publish',
		);
		expect(publishResult.issues).toEqual(
			expect.arrayContaining([
				{
					code: 'incompatible_reference',
					path: 'config.guardrails.tools.0.workflowId',
					capability: { kind: 'guardrail', id: 'guard_broken' },
					reason: 'no_supported_trigger',
				},
				{
					code: 'incompatible_reference',
					path: 'config.guardrails.tools.1.workflowId',
					capability: { kind: 'guardrail', id: 'guard_draft' },
					reason: 'not_published',
				},
			]),
		);

		const runtimeResult = await service.validateAgentConfiguration(
			agentId,
			projectId,
			credentials,
			'runtime',
		);
		expect(runtimeResult.issues).toEqual(
			expect.arrayContaining([
				{
					code: 'incompatible_reference',
					path: 'config.guardrails.tools.0.workflowId',
					capability: { kind: 'guardrail', id: 'guard_broken' },
					reason: 'no_supported_trigger',
				},
			]),
		);
		expect(
			runtimeResult.issues.filter(
				(issue) => issue.capability.kind === 'guardrail' && issue.capability.id === 'guard_draft',
			),
		).toEqual([]);
	});

	it('accepts a model workflow guardrail whose check workflow exists', async () => {
		setToolGuardrailsEnabled(true);
		const { service, agentRepository, workflowRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				config: {
					guardrails: {
						main: [{ kind: 'workflow', id: 'guard_model', workflowId: 'wf-decision' }],
					},
				},
			}),
		);
		workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
			{
				id: 'wf-decision',
				name: 'Decision Check',
				activeVersionId: 'v1',
				nodes: [
					{
						id: 'dt1',
						name: 'Request from agent',
						type: 'n8n-nodes-base.agentDecisionTrigger',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
			},
		] as never);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
			'runtime',
		);

		expect(
			result.issues.filter((issue) => issue.path === 'config.guardrails.main.0.workflowId'),
		).toEqual([]);
	});

	it('flags a model workflow guardrail whose check workflow is missing', async () => {
		setToolGuardrailsEnabled(true);
		const { service, agentRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				config: {
					guardrails: {
						main: [{ kind: 'workflow', id: 'guard_model', workflowId: 'wf-missing' }],
					},
				},
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
			'runtime',
		);

		expect(result.issues).toEqual(
			expect.arrayContaining([
				{
					code: 'missing_reference',
					path: 'config.guardrails.main.0.workflowId',
					capability: { kind: 'guardrail', id: 'guard_model' },
				},
			]),
		);
	});

	it('accepts a decision-trigger workflow as a check at every scope', async () => {
		setToolGuardrailsEnabled(true);
		const { service, agentRepository, workflowRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				config: {
					guardrails: {
						tools: [{ kind: 'workflow', id: 'guard_decision', workflowId: 'wf-decision' }],
					},
				},
			}),
		);
		workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
			{
				id: 'wf-decision',
				name: 'Decision Check',
				activeVersionId: 'v1',
				nodes: [
					{
						id: 'dt1',
						name: 'Request from agent',
						type: 'n8n-nodes-base.agentDecisionTrigger',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
			},
		] as never);
		const credentials = makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]);

		for (const scope of ['publish', 'runtime'] as const) {
			const result = await service.validateAgentConfiguration(
				agentId,
				projectId,
				credentials,
				scope,
			);
			expect(
				result.issues.filter((issue) => issue.path === 'config.guardrails.tools.0.workflowId'),
				`scope ${scope}`,
			).toEqual([]);
		}
	});

	it('does not treat a workflow tool name as a guardrail workflow id', async () => {
		setToolGuardrailsEnabled(true);
		const { service, agentRepository, workflowRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tools: [{ type: 'workflow', workflow: 'wf-check' }],
				config: {
					guardrails: {
						tools: [{ kind: 'workflow', id: 'guard_1', workflowId: 'wf-check' }],
					},
				},
			}),
		);
		workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
			{
				id: 'wf-real',
				name: 'wf-check',
				activeVersionId: 'v1',
				nodes: [executeWorkflowTriggerNode],
			},
		] as never);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
			'runtime',
		);

		expect(result.issues).toEqual(
			expect.arrayContaining([
				{
					code: 'missing_reference',
					path: 'config.guardrails.tools.0.workflowId',
					capability: { kind: 'guardrail', id: 'guard_1' },
				},
			]),
		);
	});

	it('reports no guardrail issues while the approvals module is off', async () => {
		setToolGuardrailsEnabled(false);
		const { service, agentRepository } = makeService();
		// Stale guardrails stay inert at run time and must not block the agent.
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				config: {
					guardrails: {
						tools: [
							{
								kind: 'keywords',
								id: 'guard_1',
								stage: 'before',
								keywords: ['secret'],
								tools: [{ type: 'workflow', workflowId: 'wf-missing' }],
							},
							{ kind: 'workflow', id: 'guard_2', workflowId: 'wf-also-missing' },
						],
					},
				},
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.issues.filter((issue) => issue.capability.kind === 'guardrail')).toEqual([]);
	});

	describe('guardrail review destination', () => {
		const approvalGuardrail = {
			kind: 'keywords',
			id: 'guard_review',
			stage: 'before',
			keywords: ['secret'],
			response: 'approval',
			approvalConfigurationId: 'review',
		} as const;
		const reviewPath = 'config.guardrails.tools.0.approvalConfigurationId';
		const capability = { kind: 'guardrail', id: 'guard_review' } as const;

		type ReviewState = 'missing' | 'archived' | 'unpublished' | 'wrong-trigger' | 'valid';

		async function validateReview({
			guardrail = approvalGuardrail,
			hitlConfigurations = [
				{ id: 'review', name: 'Review', method: 'workflow', workflowId: 'decision' },
			],
			state = 'valid',
			scope = 'publish',
			target = 'tools',
		}: {
			guardrail?: Record<string, unknown>;
			hitlConfigurations?: unknown[];
			state?: ReviewState;
			scope?: 'publish' | 'runtime';
			target?: 'tools' | 'main';
		} = {}) {
			setToolGuardrailsEnabled(true);
			const { service, agentRepository, workflowRepository } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({
					...runnableConfig,
					hitlConfigurations,
					config: { guardrails: { [target]: [guardrail] } },
				} as unknown as AgentJsonConfig),
			);
			workflowRepository.findOneByAgentToolReference.mockResolvedValue(
				state === 'missing'
					? null
					: mockDeep<WorkflowEntity>({
							id: 'decision',
							isArchived: state === 'archived',
							activeVersionId: state === 'unpublished' ? null : 'version',
							nodes: [
								{
									disabled: false,
									type:
										state === 'wrong-trigger'
											? 'n8n-nodes-base.manualTrigger'
											: 'n8n-nodes-base.agentDecisionTrigger',
								},
							],
							activeVersion: {
								nodes: [
									{
										disabled: false,
										type:
											state === 'wrong-trigger'
												? 'n8n-nodes-base.manualTrigger'
												: 'n8n-nodes-base.agentDecisionTrigger',
									},
								],
							},
						}),
			);
			const result = await service.validateAgentConfiguration(
				agentId,
				projectId,
				makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
				scope,
			);
			return result.issues.filter(
				(issue) => issue.path === `config.guardrails.${target}.0.approvalConfigurationId`,
			);
		}

		it.each([
			['missing', { code: 'missing_reference' }],
			['archived', { code: 'missing_reference' }],
			['unpublished', { code: 'incompatible_reference', reason: 'review_not_published' }],
			['wrong-trigger', { code: 'incompatible_reference', reason: 'review_no_decision_trigger' }],
			['valid', undefined],
		] as const)('checks the review workflow before publication: %s', async (state, expected) => {
			const issues = await validateReview({ state });

			expect(issues).toEqual(expected ? [{ ...expected, path: reviewPath, capability }] : []);
		});

		it('does not require a published review workflow at runtime scope', async () => {
			await expect(validateReview({ state: 'unpublished', scope: 'runtime' })).resolves.toEqual([]);
		});

		it('reports a guardrail without a review configuration', async () => {
			const { approvalConfigurationId: _unused, ...withoutConfiguration } = approvalGuardrail;

			await expect(validateReview({ guardrail: withoutConfiguration })).resolves.toEqual([
				{ code: 'missing_reference', path: reviewPath, capability },
			]);
		});

		it('reports a review configuration that no longer exists', async () => {
			await expect(validateReview({ hitlConfigurations: [] })).resolves.toEqual([
				{ code: 'missing_reference', path: reviewPath, capability },
			]);
		});

		it('reports a channel destination as unsupported for guardrail reviews', async () => {
			const issues = await validateReview({
				hitlConfigurations: [
					{
						id: 'review',
						name: 'Review',
						method: 'channel',
						channel: 'slack',
						credentialId: 'slack-cred',
						recipient: { kind: 'channel', id: 'C123' },
					},
				],
			});

			expect(issues).toEqual([
				{
					code: 'incompatible_reference',
					path: reviewPath,
					capability,
					reason: 'review_channel_unsupported',
				},
			]);
		});

		it('reports a model guardrail whose review configuration no longer exists', async () => {
			await expect(validateReview({ hitlConfigurations: [], target: 'main' })).resolves.toEqual([
				{
					code: 'missing_reference',
					path: 'config.guardrails.main.0.approvalConfigurationId',
					capability,
				},
			]);
		});

		it('reports a channel destination as unsupported for a model guardrail review', async () => {
			const issues = await validateReview({
				target: 'main',
				hitlConfigurations: [
					{
						id: 'review',
						name: 'Review',
						method: 'channel',
						channel: 'slack',
						credentialId: 'slack-cred',
						recipient: { kind: 'channel', id: 'C123' },
					},
				],
			});

			expect(issues).toEqual([
				{
					code: 'incompatible_reference',
					path: 'config.guardrails.main.0.approvalConfigurationId',
					capability,
					reason: 'review_channel_unsupported',
				},
			]);
		});

		it('accepts a model guardrail that sends to a workflow review', async () => {
			await expect(validateReview({ target: 'main' })).resolves.toEqual([]);
		});

		it.each(['block', undefined] as const)(
			'skips a guardrail whose response is not a review request: %s',
			async (response) => {
				await expect(
					validateReview({
						guardrail: { ...approvalGuardrail, response, approvalConfigurationId: undefined },
						state: 'missing',
					}),
				).resolves.toEqual([]);
			},
		);
	});

	describe('budget alert review destination', () => {
		const budgetPath = 'config.guardrails.budget.alertConfigurationId';
		const capability = { kind: 'guardrail', id: 'budget' } as const;

		type ReviewState = 'missing' | 'archived' | 'unpublished' | 'wrong-trigger' | 'valid';

		async function validateBudgetAlert({
			alertConfigurationId = 'review',
			hitlConfigurations = [
				{ id: 'review', name: 'Review', method: 'workflow', workflowId: 'decision' },
			],
			state = 'valid',
			scope = 'publish',
			enabled = true,
		}: {
			alertConfigurationId?: string | null;
			hitlConfigurations?: unknown[];
			state?: ReviewState;
			scope?: 'publish' | 'runtime';
			enabled?: boolean;
		} = {}) {
			setToolGuardrailsEnabled(true);
			const { service, agentRepository, workflowRepository } = makeService();
			const budget = {
				enabled,
				monthlyBudgetUsd: 20,
				alertThresholdPercent: 80,
				...(alertConfigurationId ? { alertConfigurationId } : {}),
			};
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({
					...runnableConfig,
					hitlConfigurations,
					config: { guardrails: { budget } },
				} as unknown as AgentJsonConfig),
			);
			workflowRepository.findOneByAgentToolReference.mockResolvedValue(
				state === 'missing'
					? null
					: mockDeep<WorkflowEntity>({
							id: 'decision',
							isArchived: state === 'archived',
							activeVersionId: state === 'unpublished' ? null : 'version',
							nodes: [
								{
									disabled: false,
									type:
										state === 'wrong-trigger'
											? 'n8n-nodes-base.manualTrigger'
											: 'n8n-nodes-base.agentDecisionTrigger',
								},
							],
							activeVersion: {
								nodes: [
									{
										disabled: false,
										type:
											state === 'wrong-trigger'
												? 'n8n-nodes-base.manualTrigger'
												: 'n8n-nodes-base.agentDecisionTrigger',
									},
								],
							},
						}),
			);
			const result = await service.validateAgentConfiguration(
				agentId,
				projectId,
				makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
				scope,
			);
			return result.issues.filter((issue) => issue.path === budgetPath);
		}

		it.each([
			['missing', { code: 'missing_reference' }],
			['archived', { code: 'missing_reference' }],
			['unpublished', { code: 'incompatible_reference', reason: 'review_not_published' }],
			['wrong-trigger', { code: 'incompatible_reference', reason: 'review_no_decision_trigger' }],
			['valid', undefined],
		] as const)(
			'checks the budget alert review workflow before publication: %s',
			async (state, expected) => {
				const issues = await validateBudgetAlert({ state });

				expect(issues).toEqual(expected ? [{ ...expected, path: budgetPath, capability }] : []);
			},
		);

		it('does not require a published review workflow at runtime scope', async () => {
			await expect(
				validateBudgetAlert({ state: 'unpublished', scope: 'runtime' }),
			).resolves.toEqual([]);
		});

		it('reports a review configuration that no longer exists', async () => {
			await expect(validateBudgetAlert({ hitlConfigurations: [] })).resolves.toEqual([
				{ code: 'missing_reference', path: budgetPath, capability },
			]);
		});

		it('reports a channel destination as unsupported', async () => {
			const issues = await validateBudgetAlert({
				hitlConfigurations: [
					{
						id: 'review',
						name: 'Review',
						method: 'channel',
						channel: 'slack',
						credentialId: 'slack-cred',
						recipient: { kind: 'channel', id: 'C123' },
					},
				],
			});

			expect(issues).toEqual([
				{
					code: 'incompatible_reference',
					path: budgetPath,
					capability,
					reason: 'review_channel_unsupported',
				},
			]);
		});

		it('skips the check when no alert review is configured', async () => {
			await expect(
				validateBudgetAlert({ alertConfigurationId: null, state: 'missing' }),
			).resolves.toEqual([]);
		});

		it('skips the check when the budget is disabled', async () => {
			await expect(validateBudgetAlert({ enabled: false, state: 'missing' })).resolves.toEqual([]);
		});

		it('skips the check when the alert threshold is off but a stale review ref remains', async () => {
			setToolGuardrailsEnabled(true);
			const { service, agentRepository } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({
					...runnableConfig,
					config: {
						guardrails: {
							budget: { enabled: true, monthlyBudgetUsd: 20, alertConfigurationId: 'review' },
						},
					},
				} as unknown as AgentJsonConfig),
			);
			const result = await service.validateAgentConfiguration(
				agentId,
				projectId,
				makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
			);
			expect(result.issues.filter((issue) => issue.path === budgetPath)).toEqual([]);
		});
	});

	it('flags an enabled task with an invalid schedule while keeping its body available, but ignores the same invalid body on a disabled task', async () => {
		const { service, agentRepository, agentTaskRepository } = makeService();
		agentTaskRepository.findByAgentId.mockResolvedValue([
			{
				id: 'broken_schedule',
				name: 'Broken schedule',
				objective: 'Demonstrate task validation',
				cronExpression: 'not a cron',
			},
		] as never);
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tasks: [
					{ type: 'task', id: 'broken_schedule', enabled: true },
					{ type: 'task', id: 'broken_schedule', enabled: false },
				],
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.issues).toEqual([
			expect.objectContaining({
				code: 'invalid_value',
				path: 'tasks.0',
				capability: { kind: 'task', id: 'broken_schedule', index: 0 },
			}),
		]);
	});

	it('treats a credential-listing failure as invalid rather than silently valid', async () => {
		const { service, agentRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent(runnableConfig));
		const failingCredentialProvider = {
			list: vi.fn().mockRejectedValue(new Error('credentials unavailable')),
		} as unknown as CredentialProvider;

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			failingCredentialProvider,
		);

		expect(result.status).toBe('invalid');
		expect(result.issues).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ code: 'invalid_credential', path: 'credential' }),
			]),
		);
	});

	it('blocks an HTTP Request URL using $fromAI for publishing but not runtime validation', async () => {
		const { service, agentRepository, nodeTypes } = makeService();
		nodeTypes.getByNameAndVersion.mockReturnValue({
			description: { properties: [] },
		} as never);
		const config: AgentJsonConfig = {
			...runnableConfig,
			tools: [
				{
					type: 'node',
					name: 'Fetch page',
					node: {
						nodeType: 'n8n-nodes-base.httpRequestTool',
						nodeTypeVersion: 4.5,
						nodeParameters: { url: "={{ $fromAI('url') }}" },
					},
				},
			],
		};
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent(config));
		const credentials = makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]);

		const publishResult = await service.validateAgentConfiguration(
			agentId,
			projectId,
			credentials,
			'publish',
		);
		const runtimeResult = await service.validateAgentIsRunnable(agentId, projectId, credentials);
		const historyResult = await service.validateAgentHistoryConfiguration(
			agentId,
			projectId,
			{
				versionId: 'version-1',
				schema: config,
				skills: null,
				tools: null,
			} as never,
			[],
			credentials,
		);

		const expectedResult = {
			status: 'invalid',
			issues: [
				{
					code: 'invalid_value',
					path: 'tools.0.node.nodeParameters.url',
					capability: { kind: 'tool', id: 'Fetch page', index: 0, toolType: 'node' },
				},
			],
		} as const;
		expect(publishResult).toEqual(expectedResult);
		expect(historyResult).toEqual(expectedResult);
		expect(runtimeResult).toEqual({ missing: [] });
	});

	it('runtime validation ignores channel and task issues but still reports execution-relevant tool and sub-agent issues', async () => {
		const { service, agentRepository, agentTaskRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent(
				{
					...runnableConfig,
					tasks: [
						{ type: 'task', id: 'missing_enabled', enabled: true },
						{ type: 'task', id: 'broken_schedule', enabled: true },
					],
					subAgents: { agents: [{ agentId: 'ghost' }] },
					tools: [{ type: 'custom', id: 'missing_tool' }],
					mcpServers: [
						{ name: 'docs', url: '', transport: 'streamableHttp', authentication: 'none' },
					],
				},
				{},
				{ integrations: [{ type: 'slack', credentialId: '' }] },
			),
		);
		agentTaskRepository.findByAgentId.mockResolvedValue([
			{
				id: 'broken_schedule',
				name: 'Broken schedule',
				objective: 'Demonstrate task validation',
				cronExpression: 'not a cron',
			},
		] as never);
		agentRepository.findByIdsAndProjectId.mockResolvedValue([]);

		const publishResult = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
			'publish',
		);
		agentTaskRepository.findByAgentId.mockClear();
		const runtimeResult = await service.validateAgentIsRunnable(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(agentTaskRepository.findByAgentId).not.toHaveBeenCalled();
		expect(publishResult.status).toBe('invalid');
		expect(publishResult.issues).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ path: 'integrations.0.credentialId' }),
				expect.objectContaining({ path: 'tasks.0.id' }),
				expect.objectContaining({ path: 'tasks.1' }),
			]),
		);

		expect(runtimeResult.missing).toEqual(
			expect.arrayContaining(['subAgents.agents.0.agentId', 'tools.0.id', 'mcpServers.0.url']),
		);
		expect(runtimeResult.missing).not.toEqual(
			expect.arrayContaining(['integrations.0.credentialId', 'tasks.0.id', 'tasks.1']),
		);
	});

	it('flags missing and self sub-agent references plus invalid workflow-tool references', async () => {
		const { service, agentRepository, workflowRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				subAgents: {
					agents: [
						{ agentId: 'sub-1' },
						{ agentId: 'sub-1' },
						{ agentId: 'sub-2' },
						{ agentId },
						{ agentId: 'sub-3' },
					],
				},
				tools: [
					{ type: 'workflow', workflowId: 'wf-a', workflow: 'Old Workflow A' },
					{ type: 'workflow', workflowId: 'wf-a', workflow: 'Old Workflow A' },
					{ type: 'workflow', workflow: 'Workflow B' },
					{ type: 'workflow', workflow: 'Workflow C' },
					{ type: 'workflow', workflowId: 'wf-missing', workflow: 'Workflow A' },
					{ type: 'workflow', workflowId: 'wf-form', workflow: 'Workflow With Form' },
				],
			}),
		);
		agentRepository.findByIdsAndProjectId.mockResolvedValue([
			{ id: 'sub-1', activeVersionId: 'version-1' },
			{ id: 'sub-3', activeVersionId: null },
		] as never);
		workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
			{
				id: 'wf-a',
				name: 'Workflow A',
				activeVersionId: 'version-a',
				nodes: [executeWorkflowTriggerNode],
			},
			{ id: 'wf-c', name: 'Workflow C', nodes: [] },
			{
				id: 'wf-form',
				name: 'Workflow With Form',
				nodes: [
					executeWorkflowTriggerNode,
					{
						id: 'form-1',
						name: 'Form',
						type: 'n8n-nodes-base.form',
						typeVersion: 1,
						position: [200, 0],
						parameters: {},
					},
				],
				// Form is reachable from the trigger, so it actually runs and is flagged.
				connections: {
					[executeWorkflowTriggerNode.name]: {
						main: [[{ node: 'Form', type: 'main', index: 0 }]],
					},
				},
			},
		] as never);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.issues).toEqual([
			{
				code: 'missing_reference',
				path: 'subAgents.agents.2.agentId',
				capability: { kind: 'subAgent', id: 'sub-2', index: 2 },
			},
			{
				code: 'incompatible_reference',
				path: 'subAgents.agents.3.agentId',
				capability: { kind: 'subAgent', id: agentId, index: 3 },
			},
			{
				code: 'missing_reference',
				path: 'tools.2.workflow',
				capability: { kind: 'tool', id: 'Workflow B', index: 2, toolType: 'workflow' },
			},
			{
				code: 'incompatible_reference',
				path: 'tools.3.workflow',
				capability: { kind: 'tool', id: 'Workflow C', index: 3, toolType: 'workflow' },
				reason: 'no_supported_trigger',
			},
			{
				code: 'missing_reference',
				path: 'tools.4.workflowId',
				capability: { kind: 'tool', id: 'Workflow A', index: 4, toolType: 'workflow' },
			},
			{
				code: 'incompatible_reference',
				path: 'tools.5.workflowId',
				capability: { kind: 'tool', id: 'Workflow With Form', index: 5, toolType: 'workflow' },
				reason: 'incompatible_nodes',
			},
		]);
	});

	it('flags an unpublished workflow tool for publishing but not for runtime', async () => {
		const { service, agentRepository, workflowRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tools: [{ type: 'workflow', workflowId: 'wf-draft', workflow: 'Draft Workflow' }],
			}),
		);
		workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
			{
				id: 'wf-draft',
				name: 'Draft Workflow',
				activeVersionId: null,
				nodes: [executeWorkflowTriggerNode],
			},
		] as never);
		const credentials = makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]);

		const publishResult = await service.validateAgentConfiguration(
			agentId,
			projectId,
			credentials,
			'publish',
		);
		const runtimeResult = await service.validateAgentIsRunnable(agentId, projectId, credentials);

		expect(publishResult).toEqual({
			status: 'invalid',
			issues: [
				{
					code: 'incompatible_reference',
					path: 'tools.0.workflowId',
					capability: { kind: 'tool', id: 'Draft Workflow', index: 0, toolType: 'workflow' },
					reason: 'not_published',
				},
			],
		});
		expect(runtimeResult).toEqual({ missing: [] });
	});

	it('resolves a workflow tool in another project with caller policy "any"', async () => {
		const { service, agentRepository, workflowRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tools: [{ type: 'workflow', workflowId: 'wf-foreign', workflow: 'Foreign Tool' }],
			}),
		);
		workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
			{
				id: 'wf-foreign',
				name: 'Foreign Tool',
				activeVersionId: 'version-1',
				nodes: [executeWorkflowTriggerNode],
			},
		] as never);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
			'publish',
		);

		// Direct workflow tools resolve with the cross-project union.
		expect(workflowRepository.findManyByAgentToolReferences).toHaveBeenCalledWith(
			projectId,
			['wf-foreign'],
			[],
			true,
		);
		expect(result.issues).toEqual([]);
	});

	it('flags an unpublished workflow tool in another project with caller policy "any" as not published', async () => {
		const { service, agentRepository, workflowRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tools: [{ type: 'workflow', workflowId: 'wf-foreign', workflow: 'Foreign Tool' }],
			}),
		);
		workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
			{
				id: 'wf-foreign',
				name: 'Foreign Tool',
				activeVersionId: null,
				nodes: [executeWorkflowTriggerNode],
			},
		] as never);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
			'publish',
		);

		// not_published, not missing_reference: the workflow resolved cross-project.
		expect(result.issues).toEqual([
			{
				code: 'incompatible_reference',
				path: 'tools.0.workflowId',
				capability: { kind: 'tool', id: 'Foreign Tool', index: 0, toolType: 'workflow' },
				reason: 'not_published',
			},
		]);
	});

	describe('workflows that skills mention', () => {
		function mentionSetup({ flag = true, tools = [] as AgentJsonConfig['tools'] } = {}) {
			const setup = makeService();
			setup.workflowsInSkillsFlagGate.isEnabled.mockResolvedValue(flag);
			setup.skillRefs.bodies.lucky = {
				name: 'Lucky code',
				description: 'Returns a code',
				instructions: 'Call [Get code](n8n://workflow/wf-mentioned).',
			};
			setup.agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({ ...runnableConfig, tools, skills: [{ type: 'skill', id: 'lucky' }] }),
			);
			return setup;
		}

		const draftWorkflow = {
			id: 'wf-mentioned',
			name: 'Get code',
			activeVersionId: null,
			nodes: [executeWorkflowTriggerNode],
		};
		const credentials = makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]);

		it('blocks publish when a mentioned workflow is not published, but not a run', async () => {
			const { service, workflowRepository } = mentionSetup();
			workflowRepository.findManyByAgentToolReferences.mockResolvedValue([draftWorkflow] as never);

			const publishResult = await service.validateAgentConfiguration(
				agentId,
				projectId,
				credentials,
				'publish',
			);
			const runtimeResult = await service.validateAgentIsRunnable(agentId, projectId, credentials);

			expect(publishResult).toEqual({
				status: 'invalid',
				issues: [
					{
						code: 'incompatible_reference',
						path: 'skills.lucky.workflows.wf-mentioned',
						capability: { kind: 'tool', id: 'Get code', toolType: 'workflow' },
						reason: 'not_published',
					},
				],
			});
			expect(runtimeResult).toEqual({ missing: [] });
		});

		it('names a mentioned workflow in the project of the agent by its current name', async () => {
			const { service, workflowRepository } = mentionSetup();
			workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
				{ ...draftWorkflow, name: 'Get code renamed' },
			] as never);

			const result = await validateMentionPublish(service, user);

			expect(result.issues).toEqual([
				{
					code: 'incompatible_reference',
					path: 'skills.lucky.workflows.wf-mentioned',
					capability: { kind: 'tool', id: 'Get code renamed', toolType: 'workflow' },
					reason: 'not_published',
				},
			]);
		});

		it('blocks publish when a mentioned workflow is not found, but not a run', async () => {
			const { service, workflowRepository } = mentionSetup();
			workflowRepository.findByIds.mockResolvedValue([]);

			const publishResult = await service.validateAgentConfiguration(
				agentId,
				projectId,
				credentials,
				'publish',
			);
			const runtimeResult = await service.validateAgentIsRunnable(agentId, projectId, credentials);

			expect(publishResult.issues).toEqual([
				{
					code: 'missing_reference',
					path: 'skills.lucky.workflows.wf-mentioned',
					capability: { kind: 'tool', id: 'Get code', toolType: 'workflow' },
				},
			]);
			expect(runtimeResult).toEqual({ missing: [] });
		});

		const user = mock<User>();

		async function validateMentionPublish(service: AgentValidationService, publishingUser?: User) {
			return await service.validateLoadedAgentConfiguration(
				makeAgent({ ...runnableConfig, skills: [{ type: 'skill', id: 'lucky' }] }),
				projectId,
				credentials,
				'publish',
				undefined,
				publishingUser,
			);
		}

		it('reports a mentioned workflow outside the project of the agent when the user can read it', async () => {
			const { service, workflowRepository, workflowFinderService } = mentionSetup();
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['wf-mentioned']),
			);
			workflowRepository.findByIds.mockResolvedValue([
				{ id: 'wf-mentioned', isArchived: false },
			] as never);

			const result = await validateMentionPublish(service, user);

			expect(workflowFinderService.findWorkflowIdsWithScopeForUser).toHaveBeenCalledWith(
				['wf-mentioned'],
				user,
				['workflow:read'],
			);
			expect(workflowRepository.findByIds).toHaveBeenCalledWith(['wf-mentioned'], {
				fields: ['isArchived'],
			});
			expect(result.issues).toEqual([
				{
					code: 'incompatible_reference',
					path: 'skills.lucky.workflows.wf-mentioned',
					capability: { kind: 'tool', id: 'Get code', toolType: 'workflow' },
					reason: 'not_in_project',
				},
			]);
		});

		it('resolves mentioned workflows without the cross-project union', async () => {
			const { service, workflowRepository } = mentionSetup();
			workflowRepository.findManyByAgentToolReferences.mockResolvedValue([draftWorkflow] as never);

			await validateMentionPublish(service, user);

			// Skill workflow tools stay project-scoped: no cross-project flag.
			expect(workflowRepository.findManyByAgentToolReferences).toHaveBeenCalledWith(
				projectId,
				['wf-mentioned'],
				[],
				false,
			);
			expect(workflowRepository.findManyByAgentToolReferences).not.toHaveBeenCalledWith(
				projectId,
				['wf-mentioned'],
				[],
				true,
			);
		});

		it('reports a mentioned workflow outside the project of the agent as not found when the user cannot read it', async () => {
			const { service, workflowRepository, workflowFinderService } = mentionSetup();
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set());

			const result = await validateMentionPublish(service, user);

			expect(workflowRepository.findByIds).not.toHaveBeenCalled();
			expect(result.issues).toEqual([
				{
					code: 'missing_reference',
					path: 'skills.lucky.workflows.wf-mentioned',
					capability: { kind: 'tool', id: 'Get code', toolType: 'workflow' },
				},
			]);
		});

		it('reports a mentioned workflow outside the project of the agent as not found without a user', async () => {
			const { service, workflowRepository, workflowFinderService } = mentionSetup();

			const result = await validateMentionPublish(service);

			expect(workflowFinderService.findWorkflowIdsWithScopeForUser).not.toHaveBeenCalled();
			expect(workflowRepository.findByIds).not.toHaveBeenCalled();
			expect(result.issues).toEqual([
				{
					code: 'missing_reference',
					path: 'skills.lucky.workflows.wf-mentioned',
					capability: { kind: 'tool', id: 'Get code', toolType: 'workflow' },
				},
			]);
		});

		it('reports an archived mentioned workflow in the project of the agent as not found', async () => {
			const { service, workflowRepository, workflowFinderService } = mentionSetup();
			workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
				{ ...draftWorkflow, isArchived: true },
			] as never);

			const result = await validateMentionPublish(service, user);

			expect(workflowFinderService.findWorkflowIdsWithScopeForUser).not.toHaveBeenCalled();
			expect(result.issues).toEqual([
				{
					code: 'missing_reference',
					path: 'skills.lucky.workflows.wf-mentioned',
					capability: { kind: 'tool', id: 'Get code', toolType: 'workflow' },
				},
			]);
		});

		it('reports an archived mentioned workflow outside the project of the agent as not found', async () => {
			const { service, workflowRepository, workflowFinderService } = mentionSetup();
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['wf-mentioned']),
			);
			workflowRepository.findByIds.mockResolvedValue([
				{ id: 'wf-mentioned', isArchived: true },
			] as never);

			const result = await validateMentionPublish(service, user);

			expect(result.issues).toEqual([
				{
					code: 'missing_reference',
					path: 'skills.lucky.workflows.wf-mentioned',
					capability: { kind: 'tool', id: 'Get code', toolType: 'workflow' },
				},
			]);
		});

		it.each([
			{ state: 'published', activeVersionId: 'version-1' },
			{ state: 'unpublished', activeVersionId: null },
		])(
			'reports a $state mentioned workflow without a supported trigger only as that',
			async ({ activeVersionId }) => {
				const { service, workflowRepository } = mentionSetup();
				workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
					{ ...draftWorkflow, activeVersionId, nodes: [] },
				] as never);

				const result = await service.validateAgentConfiguration(
					agentId,
					projectId,
					credentials,
					'publish',
				);

				expect(result.issues).toEqual([
					{
						code: 'incompatible_reference',
						path: 'skills.lucky.workflows.wf-mentioned',
						capability: { kind: 'tool', id: 'Get code', toolType: 'workflow' },
						reason: 'no_supported_trigger',
					},
				]);
			},
		);

		it('reports a workflow that a legacy direct tool attaches by name only on that tool', async () => {
			const { service, workflowRepository } = mentionSetup({
				tools: [{ type: 'workflow', workflow: 'Get code' }],
			});
			workflowRepository.findManyByAgentToolReferences.mockResolvedValue([draftWorkflow] as never);

			const result = await service.validateAgentConfiguration(agentId, projectId, credentials);

			expect(result.issues.map((item) => item.path)).toEqual(['tools.0.workflow']);
		});

		it('reports no issue for a workflow that a disabled legacy direct tool attaches', async () => {
			const { service, workflowRepository } = mentionSetup({
				tools: [{ type: 'workflow', workflow: 'Get code', enabled: false }],
			});
			workflowRepository.findManyByAgentToolReferences.mockResolvedValue([draftWorkflow] as never);

			const result = await service.validateAgentConfiguration(agentId, projectId, credentials);

			expect(result.issues).toEqual([]);
		});

		it('reports a workflow that is also attached directly only on the direct tool', async () => {
			const { service, workflowRepository } = mentionSetup({
				tools: [{ type: 'workflow', workflowId: 'wf-mentioned', workflow: 'Get code' }],
			});
			workflowRepository.findManyByAgentToolReferences.mockResolvedValue([draftWorkflow] as never);

			const result = await service.validateAgentConfiguration(agentId, projectId, credentials);

			expect(result.issues.map((item) => item.path)).toEqual(['tools.0.workflowId']);
		});

		it('ignores mentions while the flag is off', async () => {
			const { service } = mentionSetup({ flag: false });

			const result = await service.validateAgentConfiguration(agentId, projectId, credentials);

			expect(result.status).toBe('valid');
		});
	});

	it('loaded-agent full validation loads tasks but does not refetch the agent, flagging missing task bodies regardless of enabled state', async () => {
		const { service, agentTaskRepository } = makeService();
		const agent = makeAgent({
			...runnableConfig,
			tasks: [
				{ type: 'task', id: 'missing_task', enabled: true },
				{ type: 'task', id: 'missing_disabled', enabled: false },
			],
		});
		agentTaskRepository.findByAgentId.mockResolvedValue([]);

		const result = await service.validateLoadedAgentConfiguration(
			agent,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
			'publish',
		);

		expect(result.issues).toEqual([
			expect.objectContaining({
				code: 'missing_reference',
				path: 'tasks.0.id',
				capability: { kind: 'task', id: 'missing_task', index: 0 },
			}),
			expect.objectContaining({
				code: 'missing_reference',
				path: 'tasks.1.id',
				capability: { kind: 'task', id: 'missing_disabled', index: 1 },
			}),
		]);
	});
});

describe('AgentValidationService — validateAgentEntityConfiguration', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('validates the passed-in entity and task map directly, without refetching either from the database', async () => {
		const { service, agentRepository, agentTaskRepository } = makeService();
		const agent = makeAgent({ ...runnableConfig, credential: '' });
		const tasks = new Map();

		const result = await service.validateAgentEntityConfiguration(
			agent,
			storedSkillRefs(agent),
			projectId,
			tasks,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.status).toBe('invalid');
		expect(result.issues).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ code: 'missing_credential', path: 'credential' }),
			]),
		);
		expect(agentRepository.findByIdAndProjectId).not.toHaveBeenCalled();
		expect(agentTaskRepository.findByAgentId).not.toHaveBeenCalled();
	});
});

describe('AgentValidationService — restricted node types', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	// A `…Tool` type resolves to itself, so the policed type is the configured one.
	const slackTool = {
		type: 'node',
		name: 'Post message',
		node: { nodeType: 'n8n-nodes-base.slackTool', nodeTypeVersion: 1, nodeParameters: {} },
	} as const;

	const deny = (subject: string, scope?: string): PolicyViolation => ({
		kind: 'node-type-unavailable',
		checkId: 'node-type-availability',
		message: `Node type "${subject}" is blocked by a policy`,
		subject,
		subjectType: 'nodeType',
		...(scope === undefined ? {} : { scope }),
	});

	function setUpDenied(config: AgentJsonConfig, violations: PolicyViolation[]) {
		const made = makeService();
		made.agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent(config));
		made.agentPolicyService.evaluatePublish.mockResolvedValue({ violations });
		// The other checks still run for a locked tool, so its node type must resolve.
		made.nodeTypes.getByNameAndVersion.mockReturnValue({
			description: { properties: [] },
		} as never);
		return made;
	}

	it.each(['instance', 'project'] as const)(
		'reports a tool denied at the %s level with its scope',
		async (scope) => {
			const { service } = setUpDenied({ ...runnableConfig, tools: [slackTool] }, [
				deny('n8n-nodes-base.slackTool', scope),
			]);

			const result = await service.validateAgentConfiguration(
				agentId,
				projectId,
				makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
			);

			expect(result.status).toBe('invalid');
			expect(result.issues).toContainEqual({
				code: 'restricted_node_type',
				path: 'tools.0.node.nodeType',
				capability: { kind: 'tool', id: 'Post message', index: 0, toolType: 'node' },
				restriction: { nodeType: 'n8n-nodes-base.slackTool', scope },
			});
		},
	);

	it.each([undefined, 'workspace'])('reports no scope for the policy scope %p', async (scope) => {
		const { service } = setUpDenied({ ...runnableConfig, tools: [slackTool] }, [
			deny('n8n-nodes-base.slackTool', scope),
		]);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.issues).toContainEqual({
			code: 'restricted_node_type',
			path: 'tools.0.node.nodeType',
			capability: { kind: 'tool', id: 'Post message', index: 0, toolType: 'node' },
			restriction: { nodeType: 'n8n-nodes-base.slackTool' },
		});
	});

	it.each(['runtime', 'publish'] as const)('reports the issue in the %s scope', async (scope) => {
		const { service } = setUpDenied({ ...runnableConfig, tools: [slackTool] }, [
			deny('n8n-nodes-base.slackTool', 'instance'),
		]);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
			scope,
		);

		expect(result.issues).toContainEqual(
			expect.objectContaining({ code: 'restricted_node_type', path: 'tools.0.node.nodeType' }),
		);
	});

	it('reports a disabled tool too, because the publish gate does not read the enabled flag', async () => {
		const { service } = setUpDenied(
			{ ...runnableConfig, tools: [{ ...slackTool, enabled: false }] },
			[deny('n8n-nodes-base.slackTool', 'instance')],
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.issues).toContainEqual(
			expect.objectContaining({ code: 'restricted_node_type', path: 'tools.0.node.nodeType' }),
		);
	});

	it('reports only the restriction for a tool the agent cannot use at all', async () => {
		const { service, nodeTypes } = setUpDenied({ ...runnableConfig, tools: [slackTool] }, [
			deny('n8n-nodes-base.slackTool', 'instance'),
		]);
		nodeTypes.getByNameAndVersion.mockReturnValue({
			description: { credentials: [{ name: 'slackApi', required: true }], properties: [] },
		} as never);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.issues.filter((i) => i.capability.index === 0)).toEqual([
			expect.objectContaining({ code: 'restricted_node_type' }),
		]);
	});

	it('reports the restriction on the tool that embeds an inline agent', async () => {
		const messageAnAgent = {
			type: 'node',
			name: 'Ask the billing agent',
			node: {
				nodeType: 'n8n-nodes-base.messageAnAgentTool',
				nodeTypeVersion: 1,
				nodeParameters: {
					agentSource: 'inline',
					inlineAgent: { config: { tools: [slackTool] } },
				},
			},
		} as const;
		const { service } = setUpDenied({ ...runnableConfig, tools: [messageAnAgent] }, [
			deny('n8n-nodes-base.slackTool', 'project'),
		]);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.issues).toContainEqual({
			code: 'restricted_node_type',
			path: 'tools.0.node.nodeType',
			capability: { kind: 'tool', id: 'Ask the billing agent', index: 0, toolType: 'node' },
			// Its own type is allowed, so the reason names the embedded tool: the tool stays
			// editable, because removing that tool is the fix.
			reason: 'restricted_by_inline_tool',
			// The denied type, not the one this tool runs as.
			restriction: { nodeType: 'n8n-nodes-base.slackTool', scope: 'project' },
		});
	});

	it('reports its own type when the embedding tool is itself denied', async () => {
		const messageAnAgent = {
			type: 'node',
			name: 'Ask the billing agent',
			node: {
				nodeType: 'n8n-nodes-base.messageAnAgentTool',
				nodeTypeVersion: 1,
				nodeParameters: {
					agentSource: 'inline',
					inlineAgent: { config: { tools: [slackTool] } },
				},
			},
		} as const;
		const { service } = setUpDenied({ ...runnableConfig, tools: [messageAnAgent] }, [
			deny('n8n-nodes-base.messageAnAgentTool', 'instance'),
			deny('n8n-nodes-base.slackTool', 'project'),
		]);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.issues).toContainEqual({
			code: 'restricted_node_type',
			path: 'tools.0.node.nodeType',
			capability: { kind: 'tool', id: 'Ask the billing agent', index: 0, toolType: 'node' },
			restriction: { nodeType: 'n8n-nodes-base.messageAnAgentTool', scope: 'instance' },
		});
	});

	it('keeps the other issues of a tool that only its inline agent locks', async () => {
		const messageAnAgent = {
			type: 'node',
			name: 'Ask the billing agent',
			node: {
				nodeType: 'n8n-nodes-base.messageAnAgentTool',
				nodeTypeVersion: 1,
				nodeParameters: {
					agentSource: 'inline',
					inlineAgent: { config: { tools: [slackTool] } },
				},
			},
		} as const;
		const { service, nodeTypes } = setUpDenied({ ...runnableConfig, tools: [messageAnAgent] }, [
			deny('n8n-nodes-base.slackTool', 'project'),
		]);
		nodeTypes.getByNameAndVersion.mockReturnValue({
			description: { credentials: [{ name: 'httpBasicAuth', required: true }], properties: [] },
		} as never);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		// The tool itself stays usable once the embedded tool is removed, so its own issues stay.
		expect(result.issues.filter((i) => i.capability.index === 0)).toEqual([
			expect.objectContaining({
				code: 'restricted_node_type',
				reason: 'restricted_by_inline_tool',
			}),
			expect.objectContaining({ code: 'missing_credential' }),
		]);
	});

	it('reports an MCP server whose client node type is denied', async () => {
		const { service } = setUpDenied(
			{
				...runnableConfig,
				mcpServers: [
					{
						name: 'Docs',
						url: 'https://mcp.example.com',
						transport: 'streamableHttp' as const,
						authentication: 'none',
					},
				],
			},
			[deny('@n8n/n8n-nodes-langchain.mcpClientTool', 'instance')],
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.issues).toContainEqual({
			code: 'restricted_node_type',
			path: 'mcpServers.0',
			capability: { kind: 'mcpServer', id: 'Docs', index: 0 },
			restriction: { nodeType: '@n8n/n8n-nodes-langchain.mcpClientTool', scope: 'instance' },
		});
	});

	it('reports only the restriction for an MCP server that also lacks a credential', async () => {
		const { service } = setUpDenied(
			{
				...runnableConfig,
				mcpServers: [
					{
						name: 'Docs',
						url: 'https://mcp.example.com',
						transport: 'streamableHttp' as const,
						authentication: 'bearerAuth',
					},
				],
			},
			[deny('@n8n/n8n-nodes-langchain.mcpClientTool', 'instance')],
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.issues.filter((i) => i.capability.kind === 'mcpServer')).toEqual([
			expect.objectContaining({ code: 'restricted_node_type' }),
		]);
	});

	it('ignores a violation that does not deny a node type', async () => {
		const { service, nodeTypes } = setUpDenied({ ...runnableConfig, tools: [slackTool] }, [
			{ ...deny('slackApi', 'instance'), kind: 'credential-type-unavailable' },
		]);
		// Not restricted, so the tool goes on to its own checks and needs a resolvable type.
		nodeTypes.getByNameAndVersion.mockReturnValue({
			description: { credentials: [], properties: [] },
		} as never);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.issues).not.toContainEqual(
			expect.objectContaining({ code: 'restricted_node_type' }),
		);
	});

	it('accepts the agent again once the restricted tool is removed', async () => {
		const { service, agentPolicyService, agentRepository } = makeService();
		agentPolicyService.evaluatePublish.mockResolvedValue({ violations: [] });
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({ ...runnableConfig, tools: [] }),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result).toEqual({ status: 'valid', issues: [] });
	});
});

describe('human review validation', () => {
	it.each([undefined, []])(
		'reports an incomplete review assignment without throwing: %s',
		async (configurationIds) => {
			const { service, agentRepository } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({
					...runnableConfig,
					tools: [
						{
							type: 'custom',
							id: 'missing-tool',
							approvalRoute: { type: 'configuration', configurationIds },
						},
					],
				} as unknown as AgentJsonConfig),
			);
			const result = await service.validateAgentConfiguration(
				agentId,
				projectId,
				makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
				'runtime',
			);
			expect(result.issues).toContainEqual(
				expect.objectContaining({ code: 'missing_reference', path: 'tools.0.approvalRoute' }),
			);
		},
	);

	it('reports an assignment whose configuration is missing', async () => {
		const { service, agentRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tools: [
					{
						type: 'custom',
						id: 'missing-tool',
						approvalRoute: { type: 'configuration', configurationIds: ['missing'] },
					},
				],
			}),
		);
		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
			'runtime',
		);
		expect(result.issues).toContainEqual(
			expect.objectContaining({ code: 'missing_reference', path: 'tools.0.approvalRoute' }),
		);
	});
	it('accepts assignments that match saved configurations and skips disabled tools', async () => {
		const { service, agentRepository, workflowRepository } = makeService();
		workflowRepository.findOneByAgentToolReference.mockResolvedValue(
			mockDeep<WorkflowEntity>({
				id: 'decision',
				isArchived: false,
				nodes: [{ disabled: false, type: 'n8n-nodes-base.agentDecisionTrigger' }],
			}),
		);
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				hitlConfigurations: [
					{ id: 'first', name: 'First', method: 'workflow', workflowId: 'decision' },
					{ id: 'second', name: 'Second', method: 'workflow', workflowId: 'decision' },
				],
				tools: [
					{
						type: 'custom',
						id: 'matched-tool',
						approvalRoute: { type: 'configuration', configurationIds: ['second', 'first'] },
					},
					{
						type: 'custom',
						id: 'disabled-tool',
						enabled: false,
						approvalRoute: { type: 'configuration', configurationIds: ['missing'] },
					},
				],
			} as unknown as AgentJsonConfig),
		);
		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
			'runtime',
		);
		expect(result.issues.filter(({ path }) => path.endsWith('.approvalRoute'))).toEqual([]);
		expect(result.issues.filter(({ path }) => path.startsWith('hitlConfigurations'))).toEqual([]);
	});

	it.each(['missing', 'archived', 'unpublished', 'wrong-trigger', 'valid'] as const)(
		'checks a decision workflow before publication: %s',
		async (state) => {
			const { service, agentRepository, workflowRepository } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({
					...runnableConfig,
					hitlConfigurations: [
						{ id: 'review', name: 'Review', method: 'workflow', workflowId: 'decision' },
					],
				}),
			);
			workflowRepository.findOneByAgentToolReference.mockResolvedValue(
				state === 'missing'
					? null
					: mockDeep<WorkflowEntity>({
							id: 'decision',
							isArchived: state === 'archived',
							activeVersionId: state === 'unpublished' ? null : 'version',
							activeVersion: {
								nodes: [
									{
										disabled: false,
										type:
											state === 'wrong-trigger'
												? 'n8n-nodes-base.manualTrigger'
												: 'n8n-nodes-base.agentDecisionTrigger',
									},
								],
							},
						}),
			);
			const result = await service.validateAgentConfiguration(
				agentId,
				projectId,
				makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
				'publish',
			);
			const issues = result.issues.filter(({ path }) => path === 'hitlConfigurations.0.workflowId');
			const expectedByState = {
				missing: { code: 'missing_reference' },
				archived: { code: 'missing_reference' },
				unpublished: { code: 'incompatible_reference', reason: 'not_published' },
				'wrong-trigger': { code: 'incompatible_reference', reason: 'no_decision_trigger' },
				valid: undefined,
			} as const;
			const expected = expectedByState[state];
			expect(issues).toEqual(expected ? [expect.objectContaining(expected)] : []);
		},
	);

	describe('channel destination', () => {
		const slackHitl = { supported: true, credentialType: 'slackApi' };
		const channelConfiguration = {
			id: 'review',
			name: 'Review',
			method: 'channel',
			channel: 'slack',
			credentialId: 'slack-cred',
			recipient: { kind: 'channel', id: 'C123' },
		} as const;

		async function validateChannel({
			integrations,
			credentials,
		}: {
			integrations: Array<{ type: string; credentialId: string }>;
			credentials: Array<{ id: string; type: string }>;
		}) {
			const { service, agentRepository, chatIntegrationRegistry } = makeService();
			chatIntegrationRegistry.get.mockReturnValue({
				type: 'slack',
				credentialTypes: ['slackApi'],
				acceptedCredentialTypes: () => ['slackApi'],
				hitl: slackHitl,
			} as never);
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({ ...runnableConfig, hitlConfigurations: [channelConfiguration] }, {}, {
					integrations,
				} as Partial<ProjectAgent>),
			);
			const result = await service.validateAgentConfiguration(
				agentId,
				projectId,
				makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }, ...credentials]),
				'runtime',
			);
			return result.issues.filter(({ path }) => path === 'hitlConfigurations.0.credentialId');
		}

		it('accepts a connected channel with a compatible credential', async () => {
			await expect(
				validateChannel({
					integrations: [{ type: 'slack', credentialId: 'slack-cred' }],
					credentials: [{ id: 'slack-cred', type: 'slackApi' }],
				}),
			).resolves.toEqual([]);
		});

		it('reports a missing integration for the review credential', async () => {
			await expect(
				validateChannel({
					integrations: [{ type: 'slack', credentialId: 'other-cred' }],
					credentials: [{ id: 'slack-cred', type: 'slackApi' }],
				}),
			).resolves.toEqual([
				expect.objectContaining({
					code: 'missing_reference',
					capability: { kind: 'humanReview', id: 'review', index: 0 },
				}),
			]);
		});

		it('reports a credential that no longer exists', async () => {
			await expect(
				validateChannel({
					integrations: [{ type: 'slack', credentialId: 'slack-cred' }],
					credentials: [],
				}),
			).resolves.toEqual([expect.objectContaining({ code: 'invalid_credential' })]);
		});

		it('reports a credential of the wrong type', async () => {
			await expect(
				validateChannel({
					integrations: [{ type: 'slack', credentialId: 'slack-cred' }],
					credentials: [{ id: 'slack-cred', type: 'httpHeaderAuth' }],
				}),
			).resolves.toEqual([expect.objectContaining({ code: 'incompatible_credential' })]);
		});
	});

	it('reports invalid_value issues for enabled tools colliding with reserved catalog names', async () => {
		const { service, agentRepository, nodeTypes } = makeService();
		nodeTypes.getByNameAndVersion.mockReturnValue({
			description: { properties: [] },
		} as never);
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				...runnableConfig,
				tools: [
					{ type: 'custom', id: 'find_tools' },
					{
						type: 'node',
						name: 'call tool',
						node: {
							nodeType: 'n8n-nodes-base.httpRequest',
							nodeTypeVersion: 1,
							nodeParameters: {},
						},
					},
				],
			}),
		);

		const result = await service.validateAgentConfiguration(
			agentId,
			projectId,
			makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
		);

		expect(result.status).toBe('invalid');
		expect(result.issues).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					code: 'invalid_value',
					path: 'tools.0.id',
					capability: { kind: 'tool', id: 'find_tools', index: 0, toolType: 'custom' },
				}),
				expect.objectContaining({
					code: 'invalid_value',
					path: 'tools.1.name',
					capability: { kind: 'tool', id: 'call_tool', index: 1, toolType: 'node' },
				}),
			]),
		);
	});

	describe('built-in tool names', () => {
		const readFileNodeTool = {
			type: 'node' as const,
			name: 'read_file',
			node: {
				nodeType: 'n8n-nodes-base.httpRequest',
				nodeTypeVersion: 1,
				nodeParameters: {},
			},
		};

		const validateWith = async (
			scope: 'publish' | 'runtime',
			tools: unknown[],
			vectorStores: unknown[] = [],
		) => {
			const { service, agentRepository, nodeTypes } = makeService();
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: { properties: [] },
			} as never);
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({ ...runnableConfig, tools, vectorStores } as never),
			);
			return await service.validateAgentConfiguration(
				agentId,
				projectId,
				makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]),
				scope,
			);
		};

		it('reports a tool named like a built-in tool on publish', async () => {
			const result = await validateWith('publish', [readFileNodeTool]);

			expect(result.issues).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						code: 'invalid_value',
						path: 'tools.0.name',
						capability: { kind: 'tool', id: 'read_file', index: 0, toolType: 'node' },
					}),
				]),
			);
		});

		it('keeps agents saved with a built-in tool name runnable at runtime', async () => {
			const result = await validateWith('runtime', [readFileNodeTool]);

			expect(result.issues).not.toEqual(
				expect.arrayContaining([expect.objectContaining({ path: 'tools.0.name' })]),
			);
		});

		const textVectorStore = {
			provider: 'qdrant',
			name: 'text',
			credential: 'qdrant-cred',
			useWhen: 'Search text',
			embedding: { model: 'openai/text-embedding-3-small', credential: 'embed-cred' },
			collectionName: 'text',
		};

		it('reports a vector store whose tool name is a built-in tool name on publish', async () => {
			const result = await validateWith('publish', [], [textVectorStore]);

			expect(result.issues).toEqual(
				expect.arrayContaining([
					{
						code: 'invalid_value',
						path: 'vectorStores.0.name',
						capability: { kind: 'vectorStore', id: 'text', index: 0 },
					},
				]),
			);
		});

		it('does not report a vector store with a built-in tool name at runtime', async () => {
			const result = await validateWith('runtime', [], [textVectorStore]);

			expect(result.issues).not.toEqual(
				expect.arrayContaining([expect.objectContaining({ path: 'vectorStores.0.name' })]),
			);
		});

		it('still reports a tool catalog name at runtime', async () => {
			const result = await validateWith('runtime', [{ type: 'custom', id: 'find_tools' }]);

			expect(result.issues).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ code: 'invalid_value', path: 'tools.0.id' }),
				]),
			);
		});
	});

	describe('error handling', () => {
		const user = mock<User>({ id: 'user-1' });
		const credentials = makeCredentialProvider([{ id: 'openai-main', type: 'openAiApi' }]);

		it.each(['publish', 'runtime'] as const)(
			'reports a missing error workflow when error handling is enabled in %s',
			async (scope) => {
				const { service, agentRepository } = makeService();
				agentRepository.findByIdAndProjectId.mockResolvedValue(
					makeAgent({
						...runnableConfig,
						config: { errorHandling: { enabled: true } },
					}),
				);

				const result = await service.validateLoadedAgentConfiguration(
					makeAgent({
						...runnableConfig,
						config: { errorHandling: { enabled: true } },
					}),
					projectId,
					credentials,
					scope,
					undefined,
					user,
				);

				expect(result.issues).toEqual(
					expect.arrayContaining([
						{
							code: 'missing_required',
							path: 'config.errorHandling.workflowId',
							capability: { kind: 'agent' },
						},
					]),
				);
			},
		);

		it('reports an unpublished error workflow on publish', async () => {
			const { service, errorWorkflowValidationService } = makeService();
			errorWorkflowValidationService.findProblemForAgent.mockResolvedValue({
				reason: 'not-published',
				name: 'Error Handler',
			});

			const result = await service.validateLoadedAgentConfiguration(
				makeAgent({
					...runnableConfig,
					config: { errorHandling: { enabled: true, workflowId: 'wf-error' } },
				}),
				projectId,
				credentials,
				'publish',
				undefined,
				user,
			);

			expect(result.issues).toEqual(
				expect.arrayContaining([
					{
						code: 'incompatible_reference',
						path: 'config.errorHandling.workflowId',
						capability: { kind: 'agent' },
						reason: 'not_published',
					},
				]),
			);
		});
	});
});
