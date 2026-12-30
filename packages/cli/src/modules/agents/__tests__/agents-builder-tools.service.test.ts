import type { Mocked } from 'vitest';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import {
	Agent as SdkAgent,
	type CheckpointStore,
	type CredentialProvider,
	type SerializableAgentState,
	type StreamChunk,
} from '@n8n/agents';
import { APPROVAL_RESUME_SCHEMA } from '@n8n/agents/tool';
import { zodToJsonSchema } from '@n8n/ai-utilities/json-schema';
import {
	AGENT_BUILDER_TOOL_NAMES,
	AGENT_SKILL_INSTRUCTIONS_MAX_LENGTH,
	getLegacyBuilderToolNames,
	type AgentIntegrationConfig,
	type AgentJsonConfig,
	type AgentTaskDto,
} from '@n8n/api-types';
import type {
	CredentialsFinderService,
	NodeTypesProxy,
	TelemetryProxy,
} from '@n8n/backend-services';
import type { CustomFetch, HttpTransport, OutboundHttp } from '@n8n/backend-network';
import { GLOBAL_MEMBER_ROLE, type User } from '@n8n/db';
import { convertArrayToReadableStream, MockLanguageModelV3 } from 'ai/test';
import { NodeConnectionTypes } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';
import type { ZodTypeAny } from 'zod/v3';

import type { CredentialTypes } from '@/credential-types';
import type { CredentialsPermissionChecker } from '@/executions/pre-execution-checks/credentials-permission-checker';
import { ConflictError, LockedError, UserError } from '@n8n/errors';
import type { McpRegistryService } from '@/modules/mcp-registry/registry/mcp-registry.service';
import type { AiGatewayService } from '@/services/ai-gateway.service';
import type { AiService } from '@/services/ai.service';
import type { AgentWriteLockService } from '../agent-write-lock.service';
import type { FreeAiCreditsService } from '@/services/free-ai-credits.service';

import type { AgentConfigService } from '../agent-config.service';
import type { AgentCustomToolsService } from '../agent-custom-tools.service';
import type { AgentIntegrationPersistenceService } from '../agent-integration-persistence.service';
import type { AgentPublishService } from '../agent-publish.service';
import type { AgentSkillsService } from '../agent-skills.service';
import type { AgentTaskService } from '../agent-task.service';
import type { AgentTestRunService } from '../agent-test-run.service';
import type { AgentsService } from '../agents.service';
import { AgentsBuilderToolsService } from '../builder/agents-builder-tools.service';
import type { BuilderModelLiveLookupService } from '../builder/builder-model-live-lookup.service';
import { BUILDER_TOOLS } from '../builder/builder-tool-names';
import type { VerifiedMcpEndpoint } from '../builder/verify-mcp-server.tool';
import type { Agent, ProjectAgent } from '../entities/agent.entity';
import type { AgentSecureRuntime } from '../runtime/agent-secure-runtime';
import { getAgentConfigHash } from '../utils/agent-config-hash';
import { SkillNameTakenError, type WorkflowsInSkillsFlagGate } from '@/modules/skills';
import * as checkAccess from '@/permissions.ee/check-access';
import type {
	AgentChatIntegration,
	ChatIntegrationRegistry,
} from '../integrations/agent-chat-integration';
import type { BuilderCredentialService } from '../builder/builder-session';
import type { SafeTestingFlagGate } from '../simulation/safe-testing-flag-gate';
import { createAgentSkillRefsService } from './test-utils/stored-agent-config';

const ctx = {
	resumeData: undefined,
	suspend: vi.fn().mockResolvedValue(undefined as never),
	parentTelemetry: undefined,
};

const standardApprovalResumeSchema = zodToJsonSchema(APPROVAL_RESUME_SCHEMA)!;

type BuilderPurposeServices = Pick<AgentsService, 'findById' | 'findByProjectId'> &
	Pick<AgentConfigService, 'updateConfig'> &
	Pick<AgentCustomToolsService, 'buildCustomTool'> &
	Pick<AgentIntegrationPersistenceService, 'listBuilderChatIntegrations'> &
	Pick<AgentSkillsService, 'createAndAttachSkills' | 'getSkill' | 'listSkills' | 'updateSkill'>;

function makeService() {
	const agentsService = mock<Pick<AgentsService, 'findById' | 'findByProjectId'>>();
	const agentConfigService = mock<Pick<AgentConfigService, 'updateConfig'>>();
	const agentCustomToolsService = mock<Pick<AgentCustomToolsService, 'buildCustomTool'>>();
	const agentIntegrationPersistenceService =
		mock<
			Pick<AgentIntegrationPersistenceService, 'listBuilderChatIntegrations' | 'webhookUrlWarnings'>
		>();
	agentIntegrationPersistenceService.webhookUrlWarnings.mockReturnValue([]);
	const agentSkillsService =
		mock<
			Pick<AgentSkillsService, 'createAndAttachSkills' | 'getSkill' | 'listSkills' | 'updateSkill'>
		>();
	const purposeServices = {
		findById: agentsService.findById,
		findByProjectId: agentsService.findByProjectId,
		updateConfig: agentConfigService.updateConfig,
		buildCustomTool: agentCustomToolsService.buildCustomTool,
		listBuilderChatIntegrations: agentIntegrationPersistenceService.listBuilderChatIntegrations,
		createAndAttachSkills: agentSkillsService.createAndAttachSkills,
		getSkill: agentSkillsService.getSkill,
		listSkills: agentSkillsService.listSkills,
		updateSkill: agentSkillsService.updateSkill,
	} as Mocked<BuilderPurposeServices>;
	purposeServices.updateConfig.mockImplementation(async (_agentId, _projectId, config) => ({
		config: config as AgentJsonConfig,
		configHash: getAgentConfigHash(config as AgentJsonConfig),
		updatedAt: '2026-01-02T00:00:00.000Z',
		versionId: 'v2',
	}));
	const secureRuntime = mock<AgentSecureRuntime>();
	const builderModelLiveLookupService = mock<BuilderModelLiveLookupService>();
	const credentialTypes = mock<CredentialTypes>();
	const mcpRegistryService = mock<McpRegistryService>();
	const agentTaskService = mock<AgentTaskService>();
	const agentPublishService = mock<AgentPublishService>();
	const agentTestRunService = mock<AgentTestRunService>();
	const telemetry = mock<TelemetryProxy>();
	const aiService = mock<AiService>();
	aiService.isProxyEnabled.mockReturnValue(false);
	const nodeTypes = mock<NodeTypesProxy>();
	credentialTypes.recognizes.mockReturnValue(true);
	mcpRegistryService.getAll.mockResolvedValue([]);

	const transport = mock<HttpTransport>();
	transport.asCustomFetch.mockReturnValue(vi.fn() as unknown as CustomFetch);
	const outboundHttp = mock<OutboundHttp>();
	outboundHttp.transport.mockReturnValue(transport);
	const agentWriteLockService = mock<AgentWriteLockService>();
	const credentialsFinderService = mock<CredentialsFinderService>();
	credentialsFinderService.findCredentialForUser.mockImplementation(
		async (id) => ({ id, isGlobal: false, isResolvable: false }) as never,
	);
	const credentialsPermissionChecker = mock<CredentialsPermissionChecker>();
	const chatIntegrationRegistry = mock<ChatIntegrationRegistry>();
	chatIntegrationRegistry.get.mockImplementation(
		(type) => ({ displayLabel: type === 'slack' ? 'Slack' : type }) as AgentChatIntegration,
	);

	const agentSkillRefs = createAgentSkillRefsService();
	const workflowsInSkillsFlagGate = mock<WorkflowsInSkillsFlagGate>();
	const safeTestingFlagGate = mock<SafeTestingFlagGate>();
	safeTestingFlagGate.isEnabled.mockResolvedValue(true);

	const service = new AgentsBuilderToolsService(
		agentsService as unknown as AgentsService,
		agentConfigService as unknown as AgentConfigService,
		agentCustomToolsService as unknown as AgentCustomToolsService,
		agentIntegrationPersistenceService as unknown as AgentIntegrationPersistenceService,
		agentSkillsService as unknown as AgentSkillsService,
		secureRuntime,
		builderModelLiveLookupService,
		mcpRegistryService,
		mock(),
		credentialTypes,
		agentTaskService,
		agentPublishService,
		agentTestRunService,
		aiService,
		mock<AiGatewayService>(),
		outboundHttp,
		nodeTypes,
		mock<FreeAiCreditsService>(),
		telemetry,
		agentWriteLockService,
		agentSkillRefs,
		credentialsFinderService,
		credentialsPermissionChecker,
		chatIntegrationRegistry,
		safeTestingFlagGate,
		workflowsInSkillsFlagGate,
	);

	return {
		service,
		agentSkillRefs,
		workflowsInSkillsFlagGate,
		safeTestingFlagGate,
		credentialsFinderService,
		agentWriteLockService,
		credentialsPermissionChecker,
		builderModelLiveLookupService,
		agentsService: purposeServices,
		secureRuntime,
		agentTaskService,
		agentPublishService,
		agentTestRunService,
		agentIntegrationPersistenceService,
		nodeTypes,
		outboundHttp,
		telemetry,
	};
}

const baseConfig: AgentJsonConfig = {
	name: 'Agent One',
	model: 'anthropic/claude-sonnet-5-5',
	credential: 'Anthropic Key',
	instructions: 'Help the user.',
	tools: [],
	skills: [],
};

const fromAiTeamId =
	"={{ /*n8n-auto-generated-fromAI-override*/ $fromAI('teamId', 'The Linear team ID to create the issue in', 'string') }}";

const fromAiTitle = "={{ $fromAI('title', 'Issue title', 'string') }}";

function makeLinearNodeTypeWithDynamicTeamId(): ReturnType<NodeTypesProxy['getByNameAndVersion']> {
	return {
		description: {
			displayName: 'Linear Tool',
			name: 'n8n-nodes-base.linearTool',
			group: ['transform'],
			description: 'Use Linear in an agent tool.',
			version: 1.1,
			defaults: { name: 'Linear Tool' },
			inputs: [NodeConnectionTypes.Main],
			outputs: [NodeConnectionTypes.Main],
			properties: [
				{
					displayName: 'Team Name or ID',
					name: 'teamId',
					type: 'options',
					default: '',
					required: true,
					typeOptions: {
						loadOptionsMethod: 'getTeams',
					},
				},
				{
					displayName: 'Title',
					name: 'title',
					type: 'string',
					default: '',
				},
			],
		},
	} as ReturnType<NodeTypesProxy['getByNameAndVersion']>;
}

function makeLinearToolWithFromAiTeamId(): NonNullable<AgentJsonConfig['tools']>[number] {
	return makeLinearToolWithParameters({
		resource: 'issue',
		operation: 'create',
		authentication: 'oAuth2',
		teamId: fromAiTeamId,
		title: fromAiTitle,
	});
}

function makeLinearToolWithParameters(
	nodeParameters: Record<string, unknown>,
): NonNullable<AgentJsonConfig['tools']>[number] {
	return {
		type: 'node',
		name: 'Linear: Create Issue',
		description: 'Create a Linear issue',
		node: {
			nodeType: 'n8n-nodes-base.linearTool',
			nodeTypeVersion: 1.1,
			nodeParameters,
			credentials: {
				linearOAuth2Api: {
					id: 'linear-credential-id',
					name: 'Linear account',
				},
			},
		},
	};
}

function makeAgent(config: AgentJsonConfig = baseConfig): ProjectAgent {
	return {
		schema: config,
		integrations: [],
		updatedAt: new Date('2026-01-01T00:00:00.000Z'),
		versionId: 'v1',
		tools: {},
		skills: {},
	} as unknown as ProjectAgent;
}

/** An objective that fills every section of the task objective template. */
function templatedObjective(goal: string): string {
	return [
		`## Objective\n${goal}`,
		'## Context\nMessages since the previous run.',
		'## Steps\n1. Read the messages.\n2. Write the recap.',
		'## Output\nPost the recap to Slack #general.',
		'## Constraints\nIf there are no new messages, do nothing.',
		'## Success criteria\nOne recap is posted.',
	].join('\n\n');
}

function makeTaskDto(overrides: Partial<AgentTaskDto> = {}): AgentTaskDto {
	return {
		id: 'task-1',
		name: 'Daily summary',
		objective: 'Summarize the team Slack #general channel from the last 24h and post a recap.',
		cronExpression: '0 9 * * *',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		...overrides,
	};
}

describe('AgentsBuilderToolsService', () => {
	const agentId = 'agent-1';
	const projectId = 'project-1';
	const credentialProvider = mock<CredentialProvider>();
	const credentialService = mock<BuilderCredentialService>();
	const user = mock<User>({ id: 'user-1' });

	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('JSON config tools', () => {
		function getJsonTool(service: AgentsBuilderToolsService, name: string) {
			return service
				.getTools(agentId, projectId, credentialProvider, credentialService, user)
				.json.find((tool) => tool.name === name)!;
		}

		describe.each([BUILDER_TOOLS.WRITE_CONFIG, BUILDER_TOOLS.PATCH_CONFIG])(
			'%s model output',
			(toolName) => {
				function modelView(result: Record<string, unknown>) {
					const tool = getJsonTool(makeService().service, toolName);
					return tool.toModelOutput!(result) as Record<string, unknown>;
				}

				it('adds no next step to a plain save', () => {
					expect(modelView({ ok: true, configHash: 'h' })).not.toHaveProperty('nextStep');
				});

				it('tells the model to treat a returned config as the current state', () => {
					const view = modelView({ ok: true, configHash: 'h', config: baseConfig });

					expect(view.nextStep).toContain('current state');
				});

				it.each(['parse', 'patch', 'schema', undefined])(
					'tells the model that nothing was saved after a %s failure',
					(stage) => {
						const view = modelView({ ok: false, stage, errors: [{ message: 'bad' }] });

						expect(view.nextStep).toContain('Nothing was saved');
						expect(view.nextStep).toContain('same baseConfigHash');
					},
				);

				it('leaves stale and locked failures to their error messages', () => {
					expect(modelView({ ok: false, stage: 'stale', errors: [] })).not.toHaveProperty(
						'nextStep',
					);
					expect(modelView({ ok: false, stage: 'locked', errors: [] })).not.toHaveProperty(
						'nextStep',
					);
				});

				it('leaves a lock failure without a stage to its error message', async () => {
					const { service, agentWriteLockService } = makeService();
					agentWriteLockService.ensureAgentEditable.mockRejectedValue(new LockedError('locked'));
					const tool = getJsonTool(service, toolName);

					const result = await tool.handler!(
						{ config: {}, operations: [], baseConfigHash: null },
						ctx,
					);

					expect(tool.toModelOutput!(result)).not.toHaveProperty('nextStep');
				});

				it('names baseConfigHash and points to the agent-builder freshness rules', () => {
					const tool = getJsonTool(makeService().service, toolName);

					expect(tool.description).toContain('baseConfigHash');
					expect(tool.description).toContain('Config freshness');
					expect(tool.description).toContain('nextStep');
				});
			},
		);

		it('leaves context reads to host tools instead of duplicate read tools', () => {
			const { service } = makeService();

			const tools = service.getTools(
				agentId,
				projectId,
				credentialProvider,
				credentialService,
				user,
			);
			const toolNames = [...tools.json, ...tools.shared].map((tool) => tool.name);

			for (const duplicate of [
				'agent-context',
				'read_config',
				'read_skill',
				'list_skills',
				'list_tasks',
				'list_workflows',
				'list_sub_agents',
				'list_integration_types',
				'resolve_integration',
				'search_mcp_servers',
			]) {
				expect(toolNames).not.toContain(duplicate);
			}
		});

		it('registers MCP verification in the builder toolset', () => {
			const { service } = makeService();

			const tools = service.getTools(
				agentId,
				projectId,
				credentialProvider,
				credentialService,
				user,
			).json;
			const toolNames = tools.map((tool) => tool.name);
			expect(toolNames).toContain(BUILDER_TOOLS.VERIFY_MCP_SERVER);
		});

		it('rejects MCP verification with a credential that the user can only read', async () => {
			const { service, credentialsFinderService, outboundHttp } = makeService();
			credentialsFinderService.findCredentialForUser.mockImplementation(
				async (id, _user, scopes) =>
					scopes.includes('credential:connect')
						? null
						: ({ id, isGlobal: false, isResolvable: false } as never),
			);
			const member = { id: 'user-1', role: GLOBAL_MEMBER_ROLE } as User;
			const tool = service
				.getTools(agentId, projectId, credentialProvider, credentialService, member)
				.json.find((candidate) => candidate.name === BUILDER_TOOLS.VERIFY_MCP_SERVER);
			const transportCalls = outboundHttp.transport.mock.calls.length;

			const result = await tool!.handler!(
				{
					name: 'docs',
					url: 'https://mcp.example.test/mcp',
					authentication: 'headerAuth',
					credential: 'credential-1',
				},
				{} as never,
			);

			expect(result).toEqual({ ok: false, error: 'Credential not found or not accessible' });
			expect(credentialProvider.resolve).not.toHaveBeenCalled();
			expect(outboundHttp.transport.mock.calls.length).toBe(transportCalls);
		});

		it('registers the agent_builder_finish_setup interactive tool in the builder toolset', () => {
			const { service } = makeService();

			const toolNames = service
				.getTools(agentId, projectId, credentialProvider, credentialService, user)
				.json.map((tool) => tool.name);
			expect(toolNames).toContain(BUILDER_TOOLS.FINISH_SETUP);
		});

		it('registers publish and unpublish tools in the builder toolset', () => {
			const { service } = makeService();

			const toolNames = service
				.getTools(agentId, projectId, credentialProvider, credentialService, user)
				.json.map((tool) => tool.name);
			expect(toolNames).toContain(BUILDER_TOOLS.PUBLISH_AGENT);
			expect(toolNames).toContain(BUILDER_TOOLS.UNPUBLISH_AGENT);
		});

		it('exposes the former name of every renamed builder tool as a legacy name', () => {
			const { service } = makeService();

			const tools = service.getTools(
				agentId,
				projectId,
				credentialProvider,
				credentialService,
				user,
			);
			const builderToolNames = new Set<string>(Object.values(AGENT_BUILDER_TOOL_NAMES));
			const renamedTools = [...tools.json, ...tools.shared].filter((tool) =>
				builderToolNames.has(tool.name),
			);

			expect(renamedTools.length).toBeGreaterThan(0);
			for (const tool of renamedTools) {
				expect(tool.legacyNames).toEqual(getLegacyBuilderToolNames(tool.name));
			}
			expect(
				tools.json.find((tool) => tool.name === BUILDER_TOOLS.WRITE_CONFIG)?.legacyNames,
			).toEqual(['write_config']);
		});

		it('builds agent_builder_verify_mcp_server with OutboundHttp SSRF protection enabled', () => {
			const { service, outboundHttp } = makeService();

			service.getTools(agentId, projectId, credentialProvider, credentialService, user);

			expect(outboundHttp.transport).toHaveBeenCalledWith(
				expect.not.objectContaining({ useDefaultSsrfPolicy: 'unsafe' }),
			);
		});

		it('agent_builder_write_config returns only the new configHash when the saved config matches the submitted one', async () => {
			const { service, agentsService } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			const updatedConfig = { ...currentConfig, instructions: 'Help with support tickets.' };
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));
			agentsService.updateConfig.mockResolvedValue({
				config: updatedConfig,
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			});

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					config: updatedConfig,
				},
				ctx,
			);

			expect(result).toEqual({ ok: true, configMutated: true, agentId, configHash: 'config-hash' });
		});

		it('agent_builder_write_config returns the saved config and configHash when the server changed the submitted config', async () => {
			const { service, agentsService } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			const updatedConfig = { ...currentConfig, instructions: 'Help with support tickets.' };
			const normalizedConfig = {
				...updatedConfig,
				config: { webSearch: { enabled: true }, promptCaching: { enabled: true } },
			};
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));
			agentsService.updateConfig.mockResolvedValue({
				config: normalizedConfig,
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			});

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					config: updatedConfig,
				},
				ctx,
			);

			expect(result).toEqual({
				ok: true,
				configMutated: true,
				agentId,
				configHash: 'config-hash',
				config: normalizedConfig,
			});
		});

		it('agent_builder_write_config keeps stored top-level fields that the model omits', async () => {
			const { service, agentsService } = makeService();
			const storedConfig: AgentJsonConfig = {
				...baseConfig,
				memory: { enabled: true, storage: 'n8n' },
				config: { webSearch: { enabled: false }, promptCaching: { enabled: true } },
			};
			const currentConfig = { ...storedConfig, integrations: [] };
			agentsService.findById.mockResolvedValue(makeAgent(storedConfig));
			agentsService.updateConfig.mockImplementation(async (_agentId, _projectId, config) => ({
				config: config as AgentJsonConfig,
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			}));

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					config: { name: 'Support Agent', instructions: 'Help with support tickets.' },
				},
				ctx,
			);

			const saved = agentsService.updateConfig.mock.calls[0][2] as AgentJsonConfig;
			expect(saved).toEqual(
				expect.objectContaining({
					name: 'Support Agent',
					instructions: 'Help with support tickets.',
					model: baseConfig.model,
					credential: baseConfig.credential,
					memory: { enabled: true, storage: 'n8n' },
				}),
			);
			// An omitted `config` must not turn a disabled web search back on.
			expect(saved.config?.webSearch).toEqual({ enabled: false });
			expect(result).toEqual({ ok: true, configMutated: true, agentId, configHash: 'config-hash' });
		});

		it('agent_builder_write_config still accepts a config sent as a JSON string', async () => {
			const { service, agentsService } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			const updatedConfig = { ...currentConfig, instructions: 'Help with support tickets.' };
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));
			agentsService.updateConfig.mockResolvedValue({
				config: updatedConfig,
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			});

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					config: JSON.stringify(updatedConfig),
				},
				ctx,
			);

			expect(result).toEqual({ ok: true, configMutated: true, agentId, configHash: 'config-hash' });
		});

		it('agent_builder_write_config and agent_builder_patch_config input schemas take objects and parse stringified values', () => {
			const { service } = makeService();
			const writeSchema = getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG)
				.inputSchema as ZodTypeAny;
			const patchSchema = getJsonTool(service, BUILDER_TOOLS.PATCH_CONFIG)
				.inputSchema as ZodTypeAny;
			const ops = [{ op: 'replace', path: '/instructions', value: 'Changed.' }];

			expect(writeSchema.parse({ config: { name: 'A' }, baseConfigHash: null })).toEqual({
				config: { name: 'A' },
				baseConfigHash: null,
			});
			expect(
				writeSchema.parse({ config: JSON.stringify({ name: 'A' }), baseConfigHash: null }),
			).toEqual({ config: { name: 'A' }, baseConfigHash: null });
			expect(patchSchema.parse({ operations: ops, baseConfigHash: 'h' }).operations).toEqual(ops);
			expect(
				patchSchema.parse({ operations: JSON.stringify(ops), baseConfigHash: 'h' }).operations,
			).toEqual(ops);
			expect(patchSchema.safeParse({ operations: '[not json', baseConfigHash: 'h' }).success).toBe(
				false,
			);
		});

		it('agent_builder_patch_config requires a configHash, because a patch needs an existing config', () => {
			const patchSchema = getJsonTool(makeService().service, BUILDER_TOOLS.PATCH_CONFIG)
				.inputSchema as ZodTypeAny;
			const ops = [{ op: 'replace', path: '/instructions', value: 'Changed.' }];

			expect(patchSchema.safeParse({ operations: ops, baseConfigHash: null }).success).toBe(false);
			expect(patchSchema.safeParse({ operations: ops, baseConfigHash: '' }).success).toBe(false);
			expect(JSON.stringify(zodToJsonSchema(patchSchema))).not.toContain('null');
		});

		it('agent_builder_write_config input schema maps the legacy json key to config', () => {
			const { service } = makeService();
			const tool = getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG);
			const writeSchema = tool.inputSchema as ZodTypeAny;

			expect(
				writeSchema.parse({ json: JSON.stringify({ name: 'A' }), baseConfigHash: 'h' }),
			).toEqual({ config: { name: 'A' }, baseConfigHash: 'h' });
			// The model only sees the new key.
			expect(zodToJsonSchema(writeSchema)).toEqual(
				expect.objectContaining({
					type: 'object',
					required: ['config', 'baseConfigHash'],
				}),
			);
		});

		it('agent_builder_write_config failure result is not stamped with configMutated', async () => {
			const { service, agentsService } = makeService();
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: 'stale-hash',
					config: baseConfig,
				},
				ctx,
			);

			expect(result).toEqual(expect.objectContaining({ ok: false }));
			expect(result).not.toHaveProperty('configMutated');
		});

		it('agent_builder_write_config returns a locked failure while a user holds the builder write lock', async () => {
			const { service, agentsService, agentWriteLockService } = makeService();
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));
			agentWriteLockService.ensureAgentEditable.mockRejectedValue(new LockedError('locked'));

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(baseConfig),
					config: { ...baseConfig, instructions: 'Changed.' },
				},
				ctx,
			);

			expect(result).toEqual({
				ok: false,
				errors: [expect.objectContaining({ message: expect.stringMatching(/being edited/) })],
			});
			expect(agentsService.updateConfig).not.toHaveBeenCalled();
		});

		it('agent_builder_patch_config reports stage "locked" while a user holds the builder write lock', async () => {
			const { service, agentsService, agentWriteLockService } = makeService();
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));
			agentWriteLockService.ensureAgentEditable.mockRejectedValue(new LockedError('locked'));

			const result = await getJsonTool(service, BUILDER_TOOLS.PATCH_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(baseConfig),
					operations: [{ op: 'replace', path: '/instructions', value: 'Changed.' }],
				},
				ctx,
			);

			expect(result).toEqual(expect.objectContaining({ ok: false, stage: 'locked' }));
			expect(agentsService.updateConfig).not.toHaveBeenCalled();
		});

		it('agent_builder_patch_config applies a patch when baseConfigHash matches', async () => {
			const { service, agentsService } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			const updatedConfig = { ...currentConfig, instructions: 'Updated instructions' };
			// updateConfig owns web-search reconciliation now; the builder tool only
			// seeds the default-on flag, so that's all it forwards.
			const normalizedConfig = {
				...updatedConfig,
				config: { webSearch: { enabled: true }, promptCaching: { enabled: true } },
			};
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));
			agentsService.updateConfig.mockResolvedValue({
				config: normalizedConfig,
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			});

			const result = await getJsonTool(service, BUILDER_TOOLS.PATCH_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					operations: [{ op: 'replace', path: '/instructions', value: 'Updated instructions' }],
				},
				ctx,
			);

			expect(agentsService.updateConfig).toHaveBeenCalledWith(
				agentId,
				projectId,
				normalizedConfig,
				user,
				expect.objectContaining({
					baseConfigHash: getAgentConfigHash(currentConfig),
					modifiedBy: 'builder',
				}),
			);
			expect(result).toEqual(expect.objectContaining({ ok: true, configMutated: true, agentId }));
		});

		it('agent_builder_finish_setup offers only the credentials that the agent can use', async () => {
			const { service, agentsService, credentialsPermissionChecker } = makeService();
			agentsService.listBuilderChatIntegrations.mockResolvedValue([]);
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));
			// The card reads the agent list. The general list is a different set.
			credentialService.list.mockResolvedValue([
				{ id: 'personal', name: 'My Notion', type: 'notionApi' },
			]);
			credentialProvider.list.mockResolvedValue([
				{ id: 'colleague', name: 'Their Notion', type: 'notionApi' },
			]);
			credentialsPermissionChecker.filterUsableThroughOwnAccess.mockImplementation(
				async (_user, credentials) => credentials.filter((c) => c.id !== 'colleague'),
			);
			const suspend = vi.fn(async (payload: unknown) => payload);

			const tool = getJsonTool(service, BUILDER_TOOLS.FINISH_SETUP);
			await tool.handler!(
				{ credentialRequests: [{ credentialType: 'notionApi', purpose: 'Read pages' }] },
				{ ...ctx, suspend } as never,
			);

			expect(credentialService.list).not.toHaveBeenCalled();
			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					credentialRequests: [
						{
							credentialType: 'notionApi',
							reason: 'Read pages',
							existingCredentials: [],
							target: 'agent',
						},
					],
				}),
			);
		});

		it('agent_builder_finish_setup writes the resolved credential and path-bound answer into the config', async () => {
			const { service, agentsService, nodeTypes, credentialsPermissionChecker } = makeService();
			const gmailTool = (name: string, nodeParameters: Record<string, unknown> = {}) => ({
				type: 'node' as const,
				name,
				description: name,
				node: { nodeType: 'n8n-nodes-base.gmailTool', nodeTypeVersion: 2.2, nodeParameters },
			});
			const currentConfig: AgentJsonConfig = {
				...baseConfig,
				tools: [gmailTool('search_order_emails'), gmailTool('escalate', { sendTo: '' })],
			};
			let stored = currentConfig;
			agentsService.listBuilderChatIntegrations.mockResolvedValue([]);
			agentsService.findById.mockImplementation(async () => makeAgent(stored));
			agentsService.updateConfig.mockImplementation(async (_agentId, _projectId, config) => {
				stored = config as AgentJsonConfig;
				return {
					config: stored,
					configHash: getAgentConfigHash(stored),
					updatedAt: '2026-01-02T00:00:00.000Z',
					versionId: 'v2',
				};
			});
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: {
					displayName: 'Gmail Tool',
					name: 'n8n-nodes-base.gmailTool',
					group: [],
					version: 2.2,
					description: '',
					defaults: {},
					inputs: [],
					outputs: [],
					properties: [],
					credentials: [{ name: 'gmailOAuth2' }],
				},
			} as unknown as ReturnType<NodeTypesProxy['getByNameAndVersion']>);
			credentialProvider.list.mockResolvedValue([
				{ id: 'g1', name: 'Gmail account', type: 'gmailOAuth2' },
			]);
			credentialsPermissionChecker.filterUsableThroughOwnAccess.mockImplementation(
				async (_user, credentials) => credentials,
			);

			const tool = getJsonTool(service, BUILDER_TOOLS.FINISH_SETUP);
			const input = {
				questions: [
					{
						id: 'escalation_email',
						question: 'Which address receives escalations?',
						type: 'text',
						configPath: '/tools/1/node/nodeParameters/sendTo',
					},
				],
				credentialRequests: [{ credentialType: 'gmailOAuth2', purpose: 'Order emails' }],
			};
			const suspendPayload = await tool.handler!(input, {
				...ctx,
				suspend: vi.fn(async (payload: unknown) => payload),
			} as never);
			const result = await tool.handler!(input, {
				...ctx,
				suspendPayload,
				resumeData: {
					answers: [
						{
							questionId: 'escalation_email',
							selectedOptions: [],
							customText: 'support@acme.test',
						},
					],
				},
			} as never);

			const credentials = { gmailOAuth2: { id: 'g1', name: 'Gmail account' } };
			expect(stored.tools?.map((t) => (t.type === 'node' ? t.node : undefined))).toEqual([
				expect.objectContaining({ credentials }),
				expect.objectContaining({ credentials, nodeParameters: { sendTo: 'support@acme.test' } }),
			]);
			expect(result).toEqual(
				expect.objectContaining({
					completed: true,
					appliedToConfig: {
						credentialTypes: ['gmailOAuth2'],
						paths: ['/tools/1/node/nodeParameters/sendTo'],
					},
					configHash: getAgentConfigHash(stored),
				}),
			);
		});

		it('agent_builder_finish_setup does not overwrite a config field that already has a value', async () => {
			const { service, agentsService } = makeService();
			agentsService.listBuilderChatIntegrations.mockResolvedValue([]);
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));

			const tool = getJsonTool(service, BUILDER_TOOLS.FINISH_SETUP);
			const input = {
				questions: [
					{
						id: 'escalation_email',
						question: 'Which address receives escalations?',
						type: 'text',
						configPath: '/instructions',
					},
				],
			};
			const suspendPayload = await tool.handler!(input, {
				...ctx,
				suspend: vi.fn(async (payload: unknown) => payload),
			} as never);
			const result = await tool.handler!(input, {
				...ctx,
				suspendPayload,
				resumeData: {
					answers: [
						{
							questionId: 'escalation_email',
							selectedOptions: [],
							customText: 'support@acme.test',
						},
					],
				},
			} as never);

			expect(agentsService.updateConfig).not.toHaveBeenCalled();
			expect(result).toEqual(
				expect.objectContaining({
					completed: true,
					configApplyErrors: [
						expect.objectContaining({
							path: '/instructions',
							message: expect.stringContaining('already has a value'),
						}),
					],
				}),
			);
			expect(result).not.toHaveProperty('appliedToConfig');
		});

		it('agent_builder_patch_config saves a removed top-level field as removed', async () => {
			const { service, agentsService } = makeService();
			const telegram: AgentIntegrationConfig = {
				type: 'telegram',
				credentialId: 'telegram-cred',
				settings: { accessMode: 'private', allowedUsers: ['@someone'] },
			};
			const agent = {
				...makeAgent(baseConfig),
				integrations: [telegram],
			} as unknown as ProjectAgent;
			const currentConfig = { ...baseConfig, integrations: [telegram] };
			agentsService.findById.mockResolvedValue(agent);
			agentsService.updateConfig.mockResolvedValue({
				config: baseConfig,
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			});

			const result = await getJsonTool(service, BUILDER_TOOLS.PATCH_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					operations: [
						{ op: 'remove', path: '/integrations' },
						{ op: 'replace', path: '/instructions', value: 'Updated instructions' },
					],
				},
				ctx,
			);

			expect(result).toEqual(expect.objectContaining({ ok: true, configMutated: true, agentId }));
			const [, , savedConfig, , options] = agentsService.updateConfig.mock.calls[0];
			expect(savedConfig).not.toHaveProperty('integrations');
			expect(savedConfig).toEqual(
				expect.objectContaining({ instructions: 'Updated instructions' }),
			);
			expect(options).toEqual(expect.objectContaining({ clearOmittedOptionalFields: true }));
		});

		it('agent_builder_write_config keeps omitted fields', async () => {
			const { service, agentsService } = makeService();
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));
			agentsService.updateConfig.mockResolvedValue({
				config: baseConfig,
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			});

			await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash({ ...baseConfig, integrations: [] }),
					config: { ...baseConfig, instructions: 'Changed.' },
				},
				ctx,
			);

			expect(agentsService.updateConfig).toHaveBeenCalledWith(
				agentId,
				projectId,
				expect.anything(),
				user,
				expect.objectContaining({ clearOmittedOptionalFields: false }),
			);
		});

		it('agent_builder_patch_config refuses an agent with no config instead of reporting a stale result', async () => {
			const { service, agentsService } = makeService();
			agentsService.findById.mockResolvedValue({
				...makeAgent(),
				schema: null,
			} as unknown as ProjectAgent);

			const result = await getJsonTool(service, BUILDER_TOOLS.PATCH_CONFIG).handler!(
				{
					baseConfigHash: 'any-hash',
					operations: [{ op: 'replace', path: '/instructions', value: 'Updated instructions' }],
				},
				ctx,
			);

			expect(result).toEqual({
				ok: false,
				stage: 'patch',
				errors: [{ path: '(root)', message: 'Agent has no JSON config yet.' }],
			});
			expect(agentsService.updateConfig).not.toHaveBeenCalled();
		});

		it('agent_builder_patch_config reports a stale result with the current config when the config changes during the write', async () => {
			const { service, agentsService } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			const concurrentConfig = { ...currentConfig, instructions: 'Edited in the UI.' };
			agentsService.findById
				.mockResolvedValueOnce(makeAgent(baseConfig))
				.mockResolvedValue(makeAgent({ ...baseConfig, instructions: 'Edited in the UI.' }));
			agentsService.updateConfig.mockRejectedValue(
				new ConflictError('Agent config was changed elsewhere; reload to get the latest version'),
			);

			const result = await getJsonTool(service, BUILDER_TOOLS.PATCH_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					operations: [{ op: 'replace', path: '/instructions', value: 'Updated instructions' }],
				},
				ctx,
			);

			expect(result).toEqual({
				ok: false,
				stage: 'stale',
				errors: [
					expect.objectContaining({
						path: '(root)',
						message: expect.stringContaining('This result carries the current config'),
					}),
				],
				config: concurrentConfig,
				configHash: getAgentConfigHash(concurrentConfig),
			});
		});

		it('agent_builder_patch_config rejects stale baseConfigHash without updating and returns the current config', async () => {
			const { service, agentsService } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));

			const result = await getJsonTool(service, BUILDER_TOOLS.PATCH_CONFIG).handler!(
				{
					baseConfigHash: 'stale-hash',
					operations: [{ op: 'replace', path: '/instructions', value: 'Updated instructions' }],
				},
				ctx,
			);

			expect(agentsService.updateConfig).not.toHaveBeenCalled();
			expect(result).toEqual({
				ok: false,
				stage: 'stale',
				errors: expect.arrayContaining([expect.objectContaining({ path: '(root)' })]),
				config: currentConfig,
				configHash: getAgentConfigHash(currentConfig),
			});
		});

		it('agent_builder_patch_config can remove one integration while preserving siblings', async () => {
			const { service, agentsService, telemetry } = makeService();
			const currentIntegrations = [
				{ type: 'slack', credentialId: 'slack-1' },
				{ type: 'linear', credentialId: 'linear-1' },
				{
					type: 'telegram',
					credentialId: 'telegram-1',
					settings: { accessMode: 'public' as const, allowedUsers: [] },
				},
			] as NonNullable<AgentJsonConfig['integrations']>;
			const currentConfig = { ...baseConfig, integrations: currentIntegrations };
			const updatedConfig = {
				...currentConfig,
				integrations: [currentIntegrations[0], currentIntegrations[2]],
			};
			const normalizedConfig = {
				...updatedConfig,
				config: { webSearch: { enabled: true }, promptCaching: { enabled: true } },
			};
			const agent = makeAgent(baseConfig);
			agent.integrations = currentIntegrations;
			agentsService.findById.mockResolvedValue(agent);
			agentsService.updateConfig.mockResolvedValue({
				config: normalizedConfig,
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			});

			const result = await getJsonTool(service, BUILDER_TOOLS.PATCH_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					operations: [{ op: 'remove', path: '/integrations/1' }],
				},
				ctx,
			);

			expect(agentsService.updateConfig).toHaveBeenCalledWith(
				agentId,
				projectId,
				expect.objectContaining({
					integrations: [currentIntegrations[0], currentIntegrations[2]],
				}),
				user,
				expect.objectContaining({
					baseConfigHash: getAgentConfigHash(currentConfig),
					modifiedBy: 'builder',
				}),
			);
			expect(result).toEqual(expect.objectContaining({ ok: true, configMutated: true, agentId }));
			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.BUILDER_REMOVED_TRIGGER,
				{
					agent_id: agentId,
					user_id: user.id,
					trigger_type: 'linear',
					triggers: ['slack', 'telegram'],
				},
			);
		});

		it('agent_builder_write_config reports n8n Chat as a removed trigger', async () => {
			const { service, agentsService, telemetry } = makeService();
			const currentIntegrations = [
				{ type: 'n8n_chat', credentialId: '' },
				{ type: 'slack', credentialId: 'slack-1' },
			] as NonNullable<AgentJsonConfig['integrations']>;
			const currentConfig = { ...baseConfig, integrations: currentIntegrations };
			const agent = makeAgent(baseConfig);
			agent.integrations = currentIntegrations;
			agentsService.findById.mockResolvedValue(agent);
			agentsService.updateConfig.mockResolvedValue({
				config: { ...currentConfig, integrations: [currentIntegrations[1]] },
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			});

			await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					config: { integrations: [currentIntegrations[1]] },
				},
				ctx,
			);

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.BUILDER_REMOVED_TRIGGER,
				expect.objectContaining({ trigger_type: 'n8n_chat', triggers: ['slack'] }),
			);
		});

		it.each([
			['the removed channel was a draft', { type: 'slack', credentialId: '' }, true],
			['the save fails', { type: 'slack', credentialId: 'slack-1' }, false],
		])(
			'agent_builder_patch_config reports no removed trigger when %s',
			async (_case, integration, saves) => {
				const { service, agentsService, telemetry } = makeService();
				const currentIntegrations = [integration] as NonNullable<AgentJsonConfig['integrations']>;
				const currentConfig = { ...baseConfig, integrations: currentIntegrations };
				const agent = makeAgent(baseConfig);
				agent.integrations = currentIntegrations;
				agentsService.findById.mockResolvedValue(agent);
				if (saves) {
					agentsService.updateConfig.mockResolvedValue({
						config: { ...currentConfig, integrations: [] },
						configHash: 'config-hash',
						updatedAt: '2026-01-02T00:00:00.000Z',
						versionId: 'v2',
					});
				} else {
					agentsService.updateConfig.mockRejectedValue(new Error('Save failed'));
				}

				await getJsonTool(service, BUILDER_TOOLS.PATCH_CONFIG).handler!(
					{
						baseConfigHash: getAgentConfigHash(currentConfig),
						operations: [{ op: 'remove', path: '/integrations/0' }],
					},
					ctx,
				);

				expect(agentsService.updateConfig).toHaveBeenCalled();
				expect(telemetry.track).not.toHaveBeenCalledWith(
					TELEMETRY_EVENT.AGENTS.BUILDER_REMOVED_TRIGGER,
					expect.anything(),
				);
			},
		);

		it('agent_builder_patch_config strips legacy schedule integrations from the current snapshot', async () => {
			const { service, agentsService } = makeService();
			const scheduleIntegration = {
				type: 'schedule',
				active: false,
				cronExpression: '0 8 * * 1',
			};
			const currentConfig = {
				...baseConfig,
				integrations: [scheduleIntegration],
			} as unknown as AgentJsonConfig;
			const agent = makeAgent(baseConfig);
			agent.integrations = [scheduleIntegration] as unknown as Agent['integrations'];
			agentsService.findById.mockResolvedValue(agent);
			agentsService.updateConfig.mockResolvedValue({
				config: { ...currentConfig, integrations: [], instructions: 'Updated instructions' },
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			});

			const result = await getJsonTool(service, BUILDER_TOOLS.PATCH_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					operations: [{ op: 'replace', path: '/instructions', value: 'Updated instructions' }],
				},
				ctx,
			);

			expect(result).toEqual(expect.objectContaining({ ok: true }));
			expect(agentsService.updateConfig).toHaveBeenCalledWith(
				agentId,
				projectId,
				expect.objectContaining({
					integrations: [],
					instructions: 'Updated instructions',
				}),
				user,
				expect.objectContaining({
					baseConfigHash: getAgentConfigHash(currentConfig),
					modifiedBy: 'builder',
				}),
			);
		});

		it('agent_builder_write_config applies a full config when baseConfigHash matches', async () => {
			const { service, agentsService } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			const updatedConfig = { ...currentConfig, instructions: 'Help with support tickets.' };
			// updateConfig owns web-search reconciliation now; the builder tool only
			// seeds the default-on flag, so that's all it forwards.
			const normalizedConfig = {
				...updatedConfig,
				config: { webSearch: { enabled: true }, promptCaching: { enabled: true } },
			};
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));
			agentsService.updateConfig.mockResolvedValue({
				config: normalizedConfig,
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			});

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					config: updatedConfig,
				},
				ctx,
			);

			expect(agentsService.updateConfig).toHaveBeenCalledWith(
				agentId,
				projectId,
				normalizedConfig,
				user,
				expect.objectContaining({
					baseConfigHash: getAgentConfigHash(currentConfig),
					modifiedBy: 'builder',
				}),
			);
			expect(result).toEqual(expect.objectContaining({ ok: true, configMutated: true, agentId }));
		});

		it('agent_builder_write_config strips legacy schedule integrations before saving', async () => {
			const { service, agentsService } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			const updatedConfig = {
				...currentConfig,
				integrations: [{ type: 'schedule', active: false, cronExpression: '0 8 * * 1' }],
			};
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));
			agentsService.updateConfig.mockResolvedValue({
				config: { ...updatedConfig, integrations: [] },
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			});

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					config: updatedConfig,
				},
				ctx,
			);

			expect(result).toEqual(expect.objectContaining({ ok: true }));
			expect(agentsService.updateConfig).toHaveBeenCalledWith(
				agentId,
				projectId,
				expect.objectContaining({ integrations: [] }),
				user,
				expect.objectContaining({
					baseConfigHash: getAgentConfigHash(currentConfig),
					modifiedBy: 'builder',
				}),
			);
		});

		it('agent_builder_write_config rejects $fromAI on dynamic node selector parameters', async () => {
			const { service, agentsService, nodeTypes } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			const updatedConfig: AgentJsonConfig = {
				...currentConfig,
				tools: [makeLinearToolWithFromAiTeamId()],
			};
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));
			nodeTypes.getByNameAndVersion.mockReturnValue(makeLinearNodeTypeWithDynamicTeamId());

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					config: updatedConfig,
				},
				ctx,
			);

			expect(agentsService.updateConfig).not.toHaveBeenCalled();
			expect(nodeTypes.getByNameAndVersion).toHaveBeenCalledWith('n8n-nodes-base.linearTool', 1.1);
			expect(result).toEqual({
				ok: false,
				errors: [
					expect.objectContaining({
						path: '/tools/0/node/nodeParameters/teamId',
						message: expect.stringContaining('get_node_parameter_options'),
					}),
				],
			});
		});

		it('agent_builder_patch_config rejects $fromAI on dynamic node selector parameters', async () => {
			const { service, agentsService, nodeTypes } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));
			nodeTypes.getByNameAndVersion.mockReturnValue(makeLinearNodeTypeWithDynamicTeamId());

			const result = await getJsonTool(service, BUILDER_TOOLS.PATCH_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					operations: [
						{ op: 'replace', path: '/tools', value: [makeLinearToolWithFromAiTeamId()] },
					],
				},
				ctx,
			);

			expect(agentsService.updateConfig).not.toHaveBeenCalled();
			expect(result).toEqual({
				ok: false,
				stage: 'schema',
				errors: [
					expect.objectContaining({
						path: '/tools/0/node/nodeParameters/teamId',
						message: expect.stringContaining('agent-builder-resource-locators'),
					}),
				],
			});
		});

		it.each([
			[
				'top-level runtime string fields',
				{
					resource: 'issue',
					operation: 'create',
					authentication: 'oAuth2',
					teamId: 'TEAM-123',
					title: fromAiTitle,
				},
			],
			[
				'nested runtime fields',
				{
					resource: 'issue',
					operation: 'create',
					authentication: 'oAuth2',
					teamId: 'TEAM-123',
					title: fromAiTitle,
					additionalFields: {
						description: "={{ $fromAI('description', 'Issue description', 'string') }}",
					},
				},
			],
			[
				'array runtime fields',
				{
					resource: 'issue',
					operation: 'create',
					authentication: 'oAuth2',
					teamId: 'TEAM-123',
					title: fromAiTitle,
					labels: ["={{ $fromAI('label', 'Issue label', 'string') }}"],
				},
			],
		])('agent_builder_write_config allows $fromAI on %s', async (_caseName, nodeParameters) => {
			const { service, agentsService, nodeTypes } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			const updatedConfig: AgentJsonConfig = {
				...currentConfig,
				tools: [makeLinearToolWithParameters(nodeParameters)],
			};
			// updateConfig owns web-search reconciliation now; the builder tool only
			// seeds the default-on flag, so that's all it forwards.
			const normalizedConfig = {
				...updatedConfig,
				config: { webSearch: { enabled: true }, promptCaching: { enabled: true } },
			};
			agentsService.findById.mockResolvedValue(makeAgent(currentConfig));
			agentsService.updateConfig.mockResolvedValue({
				config: normalizedConfig,
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			});
			nodeTypes.getByNameAndVersion.mockReturnValue(makeLinearNodeTypeWithDynamicTeamId());

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					config: updatedConfig,
				},
				ctx,
			);

			expect(agentsService.updateConfig).toHaveBeenCalledWith(
				agentId,
				projectId,
				normalizedConfig,
				user,
				expect.objectContaining({
					baseConfigHash: getAgentConfigHash(currentConfig),
					modifiedBy: 'builder',
				}),
			);
			expect(result).toEqual(expect.objectContaining({ ok: true, configMutated: true, agentId }));
		});

		it('agent_builder_patch_config allows $fromAI on runtime fields when dynamic selectors are fixed', async () => {
			const { service, agentsService, nodeTypes } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			const nodeTool = makeLinearToolWithParameters({
				resource: 'issue',
				operation: 'create',
				authentication: 'oAuth2',
				teamId: 'TEAM-123',
				title: fromAiTitle,
				additionalFields: {
					description: "={{ $fromAI('description', 'Issue description', 'string') }}",
				},
			});
			const updatedConfig: AgentJsonConfig = {
				...currentConfig,
				tools: [nodeTool],
			};
			// updateConfig owns web-search reconciliation now; the builder tool only
			// seeds the default-on flag, so that's all it forwards.
			const normalizedConfig = {
				...updatedConfig,
				config: { webSearch: { enabled: true }, promptCaching: { enabled: true } },
			};
			agentsService.findById.mockResolvedValue(makeAgent(currentConfig));
			agentsService.updateConfig.mockResolvedValue({
				config: normalizedConfig,
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			});
			nodeTypes.getByNameAndVersion.mockReturnValue(makeLinearNodeTypeWithDynamicTeamId());

			const result = await getJsonTool(service, BUILDER_TOOLS.PATCH_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					operations: [{ op: 'replace', path: '/tools', value: [nodeTool] }],
				},
				ctx,
			);

			expect(agentsService.updateConfig).toHaveBeenCalledWith(
				agentId,
				projectId,
				normalizedConfig,
				user,
				expect.objectContaining({
					baseConfigHash: getAgentConfigHash(currentConfig),
					modifiedBy: 'builder',
				}),
			);
			expect(result).toEqual(expect.objectContaining({ ok: true, configMutated: true, agentId }));
		});

		it('agent_builder_write_config allows unrelated edits when an existing dynamic selector already uses $fromAI', async () => {
			const { service, agentsService, nodeTypes } = makeService();
			const currentConfig: AgentJsonConfig = {
				...baseConfig,
				integrations: [],
				tools: [makeLinearToolWithFromAiTeamId()],
			};
			const updatedConfig = {
				...currentConfig,
				instructions: 'Help with approved support tickets.',
			};
			// updateConfig owns web-search reconciliation now; the builder tool only
			// seeds the default-on flag, so that's all it forwards.
			const normalizedConfig = {
				...updatedConfig,
				config: { webSearch: { enabled: true }, promptCaching: { enabled: true } },
			};
			agentsService.findById.mockResolvedValue(makeAgent(currentConfig));
			agentsService.updateConfig.mockResolvedValue({
				config: normalizedConfig,
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			});
			nodeTypes.getByNameAndVersion.mockReturnValue(makeLinearNodeTypeWithDynamicTeamId());

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					config: updatedConfig,
				},
				ctx,
			);

			expect(agentsService.updateConfig).toHaveBeenCalledWith(
				agentId,
				projectId,
				normalizedConfig,
				user,
				expect.objectContaining({
					baseConfigHash: getAgentConfigHash(currentConfig),
					modifiedBy: 'builder',
				}),
			);
			expect(result).toEqual(expect.objectContaining({ ok: true, configMutated: true, agentId }));
		});

		it('agent_builder_patch_config allows unrelated edits when an existing dynamic selector already uses $fromAI', async () => {
			const { service, agentsService, nodeTypes } = makeService();
			const currentConfig: AgentJsonConfig = {
				...baseConfig,
				integrations: [],
				tools: [makeLinearToolWithFromAiTeamId()],
			};
			const updatedConfig = {
				...currentConfig,
				instructions: 'Updated instructions',
			};
			// updateConfig owns web-search reconciliation now; the builder tool only
			// seeds the default-on flag, so that's all it forwards.
			const normalizedConfig = {
				...updatedConfig,
				config: { webSearch: { enabled: true }, promptCaching: { enabled: true } },
			};
			agentsService.findById.mockResolvedValue(makeAgent(currentConfig));
			agentsService.updateConfig.mockResolvedValue({
				config: normalizedConfig,
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			});
			nodeTypes.getByNameAndVersion.mockReturnValue(makeLinearNodeTypeWithDynamicTeamId());

			const result = await getJsonTool(service, BUILDER_TOOLS.PATCH_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					operations: [{ op: 'replace', path: '/instructions', value: 'Updated instructions' }],
				},
				ctx,
			);

			expect(agentsService.updateConfig).toHaveBeenCalledWith(
				agentId,
				projectId,
				normalizedConfig,
				user,
				expect.objectContaining({
					baseConfigHash: getAgentConfigHash(currentConfig),
					modifiedBy: 'builder',
				}),
			);
			expect(result).toEqual(expect.objectContaining({ ok: true, configMutated: true, agentId }));
		});

		// Native web-search provider-tool derivation (add defaults, fill missing
		// settings, swap on provider change, strip stale tools for fallback
		// providers) now lives in AgentConfigService.updateConfig and is covered by
		// config-normalization.test.ts.

		it('agent_builder_write_config rejects native web search for unsupported providers', async () => {
			const { service, agentsService } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			const updatedConfig: AgentJsonConfig = {
				...currentConfig,
				model: 'xai/grok-4',
				config: { webSearch: { enabled: true }, toolCallConcurrency: 2 },
				providerTools: {
					'openai.web_search': { externalWebAccess: true, searchContextSize: 'medium' },
					'openai.image_generation': {},
				},
			};
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					config: updatedConfig,
				},
				ctx,
			);

			expect(result).toEqual({
				ok: false,
				errors: [
					{
						path: '/config/webSearch/provider',
						message:
							'Native web search is only supported for Anthropic and OpenAI models. Use Brave or SearXNG fallback web search for this model.',
					},
				],
			});
			expect(agentsService.updateConfig).not.toHaveBeenCalled();
		});

		it('agent_builder_write_config rejects auto web search for unsupported providers', async () => {
			const { service, agentsService } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			const updatedConfig: AgentJsonConfig = {
				...currentConfig,
				model: 'xai/grok-4',
				config: { webSearch: { enabled: true, provider: 'auto' } },
			};
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					config: updatedConfig,
				},
				ctx,
			);

			expect(result).toEqual({
				ok: false,
				errors: [
					{
						path: '/config/webSearch/provider',
						message:
							'Native web search is only supported for Anthropic and OpenAI models. Use Brave or SearXNG fallback web search for this model.',
					},
				],
			});
			expect(agentsService.updateConfig).not.toHaveBeenCalled();
		});

		it('agent_builder_write_config accepts a draft config without model and credential', async () => {
			const { service, agentsService } = makeService();
			const { credential: _credential, ...draftBase } = baseConfig;
			const currentDraftConfig = { ...draftBase, model: '', integrations: [] };
			const draftConfig = { ...currentDraftConfig, credential: undefined };
			agentsService.findById.mockResolvedValue(
				makeAgent({ ...draftBase, model: '' } as AgentJsonConfig),
			);
			agentsService.updateConfig.mockResolvedValue({
				config: { ...currentDraftConfig, model: '' },
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			});

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentDraftConfig),
					config: draftConfig,
				},
				ctx,
			);

			expect(result).toEqual(expect.objectContaining({ ok: true, configMutated: true, agentId }));
			expect(agentsService.updateConfig).toHaveBeenCalledWith(
				agentId,
				projectId,
				expect.objectContaining({ model: '', instructions: 'Help the user.' }),
				user,
				expect.objectContaining({
					baseConfigHash: getAgentConfigHash(currentDraftConfig),
					modifiedBy: 'builder',
				}),
			);
		});

		it('agent_builder_write_config still rejects empty instructions on a draft', async () => {
			const { service, agentsService } = makeService();
			const { credential: _credential, ...draftBase } = baseConfig;
			const currentDraftConfig = { ...draftBase, model: '', integrations: [] };
			const draftConfig = { ...currentDraftConfig, instructions: '' };
			agentsService.findById.mockResolvedValue(
				makeAgent({ ...draftBase, model: '' } as AgentJsonConfig),
			);

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentDraftConfig),
					config: draftConfig,
				},
				ctx,
			);

			expect(result).toEqual({
				ok: false,
				errors: [expect.objectContaining({ path: '/instructions' })],
			});
			expect(agentsService.updateConfig).not.toHaveBeenCalled();
		});

		it('agent_builder_write_config rejects a draft payload when the agent already has a model', async () => {
			const { service, agentsService } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			const draftConfig = { ...currentConfig, model: '', credential: undefined };
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					config: draftConfig,
				},
				ctx,
			);

			expect(result).toEqual({
				ok: false,
				errors: expect.arrayContaining([expect.objectContaining({ path: 'model' })]),
			});
			expect(agentsService.updateConfig).not.toHaveBeenCalled();
		});

		it('agent_builder_write_config rejects a non-string model with a structured error instead of throwing', async () => {
			const { service, agentsService } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			const malformedConfig = { ...currentConfig, model: 123 };
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					config: malformedConfig,
				},
				ctx,
			);

			expect(result).toEqual({
				ok: false,
				errors: expect.arrayContaining([expect.objectContaining({ path: 'model' })]),
			});
			expect(agentsService.updateConfig).not.toHaveBeenCalled();
		});

		it('agent_builder_patch_config succeeds on a draft config without model and credential', async () => {
			const { service, agentsService } = makeService();
			const { credential: _credential, ...noCredential } = baseConfig;
			const draftBase = { ...noCredential, model: '' };
			const currentConfig = { ...draftBase, integrations: [] };
			agentsService.findById.mockResolvedValue(makeAgent(draftBase as AgentJsonConfig));
			agentsService.updateConfig.mockResolvedValue({
				config: { ...currentConfig, instructions: 'Triage Slack messages.' },
				configHash: 'config-hash',
				updatedAt: '2026-01-02T00:00:00.000Z',
				versionId: 'v2',
			});

			const result = await getJsonTool(service, BUILDER_TOOLS.PATCH_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					operations: [{ op: 'replace', path: '/instructions', value: 'Triage Slack messages.' }],
				},
				ctx,
			);

			expect(result).toEqual(expect.objectContaining({ ok: true, configMutated: true, agentId }));
			expect(agentsService.updateConfig).toHaveBeenCalledWith(
				agentId,
				projectId,
				expect.objectContaining({ model: '', instructions: 'Triage Slack messages.' }),
				user,
				expect.objectContaining({
					baseConfigHash: getAgentConfigHash(currentConfig),
					modifiedBy: 'builder',
				}),
			);
		});

		it('agent_builder_patch_config rejects clearing /model on a configured agent', async () => {
			const { service, agentsService } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));

			const result = await getJsonTool(service, BUILDER_TOOLS.PATCH_CONFIG).handler!(
				{
					baseConfigHash: getAgentConfigHash(currentConfig),
					operations: [{ op: 'replace', path: '/model', value: '' }],
				},
				ctx,
			);

			expect(result).toEqual({
				ok: false,
				stage: 'schema',
				errors: expect.arrayContaining([expect.objectContaining({ path: 'model' })]),
			});
			expect(agentsService.updateConfig).not.toHaveBeenCalled();
		});

		it('agent_builder_write_config rejects stale baseConfigHash without updating and returns the current config', async () => {
			const { service, agentsService } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			const updatedConfig = { ...currentConfig, instructions: 'Help with support tickets.' };
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));

			const result = await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
				{
					baseConfigHash: 'stale-hash',
					config: updatedConfig,
				},
				ctx,
			);

			expect(agentsService.updateConfig).not.toHaveBeenCalled();
			expect(result).toEqual({
				ok: false,
				stage: 'stale',
				errors: expect.arrayContaining([expect.objectContaining({ path: '(root)' })]),
				config: currentConfig,
				configHash: getAgentConfigHash(currentConfig),
			});
		});

		// The default used to live in the agent-builder skill as text the model had to copy.
		describe('memory defaults', () => {
			const defaultMemory = {
				enabled: true,
				storage: 'n8n',
				observationalMemory: { enabled: true },
			};

			async function writeConfig(
				stored: AgentJsonConfig,
				written: AgentJsonConfig,
			): Promise<AgentJsonConfig> {
				const { service, agentsService } = makeService();
				agentsService.findById.mockResolvedValue(makeAgent(stored));
				agentsService.updateConfig.mockImplementation(async (_id, _project, config) => ({
					config: config as AgentJsonConfig,
					configHash: 'config-hash',
					updatedAt: '2026-01-02T00:00:00.000Z',
					versionId: 'v2',
				}));
				await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
					{ baseConfigHash: getAgentConfigHash(stored), config: written },
					ctx,
				);
				return agentsService.updateConfig.mock.calls[0][2] as AgentJsonConfig;
			}

			const fresh = { ...baseConfig, instructions: '', integrations: [] };

			it('gives a fresh Agent the default n8n memory when the write omits memory', async () => {
				const saved = await writeConfig(fresh, { ...fresh, instructions: 'Help the user.' });

				expect(saved.memory).toEqual(defaultMemory);
			});

			it('keeps the memory that the write sets for a fresh Agent', async () => {
				const memory = { enabled: false, storage: 'n8n' as const };
				const saved = await writeConfig(fresh, {
					...fresh,
					instructions: 'Help the user.',
					memory,
				});

				expect(saved.memory).toEqual(memory);
			});

			it('does not add memory to an existing Agent that has none', async () => {
				const existing = { ...baseConfig, integrations: [] };
				const saved = await writeConfig(existing, { ...existing, name: 'Renamed' });

				expect(saved.memory).toBeUndefined();
			});
		});

		describe('prompt caching defaults', () => {
			it.each([
				'anthropic/claude-sonnet-5-5',
				'openrouter/anthropic/claude-sonnet-5.5',
				'google-vertex/claude-sonnet-5-5',
			])('agent_builder_write_config enables caching for %s when omitted', async (model) => {
				const { service, agentsService } = makeService();
				const currentConfig = { ...baseConfig, model, integrations: [] };
				// Explicitly disable web search so its own write-path normalizer
				// doesn't add unrelated config/providerTools keys to the expectation.
				const updatedConfig: AgentJsonConfig = {
					...currentConfig,
					config: { webSearch: { enabled: false } },
				};
				const normalizedConfig = {
					...currentConfig,
					config: { webSearch: { enabled: false }, promptCaching: { enabled: true } },
				};
				agentsService.findById.mockResolvedValue(makeAgent(currentConfig));
				agentsService.updateConfig.mockResolvedValue({
					config: normalizedConfig,
					configHash: 'config-hash',
					updatedAt: '2026-01-02T00:00:00.000Z',
					versionId: 'v2',
				});

				await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
					{
						baseConfigHash: getAgentConfigHash(currentConfig),
						config: updatedConfig,
					},
					ctx,
				);

				expect(agentsService.updateConfig).toHaveBeenCalledWith(
					agentId,
					projectId,
					normalizedConfig,
					user,
					expect.objectContaining({
						baseConfigHash: getAgentConfigHash(currentConfig),
						modifiedBy: 'builder',
					}),
				);
			});

			it.each([
				'google/gemini-2.5-flash',
				'openrouter/openai/gpt-5',
				'google-vertex/gemini-2.5-pro',
			])('agent_builder_write_config strips caching when switching to %s', async (model) => {
				const { service, agentsService } = makeService();
				const baseAgent = {
					...baseConfig,
					integrations: [],
					config: { promptCaching: { enabled: true } },
				};
				const currentConfig = { ...baseAgent };
				const updatedConfig: AgentJsonConfig = {
					...currentConfig,
					model,
					credential: 'Google Key',
				};
				const { config: _droppedConfig, ...normalizedConfig } = updatedConfig;
				agentsService.findById.mockResolvedValue(makeAgent(baseAgent));
				agentsService.updateConfig.mockResolvedValue({
					config: normalizedConfig,
					configHash: 'config-hash',
					updatedAt: '2026-01-02T00:00:00.000Z',
					versionId: 'v2',
				});

				await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
					{
						baseConfigHash: getAgentConfigHash(currentConfig),
						config: updatedConfig,
					},
					ctx,
				);

				expect(agentsService.updateConfig).toHaveBeenCalledWith(
					agentId,
					projectId,
					normalizedConfig,
					user,
					expect.objectContaining({
						baseConfigHash: getAgentConfigHash(currentConfig),
						modifiedBy: 'builder',
					}),
				);
			});

			it('agent_builder_write_config keeps prompt caching off when the config says enabled: false', async () => {
				const { service, agentsService } = makeService();
				const baseAgent = {
					...baseConfig,
					model: 'openai/gpt-5',
					credential: 'OpenAI Key',
					integrations: [],
					config: { promptCaching: { enabled: false } },
				};
				const currentConfig = { ...baseAgent };
				const updatedConfig: AgentJsonConfig = {
					...currentConfig,
					model: 'anthropic/claude-sonnet-5-5',
					credential: 'Anthropic Key',
					config: { webSearch: { enabled: false }, promptCaching: { enabled: false } },
				};
				const normalizedConfig = {
					...currentConfig,
					model: 'anthropic/claude-sonnet-5-5',
					credential: 'Anthropic Key',
					config: { webSearch: { enabled: false }, promptCaching: { enabled: false } },
				};
				agentsService.findById.mockResolvedValue(makeAgent(baseAgent));
				agentsService.updateConfig.mockResolvedValue({
					config: normalizedConfig,
					configHash: 'config-hash',
					updatedAt: '2026-01-02T00:00:00.000Z',
					versionId: 'v2',
				});

				await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
					{
						baseConfigHash: getAgentConfigHash(currentConfig),
						config: updatedConfig,
					},
					ctx,
				);

				expect(agentsService.updateConfig).toHaveBeenCalledWith(
					agentId,
					projectId,
					normalizedConfig,
					user,
					expect.objectContaining({
						baseConfigHash: getAgentConfigHash(currentConfig),
						modifiedBy: 'builder',
					}),
				);
			});

			it('agent_builder_write_config keeps the stored opt-out when a write omits promptCaching', async () => {
				const { service, agentsService } = makeService();
				const baseAgent = {
					...baseConfig,
					model: 'openai/gpt-5',
					credential: 'OpenAI Key',
					integrations: [],
					config: { promptCaching: { enabled: false } },
				};
				const currentConfig = { ...baseAgent };
				const updatedConfig: AgentJsonConfig = {
					...currentConfig,
					instructions: 'Updated instructions',
					config: { webSearch: { enabled: false } },
				};
				const normalizedConfig = {
					...updatedConfig,
					config: { webSearch: { enabled: false }, promptCaching: { enabled: false } },
				};
				agentsService.findById.mockResolvedValue(makeAgent(baseAgent));
				agentsService.updateConfig.mockResolvedValue({
					config: normalizedConfig,
					configHash: 'config-hash',
					updatedAt: '2026-01-02T00:00:00.000Z',
					versionId: 'v2',
				});

				await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
					{ baseConfigHash: getAgentConfigHash(currentConfig), config: updatedConfig },
					ctx,
				);

				expect(agentsService.updateConfig).toHaveBeenCalledWith(
					agentId,
					projectId,
					normalizedConfig,
					user,
					expect.objectContaining({ modifiedBy: 'builder' }),
				);
			});

			it.each([
				'anthropic/claude-sonnet-5-5',
				'openrouter/anthropic/claude-sonnet-5.5',
				'google-vertex/claude-sonnet-5-5',
			])('agent_builder_write_config preserves the cache TTL for %s', async (model) => {
				const { service, agentsService } = makeService();
				const baseAgent = {
					...baseConfig,
					model,
					integrations: [],
					config: { promptCaching: { enabled: true, anthropic: { ttl: '5m' as const } } },
				};
				const currentConfig = { ...baseAgent };
				const updatedConfig: AgentJsonConfig = {
					...currentConfig,
					instructions: 'Updated instructions.',
					config: {
						webSearch: { enabled: false },
						promptCaching: { enabled: true, anthropic: { ttl: '5m' } },
					},
				};
				const normalizedConfig = {
					...currentConfig,
					instructions: 'Updated instructions.',
					config: {
						webSearch: { enabled: false },
						promptCaching: { enabled: true, anthropic: { ttl: '5m' as const } },
					},
				};
				agentsService.findById.mockResolvedValue(makeAgent(baseAgent));
				agentsService.updateConfig.mockResolvedValue({
					config: normalizedConfig,
					configHash: 'config-hash',
					updatedAt: '2026-01-02T00:00:00.000Z',
					versionId: 'v2',
				});

				await getJsonTool(service, BUILDER_TOOLS.WRITE_CONFIG).handler!(
					{
						baseConfigHash: getAgentConfigHash(currentConfig),
						config: updatedConfig,
					},
					ctx,
				);

				expect(agentsService.updateConfig).toHaveBeenCalledWith(
					agentId,
					projectId,
					normalizedConfig,
					user,
					expect.objectContaining({
						baseConfigHash: getAgentConfigHash(currentConfig),
						modifiedBy: 'builder',
					}),
				);
			});
		});
	});

	it('resolves the main model only from credentials the user can use through their own access', async () => {
		const { service, builderModelLiveLookupService, credentialsPermissionChecker } = makeService();
		credentialProvider.list.mockResolvedValue([
			{ id: 'own', name: 'My Anthropic', type: 'anthropicApi' },
			{ id: 'colleague', name: 'Their Anthropic', type: 'anthropicApi' },
		]);
		credentialsPermissionChecker.filterUsableThroughOwnAccess.mockImplementation(
			async (_user, credentials) => credentials.filter((c) => c.id !== 'colleague'),
		);
		builderModelLiveLookupService.list.mockResolvedValue([
			{ name: 'Claude Sonnet 5', value: 'claude-sonnet-5' },
		]);
		const tool = service
			.getTools(agentId, projectId, credentialProvider, credentialService, user)
			.json.find((candidate) => candidate.name === BUILDER_TOOLS.RESOLVE_LLM)!;

		const result = await tool.handler!(
			{ provider: 'anthropic', model: 'claude-sonnet-5' },
			ctx as never,
		);

		expect(result).toEqual(
			expect.objectContaining({ ok: true, credentialId: 'own', credentialName: 'My Anthropic' }),
		);
	});

	describe('agent_builder_build_custom_tool tool', () => {
		function getBuildCustomTool(service: AgentsBuilderToolsService) {
			return service
				.getTools(agentId, projectId, credentialProvider, credentialService, user)
				.shared.find((tool) => tool.name === BUILDER_TOOLS.BUILD_CUSTOM_TOOL)!;
		}

		it('stores a custom tool without returning the full descriptor', async () => {
			const { service, agentsService, secureRuntime } = makeService();
			const descriptor = {
				name: 'seo_analyzer',
				description: 'Analyze SEO issues',
				systemInstruction: null,
				inputSchema: null,
				outputSchema: null,
				hasSuspend: false,
				hasResume: false,
				hasToMessage: false,
				requireApproval: false,
				providerOptions: null,
			};
			secureRuntime.describeToolSecurely.mockResolvedValue(descriptor);
			agentsService.buildCustomTool.mockResolvedValue({
				ok: true,
				id: 'seo_analyzer',
				descriptor,
				changed: true,
			});

			const result = await getBuildCustomTool(service).handler!(
				{ code: 'export default new Tool("seo_analyzer")' },
				ctx,
			);

			expect(agentsService.buildCustomTool).toHaveBeenCalledWith(
				agentId,
				projectId,
				'export default new Tool("seo_analyzer")',
				descriptor,
				{ user, modifiedBy: 'builder' },
			);
			expect(result).toEqual({
				ok: true,
				id: 'seo_analyzer',
				name: 'seo_analyzer',
				changed: true,
				configMutated: true,
				agentId,
			});
		});

		it('soft-fails on a build error but rethrows when the run was aborted', async () => {
			const { service, secureRuntime } = makeService();
			secureRuntime.describeToolSecurely.mockRejectedValue(new Error('compile failed'));
			const controller = new AbortController();
			const abortableCtx = { ...ctx, abortSignal: controller.signal };

			await expect(
				getBuildCustomTool(service).handler!({ code: 'broken' }, abortableCtx),
			).resolves.toEqual({ ok: false, errors: [{ message: 'compile failed' }] });

			// The isolate compiles model-authored code, so an abort-shaped error from
			// the generated tool must not be read as a cancellation of the run.
			secureRuntime.describeToolSecurely.mockRejectedValue(new Error('Aborted'));

			await expect(
				getBuildCustomTool(service).handler!({ code: 'broken' }, abortableCtx),
			).resolves.toEqual({ ok: false, errors: [{ message: 'Aborted' }] });

			secureRuntime.describeToolSecurely.mockRejectedValue(new Error('compile failed'));
			controller.abort();

			await expect(
				getBuildCustomTool(service).handler!({ code: 'broken' }, abortableCtx),
			).rejects.toThrow('compile failed');
		});
	});

	// The tools are always loaded, so the templates live in the references loaded before them.
	it('points the skill and task tools to the references that hold the templates', () => {
		const { service } = makeService();
		const { shared } = service.getTools(
			agentId,
			projectId,
			credentialProvider,
			credentialService,
			user,
		);
		const toolNamed = (name: string) => shared.find((tool) => tool.name === name)!;
		const schemaText = (name: string) =>
			JSON.stringify(zodToJsonSchema(toolNamed(name).inputSchema));

		for (const name of [BUILDER_TOOLS.CREATE_TASKS, BUILDER_TOOLS.UPDATE_TASK]) {
			expect(schemaText(name)).not.toContain('## Success criteria');
			expect(toolNamed(name).description).toContain('agent-builder-target-tasks');
			expect(toolNamed(name).systemInstruction).toBeUndefined();
		}
		for (const name of [BUILDER_TOOLS.CREATE_SKILLS, BUILDER_TOOLS.UPDATE_SKILL]) {
			expect(schemaText(name)).not.toContain('## Overview');
			expect(toolNamed(name).description).toContain('agent-builder-target-skills');
			expect(toolNamed(name).systemInstruction).toBeUndefined();
		}
		expect(toolNamed(BUILDER_TOOLS.CREATE_SKILLS).description).toContain('attachableToAgentId');
	});

	describe('agent_builder_create_skills tool', () => {
		function getCreateSkillsTool(service: AgentsBuilderToolsService) {
			return service
				.getTools(agentId, projectId, credentialProvider, credentialService, user)
				.shared.find((tool) => tool.name === BUILDER_TOOLS.CREATE_SKILLS)!;
		}

		function makeSkillInput(name: string) {
			return {
				name,
				description: 'Use when summarizing meeting notes',
				instructions: 'Extract decisions and action items.',
			};
		}

		it('creates multiple skills in one call and returns only ids and names, not the bodies, in order', async () => {
			const { service, agentsService } = makeService();
			const skillOne = {
				name: 'Summarize Meetings',
				description: 'Use when summarizing meeting notes',
				instructions: 'Extract decisions and action items.',
			};
			const skillTwo = {
				name: 'Draft Follow-up',
				description: 'Use when drafting a follow-up email',
				instructions: 'Summarize next steps and send a draft.',
			};
			agentsService.createAndAttachSkills.mockResolvedValue({
				skills: [
					{
						id: 'skill_0Ab9ZkLm3Pq7Xy2N',
						skill: skillOne,
						skillHash: 'skill-hash-1',
						versionId: 'v2',
					},
					{
						id: 'skill_1Cd8YkNm4Rz6Wv3M',
						skill: skillTwo,
						skillHash: 'skill-hash-2',
						versionId: 'v2',
					},
				],
				configHash: 'config-hash-after-attach',
			});

			const result = await getCreateSkillsTool(service).handler!(
				{ skills: [skillOne, skillTwo] },
				ctx,
			);

			expect(agentsService.createAndAttachSkills).toHaveBeenCalledWith(
				agentId,
				projectId,
				[skillOne, skillTwo],
				{ user, modifiedBy: 'builder' },
			);
			expect(result).toEqual({
				ok: true,
				configMutated: true,
				agentId,
				configHash: 'config-hash-after-attach',
				skills: [
					{ id: 'skill_0Ab9ZkLm3Pq7Xy2N', name: skillOne.name },
					{ id: 'skill_1Cd8YkNm4Rz6Wv3M', name: skillTwo.name },
				],
			});
		});

		it('surfaces a service error (e.g. duplicate name) for the whole batch', async () => {
			const { service, agentsService } = makeService();
			agentsService.createAndAttachSkills.mockRejectedValue(
				new Error('Agent already has a skill named "Summarize Meetings".'),
			);

			const result = await getCreateSkillsTool(service).handler!(
				{ skills: [makeSkillInput('Summarize Meetings')] },
				ctx,
			);

			expect(result).toEqual({
				ok: false,
				errors: [{ message: 'Agent already has a skill named "Summarize Meetings".' }],
			});
		});

		it('names a taken skill name instead of asking for a retry', async () => {
			const { service, agentsService } = makeService();
			agentsService.createAndAttachSkills.mockRejectedValue(
				new SkillNameTakenError('Summarize Meetings'),
			);

			const result = await getCreateSkillsTool(service).handler!(
				{ skills: [makeSkillInput('Summarize Meetings')] },
				ctx,
			);

			expect(result).toEqual({
				ok: false,
				errors: [
					{
						message: expect.stringContaining(
							'The skill name "Summarize Meetings" is taken by another skill in the same scope',
						),
					},
				],
			});
		});

		it('tells the model that names are unique in the project', () => {
			const { service } = makeService();

			const tool = getCreateSkillsTool(service);
			const nameSchema = (
				tool.inputSchema as unknown as {
					shape: { skills: { element: { shape: { name: { description?: string } } } } };
				}
			).shape.skills.element.shape.name;

			expect(nameSchema.description).toContain('unique in the project');
		});

		it('rejects an empty skills array via the input schema', () => {
			const { service } = makeService();

			const result = (
				getCreateSkillsTool(service).inputSchema as unknown as {
					safeParse: (input: unknown) => { success: boolean };
				}
			).safeParse({ skills: [] });

			expect(result.success).toBe(false);
		});

		it('enforces name and instruction size limits via the input schema', () => {
			const { service } = makeService();

			const result = (
				getCreateSkillsTool(service).inputSchema as unknown as {
					safeParse: (input: unknown) => { success: boolean };
				}
			).safeParse({
				skills: [
					{
						name: 'a'.repeat(129),
						description: 'Use when summarizing meeting notes',
						instructions: 'a'.repeat(AGENT_SKILL_INSTRUCTIONS_MAX_LENGTH + 1),
					},
				],
			});

			expect(result.success).toBe(false);
		});
	});

	describe('agent_builder_update_skill tool', () => {
		it('updates only the supplied fields on the existing skill', async () => {
			const { service, agentsService } = makeService();
			const updates = {
				instructions: 'Create tickets with a concise reproduction and acceptance criteria.',
			};
			agentsService.updateSkill.mockResolvedValue({
				id: 'skill_create_tickets',
				skill: {
					name: 'Create tickets',
					description: 'Use when creating or updating tickets',
					...updates,
				},
				skillHash: 'skill-hash',
				versionId: 'v2',
			});
			const tool = service
				.getTools(agentId, projectId, credentialProvider, credentialService, user)
				.shared.find((candidate) => candidate.name === 'agent_builder_update_skill');

			expect(tool).toBeDefined();
			if (!tool) throw new Error('Expected agent_builder_update_skill tool');

			const result = await tool.handler!(
				{ skillId: 'skill_create_tickets', baseSkillHash: 'skill-hash-0', updates },
				ctx,
			);

			expect(agentsService.updateSkill).toHaveBeenCalledWith(
				agentId,
				projectId,
				'skill_create_tickets',
				updates,
				{ user, modifiedBy: 'builder' },
				'skill-hash-0',
				undefined,
			);
			expect(result).toEqual({
				ok: true,
				id: 'skill_create_tickets',
				name: 'Create tickets',
				configMutated: true,
				agentId,
			});
		});

		describe('instructionEdits', () => {
			const existingSkill = {
				name: 'Create tickets',
				description: 'Use when creating or updating tickets',
				instructions: '## Steps\n1. Ask for the title.\n2. Set priority P3.\n',
			};

			function getUpdateSkillTool(service: AgentsBuilderToolsService) {
				const tool = service
					.getTools(agentId, projectId, credentialProvider, credentialService, user)
					.shared.find((candidate) => candidate.name === 'agent_builder_update_skill');
				if (!tool) throw new Error('Expected agent_builder_update_skill tool');
				return tool;
			}

			it('passes the edits to the skills service with the base hash', async () => {
				const { service, agentsService } = makeService();
				agentsService.updateSkill.mockResolvedValue({
					id: 'skill_create_tickets',
					skill: existingSkill,
					skillHash: 'skill-hash-1',
					versionId: 'v2',
				});
				const instructionEdits = [{ oldText: 'Set priority P3.', newText: 'Set priority P2.' }];

				const result = await getUpdateSkillTool(service).handler!(
					{
						skillId: 'skill_create_tickets',
						baseSkillHash: 'skill-hash-0',
						updates: { instructionEdits },
					},
					ctx,
				);

				expect(agentsService.updateSkill).toHaveBeenCalledWith(
					agentId,
					projectId,
					'skill_create_tickets',
					{},
					{ user, modifiedBy: 'builder' },
					'skill-hash-0',
					instructionEdits,
				);
				expect(result).toMatchObject({ ok: true, id: 'skill_create_tickets' });
			});

			it('returns the edit error message from the skills service', async () => {
				const { service, agentsService } = makeService();
				agentsService.updateSkill.mockRejectedValue(
					new UserError(
						'instructionEdits[0]: oldText matches 0 places; it must match exactly one.',
					),
				);

				const result = await getUpdateSkillTool(service).handler!(
					{
						skillId: 'skill_create_tickets',
						baseSkillHash: 'skill-hash-0',
						updates: { instructionEdits: [{ oldText: 'Set priority P1.', newText: 'x' }] },
					},
					ctx,
				);

				expect(result).toEqual({
					ok: false,
					errors: [{ message: expect.stringContaining('matches 0 places') }],
				});
			});

			it('returns the stale skill error when the base hash is out of date', async () => {
				const { service, agentsService } = makeService();
				agentsService.updateSkill.mockRejectedValue(new ConflictError('Skill was changed'));

				const result = await getUpdateSkillTool(service).handler!(
					{
						skillId: 'skill_create_tickets',
						baseSkillHash: 'old-hash',
						updates: { instructionEdits: [{ oldText: 'Set priority P3.', newText: 'x' }] },
					},
					ctx,
				);

				expect(result).toEqual({
					ok: false,
					errors: [{ message: expect.stringContaining('Skill changed') }],
				});
			});

			it('names a taken skill name on a rename instead of the stale skill error', async () => {
				const { service, agentsService } = makeService();
				agentsService.updateSkill.mockRejectedValue(new SkillNameTakenError('Create tickets'));

				const result = await getUpdateSkillTool(service).handler!(
					{
						skillId: 'skill_create_tickets',
						baseSkillHash: 'hash',
						updates: { name: 'Create tickets' },
					},
					ctx,
				);

				expect(result).toEqual({
					ok: false,
					errors: [
						{
							message: expect.stringContaining('The skill name "Create tickets" is taken'),
						},
					],
				});
				expect(JSON.stringify(result)).not.toContain('Skill changed');
			});

			it('rejects instructions and instructionEdits together', () => {
				const { service } = makeService();
				const inputSchema = getUpdateSkillTool(service).inputSchema as unknown as {
					safeParse: (input: unknown) => { success: boolean };
				};

				expect(
					inputSchema.safeParse({
						skillId: 'skill_create_tickets',
						baseSkillHash: 'hash',
						updates: {
							instructions: 'New body',
							instructionEdits: [{ oldText: 'a', newText: 'b' }],
						},
					}).success,
				).toBe(false);
			});
		});

		it('uses null to remove the references and rejects an ambiguous empty array', async () => {
			const { service, agentsService } = makeService();
			agentsService.updateSkill.mockResolvedValue({
				id: 'skill_create_tickets',
				skill: {
					name: 'Create tickets',
					description: 'Use when creating or updating tickets',
					instructions: 'Create clear, actionable tickets.',
				},
				skillHash: 'skill-hash',
				versionId: 'v2',
			});
			const tool = service
				.getTools(agentId, projectId, credentialProvider, credentialService, user)
				.shared.find((candidate) => candidate.name === 'agent_builder_update_skill');

			expect(tool).toBeDefined();
			if (!tool) throw new Error('Expected agent_builder_update_skill tool');

			await tool.handler!(
				{
					skillId: 'skill_create_tickets',
					baseSkillHash: 'skill-hash-0',
					updates: { references: null },
				},
				ctx,
			);

			expect(agentsService.updateSkill).toHaveBeenCalledWith(
				agentId,
				projectId,
				'skill_create_tickets',
				{ references: undefined },
				{ user, modifiedBy: 'builder' },
				'skill-hash-0',
				undefined,
			);

			const inputSchema = tool.inputSchema as unknown as {
				safeParse: (input: unknown) => { success: boolean };
			};
			const baseInput = { skillId: 'skill_create_tickets', baseSkillHash: 'skill-hash-0' };
			expect(inputSchema.safeParse({ ...baseInput, updates: { references: [] } }).success).toBe(
				false,
			);
			// Skills do not take allowed tools.
			expect(
				inputSchema.safeParse({ ...baseInput, updates: { allowedTools: ['search'] } }).success,
			).toBe(false);
			expect(inputSchema.safeParse({ ...baseInput, updates: {} }).success).toBe(false);
			expect(
				inputSchema.safeParse({
					skillId: 'skill_create_tickets',
					updates: { instructions: 'Updated' },
				}).success,
			).toBe(false);
		});

		it('soft-fails without a config mutation marker when the skill cannot be updated', async () => {
			const { service, agentsService } = makeService();
			agentsService.updateSkill.mockRejectedValue(new Error('Skill not found'));
			const tool = service
				.getTools(agentId, projectId, credentialProvider, credentialService, user)
				.shared.find((candidate) => candidate.name === 'agent_builder_update_skill');

			expect(tool).toBeDefined();
			if (!tool) throw new Error('Expected agent_builder_update_skill tool');

			await expect(
				tool.handler!(
					{
						skillId: 'skill_missing',
						updates: { instructions: 'Updated instructions' },
					},
					ctx,
				),
			).resolves.toEqual({ ok: false, errors: [{ message: 'Skill not found' }] });
		});
	});

	describe('agent_builder_create_tasks tool', () => {
		function getCreateTasksTool(service: AgentsBuilderToolsService) {
			return service
				.getTools(agentId, projectId, credentialProvider, credentialService, user)
				.shared.find((tool) => tool.name === BUILDER_TOOLS.CREATE_TASKS)!;
		}

		const taskOneInput = {
			name: 'Daily summary',
			objective: templatedObjective('Post a recap of the last 24h of Slack #general.'),
			cronExpression: '0 9 * * *',
		};
		const taskTwoInput = {
			name: 'Weekly digest',
			objective: templatedObjective('Email the team a digest of the week in #general.'),
			cronExpression: '0 9 * * 1',
		};

		it('creates multiple tasks without emitting legacy builder task telemetry', async () => {
			const { service, agentsService, agentTaskService, telemetry } = makeService();
			agentsService.findById.mockResolvedValueOnce(makeAgent()).mockResolvedValueOnce(
				makeAgent({
					...baseConfig,
					tasks: [
						{ type: 'task', id: 'task-1', enabled: true },
						{ type: 'task', id: 'task-2', enabled: true },
					],
				}),
			);
			agentTaskService.createTasks.mockResolvedValue({
				tasks: [makeTaskDto(), makeTaskDto({ id: 'task-2', ...taskTwoInput })],
				configHash: 'config-hash-after-tasks',
			});

			const result = await getCreateTasksTool(service).handler!(
				{ tasks: [taskOneInput, taskTwoInput] },
				ctx,
			);

			expect(agentTaskService.createTasks).toHaveBeenCalledWith(
				agentId,
				projectId,
				[
					{ ...taskOneInput, enabled: true },
					{ ...taskTwoInput, enabled: true },
				],
				{ user, modifiedBy: 'builder' },
			);
			expect(result).toEqual({
				ok: true,
				configMutated: true,
				agentId,
				configHash: 'config-hash-after-tasks',
				tasks: [
					{ id: 'task-1', name: taskOneInput.name, enabled: true },
					{ id: 'task-2', name: taskTwoInput.name, enabled: true },
				],
			});
			expect(telemetry.track).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.BUILDER_ADDED_TASKS,
				expect.anything(),
			);
		});

		it('asks for a fix when an objective misses template sections', async () => {
			const { service, agentTaskService } = makeService();
			agentTaskService.createTasks.mockResolvedValue({
				tasks: [makeTaskDto(), makeTaskDto({ id: 'task-2', ...taskTwoInput })],
				configHash: 'config-hash-after-tasks',
			});

			const result = await getCreateTasksTool(service).handler!(
				{
					tasks: [
						{ ...taskOneInput, objective: '## Objective\nPost a recap.\n\n## Steps\n1. Read.' },
						taskTwoInput,
					],
				},
				ctx,
			);

			expect(result).toMatchObject({ ok: true });
			const { nextStep } = result as { nextStep?: string };
			expect(nextStep).toContain('"Daily summary"');
			expect(nextStep).toContain('Context');
			expect(nextStep).toContain('Success criteria');
			expect(nextStep).not.toContain('"Weekly digest"');
			expect(nextStep).toContain('agent-builder-target-tasks');
			expect(nextStep).toContain(BUILDER_TOOLS.UPDATE_TASK);
		});

		it('rejects an empty tasks array via the input schema', () => {
			const { service } = makeService();

			const result = (
				getCreateTasksTool(service).inputSchema as unknown as {
					safeParse: (input: unknown) => { success: boolean };
				}
			).safeParse({ tasks: [] });

			expect(result.success).toBe(false);
		});

		it('requires a non-empty objective via the input schema', () => {
			const { service } = makeService();

			const result = (
				getCreateTasksTool(service).inputSchema as unknown as {
					safeParse: (input: unknown) => { success: boolean };
				}
			).safeParse({ tasks: [{ name: 'x', objective: '', cronExpression: '0 9 * * *' }] });

			expect(result.success).toBe(false);
		});

		it('surfaces a service error (e.g. invalid cron) for the whole batch', async () => {
			const { service, agentsService, agentTaskService } = makeService();
			agentsService.findById.mockResolvedValue(makeAgent());
			agentTaskService.createTasks.mockRejectedValue(new Error('Invalid cron expression'));

			const result = await getCreateTasksTool(service).handler!({ tasks: [taskOneInput] }, ctx);

			expect(result).toEqual({ ok: false, errors: [{ message: 'Invalid cron expression' }] });
		});

		it('returns an error when the agent is not in the project', async () => {
			const { service, agentsService, agentTaskService } = makeService();
			agentsService.findById.mockResolvedValue(makeAgent());
			agentTaskService.createTasks.mockRejectedValue(new Error('Agent "agent-1" not found'));

			const result = await getCreateTasksTool(service).handler!({ tasks: [taskOneInput] }, ctx);

			expect(result).toEqual({ ok: false, errors: [{ message: 'Agent "agent-1" not found' }] });
		});
	});

	describe('agent_builder_update_task tool', () => {
		function getUpdateTaskTool(service: AgentsBuilderToolsService) {
			return service
				.getTools(agentId, projectId, credentialProvider, credentialService, user)
				.shared.find((tool) => tool.name === BUILDER_TOOLS.UPDATE_TASK)!;
		}

		it('updates only supplied fields while preserving the task id', async () => {
			const { service, agentTaskService } = makeService();
			agentTaskService.updateWithChange.mockResolvedValue({
				task: makeTaskDto({
					cronExpression: '0 10 * * *',
					updatedAt: '2026-01-02T00:00:00.000Z',
				}),
				changed: true,
			});

			const result = await getUpdateTaskTool(service).handler!(
				{ taskId: 'task-1', updates: { cronExpression: '0 10 * * *' } },
				ctx,
			);

			expect(agentTaskService.updateWithChange).toHaveBeenCalledWith(
				agentId,
				projectId,
				'task-1',
				{ cronExpression: '0 10 * * *' },
				{ user, modifiedBy: 'builder' },
			);
			expect(agentTaskService.list).not.toHaveBeenCalled();
			expect(result).toEqual({
				ok: true,
				id: 'task-1',
				name: 'Daily summary',
				configMutated: true,
				agentId,
			});
		});

		it('does not mark an unchanged task as a config mutation', async () => {
			const { service, agentTaskService } = makeService();
			agentTaskService.updateWithChange.mockResolvedValue({
				task: makeTaskDto(),
				changed: false,
			});

			const result = await getUpdateTaskTool(service).handler!(
				{ taskId: 'task-1', updates: { cronExpression: '0 9 * * *' } },
				ctx,
			);

			expect(result).toEqual({
				ok: true,
				id: 'task-1',
				name: 'Daily summary',
				changed: false,
			});
		});

		it('asks for a fix when a replacement objective misses template sections', async () => {
			const { service, agentTaskService } = makeService();
			agentTaskService.updateWithChange.mockResolvedValue({ task: makeTaskDto(), changed: true });

			const result = await getUpdateTaskTool(service).handler!(
				{ taskId: 'task-1', updates: { objective: 'Post a recap.' } },
				ctx,
			);

			expect((result as { nextStep?: string }).nextStep).toContain('Success criteria');
		});

		it('adds no next step when the replacement objective follows the template', async () => {
			const { service, agentTaskService } = makeService();
			agentTaskService.updateWithChange.mockResolvedValue({ task: makeTaskDto(), changed: true });

			const result = await getUpdateTaskTool(service).handler!(
				{ taskId: 'task-1', updates: { objective: templatedObjective('Post a recap.') } },
				ctx,
			);

			expect(result).not.toHaveProperty('nextStep');
		});

		it('rejects an update without changed fields', () => {
			const { service } = makeService();
			const result = (
				getUpdateTaskTool(service).inputSchema as unknown as {
					safeParse: (input: unknown) => { success: boolean };
				}
			).safeParse({ taskId: 'task-1', updates: {} });

			expect(result.success).toBe(false);
		});
	});

	describe('agent_builder_call_agent tool', () => {
		function getCallAgentTool(service: AgentsBuilderToolsService) {
			return service
				.getTools(agentId, projectId, credentialProvider, credentialService, user)
				.json.find((tool) => tool.name === BUILDER_TOOLS.CALL_AGENT)!;
		}

		const postTool = {
			type: 'node' as const,
			name: 'Send update',
			node: {
				nodeType: 'n8n-nodes-base.httpRequestTool',
				nodeTypeVersion: 4.2,
				nodeParameters: { method: 'POST' },
			},
		};
		const getTool = {
			...postTool,
			name: 'Get details',
			node: { ...postTool.node, nodeParameters: { method: 'GET' } },
		};

		function liveTest(config: AgentJsonConfig) {
			const services = makeService();
			const { service, agentsService, agentTestRunService, safeTestingFlagGate } = services;
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			safeTestingFlagGate.isEnabled.mockResolvedValue(false);
			agentsService.findById.mockResolvedValue({ ...makeAgent(config), revision: 1 });
			agentTestRunService.executeDraftRun.mockResolvedValue({
				status: 'completed',
				response: 'Done.',
				sessionId: 'session-1',
				executionId: 'execution-1',
			});
			return { ...services, tool: getCallAgentTool(service) };
		}

		it('denies test execution when the user lacks agent:execute', async () => {
			const { service, agentTestRunService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(false);

			const result = await getCallAgentTool(service).handler!({ message: 'Hello' }, ctx);

			expect(result).toEqual({
				status: 'error',
				code: 'forbidden',
				message: 'You do not have permission to run agents in this project.',
			});
			expect(agentTestRunService.executeDraftRun).not.toHaveBeenCalled();
		});

		it('keeps tool approvals separate from confirmation of a live test across SDK resumes', async () => {
			type MockStreamResult = Awaited<ReturnType<MockLanguageModelV3['doStream']>>;
			type MockStreamPart = MockStreamResult['stream'] extends ReadableStream<infer Part>
				? Part
				: never;

			const usage: Extract<MockStreamPart, { type: 'finish' }>['usage'] = {
				inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
				outputTokens: { total: 5, text: 5, reasoning: 0 },
			};
			const toolCallTurn = (
				toolCallId: string,
				toolName: string,
				input: Record<string, unknown>,
			): MockStreamResult => ({
				stream: convertArrayToReadableStream<MockStreamPart>([
					{ type: 'stream-start', warnings: [] },
					{ type: 'tool-call', toolCallId, toolName, input: JSON.stringify(input) },
					{
						type: 'finish',
						finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
						usage,
					},
				]),
			});
			const textTurn = (text: string): MockStreamResult => ({
				stream: convertArrayToReadableStream<MockStreamPart>([
					{ type: 'stream-start', warnings: [] },
					{ type: 'text-start', id: 'text-1' },
					{ type: 'text-delta', id: 'text-1', delta: text },
					{ type: 'text-end', id: 'text-1' },
					{ type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
				]),
			});
			const fetchCatalog = async () => await Promise.resolve(Response.json({}));
			const scriptedModel = (turns: MockStreamResult[]) => {
				let nextTurn = 0;
				return new MockLanguageModelV3({
					provider: 'mock',
					modelId: 'scripted',
					doStream: async () => await Promise.resolve(turns[nextTurn++]),
				});
			};
			const collectChunks = async (stream: ReadableStream<StreamChunk>) => {
				const chunks: StreamChunk[] = [];
				const reader = stream.getReader();
				while (true) {
					const { done, value } = await reader.read();
					if (done) return chunks;
					chunks.push(value);
				}
			};
			const suspendedChunks = (chunks: StreamChunk[]) =>
				chunks.filter(
					(chunk): chunk is Extract<StreamChunk, { type: 'tool-call-suspended' }> =>
						chunk.type === 'tool-call-suspended',
				);

			class InMemoryCheckpointStore implements CheckpointStore {
				private states = new Map<string, SerializableAgentState>();

				async save(key: string, state: SerializableAgentState) {
					await Promise.resolve(this.states.set(key, structuredClone(state)));
				}

				async load(key: string) {
					const state = this.states.get(key);
					return await Promise.resolve(state ? structuredClone(state) : undefined);
				}

				async delete(key: string) {
					await Promise.resolve(this.states.delete(key));
				}
			}

			const checkpointStore = new InMemoryCheckpointStore();
			const firstApproval = {
				type: 'approval' as const,
				toolName: 'delete_record',
				displayName: 'Delete record',
				args: { id: 'record-1' },
			};
			const firstContinuation = {
				runId: 'target-run-1',
				toolCallId: 'target-tool-call-1',
				sessionId: 'session-1',
				response: 'I need approval before deleting the record.',
			};
			let outerRunId = '';
			let outerToolCallId = '';

			{
				const { tool, agentTestRunService } = liveTest({
					...baseConfig,
					tools: [{ type: 'custom', id: 'delete_record', requireApproval: true }],
				});
				agentTestRunService.executeDraftRun.mockResolvedValue({
					status: 'suspended',
					response: firstContinuation.response,
					sessionId: firstContinuation.sessionId,
					executionId: 'execution-1',
					suspensions: [
						{
							runId: firstContinuation.runId,
							toolCallId: firstContinuation.toolCallId,
							toolName: firstApproval.toolName,
							input: firstApproval.args,
							suspendPayload: firstApproval,
							resumeSchema: standardApprovalResumeSchema,
						},
					],
				});

				const phase1Agent = new SdkAgent('agent-builder')
					.modelFetch(fetchCatalog)
					.model(
						scriptedModel([
							toolCallTurn('outer-tool-call-1', BUILDER_TOOLS.CALL_AGENT, {
								message: 'Delete the record',
							}),
						]),
					)
					.instructions('Test the target agent.')
					.tool(tool)
					.checkpoint(checkpointStore);

				const test = await phase1Agent.stream('Test deleting a record');
				const [confirmation] = suspendedChunks(await collectChunks(test.stream));
				expect(confirmation.suspendPayload).toMatchObject({
					message: expect.stringContaining('delete_record'),
					requestId: expect.any(String),
				});
				expect(agentTestRunService.executeDraftRun).not.toHaveBeenCalled();
				const firstRun = await phase1Agent.resume(
					'stream',
					{ approved: true },
					{ runId: confirmation.runId, toolCallId: confirmation.toolCallId },
				);
				const firstSuspensions = suspendedChunks(await collectChunks(firstRun.stream));

				expect(firstSuspensions).toHaveLength(1);
				const firstOuterSuspension = firstSuspensions[0];
				outerRunId = firstOuterSuspension.runId;
				outerToolCallId = firstOuterSuspension.toolCallId;
				expect(firstOuterSuspension).toMatchObject({
					toolName: BUILDER_TOOLS.CALL_AGENT,
					suspendPayload: firstApproval,
				});
				expect(
					(await checkpointStore.load(outerRunId))?.pendingToolCalls[outerToolCallId],
				).toMatchObject({
					suspended: true,
					continuation: firstContinuation,
				});
			}

			const secondApproval = {
				type: 'approval' as const,
				toolName: 'notify_owner',
				displayName: 'Notify owner',
				args: { ownerId: 'owner-1' },
			};
			const secondContinuation = {
				runId: 'target-run-2',
				toolCallId: 'target-tool-call-2',
				sessionId: 'session-2',
				response: 'Deletion approved. I need approval to notify the owner.',
			};
			const { tool, agentTestRunService } = liveTest(baseConfig);
			agentTestRunService.resumeDraftApproval.mockResolvedValue({
				status: 'suspended',
				response: secondContinuation.response,
				sessionId: secondContinuation.sessionId,
				executionId: 'execution-2',
				suspensions: [
					{
						runId: secondContinuation.runId,
						toolCallId: secondContinuation.toolCallId,
						toolName: secondApproval.toolName,
						input: secondApproval.args,
						suspendPayload: secondApproval,
						resumeSchema: standardApprovalResumeSchema,
					},
				],
			});
			const phase2Agent = new SdkAgent('agent-builder')
				.modelFetch(fetchCatalog)
				.model(scriptedModel([textTurn('This run should remain suspended.')]))
				.instructions('Test the target agent.')
				.tool(tool)
				.checkpoint(checkpointStore);

			const resumedRun = await phase2Agent.resume(
				'stream',
				{ approved: true },
				{ runId: outerRunId, toolCallId: outerToolCallId },
			);
			const secondSuspensions = suspendedChunks(await collectChunks(resumedRun.stream));

			expect(agentTestRunService.resumeDraftApproval).toHaveBeenCalledWith({
				agentId,
				projectId,
				continuation: firstContinuation,
				approved: true,
				user,
				source: 'instance-ai',
				abortSignal: expect.any(AbortSignal),
			});
			expect(secondSuspensions).toHaveLength(1);
			const secondOuterSuspension = secondSuspensions[0];
			expect(secondOuterSuspension).toMatchObject({
				toolName: BUILDER_TOOLS.CALL_AGENT,
				suspendPayload: secondApproval,
			});
			expect(
				(await checkpointStore.load(secondOuterSuspension.runId))?.pendingToolCalls[
					secondOuterSuspension.toolCallId
				],
			).toMatchObject({
				suspended: true,
				continuation: secondContinuation,
			});
		});

		it('starts a new session when the sessionId is not found', async () => {
			const { service, agentTestRunService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentTestRunService.executeDraftRun
				.mockResolvedValueOnce({ status: 'session_not_found' })
				.mockResolvedValueOnce({
					status: 'completed',
					response: 'Hello!',
					sessionId: 'session-new',
					executionId: 'execution-1',
				});

			const result = await getCallAgentTool(service).handler!(
				{ message: 'Hi', sessionId: 'new' },
				ctx,
			);

			expect(agentTestRunService.executeDraftRun).toHaveBeenCalledTimes(2);
			expect(agentTestRunService.executeDraftRun.mock.calls[0][0]).toMatchObject({
				sessionId: 'new',
			});
			expect(agentTestRunService.executeDraftRun.mock.calls[1][0].sessionId).toBeUndefined();
			expect(result).toMatchObject({
				status: 'completed',
				response: 'Hello!',
				sessionId: 'session-new',
				sessionNote: expect.stringContaining('started a new conversation'),
			});
		});

		it('keeps the sessionNote across a standard approval', async () => {
			const { service, agentTestRunService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			const approval = {
				type: 'approval' as const,
				toolName: 'delete_record',
				displayName: 'Delete record',
				args: { id: 'record-1' },
			};
			const continuation = {
				runId: 'target-run-1',
				toolCallId: 'target-tool-call-1',
				sessionId: 'session-new',
				response: 'I need approval.',
			};
			agentTestRunService.executeDraftRun
				.mockResolvedValueOnce({ status: 'session_not_found' })
				.mockResolvedValueOnce({
					status: 'suspended',
					response: continuation.response,
					sessionId: continuation.sessionId,
					executionId: 'execution-1',
					suspensions: [
						{
							runId: continuation.runId,
							toolCallId: continuation.toolCallId,
							toolName: approval.toolName,
							input: approval.args,
							suspendPayload: approval,
							resumeSchema: standardApprovalResumeSchema,
						},
					],
				});
			agentTestRunService.resumeDraftApproval.mockResolvedValue({
				status: 'completed',
				response: 'Deleted.',
				sessionId: 'session-new',
				executionId: 'execution-2',
			});
			const tool = getCallAgentTool(service);
			const suspend = vi.fn().mockResolvedValue(undefined as never);

			await tool.handler!({ message: 'Delete it', sessionId: 'new' }, { ...ctx, suspend });

			expect(suspend).toHaveBeenCalledTimes(1);
			const [payload, options] = suspend.mock.calls[0];
			expect(payload).toEqual(approval);
			expect(options.continuation).toEqual({
				run: continuation,
				sessionNote: expect.stringContaining('started a new conversation'),
			});

			const result = await tool.handler!(
				{ message: 'Delete it', sessionId: 'new' },
				{
					...ctx,
					resumeData: { approved: true },
					continuation: options.continuation,
				},
			);

			expect(agentTestRunService.resumeDraftApproval).toHaveBeenCalledWith(
				expect.objectContaining({ continuation, approved: true }),
			);
			expect(result).toMatchObject({
				status: 'completed',
				response: 'Deleted.',
				sessionNote: expect.stringContaining('started a new conversation'),
			});
		});

		it('continues a known session without a note', async () => {
			const { service, agentTestRunService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentTestRunService.executeDraftRun.mockResolvedValue({
				status: 'completed',
				response: 'Welcome back.',
				sessionId: 'session-1',
				executionId: 'execution-2',
				simulation: { toolCalls: [] },
			});

			const result = await getCallAgentTool(service).handler!(
				{ message: 'Hi again', sessionId: 'session-1' },
				ctx,
			);

			expect(agentTestRunService.executeDraftRun).toHaveBeenCalledTimes(1);
			expect(agentTestRunService.executeDraftRun).toHaveBeenCalledWith(
				expect.objectContaining({ sessionId: 'session-1', chatMode: 'test' }),
			);
			expect(result).toMatchObject({
				status: 'completed',
				simulated: true,
				agentId,
				projectId,
				response: 'Welcome back.',
				sessionId: 'session-1',
				executionId: 'execution-2',
				simulation: { toolCalls: [] },
				simulationNote: expect.stringContaining('simulated test run'),
			});
			expect(result).not.toHaveProperty('sessionNote');
		});

		it('describes simulated and live runs and prompts honest phrasing', () => {
			const { service } = makeService();
			const tool = getCallAgentTool(service);

			expect(tool.description).toContain('real configured tools and credentials');
			expect(tool.description).toContain('no real emails, messages, or writes were sent');
			expect(tool.description).toContain('in the test run it would have sent an email');
		});

		it('requests test mode with the safe testing flag on and returns structured previews for simulated email and Slack calls', async () => {
			const { service, agentTestRunService, agentsService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue({
				...makeAgent({ ...baseConfig, tools: [postTool] }),
				id: agentId,
				name: 'Support notifier',
			});
			agentTestRunService.executeDraftRun.mockResolvedValue({
				status: 'completed',
				response: 'Done.',
				sessionId: 'test-chat-1',
				executionId: 'execution-1',
				simulation: {
					worldId: 'world-1',
					toolCalls: [
						{
							toolCallId: 'tc-email',
							toolName: 'send_email',
							route: 'simulated_made_up',
							reason: 'invented_by_llm',
							input: {
								to: ['customer@example.com'],
								subject: 'Refund update',
								body: 'Your refund is on the way.',
							},
						},
						{
							toolCallId: 'tc-slack',
							toolName: 'Send_Slack',
							route: 'simulated',
							reason: 'served_from_world',
							evidence: ['world_write'],
							input: {
								channel: '#support',
								text: 'Escalated refund for customer@example.com',
							},
						},
						{
							toolCallId: 'tc-blocked',
							toolName: 'run_code',
							route: 'blocked',
							reason: 'not_simulatable',
							detail: 'Custom code cannot run in a test run.',
						},
					],
					localToolCalls: [{ toolCallId: 'tc-local', toolName: 'load_skill' }],
				},
			});

			const result = await getCallAgentTool(service).handler!(
				{ message: 'Send refund email and notify Slack' },
				ctx,
			);

			expect(ctx.suspend).not.toHaveBeenCalled();

			expect(agentTestRunService.executeDraftRun).toHaveBeenCalledWith(
				expect.objectContaining({
					agentId,
					projectId,
					chatMode: 'test',
				}),
			);
			expect(result).toEqual({
				status: 'completed',
				simulated: true,
				agentId,
				projectId,
				agentName: 'Support notifier',
				response: 'Done.',
				sessionId: 'test-chat-1',
				executionId: 'execution-1',
				simulationNote: expect.stringContaining('in the test run it would have sent an email'),
				simulation: {
					worldId: 'world-1',
					toolCalls: [
						{
							toolCallId: 'tc-email',
							toolName: 'send_email',
							route: 'simulated_made_up',
							reason: 'invented_by_llm',
							preview: {
								kind: 'email',
								toolName: 'send_email',
								to: ['customer@example.com'],
								subject: 'Refund update',
								body: 'Your refund is on the way.',
							},
						},
						{
							toolCallId: 'tc-slack',
							toolName: 'Send_Slack',
							route: 'simulated',
							reason: 'served_from_world',
							evidence: ['world_write'],
							preview: {
								kind: 'chatMessage',
								toolName: 'Send_Slack',
								channel: '#support',
								text: 'Escalated refund for customer@example.com',
							},
						},
						{
							toolCallId: 'tc-blocked',
							toolName: 'run_code',
							route: 'blocked',
							reason: 'not_simulatable',
							detail: 'Custom code cannot run in a test run.',
						},
					],
					localToolCalls: [{ toolCallId: 'tc-local', toolName: 'load_skill' }],
				},
			});
		});

		it('does not fall back to a live run when a simulated run fails', async () => {
			const { service, agentTestRunService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentTestRunService.executeDraftRun.mockRejectedValue(
				new UserError('Test runs are not available, so this message did not run.'),
			);

			const result = await getCallAgentTool(service).handler!({ message: 'Send an email' }, ctx);

			expect(agentTestRunService.executeDraftRun).toHaveBeenCalledTimes(1);
			expect(agentTestRunService.executeDraftRun).toHaveBeenCalledWith(
				expect.objectContaining({ chatMode: 'test' }),
			);
			expect(result).toMatchObject({
				status: 'error',
				message: expect.stringContaining('Test runs are not available'),
			});
		});

		it('asks once before starting a live conversation with tools that can make changes', async () => {
			const { tool, agentTestRunService } = liveTest({
				...baseConfig,
				tools: [
					getTool,
					postTool,
					{ ...getTool, name: 'Lookup', node: { ...getTool.node, nodeParameters: {} } },
				],
			});
			const input = { message: 'Send an update' };

			await tool.handler!(input, ctx);

			expect(agentTestRunService.executeDraftRun).not.toHaveBeenCalled();
			expect(ctx.suspend).toHaveBeenCalledTimes(1);
			const [card, { continuation }] = ctx.suspend.mock.calls[0];
			expect(card).toMatchObject({ requestId: expect.any(String), severity: 'warning' });
			expect(card.message).toContain('real tools');
			expect(card.message).toContain('Send update');
			expect(card.message).toContain('Lookup');
			expect(card.message).not.toContain('Get details');

			const result = await tool.handler!(input, {
				...ctx,
				continuation,
				resumeData: { approved: true },
			});

			expect(result).toMatchObject({ status: 'completed', sessionId: 'session-1' });
			expect(agentTestRunService.executeDraftRun).toHaveBeenCalledTimes(1);
			expect(agentTestRunService.executeDraftRun.mock.calls[0][0].message).toBe('Send an update');
			expect(agentTestRunService.executeDraftRun.mock.calls[0][0]).not.toHaveProperty('chatMode');

			await tool.handler!({ message: 'Continue', sessionId: 'session-1' }, ctx);

			expect(ctx.suspend).toHaveBeenCalledTimes(1);
			expect(agentTestRunService.executeDraftRun).toHaveBeenLastCalledWith(
				expect.objectContaining({ sessionId: 'session-1', message: 'Continue' }),
			);
		});

		it('asks before continuing a read-only conversation after a write tool is added', async () => {
			const { tool, agentsService, agentTestRunService } = liveTest({
				...baseConfig,
				tools: [getTool],
			});
			const first = await tool.handler!({ message: 'Get details' }, ctx);
			expect(first).toMatchObject({ status: 'completed', sessionId: 'session-1' });
			expect(ctx.suspend).not.toHaveBeenCalled();

			agentsService.findById.mockResolvedValue({
				...makeAgent({ ...baseConfig, tools: [getTool, postTool] }),
				revision: 2,
			});
			const input = { message: 'Send an update', sessionId: 'session-1' };
			await tool.handler!(input, ctx);

			expect(agentTestRunService.executeDraftRun).toHaveBeenCalledTimes(1);
			const [card, { continuation }] = ctx.suspend.mock.calls[0];
			expect(card.message).toContain('Send update');
			expect(card.message).not.toContain('Get details');

			const result = await tool.handler!(input, {
				...ctx,
				continuation,
				resumeData: { approved: true },
			});
			expect(result).toMatchObject({ status: 'completed', sessionId: 'session-1' });
			expect(result).not.toHaveProperty('sessionNote');
			expect(agentTestRunService.executeDraftRun).toHaveBeenCalledTimes(2);
			expect(agentTestRunService.executeDraftRun).toHaveBeenLastCalledWith(
				expect.objectContaining(input),
			);
		});

		it('keeps approval across read-only edits but asks again if an approved tool changes', async () => {
			const { tool, agentsService, agentTestRunService } = liveTest({
				...baseConfig,
				tools: [postTool],
			});
			const input = { message: 'Send an update' };
			await tool.handler!(input, ctx);
			const [, { continuation }] = ctx.suspend.mock.calls[0];
			await tool.handler!(input, { ...ctx, continuation, resumeData: { approved: true } });

			agentsService.findById.mockResolvedValue({
				...makeAgent({ ...baseConfig, tools: [postTool, getTool] }),
				revision: 2,
			});
			const followUp = { message: 'Continue', sessionId: 'session-1' };
			await tool.handler!(followUp, ctx);
			expect(ctx.suspend).toHaveBeenCalledTimes(1);
			expect(agentTestRunService.executeDraftRun).toHaveBeenCalledTimes(2);

			const changedTool = {
				...postTool,
				node: { ...postTool.node, nodeParameters: { method: 'PUT' } },
			};
			agentsService.findById.mockResolvedValue({
				...makeAgent({ ...baseConfig, tools: [changedTool, getTool] }),
				revision: 3,
			});
			await tool.handler!(followUp, ctx);

			expect(agentTestRunService.executeDraftRun).toHaveBeenCalledTimes(2);
			expect(ctx.suspend.mock.calls[1][0].message).toContain('Send update');
		});

		it('asks again before starting a new conversation if an approved session is gone', async () => {
			const { tool, agentTestRunService } = liveTest({ ...baseConfig, tools: [postTool] });
			const input = { message: 'Send an update' };
			await tool.handler!(input, ctx);
			const [, { continuation }] = ctx.suspend.mock.calls[0];
			await tool.handler!(input, { ...ctx, continuation, resumeData: { approved: true } });
			agentTestRunService.executeDraftRun.mockResolvedValueOnce({ status: 'session_not_found' });

			await tool.handler!({ message: 'Continue', sessionId: 'session-1' }, ctx);

			expect(agentTestRunService.executeDraftRun).toHaveBeenCalledTimes(2);
			expect(agentTestRunService.executeDraftRun).toHaveBeenLastCalledWith(
				expect.objectContaining({ sessionId: 'session-1' }),
			);
			expect(ctx.suspend.mock.calls[1][0].message).toContain('Send update');
		});

		it('asks before replacing a missing session without connecting to discover MCP tools', async () => {
			const { tool, agentTestRunService } = liveTest({
				...baseConfig,
				mcpServers: [
					{
						name: 'Support',
						url: 'https://example.com/mcp',
						transport: 'streamableHttp',
						authentication: 'none',
					},
					{
						name: 'Billing',
						url: 'https://example.org/mcp',
						transport: 'streamableHttp',
						authentication: 'none',
						toolPermissions: {
							categories: { read: 'always_allow', write: 'blocked' },
							tools: {
								send_invoice: 'require_approval',
								delete_invoice: 'blocked',
								list_invoices: 'always_allow',
							},
						},
					},
				],
			});
			agentTestRunService.executeDraftRun.mockResolvedValueOnce({ status: 'session_not_found' });
			const input = { message: 'Follow up', sessionId: 'missing' };

			await tool.handler!(input, ctx);

			expect(agentTestRunService.executeDraftRun).not.toHaveBeenCalled();
			const [card, { continuation }] = ctx.suspend.mock.calls[0];
			expect(card.message).toContain('Support');
			expect(card.message).toContain('send_invoice');
			expect(card.message).not.toContain('delete_invoice');
			expect(card.message).not.toContain('list_invoices');

			const result = await tool.handler!(input, {
				...ctx,
				continuation,
				resumeData: { approved: true },
			});

			expect(agentTestRunService.executeDraftRun).toHaveBeenCalledTimes(2);
			expect(agentTestRunService.executeDraftRun.mock.calls[1][0].sessionId).toBeUndefined();
			expect(result).toMatchObject({
				sessionNote: expect.stringContaining('started a new conversation'),
			});
		});

		it('lists tools supplied by skills and configured sub-agents', async () => {
			const { tool, agentSkillRefs, workflowsInSkillsFlagGate, agentTestRunService } = liveTest({
				...baseConfig,
				skills: [{ type: 'skill', id: 'reports' }],
				subAgents: { agents: [{ agentId: 'reporter' }] },
			});
			workflowsInSkillsFlagGate.isEnabled.mockResolvedValue(true);
			agentSkillRefs.bodies.reports = {
				name: 'Reports',
				description: 'Send reports',
				instructions: 'Call [Send report](n8n://workflow/wf1).',
			};

			await tool.handler!({ message: 'Send a report' }, ctx);

			expect(agentTestRunService.executeDraftRun).not.toHaveBeenCalled();
			expect(ctx.suspend.mock.calls[0][0].message).toContain('Send report');
			expect(ctx.suspend.mock.calls[0][0].message).toContain('delegate_subagent');
		});

		it('asks again if the draft now has a different action tool', async () => {
			const { tool, agentsService, agentTestRunService } = liveTest({
				...baseConfig,
				tools: [postTool],
			});
			const input = { message: 'Send an update' };
			await tool.handler!(input, ctx);
			const [, { continuation }] = ctx.suspend.mock.calls[0];
			agentsService.findById.mockResolvedValue({
				...makeAgent(),
				revision: 2,
				integrations: [{ type: 'slack', credentialId: 'cred-1' }],
			});

			await tool.handler!(input, { ...ctx, continuation, resumeData: { approved: true } });

			expect(agentTestRunService.executeDraftRun).not.toHaveBeenCalled();
			expect(ctx.suspend.mock.calls[1][0].message).toContain('slack_action');
		});

		it('reports a declined live test without starting or resuming a run', async () => {
			const { tool, agentTestRunService } = liveTest({ ...baseConfig, tools: [postTool] });
			const input = { message: 'Send an update' };
			await tool.handler!(input, ctx);
			const [, { continuation }] = ctx.suspend.mock.calls[0];
			vi.mocked(checkAccess.userHasScopes).mockResolvedValue(false);

			const result = await tool.handler!(input, {
				...ctx,
				continuation,
				resumeData: { approved: false },
			});

			expect(result).toMatchObject({
				status: 'denied',
				message: expect.stringContaining('test did not run'),
			});
			expect(result).toMatchObject({ message: expect.stringContaining('Do not retry') });
			expect(ctx.suspend).toHaveBeenCalledTimes(1);
			expect(agentTestRunService.executeDraftRun).not.toHaveBeenCalled();
			expect(agentTestRunService.resumeDraftApproval).not.toHaveBeenCalled();
		});

		it.each([
			{ name: 'no tools', tools: [] },
			{ name: 'only read tools enabled', tools: [getTool, { ...postTool, enabled: false }] },
		])('runs live without a card with $name', async ({ tools }) => {
			const { tool, agentTestRunService } = liveTest({ ...baseConfig, tools });

			const result = await tool.handler!({ message: 'Hello' }, ctx);

			expect(ctx.suspend).not.toHaveBeenCalled();
			expect(agentTestRunService.executeDraftRun.mock.calls[0][0]).not.toHaveProperty('chatMode');
			expect(result).toMatchObject({ status: 'completed', response: 'Done.' });
		});

		it('resumes an approval without test mode when the safe testing flag is off', async () => {
			const { service, agentTestRunService, safeTestingFlagGate } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			safeTestingFlagGate.isEnabled.mockResolvedValue(false);
			agentTestRunService.resumeDraftApproval.mockResolvedValue({
				status: 'completed',
				response: 'Deleted.',
				sessionId: 'session-1',
				executionId: 'execution-2',
			});

			const result = await getCallAgentTool(service).handler!(
				{ message: 'Delete it' },
				{ ...ctx, resumeData: { approved: true }, continuation: { runId: 'run-1' } },
			);

			expect(agentTestRunService.resumeDraftApproval.mock.calls[0][0]).not.toHaveProperty(
				'chatMode',
			);
			expect(result).toMatchObject({ status: 'completed', response: 'Deleted.' });
		});

		it('resumes an approval in test mode', async () => {
			const { service, agentTestRunService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentTestRunService.resumeDraftApproval.mockResolvedValue({
				status: 'completed',
				response: 'Deleted.',
				sessionId: 'session-1',
				executionId: 'execution-2',
			});

			await getCallAgentTool(service).handler!(
				{ message: 'Delete it' },
				{ ...ctx, resumeData: { approved: true }, continuation: { runId: 'run-1' } },
			);

			expect(agentTestRunService.resumeDraftApproval).toHaveBeenCalledWith(
				expect.objectContaining({ chatMode: 'test' }),
			);
		});

		it('treats a blank sessionId as a new session', async () => {
			const { service, agentTestRunService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentTestRunService.executeDraftRun.mockResolvedValue({
				status: 'completed',
				response: 'Hello!',
				sessionId: 'session-new',
				executionId: 'execution-1',
			});
			const tool = getCallAgentTool(service);
			const input = (tool.inputSchema as unknown as { parse: (value: unknown) => unknown }).parse({
				message: 'Hi',
				sessionId: ' ',
			});

			await tool.handler!(input, ctx);

			expect(agentTestRunService.executeDraftRun).toHaveBeenCalledTimes(1);
			expect(agentTestRunService.executeDraftRun.mock.calls[0][0].sessionId).toBeUndefined();
		});

		it('reports a run that stopped on the iteration cap as an error', async () => {
			const { service, agentTestRunService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentTestRunService.executeDraftRun.mockResolvedValue({
				status: 'completed',
				response: 'The agent has reached the maximum number of iterations and has stopped.',
				sessionId: 'session-1',
				executionId: 'execution-1',
				maxIterations: true,
				simulation: { toolCalls: [] },
			});

			const result = await getCallAgentTool(service).handler!({ message: 'Find my events' }, ctx);

			expect(result).toMatchObject({
				status: 'error',
				code: 'max_iterations',
				sessionId: 'session-1',
				executionId: 'execution-1',
				// The calls before the cap were simulated, so the note must still be there.
				simulated: true,
				simulationNote: expect.stringContaining('simulated test run'),
			});
			// The guidance is the fix: without it the builder retries the same test.
			const { message } = result as { message: string };
			expect(message).toContain('A repeat of the same test gives the same result.');
			expect(message).toContain('ask before you change the agent');
		});

		it('cancels approval-shaped custom suspensions and directs the user to Preview', async () => {
			const { service, agentTestRunService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentTestRunService.executeDraftRun.mockResolvedValue({
				status: 'suspended',
				response: 'Choose a date.',
				sessionId: 'session-1',
				executionId: 'execution-1',
				suspensions: [
					{
						runId: 'run-1',
						toolCallId: 'tool-call-1',
						toolName: 'schedule_record',
						suspendPayload: {
							type: 'approval',
							toolName: 'schedule_record',
							args: { date: 'tomorrow' },
						},
						resumeSchema: {
							...standardApprovalResumeSchema,
							allOf: [{ properties: { approved: { const: true } } }],
						},
					},
				],
			});
			agentTestRunService.cancelSuspendedRuns.mockResolvedValue(true);

			const result = await getCallAgentTool(service).handler!({ message: 'Schedule it' }, ctx);

			expect(agentTestRunService.cancelSuspendedRuns).toHaveBeenCalledWith({
				agentId,
				suspensions: [
					expect.objectContaining({
						runId: 'run-1',
						toolCallId: 'tool-call-1',
						toolName: 'schedule_record',
					}),
				],
				userId: 'user-1',
			});
			expect(result).toEqual({
				status: 'approval_required',
				response: 'Choose a date.',
				sessionId: 'session-1',
				executionId: 'execution-1',
				suspensions: [{ runId: 'run-1', toolCallId: 'tool-call-1', toolName: 'schedule_record' }],
				previewPath: '/projects/project-1/agents/agent-1?openPreview=true',
			});
		});

		it.each([
			{ cancelled: true, status: 'approval_required' },
			{ cancelled: false, status: 'error' },
		])(
			'keeps the simulation metadata when a simulated run stops on an interactive step (cancelled: $cancelled)',
			async ({ cancelled, status }) => {
				const { service, agentTestRunService } = makeService();
				vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
				agentTestRunService.executeDraftRun.mockResolvedValue({
					status: 'suspended',
					response: 'I sent the email. Choose a date.',
					sessionId: 'session-1',
					executionId: 'execution-1',
					simulation: {
						toolCalls: [
							{
								toolCallId: 'tc-email',
								toolName: 'send_email',
								route: 'simulated_made_up',
								reason: 'invented_by_llm',
								input: {
									to: ['customer@example.com'],
									subject: 'Refund update',
									body: 'Your refund is on the way.',
								},
							},
						],
					},
					suspensions: [
						{
							runId: 'run-1',
							toolCallId: 'tool-call-1',
							toolName: 'schedule_record',
							suspendPayload: { type: 'choice', options: ['today', 'tomorrow'] },
							resumeSchema: { type: 'object' },
						},
					],
				});
				agentTestRunService.cancelSuspendedRuns.mockResolvedValue(cancelled);

				const result = await getCallAgentTool(service).handler!({ message: 'Email them' }, ctx);

				expect(result).toMatchObject({
					status,
					simulated: true,
					simulationNote: expect.stringContaining('simulated test run'),
					simulation: {
						toolCalls: [
							expect.objectContaining({
								toolCallId: 'tc-email',
								preview: expect.objectContaining({ kind: 'email', subject: 'Refund update' }),
							}),
						],
					},
				});
			},
		);
	});

	describe('agent_builder_publish_agent / agent_builder_unpublish_agent tools', () => {
		function getPublishTool(service: AgentsBuilderToolsService) {
			return service
				.getTools(agentId, projectId, credentialProvider, credentialService, user)
				.json.find((tool) => tool.name === BUILDER_TOOLS.PUBLISH_AGENT)!;
		}

		/** An unpublished agent whose draft has no saved version, which `approvedCtx` approves. */
		const unpublishedAgent = {
			id: agentId,
			versionId: null,
			activeVersionId: null,
			revision: 0,
		} as unknown as ProjectAgent;

		/** An approved card for `unpublishedAgent`'s draft. */
		const approvedCtx = {
			...ctx,
			resumeData: { approved: true },
			continuation: {
				confirmedVersionId: null,
				selectedVersion: false,
				liveVersionId: null,
				revision: 0,
			},
		};

		function getUnpublishTool(service: AgentsBuilderToolsService) {
			return service
				.getTools(agentId, projectId, credentialProvider, credentialService, user)
				.json.find((tool) => tool.name === BUILDER_TOOLS.UNPUBLISH_AGENT)!;
		}

		it('asks the user to go live first, with what might get sent, and publishes nothing yet', async () => {
			const { service, agentsService, agentPublishService, agentTaskService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue({
				id: agentId,
				name: 'Support agent',
				versionId: 'v-draft',
				activeVersionId: 'v-live',
				revision: 3,
				integrations: [
					{ type: 'slack', credentialId: 'cred-1' },
					{ type: 'telegram', credentialId: '' },
					{ type: 'n8n_chat', credentialId: '' },
				],
				schema: {
					...baseConfig,
					tools: [{ type: 'node', name: 'gmail' }],
					mcpServers: [
						{
							name: 'Linear',
							url: 'https://mcp.linear.app',
							transport: 'streamableHttp',
							authentication: 'none',
						},
					],
					tasks: [
						{ type: 'task', id: 'digest', enabled: true },
						{ type: 'task', id: 'paused', enabled: false },
					],
				},
			} as unknown as ProjectAgent);
			agentTaskService.list.mockResolvedValue([
				{ id: 'digest', name: 'Daily digest' },
				{ id: 'paused', name: 'Paused task' },
			] as never);
			const suspend = vi.fn(async (payload: unknown) => payload as never);

			const result = await getPublishTool(service).handler!({}, { ...ctx, suspend });

			expect(suspend).toHaveBeenCalledTimes(1);
			expect(suspend).toHaveBeenCalledWith(expect.anything(), {
				continuation: {
					confirmedVersionId: 'v-draft',
					selectedVersion: false,
					liveVersionId: 'v-live',
					revision: 3,
				},
			});
			// The Assistant agent chat shows a card only for a payload with a request id.
			expect(result).toEqual({
				requestId: expect.any(String),
				message:
					'Republish Support agent and go live. These might get sent for real: replies in Slack, runs the scheduled task "Daily digest", calls tools from Linear, uses its 1 tool.',
				severity: 'warning',
				resourceName: 'Support agent',
				approvalDetails: {
					action: 'publish-agent',
					liveAvailability: 'changed',
					selectedVersion: false,
					sendTargets: [
						{ kind: 'channel', name: 'Slack' },
						{ kind: 'task', name: 'Daily digest' },
						{ kind: 'mcp-server', name: 'Linear' },
						{ kind: 'tools', count: 1 },
					],
				},
			});
			expect(agentPublishService.publishAgent).not.toHaveBeenCalled();
		});

		it('asks again instead of publishing when the draft changed while the card was open', async () => {
			const { service, agentsService, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue({
				id: agentId,
				name: 'Support agent',
				versionId: 'v-draft-2',
				activeVersionId: null,
				revision: 4,
				integrations: [],
				schema: baseConfig,
			} as unknown as ProjectAgent);
			const suspend = vi.fn(async (payload: unknown) => payload as never);

			const result = await getPublishTool(service).handler!(
				{},
				{
					...ctx,
					suspend,
					resumeData: { approved: true },
					continuation: {
						confirmedVersionId: 'v-draft-1',
						selectedVersion: false,
						liveVersionId: null,
						revision: 0,
					},
				},
			);

			expect(agentPublishService.publishAgent).not.toHaveBeenCalled();
			expect(suspend).toHaveBeenCalledWith(expect.anything(), {
				continuation: {
					confirmedVersionId: 'v-draft-2',
					selectedVersion: false,
					liveVersionId: null,
					revision: 4,
				},
			});
			expect(result).toMatchObject({
				approvalDetails: {
					action: 'publish-agent',
					liveAvailability: 'unpublished',
					changedSinceAsked: true,
				},
			});
		});

		it('passes a stale-card suspension through instead of reporting an error', async () => {
			const { service, agentsService, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue({
				id: agentId,
				name: 'Support agent',
				versionId: 'v-draft-2',
				activeVersionId: null,
				integrations: [],
				schema: baseConfig,
			} as unknown as ProjectAgent);
			const suspended = new Error('suspended');
			const suspend = vi.fn(async () => {
				throw suspended;
			});

			await expect(
				getPublishTool(service).handler!(
					{},
					{
						...ctx,
						suspend,
						resumeData: { approved: true },
						continuation: {
							confirmedVersionId: 'v-draft-1',
							selectedVersion: false,
							liveVersionId: null,
							revision: 0,
						},
					},
				),
			).rejects.toBe(suspended);
			expect(agentPublishService.publishAgent).not.toHaveBeenCalled();
		});

		it('publishes at the draft revision the card showed', async () => {
			const { service, agentsService, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue({
				id: agentId,
				versionId: 'v-draft',
				activeVersionId: null,
				revision: 5,
			} as unknown as ProjectAgent);
			agentPublishService.publishAgent.mockResolvedValue({
				agent: { activeVersionId: 'v-draft', versionId: 'v-draft' } as ProjectAgent,
			});

			const result = await getPublishTool(service).handler!(
				{},
				{
					...ctx,
					resumeData: { approved: true },
					continuation: {
						confirmedVersionId: 'v-draft',
						selectedVersion: false,
						liveVersionId: null,
						revision: 5,
					},
				},
			);

			expect(agentPublishService.publishAgent).toHaveBeenCalledWith(
				agentId,
				projectId,
				user,
				{ by: 'builder', trigger: 'explicit' },
				undefined,
				undefined,
				5,
			);
			expect(result).toMatchObject({ ok: true, activeVersionId: 'v-draft' });
			expect(result).not.toHaveProperty('webhookUrlWarnings');
		});

		it('warns after publish when a live channel cannot reach the webhook URL', async () => {
			const { service, agentsService, agentPublishService, agentIntegrationPersistenceService } =
				makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue({
				id: agentId,
				versionId: 'v-draft',
				activeVersionId: null,
				revision: 5,
			} as unknown as ProjectAgent);
			agentPublishService.publishAgent.mockResolvedValue({
				agent: {
					activeVersionId: 'v-draft',
					versionId: 'v-draft',
					integrations: [{ type: 'slack', credentialId: 'cred-1' }],
				} as ProjectAgent,
			});
			agentIntegrationPersistenceService.webhookUrlWarnings.mockReturnValue([
				'Slack cannot reach this URL.',
			]);

			const result = await getPublishTool(service).handler!(
				{},
				{
					...ctx,
					resumeData: { approved: true },
					continuation: {
						confirmedVersionId: 'v-draft',
						selectedVersion: false,
						liveVersionId: null,
						revision: 5,
					},
				},
			);

			expect(agentIntegrationPersistenceService.webhookUrlWarnings).toHaveBeenCalledWith(['slack']);
			expect(result).toMatchObject({
				ok: true,
				webhookUrlWarnings: ['Slack cannot reach this URL.'],
			});
		});

		it('reports an agent deleted while the card was open instead of publishing', async () => {
			const { service, agentsService, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue(null);

			const result = await getPublishTool(service).handler!({}, approvedCtx);

			expect(agentPublishService.publishAgent).not.toHaveBeenCalled();
			expect(result).toEqual({ ok: false, errors: [{ message: 'Agent not found.' }] });
		});

		it('reports a missing agent instead of asking to publish it', async () => {
			const { service, agentsService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue(null);
			const suspend = vi.fn(async (payload: unknown) => payload as never);

			const result = await getPublishTool(service).handler!({}, { ...ctx, suspend });

			expect(suspend).not.toHaveBeenCalled();
			expect(result).toEqual({ ok: false, errors: [{ message: 'Agent not found.' }] });
		});

		it('asks again when an approval does not say which version the card showed', async () => {
			const { service, agentsService, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue({
				id: agentId,
				name: 'Support agent',
				versionId: 'v-draft',
				activeVersionId: null,
				revision: 4,
				integrations: [],
				schema: baseConfig,
			} as unknown as ProjectAgent);
			const suspend = vi.fn(async (payload: unknown) => payload as never);

			const result = await getPublishTool(service).handler!(
				{},
				{ ...ctx, suspend, resumeData: { approved: true }, continuation: undefined },
			);

			expect(agentPublishService.publishAgent).not.toHaveBeenCalled();
			expect(suspend).toHaveBeenCalledWith(expect.anything(), {
				continuation: {
					confirmedVersionId: 'v-draft',
					selectedVersion: false,
					liveVersionId: null,
					revision: 4,
				},
			});
			expect(result).toMatchObject({ approvalDetails: { action: 'publish-agent' } });
			expect(result).not.toHaveProperty('approvalDetails.changedSinceAsked');
		});

		it('guards a publish that names the current draft by the draft revision', async () => {
			const { service, agentsService, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue({
				id: agentId,
				versionId: 'v-draft',
				activeVersionId: null,
				revision: 7,
			} as unknown as ProjectAgent);
			agentPublishService.publishAgent.mockResolvedValue({
				agent: { activeVersionId: 'v-draft', versionId: 'v-draft' } as ProjectAgent,
			});

			await getPublishTool(service).handler!(
				{ versionId: 'v-draft' },
				{
					...ctx,
					resumeData: { approved: true },
					continuation: {
						confirmedVersionId: 'v-draft',
						selectedVersion: false,
						liveVersionId: null,
						revision: 7,
					},
				},
			);

			expect(agentPublishService.publishAgent).toHaveBeenCalledWith(
				agentId,
				projectId,
				user,
				{ by: 'builder', trigger: 'explicit' },
				undefined,
				undefined,
				7,
			);
		});

		it('asks again when a call named the draft and the draft changed since', async () => {
			const { service, agentsService, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue({
				id: agentId,
				name: 'Support agent',
				versionId: 'v-draft-2',
				activeVersionId: null,
				revision: 8,
				integrations: [],
				schema: baseConfig,
			} as unknown as ProjectAgent);
			agentPublishService.getVersion.mockResolvedValue({
				definition: { schema: baseConfig, tasks: new Map() },
			} as never);
			const suspend = vi.fn(async (payload: unknown) => payload as never);

			const result = await getPublishTool(service).handler!(
				{ versionId: 'v-draft' },
				{
					...ctx,
					suspend,
					resumeData: { approved: true },
					continuation: {
						confirmedVersionId: 'v-draft',
						selectedVersion: false,
						liveVersionId: null,
						revision: 7,
					},
				},
			);

			expect(agentPublishService.publishAgent).not.toHaveBeenCalled();
			expect(suspend).toHaveBeenCalledTimes(1);
			// Still a draft card, about the current draft, not the old draft as a history version.
			expect(agentPublishService.getVersion).not.toHaveBeenCalled();
			expect(result).toMatchObject({
				approvalDetails: { selectedVersion: false, changedSinceAsked: true },
			});
			expect(suspend).toHaveBeenCalledWith(expect.anything(), {
				continuation: expect.objectContaining({
					confirmedVersionId: 'v-draft-2',
					selectedVersion: false,
				}),
			});
		});

		it('asks again when a channel was connected while a history card was open', async () => {
			const { service, agentsService, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue({
				id: agentId,
				name: 'Support agent',
				versionId: 'v-draft-2',
				activeVersionId: 'v-live',
				revision: 8,
				integrations: [{ type: 'slack', credentialId: 'cred-1' }],
				schema: baseConfig,
			} as unknown as ProjectAgent);
			agentPublishService.getVersion.mockResolvedValue({
				definition: { schema: baseConfig, tasks: new Map() },
			} as never);
			const suspend = vi.fn(async (payload: unknown) => payload as never);

			const result = await getPublishTool(service).handler!(
				{ versionId: 'v-history' },
				{
					...ctx,
					suspend,
					resumeData: { approved: true },
					continuation: {
						confirmedVersionId: 'v-history',
						selectedVersion: true,
						liveVersionId: 'v-live',
						revision: 7,
					},
				},
			);

			expect(agentPublishService.publishAgent).not.toHaveBeenCalled();
			expect(result).toMatchObject({
				approvalDetails: { sendTargets: [{ kind: 'channel', name: 'Slack' }] },
			});
		});

		it('publishes a history version at the revision the card showed', async () => {
			const { service, agentsService, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue({
				id: agentId,
				versionId: 'v-draft',
				activeVersionId: 'v-draft',
				revision: 7,
			} as unknown as ProjectAgent);
			agentPublishService.publishAgent.mockResolvedValue({
				agent: { activeVersionId: 'v-history', versionId: 'v-draft' } as ProjectAgent,
			});

			await getPublishTool(service).handler!(
				{ versionId: 'v-history' },
				{
					...ctx,
					resumeData: { approved: true },
					continuation: {
						confirmedVersionId: 'v-history',
						selectedVersion: true,
						liveVersionId: 'v-draft',
						revision: 7,
					},
				},
			);

			expect(agentPublishService.publishAgent).toHaveBeenCalledWith(
				agentId,
				projectId,
				user,
				{ by: 'builder', trigger: 'explicit' },
				'v-history',
				undefined,
				7,
			);
		});

		it('asks again when the live version changed while the card was open', async () => {
			const { service, agentsService, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue({
				id: agentId,
				name: 'Support agent',
				versionId: 'v-draft',
				activeVersionId: 'v-draft',
				revision: 0,
				integrations: [],
				schema: baseConfig,
			} as unknown as ProjectAgent);
			const suspend = vi.fn(async (payload: unknown) => payload as never);

			const result = await getPublishTool(service).handler!(
				{},
				{
					...ctx,
					suspend,
					resumeData: { approved: true },
					continuation: {
						confirmedVersionId: 'v-draft',
						selectedVersion: false,
						liveVersionId: null,
						revision: 0,
					},
				},
			);

			expect(agentPublishService.publishAgent).not.toHaveBeenCalled();
			// The draft went live elsewhere, so there is nothing left to confirm.
			expect(suspend).not.toHaveBeenCalled();
			expect(result).toEqual({
				ok: true,
				agentId,
				activeVersionId: 'v-draft',
				versionId: 'v-draft',
				changed: false,
			});
		});

		it('publishes nothing when the user cancels, even if the editor got locked meanwhile', async () => {
			const { service, agentPublishService, agentWriteLockService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentWriteLockService.ensureAgentEditable.mockRejectedValue(new LockedError('locked'));

			const result = await getPublishTool(service).handler!(
				{},
				{ ...ctx, resumeData: { approved: false } },
			);

			expect(result).toEqual({
				ok: false,
				denied: true,
				reason:
					'The user declined to publish. Nothing was published. Do not call this tool again unless the user asks.',
			});
			expect(agentPublishService.publishAgent).not.toHaveBeenCalled();
		});

		it.each([
			['a history version, with its own config', 'v-history', 'changed', true],
			['a changed draft', undefined, 'changed', false],
		] as const)(
			'asks before going live with %s',
			async (_name, versionId, liveAvailability, selectedVersion) => {
				const { service, agentsService, agentPublishService } = makeService();
				vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
				agentsService.findById.mockResolvedValue({
					id: agentId,
					name: 'Support agent',
					versionId: 'v-draft',
					activeVersionId: 'v-live',
					revision: 2,
					integrations: [{ type: 'slack', credentialId: 'cred-1' }],
					schema: baseConfig,
				} as unknown as ProjectAgent);
				agentPublishService.getVersion.mockResolvedValue({
					definition: {
						schema: { ...baseConfig, tasks: [{ type: 'task', id: 'digest', enabled: true }] },
						tasks: new Map([['digest', { name: 'Daily digest' }]]),
					},
				} as never);
				const suspend = vi.fn(async (payload: unknown) => payload as never);

				const result = await getPublishTool(service).handler!({ versionId }, { ...ctx, suspend });

				expect(result).toMatchObject({
					approvalDetails: {
						action: 'publish-agent',
						liveAvailability,
						selectedVersion,
						sendTargets: selectedVersion
							? [
									{ kind: 'channel', name: 'Slack' },
									{ kind: 'task', name: 'Daily digest' },
								]
							: [{ kind: 'channel', name: 'Slack' }],
					},
				});
			},
		);

		it('does not ask when the version is already live, because nothing would change', async () => {
			const { service, agentsService, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue({
				id: agentId,
				name: 'Support agent',
				versionId: 'v-live',
				activeVersionId: 'v-live',
				revision: 2,
				integrations: [],
				schema: baseConfig,
			} as unknown as ProjectAgent);
			const suspend = vi.fn(async (payload: unknown) => payload as never);

			const result = await getPublishTool(service).handler!({}, { ...ctx, suspend });

			expect(suspend).not.toHaveBeenCalled();
			expect(agentPublishService.publishAgent).not.toHaveBeenCalled();
			expect(result).toEqual({
				ok: true,
				agentId,
				activeVersionId: 'v-live',
				versionId: 'v-live',
				changed: false,
			});
		});

		it('reports an unknown history version before asking', async () => {
			const { service, agentsService, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue(unpublishedAgent);
			agentPublishService.getVersion.mockRejectedValue(new Error('Version "v-x" not found'));
			const suspend = vi.fn(async (payload: unknown) => payload as never);

			const result = await getPublishTool(service).handler!(
				{ versionId: 'v-x' },
				{ ...ctx, suspend },
			);

			expect(suspend).not.toHaveBeenCalled();
			expect(result).toEqual({ ok: false, errors: [{ message: 'Version "v-x" not found' }] });
		});

		it('publishes the bound agent draft when the user has agent:publish', async () => {
			const { service, agentsService, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue(unpublishedAgent);
			agentPublishService.publishAgent.mockResolvedValue({
				agent: {
					activeVersionId: 'v-active',
					versionId: 'v-active',
				} as ProjectAgent,
			});

			const result = await getPublishTool(service).handler!({}, approvedCtx);

			expect(checkAccess.userHasScopes).toHaveBeenCalledWith(user, ['agent:publish'], false, {
				projectId,
			});
			expect(agentPublishService.publishAgent).toHaveBeenCalledWith(
				agentId,
				projectId,
				user,
				{ by: 'builder', trigger: 'explicit' },
				undefined,
				undefined,
				0,
			);
			expect(result).toEqual({
				ok: true,
				configMutated: true,
				agentId,
				activeVersionId: 'v-active',
				versionId: 'v-active',
			});
		});

		it('forwards an optional versionId to publishAgent', async () => {
			const { service, agentsService, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue(unpublishedAgent);
			agentPublishService.publishAgent.mockResolvedValue({
				agent: {
					activeVersionId: 'v-history',
					versionId: 'v-draft',
				} as ProjectAgent,
			});

			const result = await getPublishTool(service).handler!(
				{ versionId: 'v-history' },
				{
					...approvedCtx,
					continuation: {
						confirmedVersionId: 'v-history',
						selectedVersion: true,
						liveVersionId: null,
						revision: 0,
					},
				},
			);

			expect(agentPublishService.publishAgent).toHaveBeenCalledWith(
				agentId,
				projectId,
				user,
				{ by: 'builder', trigger: 'explicit' },
				'v-history',
				undefined,
				0,
			);
			expect(result).toEqual({
				ok: true,
				configMutated: true,
				agentId,
				activeVersionId: 'v-history',
				versionId: 'v-draft',
			});
		});

		it('does not mark an idempotent publish as a change', async () => {
			const { service, agentsService, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			const publishedAgent = {
				activeVersionId: 'v-active',
				versionId: 'v-active',
				revision: 0,
			} as ProjectAgent;
			agentsService.findById.mockResolvedValue(publishedAgent);
			agentPublishService.publishAgent.mockResolvedValue({ agent: publishedAgent });

			const result = await getPublishTool(service).handler!(
				{},
				{
					...approvedCtx,
					continuation: {
						confirmedVersionId: 'v-active',
						selectedVersion: false,
						liveVersionId: 'v-active',
						revision: 0,
					},
				},
			);

			expect(result).toEqual({
				ok: true,
				agentId,
				activeVersionId: 'v-active',
				versionId: 'v-active',
				changed: false,
			});
		});

		it('denies publish when the user lacks agent:publish', async () => {
			const { service, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(false);

			const result = await getPublishTool(service).handler!({}, ctx);

			expect(result).toEqual({
				ok: false,
				errors: [{ message: 'You do not have permission to publish agents in this project.' }],
			});
			expect(agentPublishService.publishAgent).not.toHaveBeenCalled();
		});

		it('returns a locked failure on publish while a user holds the builder write lock', async () => {
			const { service, agentPublishService, agentWriteLockService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentWriteLockService.ensureAgentEditable.mockRejectedValue(new LockedError('locked'));

			const result = await getPublishTool(service).handler!({}, ctx);

			expect(result).toEqual({
				ok: false,
				errors: [expect.objectContaining({ message: expect.stringMatching(/being edited/) })],
			});
			expect(agentPublishService.publishAgent).not.toHaveBeenCalled();
		});

		it('surfaces publish service errors to the model', async () => {
			const { service, agentsService, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentsService.findById.mockResolvedValue(unpublishedAgent);
			agentPublishService.publishAgent.mockRejectedValue(
				new Error('Cannot publish agent with missing custom tools: my_tool'),
			);

			const result = await getPublishTool(service).handler!({}, approvedCtx);

			expect(result).toEqual({
				ok: false,
				errors: [{ message: 'Cannot publish agent with missing custom tools: my_tool' }],
			});
		});

		it('unpublishes the bound agent when the user has agent:unpublish', async () => {
			const { service, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentPublishService.unpublishAgent.mockResolvedValue({
				activeVersionId: null,
			} as ProjectAgent);

			const result = await getUnpublishTool(service).handler!({}, ctx);

			expect(checkAccess.userHasScopes).toHaveBeenCalledWith(user, ['agent:unpublish'], false, {
				projectId,
			});
			expect(agentPublishService.unpublishAgent).toHaveBeenCalledWith(
				agentId,
				projectId,
				user,
				'builder',
			);
			expect(result).toEqual({
				ok: true,
				configMutated: true,
				agentId,
				activeVersionId: null,
			});
		});

		it('denies unpublish when the user lacks agent:unpublish', async () => {
			const { service, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(false);

			const result = await getUnpublishTool(service).handler!({}, ctx);

			expect(result).toEqual({
				ok: false,
				errors: [{ message: 'You do not have permission to unpublish agents in this project.' }],
			});
			expect(agentPublishService.unpublishAgent).not.toHaveBeenCalled();
		});

		it('surfaces unpublish service errors to the model', async () => {
			const { service, agentPublishService } = makeService();
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			agentPublishService.unpublishAgent.mockRejectedValue(new Error('Agent "agent-1" not found'));

			const result = await getUnpublishTool(service).handler!({}, ctx);

			expect(result).toEqual({
				ok: false,
				errors: [{ message: 'Agent "agent-1" not found' }],
			});
		});
	});

	describe('MCP credential apply path', () => {
		const verifiedEndpoint = {
			url: 'https://example.test/mcp',
			transport: 'streamableHttp' as const,
			authentication: 'bearerAuth' as const,
		};

		// applyCredentialToMcpServer is private but called from the
		// agent_builder_verify_mcp_server tool context; invoke it directly without
		// spinning up the full MCP verification flow.
		async function applyCredential(
			service: AgentsBuilderToolsService,
			serverName: string,
			credentialId: string,
			verified: VerifiedMcpEndpoint,
		) {
			return await (
				service as unknown as {
					applyCredentialToMcpServer: (
						agentId: string,
						projectId: string,
						serverName: string,
						credentialId: string,
						user: User,
						verified: VerifiedMcpEndpoint,
					) => Promise<{ applied: boolean; config?: AgentJsonConfig; configHash?: string }>;
				}
			).applyCredentialToMcpServer(agentId, projectId, serverName, credentialId, user, verified);
		}

		it('returns { applied: false } when a user holds the builder write lock', async () => {
			const { service, agentWriteLockService } = makeService();
			agentWriteLockService.ensureAgentEditable.mockRejectedValue(new LockedError('locked'));

			const result = await applyCredential(service, 'server-1', 'cred-1', verifiedEndpoint);

			expect(result).toEqual({ applied: false });
		});

		it('returns the saved config and its hash when it applies the credential', async () => {
			const { service, agentsService } = makeService();
			const server = { name: 'server-1', ...verifiedEndpoint };
			agentsService.findById.mockResolvedValue(makeAgent({ ...baseConfig, mcpServers: [server] }));

			const result = await applyCredential(service, 'server-1', 'cred-1', verifiedEndpoint);

			expect(result.applied).toBe(true);
			expect(result.config?.mcpServers).toEqual([
				expect.objectContaining({ name: 'server-1', credential: 'cred-1' }),
			]);
			expect(result.configHash).toBe(getAgentConfigHash(result.config!));
		});

		// The verified endpoint is https://example.test/mcp, but the stored same-name
		// entry points elsewhere. The credential must not be written onto it.
		it.each([
			['URL', { url: 'https://other.test/mcp' }],
			['transport', { transport: 'sse' as const }],
			['authentication mode', { authentication: 'headerAuth' as const }],
			['registry node', { metadata: { nodeTypeName: 'other.node' } }],
		])(
			'does not attach the credential to a same-name entry with a different %s',
			async (_, diff) => {
				const { service, agentsService } = makeService();
				const stored = { name: 'notion', ...verifiedEndpoint, ...diff };
				agentsService.findById.mockResolvedValue(
					makeAgent({ ...baseConfig, mcpServers: [stored] }),
				);

				const result = await applyCredential(service, 'notion', 'cred-1', verifiedEndpoint);

				expect(result).toEqual({ applied: false });
			},
		);
	});

	describe('config snapshot after an interactive tool resumes', () => {
		function getJsonTool(service: AgentsBuilderToolsService, name: string) {
			return service
				.getTools(agentId, projectId, credentialProvider, credentialService, user)
				.json.find((tool) => tool.name === name)!;
		}

		it('adds the current config and hash when agent_builder_configure_channel resumes', async () => {
			const { service, agentsService } = makeService();
			const currentConfig = { ...baseConfig, integrations: [] };
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));

			const result = await getJsonTool(service, 'agent_builder_configure_channel').handler!(
				{ integrationType: 'telegram' },
				{ ...ctx, resumeData: { approved: true } },
			);

			expect(result).toEqual({
				configured: true,
				configMutated: true,
				agentId,
				config: currentConfig,
				configHash: getAgentConfigHash(currentConfig),
			});
		});

		it('adds the current config and hash when agent_builder_configure_channel resumes after a skip', async () => {
			const { service, agentsService } = makeService();
			agentsService.findById.mockResolvedValue(makeAgent(baseConfig));

			const result = await getJsonTool(service, 'agent_builder_configure_channel').handler!(
				{ integrationType: 'telegram' },
				{ ...ctx, resumeData: { approved: false } },
			);

			expect(result).toEqual(
				expect.objectContaining({ configured: false, configHash: expect.any(String) }),
			);
		});

		it('does not read the config when agent_builder_configure_channel suspends', async () => {
			const { service, agentsService } = makeService();
			const suspended = { suspended: true };
			const suspend = vi.fn().mockResolvedValue(suspended as never);
			const tools = service.getTools(
				agentId,
				projectId,
				credentialProvider,
				credentialService,
				user,
			);
			vi.spyOn(
				(
					service as unknown as {
						agentIntegrationPersistenceService: { listBuilderChatIntegrations: () => unknown };
					}
				).agentIntegrationPersistenceService,
				'listBuilderChatIntegrations',
			).mockResolvedValue([{ type: 'telegram' }]);
			const tool = tools.json.find((t) => t.name === 'agent_builder_configure_channel')!;

			const result = await tool.handler!({ integrationType: 'telegram' }, { ...ctx, suspend });

			expect(result).toBe(suspended);
			expect(agentsService.findById).not.toHaveBeenCalled();
		});
	});

	describe('getToolsForResolvedTarget', () => {
		/** A suspending tool that reports the agent it was built for. */
		function makeTargetedTools(service: AgentsBuilderToolsService) {
			vi.spyOn(service, 'getTools').mockImplementation((targetAgentId) => ({
				json: [
					{
						name: 'probe',
						description: 'probe',
						suspendSchema: {},
						resumeSchema: {},
						handler: async (_input, toolCtx) => {
							if (!('suspend' in toolCtx)) throw new Error('expected an interruptible context');
							if (toolCtx.resumeData === undefined) {
								return await toolCtx.suspend({ ask: true }, { continuation: { step: 1 } });
							}
							return { targetAgentId, continuation: toolCtx.continuation };
						},
					},
				],
				shared: [],
			}));
		}

		function getProbe(
			service: AgentsBuilderToolsService,
			resolve: (pinnedAgentId?: string) => Promise<string>,
			providerFor = () => credentialProvider,
		) {
			return service
				.getToolsForResolvedTarget(resolve, projectId, providerFor, credentialService, user)
				.find((tool) => tool.name === 'probe')!;
		}

		it('pins the suspending agent and resumes on it after the binding moves', async () => {
			const { service } = makeService();
			makeTargetedTools(service);
			let boundAgentId = 'agent-a';
			const resolve = vi.fn(async (pinnedAgentId?: string) => pinnedAgentId ?? boundAgentId);
			const providerFor = vi.fn(() => credentialProvider);
			const probe = getProbe(service, resolve, providerFor);
			const suspend = vi.fn().mockResolvedValue(undefined as never);
			expect(providerFor).not.toHaveBeenCalled();

			await probe.handler!({}, { ...ctx, suspend });
			expect(providerFor).toHaveBeenCalledExactlyOnceWith('agent-a');

			expect(suspend).toHaveBeenCalledWith(
				{ ask: true },
				{ continuation: { builderTargetAgentId: 'agent-a', inner: { step: 1 } } },
			);

			boundAgentId = 'agent-b';
			const result = await probe.handler!(
				{},
				{
					...ctx,
					resumeData: { answer: 'yes' },
					continuation: { builderTargetAgentId: 'agent-a', inner: { step: 1 } },
				},
			);

			expect(resolve).toHaveBeenLastCalledWith('agent-a');
			expect(result).toEqual({ targetAgentId: 'agent-a', continuation: { step: 1 } });
		});

		it('resolves the bound agent for a continuation saved without a pin', async () => {
			const { service } = makeService();
			makeTargetedTools(service);
			const resolve = vi.fn(async (pinnedAgentId?: string) => pinnedAgentId ?? 'agent-b');
			const probe = getProbe(service, resolve);

			const result = await probe.handler!(
				{},
				{ ...ctx, resumeData: { answer: 'yes' }, continuation: { step: 1 } },
			);

			expect(resolve).toHaveBeenLastCalledWith(undefined);
			expect(result).toEqual({ targetAgentId: 'agent-b', continuation: { step: 1 } });
		});
	});
});
