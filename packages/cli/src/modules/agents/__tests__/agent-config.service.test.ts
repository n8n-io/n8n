import { AgentsConfig } from '@n8n/config';
import type { AgentDefinitionService } from '@/modules/agents/agent-definition.service';
// Experiment cleanup (123_surface_mcp_to_claude_trial_users): restore a type-only EventService import; keep the import.
import type { CredentialsFinderService, EventService, TelemetryProxy } from '@n8n/backend-services';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { ErrorWorkflowValidationService } from '@/workflows/error-workflow-validation.service';
import type { Mocked } from 'vitest';
import {
	DEFAULT_AGENT_PERSONALISATION,
	type AgentHitlConfiguration,
	type AgentIntegrationConfig,
	type AgentJsonConfig,
} from '@n8n/api-types';
import { mockLogger } from '@n8n/backend-test-utils';
import {
	GLOBAL_MEMBER_ROLE,
	type CredentialsRepository,
	type User,
	type WorkflowRepository,
	type TransactionRunner,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import set from 'lodash/set';
import { mock } from 'vitest-mock-extended';
import type { InstanceSettings } from 'n8n-core';

import type { CredentialsService } from '@/credentials/credentials.service';

import { runInBuilderTelemetrySession } from '../builder/builder-telemetry-session';
import { AgentConfigPreparationService } from '../agent-config-preparation.service';
import { AgentConfigService } from '../agent-config.service';
import {
	AgentModificationTelemetryService,
	diffAgentConfigSettings,
	type AgentConfigSetting,
} from '../agent-modification-telemetry.service';
import { AgentSaveCompletionService } from '../agent-save-completion.service';
import { AgentSetupCompletionService } from '../agent-setup-completion.service';
import type { AgentSkillVersionTelemetryService } from '../agent-skill-version-telemetry.service';
import type { AgentUpdateBroadcaster } from '../agent-update-broadcaster';
import type { AgentValidationService } from '../agent-validation.service';
import type { Agent, ProjectAgent } from '../entities/agent.entity';
import type {
	AgentChatIntegration,
	ChatIntegrationRegistry,
} from '../integrations/agent-chat-integration';
import { syncAgentIntegrations } from '../integrations/integrations-sync';
import type { NodeToolAiGatewayService } from '../json-config/node-tool-ai-gateway.service';
import type { AgentTaskRepository } from '../repositories/agent-task.repository';
import type { AgentRepository } from '../repositories/agent.repository';
import { getAgentConfigHash } from '../utils/agent-config-hash';
import type { CompleteAgentDefinition } from '../utils/agent-definition';
import { AgentPolicyService } from '../agent-policy.service';
import { AgentTaskService } from '../agent-task.service';
import {
	composeStoredJsonConfig,
	createAgentSkillRefsService,
	type AgentFixtureOverrides,
} from './test-utils/stored-agent-config';
import type { CustomFieldValuesProxyService } from '@/services/custom-field-values-proxy.service';

vi.mock('../integrations/integrations-sync', () => ({ syncAgentIntegrations: vi.fn() }));

const agentId = 'agent-1';
const projectId = 'project-1';
const user = { id: 'user-1' } as User;

const baseConfig: AgentJsonConfig = {
	name: 'Support Agent',
	model: 'anthropic/claude-sonnet-5-5',
	instructions: 'Help users',
};

/** Its `search_text` tool is a built-in tool name. */
const textVectorStore = {
	provider: 'qdrant',
	name: 'text',
	credential: '',
	useWhen: 'Search text',
	embedding: { model: 'openai/text-embedding-3-small', credential: '' },
	collectionName: 'text',
} as const;

const storedCustomTool = {
	tool_1: { code: 'a', descriptor: { name: 'tool_1', description: 'a', inputSchema: {} } },
} as unknown as Agent['tools'];

function makeAgent(overrides: AgentFixtureOverrides = {}): ProjectAgent {
	return {
		id: agentId,
		name: 'Support Agent',
		projectId,
		versionId: 'draft-version',
		activeVersionId: null,
		schema: baseConfig,
		tools: {},
		integrations: [],
		setupCompletedAt: null,
		updatedAt: new Date('2025-01-01T00:00:00Z'),
		...overrides,
	} as unknown as ProjectAgent;
}

/** Write options fenced against `agent`, the entity the repository mock returns. */
function fencedOn(agent: ProjectAgent) {
	return {
		modifiedBy: 'user',
		baseConfigHash: getAgentConfigHash(composeStoredJsonConfig(agent)),
	} as const;
}
const byUser = fencedOn(makeAgent());

function makeService() {
	const agentRepository = mock<AgentRepository>();
	const agentTaskRepository = mock<AgentTaskRepository>();
	const skillRefs = createAgentSkillRefsService();
	const credentialsService = mock<CredentialsService>();
	const workflowRepository = mock<WorkflowRepository>();
	const nodeToolAiGatewayService = mock<NodeToolAiGatewayService>();
	const eventService = mock<EventService>();
	const agentValidationService = mock<AgentValidationService>();
	const telemetry = mock<TelemetryProxy>();
	const agentUpdateBroadcaster = mock<AgentUpdateBroadcaster>();
	const agentPolicyService = mock<AgentPolicyService>();
	const chatIntegrationRegistry = mock<ChatIntegrationRegistry>();
	const credentialsFinderService = mock<CredentialsFinderService>();
	credentialsFinderService.findCredentialForUser.mockImplementation(
		async (id) => ({ id, isGlobal: false, isResolvable: false }) as never,
	);

	agentValidationService.validateLoadedAgentConfiguration.mockResolvedValue({
		status: 'valid',
		issues: [],
	});
	agentRepository.saveDraftFenced.mockResolvedValue(true);
	agentRepository.claimSetupCompleted.mockResolvedValue(true);
	credentialsService.findAllCredentialIdsForProject.mockResolvedValue([]);
	credentialsService.findAllGlobalCredentialIds.mockResolvedValue([]);
	credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);
	agentTaskRepository.findByAgentId.mockResolvedValue([]);
	workflowRepository.findManyByAgentToolReferences.mockResolvedValue([]);
	workflowRepository.findIdsWithAnyCallerPolicy.mockResolvedValue([]);

	const workflowFinderService = mock<WorkflowFinderService>();
	workflowFinderService.findWorkflowIdsWithScopeForUser.mockImplementation(
		async (ids) => new Set(ids),
	);
	workflowFinderService.findExistingWorkflowIds.mockImplementation(async (ids) => new Set(ids));

	const transactionRunner = mock<TransactionRunner>();
	transactionRunner.run.mockImplementation(async (ctx, fn) => await fn(ctx));
	Container.set(WorkflowFinderService, workflowFinderService);
	Container.set(AgentTaskService, mock<AgentTaskService>());
	Container.set(AgentPolicyService, agentPolicyService);
	const errorWorkflowValidationService = mock<ErrorWorkflowValidationService>();
	errorWorkflowValidationService.findProblemForAgent.mockResolvedValue(undefined);
	Container.set(ErrorWorkflowValidationService, errorWorkflowValidationService);
	const configPreparation = new AgentConfigPreparationService(
		credentialsService,
		workflowRepository,
		nodeToolAiGatewayService,
		agentRepository,
		agentTaskRepository,
		skillRefs,
		agentPolicyService,
		credentialsFinderService,
	);
	const skillVersionTelemetry = mock<AgentSkillVersionTelemetryService>();
	const service = new AgentConfigService(
		mockLogger(),
		agentRepository,
		agentTaskRepository,
		configPreparation,
		new AgentSetupCompletionService(agentValidationService, telemetry, agentRepository),
		transactionRunner,
		new AgentSaveCompletionService(
			eventService,
			agentUpdateBroadcaster,
			// Experiment cleanup (123_surface_mcp_to_claude_trial_users): remove only the mock<EventService>() argument.
			new AgentModificationTelemetryService(
				telemetry,
				mock<InstanceSettings>(),
				mock<EventService>(),
				mock<CredentialsRepository>(),
			),
			skillVersionTelemetry,
		),
		skillRefs,
		chatIntegrationRegistry,
		mock<AgentDefinitionService>(),
		skillVersionTelemetry,
		mock<CustomFieldValuesProxyService>(),
	);

	return {
		service,
		configPreparation,
		credentialsFinderService,
		chatIntegrationRegistry,
		agentPolicyService,
		agentRepository,
		agentTaskRepository,
		skillRefs,
		skillVersionTelemetry,
		credentialsService,
		workflowRepository,
		nodeToolAiGatewayService,
		eventService,
		agentValidationService,
		telemetry,
		agentUpdateBroadcaster,
		workflowFinderService,
		errorWorkflowValidationService,
	};
}

function mockAccessibleCredentials(
	credentialsService: Mocked<CredentialsService>,
	credentialIds: string[],
) {
	const credentials = credentialIds.map((id) => ({ id, type: 'openAiApi', name: id }) as never);
	credentialsService.findAllCredentialIdsForProject.mockResolvedValue(credentials);
	credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue(credentials);
}

describe('AgentConfigService', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('initializes a legacy version ID when the submitted configuration has no changes', async () => {
		const { service, agentRepository } = makeService();
		const agent = makeAgent({ versionId: null });
		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

		const result = await service.updateConfig(
			agentId,
			projectId,
			baseConfig,
			user,
			fencedOn(agent),
		);

		expect(agentRepository.saveDraftFenced).toHaveBeenCalledOnce();
		expect(result.versionId).toEqual(expect.any(String));
		expect(result.versionId).toBe(agent.versionId);
	});

	describe('prepareDefinition', () => {
		it('reconciles enabled tools with the accessible credential types before a complete save', async () => {
			const { configPreparation, credentialsService, nodeToolAiGatewayService } = makeService();
			const enabledTool = {
				type: 'node',
				name: 'Slack',
				node: {
					nodeType: 'n8n-nodes-base.slackTool',
					nodeTypeVersion: 2,
					nodeParameters: {},
					credentials: {
						slackApi: { id: null, name: 'Gateway credits', __aiGatewayManaged: true },
					},
				},
			} as const;
			const definition: CompleteAgentDefinition = {
				name: baseConfig.name,
				config: {
					...baseConfig,
					tools: [enabledTool, { ...enabledTool, name: 'Disabled Slack', enabled: false }],
				},
				tools: {},
				tasks: new Map(),
			};
			vi.spyOn(configPreparation, 'validateDefinition').mockResolvedValue(definition);
			mockAccessibleCredentials(credentialsService, ['model-credential']);

			await configPreparation.prepareDefinition(agentId, definition, projectId, user);

			expect(nodeToolAiGatewayService.assignManagedCredentials).toHaveBeenCalledWith(
				[enabledTool],
				new Set(['openAiApi']),
			);
		});

		it('rejects a legacy workflow ref that resolves to a reserved tool name', async () => {
			const { configPreparation, credentialsService, workflowRepository } = makeService();
			const definition: CompleteAgentDefinition = {
				name: baseConfig.name,
				config: { ...baseConfig, tools: [{ type: 'workflow', workflow: 'wf-1' }] },
				tools: {},
				tasks: new Map(),
			};
			vi.spyOn(configPreparation, 'validateDefinition').mockResolvedValue(definition);
			mockAccessibleCredentials(credentialsService, ['model-credential']);
			workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
				{ id: 'wf-1', name: 'read_file' },
			] as never);

			await expect(
				configPreparation.prepareDefinition(agentId, definition, projectId, user),
			).rejects.toThrow('Tool name is reserved for a built-in tool: read_file');
		});

		it('keeps saving a definition whose stored config already uses a built-in tool name', async () => {
			const { configPreparation, credentialsService } = makeService();
			const config = { ...baseConfig, vectorStores: [textVectorStore] };
			const definition: CompleteAgentDefinition = {
				name: baseConfig.name,
				config: { ...config, instructions: 'Help users quickly' },
				tools: {},
				tasks: new Map(),
			};
			vi.spyOn(configPreparation, 'validateDefinition').mockResolvedValue(definition);
			mockAccessibleCredentials(credentialsService, ['model-credential']);

			await expect(
				configPreparation.prepareDefinition(agentId, definition, projectId, user, {}, config),
			).resolves.toBeDefined();
		});

		it('rejects an inaccessible explicit node credential before gateway reconciliation', async () => {
			const { configPreparation, nodeToolAiGatewayService } = makeService();
			const inaccessibleCredential = {
				id: 'missing-credential',
				name: 'Slack',
				__aiGatewayManaged: true,
			};
			const definition: CompleteAgentDefinition = {
				name: baseConfig.name,
				config: {
					...baseConfig,
					tools: [
						{
							type: 'node',
							name: 'Slack',
							node: {
								nodeType: 'n8n-nodes-base.slackTool',
								nodeTypeVersion: 2,
								nodeParameters: {},
								credentials: {
									slackApi: inaccessibleCredential,
								},
							},
						},
					],
				},
				tools: {},
				tasks: new Map(),
			};
			vi.spyOn(configPreparation, 'validateDefinition').mockResolvedValue(definition);

			await expect(
				configPreparation.prepareDefinition(agentId, definition, projectId, user),
			).rejects.toThrow('Credential "missing-credential"');
			expect(nodeToolAiGatewayService.assignManagedCredentials).not.toHaveBeenCalled();
		});

		it('rejects a guardrail check workflow that does not exist', async () => {
			// Tool guardrails ride the approvals module: the check workflow is only
			// validated while the module is active.
			vi.spyOn(Container.get(AgentsConfig), 'humanReviewEnabled', 'get').mockReturnValue(true);
			const { configPreparation, credentialsService } = makeService();
			const finder = mock<WorkflowFinderService>();
			finder.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set());
			finder.findExistingWorkflowIds.mockResolvedValue(new Set());
			Container.set(WorkflowFinderService, finder);
			const definition: CompleteAgentDefinition = {
				name: baseConfig.name,
				config: {
					...baseConfig,
					config: {
						guardrails: {
							tools: [{ kind: 'workflow', id: 'check_1', workflowId: 'wf-missing' }],
						},
					},
				},
				tools: {},
				tasks: new Map(),
			};
			vi.spyOn(configPreparation, 'validateDefinition').mockResolvedValue(definition);
			mockAccessibleCredentials(credentialsService, ['model-credential']);

			await expect(
				configPreparation.prepareDefinition(agentId, definition, projectId, user),
			).rejects.toThrow('Workflow "wf-missing" is missing or inaccessible.');
		});

		it('saves a workflow tool that targets a workflow in another project with caller policy "any"', async () => {
			const { configPreparation, credentialsService, workflowRepository, workflowFinderService } =
				makeService();
			const definition: CompleteAgentDefinition = {
				name: baseConfig.name,
				config: {
					...baseConfig,
					tools: [{ type: 'workflow', workflowId: 'wf-foreign', workflow: 'Foreign Tool' }],
				},
				tools: {},
				tasks: new Map(),
			};
			vi.spyOn(configPreparation, 'validateDefinition').mockResolvedValue(definition);
			mockAccessibleCredentials(credentialsService, ['model-credential']);
			workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
				{ id: 'wf-foreign', name: 'Foreign Tool' },
			] as never);
			// The user has no read access, but the workflow is callable from any project.
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set());
			workflowFinderService.findExistingWorkflowIds.mockResolvedValue(new Set(['wf-foreign']));
			workflowRepository.findIdsWithAnyCallerPolicy.mockResolvedValue([
				{ id: 'wf-foreign', ownerProjectId: 'other-project' },
			]);

			await expect(
				configPreparation.prepareDefinition(agentId, definition, projectId, user),
			).resolves.toBeDefined();
		});

		it('rejects a workflow tool that targets an inaccessible workflow without caller policy "any"', async () => {
			const { configPreparation, credentialsService, workflowRepository, workflowFinderService } =
				makeService();
			const definition: CompleteAgentDefinition = {
				name: baseConfig.name,
				config: {
					...baseConfig,
					tools: [{ type: 'workflow', workflowId: 'wf-foreign', workflow: 'Foreign Tool' }],
				},
				tools: {},
				tasks: new Map(),
			};
			vi.spyOn(configPreparation, 'validateDefinition').mockResolvedValue(definition);
			mockAccessibleCredentials(credentialsService, ['model-credential']);
			workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
				{ id: 'wf-foreign', name: 'Foreign Tool' },
			] as never);
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set());
			workflowFinderService.findExistingWorkflowIds.mockResolvedValue(new Set(['wf-foreign']));

			await expect(
				configPreparation.prepareDefinition(agentId, definition, projectId, user),
			).rejects.toThrow('Workflow "wf-foreign" is missing or inaccessible.');
		});

		it('rejects an inaccessible workflow tool in the same project even with caller policy "any"', async () => {
			const { configPreparation, credentialsService, workflowRepository, workflowFinderService } =
				makeService();
			const definition: CompleteAgentDefinition = {
				name: baseConfig.name,
				config: {
					...baseConfig,
					tools: [{ type: 'workflow', workflowId: 'wf-local', workflow: 'Local Tool' }],
				},
				tools: {},
				tasks: new Map(),
			};
			vi.spyOn(configPreparation, 'validateDefinition').mockResolvedValue(definition);
			mockAccessibleCredentials(credentialsService, ['model-credential']);
			workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
				{ id: 'wf-local', name: 'Local Tool' },
			] as never);
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set());
			workflowFinderService.findExistingWorkflowIds.mockResolvedValue(new Set(['wf-local']));
			// Same owner project: the exemption only covers foreign-owned workflows.
			workflowRepository.findIdsWithAnyCallerPolicy.mockResolvedValue([
				{ id: 'wf-local', ownerProjectId: projectId },
			]);

			await expect(
				configPreparation.prepareDefinition(agentId, definition, projectId, user),
			).rejects.toThrow('Workflow "wf-local" is missing or inaccessible.');
		});

		it('rejects a guardrail check workflow in another project even with caller policy "any"', async () => {
			vi.spyOn(Container.get(AgentsConfig), 'humanReviewEnabled', 'get').mockReturnValue(true);
			const { configPreparation, credentialsService, workflowRepository, workflowFinderService } =
				makeService();
			const definition: CompleteAgentDefinition = {
				name: baseConfig.name,
				config: {
					...baseConfig,
					tools: [{ type: 'workflow', workflowId: 'wf-tool', workflow: 'Foreign Tool' }],
					config: {
						guardrails: {
							tools: [{ kind: 'workflow', id: 'check_1', workflowId: 'wf-guard' }],
						},
					},
				},
				tools: {},
				tasks: new Map(),
			};
			vi.spyOn(configPreparation, 'validateDefinition').mockResolvedValue(definition);
			mockAccessibleCredentials(credentialsService, ['model-credential']);
			workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
				{ id: 'wf-tool', name: 'Foreign Tool' },
			] as never);
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set());
			workflowFinderService.findExistingWorkflowIds.mockResolvedValue(
				new Set(['wf-tool', 'wf-guard']),
			);
			// Both workflows are callable from any project; only the tool ref is exempt.
			workflowRepository.findIdsWithAnyCallerPolicy.mockResolvedValue([
				{ id: 'wf-tool', ownerProjectId: 'other-project' },
				{ id: 'wf-guard', ownerProjectId: 'other-project' },
			]);

			await expect(
				configPreparation.prepareDefinition(agentId, definition, projectId, user),
			).rejects.toThrow('Workflow "wf-guard" is missing or inaccessible.');
		});

		it('rejects an inaccessible error-handling workflow', async () => {
			const { configPreparation, credentialsService, workflowFinderService } = makeService();
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set());
			workflowFinderService.findExistingWorkflowIds.mockResolvedValue(new Set());
			const definition: CompleteAgentDefinition = {
				name: baseConfig.name,
				config: {
					...baseConfig,
					config: { errorHandling: { enabled: true, workflowId: 'wf-missing' } },
				},
				tools: {},
				tasks: new Map(),
			};
			vi.spyOn(configPreparation, 'validateDefinition').mockResolvedValue(definition);
			mockAccessibleCredentials(credentialsService, ['model-credential']);

			await expect(
				configPreparation.prepareDefinition(agentId, definition, projectId, user),
			).rejects.toThrow('Workflow "wf-missing" is missing or inaccessible.');
		});

		it('rejects a newly selected unpublished error workflow', async () => {
			const { configPreparation, credentialsService, errorWorkflowValidationService } =
				makeService();
			errorWorkflowValidationService.findProblemForAgent.mockResolvedValue({
				reason: 'not-published',
				name: 'Error Handler',
			});
			const definition: CompleteAgentDefinition = {
				name: baseConfig.name,
				config: {
					...baseConfig,
					config: { errorHandling: { enabled: true, workflowId: 'wf-error' } },
				},
				tools: {},
				tasks: new Map(),
			};
			vi.spyOn(configPreparation, 'validateDefinition').mockResolvedValue(definition);
			mockAccessibleCredentials(credentialsService, ['model-credential']);

			await expect(
				configPreparation.prepareDefinition(agentId, definition, projectId, user),
			).rejects.toThrow('Workflow "Error Handler" is not published.');
		});

		it('saves an agent whose planned error workflow is not published yet', async () => {
			const { configPreparation, credentialsService, errorWorkflowValidationService } =
				makeService();
			errorWorkflowValidationService.findProblemForAgent.mockResolvedValue({
				reason: 'not-published',
				name: 'Error Handler',
			});
			const definition: CompleteAgentDefinition = {
				name: baseConfig.name,
				config: {
					...baseConfig,
					config: { errorHandling: { enabled: true, workflowId: 'wf-error' } },
				},
				tools: {},
				tasks: new Map(),
			};
			vi.spyOn(configPreparation, 'validateDefinition').mockResolvedValue(definition);
			mockAccessibleCredentials(credentialsService, ['model-credential']);

			const result = await configPreparation.prepareDefinition(
				agentId,
				definition,
				projectId,
				user,
				{ workflows: new Map([['wf-error', projectId]]) },
			);

			expect(result.definition.config?.config?.errorHandling).toEqual({
				enabled: true,
				workflowId: 'wf-error',
			});
		});
	});

	describe('validateConfig', () => {
		it('rejects unsafe node tool schemas before deeper validation', async () => {
			const { service } = makeService();

			const result = await service.validateConfig({
				...baseConfig,
				tools: [
					{
						type: 'node',
						name: 'HTTP Request',
						inputSchema: { type: 'object' },
						node: { nodeType: 'n8n-nodes-base.httpRequestTool', nodeTypeVersion: 4 },
					},
				],
			});

			expect(result).toEqual({
				valid: false,
				error: 'Node tool configs must not include inputSchema.',
			});
		});

		it('accepts built-in tool names, which only a save checks against the stored config', async () => {
			const { service } = makeService();

			const result = await service.validateConfig({
				...baseConfig,
				tools: [{ type: 'custom', id: 'read_file' }],
				vectorStores: [textVectorStore],
			});

			expect(result.valid).toBe(true);
		});

		it('rejects a vector store whose derived tool name collides with a configured tool', async () => {
			const { service } = makeService();

			const result = await service.validateConfig({
				...baseConfig,
				tools: [{ type: 'custom', id: 'search_product_docs' }],
				vectorStores: [
					{
						provider: 'qdrant',
						name: 'product_docs',
						credential: 'qdrant-cred',
						useWhen: 'Search product docs',
						embedding: { model: 'openai/text-embedding-3-small', credential: 'embed-cred' },
						collectionName: 'product-docs',
					},
				],
			});

			expect(result).toEqual({
				valid: false,
				error: 'Vector store tool name collides with an existing tool: search_product_docs',
			});
		});

		it('accepts draft credentials that are not checked until update sanitization', async () => {
			const { service } = makeService();

			await expect(
				service.validateConfig({
					...baseConfig,
					credential: 'unknown-top-level',
					mcpServers: [
						{
							name: 'github',
							url: 'https://example.com/mcp',
							transport: 'streamableHttp',
							authentication: 'bearerAuth',
							credential: '',
						},
					],
				}),
			).resolves.toMatchObject({ valid: true });
		});

		it('returns a human-readable Zod error for an invalid MCP server name', async () => {
			const { service } = makeService();

			const result = await service.validateConfig({
				...baseConfig,
				mcpServers: [
					{
						name: '   ',
						url: 'https://example.com/mcp',
						transport: 'streamableHttp',
						authentication: 'none',
					},
				],
			});

			expect(result.valid).toBe(false);
			if (result.valid) return;
			expect(result.error).toContain('mcpServers.0.name');
			expect(result.error).toContain('MCP server name cannot be blank');
			expect(result.error).not.toContain('"validation": "regex"');
		});
	});

	describe('updateConfig', () => {
		describe('Human review', () => {
			beforeEach(() => {
				vi.spyOn(Container.get(AgentsConfig), 'humanReviewEnabled', 'get').mockReturnValue(true);
			});
			const configurations: AgentHitlConfiguration[] = [
				{
					id: 'workflow-review',
					name: 'Workflow review',
					method: 'workflow',
					workflowId: 'review',
				},
				{
					id: 'channel-review',
					name: 'Channel review',
					method: 'channel',
					channel: 'telegram',
					credentialId: 'bot',
					recipient: { kind: 'user', id: '12345' },
				},
			];

			it('refuses a new human review while the module is disabled', async () => {
				vi.spyOn(Container.get(AgentsConfig), 'humanReviewEnabled', 'get').mockReturnValue(false);
				const { service, agentRepository } = makeService();
				const agent = makeAgent();
				agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
				await expect(
					service.updateConfig(
						agentId,
						projectId,
						{ ...baseConfig, hitlConfigurations: [configurations[0]] },
						user,
						fencedOn(agent),
					),
				).rejects.toThrow('not enabled');
				expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
			});

			it('removes saved review settings while the module is disabled', async () => {
				vi.spyOn(Container.get(AgentsConfig), 'humanReviewEnabled', 'get').mockReturnValue(false);
				const { service, agentRepository } = makeService();
				const agent = makeAgent({
					schema: { ...baseConfig, hitlConfigurations: [configurations[0]] },
				});
				agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
				const result = await service.updateConfig(agentId, projectId, baseConfig, user, {
					...fencedOn(agent),
					clearOmittedOptionalFields: true,
				});
				expect(result.config.hitlConfigurations).toBeUndefined();
				expect(agentRepository.saveDraftFenced).toHaveBeenCalled();
			});

			it.each(configurations)(
				'saves and updates a $method destination in the returned config',
				async (configuration) => {
					const { service, agentRepository, credentialsService } = makeService();
					mockAccessibleCredentials(credentialsService, ['bot']);
					const agent = makeAgent();
					agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
					const added = await service.updateConfig(
						agentId,
						projectId,
						{ ...baseConfig, hitlConfigurations: [configuration] },
						user,
						fencedOn(agent),
					);
					expect(added.config.hitlConfigurations).toEqual([configuration]);
					expect(agentRepository.saveDraftFenced).toHaveBeenCalled();
					expect(agent.schema?.hitlConfigurations).toEqual([configuration]);
					expect((await service.getConfig(agentId, projectId)).hitlConfigurations).toEqual([
						configuration,
					]);
					const updated = {
						...configuration,
						name: 'Administrator review',
						nameOverridden: true,
						expirySeconds: 3600 as const,
					};
					const changed = await service.updateConfig(
						agentId,
						projectId,
						{ ...baseConfig, hitlConfigurations: [updated] },
						user,
						fencedOn(agent),
					);
					expect(changed.config.hitlConfigurations).toEqual([updated]);
					expect(changed.configHash).not.toBe(added.configHash);
				},
			);

			it.each([false, true])(
				'handles omitted destinations with clearOmittedOptionalFields=%s',
				async (clearOmittedOptionalFields) => {
					const { service, agentRepository } = makeService();
					const agent = makeAgent({
						schema: { ...baseConfig, hitlConfigurations: configurations },
					});
					agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
					const result = await service.updateConfig(agentId, projectId, baseConfig, user, {
						...fencedOn(agent),
						clearOmittedOptionalFields,
					});
					expect(result.config.hitlConfigurations).toEqual(
						clearOmittedOptionalFields ? undefined : configurations,
					);
				},
			);

			describe('while the module is disabled', () => {
				const route = { type: 'configuration' as const, configurationIds: ['workflow-review'] };
				const reviewedConfig: AgentJsonConfig = {
					...baseConfig,
					hitlConfigurations: [configurations[0]],
					tools: [{ type: 'custom', id: 'tool_1', approvalRoute: route }],
				};

				beforeEach(() => {
					vi.spyOn(Container.get(AgentsConfig), 'humanReviewEnabled', 'get').mockReturnValue(false);
				});

				it('keeps stored review settings during an unrelated edit', async () => {
					const { service, agentRepository } = makeService();
					const agent = makeAgent({ schema: reviewedConfig, tools: storedCustomTool });
					agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

					const result = await service.updateConfig(
						agentId,
						projectId,
						{ ...reviewedConfig, instructions: 'Help users quickly' },
						user,
						fencedOn(agent),
					);

					expect(result.config.instructions).toBe('Help users quickly');
					expect(agentRepository.saveDraftFenced).toHaveBeenCalled();
				});

				it.each([
					[
						'a changed destination',
						{
							...reviewedConfig,
							hitlConfigurations: [{ ...configurations[0], name: 'Other review' }],
						},
					],
					[
						'a changed tool route',
						{
							...reviewedConfig,
							tools: [
								{
									type: 'custom' as const,
									id: 'tool_1',
									approvalRoute: { type: 'configuration' as const, configurationIds: ['other'] },
								},
							],
						},
					],
				])('rejects %s', async (_label, config) => {
					const { service, agentRepository } = makeService();
					const agent = makeAgent({ schema: reviewedConfig, tools: storedCustomTool });
					agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

					await expect(
						service.updateConfig(agentId, projectId, config, user, fencedOn(agent)),
					).rejects.toThrow('not enabled');
					expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
				});

				it('rejects review settings in a complete definition without a stored config', async () => {
					const { configPreparation } = makeService();
					const definition: CompleteAgentDefinition = {
						name: baseConfig.name,
						config: { ...baseConfig, hitlConfigurations: [configurations[0]] },
						tools: {},
						tasks: new Map(),
					};

					await expect(configPreparation.validateDefinition(agentId, definition)).rejects.toThrow(
						'not enabled',
					);
				});

				it('accepts unchanged review settings in a complete definition', async () => {
					const { configPreparation } = makeService();
					const config: AgentJsonConfig = {
						...baseConfig,
						hitlConfigurations: [configurations[0]],
					};
					const definition: CompleteAgentDefinition = {
						name: baseConfig.name,
						config: { ...config, instructions: 'Help users quickly' },
						tools: {},
						tasks: new Map(),
					};

					const result = await configPreparation.validateDefinition(agentId, definition, config);

					expect(result.config?.hitlConfigurations).toEqual([configurations[0]]);
				});

				it('passes the stored config from a complete save to the review check', async () => {
					const { configPreparation } = makeService();
					const definition: CompleteAgentDefinition = {
						name: baseConfig.name,
						config: { ...baseConfig, hitlConfigurations: [configurations[0]] },
						tools: {},
						tasks: new Map(),
					};
					const validate = vi
						.spyOn(configPreparation, 'validateDefinition')
						.mockResolvedValue({ ...definition, config: null });

					await configPreparation.prepareDefinition(
						agentId,
						definition,
						projectId,
						user,
						{},
						reviewedConfig,
					);

					expect(validate).toHaveBeenCalledWith(agentId, definition, reviewedConfig);
				});
			});

			it('rejects a review workflow that the user cannot read in the project', async () => {
				const { service, agentRepository, workflowFinderService } = makeService();
				workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set());
				const agent = makeAgent();
				agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

				await expect(
					service.updateConfig(
						agentId,
						projectId,
						{ ...baseConfig, hitlConfigurations: [configurations[0]] },
						user,
						fencedOn(agent),
					),
				).rejects.toThrow('Workflow "review" is missing or inaccessible.');
				expect(workflowFinderService.findWorkflowIdsWithScopeForUser).toHaveBeenCalledWith(
					['review'],
					user,
					['workflow:read'],
					projectId,
				);
				expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
			});

			it('keeps a stored review workflow without a new access check', async () => {
				const { service, agentRepository, workflowFinderService } = makeService();
				workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set());
				const agent = makeAgent({
					schema: { ...baseConfig, hitlConfigurations: [configurations[0]] },
				});
				agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

				await service.updateConfig(
					agentId,
					projectId,
					{
						...baseConfig,
						instructions: 'Help users quickly',
						hitlConfigurations: [configurations[0]],
					},
					user,
					fencedOn(agent),
				);

				expect(workflowFinderService.findWorkflowIdsWithScopeForUser).not.toHaveBeenCalled();
				expect(agentRepository.saveDraftFenced).toHaveBeenCalled();
			});

			it('clears all destinations when the submitted list is empty', async () => {
				const { service, agentRepository } = makeService();
				const agent = makeAgent({ schema: { ...baseConfig, hitlConfigurations: configurations } });
				agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
				const result = await service.updateConfig(
					agentId,
					projectId,
					{ ...baseConfig, hitlConfigurations: [] },
					user,
					fencedOn(agent),
				);
				expect(result.config.hitlConfigurations).toEqual([]);
				expect((await service.getConfig(agentId, projectId)).hitlConfigurations).toEqual([]);
			});
		});

		describe('Tool guardrails', () => {
			const guardrail = {
				kind: 'keywords' as const,
				id: 'guard_1',
				stage: 'before' as const,
				keywords: ['secret'],
				response: 'block' as const,
			};
			const guardedConfig: AgentJsonConfig = {
				...baseConfig,
				config: { guardrails: { tools: [guardrail] } },
			};

			beforeEach(() => {
				vi.spyOn(Container.get(AgentsConfig), 'humanReviewEnabled', 'get').mockReturnValue(false);
			});

			it('rejects a new guardrail while the module is disabled', async () => {
				const { service, agentRepository } = makeService();
				const agent = makeAgent();
				agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

				await expect(
					service.updateConfig(agentId, projectId, guardedConfig, user, fencedOn(agent)),
				).rejects.toThrow('not enabled');
				expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
			});

			it('rejects a changed guardrail while the module is disabled', async () => {
				const { service, agentRepository } = makeService();
				const agent = makeAgent({ schema: guardedConfig });
				agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

				await expect(
					service.updateConfig(
						agentId,
						projectId,
						{
							...guardedConfig,
							config: { guardrails: { tools: [{ ...guardrail, keywords: ['other'] }] } },
						},
						user,
						fencedOn(agent),
					),
				).rejects.toThrow('not enabled');
				expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
			});

			it('keeps stored guardrails during an unrelated edit', async () => {
				const { service, agentRepository } = makeService();
				const agent = makeAgent({ schema: guardedConfig });
				agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

				const result = await service.updateConfig(
					agentId,
					projectId,
					{ ...guardedConfig, instructions: 'Help users quickly' },
					user,
					fencedOn(agent),
				);

				expect(result.config.instructions).toBe('Help users quickly');
				expect(result.config.config?.guardrails?.tools).toEqual([guardrail]);
				expect(agentRepository.saveDraftFenced).toHaveBeenCalled();
			});

			it('removes stored guardrails while the module is disabled', async () => {
				const { service, agentRepository } = makeService();
				const agent = makeAgent({ schema: guardedConfig });
				agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

				const result = await service.updateConfig(
					agentId,
					projectId,
					{ ...guardedConfig, config: { guardrails: { tools: [] } } },
					user,
					fencedOn(agent),
				);

				expect(result.config.config?.guardrails?.tools).toEqual([]);
				expect(agentRepository.saveDraftFenced).toHaveBeenCalled();
			});
		});

		it('rejects an update based on a stale config without mutating the agent', async () => {
			const { service, agentRepository, eventService, telemetry } = makeService();
			const agent = makeAgent();
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			await expect(
				service.updateConfig(
					agentId,
					projectId,
					{ ...baseConfig, instructions: 'Replace newer work' },
					user,
					{ ...byUser, baseConfigHash: 'stale-hash' },
				),
			).rejects.toThrow('Agent config was changed elsewhere; reload to get the latest version');

			expect(agent.schema).toBe(baseConfig);
			expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it.each(['user', 'builder', 'mcp'] as const)(
			'notifies other readers of a %s config update with the current hash',
			async (source) => {
				const { service, agentRepository, agentUpdateBroadcaster } = makeService();
				const agent = makeAgent();
				agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
				const currentConfig = composeStoredJsonConfig(agent);
				if (!currentConfig) throw new Error('Expected the agent to have a config');
				const baseConfigHash = getAgentConfigHash(currentConfig);

				const result = await service.updateConfig(
					agentId,
					projectId,
					{ ...baseConfig, instructions: 'Keep the latest work' },
					user,
					{ baseConfigHash, modifiedBy: source, pushRef: 'writer-push-ref' },
				);

				expect(result.config.instructions).toBe('Keep the latest work');
				expect(result.configHash).toMatch(/^[a-f0-9]{64}$/);
				expect(result.configHash).not.toBe(baseConfigHash);
				expect(agentUpdateBroadcaster.notify).toHaveBeenCalledWith(
					{ projectId, agentId, source },
					'writer-push-ref',
				);
			},
		);

		const dateTimeTool = {
			type: 'node' as const,
			name: 'Current date',
			node: { nodeType: 'n8n-nodes-base.dateTime', nodeTypeVersion: 2, nodeParameters: {} },
		};

		it('rejects a newly selected error workflow with no enabled Error Trigger', async () => {
			const { service, agentRepository, errorWorkflowValidationService } = makeService();
			errorWorkflowValidationService.findProblemForAgent.mockResolvedValue({
				reason: 'no-error-trigger',
				name: 'Notify',
				errorTriggerType: 'n8n-nodes-base.errorTrigger',
			});
			const agent = makeAgent();
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			await expect(
				service.updateConfig(
					agentId,
					projectId,
					{
						...baseConfig,
						config: { errorHandling: { enabled: true, workflowId: 'wf-notify' } },
					},
					user,
					fencedOn(agent),
				),
			).rejects.toThrow('Workflow "Notify" has no enabled Error Trigger.');
			expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
		});

		it('keeps saving an unchanged error workflow that later lost its Error Trigger', async () => {
			const { service, agentRepository, errorWorkflowValidationService } = makeService();
			errorWorkflowValidationService.findProblemForAgent.mockResolvedValue({
				reason: 'no-error-trigger',
				name: 'Notify',
				errorTriggerType: 'n8n-nodes-base.errorTrigger',
			});
			const stored = {
				...baseConfig,
				config: { errorHandling: { enabled: true, workflowId: 'wf-notify' } },
			};
			const agent = makeAgent({ schema: stored });
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			const result = await service.updateConfig(
				agentId,
				projectId,
				{ ...stored, instructions: 'Help users quickly' },
				user,
				fencedOn(agent),
			);

			expect(result.config.config?.errorHandling).toEqual({
				enabled: true,
				workflowId: 'wf-notify',
			});
		});

		it('polices the node tools it writes against the stored draft', async () => {
			const { service, agentRepository, agentPolicyService } = makeService();
			const agent = makeAgent();
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
			const currentConfig = composeStoredJsonConfig(agent);
			if (!currentConfig) throw new Error('Expected the agent to have a config');

			await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, tools: [dateTimeTool] },
				user,
				{ ...byUser, baseConfigHash: getAgentConfigHash(currentConfig) },
			);

			expect(agentPolicyService.enforceSave).toHaveBeenCalledWith(
				projectId,
				agentId,
				expect.objectContaining({ tools: [expect.objectContaining(dateTimeTool)] }),
				{ ...baseConfig, skills: [] },
				{ kind: 'user', user },
			);
		});

		it('writes nothing when a policy refuses the config', async () => {
			const { service, agentRepository, agentPolicyService, eventService } = makeService();
			const agent = makeAgent();
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
			const currentConfig = composeStoredJsonConfig(agent);
			if (!currentConfig) throw new Error('Expected the agent to have a config');
			agentPolicyService.enforceSave.mockRejectedValue(new Error('Blocked by policy'));

			await expect(
				service.updateConfig(agentId, projectId, { ...baseConfig, tools: [dateTimeTool] }, user, {
					...byUser,
					baseConfigHash: getAgentConfigHash(currentConfig),
				}),
			).rejects.toThrow('Blocked by policy');

			expect(agent.schema).toBe(baseConfig);
			expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it.each([undefined, true, false])(
			'validates HTTP Request URLs with enabled=%s',
			async (enabled) => {
				const { service, agentRepository } = makeService();
				const agent = makeAgent();
				agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

				const config: AgentJsonConfig = {
					...baseConfig,
					tools: [
						{
							type: 'node',
							name: 'Fetch page',
							enabled,
							node: {
								nodeType: 'n8n-nodes-base.httpRequestTool',
								nodeTypeVersion: 4.5,
								nodeParameters: {
									url: "={{ $fromAI('url', 'The URL to inspect', 'string') }}",
								},
							},
						},
					],
				};
				const save = service.updateConfig(agentId, projectId, config, user, byUser);

				if (enabled === false) {
					await expect(save).resolves.toMatchObject({ config: { tools: config.tools } });
					return;
				}

				await expect(save).rejects.toThrow(
					'HTTP Request tool "Fetch page" cannot use $fromAI in tools.0.node.nodeParameters.url. Enter a fixed URL.',
				);
				expect(agent.schema).toBe(baseConfig);
				expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
			},
		);

		it('persists an explicit web-search disable and clears native provider tools', async () => {
			// Regression: previously the disable was stripped on write and resurrected
			// on read, so the config hash never changed and the builder looped.
			const { service, agentRepository, eventService } = makeService();
			const agent = makeAgent({
				schema: {
					...baseConfig,
					config: { webSearch: { enabled: true } },
					providerTools: { 'anthropic.web_search': { maxUses: 5 } },
				} as unknown as AgentJsonConfig,
			});
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			const result = await service.updateConfig(
				agentId,
				projectId,
				{
					...baseConfig,
					config: { webSearch: { enabled: false } },
					providerTools: { 'anthropic.web_search': { maxUses: 5 } },
				} as unknown as AgentJsonConfig,
				user,
				fencedOn(agent),
			);

			const saved = agentRepository.saveDraftFenced.mock.calls.at(-1)?.[0] as ProjectAgent;
			expect(saved.schema?.config?.webSearch).toEqual({ enabled: false });
			expect(saved.schema?.providerTools).toEqual({});
			// The returned (composed) config reflects the persisted state so the tool
			// layer's freshness hash actually changes.
			expect(result.config?.config?.webSearch).toEqual({ enabled: false });
			expect(result.config?.providerTools).toEqual({});
			expect(eventService.emit).toHaveBeenCalledWith('agent-saved', { agentId });
		});

		it('runs node-tool gateway credential assignment on every write with tools, passing the owned credential types', async () => {
			const { service, agentRepository, credentialsService, nodeToolAiGatewayService } =
				makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
				{ id: 'slack-1', type: 'slackApi', name: 'My Slack' },
			] as never);

			await service.updateConfig(
				agentId,
				projectId,
				{
					...baseConfig,
					tools: [{ type: 'custom', id: 'tool_1' }],
				} as unknown as AgentJsonConfig,
				user,
				byUser,
			);

			expect(nodeToolAiGatewayService.assignManagedCredentials).toHaveBeenCalledWith(
				[{ type: 'custom', id: 'tool_1' }],
				new Set(['slackApi']),
			);
		});

		it('preserves omitted stored fields but clears explicitly empty integrations', async () => {
			const { service, agentRepository, credentialsService } = makeService();
			const agent = makeAgent({
				schema: {
					...baseConfig,
					description: 'Stored description',
					credential: 'stored-cred',
					memory: { enabled: true, storage: 'n8n' },
					tools: [{ type: 'custom', id: 'tool-1' }],
				} as unknown as AgentJsonConfig,
				integrations: [{ type: 'slack', credentialId: 'slack-cred' }],
			});
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
			mockAccessibleCredentials(credentialsService, ['stored-cred']);

			await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, instructions: 'Updated instructions' },
				user,
				fencedOn(agent),
			);
			let saved = agentRepository.saveDraftFenced.mock.calls.at(-1)?.[0] as ProjectAgent;
			expect(saved.schema).toEqual(
				expect.objectContaining({
					instructions: 'Updated instructions',
					description: 'Stored description',
					credential: 'stored-cred',
					memory: { enabled: true, storage: 'n8n' },
					tools: [{ type: 'custom', id: 'tool-1' }],
				}),
			);
			expect(saved.integrations).toEqual([{ type: 'slack', credentialId: 'slack-cred' }]);

			await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, integrations: [] },
				user,
				fencedOn(agent),
			);
			saved = agentRepository.saveDraftFenced.mock.calls.at(-1)?.[0] as ProjectAgent;
			expect(saved.integrations).toEqual([]);
		});

		describe('platform with one connection per agent', () => {
			const teams = (credentialId: string): AgentIntegrationConfig => ({
				type: 'teams',
				credentialId,
			});

			function makeTeamsService(integrations: AgentIntegrationConfig[]) {
				const context = makeService();
				context.chatIntegrationRegistry.get.mockReturnValue(
					mock<AgentChatIntegration>({
						singleConnectionPerAgent: true,
						displayLabel: 'Microsoft Teams',
					}),
				);
				const agent = makeAgent({ integrations });
				context.agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
				mockAccessibleCredentials(context.credentialsService, ['teams-1', 'teams-2']);
				return { ...context, agent };
			}

			it('rejects a config that adds a second connection', async () => {
				const { service, agentRepository, agent } = makeTeamsService([teams('teams-1')]);

				await expect(
					service.updateConfig(
						agentId,
						projectId,
						{ ...baseConfig, integrations: [teams('teams-1'), teams('teams-2')] },
						user,
						fencedOn(agent),
					),
				).rejects.toThrow(BadRequestError);
				expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
			});

			it('rejects a save of an agent that already holds two', async () => {
				const both = [teams('teams-1'), teams('teams-2')];
				const { service, agentRepository, agent } = makeTeamsService(both);

				await expect(
					service.updateConfig(
						agentId,
						projectId,
						{ ...baseConfig, integrations: both },
						user,
						fencedOn(agent),
					),
				).rejects.toThrow(BadRequestError);
				expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
			});
		});

		it('keeps omitted integrations without syncing channels', async () => {
			const { service, agentRepository } = makeService();
			const slack = { type: 'slack', credentialId: 'slack-cred' } as const;
			const agent = makeAgent({ integrations: [slack] });
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			await service.updateConfig(agentId, projectId, { ...baseConfig }, user, fencedOn(agent));

			expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
			const saved = agent;
			expect(saved.integrations).toEqual([slack]);
			expect(syncAgentIntegrations).not.toHaveBeenCalled();
		});

		it('removes omitted integrations and disconnects them when clearOmittedOptionalFields is set', async () => {
			const { service, agentRepository } = makeService();
			const telegram: AgentIntegrationConfig = {
				type: 'telegram',
				credentialId: 'telegram-cred',
				settings: { accessMode: 'private', allowedUsers: ['@someone'] },
			};
			const agent = makeAgent({ integrations: [telegram] });
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, instructions: 'Reached through an entrypoint workflow' },
				user,
				{ clearOmittedOptionalFields: true, ...fencedOn(agent) },
			);

			const saved = agentRepository.saveDraftFenced.mock.calls.at(-1)?.[0] as ProjectAgent;
			expect(saved.schema?.instructions).toBe('Reached through an entrypoint workflow');
			expect(saved.integrations).toEqual([]);
			expect(syncAgentIntegrations).toHaveBeenCalledWith(saved, [telegram], [], expect.anything());
		});

		it('persists n8n Chat as a draft channel', async () => {
			const { service, agentRepository } = makeService();
			const agent = makeAgent({ integrations: [{ type: 'slack', credentialId: 'slack-cred' }] });
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
			await service.updateConfig(
				agentId,
				projectId,
				{
					...baseConfig,
					integrations: [{ type: 'slack', credentialId: 'slack-cred' }, { type: 'n8n_chat' }],
				},
				user,
				fencedOn(agent),
			);
			expect(agent.integrations).toEqual([
				{ type: 'slack', credentialId: 'slack-cred' },
				{ type: 'n8n_chat', credentialId: '' },
			]);
			const saved = agentRepository.saveDraftFenced.mock.calls.at(-1)?.[0];
			expect(saved?.integrations).toEqual(agent.integrations);
			expect(composeStoredJsonConfig(agent)?.integrations).toEqual(agent.integrations);
		});

		it('persists a trimmed description, retains it when omitted, and clears it when empty', async () => {
			const { service, agentRepository } = makeService();
			const agent = makeAgent();
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
			const save = async (config: AgentJsonConfig) => {
				await service.updateConfig(agentId, projectId, config, user, fencedOn(agent));
				return agentRepository.saveDraftFenced.mock.calls.at(-1)?.[0] as ProjectAgent;
			};

			let saved = await save({ ...baseConfig, description: '  Answers support tickets  ' });
			expect(saved.schema?.description).toBe('Answers support tickets');

			saved = await save({ ...baseConfig });
			expect(saved.schema?.description).toBe('Answers support tickets');

			saved = await save({ ...baseConfig, description: '' });
			expect(saved.schema).not.toHaveProperty('description');
		});

		it('drops a legacy modelDeploymentName from a stored config and from the payload', async () => {
			const { service, agentRepository } = makeService();
			const legacySchema = { ...baseConfig, modelDeploymentName: 'my-gpt4o-deployment' };
			const agent = makeAgent({ schema: legacySchema as AgentJsonConfig });
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, modelDeploymentName: 'my-gpt4o-deployment' },
				user,
				fencedOn(agent),
			);

			const saved = agentRepository.saveDraftFenced.mock.calls.at(-1)?.[0] as ProjectAgent;
			expect(saved.schema).not.toHaveProperty('modelDeploymentName');
		});

		it('drops stored optional fields omitted from the payload when clearOmittedOptionalFields is set', async () => {
			const { service, agentRepository, credentialsService } = makeService();
			const agent = makeAgent({
				schema: {
					...baseConfig,
					credential: 'stored-cred',
					memory: { enabled: true, storage: 'n8n' },
					tools: [{ type: 'custom', id: 'tool-1' }],
				} as unknown as AgentJsonConfig,
			});
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
			mockAccessibleCredentials(credentialsService, ['stored-cred']);

			const result = await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, memory: { enabled: false, storage: 'n8n' } },
				user,
				{ clearOmittedOptionalFields: true, ...fencedOn(agent) },
			);

			const saved = agentRepository.saveDraftFenced.mock.calls.at(-1)?.[0] as ProjectAgent;
			// Provided fields keep their submitted value; omitted ones are removed
			// instead of retaining the stored value.
			expect(saved.schema?.memory).toEqual({ enabled: false, storage: 'n8n' });
			expect(saved.schema).not.toHaveProperty('credential');
			expect(saved.schema).not.toHaveProperty('tools');
			expect(result.config).not.toHaveProperty('credential');
		});

		it('keeps a stored empty description when the write omits it', async () => {
			const { service, agentRepository } = makeService();
			const agent = makeAgent({
				schema: { ...baseConfig, description: '' } as unknown as AgentJsonConfig,
			});
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			await service.updateConfig(agentId, projectId, { ...baseConfig }, user, fencedOn(agent));

			expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
			const saved = agent;
			expect(saved.schema).toHaveProperty('description', '');
		});

		it('deletes the resources of omitted tools and tasks and detaches omitted skills when clearOmittedOptionalFields is set', async () => {
			const { service, agentRepository, agentTaskRepository, skillRefs } = makeService();
			const agent = makeAgent({
				schema: {
					...baseConfig,
					tools: [{ type: 'custom', id: 'tool_1' }],
					skills: [{ type: 'skill', id: 'skill-1' }],
					tasks: [{ type: 'task', id: 'task-1', enabled: true }],
				} as unknown as AgentJsonConfig,
				tools: storedCustomTool,
			});
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
			agentTaskRepository.findByAgentId.mockResolvedValue([{ id: 'task-1' }] as never);

			await service.updateConfig(agentId, projectId, { ...baseConfig }, user, {
				clearOmittedOptionalFields: true,
				...fencedOn(agent),
			});

			const saved = agentRepository.saveDraftFenced.mock.calls.at(-1)?.[0] as ProjectAgent;
			expect(saved.tools).toEqual({});
			expect(skillRefs.replaceDraftRefs).toHaveBeenCalledWith(saved, undefined, {});
			expect(agentTaskRepository.deleteForAgent).toHaveBeenCalledWith(agentId, ['task-1'], {});
		});

		it('keeps the resources of omitted tools, skills, and tasks by default', async () => {
			const { service, agentRepository, agentTaskRepository, skillRefs } = makeService();
			const agent = makeAgent({
				schema: {
					...baseConfig,
					tools: [{ type: 'custom', id: 'tool_1' }],
					skills: [{ type: 'skill', id: 'skill-1' }],
				} as unknown as AgentJsonConfig,
				tools: storedCustomTool,
			});
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			await service.updateConfig(agentId, projectId, { ...baseConfig }, user, fencedOn(agent));

			expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
			const saved = agent;
			expect(saved.tools).toEqual(storedCustomTool);
			expect(skillRefs.replaceDraftRefs).not.toHaveBeenCalled();
			expect(agentTaskRepository.deleteForAgent).not.toHaveBeenCalled();
		});

		it('resolves accessible credentials via the user when one is provided', async () => {
			const { service, agentRepository, credentialsService } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
				{ id: 'user-cred', type: 'openAiApi', name: 'user-cred' },
			] as never);
			await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, credential: 'user-cred' },
				user,
				byUser,
			);

			expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).toHaveBeenCalledWith(user, {
				projectId,
				excludeResolvable: true,
			});
			expect(credentialsService.findAllCredentialIdsForProject).not.toHaveBeenCalled();
			const saved = agentRepository.saveDraftFenced.mock.calls.at(-1)?.[0] as ProjectAgent;
			expect((saved.schema as AgentJsonConfig).credential).toBe('user-cred');
		});

		it('rejects a legacy workflow ref that resolves to a reserved tool name', async () => {
			const { service, agentRepository, workflowRepository } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
				{ id: 'wf-1', name: 'read_file' },
			] as never);

			await expect(
				service.updateConfig(
					agentId,
					projectId,
					{ ...baseConfig, tools: [{ type: 'workflow', workflow: 'wf-1' }] },
					user,
					byUser,
				),
			).rejects.toThrow(
				'Invalid agent config: Tool name is reserved for a built-in tool: read_file',
			);
			expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
		});

		it('keeps saving an agent that already uses a built-in tool name', async () => {
			const { service, agentRepository } = makeService();
			const agent = makeAgent({ schema: { ...baseConfig, vectorStores: [textVectorStore] } });
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, instructions: 'Help users quickly', vectorStores: [textVectorStore] },
				user,
				fencedOn(agent),
			);

			expect(agentRepository.saveDraftFenced).toHaveBeenCalled();
		});

		it('rejects a new built-in tool name next to one the agent already uses', async () => {
			const { service, agentRepository, workflowRepository } = makeService();
			const agent = makeAgent({ schema: { ...baseConfig, vectorStores: [textVectorStore] } });
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
			workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
				{ id: 'wf-1', name: 'Ticket lookup' },
			] as never);

			await expect(
				service.updateConfig(
					agentId,
					projectId,
					{
						...baseConfig,
						tools: [{ type: 'workflow', workflow: 'wf-1', name: 'read_file' }],
						vectorStores: [textVectorStore],
					},
					user,
					fencedOn(agent),
				),
			).rejects.toThrow(
				'Invalid agent config: Tool name is reserved for a built-in tool: read_file',
			);
			expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
		});

		it('normalizes active legacy workflow refs and handles reactivation', async () => {
			const { service, agentRepository, workflowRepository } = makeService();
			const agent = makeAgent();
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
			workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
				{ id: 'wf-id-1', name: 'Dice Roller' },
				{ id: 'wf-2', name: 'Existing Name' },
				{ id: 'wf-disabled', name: 'Deferred Workflow' },
			] as never);

			await service.updateConfig(
				agentId,
				projectId,
				{
					...baseConfig,
					tools: [
						{
							type: 'workflow',
							workflow: 'wf-id-1',
							name: 'dice_roller',
							description: 'Roll dice',
						},
						{ type: 'workflow', workflow: 'Existing Name' },
						{ type: 'workflow', workflow: 'ghost' },
						{ type: 'workflow', workflow: 'wf-disabled', enabled: false },
						{
							type: 'workflow',
							workflowId: 'wf-stable',
							workflow: 'Old Stable Name',
						},
					],
				},
				user,
				byUser,
			);

			expect(workflowRepository.findManyByAgentToolReferences).toHaveBeenCalledExactlyOnceWith(
				projectId,
				['wf-id-1', 'Existing Name', 'ghost'],
				['wf-id-1', 'Existing Name', 'ghost'],
			);
			const saved = agentRepository.saveDraftFenced.mock.calls.at(-1)?.[0] as ProjectAgent;
			expect(saved.schema?.tools).toEqual([
				{
					type: 'workflow',
					workflow: 'Dice Roller',
					name: 'dice_roller',
					description: 'Roll dice',
				},
				{ type: 'workflow', workflow: 'Existing Name' },
				{ type: 'workflow', workflow: 'ghost' },
				{ type: 'workflow', workflow: 'wf-disabled', enabled: false },
				{
					type: 'workflow',
					workflowId: 'wf-stable',
					workflow: 'Old Stable Name',
				},
			]);

			const reactivated = await service.updateConfig(
				agentId,
				projectId,
				{
					...baseConfig,
					tools: [{ type: 'workflow', workflow: 'wf-disabled', enabled: true }],
				},
				user,
				fencedOn(agent),
			);
			expect(reactivated.config.tools).toEqual([
				{ type: 'workflow', workflow: 'Deferred Workflow', enabled: true },
			]);
		});

		it('removes config refs and stored bodies that no longer have matching definitions', async () => {
			const { service, agentRepository, agentTaskRepository, skillRefs } = makeService();
			const agent = makeAgent({
				tools: {
					tool_1: {
						code: 'a',
						descriptor: { name: 'tool_1', description: 'a', inputSchema: {} },
					},
					tool_2: {
						code: 'b',
						descriptor: { name: 'tool_2', description: 'b', inputSchema: {} },
					},
				} as unknown as Agent['tools'],
			});
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
			agentTaskRepository.findByAgentId.mockResolvedValue([
				{ id: 'task-1' },
				{ id: 'task-2' },
			] as never);

			await service.updateConfig(
				agentId,
				projectId,
				{
					...baseConfig,
					tools: [
						{ type: 'custom', id: 'tool_1', enabled: false, requireApproval: true },
						{ type: 'custom', id: 'missing_tool' },
						{ type: 'custom', id: 'toString' },
						{ type: 'custom', id: 'disabled_missing_tool', enabled: false },
					],
					skills: [
						{ type: 'skill', id: 'skill-1' },
						{ type: 'skill', id: 'missing-skill' },
						{ type: 'skill', id: 'toString' },
					],
					tasks: [
						{ type: 'task', id: 'task-1', enabled: true },
						{ type: 'task', id: 'missing-task', enabled: true },
					],
				},
				user,
				byUser,
			);

			const saved = agentRepository.saveDraftFenced.mock.calls[0][0];
			expect(saved.schema?.tools).toEqual([
				{ type: 'custom', id: 'tool_1', enabled: false, requireApproval: true },
				{ type: 'custom', id: 'disabled_missing_tool', enabled: false },
			]);
			// The skill refs seam checks skill refs against the skills module.
			expect(saved.schema).not.toHaveProperty('skills');
			expect(skillRefs.replaceDraftRefs).toHaveBeenCalledWith(
				saved,
				[
					{ type: 'skill', id: 'skill-1' },
					{ type: 'skill', id: 'missing-skill' },
					{ type: 'skill', id: 'toString' },
				],
				{},
			);
			expect(saved.schema?.tasks).toEqual([{ type: 'task', id: 'task-1', enabled: true }]);
			expect(Object.keys(saved.tools)).toEqual(['tool_1']);
			expect(agentTaskRepository.deleteForAgent).toHaveBeenCalledWith(agentId, ['task-2'], {});
		});

		it('retains missing references when reactivating saved capabilities', async () => {
			const { service, agentRepository } = makeService();
			const config: AgentJsonConfig = {
				...baseConfig,
				tools: [{ type: 'custom', id: 'missing_tool', enabled: false, requireApproval: true }],
				subAgents: { agents: [{ agentId: 'missing-agent', enabled: false, useWhen: 'Review' }] },
			};
			const agent = makeAgent({ schema: config });
			agentRepository.findByIdAndProjectId.mockImplementation(async (id) =>
				id === agentId ? agent : null,
			);
			const activated: AgentJsonConfig = {
				...config,
				tools: [{ type: 'custom', id: 'missing_tool', enabled: true, requireApproval: true }],
				subAgents: { agents: [{ agentId: 'missing-agent', enabled: true, useWhen: 'Review' }] },
			};

			const deactivated = await service.updateConfig(
				agentId,
				projectId,
				config,
				user,
				fencedOn(agent),
			);
			expect(deactivated.config.subAgents).toEqual(config.subAgents);
			await service.updateConfig(agentId, projectId, activated, user, fencedOn(agent));

			expect(agentRepository.saveDraftFenced.mock.calls.at(-1)?.[0].schema).toMatchObject(
				activated,
			);
		});

		it('sanitizes inaccessible credentials before saving nested config', async () => {
			const { service, agentRepository, credentialsService } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			mockAccessibleCredentials(credentialsService, ['known-cred']);

			await service.updateConfig(
				agentId,
				projectId,
				{
					...baseConfig,
					credential: 'unknown-top-level',
					memory: {
						enabled: true,
						storage: 'n8n',
						observationalMemory: {
							observerModel: { model: 'openai/gpt-4o', credential: 'unknown-nested' },
							reflectorModel: { model: 'openai/gpt-4o', credential: 'known-cred' },
						},
					},
					integrations: [{ type: 'slack', credentialId: 'unknown-integration' }],
					mcpServers: [
						{
							name: 'github',
							url: 'https://example.com/mcp',
							transport: 'streamableHttp',
							authentication: 'bearerAuth',
							credential: 'unknown-mcp',
						},
					],
					vectorStores: [
						{
							provider: 'qdrant',
							name: 'product_docs',
							credential: 'unknown-vector-store',
							useWhen: 'Search product docs',
							embedding: {
								model: 'openai/text-embedding-3-small',
								credential: 'unknown-embedding',
							},
							collectionName: 'docs',
						},
					],
				},
				user,
				byUser,
			);

			const saved = agentRepository.saveDraftFenced.mock.calls[0][0];
			const savedConfig = saved.schema as AgentJsonConfig;
			expect(savedConfig.credential).toBe('');
			expect(savedConfig.memory?.observationalMemory?.observerModel?.credential).toBe('');
			expect(savedConfig.memory?.observationalMemory?.reflectorModel?.credential).toBe(
				'known-cred',
			);
			expect(saved.integrations).toEqual([{ type: 'slack', credentialId: '' }]);
			expect(savedConfig.mcpServers?.[0].credential).toBe('');
			expect(savedConfig.vectorStores?.[0].credential).toBe('');
			expect(savedConfig.vectorStores?.[0].embedding.credential).toBe('');
		});

		it('persists personalisation changes from the config payload', async () => {
			const { service, agentRepository } = makeService();
			const agent = makeAgent({
				schema: {
					...baseConfig,
					personalisation: {
						icon: 'bot',
						gradient: {
							from: '#111111',
							to: '#222222',
							angle: 135,
							fromStop: 0,
							toStop: 100,
						},
					},
				},
			});
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			await service.updateConfig(
				agentId,
				projectId,
				{
					...baseConfig,
					personalisation: {
						icon: 'mail',
						gradient: {
							from: '#333333',
							to: '#444444',
							angle: 42,
							fromStop: 12,
							toStop: 88,
						},
					},
				},
				user,
				fencedOn(agent),
			);

			const saved = agentRepository.saveDraftFenced.mock.calls[0][0];
			expect(saved.schema?.personalisation).toEqual({
				icon: 'mail',
				gradient: {
					from: '#333333',
					to: '#444444',
					angle: 42,
					fromStop: 12,
					toStop: 88,
				},
			});
		});

		it('preserves an existing personalisation gradient when only the icon changes', async () => {
			const { service, agentRepository } = makeService();
			const agent = makeAgent({
				schema: {
					...baseConfig,
					personalisation: {
						icon: 'bot',
						gradient: {
							from: '#111111',
							to: '#222222',
							angle: 42,
							fromStop: 12,
							toStop: 88,
						},
					},
				},
			});
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, personalisation: { icon: 'mail' } },
				user,
				fencedOn(agent),
			);

			const saved = agentRepository.saveDraftFenced.mock.calls[0][0];
			expect(saved.schema?.personalisation).toEqual({
				icon: 'mail',
				gradient: {
					from: '#111111',
					to: '#222222',
					angle: 42,
					fromStop: 12,
					toStop: 88,
				},
			});
		});

		it('resets an omitted gradient to the schema default when clearOmittedOptionalFields is set', async () => {
			const { service, agentRepository } = makeService();
			const agent = makeAgent({
				schema: {
					...baseConfig,
					personalisation: {
						icon: 'bot',
						gradient: {
							from: '#111111',
							to: '#222222',
							angle: 42,
							fromStop: 12,
							toStop: 88,
						},
					},
				},
			});
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			await service.updateConfig(
				agentId,
				projectId,
				{
					...baseConfig,
					personalisation: { icon: 'mail' },
				},
				user,
				{ clearOmittedOptionalFields: true, ...fencedOn(agent) },
			);

			const saved = agentRepository.saveDraftFenced.mock.calls[0][0];
			expect(saved.schema?.personalisation).toEqual({
				icon: 'mail',
				gradient: DEFAULT_AGENT_PERSONALISATION.gradient,
			});
		});

		it('stores existing subagents regardless of publication and rejects self references', async () => {
			const { service, agentRepository } = makeService();
			const agent = makeAgent();
			const publishedSubAgent = makeAgent({ id: 'agent-2', activeVersionId: 'published-v2' });
			const unpublishedSubAgent = makeAgent({ id: 'agent-3', activeVersionId: null });
			agentRepository.findByIdAndProjectId.mockImplementation(async (id) => {
				if (id === agentId) return agent;
				if (id === 'agent-2') return publishedSubAgent;
				if (id === 'agent-3') return unpublishedSubAgent;
				return null;
			});

			await service.updateConfig(
				agentId,
				projectId,
				{
					...baseConfig,
					subAgents: {
						maxChildren: 3,
						agents: [
							{ agentId: 'missing-agent', useWhen: 'Use for missing work.' },
							{ agentId: 'disabled-missing-agent', enabled: false },
							{ agentId: 'agent-3', useWhen: 'Use for later work.', enabled: false },
							{ agentId: 'agent-2', useWhen: 'Use for billing escalations.', enabled: true },
							{ agentId: 'agent-2', useWhen: 'Use for duplicate work.' },
						],
					},
				},
				user,
				fencedOn(agent),
			);

			expect(agentRepository.saveDraftFenced.mock.calls[0][0].schema?.subAgents).toEqual({
				maxChildren: 3,
				agents: [
					{ agentId: 'agent-3', useWhen: 'Use for later work.', enabled: false },
					{ agentId: 'agent-2', useWhen: 'Use for billing escalations.', enabled: true },
				],
			});
			expect(agentRepository.findByIdAndProjectId).toHaveBeenCalledWith('agent-3', projectId);
			expect(agentRepository.findByIdAndProjectId).toHaveBeenCalledWith(
				'disabled-missing-agent',
				projectId,
			);
			expect(
				agentRepository.findByIdAndProjectId.mock.calls.filter(([id]) => id === 'agent-2'),
			).toHaveLength(1);

			agentRepository.saveDraftFenced.mockClear();
			await service.updateConfig(
				agentId,
				projectId,
				{
					...baseConfig,
					subAgents: {
						agents: [{ agentId: 'agent-3', useWhen: 'Use for unpublished work.' }],
					},
				},
				user,
				fencedOn(agent),
			);
			expect(agentRepository.saveDraftFenced.mock.calls[0][0].schema?.subAgents).toEqual({
				agents: [{ agentId: 'agent-3', useWhen: 'Use for unpublished work.' }],
			});

			agentRepository.saveDraftFenced.mockClear();
			for (const enabled of [true, false]) {
				agentRepository.findByIdAndProjectId
					.mockResolvedValueOnce(agent)
					.mockResolvedValueOnce(null);
				await expect(
					service.updateConfig(
						agentId,
						projectId,
						{
							...baseConfig,
							subAgents: { agents: [{ agentId, enabled, useWhen: 'Use for self-delegation.' }] },
						},
						user,
						fencedOn(agent),
					),
				).rejects.toThrow('cannot use itself');
			}
			expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
		});

		it('reports setup completion after claiming the marker', async () => {
			const { service, agentRepository, telemetry } = makeService();
			const agent = makeAgent({ tools: storedCustomTool });
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, tools: [{ type: 'custom', id: 'tool_1' }] } as unknown as AgentJsonConfig,
				user,
				byUser,
			);

			expect(agentRepository.claimSetupCompleted).toHaveBeenCalledWith(agentId, expect.any(Date));
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.AGENT_SETUP_COMPLETED,
				expect.objectContaining({ agent_id: agentId, tool_count: 1 }),
			);
		});

		it('does not report setup completion when the save fails', async () => {
			const { service, agentRepository, telemetry } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({ tools: storedCustomTool }),
			);
			agentRepository.saveDraftFenced.mockRejectedValue(new Error('db down'));

			await expect(
				service.updateConfig(
					agentId,
					projectId,
					{
						...baseConfig,
						tools: [{ type: 'custom', id: 'tool_1' }],
					} as unknown as AgentJsonConfig,
					user,
					byUser,
				),
			).rejects.toThrow('db down');

			expect(agentRepository.claimSetupCompleted).not.toHaveBeenCalled();
			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('surfaces a lost revision fence as a retryable conflict without side effects', async () => {
			const { service, agentRepository, telemetry, eventService, agentUpdateBroadcaster } =
				makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			// A concurrent publish/unpublish/edit bumped `revision` between this
			// request's load and its save.
			agentRepository.saveDraftFenced.mockResolvedValue(false);

			await expect(
				service.updateConfig(
					agentId,
					projectId,
					{ ...baseConfig, instructions: 'Changed' },
					user,
					byUser,
				),
			).rejects.toThrow('Agent was modified concurrently; please retry');

			expect(telemetry.track).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
			expect(agentUpdateBroadcaster.notify).not.toHaveBeenCalled();
		});
	});

	describe('skill refs round trip', () => {
		const pinId = '6f1c1c5e-1b7a-4d55-9d4e-3c2e8f6a9b10';
		const skillRefs = [
			{ type: 'skill' as const, id: 'zeta' },
			{ type: 'skill' as const, id: 'alpha', versionId: pinId },
			{ type: 'skill' as const, id: 'mid' },
		];

		function makeAgentWithSkillRefs() {
			return makeAgent({ schema: { ...baseConfig, skills: skillRefs } });
		}

		it('returns the skill refs of the draft from getConfig in order, with the pins', async () => {
			const { service, agentRepository } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgentWithSkillRefs());

			const config = await service.getConfig(agentId, projectId);

			expect(config.skills).toEqual(skillRefs);
		});

		it('keeps the version and refs when the config did not change', async () => {
			const { service, agentRepository, skillRefs: refsService } = makeService();
			const agent = makeAgentWithSkillRefs();
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
			const config = await service.getConfig(agentId, projectId);
			const baseConfigHash = getAgentConfigHash(config);

			const result = await service.updateConfig(agentId, projectId, config, user, {
				baseConfigHash,
				modifiedBy: 'user',
			});

			expect(result.config.skills).toEqual(skillRefs);
			expect(result.configHash).toBe(baseConfigHash);
			expect(await service.getConfig(agentId, projectId)).toEqual(config);
			expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
			expect(refsService.replaceDraftRefs).not.toHaveBeenCalled();
			expect(result.versionId).toBe(agent.versionId);
		});

		it('passes the submitted refs to the skill refs seam', async () => {
			const { service, agentRepository, skillRefs: refsService } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgentWithSkillRefs());
			const config = await service.getConfig(agentId, projectId);
			const next = [skillRefs[2], { type: 'skill' as const, id: 'new' }];

			await service.updateConfig(agentId, projectId, { ...config, skills: next }, user, {
				baseConfigHash: getAgentConfigHash(config),
				modifiedBy: 'user',
			});

			expect(refsService.replaceDraftRefs).toHaveBeenCalledWith(expect.anything(), next, {});
		});

		it('validates, saves and reports the effective refs, without the stale ids', async () => {
			const { service, agentRepository, skillRefs: refsService, telemetry } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgentWithSkillRefs());
			const config = await service.getConfig(agentId, projectId);
			const kept = skillRefs;
			refsService.effectiveDraftRefs.mockResolvedValue(kept);

			const result = await service.updateConfig(
				agentId,
				projectId,
				{ ...config, skills: [...kept, { type: 'skill' as const, id: 'stale' }] },
				user,
				{ baseConfigHash: getAgentConfigHash(config), modifiedBy: 'user' },
			);

			expect(refsService.replaceDraftRefs).not.toHaveBeenCalled();
			expect(result.config.skills).toEqual(kept);
			expect(telemetry.track).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT,
				expect.anything(),
			);
		});
	});

	describe('modification telemetry', () => {
		function modifiedEvent(telemetry: Mocked<TelemetryProxy>, entry: unknown) {
			return telemetry.track.mock.calls.find(([called]) => called === entry)?.[1];
		}

		const workerModel = { model: 'openai/gpt-5-mini', credential: '' };
		const settingsConfig = {
			...baseConfig,
			config: {
				maxIterations: 10,
				toolCallConcurrency: 4,
				promptCaching: { enabled: true, anthropic: { ttl: '5m' } },
				guardrails: {
					budget: {
						enabled: true,
						monthlyBudgetUsd: 100,
						alertThresholdPercent: 80,
						sessionCostCapUsd: 10,
					},
				},
			},
			memory: {
				enabled: true,
				storage: 'n8n',
				observationalMemory: {
					observerModel: { ...workerModel },
					reflectorModel: { ...workerModel },
				},
				episodicMemory: {
					enabled: true,
					credential: 'managed',
					reflectorModel: { ...workerModel },
				},
			},
			subAgents: {
				modelsByDifficulty: {
					low: { ...workerModel },
					medium: { ...workerModel },
					high: { ...workerModel },
				},
			},
		} satisfies AgentJsonConfig;
		const allChangedSettings: AgentConfigSetting[] = [
			'monthly_budget',
			'budget_alert',
			'session_cost_cap',
			'custom_model_routing',
			'memory_model',
			'cache_duration',
			'tool_concurrency',
			'max_iterations',
		];

		it.each<[AgentConfigSetting, string, string | number]>([
			['monthly_budget', 'config.guardrails.budget.monthlyBudgetUsd', 200],
			['budget_alert', 'config.guardrails.budget.alertThresholdPercent', 90],
			['session_cost_cap', 'config.guardrails.budget.sessionCostCapUsd', 20],
			['custom_model_routing', 'subAgents.modelsByDifficulty.low.model', 'openai/gpt-5'],
			['custom_model_routing', 'subAgents.modelsByDifficulty.medium.model', 'openai/gpt-5'],
			['custom_model_routing', 'subAgents.modelsByDifficulty.high.model', 'openai/gpt-5'],
			['memory_model', 'memory.observationalMemory.observerModel.model', 'openai/gpt-5'],
			['memory_model', 'memory.observationalMemory.reflectorModel.model', 'openai/gpt-5'],
			['memory_model', 'memory.episodicMemory.reflectorModel.model', 'openai/gpt-5'],
			['cache_duration', 'config.promptCaching.anthropic.ttl', '1h'],
			['tool_concurrency', 'config.toolCallConcurrency', 8],
			['max_iterations', 'config.maxIterations', 20],
		])('identifies %s changes at %s', (setting, path, value) => {
			const nextConfig = set(structuredClone(settingsConfig), path, value);

			expect(diffAgentConfigSettings(settingsConfig, nextConfig)).toEqual([setting]);
		});

		it.each([
			['adds', baseConfig, settingsConfig],
			['removes', settingsConfig, baseConfig],
		] as const)(
			'reports when a save %s stored settings in a fixed order',
			async (_operation, previous, next) => {
				const { service, agentRepository, telemetry } = makeService();
				const agent = makeAgent({ schema: previous });
				agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

				await service.updateConfig(agentId, projectId, next, user, {
					...fencedOn(agent),
					clearOmittedOptionalFields: true,
				});

				expect(modifiedEvent(telemetry, TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT)).toMatchObject({
					changed_settings: allChangedSettings,
					event_version: '3',
				});
			},
		);

		it('does not report omitted settings retained by the save merge', async () => {
			const { service, agentRepository, telemetry } = makeService();
			const agent = makeAgent({ schema: settingsConfig });
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			const result = await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, instructions: 'Escalate billing questions' },
				user,
				fencedOn(agent),
			);

			expect(result.config).toMatchObject({
				config: settingsConfig.config,
				memory: settingsConfig.memory,
				subAgents: settingsConfig.subAgents,
			});
			expect(modifiedEvent(telemetry, TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT)).toMatchObject({
				changed_parts: ['instructions'],
				changed_settings: [],
			});
		});

		it.each([
			['budget flag', ['config.guardrails.budget.enabled'], false],
			[
				'credentials',
				[
					'subAgents.modelsByDifficulty.low.credential',
					'subAgents.modelsByDifficulty.medium.credential',
					'subAgents.modelsByDifficulty.high.credential',
					'memory.observationalMemory.observerModel.credential',
					'memory.observationalMemory.reflectorModel.credential',
					'memory.episodicMemory.reflectorModel.credential',
				],
				'new-credential',
			],
		] as const)('does not report %s-only changes as settings', async (_kind, paths, value) => {
			const { service, agentRepository, credentialsService, telemetry } = makeService();
			const agent = makeAgent({ schema: settingsConfig });
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
			mockAccessibleCredentials(credentialsService, ['new-credential']);
			const nextConfig = structuredClone(settingsConfig);
			for (const path of paths) set(nextConfig, path, value);

			await service.updateConfig(agentId, projectId, nextConfig, user, fencedOn(agent));

			expect(modifiedEvent(telemetry, TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT)).toMatchObject({
				changed_settings: [],
			});
		});

		/** What `AgentsService.create` leaves behind: a row with nothing configured. */
		const blankConfig: AgentJsonConfig = {
			name: 'Support Agent',
			model: '',
			instructions: '',
		};

		it('reports the first configuration of a saved draft as a modification', async () => {
			const { service, agentRepository, telemetry } = makeService();
			const agent = makeAgent({ schema: blankConfig });
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			await service.updateConfig(agentId, projectId, { ...baseConfig }, user, fencedOn(agent));

			expect(modifiedEvent(telemetry, TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT)).toMatchObject({
				agent_id: agentId,
				project_id: projectId,
				user_id: user.id,
				event_version: '3',
				model: baseConfig.model,
			});
			expect(telemetry.track).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_CREATED_AGENT,
				expect.anything(),
			);
		});

		it('counts the stored skill refs in the modification event', async () => {
			const { service, agentRepository, telemetry } = makeService();
			const agent = makeAgent({
				schema: {
					...baseConfig,
					skills: [
						{ type: 'skill', id: 'refunds' },
						{ type: 'skill', id: 'billing' },
					],
				},
			});
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
			const config = composeStoredJsonConfig(agent);
			if (!config) throw new Error('Expected the agent to have a config');

			await service.updateConfig(
				agentId,
				projectId,
				{ ...config, instructions: 'Escalate billing questions' },
				user,
				fencedOn(agent),
			);

			expect(modifiedEvent(telemetry, TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT)).toMatchObject({
				skill_count: 2,
				changed_parts: ['instructions'],
			});
		});

		it('reports a save to an already-configured agent as a modification, not a second creation', async () => {
			const { service, agentRepository, telemetry } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());

			await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, instructions: 'Escalate billing questions' },
				user,
				byUser,
			);

			expect(modifiedEvent(telemetry, TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT)).toBeDefined();
			expect(telemetry.track).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_CREATED_AGENT,
				expect.anything(),
			);
		});

		it('reports a rename of an incomplete saved Agent as a modification', async () => {
			const { service, agentRepository, telemetry } = makeService();
			const agent = makeAgent({ schema: blankConfig });
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			await service.updateConfig(
				agentId,
				projectId,
				{ ...blankConfig, name: 'Renamed' },
				user,
				fencedOn(agent),
			);

			expect(telemetry.track).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_CREATED_AGENT,
				expect.anything(),
			);
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT,
				expect.anything(),
			);
		});

		it('reports clearing the last model and instructions as a modification with zero capability counts', async () => {
			const { service, agentRepository, telemetry } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());

			await service.updateConfig(agentId, projectId, { ...blankConfig }, user, byUser);

			expect(modifiedEvent(telemetry, TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT)).toEqual(
				expect.objectContaining({
					agent_id: agentId,
					capability_count: 0,
					capability_kinds: [],
					has_published_version: false,
				}),
			);
			expect(telemetry.track).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_CREATED_AGENT,
				expect.anything(),
			);
		});

		it('reports only the parts the save actually changed', async () => {
			const { service, agentRepository, telemetry } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());

			await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, instructions: 'Escalate billing questions' },
				user,
				byUser,
			);

			expect(modifiedEvent(telemetry, TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT)).toEqual(
				expect.objectContaining({
					agent_id: agentId,
					project_id: projectId,
					user_id: user.id,
					event_version: '3',
					changed_parts: ['instructions'],
					changed_settings: [],
					has_published_version: false,
				}),
			);
		});

		it.each([
			['user', TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT],
			['builder', TELEMETRY_EVENT.AGENTS.BUILDER_MODIFIED_AGENT],
		] as const)('reports a description-only %s save', async (modifiedBy, entry) => {
			const { service, agentRepository, telemetry } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());

			await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, description: 'Answers billing questions' },
				user,
				{ ...byUser, modifiedBy },
			);

			expect(modifiedEvent(telemetry, entry)).toEqual(
				expect.objectContaining({ agent_id: agentId, changed_parts: ['description'] }),
			);
		});

		it.each([
			['builder', TELEMETRY_EVENT.AGENTS.BUILDER_MODIFIED_AGENT],
			['mcp', TELEMETRY_EVENT.AGENTS.MCP_MODIFIED_AGENT],
		] as const)('routes a %s save to its own event', async (modifiedBy, entry) => {
			const { service, agentRepository, telemetry } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());

			await service.updateConfig(
				agentId,
				projectId,
				{
					...baseConfig,
					instructions: 'Escalate billing questions',
					config: { toolCallConcurrency: 8 },
				},
				user,
				{ ...byUser, modifiedBy },
			);

			expect(modifiedEvent(telemetry, entry)).toEqual(
				expect.objectContaining({ agent_id: agentId, changed_parts: ['instructions', 'config'] }),
			);
			expect(modifiedEvent(telemetry, entry)).not.toHaveProperty('changed_settings');
			expect(telemetry.track).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT,
				expect.anything(),
			);
		});

		it('reports the Assistant thread and run on a builder save inside a session', async () => {
			const { service, agentRepository, telemetry } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());

			await runInBuilderTelemetrySession(
				{ threadId: 'thread-1', runId: 'run-1' },
				async () =>
					await service.updateConfig(
						agentId,
						projectId,
						{ ...baseConfig, instructions: 'Escalate billing questions' },
						user,
						{ ...byUser, modifiedBy: 'builder' },
					),
			);

			expect(modifiedEvent(telemetry, TELEMETRY_EVENT.AGENTS.BUILDER_MODIFIED_AGENT)).toEqual(
				expect.objectContaining({ thread_id: 'thread-1', run_id: 'run-1' }),
			);
		});

		it('emits nothing when the submitted config matches what is stored', async () => {
			const { service, agentRepository, telemetry } = makeService();
			const agent = makeAgent({ schema: settingsConfig });
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			await service.updateConfig(
				agentId,
				projectId,
				structuredClone(settingsConfig),
				user,
				fencedOn(agent),
			);

			expect(telemetry.track).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT,
				expect.anything(),
			);
		});

		it('emits nothing when the save fails', async () => {
			const { service, agentRepository, telemetry } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			agentRepository.saveDraftFenced.mockRejectedValue(new Error('db down'));

			await expect(
				service.updateConfig(
					agentId,
					projectId,
					{ ...baseConfig, config: { toolCallConcurrency: 8 } },
					user,
					byUser,
				),
			).rejects.toThrow('db down');

			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('keeps a committed setting change when telemetry fails', async () => {
			const { service, agentRepository, telemetry, eventService } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			agentRepository.saveDraftFenced.mockImplementation(async () => {
				expect(telemetry.track).not.toHaveBeenCalled();
				return true;
			});
			telemetry.track.mockImplementation(() => {
				throw new Error('Telemetry unavailable');
			});

			const result = await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, config: { toolCallConcurrency: 8 } },
				user,
				byUser,
			);

			expect(result.config.config?.toolCallConcurrency).toBe(8);
			expect(eventService.emit).toHaveBeenCalledWith('agent-saved', { agentId });
			expect(modifiedEvent(telemetry, TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT)).toMatchObject({
				changed_settings: ['tool_concurrency'],
			});
		});

		it('reports a published agent as having a live version', async () => {
			const { service, agentRepository, telemetry } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({ activeVersionId: 'published-v1' }),
			);

			await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, instructions: 'Escalate billing questions' },
				user,
				byUser,
			);

			expect(modifiedEvent(telemetry, TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT)).toMatchObject({
				has_published_version: true,
			});
		});

		it('counts an MCP server as its own capability rather than as a tool', async () => {
			const { service, agentRepository, telemetry } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({ tools: storedCustomTool }),
			);

			await service.updateConfig(
				agentId,
				projectId,
				{
					...baseConfig,
					tools: [{ type: 'custom', id: 'tool_1' }],
					mcpServers: [
						{
							name: 'github',
							url: 'https://example.com/mcp',
							transport: 'streamableHttp',
							authentication: 'none',
						},
					],
				} as unknown as AgentJsonConfig,
				user,
				byUser,
			);

			expect(modifiedEvent(telemetry, TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT)).toMatchObject({
				changed_parts: ['tools', 'mcpServers'],
				tool_count: 1,
				mcp_server_count: 1,
				capability_count: 2,
				capability_kinds: ['mcpServer', 'tool'],
				tool_types: ['custom', 'mcp'],
			});
		});

		it('reports a model credential switch, which no longer rides along on the model part', async () => {
			const { service, agentRepository, credentialsService, telemetry } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			mockAccessibleCredentials(credentialsService, ['own-key']);

			await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, credential: 'own-key' },
				user,
				byUser,
			);

			expect(modifiedEvent(telemetry, TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT)).toMatchObject({
				changed_parts: ['credential'],
			});
		});

		it('reports a web-search toggle as config and providerTools parts', async () => {
			const { service, agentRepository, telemetry } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());

			await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, config: { webSearch: { enabled: true } } } as unknown as AgentJsonConfig,
				user,
				byUser,
			);

			expect(modifiedEvent(telemetry, TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT)).toMatchObject({
				changed_parts: ['config', 'providerTools'],
			});
		});

		it('reports a providerTools-only change', async () => {
			const { service, agentRepository, telemetry } = makeService();
			const agent = makeAgent({
				schema: {
					...baseConfig,
					config: { webSearch: { enabled: true } },
					providerTools: { 'anthropic.web_search': { maxUses: 5 } },
				},
			});
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			await service.updateConfig(
				agentId,
				projectId,
				{
					...baseConfig,
					config: { webSearch: { enabled: true } },
					providerTools: { 'anthropic.web_search': { maxUses: 10 } },
				} as unknown as AgentJsonConfig,
				user,
				fencedOn(agent),
			);

			expect(modifiedEvent(telemetry, TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT)).toMatchObject({
				changed_parts: ['providerTools'],
			});
		});

		it('reports a channel change as a trigger part', async () => {
			const { service, agentRepository, credentialsService, telemetry } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			mockAccessibleCredentials(credentialsService, ['slack-cred']);

			await service.updateConfig(
				agentId,
				projectId,
				{ ...baseConfig, integrations: [{ type: 'slack', credentialId: 'slack-cred' }] },
				user,
				byUser,
			);

			expect(modifiedEvent(telemetry, TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT)).toMatchObject({
				changed_parts: ['triggers'],
				trigger_count: 1,
			});
		});
	});
	describe('credential usage on save', () => {
		const member = { id: 'user-1', role: GLOBAL_MEMBER_ROLE } as User;
		const server = {
			name: 'docs',
			url: 'https://mcp.example.test/mcp',
			transport: 'streamableHttp',
			authentication: 'headerAuth',
			credential: 'credential-1',
		} as const;
		const withServer = (entry: object = server): AgentJsonConfig =>
			({ ...baseConfig, mcpServers: [entry] }) as AgentJsonConfig;

		/** The user can read `credential-1`; `connect` and `isGlobal` decide its use. */
		function setup(grant: { connect: boolean; isGlobal?: boolean }, stored = baseConfig) {
			const context = makeService();
			const agent = makeAgent({ schema: stored });
			context.agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
			context.credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
				{ id: 'credential-1', name: 'Header', type: 'httpHeaderAuth' },
			] as never);
			context.credentialsFinderService.findCredentialForUser.mockImplementation(
				async (id, _user, scopes) =>
					scopes.includes('credential:connect') && !grant.connect
						? null
						: ({ id, isGlobal: grant.isGlobal ?? false, isResolvable: false } as never),
			);
			return { ...context, options: fencedOn(agent) };
		}

		it('rejects a new credential that the user can only read', async () => {
			const { service, agentRepository, options } = setup({ connect: false });

			await expect(
				service.updateConfig(agentId, projectId, withServer(), member, options),
			).rejects.toThrow('Credential "credential-1" is missing or inaccessible.');
			expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
		});

		it('rejects a changed entry that holds a credential the user can only read', async () => {
			const { service, options } = setup({ connect: false }, withServer());

			await expect(
				service.updateConfig(
					agentId,
					projectId,
					withServer({ ...server, url: 'https://other.example.test/mcp' }),
					member,
					options,
				),
			).rejects.toThrow('Credential "credential-1" is missing or inaccessible.');
		});

		it('keeps an unchanged credential that the user can only read', async () => {
			const { service, options } = setup({ connect: false }, withServer());

			const result = await service.updateConfig(
				agentId,
				projectId,
				{ ...withServer(), instructions: 'Updated instructions' },
				member,
				options,
			);

			expect(result.config.mcpServers?.[0]?.credential).toBe('credential-1');
		});

		it('keeps an unchanged credential in a stored entry that omits default fields', async () => {
			const { url, name, authentication, credential } = server;
			const { service, options } = setup(
				{ connect: false },
				withServer({ name, url, authentication, credential }),
			);

			const result = await service.updateConfig(
				agentId,
				projectId,
				{ ...withServer(), instructions: 'Updated instructions' },
				member,
				options,
			);

			expect(result.config.mcpServers?.[0]?.credential).toBe('credential-1');
		});

		it('accepts a new credential that the user can connect', async () => {
			const { service, options } = setup({ connect: true });

			const result = await service.updateConfig(agentId, projectId, withServer(), member, options);

			expect(result.config.mcpServers?.[0]?.credential).toBe('credential-1');
		});

		it('accepts a new global credential that the user can read', async () => {
			const { service, options } = setup({ connect: false, isGlobal: true });

			const result = await service.updateConfig(agentId, projectId, withServer(), member, options);

			expect(result.config.mcpServers?.[0]?.credential).toBe('credential-1');
		});

		it('rejects a new credential that the user can only read in a complete definition', async () => {
			const { configPreparation } = setup({ connect: false });
			const definition: CompleteAgentDefinition = {
				name: baseConfig.name,
				config: withServer(),
				tools: {},
				tasks: new Map(),
			};
			vi.spyOn(configPreparation, 'validateDefinition').mockResolvedValue(definition);

			await expect(
				configPreparation.prepareDefinition(agentId, definition, projectId, member),
			).rejects.toThrow('Credential "credential-1" is missing or inaccessible.');
		});

		it('preserves another editor personal credentials when a co-editor saves unrelated edits', async () => {
			const stored: AgentJsonConfig = {
				...baseConfig,
				credential: 'alice-personal-model',
				mcpServers: [{ ...server, credential: 'alice-personal-mcp' }],
				integrations: [{ type: 'slack', credentialId: 'alice-personal-slack' }],
			};
			const context = makeService();
			const { integrations, ...storedSchema } = stored;
			const agent = makeAgent({ schema: storedSchema, integrations });
			context.agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
			// Co-editor cannot list Alice's personal credentials.
			context.credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);
			context.credentialsFinderService.findCredentialForUser.mockResolvedValue(null);

			const result = await context.service.updateConfig(
				agentId,
				projectId,
				{ ...stored, instructions: 'Edited by co-editor' },
				member,
				fencedOn(agent),
			);

			expect(result.config.credential).toBe('alice-personal-model');
			expect(result.config.mcpServers?.[0]?.credential).toBe('alice-personal-mcp');
			expect(result.config.integrations?.[0]?.credentialId).toBe('alice-personal-slack');
		});

		it('clears another editor personal credential when a co-editor modifies its entry', async () => {
			const stored = withServer({ ...server, credential: 'alice-personal-mcp' });
			const context = makeService();
			const agent = makeAgent({ schema: stored });
			context.agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
			context.credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);
			context.credentialsFinderService.findCredentialForUser.mockResolvedValue(null);

			const result = await context.service.updateConfig(
				agentId,
				projectId,
				withServer({
					...server,
					url: 'https://other.example.test/mcp',
					credential: 'alice-personal-mcp',
				}),
				member,
				fencedOn(agent),
			);

			expect(result.config.mcpServers?.[0]?.credential).toBe('');
		});

		it('preserves unchanged inaccessible personal credentials in prepareDefinition and rejects modified ones', async () => {
			const stored = withServer({ ...server, credential: 'alice-personal-mcp' });
			const context = makeService();
			context.credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);
			context.credentialsFinderService.findCredentialForUser.mockResolvedValue(null);

			const unchangedDef: CompleteAgentDefinition = {
				name: baseConfig.name,
				config: { ...stored, instructions: 'Co-editor change' },
				tools: {},
				tasks: new Map(),
			};
			vi.spyOn(context.configPreparation, 'validateDefinition').mockResolvedValueOnce(unchangedDef);

			const prepared = await context.configPreparation.prepareDefinition(
				agentId,
				unchangedDef,
				projectId,
				member,
				{},
				stored,
			);
			expect(prepared.definition.config?.mcpServers?.[0]?.credential).toBe('alice-personal-mcp');

			const modifiedDef: CompleteAgentDefinition = {
				name: baseConfig.name,
				config: withServer({
					...server,
					url: 'https://other.example.test/mcp',
					credential: 'alice-personal-mcp',
				}),
				tools: {},
				tasks: new Map(),
			};
			vi.spyOn(context.configPreparation, 'validateDefinition').mockResolvedValueOnce(modifiedDef);

			await expect(
				context.configPreparation.prepareDefinition(
					agentId,
					modifiedDef,
					projectId,
					member,
					{},
					stored,
				),
			).rejects.toThrow(
				'Credential "alice-personal-mcp" at mcpServers.0.credential is missing or inaccessible.',
			);
		});
	});

	describe('skill version pinning telemetry', () => {
		const pinV1 = '11111111-1111-4111-8111-111111111111';
		const pinV2 = '22222222-2222-4222-8222-222222222222';

		it('records explicit version changes once after commit, forwards draft pin state, and avoids extra draft ref reads', async () => {
			const { service, agentRepository, skillRefs, skillVersionTelemetry, telemetry } =
				makeService();
			const startSkills: NonNullable<AgentJsonConfig['skills']> = [
				{ type: 'skill', id: 'skill-1' },
				{ type: 'skill', id: 'skill-2', versionId: pinV1 },
			];
			const nextSkills: NonNullable<AgentJsonConfig['skills']> = [
				{ type: 'skill', id: 'skill-1', versionId: pinV2 },
				{ type: 'skill', id: 'skill-2' },
			];
			const draftPinState = {
				draft_skill_count: 2,
				draft_pinned_skill_count: 1,
				draft_outdated_pinned_skill_count: 1,
			};
			const agent = makeAgent({ schema: { ...baseConfig, skills: startSkills } });
			skillRefs.draftRefs.set(agentId, startSkills);
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
			skillVersionTelemetry.recordVersionChanges.mockResolvedValueOnce(draftPinState);

			await service.updateConfig(agentId, projectId, { ...baseConfig, skills: nextSkills }, user, {
				...fencedOn(agent),
				modifiedBy: 'mcp',
			});

			expect(skillVersionTelemetry.recordVersionChanges).toHaveBeenCalledTimes(1);
			expect(skillVersionTelemetry.recordVersionChanges).toHaveBeenCalledWith({
				agentId,
				projectId,
				userId: user.id,
				surface: 'mcp',
				origin: 'explicit',
				previousSkillRefs: startSkills,
				nextSkillRefs: nextSkills,
			});
			expect(skillVersionTelemetry.collectDraftSkillPinState).not.toHaveBeenCalled();
			expect(skillRefs.refsForDraft).toHaveBeenCalledTimes(2);
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.MCP_MODIFIED_AGENT,
				expect.objectContaining(draftPinState),
			);
		});

		it('emits nothing for failed or unchanged pin requests', async () => {
			const { service, agentRepository, skillRefs, skillVersionTelemetry, telemetry } =
				makeService();
			const pinnedConfig: AgentJsonConfig = {
				...baseConfig,
				skills: [{ type: 'skill', id: 'skill-1', versionId: pinV1 }],
			};
			const agent = makeAgent({ schema: pinnedConfig, versionId: 'v1' });
			skillRefs.draftRefs.set(agentId, pinnedConfig.skills!);
			agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

			// Unchanged request
			await service.updateConfig(agentId, projectId, pinnedConfig, user, fencedOn(agent));
			expect(skillVersionTelemetry.recordVersionChanges).not.toHaveBeenCalled();
			expect(telemetry.track).not.toHaveBeenCalled();

			// Failed request (persistence fails inside transaction)
			skillRefs.replaceDraftRefs.mockRejectedValueOnce(new Error('invalid pin'));
			await expect(
				service.updateConfig(
					agentId,
					projectId,
					{ ...baseConfig, skills: [{ type: 'skill', id: 'skill-1', versionId: pinV2 }] },
					user,
					fencedOn(agent),
				),
			).rejects.toThrow('invalid pin');
			expect(skillVersionTelemetry.recordVersionChanges).not.toHaveBeenCalled();
			expect(telemetry.track).not.toHaveBeenCalled();
		});
	});
});
