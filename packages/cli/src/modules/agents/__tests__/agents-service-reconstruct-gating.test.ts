import {
	DELEGATE_SUB_AGENT_TOOL_NAME,
	DEFAULT_SUB_AGENT_MAX_CHILDREN,
	getInlineDelegateSubAgentToolOptions,
	WRITE_TODOS_TOOL_NAME,
	Workspace,
} from '@n8n/agents';
import type * as agents from '@n8n/agents';
import type { CredentialProvider, BuiltTool } from '@n8n/agents';
import {
	N8N_CHAT_ACTION_TOOL_NAME,
	N8N_CHAT_CONTEXT_TOOL_NAME,
	N8N_CHAT_INTEGRATION_TYPE,
	SUB_AGENT_MAX_CHILDREN_DEFAULT,
	type AgentJsonConfig,
} from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { CustomFetch, HttpTransport, OutboundHttp } from '@n8n/backend-network';
import { AgentsConfig } from '@n8n/config';
import type { PersonRepository, WorkflowRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { mock } from 'vitest-mock-extended';

import type * as ProxyTransport from '@/utils/ai-proxy-fetch';
import type { WorkflowsInSkillsFlagGate } from '@/modules/skills';
import type { ActiveExecutions } from '@/active-executions';
import type { CredentialsFinderService } from '@n8n/backend-services';
import type { EphemeralNodeExecutor } from '@/node-execution';
import type { OauthService } from '@/oauth/oauth.service';
import type { AiService } from '@/services/ai.service';
import type { CredentialsService } from '@/credentials/credentials.service';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import type { KnowledgeAvailabilityService } from '@/modules/knowledge/knowledge-availability.service';
import { makeKnowledgeAvailabilityService } from '@/modules/knowledge/__tests__/test-utils/knowledge-availability.service';

import type { AgentChatAttachmentService } from '../agent-chat-attachment.service';
import type { KnowledgeStorageUsageService } from '@/modules/knowledge/files/knowledge-storage-usage.service';
import type { KnowledgeRetrievalService } from '@/modules/knowledge/retrieval/knowledge-retrieval.service';
import { AgentGoalBasedFlagGate } from '../agent-goal-based-flag-gate';
import { AgentPlanService } from '../agent-plan.service';
import { AgentWakeService } from '../background/agent-wake.service';
import { AgentBackgroundJobService } from '../background/agent-background-job.service';
import { AgentWakeupTimerService } from '../scheduling/agent-wakeup-timer.service';
import { createEvalWakeupTimerStore } from '../evaluation/eval-wakeup-timer.service';
import { SubAgentBackgroundRunner } from '../background/sub-agent-background-runner';
import { AgentRuntimeReconstructionService } from '../agent-runtime-reconstruction.service';
import type { AgentKnowledgeUsageTracker } from '../agent-knowledge-usage-tracker';
import {
	encodeAgentSandboxHostMetadata,
	hashAgentSandboxPrincipal,
} from '../agent-sandbox-principal';
import type {
	AgentSandboxRuntime,
	AgentSandboxRuntimeService,
} from '../agent-sandbox-runtime.service';
import type { AgentWorkspaceService } from '../agent-workspace.service';
import type { ProjectAgent } from '../entities/agent.entity';
import { ChatIntegrationRegistry } from '../integrations/agent-chat-integration';
import { ChatIntegrationActionExecutor } from '../integrations/integration-action-executor';
import { ChatIntegrationContextQueryExecutor } from '../integrations/integration-context-query-executor';
import { IntegrationMessageContextService } from '../integrations/integration-message-context.service';
import type { N8NCheckpointStorage } from '../integrations/n8n-checkpoint-storage';
import type { N8nMemory } from '../integrations/n8n-memory';
import { N8nChatIntegration } from '../integrations/platforms/n8n-chat/n8n-chat-integration';
import type * as FromJsonConfig from '../json-config/from-json-config';
import type { ToolExecutor } from '../json-config/from-json-config';
import type { AgentRepository } from '../repositories/agent.repository';
import type { AgentSecureRuntime } from '../runtime/agent-secure-runtime';
import { SubAgentRunner } from '../sub-agents/sub-agent-runner';
import { storedRunSource } from './test-utils/stored-agent-config';
import type { AgentSandboxFilesService } from '../agent-sandbox-files.service';

const { getCachedCatalog } = vi.hoisted(() => ({ getCachedCatalog: vi.fn() }));
vi.mock('@n8n/agents/catalog', () => ({ getCachedCatalog }));

// A module mock, so the MCP transport can be replaced without changing an ESM namespace.
const { createAiMcpFetchMock } = vi.hoisted(() => ({ createAiMcpFetchMock: vi.fn() }));
vi.mock('@/utils/ai-proxy-fetch', async () => {
	const actual = await vi.importActual<typeof ProxyTransport>('@/utils/ai-proxy-fetch');
	createAiMcpFetchMock.mockImplementation(actual.createAiMcpFetch);
	return { ...actual, createAiMcpFetch: createAiMcpFetchMock };
});

// Mock buildFromJson so reconstruction doesn't try to actually build an agent.
const builtAgent = mock<agents.Agent>();
builtAgent.hasCheckpointStorage.mockReturnValue(true); // skip checkpoint injection branch

const buildFromJsonMock = vi.fn().mockImplementation(async () => builtAgent);
vi.mock('../json-config/from-json-config', async () => {
	const actual = await vi.importActual<typeof FromJsonConfig>('../json-config/from-json-config');
	return {
		...actual,
		buildFromJson: (...args: unknown[]) => buildFromJsonMock(...args),
	};
});

const buildMcpClientForServerMock = vi
	.fn()
	.mockImplementation(async () => mock<agents.McpClient>());
vi.mock('../json-config/mcp-client-factory', () => ({
	buildMcpClientForServer: (...args: unknown[]) => buildMcpClientForServerMock(...args),
}));

beforeEach(() => {
	Container.set(SubAgentRunner, mock<SubAgentRunner>());
});

function getInjectedToolNames(): string[] {
	const names: string[] = [];
	for (const call of builtAgent.tool.mock.calls) {
		for (const item of Array.isArray(call[0]) ? call[0] : [call[0]]) {
			const tool = item as { name?: string };
			if (tool.name) names.push(tool.name);
		}
	}
	return names;
}

function makeReconstructionService(
	overrides: {
		logger?: Logger;
		agentRepository?: AgentRepository;
		agentSandboxRuntimeService?: AgentSandboxRuntimeService;
		n8nCheckpointStorage?: N8NCheckpointStorage;
		agentWorkspaceService?: AgentWorkspaceService;
		knowledgeRetriever?: KnowledgeRetrievalService;
		knowledgeAvailabilityService?: KnowledgeAvailabilityService;
		knowledgeStorageUsage?: KnowledgeStorageUsageService;
		knowledgeUsageTracker?: AgentKnowledgeUsageTracker;
		agentSandboxFilesService?: AgentSandboxFilesService;
	} = {},
): AgentRuntimeReconstructionService {
	const secureRuntime = mock<AgentSecureRuntime>();
	secureRuntime.createToolExecutor.mockReturnValue(mock<ToolExecutor>());
	const transport = mock<HttpTransport>();
	transport.asCustomFetch.mockReturnValue(vi.fn() as unknown as CustomFetch);
	const outboundHttp = mock<OutboundHttp>();
	outboundHttp.transport.mockReturnValue(transport);
	const defaultAgentWorkspaceService = mock<AgentWorkspaceService>();
	defaultAgentWorkspaceService.getAgentWorkspace.mockResolvedValue({
		workspace: new Workspace({}),
		handle: mock<AgentSandboxRuntime>(),
	});
	const agentWorkspaceService = overrides.agentWorkspaceService ?? defaultAgentWorkspaceService;
	return new AgentRuntimeReconstructionService(
		overrides.logger ?? mock<Logger>(),
		overrides.agentRepository ?? mock<AgentRepository>(),
		mock<ActiveExecutions>(),
		mock<WorkflowRepository>(),
		overrides.n8nCheckpointStorage ?? mock<N8NCheckpointStorage>(),
		secureRuntime,
		mock<EphemeralNodeExecutor>(),
		mock<N8nMemory>(),
		mock<OauthService>(),
		mock(),
		overrides.agentSandboxRuntimeService ?? mock<AgentSandboxRuntimeService>(),
		mock<AiService>(),
		outboundHttp,
		agentWorkspaceService,
		overrides.knowledgeRetriever ?? mock<KnowledgeRetrievalService>(),
		mock<CredentialsFinderService>(),
		mock<WorkflowFinderService>(),
		mock<AgentChatAttachmentService>(),
		mock<CredentialsService>(),
		overrides.knowledgeUsageTracker ?? mock<AgentKnowledgeUsageTracker>(),
		overrides.knowledgeAvailabilityService ?? makeKnowledgeAvailabilityService(),
		overrides.agentSandboxFilesService ?? mock<AgentSandboxFilesService>(),
		mock<WorkflowsInSkillsFlagGate>(),
		overrides.knowledgeStorageUsage ?? mock<KnowledgeStorageUsageService>(),
	);
}

function getInjectedDeferredToolNames(): string[] {
	return builtAgent.deferredTool.mock.calls.flatMap(([tools]) =>
		(Array.isArray(tools) ? tools : [tools]).map((tool) => {
			if (tool && typeof tool === 'object' && 'build' in tool && typeof tool.build === 'function') {
				return (tool.build() as { name: string }).name;
			}
			return (tool as { name: string }).name;
		}),
	);
}

function makeAgentEntity(
	schemaConfig?: AgentJsonConfig['config'],
	overrides?: Partial<AgentJsonConfig>,
): ProjectAgent {
	const schema: AgentJsonConfig = {
		name: 'Test',
		model: 'anthropic/claude-sonnet-5-5',
		instructions: 'Be helpful',
		...(schemaConfig !== undefined ? { config: schemaConfig } : {}),
		...(overrides ?? {}),
	};
	return {
		id: 'agent-1',
		projectId: 'project-1',
		schema,
		tools: {},
	} as unknown as ProjectAgent;
}

describe('AgentRuntimeReconstructionService.reconstructFromAgentEntity — MCP wiring', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		builtAgent.hasCheckpointStorage.mockReturnValue(true);
		buildFromJsonMock.mockImplementation(async (_config, _descriptors, options) => {
			const cfg = _config as AgentJsonConfig;
			if (options?.buildMcpClient && cfg.mcpServers) {
				for (const server of cfg.mcpServers) {
					await options.buildMcpClient(server);
				}
			}
			return builtAgent;
		});
	});

	function setup() {
		const credentialProvider = mock<CredentialProvider>();
		const service = makeReconstructionService();
		return { service, credentialProvider };
	}

	it('does not call the MCP factory when no mcpServers are configured', async () => {
		const { service, credentialProvider } = setup();
		const entity = makeAgentEntity();

		await service.reconstructFromAgentEntity(
			storedRunSource(entity),
			credentialProvider,
			'production',
		);

		expect(buildMcpClientForServerMock).not.toHaveBeenCalled();
	});

	it('builds one MCP client per configured server', async () => {
		const { service, credentialProvider } = setup();
		const entity = makeAgentEntity(undefined, {
			mcpServers: [
				{
					name: 'github',
					url: 'https://api.example.test/mcp',
					transport: 'streamableHttp',
					authentication: 'none',
				},
				{
					name: 'fs',
					url: 'https://fs.example.test/mcp',
					transport: 'sse',
					authentication: 'none',
				},
			],
		});

		await service.reconstructFromAgentEntity(
			storedRunSource(entity),
			credentialProvider,
			'production',
		);

		expect(buildMcpClientForServerMock).toHaveBeenCalledTimes(2);
		expect(buildMcpClientForServerMock.mock.calls[0][0]).toMatchObject({ name: 'github' });
		expect(buildMcpClientForServerMock.mock.calls[1][0]).toMatchObject({ name: 'fs' });
	});

	it.each([
		['inline', true],
		['top-level', false],
		['sub-agent', false],
	] as const)(
		'marks MCP tool permissions as non-interrupting only for %s runtimes: %s',
		async (runtimeProfile, nonInterrupting) => {
			const { service, credentialProvider } = setup();

			await service.reconstructFromResolvedSource({
				config: {
					name: 'Agent',
					model: 'anthropic/claude-sonnet-5-5',
					instructions: 'Help',
					mcpServers: [
						{
							name: 'github',
							url: 'https://api.example.test/mcp',
							transport: 'streamableHttp',
							authentication: 'none',
						},
					],
				},
				memoryOwnerAgentId: 'agent-1',
				projectId: 'project-1',
				credentialProvider,
				toolDescriptors: {},
				toolCodeByName: {},
				skills: {},
				runtimeProfile,
				runType: 'production',
			});

			const deps = buildMcpClientForServerMock.mock.calls[0][1] as { nonInterrupting?: boolean };
			expect(deps.nonInterrupting).toBe(nonInterrupting);
		},
	);

	it.each([
		['the default fetch without instrumentation', 'none'],
		['the default fetch for instrumentation without an MCP override', 'no-override'],
		['the override of the instrumentation', 'override'],
	] as const)('selects %s as the MCP fetch during reconstruction', async (_label, mode) => {
		const { service, credentialProvider } = setup();
		const liveFetch = vi.fn();
		const evalFetch = vi.fn();
		const mcpFetch = vi.fn(() => evalFetch);
		const instrumentation = {
			none: undefined,
			// An evaluation run that only observes MCP tool calls keeps the default fetch.
			'no-override': { onMcpToolCallSettled: vi.fn() },
			override: { mcpFetch },
		};
		const realFactory = createAiMcpFetchMock.getMockImplementation();
		createAiMcpFetchMock.mockReturnValue(liveFetch);
		try {
			const entity = makeAgentEntity(undefined, {
				mcpServers: [
					{
						name: 'fixture',
						url: 'https://fixture.invalid/mcp',
						transport: 'streamableHttp',
						authentication: 'none',
					},
				],
			});
			await service.reconstructFromAgentEntity(
				storedRunSource(entity),
				credentialProvider,
				'production',
				undefined,
				undefined,
				instrumentation[mode],
			);
			// The default transport stays the proxy fetch. An override replaces it as the simulated
			// fetch, which answers every request, so no credential is read for that server.
			expect(buildMcpClientForServerMock).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'fixture' }),
				expect.objectContaining({
					proxyFetch: liveFetch,
					simulatedFetch: mode === 'override' ? evalFetch : undefined,
				}),
			);
			if (mode === 'override') expect(mcpFetch).toHaveBeenCalledWith('fixture');
			else expect(mcpFetch).not.toHaveBeenCalled();
			// Auth-pending servers are attached only when the override keeps them off the network.
			expect(buildFromJsonMock.mock.lastCall?.at(-1)).toMatchObject({
				attachAuthPendingMcpServers: mode === 'override',
			});
		} finally {
			createAiMcpFetchMock.mockImplementation(realFactory!);
		}
	});

	it.each([
		['hands the tool call interceptor of the instrumentation to the agent', true],
		['installs no interceptor without one', false],
	])('%s', async (_label, withInterceptor) => {
		const { service, credentialProvider } = setup();
		builtAgent.toolCallInterceptor.mockClear();
		const toolCallInterceptor = vi.fn();

		await service.reconstructFromAgentEntity(
			storedRunSource(makeAgentEntity()),
			credentialProvider,
			'production',
			undefined,
			undefined,
			withInterceptor ? ({ toolCallInterceptor } as never) : undefined,
		);

		if (withInterceptor) {
			expect(builtAgent.toolCallInterceptor).toHaveBeenCalledWith(toolCallInterceptor);
		} else {
			expect(builtAgent.toolCallInterceptor).not.toHaveBeenCalled();
		}
	});

	it('forwards resolved MCP tool names through eval instrumentation', async () => {
		const { service, credentialProvider } = setup();
		const onMcpToolCallSettled = vi.fn();
		const entity = makeAgentEntity(undefined, {
			mcpServers: [
				{
					name: 'Linear Prod',
					url: 'https://api.example.test/mcp',
					transport: 'streamableHttp',
					authentication: 'none',
				},
			],
		});

		await service.reconstructFromAgentEntity(
			storedRunSource(entity),
			credentialProvider,
			'production',
			undefined,
			undefined,
			{
				mcpFetch: vi.fn(),
				onMcpToolCallSettled,
			} as never,
		);

		const deps = buildMcpClientForServerMock.mock.calls[0][1] as {
			onToolCallSettled?: (event: {
				toolName: string;
				modelToolName?: string;
				success: boolean;
			}) => Promise<void>;
		};
		await deps.onToolCallSettled?.({
			toolName: 'read file',
			modelToolName: 'Linear_Prod_read_file_12345678',
			success: true,
		});

		expect(onMcpToolCallSettled).toHaveBeenCalledWith({
			serverName: 'Linear Prod',
			toolName: 'read file',
			modelToolName: 'Linear_Prod_read_file_12345678',
			success: true,
		});
	});
});

describe('AgentRuntimeReconstructionService — workspace attachment', () => {
	const principalHash = hashAgentSandboxPrincipal({ type: 'n8n-user', userId: 'user-1' });
	const reconstructWithWorkspace = async (
		service: AgentRuntimeReconstructionService,
		abortSignal?: AbortSignal,
	) =>
		await service.reconstructFromAgentEntity(
			storedRunSource(makeAgentEntity()),
			mock<CredentialProvider>(),
			'production',
			undefined,
			undefined,
			undefined,
			'manual',
			principalHash,
			{ abortSignal },
		);

	beforeEach(() => {
		vi.clearAllMocks();
		builtAgent.hasCheckpointStorage.mockReturnValue(true);
	});

	it('attaches a workspace when the effective sandbox setting is enabled', async () => {
		const knowledgeRetriever = mock<KnowledgeRetrievalService>();
		const agentSandboxRuntimeService = mock<AgentSandboxRuntimeService>({
			isEnabled: () => true,
		});
		const agentWorkspaceService = mock<AgentWorkspaceService>();
		const workspace = new Workspace({});
		knowledgeRetriever.hasFiles.mockResolvedValue(false);
		agentWorkspaceService.getAgentWorkspace.mockResolvedValue({
			workspace,
			handle: mock<AgentSandboxRuntime>(),
		});
		const service = makeReconstructionService({
			agentSandboxRuntimeService,
			knowledgeRetriever,
			agentWorkspaceService,
		});

		await reconstructWithWorkspace(service);

		expect(builtAgent.workspace).toHaveBeenCalledWith(
			workspace,
			expect.objectContaining({ deferred: true, group: 'workspace' }),
		);
		expect(agentWorkspaceService.getAgentWorkspace).toHaveBeenCalledWith(
			'project-1',
			'agent-1',
			principalHash,
		);
		expect(getInjectedDeferredToolNames()).not.toContain('find_file');
	});

	describe('knowledge tools and the storage limit', () => {
		const overLimitMessage = 'Knowledge is off: this agent is over its 1 MB storage limit.';
		const setUp = (overLimit: boolean) => {
			const knowledgeRetriever = mock<KnowledgeRetrievalService>();
			knowledgeRetriever.hasFiles.mockResolvedValue(true);
			knowledgeRetriever.findFiles.mockResolvedValue({
				files: [],
				limit: 20,
				offset: 0,
				hasMore: false,
			});
			const knowledgeStorageUsage = mock<KnowledgeStorageUsageService>();
			knowledgeStorageUsage.getOverLimitMessage.mockResolvedValue(
				overLimit ? overLimitMessage : undefined,
			);
			const knowledgeUsageTracker = mock<AgentKnowledgeUsageTracker>();
			knowledgeUsageTracker.startToolCall.mockReturnValue(vi.fn());
			const service = makeReconstructionService({
				agentSandboxRuntimeService: mock<AgentSandboxRuntimeService>({ isEnabled: () => true }),
				knowledgeRetriever,
				knowledgeStorageUsage,
				knowledgeUsageTracker,
			});
			return { service, knowledgeRetriever, knowledgeStorageUsage };
		};

		const reconstruct = async (
			service: AgentRuntimeReconstructionService,
			runType: 'test' | 'production',
		) =>
			await service.reconstructFromAgentEntity(
				storedRunSource(makeAgentEntity()),
				mock<CredentialProvider>(),
				runType,
				undefined,
				undefined,
				undefined,
				'manual',
				principalHash,
			);

		const runFindFile = async () => {
			const builders = builtAgent.tool.mock.calls.flatMap(([tools]) =>
				Array.isArray(tools) ? tools : [tools],
			) as { name?: string; build?: () => BuiltTool }[];
			const tool = builders
				.map((builder) => builder.build?.() ?? (builder as BuiltTool))
				.find((t) => t.name === 'find_file');
			return await tool!.handler!({ pattern: '*' }, {});
		};

		it('returns an error for a draft runtime that is over its limit, and does not search', async () => {
			const { service, knowledgeRetriever } = setUp(true);
			await reconstruct(service, 'test');

			await expect(runFindFile()).resolves.toEqual({
				error: overLimitMessage,
				errorType: 'KnowledgeUnavailable',
			});
			expect(knowledgeRetriever.findFiles).not.toHaveBeenCalled();
		});

		it('checks at each call, so a draft runtime recovers when the user makes room', async () => {
			const { service, knowledgeRetriever, knowledgeStorageUsage } = setUp(true);
			await reconstruct(service, 'test');
			await runFindFile();

			knowledgeStorageUsage.getOverLimitMessage.mockResolvedValue(undefined);

			await expect(runFindFile()).resolves.toMatchObject({ files: [] });
			expect(knowledgeStorageUsage.getOverLimitMessage).toHaveBeenCalledTimes(2);
			expect(knowledgeRetriever.findFiles).toHaveBeenCalledTimes(1);
		});

		it('runs the tools of a draft runtime that is under its limit', async () => {
			const { service, knowledgeRetriever } = setUp(false);
			await reconstruct(service, 'test');

			await expect(runFindFile()).resolves.toMatchObject({ files: [] });
			expect(knowledgeRetriever.findFiles).toHaveBeenCalledTimes(1);
		});

		it('does not check the limit for a production runtime', async () => {
			const { service, knowledgeRetriever, knowledgeStorageUsage } = setUp(true);
			await reconstruct(service, 'production');

			await expect(runFindFile()).resolves.toMatchObject({ files: [] });
			expect(knowledgeStorageUsage.getOverLimitMessage).not.toHaveBeenCalled();
			expect(knowledgeRetriever.findFiles).toHaveBeenCalledTimes(1);
		});
	});

	it.each([true, false])(
		'forwards config.sandboxEgress=%s to getAgentWorkspace',
		async (sandboxEgress) => {
			const knowledgeRetriever = mock<KnowledgeRetrievalService>();
			const agentSandboxRuntimeService = mock<AgentSandboxRuntimeService>({
				isEnabled: () => true,
			});
			const agentWorkspaceService = mock<AgentWorkspaceService>();
			knowledgeRetriever.hasFiles.mockResolvedValue(false);
			agentWorkspaceService.getAgentWorkspace.mockResolvedValue({
				workspace: new Workspace({}),
				handle: mock<AgentSandboxRuntime>(),
			});
			const service = makeReconstructionService({
				agentSandboxRuntimeService,
				knowledgeRetriever,
				agentWorkspaceService,
			});
			const agent = makeAgentEntity({ sandboxEgress });

			await service.reconstructFromAgentEntity(
				storedRunSource(agent),
				mock<CredentialProvider>(),
				'production',
				undefined,
				undefined,
				undefined,
				'manual',
				principalHash,
			);

			expect(agentWorkspaceService.getAgentWorkspace).toHaveBeenCalledWith(
				'project-1',
				'agent-1',
				principalHash,
				{ sandboxEgress },
			);
		},
	);

	it('keeps knowledge tools gated by uploaded files', async () => {
		const knowledgeRetriever = mock<KnowledgeRetrievalService>();
		const agentSandboxRuntimeService = mock<AgentSandboxRuntimeService>({
			isEnabled: () => true,
		});
		const agentWorkspaceService = mock<AgentWorkspaceService>();
		knowledgeRetriever.hasFiles.mockResolvedValue(true);
		agentWorkspaceService.getAgentWorkspace.mockResolvedValue({
			workspace: new Workspace({}),
			handle: mock<AgentSandboxRuntime>(),
		});
		const service = makeReconstructionService({
			agentSandboxRuntimeService,
			knowledgeRetriever,
			agentWorkspaceService,
		});

		await reconstructWithWorkspace(service);

		// The sandbox id is derived from these ids, so the scope must carry them unchanged.
		expect(knowledgeRetriever.hasFiles).toHaveBeenCalledWith({
			kind: 'agent',
			projectId: 'project-1',
			agentId: 'agent-1',
		});
		expect(getInjectedDeferredToolNames()).toEqual(
			expect.arrayContaining(['find_file', 'search_text', 'read_file']),
		);
	});

	describe('eager list', () => {
		const knowledgeToolNames = ['find_file', 'search_text', 'read_file'];

		function makeServiceWithKnowledge({
			hasFiles,
			sandboxFilesEnabled = false,
		}: {
			hasFiles: boolean;
			sandboxFilesEnabled?: boolean;
		}) {
			const knowledgeRetriever = mock<KnowledgeRetrievalService>();
			knowledgeRetriever.hasFiles.mockResolvedValue(hasFiles);
			const agentWorkspaceService = mock<AgentWorkspaceService>();
			agentWorkspaceService.getAgentWorkspace.mockResolvedValue({
				workspace: new Workspace({}),
				handle: mock<AgentSandboxRuntime>(),
			});
			return makeReconstructionService({
				agentSandboxRuntimeService: mock<AgentSandboxRuntimeService>({ isEnabled: () => true }),
				knowledgeRetriever,
				agentWorkspaceService,
				agentSandboxFilesService: mock<AgentSandboxFilesService>({
					isEnabled: vi.fn().mockResolvedValue(sandboxFilesEnabled),
				}),
			});
		}

		it('defers the knowledge tools into the tool catalog when it attaches them', async () => {
			await reconstructWithWorkspace(makeServiceWithKnowledge({ hasFiles: true }));

			expect(builtAgent.toolDeferral).toHaveBeenCalledWith({ mode: 'tool-catalog' });
			expect(getInjectedDeferredToolNames()).toEqual(expect.arrayContaining(knowledgeToolNames));
			expect(getInjectedDeferredToolNames()).not.toContain('import_files');
			for (const toolName of knowledgeToolNames) {
				expect(getInjectedToolNames()).not.toContain(toolName);
			}
		});

		it('defers import_files alongside the knowledge tools', async () => {
			await reconstructWithWorkspace(
				makeServiceWithKnowledge({ hasFiles: true, sandboxFilesEnabled: true }),
			);

			expect(getInjectedDeferredToolNames()).toEqual(
				expect.arrayContaining(['import_files', ...knowledgeToolNames]),
			);
			expect(getInjectedToolNames()).not.toContain('import_files');
		});

		it('does not attach knowledge tools when the agent has no knowledge files', async () => {
			await reconstructWithWorkspace(
				makeServiceWithKnowledge({ hasFiles: false, sandboxFilesEnabled: true }),
			);

			expect(getInjectedDeferredToolNames()).toContain('import_files');
			for (const toolName of knowledgeToolNames) {
				expect(getInjectedDeferredToolNames()).not.toContain(toolName);
			}
		});
	});

	it.each([
		{ collectionsFlag: true, expectHint: true },
		{ collectionsFlag: false, expectHint: false },
	])(
		'tells the knowledge tools about collections only while collections are on (flag: $collectionsFlag)',
		async ({ collectionsFlag, expectHint }) => {
			const knowledgeRetriever = mock<KnowledgeRetrievalService>();
			const agentSandboxRuntimeService = mock<AgentSandboxRuntimeService>({
				isEnabled: () => true,
			});
			const agentWorkspaceService = mock<AgentWorkspaceService>();
			knowledgeRetriever.hasFiles.mockResolvedValue(true);
			agentWorkspaceService.getAgentWorkspace.mockResolvedValue({
				workspace: new Workspace({}),
				handle: mock<AgentSandboxRuntime>(),
			});
			const service = makeReconstructionService({
				agentSandboxRuntimeService,
				knowledgeRetriever,
				agentWorkspaceService,
				knowledgeAvailabilityService: makeKnowledgeAvailabilityService({ collectionsFlag }),
			});

			await reconstructWithWorkspace(service);

			const findFileTool = builtAgent.deferredTool.mock.calls
				.flatMap(([tools]) => (Array.isArray(tools) ? tools : [tools]))
				.map((tool) => (tool as { build?: () => { name: string; description?: string } }).build?.())
				.find((tool) => tool?.name === 'find_file');
			expect(findFileTool?.description?.includes('knowledge collection')).toBe(expectHint);
		},
	);

	it('keeps the workspace but skips knowledge tools when the knowledge module is inactive', async () => {
		const knowledgeRetriever = mock<KnowledgeRetrievalService>();
		const agentSandboxRuntimeService = mock<AgentSandboxRuntimeService>({
			isEnabled: () => true,
		});
		const agentWorkspaceService = mock<AgentWorkspaceService>();
		const workspace = new Workspace({});
		knowledgeRetriever.hasFiles.mockResolvedValue(true);
		agentWorkspaceService.getAgentWorkspace.mockResolvedValue({
			workspace,
			handle: mock<AgentSandboxRuntime>(),
		});
		const service = makeReconstructionService({
			agentSandboxRuntimeService,
			knowledgeRetriever,
			agentWorkspaceService,
			knowledgeAvailabilityService: makeKnowledgeAvailabilityService({ isKnowledgeActive: false }),
		});

		await reconstructWithWorkspace(service);

		expect(builtAgent.workspace).toHaveBeenCalledWith(
			workspace,
			expect.objectContaining({ deferred: true, group: 'workspace' }),
		);
		// The knowledge module is never asked while it is off.
		expect(knowledgeRetriever.hasFiles).not.toHaveBeenCalled();
		for (const toolName of ['find_file', 'search_text', 'read_file']) {
			expect(getInjectedDeferredToolNames()).not.toContain(toolName);
		}
	});

	it.each(['runtime', 'workspace'])(
		'cancels stalled %s construction and closes the runtime without later setup',
		async (stage) => {
			const started = createDeferredPromise();
			const construction = createDeferredPromise<agents.Agent>();
			const acquisition =
				createDeferredPromise<Awaited<ReturnType<AgentWorkspaceService['getAgentWorkspace']>>>();
			const knowledgeRetriever = mock<KnowledgeRetrievalService>();
			const agentWorkspaceService = mock<AgentWorkspaceService>();
			agentWorkspaceService.getAgentWorkspace.mockImplementationOnce(async () => {
				started.resolve();
				return await acquisition.promise;
			});
			buildFromJsonMock.mockImplementationOnce(async () => {
				if (stage === 'runtime') {
					started.resolve();
					return await construction.promise;
				}
				return builtAgent;
			});
			builtAgent.close.mockRejectedValueOnce(new Error('teardown failed'));
			const service = makeReconstructionService({
				agentSandboxRuntimeService: mock<AgentSandboxRuntimeService>({ isEnabled: () => true }),
				agentWorkspaceService,
				knowledgeRetriever,
			});
			const controller = new AbortController();
			const reason = new Error('setup cancelled');
			const building = reconstructWithWorkspace(service, controller.signal);
			const rejected = expect(building).rejects.toBe(reason);
			await started.promise;
			controller.abort(reason);
			await rejected;
			construction.resolve(builtAgent);
			acquisition.resolve({ workspace: new Workspace({}), handle: mock<AgentSandboxRuntime>() });
			await vi.waitFor(() => expect(builtAgent.close).toHaveBeenCalledTimes(1));

			expect(builtAgent.workspace).not.toHaveBeenCalled();
			expect(knowledgeRetriever.hasFiles).not.toHaveBeenCalled();
			expect(builtAgent.fileStore).not.toHaveBeenCalled();
		},
		1_000,
	);

	it('does not attach a workspace to inline runtimes', async () => {
		const agentSandboxRuntimeService = mock<AgentSandboxRuntimeService>({
			isEnabled: () => true,
		});
		const agentWorkspaceService = mock<AgentWorkspaceService>();
		const service = makeReconstructionService({
			agentSandboxRuntimeService,
			agentWorkspaceService,
		});

		await service.reconstructFromResolvedSource({
			config: {
				name: 'Inline',
				model: 'anthropic/claude-sonnet-5-5',
				instructions: 'Help',
			},
			memoryOwnerAgentId: 'agent-1',
			projectId: 'project-1',
			credentialProvider: mock<CredentialProvider>(),
			toolDescriptors: {},
			toolCodeByName: {},
			skills: {},
			runtimeProfile: 'inline',
			runType: 'production',
			parentAgentIdForDelegation: 'parent-agent-1',
		});

		expect(agentWorkspaceService.getAgentWorkspace).not.toHaveBeenCalled();
		expect(builtAgent.workspace).not.toHaveBeenCalled();
	});

	it('continues reconstruction when the workspace is unavailable', async () => {
		const agentSandboxRuntimeService = mock<AgentSandboxRuntimeService>({
			isEnabled: () => true,
		});
		const agentWorkspaceService = mock<AgentWorkspaceService>();
		agentWorkspaceService.getAgentWorkspace.mockRejectedValue(new Error('sandbox unavailable'));
		const service = makeReconstructionService({
			agentSandboxRuntimeService,
			agentWorkspaceService,
		});

		await expect(reconstructWithWorkspace(service)).resolves.toEqual(
			expect.objectContaining({ agent: builtAgent }),
		);
		expect(builtAgent.workspace).not.toHaveBeenCalled();
	});

	it('rejects a first-class runtime without a workspace principal', async () => {
		const service = makeReconstructionService({
			agentSandboxRuntimeService: mock<AgentSandboxRuntimeService>({
				isEnabled: () => true,
			}),
		});

		await expect(
			service.reconstructFromAgentEntity(
				storedRunSource(makeAgentEntity()),
				mock<CredentialProvider>(),
				'production',
			),
		).rejects.toThrow('workspace scope is missing');
	});
});

describe('AgentRuntimeReconstructionService.reconstructFromAgentEntity — sub-agent delegation gating', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		builtAgent.hasCheckpointStorage.mockReturnValue(true);
		builtAgent.tool.mockClear();
	});

	function setup() {
		const credentialProvider = mock<CredentialProvider>();
		const service = makeReconstructionService();
		return { service, credentialProvider };
	}

	it.each([
		{
			name: 'no subAgents block',
			subAgents: undefined,
		},
		{
			name: 'empty saved-agent reference list',
			subAgents: { agents: [] },
		},
		{
			name: 'saved-agent references',
			subAgents: {
				agents: [{ agentId: 'agent-2', useWhen: 'Use for research tasks.' }],
			},
		},
	])('always injects delegation tools for $name', async ({ subAgents }) => {
		const { service, credentialProvider } = setup();
		const entity = makeAgentEntity(undefined, subAgents !== undefined ? { subAgents } : {});

		await service.reconstructFromAgentEntity(
			storedRunSource(entity),
			credentialProvider,
			'production',
		);

		const deferredToolNames = getInjectedDeferredToolNames();
		expect(deferredToolNames).toContain(DELEGATE_SUB_AGENT_TOOL_NAME);
		expect(deferredToolNames).toContain(WRITE_TODOS_TOOL_NAME);
	});

	function getInjectedDelegatePolicy() {
		for (const call of builtAgent.deferredTool.mock.calls) {
			for (const item of Array.isArray(call[0]) ? call[0] : [call[0]]) {
				const tool = item as BuiltTool;
				if (tool.name === DELEGATE_SUB_AGENT_TOOL_NAME) {
					return getInlineDelegateSubAgentToolOptions(tool)?.policy;
				}
			}
		}
		return undefined;
	}

	function getInjectedDelegateTool() {
		for (const call of builtAgent.deferredTool.mock.calls) {
			for (const item of Array.isArray(call[0]) ? call[0] : [call[0]]) {
				const tool = item as BuiltTool;
				if (tool.name === DELEGATE_SUB_AGENT_TOOL_NAME) return tool;
			}
		}
		return undefined;
	}

	function getInjectedAvailableSubAgents() {
		for (const call of builtAgent.deferredTool.mock.calls) {
			for (const item of Array.isArray(call[0]) ? call[0] : [call[0]]) {
				const tool = item as BuiltTool;
				if (tool.name === DELEGATE_SUB_AGENT_TOOL_NAME) {
					return getInlineDelegateSubAgentToolOptions(tool)?.availableSubAgents;
				}
			}
		}
		return undefined;
	}

	function getInjectedInlineSubAgentModelsByDifficulty() {
		for (const call of builtAgent.deferredTool.mock.calls) {
			for (const item of Array.isArray(call[0]) ? call[0] : [call[0]]) {
				const tool = item as BuiltTool;
				if (tool.name === DELEGATE_SUB_AGENT_TOOL_NAME) {
					return getInlineDelegateSubAgentToolOptions(tool)?.inlineSubAgentModelsByDifficulty;
				}
			}
		}
		return undefined;
	}

	function getInjectedResolveInlineSubAgentProviderTools() {
		for (const call of builtAgent.deferredTool.mock.calls) {
			for (const item of Array.isArray(call[0]) ? call[0] : [call[0]]) {
				const tool = item as BuiltTool;
				if (tool.name === DELEGATE_SUB_AGENT_TOOL_NAME) {
					return getInlineDelegateSubAgentToolOptions(tool)?.resolveInlineSubAgentProviderTools;
				}
			}
		}
		return undefined;
	}

	it('keeps the config and SDK default maxChildren values aligned', () => {
		expect(SUB_AGENT_MAX_CHILDREN_DEFAULT).toBe(DEFAULT_SUB_AGENT_MAX_CHILDREN);
	});

	it('uses the shared default maxChildren when config does not override it', async () => {
		const credentialProvider = mock<CredentialProvider>();
		const service = makeReconstructionService();

		await service.reconstructFromAgentEntity(
			storedRunSource(makeAgentEntity()),
			credentialProvider,
			'production',
		);

		expect(getInjectedDelegatePolicy()).toMatchObject({
			maxChildren: SUB_AGENT_MAX_CHILDREN_DEFAULT,
		});
	});

	it('uses subAgents.maxChildren over the SDK default', async () => {
		const credentialProvider = mock<CredentialProvider>();
		const service = makeReconstructionService();
		const entity = makeAgentEntity(undefined, { subAgents: { maxChildren: 2 } });

		await service.reconstructFromAgentEntity(
			storedRunSource(entity),
			credentialProvider,
			'production',
		);

		expect(getInjectedDelegatePolicy()).toMatchObject({
			maxChildren: 2,
		});
	});

	it.each(['integrated', 'manual'] as const)(
		'passes the %s workflow execution mode to configured sub-agents',
		async (workflowToolExecutionMode) => {
			const credentialProvider = mock<CredentialProvider>();
			const foregroundRunner = mock<SubAgentRunner>();
			foregroundRunner.run.mockResolvedValue({
				taskPath: '/root/research_api_0',
				threadId: 'child-thread-1',
				status: 'completed',
				result: {
					runId: 'child-run-1',
					messages: [],
					getState: () => mock<agents.SerializableAgentState>(),
				},
			});
			Container.set(SubAgentRunner, foregroundRunner);
			const agentRepository = mock<AgentRepository>();
			agentRepository.findByIdAndProjectId.mockResolvedValue({
				id: 'agent-2',
				name: 'Research Agent',
				activeVersionId: 'version-2',
			} as ProjectAgent);
			const service = makeReconstructionService({ agentRepository });
			const entity = makeAgentEntity(undefined, {
				subAgents: { agents: [{ agentId: 'agent-2' }] },
			});

			await service.reconstructFromAgentEntity(
				storedRunSource(entity),
				credentialProvider,
				'production',
				undefined,
				undefined,
				undefined,
				workflowToolExecutionMode,
			);

			const delegateTool = getInjectedDelegateTool();
			if (!delegateTool?.handler) throw new Error('Expected delegate tool handler');

			await expect(
				delegateTool.handler(
					{
						subAgentId: 'agent-2',
						taskName: 'Research API',
						goal: 'Find the API behavior.',
					},
					{ runId: 'parent-run-1' },
				),
			).resolves.toMatchObject({ status: 'completed' });
			expect(foregroundRunner.run).toHaveBeenCalledWith(
				expect.any(Object),
				expect.objectContaining({ workflowToolExecutionMode }),
			);
		},
	);

	it('passes saved sub-agent useWhen guidance into delegate tool metadata', async () => {
		const credentialProvider = mock<CredentialProvider>();
		const agentRepository = mock<AgentRepository>();
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-billing',
			name: 'Billing Agent',
			activeVersionId: 'version-billing',
		} as ProjectAgent);
		const service = makeReconstructionService({ agentRepository });
		const entity = makeAgentEntity(undefined, {
			subAgents: {
				agents: [
					{
						agentId: 'agent-billing',
						useWhen: 'Use for invoice investigations and payment status checks.',
					},
				],
			},
		});

		await service.reconstructFromAgentEntity(
			storedRunSource(entity),
			credentialProvider,
			'production',
		);

		expect(getInjectedAvailableSubAgents()).toEqual([
			{
				id: 'agent-billing',
				name: 'Billing Agent',
				useWhen: 'Use for invoice investigations and payment status checks.',
			},
		]);
	});

	it('references a saved sub-agent by id only, with no versionId pin', async () => {
		const agentRepository = mock<AgentRepository>();
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-billing',
			name: 'Billing Agent',
			activeVersionId: 'version-billing',
		} as ProjectAgent);
		const service = makeReconstructionService({ agentRepository });
		const config: AgentJsonConfig = {
			name: 'Test',
			model: 'anthropic/claude-sonnet-5-5',
			instructions: 'Be helpful',
			subAgents: { agents: [{ agentId: 'agent-billing' }] },
		};

		const { sourcesById } = await service.createSubAgentDelegationConfig(config, 'project-1');

		expect(sourcesById).toEqual({ 'agent-billing': { agentId: 'agent-billing' } });
	});

	it('includes an unpublished sub-agent in sourcesById and availableSubAgents', async () => {
		const agentRepository = mock<AgentRepository>();
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-billing',
			name: 'Billing Agent',
			activeVersionId: null,
		} as ProjectAgent);
		const service = makeReconstructionService({ agentRepository });
		const config: AgentJsonConfig = {
			name: 'Test',
			model: 'anthropic/claude-sonnet-5-5',
			instructions: 'Be helpful',
			subAgents: { agents: [{ agentId: 'agent-billing' }] },
		};

		const { sourcesById, availableSubAgents } = await service.createSubAgentDelegationConfig(
			config,
			'project-1',
		);

		expect(sourcesById).toEqual({ 'agent-billing': { agentId: 'agent-billing' } });
		expect(availableSubAgents).toEqual([{ id: 'agent-billing', name: 'Billing Agent' }]);
	});

	it('resolves subAgents.modelsByDifficulty into delegate tool metadata', async () => {
		getCachedCatalog.mockResolvedValue({
			'google-vertex': {
				models: {
					'gemini-3-flash-preview': { sdk: '@ai-sdk/google-vertex' },
				},
			},
		});
		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.list.mockResolvedValue([
			{ id: 'vertex-cred', name: 'Vertex', type: 'googleVertexAiApi' },
		]);
		credentialProvider.resolve.mockImplementation(async (credentialId: string) => {
			if (credentialId === 'vertex-cred') {
				return {
					email: 'agent@example.test',
					privateKey: 'private-key',
					region: 'europe-west1',
					project: 'child-project',
				};
			}
			if (credentialId === 'low-cred') {
				return { apiKey: 'low-key', url: 'https://low.example/v1' };
			}
			if (credentialId === 'high-cred') {
				return { apiKey: 'high-key' };
			}
			throw new Error(`unexpected credential ${credentialId}`);
		});
		const service = makeReconstructionService();
		const entity = makeAgentEntity(undefined, {
			subAgents: {
				modelsByDifficulty: {
					low: { model: 'openai/gpt-4o-mini', credential: 'low-cred' },
					medium: {
						model: 'google-vertex/gemini-3-flash-preview',
						credential: 'vertex-cred',
					},
					high: { model: 'anthropic/claude-sonnet-5-5', credential: 'high-cred' },
				},
			},
		});

		await service.reconstructFromAgentEntity(
			storedRunSource(entity),
			credentialProvider,
			'production',
		);

		expect(getInjectedInlineSubAgentModelsByDifficulty()).toEqual({
			low: {
				id: 'openai/gpt-4o-mini',
				apiKey: 'low-key',
				baseURL: 'https://low.example/v1',
				modelUsageCredential: { id: 'low-cred' },
			},
			medium: {
				id: 'google-vertex/gemini-3-flash-preview',
				sdk: '@ai-sdk/google-vertex',
				project: 'child-project',
				location: 'europe-west1',
				clientEmail: 'agent@example.test',
				privateKey: 'private-key',
				modelUsageCredential: { id: 'vertex-cred' },
			},
			high: {
				id: 'anthropic/claude-sonnet-5-5',
				apiKey: 'high-key',
				modelUsageCredential: { id: 'high-cred' },
			},
		});
	});

	it('resolves inline child provider tools for the child model provider', async () => {
		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.resolve.mockImplementation(async (credentialId: string) => {
			if (credentialId === 'high-cred') {
				return { apiKey: 'high-key' };
			}
			throw new Error(`unexpected credential ${credentialId}`);
		});
		const service = makeReconstructionService();
		const entity = makeAgentEntity(
			{ webSearch: { enabled: true } },
			{
				model: 'openai/gpt-4o',
				subAgents: {
					modelsByDifficulty: {
						high: { model: 'anthropic/claude-sonnet-5-5', credential: 'high-cred' },
					},
				},
			},
		);

		await service.reconstructFromAgentEntity(
			storedRunSource(entity),
			credentialProvider,
			'production',
		);

		const resolveInlineSubAgentProviderTools = getInjectedResolveInlineSubAgentProviderTools();
		expect(resolveInlineSubAgentProviderTools).toBeDefined();

		const highModel = getInjectedInlineSubAgentModelsByDifficulty()?.high;
		expect(highModel).toBeDefined();

		const providerTools = await resolveInlineSubAgentProviderTools?.(highModel!);
		expect(providerTools?.map((tool) => tool.name)).toEqual(['anthropic.web_search_20250305']);
		expect(providerTools?.map((tool) => tool.name)).not.toContain('openai.web_search');
	});

	it('gives inline children no provider tools in a test run', async () => {
		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.resolve.mockResolvedValue({ apiKey: 'high-key' });
		const service = makeReconstructionService();
		const entity = makeAgentEntity(
			{ webSearch: { enabled: true } },
			{
				model: 'openai/gpt-4o',
				subAgents: {
					modelsByDifficulty: {
						high: { model: 'anthropic/claude-sonnet-4-5', credential: 'high-cred' },
					},
				},
			},
		);

		await service.reconstructFromAgentEntity(
			storedRunSource(entity),
			credentialProvider,
			'test',
			undefined,
			undefined,
			{ disableProviderTools: true },
		);

		expect(getInjectedDelegateTool()).toBeDefined();
		expect(getInjectedResolveInlineSubAgentProviderTools()).toBeUndefined();
	});

	it('omits inlineSubAgentModelsByDifficulty when no difficulty mappings are configured', async () => {
		const credentialProvider = mock<CredentialProvider>();
		const service = makeReconstructionService();

		await service.reconstructFromAgentEntity(
			storedRunSource(makeAgentEntity()),
			credentialProvider,
			'production',
		);

		expect(getInjectedInlineSubAgentModelsByDifficulty()).toBeUndefined();
	});
});

describe('AgentRuntimeReconstructionService.reconstructFromAgentEntity — n8n chat tool gating', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		builtAgent.hasCheckpointStorage.mockReturnValue(true);

		// Provide real ChatIntegrationRegistry with N8nChatIntegration registered.
		const registry = new ChatIntegrationRegistry();
		registry.register(new N8nChatIntegration(mock<PersonRepository>()));
		Container.set(ChatIntegrationRegistry, registry);

		// Provide mocked integration services required when the integration block runs.
		Container.set(IntegrationMessageContextService, mock<IntegrationMessageContextService>());
		Container.set(ChatIntegrationActionExecutor, mock<ChatIntegrationActionExecutor>());
		Container.set(ChatIntegrationContextQueryExecutor, mock<ChatIntegrationContextQueryExecutor>());
	});

	function setup() {
		const credentialProvider = mock<CredentialProvider>();
		const service = makeReconstructionService();
		return { service, credentialProvider };
	}

	it('injects n8n_chat tools when integrationType is n8n_chat', async () => {
		const { service, credentialProvider } = setup();
		// Agent entity with NO credential integrations connected.
		const entity = makeAgentEntity();

		await service.reconstructFromAgentEntity(
			storedRunSource(entity),
			credentialProvider,
			'production',
			N8N_CHAT_INTEGRATION_TYPE,
		);

		const deferredToolNames = getInjectedDeferredToolNames();
		expect(deferredToolNames).toContain(N8N_CHAT_ACTION_TOOL_NAME);
		expect(deferredToolNames).toContain(N8N_CHAT_CONTEXT_TOOL_NAME);
	});

	it('does not inject n8n_chat tools when integrationType is absent', async () => {
		const { service, credentialProvider } = setup();
		// Same entity, reconstruct WITHOUT integrationType.
		const entity = makeAgentEntity();

		await service.reconstructFromAgentEntity(
			storedRunSource(entity),
			credentialProvider,
			'production',
		);

		const toolNames = getInjectedToolNames();
		expect(toolNames).not.toContain(N8N_CHAT_ACTION_TOOL_NAME);
		expect(toolNames).not.toContain(N8N_CHAT_CONTEXT_TOOL_NAME);
	});

	it('does not inject n8n_chat tools for credential-backed integration runs', async () => {
		const { service, credentialProvider } = setup();
		const entity = makeAgentEntity();

		await service.reconstructFromAgentEntity(
			storedRunSource(entity),
			credentialProvider,
			'production',
			'slack',
		);

		const toolNames = getInjectedToolNames();
		expect(toolNames).not.toContain(N8N_CHAT_ACTION_TOOL_NAME);
		expect(toolNames).not.toContain(N8N_CHAT_CONTEXT_TOOL_NAME);
	});
});

describe('AgentRuntimeReconstructionService.reconstructFromAgentEntity — checkpoint wiring', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		builtAgent.hasCheckpointStorage.mockReturnValue(false);
	});

	it('uses agent-scoped checkpoint storage for reconstructed runtime agents', async () => {
		const scopedStorage = {
			save: vi.fn(),
			load: vi.fn(),
			delete: vi.fn(),
		};
		const n8nCheckpointStorage = mock<N8NCheckpointStorage>();
		n8nCheckpointStorage.getStorage.mockReturnValue(scopedStorage);
		const credentialProvider = mock<CredentialProvider>();
		const service = makeReconstructionService({ n8nCheckpointStorage });

		await service.reconstructFromAgentEntity(
			storedRunSource(makeAgentEntity()),
			credentialProvider,
			'production',
		);

		// The definition hash lets a pending approval detect a changed Agent.
		expect(n8nCheckpointStorage.getStorage).toHaveBeenCalledWith('agent-1', expect.any(String));
		expect(builtAgent.checkpoint).toHaveBeenCalledWith(scopedStorage);
	});
});

describe('AgentRuntimeReconstructionService.reconstructFromResolvedSource — sub-agent runtime profile', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		builtAgent.hasCheckpointStorage.mockReturnValue(true);
		builtAgent.tool.mockClear();
	});

	it('does not inject top-level integration context/action tools', async () => {
		const credentialProvider = mock<CredentialProvider>();
		const service = makeReconstructionService();

		const config: AgentJsonConfig = {
			name: 'Child',
			model: 'anthropic/claude-sonnet-5-5',
			instructions: 'Help',
		};

		await service.reconstructFromResolvedSource({
			config,
			memoryOwnerAgentId: 'child-agent-1',
			projectId: 'project-1',
			credentialProvider,
			toolDescriptors: {},
			toolCodeByName: {},
			skills: {},
			runtimeProfile: 'sub-agent',
			runType: 'production',
			parentAgentIdForDelegation: 'parent-agent-1',
		});

		const toolNames = getInjectedToolNames();
		expect(toolNames.filter((name) => name.endsWith('_context'))).toHaveLength(0);
		expect(toolNames.filter((name) => name.endsWith('_action'))).toHaveLength(0);
		expect(toolNames).not.toContain(DELEGATE_SUB_AGENT_TOOL_NAME);
		expect(toolNames).not.toContain(WRITE_TODOS_TOOL_NAME);
	});
});

describe('AgentRuntimeReconstructionService — plan tools gating', () => {
	const planToolNames = ['create_plan', 'read_plan', 'update_plan', 'close_plan'];
	const wakeService = mock<AgentWakeService>();

	beforeEach(() => {
		vi.clearAllMocks();
		builtAgent.hasCheckpointStorage.mockReturnValue(true);
		Container.set(AgentPlanService, mock<AgentPlanService>());
		Container.set(AgentBackgroundJobService, mock<AgentBackgroundJobService>());
		Container.set(AgentWakeupTimerService, mock<AgentWakeupTimerService>());
		Container.set(SubAgentBackgroundRunner, mock<SubAgentBackgroundRunner>());
		Container.set(AgentWakeService, wakeService);
	});

	afterEach(() => {
		Container.get(AgentsConfig).planToolsEnabled = false;
		Container.get(AgentsConfig).backgroundTasksEnabled = false;
	});

	it('keeps write_todos and omits planning instructions when disabled', async () => {
		Container.get(AgentsConfig).planToolsEnabled = false;
		await makeReconstructionService().reconstructFromAgentEntity(
			storedRunSource(makeAgentEntity()),
			mock<CredentialProvider>(),
			'production',
		);
		expect(getInjectedDeferredToolNames()).toContain(WRITE_TODOS_TOOL_NAME);
		for (const name of planToolNames) expect(getInjectedToolNames()).not.toContain(name);
		expect(builtAgent.contextCueProvider).not.toHaveBeenCalled();
		expect(builtAgent.volatileInstructionsProvider).not.toHaveBeenCalled();
	});

	it('attaches plan tools and background jobs when the PostHog instance flag is true', async () => {
		const { PostHogClient } = await import('@n8n/backend-services');
		const { AGENTS_GOAL_BASED_RUNS_FLAG } = await import('@n8n/api-types');
		const postHogClient = mock<InstanceType<typeof PostHogClient>>();
		postHogClient.getFeatureFlagForInstance.mockResolvedValue(true);
		const previousFlagService = Container.get(AgentGoalBasedFlagGate);
		Container.set(
			AgentGoalBasedFlagGate,
			new AgentGoalBasedFlagGate(Container.get(AgentsConfig), postHogClient),
		);

		try {
			Container.get(AgentsConfig).planToolsEnabled = false;
			Container.get(AgentsConfig).backgroundTasksEnabled = false;

			await makeReconstructionService().reconstructFromAgentEntity(
				storedRunSource(makeAgentEntity()),
				mock<CredentialProvider>(),
				'production',
			);

			expect(postHogClient.getFeatureFlagForInstance).toHaveBeenCalledWith(
				AGENTS_GOAL_BASED_RUNS_FLAG,
			);
			expect(getInjectedDeferredToolNames()).toEqual(expect.arrayContaining(planToolNames));
			expect(getInjectedDeferredToolNames()).toContain('background_jobs');
			expect(getInjectedToolNames()).not.toContain(WRITE_TODOS_TOOL_NAME);
			expect(getInjectedDeferredToolNames()).not.toContain(WRITE_TODOS_TOOL_NAME);
		} finally {
			Container.set(AgentGoalBasedFlagGate, previousFlagService);
		}
	});

	it.each([false, true])(
		'replaces write_todos when background tasks are %s',
		async (backgroundTasksEnabled) => {
			Container.get(AgentsConfig).planToolsEnabled = true;
			Container.get(AgentsConfig).backgroundTasksEnabled = backgroundTasksEnabled;
			await makeReconstructionService().reconstructFromAgentEntity(
				storedRunSource(makeAgentEntity()),
				mock<CredentialProvider>(),
				'production',
			);
			expect(getInjectedDeferredToolNames()).toEqual(expect.arrayContaining(planToolNames));
			expect(getInjectedToolNames()).not.toContain(WRITE_TODOS_TOOL_NAME);
			expect(getInjectedDeferredToolNames()).not.toContain(WRITE_TODOS_TOOL_NAME);
			expect(builtAgent.toolDeferral).toHaveBeenCalledWith({ mode: 'tool-catalog' });
			expect(builtAgent.volatileInstructionsProvider).not.toHaveBeenCalled();
			if (backgroundTasksEnabled) {
				expect(getInjectedDeferredToolNames()).toContain('background_jobs');
				expect(builtAgent.contextCueProvider).toHaveBeenCalledTimes(1);
				const provider = builtAgent.contextCueProvider.mock.calls[0][0];
				const cues = [
					{ id: 'background-updates:job:job-1:completed', content: 'Background result' },
				];
				const sentCueIds = new Set(['background-updates:job:earlier:completed']);
				wakeService.getBackgroundUpdateCues.mockResolvedValue(cues);
				expect(
					await provider({
						messages: [],
						sentCueIds,
						persistence: { threadId: 'thread-1', resourceId: 'resource-1' },
					}),
				).toEqual(cues);
				expect(wakeService.getBackgroundUpdateCues).toHaveBeenCalledWith(
					'thread-1',
					'resource-1',
					sentCueIds,
				);
				expect(
					await provider({ messages: [], sentCueIds: new Set(), persistence: undefined }),
				).toEqual([]);
			} else {
				expect(builtAgent.contextCueProvider).not.toHaveBeenCalled();
			}
		},
	);

	it('keeps write_todos when the caller disables plan tools', async () => {
		Container.get(AgentsConfig).planToolsEnabled = true;
		await makeReconstructionService().reconstructFromAgentEntity(
			storedRunSource(makeAgentEntity()),
			mock<CredentialProvider>(),
			'production',
			undefined,
			undefined,
			undefined,
			'manual',
			undefined,
			{ allowPlanTools: false },
		);
		expect(getInjectedDeferredToolNames()).toContain(WRITE_TODOS_TOOL_NAME);
		for (const name of planToolNames) expect(getInjectedToolNames()).not.toContain(name);
	});

	it.each(['sub-agent', 'inline'] as const)(
		'omits plan tools for %s runtimes',
		async (runtimeProfile) => {
			Container.get(AgentsConfig).planToolsEnabled = true;
			await makeReconstructionService().reconstructFromResolvedSource({
				config: { name: 'Child', model: 'anthropic/claude-sonnet-5-5', instructions: 'Help' },
				memoryOwnerAgentId: 'child-agent-1',
				projectId: 'project-1',
				credentialProvider: mock<CredentialProvider>(),
				toolDescriptors: {},
				toolCodeByName: {},
				skills: {},
				runtimeProfile,
				runType: 'production',
				parentAgentIdForDelegation: 'parent-agent-1',
			});
			for (const name of planToolNames) expect(getInjectedToolNames()).not.toContain(name);
		},
	);
});

describe('AgentRuntimeReconstructionService.reconstructFromAgentEntity — background job tools gating', () => {
	const BACKGROUND_TOOL_NAMES = ['background_jobs'];
	const subAgents = { agents: [{ agentId: 'agent-2', useWhen: 'Use for research tasks.' }] };

	beforeEach(() => {
		vi.clearAllMocks();
		builtAgent.hasCheckpointStorage.mockReturnValue(true);
		builtAgent.tool.mockClear();
		Container.set(AgentBackgroundJobService, mock<AgentBackgroundJobService>());
		Container.set(AgentWakeupTimerService, mock<AgentWakeupTimerService>());
		Container.set(SubAgentBackgroundRunner, mock<SubAgentBackgroundRunner>());
	});

	afterEach(() => {
		Container.get(AgentsConfig).backgroundTasksEnabled = false;
	});

	function setupWithRoster() {
		const agentRepository = mock<AgentRepository>();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			mock<ProjectAgent>({ id: 'agent-2', name: 'Researcher', activeVersionId: 'version-1' }),
		);
		return {
			service: makeReconstructionService({ agentRepository }),
			credentialProvider: mock<CredentialProvider>(),
		};
	}

	it('injects no background tools when the flag is off', async () => {
		const { service, credentialProvider } = setupWithRoster();

		await service.reconstructFromAgentEntity(
			storedRunSource(makeAgentEntity(undefined, { subAgents })),
			credentialProvider,
			'production',
		);

		const toolNames = getInjectedToolNames();
		for (const name of BACKGROUND_TOOL_NAMES) expect(toolNames).not.toContain(name);
		const delegate = getInjectedDelegateTool();
		await expect(
			delegate?.handler?.(
				{ mode: 'background', subAgentId: 'inline', taskName: 'Research', goal: 'Review notes' },
				{},
			),
		).rejects.toThrow('Background delegation is unavailable');
		expect(Container.get(SubAgentBackgroundRunner).spawn).not.toHaveBeenCalled();
	});

	it('injects all three background tools when the flag is on and sub-agents are configured', async () => {
		Container.get(AgentsConfig).backgroundTasksEnabled = true;
		const { service, credentialProvider } = setupWithRoster();

		await service.reconstructFromAgentEntity(
			storedRunSource(makeAgentEntity(undefined, { subAgents })),
			credentialProvider,
			'production',
		);

		expect(getInjectedDeferredToolNames()).toEqual(expect.arrayContaining(BACKGROUND_TOOL_NAMES));
		expect(getInjectedDeferredToolNames()).not.toContain('spawn_background_subagent');
		expect(
			getInjectedDeferredToolNames().filter((name) => name === DELEGATE_SUB_AGENT_TOOL_NAME),
		).toHaveLength(1);
	});

	it('wires eval wakeupTimers instrumentation into wakeup_timers without calling the production service', async () => {
		Container.get(AgentsConfig).backgroundTasksEnabled = true;
		const prodWakeupService = mock<AgentWakeupTimerService>();
		Container.set(AgentWakeupTimerService, prodWakeupService);

		const pinnedNow = new Date('2027-09-13T09:00:00.000Z');
		const evalStore = createEvalWakeupTimerStore();
		const evalService = evalStore.service(() => pinnedNow);

		await makeReconstructionService().reconstructFromAgentEntity(
			storedRunSource(makeAgentEntity()),
			mock<CredentialProvider>(),
			'test',
			undefined,
			undefined,
			{ wakeupTimers: { service: evalService, now: () => pinnedNow } },
		);

		const wakeupTool = builtAgent.tool.mock.calls
			.flatMap(([arg]) => (Array.isArray(arg) ? arg : [arg]))
			.find((t) => (t as BuiltTool).name === 'wakeup_timers') as BuiltTool | undefined;

		if (!wakeupTool?.handler) throw new Error('Expected wakeup_timers tool');
		const result = await wakeupTool.handler(
			{ action: 'schedule', delaySeconds: 1800, reason: 'Check deployment' },
			{ persistence: { threadId: 'eval-thread-1', resourceId: 'eval-user-1' } },
		);

		expect(result).toMatchObject({
			status: 'scheduled',
			wakeAt: '2027-09-13T09:30:00.000Z',
			reason: 'Check deployment',
			mode: 'same_session',
		});
		expect(prodWakeupService.scheduleWakeup).not.toHaveBeenCalled();
	});

	it.each([
		{ previewChat: true, allowPlanTools: true, planToolsEnabled: true, expected: true },
		{ previewChat: false, allowPlanTools: true, planToolsEnabled: true, expected: true },
		{ previewChat: true, allowPlanTools: false, planToolsEnabled: true, expected: false },
		{ previewChat: true, allowPlanTools: true, planToolsEnabled: false, expected: false },
	])(
		'validates plan tasks in every run that has plan tools: %j',
		async ({ previewChat, allowPlanTools, planToolsEnabled, expected }) => {
			Container.get(AgentsConfig).backgroundTasksEnabled = true;
			Container.get(AgentsConfig).planToolsEnabled = planToolsEnabled;
			Container.set(AgentPlanService, mock<AgentPlanService>());

			const backgroundRunner = mock<SubAgentBackgroundRunner>();
			backgroundRunner.spawn.mockResolvedValue({
				status: 'started',
				jobId: 'job-1',
				childThreadId: 'job-thread-1',
			});
			Container.set(SubAgentBackgroundRunner, backgroundRunner);

			try {
				await makeReconstructionService().reconstructFromAgentEntity(
					storedRunSource(makeAgentEntity()),
					mock<CredentialProvider>(),
					'test',
					undefined,
					undefined,
					undefined,
					'manual',
					undefined,
					{ previewChat, allowPlanTools },
				);

				const delegate = getInjectedDelegateTool();

				if (!delegate?.handler) throw new Error('Expected delegation tool');

				await delegate.handler(
					{ mode: 'background', subAgentId: 'inline', taskName: 'Research', goal: 'Review notes' },
					{
						persistence: {
							threadId: 'thread-1',
							resourceId: 'resource-1',
							hostMetadata: encodeAgentSandboxHostMetadata({
								projectId: 'project-1',
								principalHash: hashAgentSandboxPrincipal({ type: 'n8n-user', userId: 'user-1' }),
							}),
						},
					},
				);

				expect(backgroundRunner.spawn).toHaveBeenCalledWith(
					expect.objectContaining({ validatePlanTask: expected }),
					expect.any(Object),
				);
			} finally {
				Container.get(AgentsConfig).planToolsEnabled = false;
			}
		},
	);

	it('excludes disabled sub-agents from foreground and background delegation', async () => {
		Container.get(AgentsConfig).backgroundTasksEnabled = true;
		const agentRepository = mock<AgentRepository>();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			mock<ProjectAgent>({ id: 'disabled-agent' }),
		);
		const service = makeReconstructionService({ agentRepository });
		await service.reconstructFromAgentEntity(
			storedRunSource(
				makeAgentEntity(undefined, {
					subAgents: { agents: [{ agentId: 'disabled-agent', enabled: false }] },
				}),
			),
			mock<CredentialProvider>(),
			'production',
		);

		const tools = builtAgent.deferredTool.mock.calls.flatMap(([tool]) =>
			Array.isArray(tool) ? tool : [tool],
		) as BuiltTool[];
		const delegate = tools.find((tool) => tool.name === DELEGATE_SUB_AGENT_TOOL_NAME);
		if (!delegate?.handler) throw new Error('Expected delegation tool');
		expect(getInlineDelegateSubAgentToolOptions(delegate)?.availableSubAgents).toEqual([]);
		expect(agentRepository.findByIdAndProjectId).not.toHaveBeenCalled();
		const request = { subAgentId: 'disabled-agent', taskName: 'Review', goal: 'Review notes' };
		const context = {
			runId: 'parent-run',
			persistence: {
				threadId: 'thread-1',
				resourceId: 'resource-1',
				hostMetadata: encodeAgentSandboxHostMetadata({
					projectId: 'project-1',
					principalHash: hashAgentSandboxPrincipal({ type: 'n8n-user', userId: 'user-1' }),
				}),
			},
		};
		await expect(delegate.handler(request, context)).resolves.toMatchObject({ status: 'failed' });
		await expect(
			delegate.handler({ ...request, mode: 'background' }, context),
		).resolves.toMatchObject({
			status: 'rejected',
		});
		expect(Container.get(SubAgentRunner).run).not.toHaveBeenCalled();
		expect(Container.get(SubAgentBackgroundRunner).spawn).not.toHaveBeenCalled();
	});

	it('injects all three tools when the flag is on without configured sub-agents — inline self-delegation is always available', async () => {
		Container.get(AgentsConfig).backgroundTasksEnabled = true;
		const service = makeReconstructionService();

		await service.reconstructFromAgentEntity(
			storedRunSource(makeAgentEntity()),
			mock<CredentialProvider>(),
			'production',
		);

		expect(getInjectedDeferredToolNames()).toEqual(expect.arrayContaining(BACKGROUND_TOOL_NAMES));
	});

	function getInjectedDelegateTool() {
		for (const call of builtAgent.deferredTool.mock.calls) {
			for (const item of Array.isArray(call[0]) ? call[0] : [call[0]]) {
				const tool = item as BuiltTool;
				if (tool.name === DELEGATE_SUB_AGENT_TOOL_NAME) return tool;
			}
		}
		return undefined;
	}

	it('forwards the parent workspace handle to a background spawn', async () => {
		Container.get(AgentsConfig).backgroundTasksEnabled = true;
		const principalHash = hashAgentSandboxPrincipal({ type: 'n8n-user', userId: 'user-1' });
		const handle = mock<AgentSandboxRuntime>();
		const agentWorkspaceService = mock<AgentWorkspaceService>();
		agentWorkspaceService.getAgentWorkspace.mockResolvedValue({
			workspace: new Workspace({}),
			handle,
		});
		const backgroundRunner = mock<SubAgentBackgroundRunner>();
		backgroundRunner.spawn.mockResolvedValue({
			status: 'started',
			jobId: 'job-1',
			childThreadId: 'job-thread-1',
		});
		Container.set(SubAgentBackgroundRunner, backgroundRunner);
		const service = makeReconstructionService({
			agentSandboxRuntimeService: mock<AgentSandboxRuntimeService>({ isEnabled: () => true }),
			agentWorkspaceService,
		});

		await service.reconstructFromAgentEntity(
			storedRunSource(makeAgentEntity()),
			mock<CredentialProvider>(),
			'production',
			undefined,
			undefined,
			undefined,
			'manual',
			principalHash,
		);

		const spawnTool = getInjectedDelegateTool();
		if (!spawnTool?.handler) throw new Error('Expected delegate_subagent handler');
		await spawnTool.handler(
			{ mode: 'background', subAgentId: 'inline', taskName: 'research', goal: 'find things' },
			{
				persistence: {
					threadId: 'thread-1',
					resourceId: 'resource-1',
					hostMetadata: encodeAgentSandboxHostMetadata({ projectId: 'project-1', principalHash }),
				},
			},
		);

		expect(backgroundRunner.spawn.mock.calls[0][1].parentWorkspaceHandle).toBe(handle);
	});

	it.each([
		{
			name: 'a positive cap propagates',
			budget: { enabled: true, sessionCostCapUsd: 5 },
			expected: 5,
		},
		{
			name: 'a zero cap is omitted',
			budget: { enabled: true, sessionCostCapUsd: 0 },
			expected: undefined,
		},
		{
			name: 'a negative cap is omitted',
			budget: { enabled: true, sessionCostCapUsd: -3 },
			expected: undefined,
		},
		{
			name: 'a cap on a turned-off guardrail is omitted',
			budget: { enabled: false, sessionCostCapUsd: 5 },
			expected: undefined,
		},
	])('forwards the root session cap to a background spawn: $name', async ({ budget, expected }) => {
		Container.get(AgentsConfig).backgroundTasksEnabled = true;
		const principalHash = hashAgentSandboxPrincipal({ type: 'n8n-user', userId: 'user-1' });
		const backgroundRunner = mock<SubAgentBackgroundRunner>();
		backgroundRunner.spawn.mockResolvedValue({
			status: 'started',
			jobId: 'job-1',
			childThreadId: 'job-thread-1',
		});
		Container.set(SubAgentBackgroundRunner, backgroundRunner);
		const service = makeReconstructionService();

		await service.reconstructFromAgentEntity(
			storedRunSource(makeAgentEntity({ guardrails: { budget } })),
			mock<CredentialProvider>(),
			'production',
		);

		const spawnTool = getInjectedDelegateTool();
		if (!spawnTool?.handler) throw new Error('Expected delegate_subagent handler');
		await spawnTool.handler(
			{ mode: 'background', subAgentId: 'inline', taskName: 'research', goal: 'find things' },
			{
				persistence: {
					threadId: 'thread-1',
					resourceId: 'resource-1',
					hostMetadata: encodeAgentSandboxHostMetadata({ projectId: 'project-1', principalHash }),
				},
			},
		);

		expect(backgroundRunner.spawn.mock.calls[0][1].rootSessionCapUsd).toBe(expected);
	});

	it('injects no background tools for task runtimes when the flag is on', async () => {
		Container.get(AgentsConfig).backgroundTasksEnabled = true;
		const { service, credentialProvider } = setupWithRoster();

		await service.reconstructFromAgentEntity(
			storedRunSource(makeAgentEntity(undefined, { subAgents })),
			credentialProvider,
			'production',
			undefined,
			undefined,
			undefined,
			'manual',
			undefined,
			{ allowBackgroundTasks: false },
		);

		const toolNames = getInjectedToolNames();
		for (const name of BACKGROUND_TOOL_NAMES) expect(toolNames).not.toContain(name);
		const delegate = getInjectedDelegateTool();
		await expect(
			delegate?.handler?.(
				{ mode: 'background', subAgentId: 'inline', taskName: 'Research', goal: 'Review notes' },
				{},
			),
		).rejects.toThrow('Background delegation is unavailable');
		expect(Container.get(SubAgentBackgroundRunner).spawn).not.toHaveBeenCalled();
	});
});
