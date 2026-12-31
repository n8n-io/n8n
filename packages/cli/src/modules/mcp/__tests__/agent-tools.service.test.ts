import type { AgentDefinitionService } from '@/modules/agents/agent-definition.service';
import { zodToJsonSchema } from '@n8n/ai-utilities/json-schema';
import { z } from 'zod';
import { APPROVAL_RESUME_SCHEMA } from '@n8n/agents/tool';
import type { AgentJsonConfig, AgentPublishHistoryItemDto } from '@n8n/api-types';
import {
	CredentialsFinderService,
	type EventService,
	NodeTypesProxy,
	ProjectScopeService,
	UrlService,
	TelemetryProxy,
} from '@n8n/backend-services';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import { OutboundHttp } from '@n8n/backend-network';
import {
	GLOBAL_MEMBER_ROLE,
	type CredentialsRepository,
	type OperationContext,
	User,
	type WorkflowRepository,
	type TransactionRunner,
} from '@n8n/db';
import type { SecurityContext } from '@n8n/permissions';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { InstanceSettings } from 'n8n-core';

vi.mock('@/permissions.ee/check-access', () => ({
	userHasScopes: vi.fn(),
}));

vi.mock('@n8n/agents', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/agents')>()),
	fetchProviderCatalog: vi.fn().mockResolvedValue({
		openai: { id: 'openai', name: 'OpenAI', models: { 'gpt-a': {}, 'gpt-b': {} } },
		'not-offered': { id: 'not-offered', name: 'Not Offered', models: { x: {} } },
	}),
}));

const { listMcpServerToolsMock } = vi.hoisted(() => ({ listMcpServerToolsMock: vi.fn() }));
vi.mock('@/modules/agents/json-config/mcp-client-factory', () => ({
	listMcpServerTools: listMcpServerToolsMock,
}));

import { CredentialsService } from '@/credentials/credentials.service';
import { ConflictError, OperationalError } from '@n8n/errors';

import { SkillNameTakenError } from '@/modules/skills';
import { AgentConfigPreparationService } from '@/modules/agents/agent-config-preparation.service';
import { AgentConfigService } from '@/modules/agents/agent-config.service';
import type { AgentSessionDetail } from '@/modules/agents/agent-context.contracts';
import { AgentContextService } from '@/modules/agents/agent-context.service';
import { AgentCustomToolsService } from '@/modules/agents/agent-custom-tools.service';
import { AgentIntegrationManagementService } from '@/modules/agents/agent-integration-management.service';
import { AgentIntegrationPersistenceService } from '@/modules/agents/agent-integration-persistence.service';
import { AgentModelCatalogService } from '@/modules/agents/agent-model-catalog.service';
import { AgentModificationTelemetryService } from '@/modules/agents/agent-modification-telemetry.service';
import { AgentPublishService } from '@/modules/agents/agent-publish.service';
import { AgentSaveCompletionService } from '@/modules/agents/agent-save-completion.service';
import type { AgentSkillVersionTelemetryService } from '@/modules/agents/agent-skill-version-telemetry.service';
import type { AgentSetupCompletionService } from '@/modules/agents/agent-setup-completion.service';
import { AgentSkillsService } from '@/modules/agents/agent-skills.service';
import type { AgentUpdateBroadcaster } from '@/modules/agents/agent-update-broadcaster';
import { AgentTaskService } from '@/modules/agents/agent-task.service';
import {
	AgentTestRunService,
	InvalidAgentTestRunCheckpointError,
} from '@/modules/agents/agent-test-run.service';
import { AgentValidationService } from '@/modules/agents/agent-validation.service';
import { AgentsService } from '@/modules/agents/agents.service';
import { AttachableWorkflowsService } from '@/modules/agents/attachable-workflows.service';
import type { ProjectAgent } from '@/modules/agents/entities/agent.entity';
import { SlackManagedSetupService } from '@/modules/agents/integrations/platforms/slack/slack-managed-setup.service';
import { SlackManualSetupService } from '@/modules/agents/integrations/platforms/slack/slack-manual-setup.service';
import type { NodeToolAiGatewayService } from '@/modules/agents/json-config/node-tool-ai-gateway.service';
import type { AgentTaskRepository } from '@/modules/agents/repositories/agent-task.repository';
import type { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { AgentSecureRuntime } from '@/modules/agents/runtime/agent-secure-runtime';
import { getAgentConfigHash, getAgentSkillHash } from '@/modules/agents/utils/agent-config-hash';
import type { ChatIntegrationRegistry } from '@/modules/agents/integrations/agent-chat-integration';
import { GatewayActionsFlagGate } from '@/services/gateway-actions-flag-gate';
import { SharedPersonalCredentialsFlagGate } from '@/services/shared-personal-credentials-flag-gate';
import { McpRegistryService } from '@/modules/mcp-registry/registry/mcp-registry.service';
import type { RegisterToolFn } from '@/modules/mcp/mcp.types';
import { OauthService } from '@/oauth/oauth.service';
import { userHasScopes } from '@/permissions.ee/check-access';

import { AGENT_TOOLS, TOOLS_BY_SCOPE } from '../mcp-scopes';
import { USER_CALLED_MCP_TOOL_EVENT } from '../mcp.constants';
import { McpAgentSlackSetup } from '../tools/agents/agent-slack-setup';
import { McpAgentToolsService } from '../tools/agents/agent-tools.service';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { AgentPolicyService } from '@/modules/agents/agent-policy.service';
import {
	createAgentSkillRefsService,
	storedAgentConfig,
} from '../../agents/__tests__/test-utils/stored-agent-config';
import type { CustomFieldValuesProxyService } from '@/services/custom-field-values-proxy.service';

const userHasScopesMock = userHasScopes as Mock;

type ToolResult = {
	content: Array<{ type: string; text: string }>;
	structuredContent: Record<string, unknown>;
	isError?: boolean;
};

type RegisteredTool = {
	config: {
		description?: string;
		annotations?: Record<string, unknown>;
		inputSchema?: z.ZodType | z.ZodRawShape;
	};
	handler: (input: Record<string, unknown>, extra: { signal: AbortSignal }) => Promise<ToolResult>;
};

const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });

const baseConfig: AgentJsonConfig = {
	name: 'My Agent',
	model: 'anthropic/claude',
	instructions: 'Help out.',
	tools: [],
	skills: [],
};

// What configFromEntity(agentEntity()) composes: schema + integrations.
const composedConfig: AgentJsonConfig = { ...baseConfig, integrations: [] };
const standardApprovalResumeSchema = zodToJsonSchema(APPROVAL_RESUME_SCHEMA);
const approvalSuspension = (
	runId: string,
	toolCallId: string,
	toolName: string,
	args: Record<string, unknown>,
) => ({
	runId,
	toolCallId,
	toolName,
	input: args,
	suspendPayload: { type: 'approval', toolName, args },
	resumeSchema: standardApprovalResumeSchema,
});

const agentEntity = (overrides: Record<string, unknown> = {}): ProjectAgent =>
	({
		id: 'agent-1',
		name: 'My Agent',
		projectId: 'project-1',
		versionId: 'v1',
		activeVersionId: null,
		availableInMCP: true,
		createdAt: new Date('2026-01-01T00:00:00.000Z'),
		updatedAt: new Date('2026-01-02T00:00:00.000Z'),
		schema: baseConfig,
		integrations: [],
		...overrides,
	}) as unknown as ProjectAgent;

describe('McpAgentToolsService', () => {
	// One fake skill refs seam for the MCP service and the services it writes through.
	const agentSkillRefs = createAgentSkillRefsService();
	const telemetry = mockInstance(TelemetryProxy);
	const credentialsService = mockInstance(CredentialsService);
	const agentsService = mockInstance(AgentsService);
	const agentConfigService = mockInstance(AgentConfigService);
	const agentContextService = mockInstance(AgentContextService);
	const agentValidationService = mockInstance(AgentValidationService);
	const agentPublishService = mockInstance(AgentPublishService);
	const agentSkillsService = mockInstance(AgentSkillsService);
	const agentTaskService = mockInstance(AgentTaskService);
	const agentTestRunService = mockInstance(AgentTestRunService);
	const agentCustomToolsService = mockInstance(AgentCustomToolsService);
	const agentSecureRuntime = mockInstance(AgentSecureRuntime);
	const integrationPersistenceService = mockInstance(AgentIntegrationPersistenceService);
	const integrationManagementService = mockInstance(AgentIntegrationManagementService);
	const agentModelCatalogService = mockInstance(AgentModelCatalogService);
	const mcpRegistryService = mockInstance(McpRegistryService);
	const outboundHttp = mockInstance(OutboundHttp);
	const urlService = mockInstance(UrlService);
	const projectScopeService = mockInstance(ProjectScopeService);
	const slackManagedSetup = mockInstance(SlackManagedSetupService);
	const slackManualSetup = mockInstance(SlackManualSetupService);
	const credentialsFinderService = mockInstance(CredentialsFinderService);
	const gatewayActionsFlagGate = mockInstance(GatewayActionsFlagGate);
	const sharedPersonalCredentialsFlagGateMock = mockInstance(SharedPersonalCredentialsFlagGate);

	function enabledSharedPersonalCredentialsFlagGate(): SharedPersonalCredentialsFlagGate {
		const gate = mock<SharedPersonalCredentialsFlagGate>();
		gate.isEnabled.mockResolvedValue(true);
		return gate;
	}

	const slackManifest = {
		settings: {
			event_subscriptions: {
				request_url: 'https://n8n.test/rest/projects/project-1/agents/v2/agent-1/webhooks/slack',
			},
		},
	};

	const service = new McpAgentToolsService(
		telemetry,
		credentialsService,
		agentsService,
		agentConfigService,
		agentContextService,
		agentValidationService,
		agentPublishService,
		agentSkillsService,
		agentTaskService,
		agentTestRunService,
		agentCustomToolsService,
		agentSecureRuntime,
		integrationPersistenceService,
		integrationManagementService,
		agentModelCatalogService,
		mockInstance(AttachableWorkflowsService),
		mcpRegistryService,
		mockInstance(NodeTypesProxy),
		mockInstance(OauthService),
		outboundHttp,
		urlService,
		projectScopeService,
		new McpAgentSlackSetup(slackManagedSetup, slackManualSetup, mockLogger()),
		agentSkillRefs,
		credentialsFinderService,
		gatewayActionsFlagGate,
	);

	let tools: Map<string, RegisteredTool>;
	let registerResource: Mock;

	beforeEach(() => {
		agentSkillRefs.draftRefs.clear();
		vi.clearAllMocks();
		userHasScopesMock.mockResolvedValue(true);
		gatewayActionsFlagGate.isEnabled.mockResolvedValue(false);
		sharedPersonalCredentialsFlagGateMock.isEnabled.mockResolvedValue(true);
		agentsService.findByIdForUser.mockResolvedValue(agentEntity());
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([] as never);
		urlService.getInstanceBaseUrl.mockReturnValue('https://n8n.test');
		projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
		slackManagedSetup.isAppConfiguredForAgent.mockResolvedValue(false);
		slackManualSetup.getManifest.mockResolvedValue({ manifest: slackManifest } as never);

		tools = new Map();
		registerResource = vi.fn();
		const registerTool: RegisterToolFn = (tool) => {
			tools.set(tool.name, {
				config: tool.config,
				handler: tool.handler as unknown as RegisteredTool['handler'],
			});
		};
		service.registerTools(registerTool, registerResource, user);
	});

	const callTool = async (
		name: string,
		input: Record<string, unknown>,
		signal: AbortSignal = new AbortController().signal,
	): Promise<ToolResult> => {
		const tool = tools.get(name);
		if (!tool) throw new Error(`Tool "${name}" is not registered`);
		return await tool.handler(input, { signal });
	};

	const useRealCustomToolPersistence = (agent: ProjectAgent) => {
		const agentRepository = mock<AgentRepository>();
		const lifecycleTelemetry = mock<TelemetryProxy>();
		const modificationTelemetry = new AgentModificationTelemetryService(
			lifecycleTelemetry,
			mock<InstanceSettings>(),
			// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
			mock<EventService>(),
			// EOF Experiment cleanup
			mock<CredentialsRepository>(),
		);
		const localCredentialsService = mock<CredentialsService>();
		const workflowRepository = mock<WorkflowRepository>();
		const agentTaskRepository = mock<AgentTaskRepository>();

		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		agentRepository.saveDraftFenced.mockResolvedValue(true);
		localCredentialsService.findAllCredentialIdsForProject.mockResolvedValue([]);
		localCredentialsService.findAllGlobalCredentialIds.mockResolvedValue([]);
		localCredentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);
		workflowRepository.find.mockResolvedValue([]);
		agentTaskRepository.findByAgentId.mockResolvedValue([]);
		agentsService.findByIdForUser.mockResolvedValue(agent);

		const agentUpdateBroadcaster = mock<AgentUpdateBroadcaster>();
		const skillVersionTelemetry = mock<AgentSkillVersionTelemetryService>();
		const saveCompletion = new AgentSaveCompletionService(
			mock<EventService>(),
			agentUpdateBroadcaster,
			modificationTelemetry,
			skillVersionTelemetry,
		);
		const transactionRunner = mock<TransactionRunner>();
		transactionRunner.run.mockImplementation(async (ctx, fn) => await fn(ctx));
		const customToolsService = new AgentCustomToolsService(
			mockLogger(),
			agentRepository,
			saveCompletion,
			agentSkillRefs,
			mock<AgentDefinitionService>(),
			transactionRunner,
		);
		const configService = new AgentConfigService(
			mockLogger(),
			agentRepository,
			agentTaskRepository,
			new AgentConfigPreparationService(
				localCredentialsService,
				workflowRepository,
				mock<NodeToolAiGatewayService>(),
				agentRepository,
				agentTaskRepository,
				agentSkillRefs,
				new AgentPolicyService(new PolicyEnforcementService(), mock<AgentRepository>()),
				mock<CredentialsFinderService>({
					findCredentialForUser: async (id: string) => ({ id }) as never,
				}),
				enabledSharedPersonalCredentialsFlagGate(),
			),
			mock<AgentSetupCompletionService>(),
			transactionRunner,
			saveCompletion,
			agentSkillRefs,
			mock<ChatIntegrationRegistry>(),
			mock<AgentDefinitionService>(),
			skillVersionTelemetry,
			mock<CustomFieldValuesProxyService>(),
		);
		agentCustomToolsService.buildCustomTool.mockImplementation(
			async (agentId, projectId, code, descriptor, context, options) =>
				await customToolsService.buildCustomTool(
					agentId,
					projectId,
					code,
					descriptor,
					context,
					options,
				),
		);
		agentConfigService.updateConfig.mockImplementation(
			async (agentId, projectId, config, actor, options) =>
				await configService.updateConfig(agentId, projectId, config, actor, options),
		);

		return lifecycleTelemetry;
	};

	describe('registerTools', () => {
		it('registers all agent tools and the reference resource', () => {
			expect([...tools.keys()].sort()).toEqual(
				[
					'archive_agent',
					'call_agent',
					'create_agent',
					'move_agent',
					'discover_agent_assets',
					'get_agent',
					'get_agent_builder_reference',
					'get_agent_session',
					'list_agent_sessions',
					'list_agent_versions',
					'mutate_agent',
					'publish_agent',
					'revert_agent',
					'search_agents',
					'unpublish_agent',
					'update_agent_integration',
					'validate_agent',
					'verify_agent_mcp_server',
				].sort(),
			);
			expect(registerResource).toHaveBeenCalledWith(
				expect.objectContaining({
					name: 'agent-builder-reference',
					uri: 'n8n://agents/reference',
					config: expect.any(Object),
					read: expect.any(Function),
				}),
			);
		});

		it('matches AGENT_TOOLS in the scope map (drift guard)', () => {
			expect(new Set(tools.keys())).toEqual(new Set(AGENT_TOOLS));
		});

		it('tells the client how to find and attach an existing skill', async () => {
			const result = await callTool('get_agent_builder_reference', {});
			const { guide } = result.structuredContent as { guide: string };

			expect(guide).toContain('search_n8n_skills');
			expect(TOOLS_BY_SCOPE['skill:read']).toContain('search_n8n_skills');
			expect(guide).toContain('## Reuse existing skills');
		});

		const registerFiltered = (allowedToolNames?: Set<string>) => {
			const filteredTools = new Map<string, RegisteredTool>();
			const resource = vi.fn();
			const registerTool: RegisterToolFn = (tool) => {
				filteredTools.set(tool.name, {
					config: tool.config,
					handler: tool.handler as unknown as RegisteredTool['handler'],
				});
			};
			service.registerTools(registerTool, resource, user, allowedToolNames);
			return { tools: filteredTools, resource };
		};

		it('registers only the tools allowed by the granted scopes', () => {
			const allowed = new Set<string>(TOOLS_BY_SCOPE['agent:read']);
			const { tools: filteredTools, resource } = registerFiltered(allowed);

			expect(new Set(filteredTools.keys())).toEqual(allowed);
			expect(resource).toHaveBeenCalledTimes(1);
		});

		it('validates without suggesting an unavailable call_agent tool', async () => {
			agentConfigService.validateConfig.mockResolvedValue({ valid: true, config: baseConfig });
			agentValidationService.validateLoadedAgentConfiguration.mockResolvedValue({
				status: 'valid',
				issues: [],
			} as never);
			const { tools: filteredTools } = registerFiltered(
				new Set<string>(TOOLS_BY_SCOPE['agent:read']),
			);
			const validateAgent = filteredTools.get('validate_agent');
			if (!validateAgent) throw new Error('validate_agent is not registered');

			const result = await validateAgent.handler(
				{ agentId: 'agent-1' },
				{ signal: new AbortController().signal },
			);

			expect(result.structuredContent).toEqual({
				ok: true,
				valid: true,
				errors: [],
				missing: [],
				url: 'https://n8n.test/projects/project-1/agents/agent-1',
			});
			expect(userHasScopesMock).not.toHaveBeenCalledWith(user, ['agent:execute'], false, {
				projectId: 'project-1',
			});
		});

		it('registers no tools and no resource for an empty allow-list', () => {
			const { tools: filteredTools, resource } = registerFiltered(new Set());

			expect(filteredTools.size).toBe(0);
			expect(resource).not.toHaveBeenCalled();
		});

		it('skips the reference resource when the reference tool is out of scope', () => {
			const { tools: filteredTools, resource } = registerFiltered(new Set(['search_agents']));

			expect([...filteredTools.keys()]).toEqual(['search_agents']);
			expect(resource).not.toHaveBeenCalled();
		});
	});

	describe('scope enforcement', () => {
		const identity = { agentId: 'agent-1' };

		test.each<[string, string, Record<string, unknown>]>([
			['search_agents', 'agent:list', { projectId: 'project-1' }],
			['get_agent', 'agent:read', identity],
			['create_agent', 'agent:create', { projectId: 'project-1', name: 'My Agent' }],
			[
				'mutate_agent',
				'agent:update',
				{
					...identity,
					baseConfigHash: 'hash',
					operation: { type: 'config.replace', config: {} },
				},
			],
			['validate_agent', 'agent:read', identity],
			['call_agent', 'agent:execute', { ...identity, request: { type: 'message', message: 'Hi' } }],
			['publish_agent', 'agent:publish', identity],
			['unpublish_agent', 'agent:unpublish', identity],
			['revert_agent', 'agent:update', identity],
			['list_agent_versions', 'agent:read', identity],
			['list_agent_sessions', 'agent:read', identity],
			['get_agent_session', 'agent:read', { ...identity, sessionId: 'session-1' }],
			['archive_agent', 'agent:delete', identity],
			['discover_agent_assets', 'agent:read', { projectId: 'project-1', kind: 'models' }],
			[
				'verify_agent_mcp_server',
				'agent:read',
				{
					projectId: 'project-1',
					name: 'srv',
					url: 'https://mcp.test',
					transport: 'streamableHttp',
					authentication: 'none',
				},
			],
			[
				'update_agent_integration',
				'agent:update',
				{ ...identity, action: 'connect', type: 'slack', credentialId: 'cred-1' },
			],
		])('%s denies access without the %s scope', async (toolName, scope, input) => {
			userHasScopesMock.mockResolvedValue(false);

			const result = await callTool(toolName, input);

			expect(userHasScopesMock).toHaveBeenCalledWith(user, [scope], false, {
				projectId: 'project-1',
			});
			expect(result.isError).toBe(true);
			expect(result.structuredContent).toEqual({
				ok: false,
				code: 'agent_tool_error',
				error: 'You do not have permission to access agents in this project.',
			});
		});
	});

	describe('availableInMCP enforcement', () => {
		const identity = { projectId: 'project-1', agentId: 'agent-1' };

		test.each<[string, Record<string, unknown>]>([
			['get_agent', identity],
			[
				'mutate_agent',
				{ ...identity, baseConfigHash: 'hash', operation: { type: 'config.replace', config: {} } },
			],
			['validate_agent', identity],
			['call_agent', { ...identity, request: { type: 'message', message: 'Hi' } }],
			['publish_agent', identity],
			['unpublish_agent', identity],
			['revert_agent', identity],
			['list_agent_versions', identity],
			['list_agent_sessions', identity],
			['get_agent_session', { ...identity, sessionId: 'session-1' }],
			['archive_agent', identity],
			[
				'update_agent_integration',
				{ ...identity, action: 'disconnect', type: 'slack', credentialId: 'cred-1' },
			],
		])('%s refuses an agent that is not available in MCP', async (toolName, input) => {
			agentsService.findByIdForUser.mockResolvedValue(agentEntity({ availableInMCP: false }));

			const result = await callTool(toolName, input);

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error: expect.stringContaining('not available in MCP'),
			});
		});
	});

	describe('mutate_agent', () => {
		const mutateInput = (operation: Record<string, unknown>, baseConfigHash?: string) => ({
			projectId: 'project-1',
			agentId: 'agent-1',
			baseConfigHash: baseConfigHash ?? getAgentConfigHash(composedConfig),
			operation,
		});

		it('rejects a stale baseConfigHash without applying the mutation', async () => {
			const result = await callTool(
				'mutate_agent',
				mutateInput({ type: 'config.replace', config: { name: 'B' } }, 'stale-hash'),
			);

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toEqual({
				ok: false,
				code: 'stale_config',
				agentId: 'agent-1',
				configHash: getAgentConfigHash(composedConfig),
				message: 'Call get_agent before retrying the mutation.',
			});
			expect(agentConfigService.updateConfig).not.toHaveBeenCalled();
			expect(telemetry.track).toHaveBeenCalledWith(
				USER_CALLED_MCP_TOOL_EVENT,
				expect.objectContaining({
					user_id: 'user-1',
					tool_name: 'mutate_agent',
					results: { success: false },
				}),
			);
		});

		it('returns the latest hash when the config changes during the mutation', async () => {
			const latestConfig = { ...composedConfig, instructions: 'Newer work' };
			agentConfigService.updateConfig.mockRejectedValue(
				new ConflictError('Agent config was changed elsewhere; reload to get the latest version'),
			);
			agentConfigService.getConfig.mockResolvedValue(latestConfig);

			const result = await callTool(
				'mutate_agent',
				mutateInput({ type: 'config.replace', config: { name: 'Renamed' } }),
			);

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toEqual({
				ok: false,
				code: 'stale_config',
				agentId: 'agent-1',
				configHash: getAgentConfigHash(latestConfig),
				message: 'Call get_agent before retrying the mutation.',
			});
		});

		it('rejects a patch with entries the config sanitizer would silently drop', async () => {
			const result = await callTool(
				'mutate_agent',
				mutateInput({
					type: 'config.patch',
					patch: [{ op: 'add', path: '/tools/-', value: { type: 'subagent', agentId: 'a2' } }],
				}),
			);

			expect(result.isError).toBe(true);
			expect(result.structuredContent.error).toContain('subAgents.agents');
			expect(agentConfigService.updateConfig).not.toHaveBeenCalled();
		});

		it('rejects a config.replace with entries the config sanitizer would silently drop', async () => {
			const result = await callTool(
				'mutate_agent',
				mutateInput({
					type: 'config.replace',
					config: { ...baseConfig, tools: [{ type: 'subagent', agentId: 'a2' }] },
				}),
			);

			expect(result.isError).toBe(true);
			expect(result.structuredContent.error).toContain('in: tools');
			expect(agentConfigService.updateConfig).not.toHaveBeenCalled();
		});

		it('applies config.replace and returns the hash of the stored config', async () => {
			const stored = { ...baseConfig, name: 'Renamed' };
			agentConfigService.updateConfig.mockResolvedValue({
				config: stored,
				configHash: getAgentConfigHash(stored),
				updatedAt: 'now',
				versionId: 'v2',
			});

			const result = await callTool(
				'mutate_agent',
				mutateInput({ type: 'config.replace', config: { name: 'Renamed' } }),
			);

			expect(agentConfigService.updateConfig).toHaveBeenCalledWith(
				'agent-1',
				'project-1',
				{ name: 'Renamed' },
				user,
				{
					baseConfigHash: getAgentConfigHash(composedConfig),
					clearOmittedOptionalFields: true,
					modifiedBy: 'mcp',
				},
			);
			// The resolved entity's config is reused; the response hash comes
			// from updateConfig's return value, not a re-fetch.
			expect(agentConfigService.getConfig).not.toHaveBeenCalled();
			expect(result.structuredContent).toEqual({
				ok: true,
				agentId: 'agent-1',
				operation: 'config.replace',
				configHash: getAgentConfigHash(stored),
			});
			expect(telemetry.track).toHaveBeenCalledWith(
				USER_CALLED_MCP_TOOL_EVENT,
				expect.objectContaining({ tool_name: 'mutate_agent', results: { success: true } }),
			);
		});

		it('applies a valid config.patch to the current config', async () => {
			agentConfigService.updateConfig.mockResolvedValue({
				config: { ...baseConfig, name: 'Patched' },
				configHash: getAgentConfigHash({ ...baseConfig, name: 'Patched' }),
				updatedAt: 'now',
				versionId: 'v2',
			});

			const result = await callTool(
				'mutate_agent',
				mutateInput({
					type: 'config.patch',
					patch: [{ op: 'replace', path: '/name', value: 'Patched' }],
				}),
			);

			expect(agentConfigService.updateConfig).toHaveBeenCalledWith(
				'agent-1',
				'project-1',
				{ ...composedConfig, name: 'Patched' },
				user,
				{
					baseConfigHash: getAgentConfigHash(composedConfig),
					clearOmittedOptionalFields: true,
					modifiedBy: 'mcp',
				},
			);
			expect(result.structuredContent).toMatchObject({ ok: true, operation: 'config.patch' });
		});

		it('rejects an invalid config.patch without writing', async () => {
			const result = await callTool(
				'mutate_agent',
				mutateInput({
					type: 'config.patch',
					patch: [{ op: 'replace', path: '/missing/deep', value: 1 }],
				}),
			);

			expect(result.isError).toBe(true);
			expect(agentConfigService.updateConfig).not.toHaveBeenCalled();
		});

		it('rejects a config.replace that carries integrations', async () => {
			const result = await callTool(
				'mutate_agent',
				mutateInput({
					type: 'config.replace',
					config: { ...baseConfig, integrations: [{ type: 'telegram', credentialId: '' }] },
				}),
			);

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error: expect.stringContaining('update_agent_integration'),
			});
			expect(agentConfigService.updateConfig).not.toHaveBeenCalled();
		});

		it('rejects a config.patch that targets integrations', async () => {
			const result = await callTool(
				'mutate_agent',
				mutateInput({
					type: 'config.patch',
					patch: [
						{ op: 'add', path: '/integrations/-', value: { type: 'telegram', credentialId: '' } },
					],
				}),
			);

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error: expect.stringContaining('update_agent_integration'),
			});
			expect(agentConfigService.updateConfig).not.toHaveBeenCalled();
		});

		it('rejects a config.patch that injects integrations via a whole-document replace', async () => {
			const result = await callTool(
				'mutate_agent',
				mutateInput({
					type: 'config.patch',
					patch: [
						{
							op: 'replace',
							path: '',
							value: { ...baseConfig, integrations: [{ type: 'telegram', credentialId: '' }] },
						},
					],
				}),
			);

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error: expect.stringContaining('update_agent_integration'),
			});
			expect(agentConfigService.updateConfig).not.toHaveBeenCalled();
		});

		it('creates and attaches a skill when no skillId is given', async () => {
			agentSkillsService.createAndAttachSkill.mockResolvedValue({ id: 'skill-1' } as never);

			const result = await callTool(
				'mutate_agent',
				mutateInput({ type: 'skill.upsert', skill: { name: 'Skill', body: 'do it' } }),
			);

			expect(agentSkillsService.createAndAttachSkill).toHaveBeenCalledWith(
				'agent-1',
				'project-1',
				{
					name: 'Skill',
					body: 'do it',
				},
				{ user, modifiedBy: 'mcp' },
			);
			expect(result.structuredContent).toMatchObject({
				ok: true,
				resource: { type: 'skill', id: 'skill-1' },
			});
		});

		it('names a taken skill name instead of reporting a stale config', async () => {
			agentSkillsService.createAndAttachSkill.mockRejectedValue(new SkillNameTakenError('Skill'));
			// Another edit changed the agent while the rejected create ran.
			const latestConfig = { ...composedConfig, instructions: 'Newer work' };
			agentConfigService.getConfig.mockResolvedValue(latestConfig);

			const result = await callTool(
				'mutate_agent',
				mutateInput({ type: 'skill.upsert', skill: { name: 'Skill', body: 'do it' } }),
			);

			expect(result.structuredContent).toMatchObject({
				ok: false,
				code: 'skill_name_taken',
				agentId: 'agent-1',
				configHash: getAgentConfigHash(latestConfig),
				message: expect.stringContaining('The skill name "Skill" is taken'),
			});
		});

		it('updates an existing skill when skillId is given', async () => {
			agentSkillsService.updateSkill.mockResolvedValue({ id: 'skill-1' } as never);

			const result = await callTool(
				'mutate_agent',
				mutateInput({
					type: 'skill.upsert',
					skillId: 'skill-1',
					baseSkillHash: 'skill-hash-0',
					skill: { name: 'Skill', body: 'v2' },
				}),
			);

			expect(agentSkillsService.updateSkill).toHaveBeenCalledWith(
				'agent-1',
				'project-1',
				'skill-1',
				{ name: 'Skill', body: 'v2' },
				{ user, modifiedBy: 'mcp' },
				'skill-hash-0',
			);
			expect(result.structuredContent).toMatchObject({
				resource: { type: 'skill', id: 'skill-1' },
			});
		});

		it('creates a task enabled by default', async () => {
			agentTaskService.create.mockResolvedValue({ id: 'task-1' } as never);

			const result = await callTool(
				'mutate_agent',
				mutateInput({
					type: 'task.upsert',
					task: { name: 'Daily', objective: 'report', cronExpression: '0 9 * * *' },
				}),
			);

			expect(agentTaskService.create).toHaveBeenCalledWith(
				'agent-1',
				'project-1',
				{
					name: 'Daily',
					objective: 'report',
					cronExpression: '0 9 * * *',
					enabled: true,
				},
				{ user, modifiedBy: 'mcp' },
			);
			expect(result.structuredContent).toMatchObject({
				resource: { type: 'task', id: 'task-1' },
			});
		});

		it('emits one final-profile lifecycle event when building and attaching a custom tool', async () => {
			const descriptor = { name: 'my_tool' };
			const storedAgent = agentEntity({ tools: {}, skills: {} });
			const lifecycleTelemetry = useRealCustomToolPersistence(storedAgent);
			agentSecureRuntime.describeToolSecurely.mockResolvedValue(descriptor as never);
			const stored = {
				...composedConfig,
				tools: [{ type: 'custom' as const, id: 'my_tool' }],
			};

			const result = await callTool(
				'mutate_agent',
				mutateInput({ type: 'customTool.upsert', code: 'export default new Tool("my_tool")' }),
			);

			expect(storedAgent.tools.my_tool).toEqual({
				code: 'export default new Tool("my_tool")',
				descriptor,
			});
			expect(storedAgent.schema?.tools).toEqual([{ type: 'custom', id: 'my_tool' }]);
			expect(lifecycleTelemetry.track).toHaveBeenCalledTimes(1);
			expect(lifecycleTelemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.MCP_MODIFIED_AGENT,
				expect.objectContaining({ changed_parts: ['tools'], tool_count: 1 }),
			);
			expect(result.structuredContent).toMatchObject({
				resource: { type: 'customTool', id: 'my_tool' },
				configHash: getAgentConfigHash(stored),
			});
		});

		it('emits one lifecycle event for an attached custom-tool body change', async () => {
			const configWithTool = {
				...composedConfig,
				tools: [{ type: 'custom' as const, id: 'my_tool' }],
			};
			const descriptor = { name: 'my_tool' };
			const storedAgent = agentEntity({
				schema: { ...baseConfig, tools: configWithTool.tools },
				tools: { my_tool: { code: 'old code', descriptor } },
				skills: {},
			});
			const lifecycleTelemetry = useRealCustomToolPersistence(storedAgent);
			agentSecureRuntime.describeToolSecurely.mockResolvedValue(descriptor as never);

			const result = await callTool(
				'mutate_agent',
				mutateInput(
					{ type: 'customTool.upsert', code: 'new code' },
					getAgentConfigHash(configWithTool) ?? undefined,
				),
			);

			expect(storedAgent.tools.my_tool.code).toBe('new code');
			expect(storedAgent.schema?.tools).toEqual([{ type: 'custom', id: 'my_tool' }]);
			expect(agentConfigService.updateConfig).not.toHaveBeenCalled();
			expect(lifecycleTelemetry.track).toHaveBeenCalledTimes(1);
			expect(lifecycleTelemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.MCP_MODIFIED_AGENT,
				expect.objectContaining({ changed_parts: ['tools'], tool_count: 1 }),
			);
			expect(result.structuredContent).toMatchObject({
				ok: true,
				configHash: getAgentConfigHash(configWithTool),
			});
		});

		test.each<[string, Record<string, unknown>, () => unknown]>([
			[
				'skill.delete',
				{ type: 'skill.delete', skillId: 'skill-1' },
				() =>
					expect(agentSkillsService.deleteSkill).toHaveBeenCalledWith(
						'agent-1',
						'project-1',
						'skill-1',
						{ user, modifiedBy: 'mcp' },
					),
			],
			[
				'task.delete',
				{ type: 'task.delete', taskId: 'task-1' },
				() =>
					expect(agentTaskService.delete).toHaveBeenCalledWith('agent-1', 'project-1', 'task-1', {
						user,
						modifiedBy: 'mcp',
					}),
			],
			[
				'customTool.delete',
				{ type: 'customTool.delete', toolId: 'tool-1' },
				() =>
					expect(agentCustomToolsService.deleteCustomTool).toHaveBeenCalledWith(
						'agent-1',
						'project-1',
						'tool-1',
						{ user, modifiedBy: 'mcp' },
					),
			],
		])('routes %s to its sidecar service', async (_name, operation, assertion) => {
			const result = await callTool('mutate_agent', mutateInput(operation));

			assertion();
			expect(result.structuredContent).toMatchObject({ ok: true });
		});
	});

	describe('create_agent', () => {
		it.each([undefined, { model: 'anthropic/claude', instructions: 'Help.' }])(
			'creates once with initial config %j and returns the committed state',
			async (initialConfig) => {
				agentsService.createOrAdopt.mockResolvedValue({
					agent: agentEntity({ versionId: 'created-version' }),
					config: baseConfig,
					configHash: 'created-config-hash',
					adopted: false,
				});
				const result = await callTool('create_agent', {
					projectId: 'project-1',
					name: 'My Agent',
					config: initialConfig,
				});
				expect(agentsService.createOrAdopt).toHaveBeenCalledWith('project-1', 'My Agent', {
					actor: { kind: 'user', user },
					user,
					createdBy: 'mcp',
					availableInMCP: true,
					config: initialConfig ? { ...initialConfig, name: 'My Agent' } : undefined,
				});
				expect(agentConfigService.updateConfig).not.toHaveBeenCalled();
				expect(result.structuredContent).toEqual({
					ok: true,
					agent: {
						id: 'agent-1',
						name: 'My Agent',
						projectId: 'project-1',
						published: false,
						versionId: 'created-version',
						activeVersionId: null,
					},
					configHash: 'created-config-hash',
					url: 'https://n8n.test/projects/project-1/agents/agent-1',
				});
			},
		);

		it('returns a creation failure without a compensating delete', async () => {
			agentsService.createOrAdopt.mockRejectedValue(new Error('write failed'));
			const result = await callTool('create_agent', {
				projectId: 'project-1',
				name: 'My Agent',
				config: { model: 'anthropic/claude' },
			});
			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({ error: 'write failed' });
			expect(agentsService.delete).not.toHaveBeenCalled();
			expect(agentConfigService.updateConfig).not.toHaveBeenCalled();
		});
	});

	describe('move_agent', () => {
		it('moves an Agent to a folder or the project root', async () => {
			agentsService.findByIdForUser.mockResolvedValue(agentEntity());
			agentsService.move.mockResolvedValue(true);

			for (const parentFolderId of ['agent-folder', null]) {
				const result = await callTool('move_agent', { agentId: 'agent-1', parentFolderId });

				expect(result.isError).toBeUndefined();
				expect(agentsService.move).toHaveBeenLastCalledWith('agent-1', 'project-1', parentFolderId);
			}
		});

		it('reports a failed placement', async () => {
			agentsService.findByIdForUser.mockResolvedValue(agentEntity());
			agentsService.move.mockRejectedValue(new Error('Invalid destination'));

			const result = await callTool('move_agent', {
				agentId: 'agent-1',
				parentFolderId: 'invalid',
			});

			expect(result.isError).toBe(true);
		});
	});

	describe('search_agents', () => {
		it('only searches projects where the user has agent:list', async () => {
			agentsService.findSummariesInProjects.mockResolvedValue([
				agentEntity({ id: 'agent-1', projectId: 'project-1' }),
			]);

			const result = await callTool('search_agents', {});

			expect(projectScopeService.getProjectIds).toHaveBeenCalledWith(user, ['agent:list']);
			expect(agentsService.findSummariesInProjects).toHaveBeenCalledWith(
				['project-1'],
				expect.any(Object),
			);
			expect(result.structuredContent).toMatchObject({ ok: true, count: 1 });
			expect(result.structuredContent.data).toEqual([
				expect.objectContaining({ id: 'agent-1', projectId: 'project-1', availableInMCP: true }),
			]);
		});

		it('searches without a project restriction for global agent:list', async () => {
			projectScopeService.getProjectIds.mockResolvedValue(null);
			agentsService.findSummariesInProjects.mockResolvedValue([
				agentEntity({ id: 'agent-1', projectId: 'project-2' }),
			]);

			const result = await callTool('search_agents', {});

			expect(agentsService.findSummariesInProjects).toHaveBeenCalledWith(null, expect.any(Object));
			expect(result.structuredContent).toMatchObject({ ok: true, count: 1 });
		});

		it('pushes query, publishedOnly, excludeAgentId, and limit filters into the lookup', async () => {
			agentsService.findSummariesInProjects.mockResolvedValue([
				agentEntity({ id: 'agent-1', name: 'Sales Helper', activeVersionId: 'v1' }),
			]);

			const result = await callTool('search_agents', {
				projectId: 'project-1',
				query: ' sales ',
				publishedOnly: true,
				excludeAgentId: 'agent-3',
				limit: 10,
			});

			expect(agentsService.findSummariesInProjects).toHaveBeenCalledWith(['project-1'], {
				query: 'sales',
				publishedOnly: true,
				excludeAgentId: 'agent-3',
				limit: 10,
			});
			expect(result.structuredContent.data).toEqual([
				expect.objectContaining({
					id: 'agent-1',
					published: true,
					updatedAt: '2026-01-02T00:00:00.000Z',
				}),
			]);
		});
	});

	describe('publish_agent', () => {
		beforeEach(() => {
			agentConfigService.validateConfig.mockResolvedValue({ valid: true, config: baseConfig });
		});

		it('refuses to publish an agent that fails publish-scope validation', async () => {
			agentValidationService.validateLoadedAgentConfiguration.mockResolvedValue({
				status: 'invalid',
				issues: [{ code: 'missing_credential', path: 'credential', capability: { kind: 'agent' } }],
			} as never);

			const result = await callTool('publish_agent', {
				projectId: 'project-1',
				agentId: 'agent-1',
			});

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error: 'Agent is not runnable: credential',
			});
			expect(agentPublishService.publishAgent).not.toHaveBeenCalled();
		});

		it('names unpublished workflow tools in the validation error', async () => {
			agentValidationService.validateLoadedAgentConfiguration.mockResolvedValue({
				status: 'invalid',
				issues: [
					{
						code: 'incompatible_reference',
						reason: 'not_published',
						path: 'tools.0.workflowId',
						capability: { kind: 'tool', toolType: 'workflow', id: 'Lookup', index: 0 },
					},
				],
			} as never);

			const result = await callTool('publish_agent', { agentId: 'agent-1' });

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error:
					'Agent is not runnable: tools.0.workflowId (workflow "Lookup" is not published; publish it first with publish_workflow)',
			});
			expect(agentPublishService.publishAgent).not.toHaveBeenCalled();
		});

		it('publishes a valid agent', async () => {
			agentValidationService.validateLoadedAgentConfiguration.mockResolvedValue({
				status: 'valid',
				issues: [],
			} as never);
			agentPublishService.publishAgent.mockResolvedValue({
				agent: agentEntity({ versionId: 'v2', activeVersionId: 'v2' }),
			});

			const result = await callTool('publish_agent', {
				projectId: 'project-1',
				agentId: 'agent-1',
			});

			expect(agentPublishService.publishAgent).toHaveBeenCalledWith(
				'agent-1',
				'project-1',
				user,
				{ by: 'mcp', trigger: 'explicit' },
				undefined,
			);
			expect(result.structuredContent).toEqual({
				ok: true,
				agentId: 'agent-1',
				published: true,
				versionId: 'v2',
				activeVersionId: 'v2',
				url: 'https://n8n.test/projects/project-1/agents/agent-1',
			});
		});

		it('republishes a previous version without validating the draft', async () => {
			agentPublishService.publishAgent.mockResolvedValue({
				agent: agentEntity({ versionId: 'v3', activeVersionId: 'v1' }),
			});

			const result = await callTool('publish_agent', { agentId: 'agent-1', versionId: 'v1' });

			expect(agentValidationService.validateLoadedAgentConfiguration).not.toHaveBeenCalled();
			expect(agentPublishService.publishAgent).toHaveBeenCalledWith(
				'agent-1',
				'project-1',
				user,
				{ by: 'mcp', trigger: 'explicit' },
				'v1',
			);
			expect(result.structuredContent).toMatchObject({
				ok: true,
				published: true,
				versionId: 'v3',
				activeVersionId: 'v1',
			});
		});
	});

	describe('validate_agent', () => {
		it('reports a valid agent with its editor URL', async () => {
			agentConfigService.validateConfig.mockResolvedValue({ valid: true, config: baseConfig });
			agentValidationService.validateLoadedAgentConfiguration.mockResolvedValue({
				status: 'valid',
				issues: [],
			} as never);

			const result = await callTool('validate_agent', { agentId: 'agent-1' });

			expect(result.structuredContent).toEqual({
				ok: true,
				valid: true,
				errors: [],
				missing: [],
				url: 'https://n8n.test/projects/project-1/agents/agent-1',
				nextStep: {
					tool: 'call_agent',
					reason: expect.any(String),
				},
			});
		});

		it('omits call_agent when the user cannot execute the agent', async () => {
			userHasScopesMock.mockImplementation(
				async (_user, scopes) => !scopes.includes('agent:execute'),
			);
			agentConfigService.validateConfig.mockResolvedValue({ valid: true, config: baseConfig });
			agentValidationService.validateLoadedAgentConfiguration.mockResolvedValue({
				status: 'valid',
				issues: [],
			} as never);

			const result = await callTool('validate_agent', { agentId: 'agent-1' });

			expect(result.structuredContent).toEqual({
				ok: true,
				valid: true,
				errors: [],
				missing: [],
				url: 'https://n8n.test/projects/project-1/agents/agent-1',
			});
			expect(userHasScopesMock).toHaveBeenCalledWith(user, ['agent:execute'], false, {
				projectId: 'project-1',
			});
		});

		it('reports skill names that are hard to tell apart as a warning, not an error', async () => {
			agentConfigService.validateConfig.mockResolvedValue({ valid: true, config: baseConfig });
			agentValidationService.validateLoadedAgentConfiguration.mockResolvedValue({
				status: 'valid',
				issues: [],
				warnings: [
					{
						code: 'similar_skill_names',
						capability: { kind: 'skill' },
						names: ['Brand voice', 'brand-voice'],
					},
				],
			});

			const result = await callTool('validate_agent', { agentId: 'agent-1' });

			expect(result.structuredContent).toMatchObject({
				ok: true,
				valid: true,
				errors: [],
				missing: [],
				warnings: [
					'Skills "Brand voice", "brand-voice" have names that are hard to tell apart. Rename one of them.',
				],
			});
		});

		it('aggregates the schema error and deduplicated missing capability paths', async () => {
			agentConfigService.validateConfig.mockResolvedValue({
				valid: false,
				error: 'model is required',
			});
			agentValidationService.validateLoadedAgentConfiguration.mockResolvedValue({
				status: 'invalid',
				issues: [
					{ code: 'missing_credential', path: 'credential', capability: { kind: 'agent' } },
					{ code: 'missing_credential', path: 'credential', capability: { kind: 'tool' } },
					{ code: 'missing_setting', path: 'model', capability: { kind: 'agent' } },
				],
			} as never);

			const result = await callTool('validate_agent', { agentId: 'agent-1' });

			expect(result.structuredContent).toMatchObject({
				ok: true,
				valid: false,
				errors: ['model is required'],
				missing: ['credential', 'model'],
			});
			expect(result.structuredContent).not.toHaveProperty('nextStep');
			expect(userHasScopesMock).not.toHaveBeenCalledWith(user, ['agent:execute'], false, {
				projectId: 'project-1',
			});
		});
	});

	describe('call_agent', () => {
		it('validates an approval request and builds its JSON Schema, as the MCP SDK does', () => {
			const shape = tools.get('call_agent')?.config.inputSchema;
			expect(shape).toBeDefined();
			if (!shape) return;
			const schema = shape instanceof z.ZodType ? shape : z.object(shape);

			const result = schema.safeParse({
				agentId: 'agent-1',
				request: {
					type: 'approval',
					approved: true,
					continuation: { runId: 'run-1', toolCallId: 'call-1', sessionId: 's-1', response: 'Ok' },
				},
			});

			expect(result.success).toBe(true);
			expect(() => z.toJSONSchema(schema, { io: 'input' })).not.toThrow();
		});

		it('starts a new session when the sessionId is not found', async () => {
			userHasScopesMock.mockImplementation(async (_user, scopes) =>
				scopes.includes('agent:execute'),
			);
			agentTestRunService.executeDraftRun
				.mockResolvedValueOnce({ status: 'session_not_found' })
				.mockResolvedValueOnce({
					status: 'completed',
					response: 'Hello',
					sessionId: 'session-new',
					executionId: 'execution-1',
				});

			const result = await callTool('call_agent', {
				agentId: 'agent-1',
				request: { type: 'message', message: 'Hi', sessionId: 'new' },
			});

			expect(agentTestRunService.executeDraftRun).toHaveBeenCalledTimes(2);
			expect(agentTestRunService.executeDraftRun).toHaveBeenNthCalledWith(
				1,
				expect.objectContaining({ sessionId: 'new' }),
			);
			expect(agentTestRunService.executeDraftRun).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({ sessionId: undefined }),
			);
			expect(result.structuredContent).toEqual({
				ok: true,
				status: 'completed',
				response: 'Hello',
				sessionId: 'session-new',
				executionId: 'execution-1',
				sessionNote: expect.stringContaining('started a new conversation'),
			});
		});

		it('treats a blank sessionId as a new session', async () => {
			userHasScopesMock.mockImplementation(async (_user, scopes) =>
				scopes.includes('agent:execute'),
			);
			agentTestRunService.executeDraftRun.mockResolvedValueOnce({
				status: 'completed',
				response: 'Hello',
				sessionId: 'session-new',
				executionId: 'execution-1',
			});

			const result = await callTool('call_agent', {
				agentId: 'agent-1',
				request: { type: 'message', message: 'Hi', sessionId: ' ' },
			});

			expect(agentTestRunService.executeDraftRun).toHaveBeenCalledTimes(1);
			expect(agentTestRunService.executeDraftRun).toHaveBeenCalledWith(
				expect.objectContaining({ sessionId: undefined }),
			);
			expect(result.structuredContent).not.toHaveProperty('sessionNote');
		});

		it('starts and continues a draft session with MCP execution context', async () => {
			userHasScopesMock.mockImplementation(async (_user, scopes) =>
				scopes.includes('agent:execute'),
			);
			agentTestRunService.executeDraftRun
				.mockResolvedValueOnce({
					status: 'completed',
					response: 'Hello',
					sessionId: 'session-1',
					executionId: 'execution-1',
				})
				.mockResolvedValueOnce({
					status: 'completed',
					response: 'Welcome back',
					sessionId: 'session-1',
					executionId: 'execution-2',
				});

			const startSignal = new AbortController().signal;
			const continueSignal = new AbortController().signal;
			const started = await callTool(
				'call_agent',
				{
					agentId: 'agent-1',
					request: { type: 'message', message: 'Hi' },
				},
				startSignal,
			);
			const continued = await callTool(
				'call_agent',
				{
					agentId: 'agent-1',
					request: { type: 'message', message: 'Continue', sessionId: 'session-1' },
				},
				continueSignal,
			);

			expect(started.structuredContent).toEqual({
				ok: true,
				status: 'completed',
				response: 'Hello',
				sessionId: 'session-1',
				executionId: 'execution-1',
			});
			expect(continued.structuredContent).toEqual({
				ok: true,
				status: 'completed',
				response: 'Welcome back',
				sessionId: 'session-1',
				executionId: 'execution-2',
			});
			expect(agentTestRunService.executeDraftRun).toHaveBeenNthCalledWith(
				1,
				expect.objectContaining({
					agentId: 'agent-1',
					projectId: 'project-1',
					message: 'Hi',
					sessionId: undefined,
					user,
					source: 'mcp',
					abortSignal: startSignal,
				}),
			);
			expect(agentTestRunService.executeDraftRun).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({
					message: 'Continue',
					sessionId: 'session-1',
					source: 'mcp',
					abortSignal: continueSignal,
				}),
			);
		});

		it('returns every canonical approval and resumes one into a chained suspension', async () => {
			const response = 'I need approval.';
			const first = approvalSuspension('run-1', 'tool-call-1', 'delete_record', {
				id: 'record-1',
			});
			const second = approvalSuspension('run-1', 'tool-call-2', 'notify_owner', {
				id: 'owner-1',
			});
			agentTestRunService.executeDraftRun.mockResolvedValue({
				status: 'suspended',
				response,
				sessionId: 'session-1',
				executionId: 'execution-1',
				suspensions: [first, second],
			});

			const suspended = await callTool('call_agent', {
				agentId: 'agent-1',
				request: { type: 'message', message: 'Delete it' },
			});
			const firstContinuation = {
				runId: 'run-1',
				toolCallId: 'tool-call-1',
				sessionId: 'session-1',
				response,
			};

			expect(suspended.structuredContent).toEqual({
				ok: true,
				status: 'suspended',
				response,
				sessionId: 'session-1',
				executionId: 'execution-1',
				approvals: [
					{
						type: 'approval',
						toolName: 'delete_record',
						args: { id: 'record-1' },
						continuation: firstContinuation,
					},
					{
						type: 'approval',
						toolName: 'notify_owner',
						args: { id: 'owner-1' },
						continuation: {
							...firstContinuation,
							toolCallId: 'tool-call-2',
						},
					},
				],
			});

			const chained = approvalSuspension('run-2', 'tool-call-3', 'archive_record', {
				id: 'record-1',
			});
			agentTestRunService.resumeDraftApproval.mockResolvedValue({
				status: 'suspended',
				response: 'Deleted. Archive it too?',
				sessionId: 'session-1',
				executionId: 'execution-2',
				suspensions: [chained],
			});

			const resumeSignal = new AbortController().signal;
			const resumed = await callTool(
				'call_agent',
				{
					agentId: 'agent-1',
					request: {
						type: 'approval',
						approved: true,
						continuation: firstContinuation,
					},
				},
				resumeSignal,
			);

			expect(agentTestRunService.resumeDraftApproval).toHaveBeenCalledWith({
				agentId: 'agent-1',
				projectId: 'project-1',
				continuation: firstContinuation,
				approved: true,
				user,
				source: 'mcp',
				abortSignal: resumeSignal,
			});
			expect(resumed.structuredContent).toEqual({
				ok: true,
				status: 'suspended',
				response: 'Deleted. Archive it too?',
				sessionId: 'session-1',
				executionId: 'execution-2',
				approvals: [
					{
						type: 'approval',
						toolName: 'archive_record',
						args: { id: 'record-1' },
						continuation: {
							runId: 'run-2',
							toolCallId: 'tool-call-3',
							sessionId: 'session-1',
							response: 'Deleted. Archive it too?',
						},
					},
				],
			});
		});

		it.each([
			{ access: 'full read', canOpenPreview: true },
			{ access: 'execute only', canOpenPreview: false },
		])(
			'cancels mixed suspensions and hands the session off to Preview with $access access',
			async ({ canOpenPreview }) => {
				userHasScopesMock.mockImplementation(
					async (_user, scopes) => canOpenPreview || scopes.includes('agent:execute'),
				);
				const suspensions = [
					approvalSuspension('run-1', 'tool-call-1', 'delete_record', { id: 'record-1' }),
					{
						runId: 'run-2',
						toolCallId: 'tool-call-2',
						toolName: 'choose_date',
						suspendPayload: { prompt: 'Which date?' },
						resumeSchema: { type: 'object', properties: { date: { type: 'string' } } },
					},
				];
				agentTestRunService.executeDraftRun.mockResolvedValue({
					status: 'suspended',
					response: 'Choose a date.',
					sessionId: 'session-1',
					executionId: 'execution-1',
					suspensions,
				});
				agentTestRunService.cancelSuspendedRuns.mockResolvedValue(true);

				const result = await callTool('call_agent', {
					agentId: 'agent-1',
					request: { type: 'message', message: 'Schedule it' },
				});

				expect(agentTestRunService.cancelSuspendedRuns).toHaveBeenCalledWith({
					agentId: 'agent-1',
					suspensions,
					userId: 'user-1',
				});
				expect(result.structuredContent).toEqual({
					ok: true,
					status: 'approval_required',
					response: 'Choose a date.',
					sessionId: 'session-1',
					executionId: 'execution-1',
					suspensions: [
						{ runId: 'run-1', toolCallId: 'tool-call-1', toolName: 'delete_record' },
						{ runId: 'run-2', toolCallId: 'tool-call-2', toolName: 'choose_date' },
					],
					previewUrl: 'https://n8n.test/projects/project-1/agents/agent-1?openPreview=true',
					...(canOpenPreview ? {} : { previewAccessNote: expect.any(String) }),
				});
			},
		);

		it('returns Preview when an unsupported suspension cannot be cancelled', async () => {
			userHasScopesMock.mockImplementation(async (_user, scopes) =>
				scopes.includes('agent:execute'),
			);
			agentTestRunService.executeDraftRun.mockResolvedValue({
				status: 'suspended',
				response: '',
				sessionId: 'session-1',
				executionId: 'execution-1',
				suspensions: [
					{
						runId: 'run-1',
						toolCallId: 'tool-call-1',
						toolName: 'choose_date',
						suspendPayload: { prompt: 'Which date?' },
					},
				],
			});
			agentTestRunService.cancelSuspendedRuns.mockResolvedValue(false);

			const result = await callTool('call_agent', {
				agentId: 'agent-1',
				request: { type: 'message', message: 'Schedule it' },
			});

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				ok: false,
				code: 'cancellation_failed',
				sessionId: 'session-1',
				previewUrl: 'https://n8n.test/projects/project-1/agents/agent-1?openPreview=true',
				previewAccessNote: expect.any(String),
			});
		});

		it('rejects an invalid approval continuation with a stable error', async () => {
			agentTestRunService.resumeDraftApproval.mockRejectedValue(
				new InvalidAgentTestRunCheckpointError(),
			);

			const result = await callTool('call_agent', {
				agentId: 'agent-1',
				request: {
					type: 'approval',
					approved: false,
					continuation: {
						runId: 'expired-run',
						toolCallId: 'tool-call-1',
						sessionId: 'session-1',
						response: '',
					},
				},
			});

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toEqual({
				ok: false,
				status: 'error',
				code: 'invalid_checkpoint',
				message: 'This test run can no longer be resumed.',
			});
		});
	});

	describe('unpublish_agent', () => {
		it('unpublishes the agent and reports the draft version', async () => {
			agentPublishService.unpublishAgent.mockResolvedValue(
				agentEntity({ versionId: 'v2', activeVersionId: null }),
			);

			const result = await callTool('unpublish_agent', { agentId: 'agent-1' });

			expect(agentPublishService.unpublishAgent).toHaveBeenCalledWith(
				'agent-1',
				'project-1',
				user,
				'mcp',
			);
			expect(result.structuredContent).toEqual({
				ok: true,
				agentId: 'agent-1',
				published: false,
				versionId: 'v2',
				activeVersionId: null,
			});
		});
	});

	describe('revert_agent', () => {
		it('restores the draft from the currently published version by default', async () => {
			agentPublishService.revertToPublishedAgent.mockResolvedValue(
				agentEntity({ versionId: 'v1', activeVersionId: 'v1' }),
			);

			const result = await callTool('revert_agent', { agentId: 'agent-1' });

			expect(agentPublishService.revertToPublishedAgent).toHaveBeenCalledWith(
				'agent-1',
				'project-1',
				user,
				'mcp',
			);
			expect(agentPublishService.revertToVersion).not.toHaveBeenCalled();
			expect(result.structuredContent).toEqual({
				ok: true,
				agentId: 'agent-1',
				versionId: 'v1',
				activeVersionId: 'v1',
				configHash: getAgentConfigHash({ ...baseConfig, integrations: [] }),
				url: 'https://n8n.test/projects/project-1/agents/agent-1',
			});
		});

		it('restores the draft from a specific version', async () => {
			agentPublishService.revertToVersion.mockResolvedValue(
				agentEntity({ versionId: 'v4', activeVersionId: 'v2' }),
			);

			const result = await callTool('revert_agent', { agentId: 'agent-1', versionId: 'v0' });

			expect(agentPublishService.revertToVersion).toHaveBeenCalledWith(
				'agent-1',
				'project-1',
				'v0',
				user,
				'mcp',
			);
			expect(result.structuredContent).toMatchObject({
				ok: true,
				versionId: 'v4',
				activeVersionId: 'v2',
			});
		});

		it('returns an error result when the version does not exist', async () => {
			agentPublishService.revertToVersion.mockRejectedValue(new Error('Version "nope" not found'));

			const result = await callTool('revert_agent', { agentId: 'agent-1', versionId: 'nope' });

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({ error: 'Version "nope" not found' });
		});
	});

	describe('list_agent_versions', () => {
		it('lists the publish history', async () => {
			const versions: AgentPublishHistoryItemDto[] = [
				{
					id: 1,
					versionId: 'v1',
					name: null,
					description: null,
					event: 'activated',
					createdAt: '2026-01-02T00:00:00.000Z',
					endedAt: null,
					author: 'Ada Lovelace',
					isActive: true,
					isLegacy: false,
				},
			];
			agentPublishService.listPublishHistory.mockResolvedValue(versions);

			const result = await callTool('list_agent_versions', {
				agentId: 'agent-1',
				limit: 20,
				offset: 0,
			});

			expect(agentPublishService.listPublishHistory).toHaveBeenCalledWith(
				'agent-1',
				'project-1',
				20,
				0,
			);
			expect(result.structuredContent).toEqual({ ok: true, data: versions, count: 1 });
		});
	});

	describe('list_agent_sessions', () => {
		it('lists sessions with the call_agent session id', async () => {
			agentContextService.listSessions.mockResolvedValue({
				sessions: [
					{
						threadId: 'session-1',
						agentId: 'agent-1',
						agentName: 'My Agent',
						title: 'Session #1',
						sessionNumber: 1,
						createdAt: '2026-01-02T00:00:00.000Z',
						updatedAt: '2026-01-02T00:01:00.000Z',
						status: 'error',
						origin: 'mcp',
						failureCount: 1,
						totalPromptTokens: 10,
						totalCompletionTokens: 5,
						totalDuration: 100,
					},
				],
				nextCursor: 'cursor-2',
			});

			const result = await callTool('list_agent_sessions', {
				agentId: 'agent-1',
				limit: 20,
				origin: 'mcp',
			});

			expect(agentContextService.listSessions).toHaveBeenCalledWith(user, 'project-1', 'agent-1', {
				limit: 20,
				origin: 'mcp',
			});
			expect(result.structuredContent).toEqual({
				ok: true,
				data: [
					expect.objectContaining({ sessionId: 'session-1', status: 'error', failureCount: 1 }),
				],
				count: 1,
				nextCursor: 'cursor-2',
			});
			expect(result.structuredContent.data).toEqual([
				expect.not.objectContaining({ threadId: expect.anything() }),
			]);
		});
	});

	describe('get_agent_session', () => {
		const turn = (id: string): AgentSessionDetail['executions'][number] => ({
			id,
			status: 'success',
			userMessage: `Message ${id}`,
			model: 'anthropic/claude',
			duration: 100,
			totalTokens: 15,
			error: null,
			timeline: [
				{
					type: 'tool-call',
					kind: 'tool',
					name: 'lookup_order',
					toolCallId: `call-${id}`,
					input: { orderId: 'BAD-1' },
					output: { error: 'Order database is not reachable' },
					startTime: 1,
					endTime: 2,
					success: false,
				},
				{ type: 'text', content: `Reply ${id}`, timestamp: 3 },
			],
		});
		const sessionDetail: AgentSessionDetail = {
			thread: {
				id: 'session-1',
				agentId: 'agent-1',
				agentName: 'My Agent',
				title: null,
				sessionNumber: 1,
				createdAt: new Date('2026-01-02T00:00:00.000Z'),
				updatedAt: new Date('2026-01-02T00:01:00.000Z'),
			},
			executions: [turn('execution-1'), turn('execution-2')],
		};

		it('returns a transcript of every turn', async () => {
			agentContextService.readSession.mockResolvedValue(sessionDetail);

			const result = await callTool('get_agent_session', {
				agentId: 'agent-1',
				sessionId: 'session-1',
			});

			expect(agentContextService.readSession).toHaveBeenCalledWith(
				user,
				'project-1',
				'agent-1',
				'session-1',
			);
			const { id: _id, ...thread } = sessionDetail.thread;
			expect(result.structuredContent).toEqual({
				ok: true,
				session: { sessionId: 'session-1', ...thread, title: 'Session #1' },
				transcript: expect.any(String),
			});
			const { transcript } = result.structuredContent;
			expect(transcript).toContain('title: Session #1, session #1, scope: whole session, turns: 2');
			expect(transcript).toContain('User: Message execution-1');
			expect(transcript).toContain('User: Message execution-2');
			expect(transcript).toContain('Tool call: lookup_order | kind=tool | failed | 1ms');
			expect(transcript).toContain('  Output: {"error":"Order database is not reachable"}');
			expect(transcript).toContain('Assistant: Reply execution-2');
		});

		it('keeps a stored session title', async () => {
			agentContextService.readSession.mockResolvedValue({
				...sessionDetail,
				thread: { ...sessionDetail.thread, title: 'Order questions' },
			});

			const result = await callTool('get_agent_session', {
				agentId: 'agent-1',
				sessionId: 'session-1',
			});

			expect(result.structuredContent).toMatchObject({
				session: { sessionId: 'session-1', title: 'Order questions' },
				transcript: expect.stringContaining('title: Order questions,'),
			});
		});

		it('returns only the requested turn', async () => {
			agentContextService.readSession.mockResolvedValue(sessionDetail);

			const result = await callTool('get_agent_session', {
				agentId: 'agent-1',
				sessionId: 'session-1',
				executionId: 'execution-2',
			});

			expect(result.structuredContent).toMatchObject({
				ok: true,
				transcript: expect.stringContaining('scope: single turn, turns: 1'),
			});
			expect(result.structuredContent.transcript).toContain('User: Message execution-2');
			expect(result.structuredContent.transcript).not.toContain('Message execution-1');
		});

		it('reports an unknown turn', async () => {
			agentContextService.readSession.mockResolvedValue(sessionDetail);

			const result = await callTool('get_agent_session', {
				agentId: 'agent-1',
				sessionId: 'session-1',
				executionId: 'execution-9',
			});

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({ ok: false, code: 'execution_not_found' });
		});

		it('keeps long values truncated without pages by default', async () => {
			const longReply = 'x'.repeat(10_000);
			const longTurn = turn('execution-1');
			longTurn.timeline = [{ type: 'text', content: longReply, timestamp: 1 }];
			agentContextService.readSession.mockResolvedValue({
				...sessionDetail,
				executions: [longTurn],
			});

			const result = await callTool('get_agent_session', {
				agentId: 'agent-1',
				sessionId: 'session-1',
			});

			expect(result.structuredContent).toMatchObject({ ok: true });
			expect(result.structuredContent).not.toHaveProperty('nextCursor');
			expect(result.structuredContent.transcript).toContain('… [truncated]');
			expect(result.structuredContent.transcript).not.toContain(longReply);
		});

		it('returns complete tool values in pages when maxToolValueLength is large', async () => {
			const longOutput = 'o'.repeat(60_000);
			const longTurn = turn('execution-1');
			longTurn.timeline = [
				{
					type: 'tool-call',
					kind: 'tool',
					name: 'lookup_order',
					toolCallId: 'call-1',
					input: { orderId: 'BAD-1' },
					output: longOutput,
					startTime: 1,
					endTime: 2,
					success: true,
				},
			];
			agentContextService.readSession.mockResolvedValue({
				...sessionDetail,
				executions: [longTurn, turn('execution-2')],
			});
			const args = { agentId: 'agent-1', sessionId: 'session-1', maxToolValueLength: 10_000_000 };

			const first = await callTool('get_agent_session', args);
			const second = await callTool('get_agent_session', {
				...args,
				cursor: first.structuredContent.nextCursor,
			});

			expect(first.structuredContent).toMatchObject({ ok: true, nextCursor: expect.any(String) });
			expect(first.structuredContent.transcript).toHaveLength(40_000);
			expect(second.structuredContent).toMatchObject({ ok: true, nextCursor: null });
			const transcript = `${first.structuredContent.transcript}${second.structuredContent.transcript}`;
			expect(transcript).toContain(`  Output: "${longOutput}"`);
			expect(transcript).toContain('User: Message execution-2');
			expect(transcript).not.toContain('… [truncated]');
		});

		it('leaves out tool values when maxToolValueLength is 0', async () => {
			agentContextService.readSession.mockResolvedValue(sessionDetail);

			const result = await callTool('get_agent_session', {
				agentId: 'agent-1',
				sessionId: 'session-1',
				maxToolValueLength: 0,
			});

			expect(result.structuredContent).toMatchObject({ ok: true, nextCursor: null });
			expect(result.structuredContent.transcript).toContain(
				'Tool call: lookup_order | kind=tool | failed | 1ms\n',
			);
			expect(result.structuredContent.transcript).not.toContain('Input:');
			expect(result.structuredContent.transcript).not.toContain('Output:');
		});

		it('returns only the requested turn in pages', async () => {
			agentContextService.readSession.mockResolvedValue(sessionDetail);

			const result = await callTool('get_agent_session', {
				agentId: 'agent-1',
				sessionId: 'session-1',
				executionId: 'execution-2',
				maxToolValueLength: 0,
			});

			expect(result.structuredContent).toMatchObject({ ok: true, nextCursor: null });
			expect(result.structuredContent.transcript).toContain('scope: single turn, turns: 1');
			expect(result.structuredContent.transcript).toContain('User: Message execution-2');
			expect(result.structuredContent.transcript).not.toContain('Message execution-1');
		});

		it('reports an unknown turn in pages', async () => {
			agentContextService.readSession.mockResolvedValue(sessionDetail);

			const result = await callTool('get_agent_session', {
				agentId: 'agent-1',
				sessionId: 'session-1',
				executionId: 'execution-9',
				maxToolValueLength: 0,
			});

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({ ok: false, code: 'execution_not_found' });
		});

		it('reports a cursor that does not match the transcript', async () => {
			agentContextService.readSession.mockResolvedValue(sessionDetail);

			const result = await callTool('get_agent_session', {
				agentId: 'agent-1',
				sessionId: 'session-1',
				cursor: 'not-a-cursor',
			});

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({ ok: false, code: 'invalid_cursor' });
		});

		it('reports an unknown session', async () => {
			agentContextService.readSession.mockResolvedValue(null);

			const result = await callTool('get_agent_session', {
				agentId: 'agent-1',
				sessionId: 'missing',
			});

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toEqual({
				ok: false,
				code: 'session_not_found',
				message: 'Session "missing" not found',
			});
		});
	});

	describe('discover_agent_assets', () => {
		it('lists Ollama as a provider that needs a credential, without a static model count', async () => {
			outboundHttp.transport.mockReturnValue({ asCustomFetch: () => vi.fn() } as never);
			const result = await callTool('discover_agent_assets', {
				projectId: 'project-1',
				kind: 'models',
			});

			expect(result.structuredContent).toEqual({
				ok: true,
				kind: 'models',
				data: {
					providers: [
						{ provider: 'openai', name: 'OpenAI', modelCount: 2 },
						{
							provider: 'ollama',
							name: 'Ollama',
							requiresCredential: true,
							credentialType: 'ollamaApi',
						},
					],
					hint: expect.stringContaining('list_credentials'),
				},
			});
		});

		it('limits a provider model list and suggests a query when truncated', async () => {
			agentModelCatalogService.getProviderModels.mockResolvedValue({
				provider: 'openrouter',
				verified: true,
				models: Array.from({ length: 385 }, (_, index) => ({
					id: `model-${index}`,
					name: `Model ${index}`,
					toolCall: true,
					reasoning: false,
					limits: { context: 100_000 },
					cost: { input: 1, output: 2 },
				})),
			});

			const result = await callTool('discover_agent_assets', {
				projectId: 'project-1',
				kind: 'models',
				provider: 'openrouter',
				credentialId: 'credential-1',
			});

			expect(agentModelCatalogService.getProviderModels).toHaveBeenCalledWith(
				user,
				'project-1',
				'openrouter',
				'credential-1',
			);
			expect(result.structuredContent.data).toMatchObject({
				provider: 'openrouter',
				verified: true,
				truncated: true,
				hint: expect.stringContaining('query'),
			});
			const data = result.structuredContent.data as { models: Array<{ id: string }> };
			expect(data.models).toHaveLength(50);
			expect(data.models[0].id).toBe('model-0');
			expect(JSON.stringify(result.structuredContent).length).toBeLessThan(20_000);
		});

		it('filters provider models by ID before applying the limit', async () => {
			agentModelCatalogService.getProviderModels.mockResolvedValue({
				provider: 'aws-bedrock',
				verified: false,
				models: [
					...Array.from({ length: 55 }, (_, index) => ({
						id: `other-${index}`,
						name: 'Claude Other',
						toolCall: true,
					})),
					{ id: 'anthropic/claude', name: 'Claude', toolCall: true },
				],
			});

			const result = await callTool('discover_agent_assets', {
				projectId: 'project-1',
				kind: 'models',
				provider: 'aws-bedrock',
				query: ' CLAUDE ',
			});

			expect(result.structuredContent.data).toMatchObject({
				provider: 'aws-bedrock',
				verified: false,
				models: [{ id: 'anthropic/claude', name: 'Claude', toolCall: true }],
				truncated: false,
			});
		});

		it('returns published and draft agents for kind=subagents', async () => {
			agentsService.findSummariesInProjects.mockResolvedValue([
				agentEntity({ id: 'agent-published', name: 'Published helper', activeVersionId: 'v1' }),
				agentEntity({ id: 'agent-draft', name: 'Draft helper', activeVersionId: null }),
			]);

			const result = await callTool('discover_agent_assets', {
				projectId: 'project-1',
				kind: 'subagents',
				query: ' helper ',
				excludeAgentId: 'agent-1',
			});

			expect(agentsService.findSummariesInProjects).toHaveBeenCalledWith(['project-1'], {
				query: 'helper',
				excludeAgentId: 'agent-1',
			});
			expect(result.structuredContent).toEqual({
				ok: true,
				kind: 'subagents',
				data: [
					{ agentId: 'agent-published', name: 'Published helper' },
					{ agentId: 'agent-draft', name: 'Draft helper' },
				],
			});
		});

		it('tells the client to use managed setup for Slack in kind=integrations', async () => {
			integrationPersistenceService.listChatIntegrations.mockReturnValue([
				{ type: 'slack', label: 'Slack', icon: 'slack', credentialTypes: ['slackApi'] },
				{ type: 'linear', label: 'Linear', icon: 'linear', credentialTypes: ['linearApi'] },
			] as never);

			const result = await callTool('discover_agent_assets', {
				projectId: 'project-1',
				kind: 'integrations',
			});

			const [slack, linear] = result.structuredContent.data as Array<Record<string, unknown>>;
			expect(slack.setupGuidance).toEqual(expect.stringContaining('no credentialId'));
			expect(linear).not.toHaveProperty('setupGuidance');
		});

		it('describes the required webhook settings in kind=integrations', async () => {
			integrationPersistenceService.listChatIntegrations.mockReturnValue([
				{
					type: 'webhook',
					label: 'Webhook',
					icon: 'webhook',
					credentialTypes: ['httpHeaderAuth', 'jwtAuth'],
				},
			] as never);

			const result = await callTool('discover_agent_assets', {
				projectId: 'project-1',
				kind: 'integrations',
			});

			const [webhook] = result.structuredContent.data as Array<Record<string, unknown>>;
			expect(webhook).toMatchObject({
				settingsRequired: true,
				settingsSchema: {
					properties: { authentication: { enum: ['none', 'headerAuth', 'jwtAuth'] } },
				},
				settingsGuidance: expect.stringContaining('Omit credentialId'),
			});
		});

		it('lists MCP registry servers for kind=mcpServers without a query', async () => {
			mcpRegistryService.list.mockResolvedValue([{ name: 'github' }] as never);

			const result = await callTool('discover_agent_assets', {
				projectId: 'project-1',
				kind: 'mcpServers',
			});

			expect(mcpRegistryService.list).toHaveBeenCalledWith(20, { includeGatewayActions: false });
			expect(mcpRegistryService.search).not.toHaveBeenCalled();
			expect(result.structuredContent).toMatchObject({
				ok: true,
				kind: 'mcpServers',
				data: [{ name: 'github' }],
			});
		});

		it('searches the MCP registry for kind=mcpServers with a query', async () => {
			mcpRegistryService.search.mockResolvedValue([]);

			await callTool('discover_agent_assets', {
				projectId: 'project-1',
				kind: 'mcpServers',
				query: 'github',
			});

			expect(mcpRegistryService.search).toHaveBeenCalledWith(['github'], {
				includeGatewayActions: false,
			});
			expect(mcpRegistryService.list).not.toHaveBeenCalled();
		});

		// Gateway credits actions are part of an experiment, so only its variant group finds them.
		it('includes Gateway credits actions only for the experiment variant', async () => {
			gatewayActionsFlagGate.isEnabled.mockResolvedValue(true);
			mcpRegistryService.list.mockResolvedValue([]);

			await callTool('discover_agent_assets', { projectId: 'project-1', kind: 'mcpServers' });

			expect(mcpRegistryService.list).toHaveBeenCalledWith(20, { includeGatewayActions: true });
		});
	});

	describe('verify_agent_mcp_server', () => {
		const input = {
			projectId: 'project-1',
			name: 'srv',
			url: 'https://mcp.test',
			transport: 'streamableHttp',
			authentication: 'none',
		};

		it('returns ok: false when the MCP connection fails', async () => {
			outboundHttp.transport.mockReturnValue({ asCustomFetch: () => vi.fn() } as never);
			listMcpServerToolsMock.mockRejectedValue(
				new OperationalError('MCP server "srv" connection failed: fetch failed'),
			);

			const result = await callTool('verify_agent_mcp_server', input);

			expect(result.structuredContent).toEqual({
				ok: false,
				error: 'MCP server "srv" connection failed: fetch failed',
			});
			expect(result.isError).toBe(true);
		});

		it('connects and returns the server tool list', async () => {
			outboundHttp.transport.mockReturnValue({ asCustomFetch: () => vi.fn() } as never);
			listMcpServerToolsMock.mockResolvedValue([{ name: 'echo', description: 'Echo' }]);

			const result = await callTool('verify_agent_mcp_server', input);

			expect(listMcpServerToolsMock).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'srv', url: 'https://mcp.test', authentication: 'none' }),
				expect.objectContaining({ projectId: 'project-1' }),
			);
			expect(result.structuredContent).toEqual({
				ok: true,
				tools: [{ name: 'echo', description: 'Echo' }],
			});
		});

		it('rejects toolPermissions keys that match no tool of the server', async () => {
			outboundHttp.transport.mockReturnValue({ asCustomFetch: () => vi.fn() } as never);
			listMcpServerToolsMock.mockResolvedValue([{ name: 'echo', description: 'Echo' }]);

			const result = await callTool('verify_agent_mcp_server', {
				...input,
				toolPermissions: {
					categories: { read: 'always_allow', write: 'blocked' },
					tools: { srv_echo: 'blocked', ecoh: 'blocked' },
				},
			});

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({ ok: false });
			expect(JSON.stringify(result.structuredContent)).toContain('ecoh');
			expect(JSON.stringify(result.structuredContent)).not.toContain('srv_echo,');
			expect(JSON.stringify(result.structuredContent)).toContain('Valid tool names: echo');
		});

		it('accepts raw and server-prefixed toolPermissions keys', async () => {
			outboundHttp.transport.mockReturnValue({ asCustomFetch: () => vi.fn() } as never);
			listMcpServerToolsMock.mockResolvedValue([{ name: 'echo', description: 'Echo' }]);

			const result = await callTool('verify_agent_mcp_server', {
				...input,
				toolPermissions: {
					categories: { read: 'always_allow', write: 'blocked' },
					tools: { srv_echo: 'blocked' },
				},
			});

			expect(result.structuredContent).toMatchObject({ ok: true });
		});

		it('requires a credential for authenticated servers', async () => {
			const result = await callTool('verify_agent_mcp_server', {
				...input,
				authentication: 'bearerAuth',
			});

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error: 'credential is required when authentication is not none',
			});
			expect(listMcpServerToolsMock).not.toHaveBeenCalled();
		});

		it('rejects a credential the user cannot access', async () => {
			const result = await callTool('verify_agent_mcp_server', {
				...input,
				authentication: 'bearerAuth',
				credential: 'cred-x',
			});

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error: 'Credential not found or not accessible',
			});
			expect(listMcpServerToolsMock).not.toHaveBeenCalled();
		});

		describe('credential usage', () => {
			const authInput = {
				...input,
				url: 'https://other.test/mcp',
				authentication: 'headerAuth',
				credential: 'cred-1',
			};

			/** Answers the finder per scope: `connect` and `read` lookups. */
			function grantCredential(grant: { connect: boolean; isGlobal?: boolean }) {
				const entity = { id: 'cred-1', isGlobal: grant.isGlobal ?? false, isResolvable: false };
				credentialsFinderService.findCredentialForUser.mockImplementation(
					async (_id, _user, scopes) =>
						(scopes.includes('credential:connect') ? grant.connect : true)
							? (entity as never)
							: null,
				);
			}

			beforeEach(() => {
				outboundHttp.transport.mockReturnValue({ asCustomFetch: () => vi.fn() } as never);
				credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
					{ id: 'cred-1', name: 'hdr', type: 'httpHeaderAuth' },
				] as never);
				listMcpServerToolsMock.mockResolvedValue([]);
			});

			it('rejects a credential the user can only read', async () => {
				grantCredential({ connect: false });

				const result = await callTool('verify_agent_mcp_server', authInput);

				expect(result.isError).toBe(true);
				expect(result.structuredContent).toMatchObject({
					error: 'Credential not found or not accessible',
				});
				expect(listMcpServerToolsMock).not.toHaveBeenCalled();
			});

			it('accepts a credential the user can connect', async () => {
				grantCredential({ connect: true });

				const result = await callTool('verify_agent_mcp_server', authInput);

				expect(result.structuredContent).toEqual({ ok: true, tools: [] });
				expect(listMcpServerToolsMock).toHaveBeenCalledWith(
					expect.objectContaining({ credential: 'cred-1' }),
					expect.anything(),
				);
			});

			it('accepts a readable global credential', async () => {
				grantCredential({ connect: false, isGlobal: true });

				const result = await callTool('verify_agent_mcp_server', authInput);

				expect(result.structuredContent).toEqual({ ok: true, tools: [] });
				expect(listMcpServerToolsMock).toHaveBeenCalled();
			});

			it('rejects a usable credential that the project cannot use', async () => {
				grantCredential({ connect: true });
				credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);

				const result = await callTool('verify_agent_mcp_server', authInput);

				expect(result.isError).toBe(true);
				expect(listMcpServerToolsMock).not.toHaveBeenCalled();
			});
		});

		it('accepts a templated registry URL and passes it through for resolution', async () => {
			outboundHttp.transport.mockReturnValue({ asCustomFetch: () => vi.fn() } as never);
			listMcpServerToolsMock.mockResolvedValue([{ name: 'genie_ask', description: 'Ask' }]);
			const templatedUrl = '={{$self["host"]}}/api/2.0/mcp/genie';

			const result = await callTool('verify_agent_mcp_server', {
				...input,
				url: templatedUrl,
				metadata: { nodeTypeName: '@n8n/mcp-registry.databricksGenie' },
			});

			expect(listMcpServerToolsMock).toHaveBeenCalledWith(
				expect.objectContaining({ url: templatedUrl }),
				expect.objectContaining({ projectId: 'project-1' }),
			);
			expect(result.structuredContent).toEqual({
				ok: true,
				tools: [{ name: 'genie_ask', description: 'Ask' }],
			});
		});

		// Discovery returns a registry server by its title, which can have spaces, and the
		// guide says to verify with the same name. The Agent config accepts such a name.
		it('accepts the name that discovery returns, spaces included', () => {
			const schema = z.object(
				tools.get('verify_agent_mcp_server')!.config.inputSchema as z.ZodRawShape,
			);

			expect(schema.safeParse({ ...input, name: 'Read web page' }).success).toBe(true);
			expect(schema.safeParse({ ...input, name: '   ' }).success).toBe(false);
			expect(schema.safeParse({ ...input, name: 'x'.repeat(65) }).success).toBe(false);
		});

		it('rejects a templated URL with no registry node to resolve it', async () => {
			const result = await callTool('verify_agent_mcp_server', {
				...input,
				url: '={{$self["host"]}}/api/2.0/mcp/genie',
			});

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error: 'A templated server URL needs metadata.nodeTypeName so the registry can resolve it',
			});
			expect(listMcpServerToolsMock).not.toHaveBeenCalled();
		});
	});

	describe('get_agent', () => {
		it('returns the agent snapshot with sidecars and configHash', async () => {
			const config = {
				...baseConfig,
				tools: [{ type: 'custom' as const, id: 'my_tool' }],
				tasks: [{ type: 'task' as const, id: 'task-1', enabled: true }],
			};
			agentsService.findByIdForUser.mockResolvedValue(
				agentEntity({
					schema: config,
					tools: { my_tool: { code: 'code', descriptor: { name: 'my_tool' } } },
				}),
			);
			agentValidationService.validateAgentIsRunnable.mockResolvedValue({
				missing: ['credential:model'],
			} as never);
			agentSkillsService.listSkills.mockResolvedValue({
				'skill-1': {
					name: 'Skill',
					description: 'Use for tests',
					instructions: 'Read the guide.',
					references: [
						{ path: 'references/guide.md', content: 'Guide text.' },
						{ path: 'assets/logo.png', content: 'AP8=', isBinary: true },
					],
				},
			});
			agentTaskService.list.mockResolvedValue([
				{ id: 'task-1', name: 'Daily' },
				{ id: 'task-2', name: 'Detached' },
			] as never);

			const result = await callTool('get_agent', { projectId: 'project-1', agentId: 'agent-1' });

			expect(result.structuredContent).toMatchObject({
				ok: true,
				agent: expect.objectContaining({ id: 'agent-1', published: false }),
				configHash: getAgentConfigHash({ ...config, integrations: [] }),
				isRunnable: false,
				missing: ['credential:model'],
				// A file shows its path and size. The content stays out of the result.
				skills: {
					'skill-1': {
						name: 'Skill',
						instructions: 'Read the guide.',
						references: [
							{ path: 'references/guide.md', characterCount: 11 },
							{ path: 'assets/logo.png', characterCount: 4, isBinary: true },
						],
					},
				},
				tasks: [
					{ id: 'task-1', name: 'Daily', enabled: true },
					{ id: 'task-2', name: 'Detached', enabled: false },
				],
				customTools: [{ id: 'my_tool', descriptor: { name: 'my_tool' } }],
			});
			expect(JSON.stringify(result.structuredContent)).not.toContain('Guide text.');
			expect(JSON.stringify(result.structuredContent)).not.toContain('AP8=');
			expect(result.structuredContent).toHaveProperty('skillHashes.skill-1');
		});

		it('reports integrations separately and omits them from the editable config', async () => {
			const integration = { type: 'telegram', credentialId: 'cred-1' };
			agentsService.findByIdForUser.mockResolvedValue(
				agentEntity({ activeVersionId: 'v1', integrations: [integration] }),
			);
			agentValidationService.validateAgentIsRunnable.mockResolvedValue({ missing: [] } as never);
			agentSkillsService.listSkills.mockResolvedValue([] as never);
			agentTaskService.list.mockResolvedValue([] as never);

			const result = await callTool('get_agent', { projectId: 'project-1', agentId: 'agent-1' });

			expect(result.structuredContent.integrations).toEqual([integration]);
			expect(result.structuredContent.config).not.toHaveProperty('integrations');
		});

		it('lists the pinned skills that have a newer version', async () => {
			const pinnedRef = {
				type: 'skill' as const,
				id: 'brand_voice',
				versionId: '0b2c6f1e-7d3a-4c1b-9f2e-5a6b7c8d9e0f',
			};
			const skill = { name: 'Brand voice', description: 'Voice', instructions: 'Old text.' };
			agentsService.findByIdForUser.mockResolvedValue(
				agentEntity({
					schema: storedAgentConfig({ ...baseConfig, skills: [pinnedRef] }),
					tools: {},
				}),
			);
			agentValidationService.validateAgentIsRunnable.mockResolvedValue({ missing: [] } as never);
			agentSkillsService.listSkills.mockResolvedValue({ brand_voice: skill });
			agentTaskService.list.mockResolvedValue([] as never);
			agentSkillRefs.findOutdatedSkillIds.mockResolvedValueOnce(['brand_voice']);

			const result = await callTool('get_agent', { projectId: 'project-1', agentId: 'agent-1' });

			expect(result.structuredContent).toMatchObject({ outdatedSkillIds: ['brand_voice'] });
			expect(agentSkillRefs.findOutdatedSkillIds).toHaveBeenCalledWith(
				[pinnedRef],
				{ brand_voice: skill },
				{},
			);
		});

		it('returns the stored skill refs, and config.replace of that config keeps them', async () => {
			const skillRefs = [
				{ type: 'skill' as const, id: 'zeta' },
				{
					type: 'skill' as const,
					id: 'alpha',
					versionId: '0b2c6f1e-7d3a-4c1b-9f2e-5a6b7c8d9e0f',
				},
				{ type: 'skill' as const, id: 'mid' },
			];
			const agent = agentEntity({
				schema: storedAgentConfig({ ...baseConfig, skills: skillRefs }),
				tools: {},
			});
			useRealCustomToolPersistence(agent);
			agentValidationService.validateAgentIsRunnable.mockResolvedValue({ missing: [] } as never);
			agentSkillsService.listSkills.mockResolvedValue([] as never);
			agentTaskService.list.mockResolvedValue([] as never);

			const read = await callTool('get_agent', { projectId: 'project-1', agentId: 'agent-1' });
			const { config, configHash } = read.structuredContent as {
				config: AgentJsonConfig;
				configHash: string;
			};

			expect(config.skills).toEqual(skillRefs);
			expect(configHash).toBe(
				getAgentConfigHash({ ...baseConfig, skills: skillRefs, integrations: [] }),
			);

			const written = await callTool('mutate_agent', {
				projectId: 'project-1',
				agentId: 'agent-1',
				baseConfigHash: configHash,
				operation: { type: 'config.replace', config },
			});

			expect(written.structuredContent).toMatchObject({ ok: true, configHash });
			await expect(agentSkillRefs.refsForDraft(agent, {})).resolves.toEqual(skillRefs);
		});

		it('returns an error result for an unknown agent', async () => {
			agentsService.findByIdForUser.mockResolvedValue(null);

			const result = await callTool('get_agent', { projectId: 'project-1', agentId: 'nope' });

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({ error: 'Agent "nope" not found' });
		});

		it('returns a published version snapshot without a configHash when versionId is passed', async () => {
			agentPublishService.getVersion.mockResolvedValue({
				agent: agentEntity({ activeVersionId: 'v0' }),
				version: {
					versionId: 'v0',
					agentId: 'agent-1',
					author: 'Ada Lovelace',
					createdAt: new Date('2026-01-01T00:00:00.000Z'),
				},
				definition: {
					schema: {
						...baseConfig,
						tasks: [{ type: 'task', id: 'task-1', enabled: true }],
						integrations: [{ type: 'slack', credentialId: 'cred-1' }],
					},
					tools: { my_tool: { code: 'code', descriptor: { name: 'my_tool' } } },
					skills: { 'skill-1': { name: 'Skill' } },
					tasks: new Map([
						[
							'task-1',
							{
								name: 'Daily',
								objective: 'Summarize',
								cronExpression: '0 9 * * *',
							},
						],
					]),
				},
			} as never);

			const result = await callTool('get_agent', { agentId: 'agent-1', versionId: 'v0' });

			expect(agentPublishService.getVersion).toHaveBeenCalledWith('agent-1', 'project-1', 'v0');
			expect(result.structuredContent).toMatchObject({
				ok: true,
				agent: expect.objectContaining({ id: 'agent-1', published: true }),
				version: {
					versionId: 'v0',
					author: 'Ada Lovelace',
					createdAt: '2026-01-01T00:00:00.000Z',
					isActive: true,
				},
				skills: { 'skill-1': { name: 'Skill' } },
				tasks: [expect.objectContaining({ id: 'task-1', enabled: true })],
				customTools: [{ id: 'my_tool', descriptor: { name: 'my_tool' } }],
			});
			expect(result.structuredContent.config).not.toHaveProperty('integrations');
			expect(result.structuredContent).not.toHaveProperty('configHash');
		});

		it('returns an error result for an unknown versionId', async () => {
			agentPublishService.getVersion.mockRejectedValue(
				new Error('Version "v9" not found for agent "agent-1"'),
			);

			const result = await callTool('get_agent', { agentId: 'agent-1', versionId: 'v9' });

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error: 'Version "v9" not found for agent "agent-1"',
			});
		});

		it('reads bounded reference text from an attached draft skill under agent:read without requiring skill scopes', async () => {
			const fullContent = `${'x'.repeat(50 * 1024)}End`;
			const skill = {
				name: 'Skill',
				description: 'Use for tests',
				instructions: 'Read the guide.',
				references: [
					{ path: 'references/guide.md', content: fullContent },
					{ path: 'references/other.md', content: 'Other text.' },
					{ path: 'assets/logo.png', content: 'AP8=', isBinary: true as const },
				],
			};
			agentsService.findByIdForUser.mockResolvedValue(agentEntity());
			agentSkillsService.getSkill.mockResolvedValue(skill);

			const initial = await callTool('get_agent', { agentId: 'agent-1', skillId: 'skill-1' });
			expect(initial.isError).toBeFalsy();
			expect(agentSkillsService.getSkill).toHaveBeenCalledWith('agent-1', 'project-1', 'skill-1');
			expect(userHasScopesMock).toHaveBeenCalledWith(user, ['agent:read'], false, {
				projectId: 'project-1',
			});
			expect(initial.structuredContent).toMatchObject({
				ok: true,
				agentId: 'agent-1',
				skillId: 'skill-1',
				skillHash: getAgentSkillHash(skill),
				omittedReferencePaths: ['references/other.md'],
			});
			expect(JSON.stringify(initial.structuredContent)).not.toContain('AP8=');

			const firstRef = (
				initial.structuredContent.skill as {
					references: Array<{ content?: string; nextOffset?: number; contentTruncated?: boolean }>;
				}
			).references[0];
			expect(firstRef.contentTruncated).toBe(true);
			expect(firstRef.nextOffset).toBeGreaterThan(0);

			const next = await callTool('get_agent', {
				agentId: 'agent-1',
				skillId: 'skill-1',
				referencePath: 'references/guide.md',
				referenceOffset: firstRef.nextOffset,
			});
			expect(next.isError).toBeFalsy();
			expect(next.structuredContent).toMatchObject({
				ok: true,
				skill: {
					references: [
						{ path: 'references/guide.md', content: fullContent.slice(firstRef.nextOffset) },
						{ path: 'references/other.md', characterCount: 11 },
						{ path: 'assets/logo.png', characterCount: 4, isBinary: true },
					],
				},
			});
		});

		it('reads reference text from the skill version used by a published Agent versionId', async () => {
			agentsService.findByIdForUser.mockResolvedValue(agentEntity({ activeVersionId: 'v0' }));
			agentPublishService.getVersion.mockResolvedValue({
				agent: agentEntity({ activeVersionId: 'v0' }),
				version: {
					versionId: 'v0',
					agentId: 'agent-1',
					author: 'Ada Lovelace',
					createdAt: new Date('2026-01-01T00:00:00.000Z'),
				},
				definition: {
					schema: baseConfig,
					tools: {},
					skills: {
						'skill-1': {
							name: 'Skill v1',
							description: 'Published skill',
							instructions: 'Use v1 guide.',
							references: [{ path: 'references/v1-only.md', content: 'Version 1 text.' }],
						},
					},
					tasks: new Map(),
				},
			} as never);

			const result = await callTool('get_agent', {
				agentId: 'agent-1',
				versionId: 'v0',
				skillId: 'skill-1',
				referencePath: 'references/v1-only.md',
			});

			expect(result.isError).toBeFalsy();
			expect(agentPublishService.getVersion).toHaveBeenCalledWith('agent-1', 'project-1', 'v0');
			expect(agentSkillsService.getSkill).not.toHaveBeenCalled();
			expect(result.structuredContent).toMatchObject({
				ok: true,
				agentId: 'agent-1',
				versionId: 'v0',
				skillId: 'skill-1',
				skill: {
					name: 'Skill v1',
					references: [{ path: 'references/v1-only.md', content: 'Version 1 text.' }],
				},
			});
			expect(result.structuredContent).not.toHaveProperty('skillHash');
		});

		it('refuses invalid attached-skill reference reads in get_agent', async () => {
			agentsService.findByIdForUser.mockResolvedValue(agentEntity());

			const missingSkillId = await callTool('get_agent', {
				agentId: 'agent-1',
				referencePath: 'references/guide.md',
			});
			expect(missingSkillId.isError).toBe(true);
			expect(missingSkillId.structuredContent).toMatchObject({
				error: 'Pass skillId with referencePath or referenceOffset.',
			});

			const missingPath = await callTool('get_agent', {
				agentId: 'agent-1',
				skillId: 'skill-1',
				referenceOffset: 10,
			});
			expect(missingPath.isError).toBe(true);
			expect(missingPath.structuredContent).toMatchObject({
				error: 'Pass referencePath with referenceOffset.',
			});

			agentSkillsService.getSkill.mockResolvedValue({
				name: 'Skill',
				description: 'Use for tests',
				instructions: 'Read the guide.',
				references: [{ path: 'references/guide.md', content: 'Guide.' }],
			});
			const missingRef = await callTool('get_agent', {
				agentId: 'agent-1',
				skillId: 'skill-1',
				referencePath: 'references/missing.md',
			});
			expect(missingRef.isError).toBe(true);
			expect(missingRef.structuredContent).toMatchObject({
				error: 'Skill reference not found: references/missing.md',
			});
		});
	});

	describe('project resolution', () => {
		beforeEach(() => {
			agentValidationService.validateAgentIsRunnable.mockResolvedValue({ missing: [] } as never);
			agentSkillsService.listSkills.mockResolvedValue([] as never);
			agentTaskService.list.mockResolvedValue([] as never);
		});

		it('resolves the project from the agentId', async () => {
			agentsService.findByIdForUser.mockResolvedValue(agentEntity({ projectId: 'project-9' }));

			const result = await callTool('get_agent', { agentId: 'agent-1' });

			expect(agentsService.findByIdForUser).toHaveBeenCalledWith('agent-1', user);
			expect(userHasScopesMock).toHaveBeenCalledWith(user, ['agent:read'], false, {
				projectId: 'project-9',
			});
			expect(result.structuredContent).toMatchObject({ ok: true });
		});

		it('returns an error when the agentId resolves to no accessible agent', async () => {
			agentsService.findByIdForUser.mockResolvedValue(null);

			const result = await callTool('get_agent', { agentId: 'ghost' });

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({ error: 'Agent "ghost" not found' });
		});

		it('applies a mutation against the resolved project', async () => {
			agentsService.findByIdForUser.mockResolvedValue(agentEntity({ projectId: 'project-9' }));
			agentConfigService.updateConfig.mockResolvedValue({
				config: baseConfig,
				configHash: getAgentConfigHash(baseConfig),
				updatedAt: 'now',
				versionId: 'v2',
			});

			const result = await callTool('mutate_agent', {
				agentId: 'agent-1',
				baseConfigHash: getAgentConfigHash(composedConfig),
				operation: { type: 'config.replace', config: { name: 'My Agent' } },
			});

			expect(agentConfigService.updateConfig).toHaveBeenCalledWith(
				'agent-1',
				'project-9',
				{ name: 'My Agent' },
				user,
				{
					baseConfigHash: getAgentConfigHash(composedConfig),
					clearOmittedOptionalFields: true,
					modifiedBy: 'mcp',
				},
			);
			expect(result.structuredContent).toMatchObject({ ok: true });
		});
	});

	describe('update_agent_integration connect', () => {
		const input = {
			agentId: 'agent-1',
			action: 'connect',
			type: 'slack',
			credentialId: 'cred-1',
		};

		beforeEach(() => {
			agentsService.findByIdForUser.mockResolvedValue(agentEntity({ activeVersionId: 'v1' }));
			integrationManagementService.connect.mockResolvedValue({
				integration: { type: 'slack', credentialId: 'cred-1' },
				savedAgent: agentEntity({
					activeVersionId: 'v1',
					integrations: [{ type: 'slack', credentialId: 'cred-1' }],
				}),
			});
		});

		it('persists and connects the channel without publishing for a published Agent', async () => {
			userHasScopesMock.mockImplementation(
				async (_user: unknown, scopes: string[]) => !scopes.includes('agent:publish'),
			);

			const result = await callTool('update_agent_integration', input);

			expect(integrationManagementService.connect).toHaveBeenCalledWith({
				agent: expect.objectContaining({ id: 'agent-1' }),
				user,
				integration: { type: 'slack', credentialId: 'cred-1' },
				modifiedBy: 'mcp',
			});
			expect(agentPublishService.publishAgent).not.toHaveBeenCalled();
			expect(userHasScopesMock).toHaveBeenCalledWith(user, ['agent:update'], false, {
				projectId: 'project-1',
			});
			expect(userHasScopesMock).not.toHaveBeenCalledWith(user, ['agent:publish'], false, {
				projectId: 'project-1',
			});
			expect(result.structuredContent).toMatchObject({
				ok: true,
				configured: true,
				connected: true,
				published: true,
				activeVersionId: 'v1',
			});
		});

		it('persists without publishing, connecting, or broadcasting for an unpublished Agent', async () => {
			agentsService.findByIdForUser.mockResolvedValue(agentEntity({ activeVersionId: null }));
			integrationManagementService.connect.mockResolvedValue({
				integration: { type: 'slack', credentialId: 'cred-1' },
				savedAgent: agentEntity({
					activeVersionId: null,
					integrations: [{ type: 'slack', credentialId: 'cred-1' }],
				}),
			});

			const result = await callTool('update_agent_integration', input);

			expect(integrationManagementService.connect).toHaveBeenCalledWith({
				agent: expect.objectContaining({ id: 'agent-1' }),
				user,
				integration: { type: 'slack', credentialId: 'cred-1' },
				modifiedBy: 'mcp',
			});
			expect(agentPublishService.publishAgent).not.toHaveBeenCalled();
			expect(result.structuredContent).toMatchObject({
				ok: true,
				configured: true,
				connected: false,
				published: false,
				activeVersionId: null,
			});
		});

		it('forwards a replacement so the swap happens in one operation', async () => {
			await callTool('update_agent_integration', {
				...input,
				replacesCredentialId: 'cred-0',
			});

			expect(integrationManagementService.connect).toHaveBeenCalledWith({
				agent: expect.objectContaining({ id: 'agent-1' }),
				user,
				integration: { type: 'slack', credentialId: 'cred-1' },
				replaces: { type: 'slack', credentialId: 'cred-0' },
				modifiedBy: 'mcp',
			});
		});

		it('connects a channel that runs without a credential', async () => {
			const settings = { authentication: 'none' };

			await callTool('update_agent_integration', {
				agentId: 'agent-1',
				action: 'connect',
				type: 'webhook',
				settings,
			});

			expect(integrationManagementService.connect).toHaveBeenCalledWith({
				agent: expect.objectContaining({ id: 'agent-1' }),
				user,
				integration: { type: 'webhook', credentialId: '', settings },
				modifiedBy: 'mcp',
			});
		});

		it('leaves the webhook settings check to the integration', async () => {
			integrationManagementService.connect.mockRejectedValueOnce(
				new Error('This webhook authentication needs a credential'),
			);

			const result = await callTool('update_agent_integration', {
				agentId: 'agent-1',
				action: 'connect',
				type: 'webhook',
				settings: { authentication: 'headerAuth' },
			});

			expect(integrationManagementService.connect).toHaveBeenCalledWith(
				expect.objectContaining({
					integration: {
						type: 'webhook',
						credentialId: '',
						settings: { authentication: 'headerAuth' },
					},
				}),
			);
			expect(result.structuredContent).toMatchObject({
				error: 'This webhook authentication needs a credential',
			});
		});

		it('connects no other channel without a credential', async () => {
			const result = await callTool('update_agent_integration', {
				agentId: 'agent-1',
				action: 'connect',
				type: 'n8n_chat',
				settings: { authentication: 'none' },
			});

			expect(result.isError).toBe(true);
			expect(integrationManagementService.connect).not.toHaveBeenCalled();
		});

		it('requires settings for telegram integrations', async () => {
			integrationManagementService.connect.mockRejectedValueOnce(
				new Error('Telegram integration settings are required'),
			);
			const result = await callTool('update_agent_integration', { ...input, type: 'telegram' });

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error: 'Telegram integration settings are required',
			});
			expect(integrationManagementService.connect).toHaveBeenCalled();
		});

		it('rejects a credential whose type the integration does not support', async () => {
			integrationManagementService.connect.mockRejectedValueOnce(
				new Error('Slack integrations do not support telegramApi credentials'),
			);

			const result = await callTool('update_agent_integration', input);

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error: 'Slack integrations do not support telegramApi credentials',
			});
			expect(integrationManagementService.connect).toHaveBeenCalled();
		});
	});

	describe('update_agent_integration Slack credential', () => {
		const input = {
			agentId: 'agent-1',
			action: 'connect',
			type: 'slack',
			credentialId: 'cred-1',
		};

		beforeEach(() => {
			agentsService.findByIdForUser.mockResolvedValue(agentEntity({ activeVersionId: 'v1' }));
			integrationManagementService.connect.mockResolvedValue({
				integration: { type: 'slack', credentialId: 'cred-1' },
				savedAgent: agentEntity({
					activeVersionId: 'v1',
					integrations: [{ type: 'slack', credentialId: 'cred-1' }],
				}),
			});
		});

		it('returns the request URL and a warning for a Slack app that n8n did not create', async () => {
			const result = await callTool('update_agent_integration', input);

			expect(slackManagedSetup.isAppConfiguredForAgent).toHaveBeenCalledWith(
				'cred-1',
				expect.objectContaining({ id: 'agent-1' }),
				user,
			);
			expect(result.isError).toBeUndefined();
			expect(result.structuredContent).toMatchObject({
				ok: true,
				configured: true,
				connected: true,
				slackApp: {
					configuredForAgent: false,
					requestUrl: slackManifest.settings.event_subscriptions.request_url,
					manifest: slackManifest,
				},
				warning: expect.stringContaining('could not confirm'),
			});
		});

		it('reports the app as unverified when the check fails after the connect is saved', async () => {
			slackManagedSetup.isAppConfiguredForAgent.mockRejectedValue(new Error('decrypt failed'));

			const result = await callTool('update_agent_integration', input);

			expect(integrationManagementService.connect).toHaveBeenCalled();
			expect(result.isError).toBeUndefined();
			expect(result.structuredContent).toMatchObject({
				ok: true,
				configured: true,
				slackApp: {
					configuredForAgent: false,
					requestUrl: slackManifest.settings.event_subscriptions.request_url,
				},
				warning: expect.stringContaining('could not confirm'),
			});
		});

		it('returns no warning for a Slack app that n8n created', async () => {
			slackManagedSetup.isAppConfiguredForAgent.mockResolvedValue(true);

			const result = await callTool('update_agent_integration', input);

			expect(result.structuredContent).toMatchObject({
				ok: true,
				slackApp: { configuredForAgent: true },
			});
			expect(result.structuredContent).not.toHaveProperty('warning');
			expect(slackManualSetup.getManifest).not.toHaveBeenCalled();
		});

		it('does not describe a Slack app for other integration types', async () => {
			integrationManagementService.connect.mockResolvedValue({
				integration: { type: 'linear', credentialId: 'cred-1' },
				savedAgent: agentEntity({ activeVersionId: 'v1' }),
			});

			const result = await callTool('update_agent_integration', { ...input, type: 'linear' });

			expect(result.structuredContent).not.toHaveProperty('slackApp');
			expect(slackManagedSetup.isAppConfiguredForAgent).not.toHaveBeenCalled();
		});
	});

	describe('update_agent_integration Slack managed setup', () => {
		const input = { agentId: 'agent-1', action: 'connect', type: 'slack' };

		beforeEach(() => {
			// A fresh install stores this Agent's ID on the new bot credential.
			slackManagedSetup.isAppConfiguredForAgent.mockResolvedValue(true);
		});
		const managerCredential = {
			id: 'manager-1',
			name: 'Workspace credentials',
			connected: true,
			reconnectRequired: false,
			workspaces: [{ id: 'T1', name: 'Acme', connected: false }],
		};

		it('reports the setup steps when this instance cannot create Slack apps', async () => {
			slackManagedSetup.getSetupState.mockResolvedValue({
				managedSetupAvailable: false,
				managerCredentials: [],
			});

			const result = await callTool('update_agent_integration', input);

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				ok: false,
				code: 'slack_managed_setup_unavailable',
				configured: false,
				agentUrl: 'https://n8n.test/projects/project-1/agents/agent-1',
				slackApp: { requestUrl: slackManifest.settings.event_subscriptions.request_url },
			});
			expect(integrationManagementService.connect).not.toHaveBeenCalled();
			expect(slackManagedSetup.installApp).not.toHaveBeenCalled();
		});

		it('links to the Agent when no Slack workspace is connected', async () => {
			slackManagedSetup.getSetupState.mockResolvedValue({
				managedSetupAvailable: true,
				managerCredentials: [],
			});

			const result = await callTool('update_agent_integration', input);

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				ok: false,
				code: 'slack_workspace_not_connected',
				agentUrl: 'https://n8n.test/projects/project-1/agents/agent-1',
			});
			expect(slackManagedSetup.installApp).not.toHaveBeenCalled();
		});

		it('names the workspace credentials to reconnect when none is ready to use', async () => {
			slackManagedSetup.getSetupState.mockResolvedValue({
				managedSetupAvailable: true,
				managerCredentials: [
					{ ...managerCredential, reconnectRequired: true },
					{ ...managerCredential, id: 'manager-2', connected: false },
					{ ...managerCredential, id: 'manager-3', workspaces: [] },
				],
			});

			const result = await callTool('update_agent_integration', input);

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				ok: false,
				code: 'slack_manager_reconnect_required',
				agentUrl: 'https://n8n.test/projects/project-1/agents/agent-1',
				managerCredentials: [
					{ managerCredentialId: 'manager-1', name: 'Workspace credentials' },
					{ managerCredentialId: 'manager-2', name: 'Workspace credentials' },
					{ managerCredentialId: 'manager-3', name: 'Workspace credentials' },
				],
			});
			expect(slackManagedSetup.installApp).not.toHaveBeenCalled();
		});

		it('lists the workspaces to choose from without installing anything', async () => {
			slackManagedSetup.getSetupState.mockResolvedValue({
				managedSetupAvailable: true,
				managerCredentials: [
					managerCredential,
					{ ...managerCredential, id: 'manager-2', reconnectRequired: true },
				],
			});

			const result = await callTool('update_agent_integration', input);

			expect(slackManagedSetup.getSetupState).toHaveBeenCalledWith({
				projectId: 'project-1',
				agentId: 'agent-1',
				user,
			});
			expect(result.structuredContent).toEqual({
				ok: true,
				status: 'workspace_selection_required',
				agentId: 'agent-1',
				configured: false,
				managerCredentials: [
					{
						managerCredentialId: 'manager-1',
						name: 'Workspace credentials',
						workspaces: [{ workspaceId: 'T1', name: 'Acme', connected: false }],
					},
				],
				nextStep: expect.any(String),
			});
			expect(slackManagedSetup.installApp).not.toHaveBeenCalled();
			expect(integrationManagementService.connect).not.toHaveBeenCalled();
			expect(telemetry.track).toHaveBeenCalledWith(
				USER_CALLED_MCP_TOOL_EVENT,
				expect.objectContaining({
					tool_name: 'update_agent_integration',
					parameters: expect.objectContaining({ setup: 'managed_discovery' }),
				}),
			);
		});

		it('installs the Slack app in the chosen workspace and connects the channel', async () => {
			const saved = agentEntity({
				activeVersionId: 'v1',
				integrations: [{ type: 'slack', credentialId: 'bot-1' }],
			});
			agentsService.findByIdForUser
				.mockResolvedValueOnce(agentEntity({ activeVersionId: 'v1' }))
				.mockResolvedValueOnce(saved);
			slackManagedSetup.installApp.mockResolvedValue({
				status: 'connected',
				appId: 'A1',
				credentialId: 'bot-1',
			});

			const result = await callTool('update_agent_integration', {
				...input,
				managerCredentialId: 'manager-1',
				workspaceId: 'T1',
			});

			expect(userHasScopesMock).toHaveBeenCalledWith(user, ['credential:create'], false, {
				projectId: 'project-1',
			});
			expect(slackManagedSetup.installApp).toHaveBeenCalledWith({
				projectId: 'project-1',
				agentId: 'agent-1',
				user,
				managerCredentialId: 'manager-1',
				workspaceId: 'T1',
				modifiedBy: 'mcp',
			});
			expect(result.structuredContent).toEqual({
				ok: true,
				agentId: 'agent-1',
				integration: { type: 'slack', credentialId: 'bot-1' },
				configured: true,
				connected: true,
				appId: 'A1',
				slackApp: { configuredForAgent: true },
				published: true,
				activeVersionId: 'v1',
				configHash: getAgentConfigHash({
					...baseConfig,
					integrations: [{ type: 'slack', credentialId: 'bot-1' }],
				}),
			});
			expect(integrationManagementService.connect).not.toHaveBeenCalled();
		});

		it('reports an install on an unpublished Agent as configured but not connected', async () => {
			agentsService.findByIdForUser.mockResolvedValue(
				agentEntity({ integrations: [{ type: 'slack', credentialId: 'bot-1' }] }),
			);
			slackManagedSetup.installApp.mockResolvedValue({
				status: 'connected',
				appId: 'A1',
				credentialId: 'bot-1',
			});

			const result = await callTool('update_agent_integration', {
				...input,
				managerCredentialId: 'manager-1',
				workspaceId: 'T1',
			});

			expect(result.structuredContent).toMatchObject({
				ok: true,
				configured: true,
				connected: false,
				published: false,
			});
		});

		it('still reports a saved install when MCP access is turned off meanwhile', async () => {
			agentsService.findByIdForUser
				.mockResolvedValueOnce(agentEntity({ activeVersionId: 'v1' }))
				.mockResolvedValueOnce(agentEntity({ activeVersionId: 'v1', availableInMCP: false }));
			slackManagedSetup.installApp.mockResolvedValue({
				status: 'connected',
				appId: 'A1',
				credentialId: 'bot-1',
			});

			const result = await callTool('update_agent_integration', {
				...input,
				managerCredentialId: 'manager-1',
				workspaceId: 'T1',
			});

			expect(result.isError).toBeUndefined();
			expect(result.structuredContent).toMatchObject({
				ok: true,
				configured: true,
				published: true,
			});
		});

		it('still reports a saved install when the Agent is gone before the result is read', async () => {
			agentsService.findByIdForUser
				.mockResolvedValueOnce(agentEntity({ activeVersionId: 'v1' }))
				.mockResolvedValueOnce(null);
			slackManagedSetup.installApp.mockResolvedValue({
				status: 'connected',
				appId: 'A1',
				credentialId: 'bot-1',
			});

			const result = await callTool('update_agent_integration', {
				...input,
				managerCredentialId: 'manager-1',
				workspaceId: 'T1',
			});

			expect(result.structuredContent).toEqual({
				ok: true,
				agentId: 'agent-1',
				integration: { type: 'slack', credentialId: 'bot-1' },
				configured: true,
				appId: 'A1',
				slackApp: { configuredForAgent: true },
			});
		});

		it('rejects an existing bot credential whose Slack app belongs to another Agent', async () => {
			slackManagedSetup.installApp.mockResolvedValue({
				status: 'connected',
				appId: 'A0',
				credentialId: 'leftover-bot',
			});
			slackManagedSetup.isAppConfiguredForAgent.mockResolvedValue(false);

			const result = await callTool('update_agent_integration', {
				...input,
				managerCredentialId: 'manager-1',
				workspaceId: 'T1',
			});

			expect(slackManagedSetup.isAppConfiguredForAgent).toHaveBeenCalledWith(
				'leftover-bot',
				expect.objectContaining({ id: 'agent-1' }),
				user,
			);
			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				ok: false,
				code: 'slack_app_built_for_another_agent',
				configured: false,
				integration: { type: 'slack', credentialId: 'leftover-bot' },
				nextStep: expect.stringContaining('action=disconnect'),
			});
		});

		it('returns the install URL when Slack requires the user to approve the install', async () => {
			slackManagedSetup.installApp.mockResolvedValue({
				status: 'manual_install_required',
				appId: 'A1',
				installUrl: 'https://slack.com/oauth/v2/authorize?state=abc',
			});

			const result = await callTool('update_agent_integration', {
				...input,
				managerCredentialId: 'manager-1',
				workspaceId: 'T1',
			});

			expect(result.structuredContent).toMatchObject({
				ok: true,
				status: 'install_approval_required',
				configured: false,
				appId: 'A1',
				installUrl: 'https://slack.com/oauth/v2/authorize?state=abc',
			});
		});

		it('rejects an install when the user cannot create credentials', async () => {
			userHasScopesMock.mockImplementation(
				async (_user: unknown, scopes: string[]) => !scopes.includes('credential:create'),
			);

			const result = await callTool('update_agent_integration', {
				...input,
				managerCredentialId: 'manager-1',
				workspaceId: 'T1',
			});

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error: 'You do not have permission to create credentials in this project.',
			});
			expect(slackManagedSetup.installApp).not.toHaveBeenCalled();
		});

		it.each([
			[{ managerCredentialId: 'manager-1' }, 'Pass managerCredentialId and workspaceId together'],
			[{ workspaceId: 'T1' }, 'Pass managerCredentialId and workspaceId together'],
			[
				{ managerCredentialId: 'manager-1', workspaceId: 'T1', credentialId: 'cred-1' },
				'Managed Slack setup creates its own credential',
			],
			[
				{ managerCredentialId: 'manager-1', workspaceId: 'T1', replacesCredentialId: 'cred-0' },
				'Managed Slack setup creates its own credential',
			],
			[
				{ managerCredentialId: 'manager-1', workspaceId: 'T1', settings: { a: 1 } },
				'Managed Slack setup creates its own credential',
			],
			[
				{ managerCredentialId: 'manager-1', workspaceId: 'T1', type: 'linear' },
				'managerCredentialId and workspaceId apply only to Slack',
			],
		])('rejects an invalid managed setup input %o', async (extra, message) => {
			const result = await callTool('update_agent_integration', { ...input, ...extra });

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({ error: expect.stringContaining(message) });
			expect(slackManagedSetup.installApp).not.toHaveBeenCalled();
			expect(integrationManagementService.connect).not.toHaveBeenCalled();
		});

		it('requires a credential for other integration types', async () => {
			const result = await callTool('update_agent_integration', { ...input, type: 'linear' });

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error: 'credentialId is required to connect this integration',
			});
			expect(slackManagedSetup.getSetupState).not.toHaveBeenCalled();
		});
	});

	describe('update_agent_integration disconnect', () => {
		const input = {
			projectId: 'project-1',
			agentId: 'agent-1',
			action: 'disconnect',
			type: 'slack',
			credentialId: 'cred-1',
		};

		beforeEach(() => {
			integrationManagementService.disconnect.mockResolvedValue({
				savedAgent: agentEntity({ integrations: [] }),
			});
		});

		it('disconnects a persisted integration and removes its record', async () => {
			const persisted = { type: 'slack', credentialId: 'cred-1' };
			agentsService.findByIdForUser.mockResolvedValue(agentEntity({ integrations: [persisted] }));

			const result = await callTool('update_agent_integration', input);

			expect(integrationManagementService.disconnect).toHaveBeenCalledWith({
				agent: expect.objectContaining({ id: 'agent-1' }),
				user,
				type: 'slack',
				credentialId: 'cred-1',
				modifiedBy: 'mcp',
			});
			expect(result.structuredContent).toMatchObject({ ok: true, connected: false });
		});

		it('still tears down the runtime channel when no persisted integration matches', async () => {
			agentsService.findByIdForUser.mockResolvedValue(agentEntity({ integrations: [] }));

			const result = await callTool('update_agent_integration', input);

			expect(integrationManagementService.disconnect).toHaveBeenCalled();
			expect(result.structuredContent).toMatchObject({ ok: true, connected: false });
		});

		it('rejects managed setup inputs', async () => {
			const result = await callTool('update_agent_integration', {
				...input,
				managerCredentialId: 'manager-1',
			});

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error: 'managerCredentialId and workspaceId apply only to connect',
			});
			expect(integrationManagementService.disconnect).not.toHaveBeenCalled();
		});

		it('requires a credential', async () => {
			const { credentialId: _credentialId, ...withoutCredential } = input;

			const result = await callTool('update_agent_integration', withoutCredential);

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error: 'credentialId is required to disconnect',
			});
			expect(integrationManagementService.disconnect).not.toHaveBeenCalled();
		});

		it('disconnects a channel that has no credential', async () => {
			agentsService.findByIdForUser.mockResolvedValue(
				agentEntity({
					integrations: [
						{ type: 'webhook', credentialId: '', settings: { authentication: 'none' } },
					],
				}),
			);
			const { credentialId: _credentialId, ...withoutCredential } = input;

			await callTool('update_agent_integration', { ...withoutCredential, type: 'webhook' });

			expect(integrationManagementService.disconnect).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'webhook', credentialId: '' }),
			);
		});

		it('requires a credential to disconnect a webhook that has one', async () => {
			agentsService.findByIdForUser.mockResolvedValue(
				agentEntity({
					integrations: [
						{ type: 'webhook', credentialId: 'cred-1', settings: { authentication: 'headerAuth' } },
					],
				}),
			);
			const { credentialId: _credentialId, ...withoutCredential } = input;

			const result = await callTool('update_agent_integration', {
				...withoutCredential,
				type: 'webhook',
			});

			expect(result.structuredContent).toMatchObject({
				error: 'credentialId is required to disconnect',
			});
			expect(integrationManagementService.disconnect).not.toHaveBeenCalled();
		});

		it('falls back to a plain disconnect for an unknown integration type', async () => {
			agentsService.findByIdForUser.mockResolvedValue(agentEntity({ integrations: [] }));

			await callTool('update_agent_integration', { ...input, type: 'bogus' });

			expect(integrationManagementService.disconnect).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'bogus', credentialId: 'cred-1' }),
			);
		});
	});

	describe('archive_agent', () => {
		it('archives an existing agent', async () => {
			const result = await callTool('archive_agent', {
				projectId: 'project-1',
				agentId: 'agent-1',
			});

			expect(agentPublishService.archiveAgent).toHaveBeenCalledWith(
				'agent-1',
				'project-1',
				user,
				undefined,
				'mcp',
				{},
			);
			expect(result.structuredContent).toEqual({ ok: true, archived: true, agentId: 'agent-1' });
		});

		it('passes the operation context to the archive', async () => {
			const ctx: OperationContext = {
				security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
			};
			const contextTools = new Map<string, RegisteredTool>();
			const registerTool: RegisterToolFn = (tool) => {
				contextTools.set(tool.name, {
					config: tool.config,
					handler: tool.handler as unknown as RegisteredTool['handler'],
				});
			};
			service.registerTools(registerTool, vi.fn(), user, undefined, ctx);

			await contextTools
				.get('archive_agent')
				?.handler(
					{ projectId: 'project-1', agentId: 'agent-1' },
					{ signal: new AbortController().signal },
				);

			expect(agentPublishService.archiveAgent.mock.calls[0][5]).toBe(ctx);
		});

		it('returns an error result for an archived agent', async () => {
			agentsService.findByIdForUser.mockResolvedValue(agentEntity({ isArchived: true }));

			const result = await callTool('archive_agent', {
				projectId: 'project-1',
				agentId: 'agent-1',
			});

			expect(result.isError).toBe(true);
			expect(agentPublishService.archiveAgent).not.toHaveBeenCalled();
		});
	});
});
