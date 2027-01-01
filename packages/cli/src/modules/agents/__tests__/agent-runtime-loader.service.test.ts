import type { Mock } from 'vitest';
import type { Agent as RuntimeAgent } from '@n8n/agents';
import type { AgentModelGuardrailConfig, AgentToolGuardrailConfig } from '@n8n/api-types';
import { mockLogger } from '@n8n/backend-test-utils';
import type { OperationContext, ServiceAccount, ServiceAccountRepository, User } from '@n8n/db';
import { OperationalError } from '@n8n/errors';
import type { LanguageModel } from 'ai';
import { mock } from 'vitest-mock-extended';

import type { CredentialsService } from '@/credentials/credentials.service';

import type { AgentsCredentialProvider } from '../adapters/agents-credential-provider';
import type { AgentCollectionTelemetryService } from '../agent-collection-telemetry.service';
import type { AgentGoalBasedFlagGate } from '../agent-goal-based-flag-gate';
import { AgentRuntimeLoaderService } from '../agent-runtime-loader.service';
import type { AgentRuntimeReconstructionService } from '../agent-runtime-reconstruction.service';
import { hashAgentSandboxPrincipal } from '../agent-sandbox-principal';
import type { AgentSandboxRuntimeService } from '../agent-sandbox-runtime.service';
import type { Agent, ProjectAgent } from '../entities/agent.entity';
import type { ToolGuardrailApprovalContext } from '../guardrail-approval';
import type { AgentRepository } from '../repositories/agent.repository';
import type { SafeTestingFlagGate } from '../simulation/safe-testing-flag-gate';
import { SimulationSession } from '../simulation/simulation-session';
import type { ToolRegistry } from '../tool-registry';
import type { WorkflowToolContext } from '../tools/workflow-tool-factory';
import { createAgentSkillRefsService, storedRunSource } from './test-utils/stored-agent-config';

const agentId = 'agent-1';
const projectId = 'project-1';
const defaultGoalBasedFlags = { planToolsEnabled: false, backgroundTasksEnabled: false };
const agentAccountRole = { slug: 'global:agent' };
const agentAccount = {
	id: 'agent-account-1',
	kind: 'service',
	role: agentAccountRole,
} as unknown as ServiceAccount;

function makeAgent(overrides: Partial<ProjectAgent> = {}): ProjectAgent {
	return {
		id: agentId,
		projectId,
		identityId: 'agent-account-1',
		versionId: 'draft-version',
		activeVersionId: null,
		activeVersion: null,
		schema: { name: 'Draft', model: 'openai:gpt-4o', instructions: 'Help', tools: [], skills: [] },
		tools: {},
		skills: {},
		...overrides,
	} as unknown as ProjectAgent;
}

function makeRuntime() {
	return {
		agent: { close: vi.fn().mockResolvedValue(undefined) } as unknown as RuntimeAgent & {
			close: Mock;
		},
		toolRegistry: mock<ToolRegistry>(),
		mcpServerAttributions: new Map<string, string>(),
	};
}

function makeService({ sandboxEnabled = false }: { sandboxEnabled?: boolean } = {}) {
	const logger = mockLogger();
	const agentRepository = mock<AgentRepository>();
	const reconstructionService = mock<AgentRuntimeReconstructionService>();
	const credentialsService = mock<CredentialsService>();
	const sandboxRuntimeService = mock<AgentSandboxRuntimeService>({
		isEnabled: () => sandboxEnabled,
	});
	const goalBasedFlags = mock<AgentGoalBasedFlagGate>();
	goalBasedFlags.resolveFlags.mockResolvedValue({
		planToolsEnabled: false,
		backgroundTasksEnabled: false,
	});
	const serviceAccountRepository = mock<ServiceAccountRepository>();
	serviceAccountRepository.findWithRoleById.mockResolvedValue(agentAccount);
	const collectionTelemetry = mock<AgentCollectionTelemetryService>();
	collectionTelemetry.countCollections.mockResolvedValue(undefined);
	const safeTestingFlagGate = mock<SafeTestingFlagGate>();
	safeTestingFlagGate.isEnabled.mockResolvedValue(false);

	const service = new AgentRuntimeLoaderService(
		logger,
		agentRepository,
		reconstructionService,
		credentialsService,
		sandboxRuntimeService,
		createAgentSkillRefsService(),
		goalBasedFlags,
		serviceAccountRepository,
		collectionTelemetry,
		safeTestingFlagGate,
	);

	return {
		service,
		logger,
		safeTestingFlagGate,
		collectionTelemetry,
		agentRepository,
		reconstructionService,
		credentialsService,
		goalBasedFlags,
		serviceAccountRepository,
	};
}

describe('AgentRuntimeLoaderService', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('collection_count', () => {
		it('records the collection count in the run telemetry', async () => {
			const { service, agentRepository, reconstructionService, collectionTelemetry } =
				makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());
			collectionTelemetry.countCollections.mockResolvedValue(2);

			const runtime = await service.loadRuntime({ agentId, projectId });

			expect(runtime.telemetryConfiguration.collection_count).toBe(2);
			expect(collectionTelemetry.countCollections).toHaveBeenCalledWith(agentId, projectId);
		});

		it('leaves the count out when there is no count', async () => {
			const { service, agentRepository, reconstructionService } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());

			const runtime = await service.loadRuntime({ agentId, projectId });

			expect(runtime.telemetryConfiguration).not.toHaveProperty('collection_count');
		});
	});

	it('keeps the error handling of the published version selected for the run', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				schema: {
					name: 'Draft',
					model: 'openai:gpt-4o',
					instructions: 'Help',
					config: { errorHandling: { enabled: false } },
				},
				activeVersion: {
					schema: {
						name: 'Published',
						model: 'openai:gpt-4o',
						instructions: 'Ship',
						config: { errorHandling: { enabled: true, workflowId: 'wf-published' } },
					},
					tools: {},
					skills: {},
				} as unknown as Agent['activeVersion'],
			}),
		);
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());

		const runtime = await service.loadRuntime({
			agentId,
			projectId,
			usePublishedVersion: true,
		});

		expect(runtime.errorHandling).toEqual({ enabled: true, workflowId: 'wf-published' });
	});

	it('builds a fresh draft runtime on every call', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const agent = makeAgent();
		const firstRuntime = makeRuntime();
		const secondRuntime = makeRuntime();

		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity
			.mockResolvedValueOnce(firstRuntime)
			.mockResolvedValueOnce(secondRuntime);

		const first = await service.loadRuntime({ agentId, projectId });
		const second = await service.loadRuntime({ agentId, projectId });

		expect(first.agent).toBe(firstRuntime.agent);
		expect(second.agent).toBe(secondRuntime.agent);
		expect(first.telemetryConfiguration).toEqual(
			expect.objectContaining({
				model: 'openai:gpt-4o',
				memory_type: 'none',
			}),
		);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(2);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenNthCalledWith(
			1,
			storedRunSource(agent),
			expect.anything(),
			'test',
			undefined,
			undefined,
			undefined,
			'manual',
			undefined,
			{ goalBasedFlags: defaultGoalBasedFlags },
		);
	});

	it('builds the credential provider with the ctx of the requesting run', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());
		const ctx = mock<OperationContext>({
			requester: mock<NonNullable<OperationContext['requester']>>({ id: 'user-1', type: 'person' }),
		});

		await service.loadRuntime({ agentId, projectId, ctx });

		const [, provider, , , , , , , extras] =
			reconstructionService.reconstructFromAgentEntity.mock.calls[0];
		expect((provider as AgentsCredentialProvider).ctx).toBe(ctx);
		expect(extras?.ctx).toBe(ctx);
	});

	it('carries every reconstructed runtime field onto the loaded runtime', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const toolGuardrails: AgentToolGuardrailConfig[] = [
			{ kind: 'keywords', id: 'g1', stage: 'before', keywords: ['secret'] },
		];
		const modelGuardrails: AgentModelGuardrailConfig[] = [
			{ kind: 'pii', id: 'pii_1', stage: 'before', response: 'block', type: 'all' },
		];
		const guardrailModel = {} as LanguageModel;
		const guardrailWorkflowContext = { projectId: 'project-1' } as unknown as WorkflowToolContext;
		const guardrailApproval = {
			agentId: 'agent-1',
			projectId: 'project-1',
			published: false,
			integrations: [],
			configurations: [],
		} as unknown as ToolGuardrailApprovalContext;
		const getPendingInputMessages = vi.fn();
		const onRunEnd = vi.fn();

		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue({
			...makeRuntime(),
			modelCredentialGatewayManaged: true,
			toolGuardrails,
			modelGuardrails,
			guardrailModel,
			guardrailModelId: 'openai/gpt-4o-mini',
			guardrailWorkflowContext,
			guardrailApproval,
			getPendingInputMessages,
			onRunEnd,
		});

		const runtime = await service.loadRuntime({ agentId, projectId });

		expect(runtime.modelCredentialGatewayManaged).toBe(true);
		expect(runtime.toolGuardrails).toBe(toolGuardrails);
		expect(runtime.modelGuardrails).toBe(modelGuardrails);
		expect(runtime.guardrailModel).toBe(guardrailModel);
		expect(runtime.guardrailModelId).toBe('openai/gpt-4o-mini');
		expect(runtime.guardrailWorkflowContext).toBe(guardrailWorkflowContext);
		expect(runtime.guardrailApproval).toBe(guardrailApproval);
		expect(runtime.getPendingInputMessages).toBe(getPendingInputMessages);
		expect(runtime.onRunEnd).toBe(onRunEnd);
	});

	it('forwards goal-based flags and allowBackgroundTasks to reconstruction', async () => {
		const { service, agentRepository, reconstructionService, goalBasedFlags } = makeService();
		const agent = makeAgent();
		const enabledFlags = { planToolsEnabled: true, backgroundTasksEnabled: true };
		goalBasedFlags.resolveFlags.mockResolvedValue(enabledFlags);
		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());

		await service.loadRuntime({ agentId, projectId, allowBackgroundTasks: false });

		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledWith(
			storedRunSource(agent),
			expect.anything(),
			'test',
			undefined,
			undefined,
			undefined,
			'manual',
			undefined,
			{ allowBackgroundTasks: false, goalBasedFlags: enabledFlags },
		);
	});

	it('forwards simulation instrumentation for a test chat', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());
		const world = {
			worldId: 'world-1',
			backend: 'llm-mock' as const,
			handleRequest: vi.fn(),
			save: () => ({}),
		};
		const session = new SimulationSession({ testChatId: 'chat-1', world, capabilities: [] });

		await service.loadRuntime({ agentId, projectId });
		await service.loadRuntime({ agentId, projectId, simulation: session });

		expect(reconstructionService.reconstructFromAgentEntity.mock.calls[0][5]).toBeUndefined();
		const instrumentation = reconstructionService.reconstructFromAgentEntity.mock.calls[1][5];
		expect(instrumentation?.toolCallInterceptor).toBe(session.interceptor);
		expect(instrumentation?.configureToolAdditionalData).toBeInstanceOf(Function);
		// The signal that simulates human reviews.
		expect(instrumentation?.onReviewSimulated).toBeInstanceOf(Function);
	});

	it('forwards previewChat, integrationType, user, and sandboxPrincipalHash to reconstruction', async () => {
		const { service, agentRepository, reconstructionService } = makeService({
			sandboxEnabled: true,
		});
		const agent = makeAgent();
		const user = mock<User>({ id: 'user-a' });
		const principal = hashAgentSandboxPrincipal({ type: 'n8n-user', userId: 'user-a' });
		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());

		await service.loadRuntime({
			agentId,
			projectId,
			user,
			integrationType: 'n8n_chat',
			previewChat: true,
			sandboxPrincipalHash: principal,
		});

		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledWith(
			storedRunSource(agent),
			expect.anything(),
			'test',
			'n8n_chat',
			user,
			undefined,
			'manual',
			principal,
			{ previewChat: true, safeTestingEnabled: false, goalBasedFlags: defaultGoalBasedFlags },
		);
	});

	it('requires a sandbox principal when sandbox workspaces are enabled', async () => {
		const { service } = makeService({ sandboxEnabled: true });

		await expect(service.loadRuntime({ agentId, projectId })).rejects.toThrow(
			'workspace scope is missing',
		);
	});

	describe('safe testing flag', () => {
		const user = { id: 'user-1' } as User;
		const reconstructOptions = (
			reconstruct: AgentRuntimeReconstructionService['reconstructFromAgentEntity'],
			call: number,
		) => vi.mocked(reconstruct).mock.calls[call][8];

		it('reads the safe testing flag of the user for a draft preview chat', async () => {
			const { service, agentRepository, reconstructionService, safeTestingFlagGate } =
				makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());
			safeTestingFlagGate.isEnabled.mockResolvedValue(true);

			await service.loadRuntime({ agentId, projectId, previewChat: true, user });

			expect(safeTestingFlagGate.isEnabled).toHaveBeenCalledWith(user);
			expect(reconstructOptions(reconstructionService.reconstructFromAgentEntity, 0)).toMatchObject(
				{ previewChat: true, safeTestingEnabled: true },
			);
		});

		it('uses the caller-supplied flag value without reading the flag gate again', async () => {
			const { service, agentRepository, reconstructionService, safeTestingFlagGate } =
				makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());
			safeTestingFlagGate.isEnabled.mockResolvedValue(false);

			await service.loadRuntime({
				agentId,
				projectId,
				previewChat: true,
				user,
				safeTestingEnabled: true,
			});

			expect(safeTestingFlagGate.isEnabled).not.toHaveBeenCalled();
			expect(reconstructOptions(reconstructionService.reconstructFromAgentEntity, 0)).toMatchObject(
				{ previewChat: true, safeTestingEnabled: true },
			);
		});

		it('does not read the flag outside a draft preview chat with a user', async () => {
			const { service, agentRepository, reconstructionService, safeTestingFlagGate } =
				makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());

			await service.loadRuntime({ agentId, projectId, user });
			await service.loadRuntime({ agentId, projectId, previewChat: true });

			expect(safeTestingFlagGate.isEnabled).not.toHaveBeenCalled();
			for (const call of [0, 1]) {
				expect(
					reconstructOptions(reconstructionService.reconstructFromAgentEntity, call),
				).not.toHaveProperty('safeTestingEnabled');
			}
		});
	});

	describe('agent account', () => {
		it('gives a published runtime the principal of the agent account', async () => {
			const { service, agentRepository, reconstructionService, serviceAccountRepository } =
				makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({
					activeVersion: {
						schema: { name: 'Published', model: 'openai:gpt-4o', instructions: 'Ship' },
						tools: {},
					} as Agent['activeVersion'],
				}),
			);
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());

			const runtime = await service.loadRuntime({
				agentId,
				projectId,
				usePublishedVersion: true,
				integrationType: 'slack',
			});

			expect(serviceAccountRepository.findWithRoleById).toHaveBeenCalledWith('agent-account-1');
			expect(runtime.agentAccount).toEqual({
				id: 'agent-account-1',
				type: 'service',
				role: agentAccountRole,
			});
		});

		it('fails a published runtime whose agent account is missing', async () => {
			const { service, agentRepository, reconstructionService, serviceAccountRepository } =
				makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({
					activeVersion: {
						schema: { name: 'Published', model: 'openai:gpt-4o', instructions: 'Ship' },
						tools: {},
					} as Agent['activeVersion'],
				}),
			);
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());
			serviceAccountRepository.findWithRoleById.mockResolvedValue(null);

			await expect(
				service.loadRuntime({
					agentId,
					projectId,
					usePublishedVersion: true,
					integrationType: 'slack',
				}),
			).rejects.toThrow('Agent service account not found');
		});

		it('gives a draft runtime no agent account', async () => {
			const { service, agentRepository, reconstructionService, serviceAccountRepository } =
				makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());

			const runtime = await service.loadRuntime({ agentId, projectId });

			expect(serviceAccountRepository.findWithRoleById).not.toHaveBeenCalled();
			expect(runtime.agentAccount).toBeUndefined();
		});
	});

	it('loads published snapshot data when running a published runtime', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const activeVersion = {
			schema: {
				name: 'Published',
				model: 'openai:gpt-4o',
				instructions: 'Ship',
				tools: [],
				skills: [],
			},
			tools: { tool: { name: 'Tool' } },
			publishedById: 'publisher-1',
		};

		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({ activeVersion: activeVersion as unknown as Agent['activeVersion'] }),
		);
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());

		await service.loadRuntime({
			agentId,
			projectId,
			usePublishedVersion: true,
			integrationType: 'slack',
		});

		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledWith(
			{
				agent: expect.objectContaining({
					schema: activeVersion.schema,
					tools: activeVersion.tools,
				}),
				skillRefs: activeVersion.schema.skills,
				skills: {},
			},
			expect.anything(),
			'production',
			'slack',
			undefined,
			undefined,
			'integrated',
			undefined,
			{ goalBasedFlags: defaultGoalBasedFlags },
		);
	});

	it('keeps production n8n Chat on published instructions with project-scoped tools', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const agent = makeAgent({
			schema: {
				name: 'Draft',
				model: 'openai:gpt-4o',
				instructions: 'Draft instructions',
			},
			activeVersion: {
				schema: {
					name: 'Published',
					model: 'openai:gpt-4o',
					instructions: 'Published instructions',
				},
				tools: {},
			} as Agent['activeVersion'],
		});
		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());

		await service.loadRuntime({
			agentId,
			projectId,
			usePublishedVersion: true,
			integrationType: 'n8n_chat',
			attributionUserId: 'user-1',
			allowBackgroundTasks: false,
		});

		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledWith(
			expect.objectContaining({
				agent: expect.objectContaining({
					schema: expect.objectContaining({ instructions: 'Published instructions' }),
				}),
			}),
			expect.anything(),
			'production',
			'n8n_chat',
			undefined,
			undefined,
			'integrated',
			undefined,
			{
				previewChat: undefined,
				allowBackgroundTasks: false,
				attributionUserId: 'user-1',
				goalBasedFlags: defaultGoalBasedFlags,
			},
		);
	});

	it('uses publishedById as the personal-route fallback on published runs, including n8n Chat and Public API', async () => {
		const { service, agentRepository, reconstructionService, credentialsService } = makeService();
		credentialsService.findCredentialAnAgentCanUse.mockResolvedValue(null);
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				activeVersion: {
					schema: { name: 'Published', model: 'openai:gpt-4o', instructions: 'Ship' },
					tools: {},
					publishedById: 'publisher-1',
				} as Agent['activeVersion'],
			}),
		);
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());

		for (const params of [
			{ integrationType: 'n8n_chat', attributionUserId: 'caller-1' },
			{ integrationType: 'public_api', attributionUserId: 'caller-2' },
			{ integrationType: 'slack' },
		]) {
			credentialsService.findCredentialAnAgentCanUse.mockClear();
			await service.loadRuntime({
				agentId,
				projectId,
				usePublishedVersion: true,
				...params,
			});

			const provider = reconstructionService.reconstructFromAgentEntity.mock.calls.at(
				-1,
			)?.[1] as AgentsCredentialProvider;
			await expect(provider.resolve('cred-personal')).rejects.toThrow(
				'not found or not accessible',
			);
			// No request user: the lookup falls back to the publisher's personal route.
			expect(credentialsService.findCredentialAnAgentCanUse).toHaveBeenCalledWith(
				'cred-personal',
				projectId,
				undefined,
				'publisher-1',
			);
		}
	});

	it('rejects missing agents and unpublished runtime requests', async () => {
		const { service, agentRepository } = makeService();

		agentRepository.findByIdAndProjectId.mockResolvedValue(null);
		await expect(service.loadRuntime({ agentId, projectId })).rejects.toThrow(
			`Agent ${agentId} not found`,
		);

		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		await expect(
			service.loadRuntime({ agentId, projectId, usePublishedVersion: true }),
		).rejects.toThrow(OperationalError);
	});

	it('builds the runtime from a model override and leaves the saved agent entity unchanged', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const agent = makeAgent();
		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());

		await service.loadRuntime({
			agentId,
			projectId,
			modelOverride: { model: 'openai/gpt-4o', credential: 'cred-1' },
		});

		const [source] = reconstructionService.reconstructFromAgentEntity.mock.calls[0];
		expect(source.agent.schema).toMatchObject({ model: 'openai/gpt-4o', credential: 'cred-1' });
		expect(agent.schema).toEqual({
			name: 'Draft',
			model: 'openai:gpt-4o',
			instructions: 'Help',
			tools: [],
			skills: [],
		});
		expect(source.agent).not.toBe(agent);
	});

	describe('closeRuntime', () => {
		it('closes the runtime agent', async () => {
			const { service, logger } = makeService();
			const runtime = makeRuntime();

			await service.closeRuntime(runtime.agent, agentId);

			expect(runtime.agent.close).toHaveBeenCalledOnce();
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('logs and swallows close errors', async () => {
			const { service, logger } = makeService();
			const runtime = makeRuntime();
			runtime.agent.close.mockRejectedValue(new Error('MCP disconnect failed'));

			await expect(service.closeRuntime(runtime.agent, agentId)).resolves.toBeUndefined();

			expect(logger.warn).toHaveBeenCalledWith(
				'[AgentRuntimeLoaderService] Failed to close agent resources',
				{ agentId, error: 'MCP disconnect failed' },
			);
		});

		it('stops waiting after the close timeout without throwing', async () => {
			vi.useFakeTimers();
			try {
				const { service, logger } = makeService();
				const runtime = makeRuntime();
				runtime.agent.close.mockReturnValue(new Promise(() => {}));

				const closing = service.closeRuntime(runtime.agent, agentId);
				await vi.advanceTimersByTimeAsync(10_000);
				await expect(closing).resolves.toBeUndefined();

				expect(logger.warn).toHaveBeenCalledWith(
					'[AgentRuntimeLoaderService] Failed to close agent resources',
					{ agentId, error: 'Agent close timed out after 10000ms' },
				);
			} finally {
				vi.useRealTimers();
			}
		});
	});
});
