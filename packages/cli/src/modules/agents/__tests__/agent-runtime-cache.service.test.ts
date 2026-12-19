import type { Mock } from 'vitest';
import type { Agent as RuntimeAgent } from '@n8n/agents';
import type { AgentModelGuardrailConfig, AgentToolGuardrailConfig } from '@n8n/api-types';
import type { LanguageModel } from 'ai';
import { mockLogger } from '@n8n/backend-test-utils';
import type { AgentsCredentialProvider } from '../adapters/agents-credential-provider';
import type { ServiceAccount, ServiceAccountRepository, User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';
import { OperationalError } from '@n8n/errors';

import type { CredentialsService } from '@/credentials/credentials.service';
import type { Publisher } from '@n8n/backend-services';

import { AgentChangePublisher } from '../agent-change-publisher.service';
import type { AgentGoalBasedFlagGate } from '../agent-goal-based-flag-gate';
import type { AgentRuntimeReconstructionService } from '../agent-runtime-reconstruction.service';
import { AgentRuntimeCacheService } from '../agent-runtime-cache.service';
import { hashAgentSandboxPrincipal } from '../agent-sandbox-principal';
import type { AgentSandboxRuntimeService } from '../agent-sandbox-runtime.service';
import type { Agent, ProjectAgent } from '../entities/agent.entity';
import type { AgentRepository } from '../repositories/agent.repository';
import type { AgentCollectionTelemetryService } from '../agent-collection-telemetry.service';
import type { ToolRegistry } from '../tool-registry';
import type { WorkflowToolContext } from '../tools/workflow-tool-factory';
import type { ToolGuardrailApprovalContext } from '../guardrail-approval';
import { createAgentSkillRefsService, storedRunSource } from './test-utils/stored-agent-config';
import { SimulationSession } from '../simulation/simulation-session';
import type { SafeTestingFlagGate } from '../simulation/safe-testing-flag-gate';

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
		runtimeRevision: 0,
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
	const agentRepository = mock<AgentRepository>();
	const publisher = mock<Publisher>();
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

	publisher.publishCommand.mockResolvedValue();
	agentRepository.findRuntimeRevision.mockResolvedValue(0);
	agentRepository.bumpRuntimeRevision.mockResolvedValue();
	const collectionTelemetry = mock<AgentCollectionTelemetryService>();
	collectionTelemetry.countCollections.mockResolvedValue(undefined);
	const safeTestingFlagGate = mock<SafeTestingFlagGate>();
	safeTestingFlagGate.isEnabled.mockResolvedValue(false);

	const service = new AgentRuntimeCacheService(
		mockLogger(),
		agentRepository,
		new AgentChangePublisher(publisher, mockLogger()),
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
		safeTestingFlagGate,
		collectionTelemetry,
		agentRepository,
		publisher,
		reconstructionService,
		credentialsService,
		goalBasedFlags,
		serviceAccountRepository,
	};
}

describe('AgentRuntimeCacheService', () => {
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

			const runtime = await service.getRuntime({ agentId, projectId });

			expect(runtime.telemetryConfiguration.collection_count).toBe(2);
			expect(collectionTelemetry.countCollections).toHaveBeenCalledWith(agentId, projectId);
		});

		it('leaves the count out when there is no count', async () => {
			const { service, agentRepository, reconstructionService } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());

			const runtime = await service.getRuntime({ agentId, projectId });

			expect(runtime.telemetryConfiguration).not.toHaveProperty('collection_count');
		});
	});

	it('reconstructs a draft runtime once and reuses the cached instance', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const agent = makeAgent();
		const runtime = makeRuntime();

		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);

		const first = await service.getRuntime({ agentId, projectId });
		const second = await service.getRuntime({ agentId, projectId });

		expect(first).toBe(second);
		expect(first.telemetryConfiguration).toEqual(
			expect.objectContaining({
				model: 'openai:gpt-4o',
				memory_type: 'none',
			}),
		);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(1);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledWith(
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

	it('builds the credential provider of a new runtime with the ctx of the run that asks', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());
		const ctx = { requester: { id: 'user-1', type: 'person' as const, role: {} as never } };

		await service.getRuntime({ agentId, projectId, ctx });

		const [, provider, , , , , , , extras] =
			reconstructionService.reconstructFromAgentEntity.mock.calls[0];
		expect((provider as AgentsCredentialProvider).ctx).toBe(ctx);
		expect(extras?.ctx).toBe(ctx);
	});

	it('carries the tool guardrails from the reconstruction onto the cached runtime', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const agent = makeAgent();
		const toolGuardrails: AgentToolGuardrailConfig[] = [
			{ kind: 'keywords', id: 'g1', stage: 'before', keywords: ['secret'] },
		];
		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue({
			...makeRuntime(),
			toolGuardrails,
		});

		const runtime = await service.getRuntime({ agentId, projectId });

		// The cache service rebuilds the runtime object explicitly, so every
		// reconstruction field must be carried over by hand.
		expect(runtime.toolGuardrails).toBe(toolGuardrails);
	});

	it('carries the model guardrails from the reconstruction onto the cached runtime', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const agent = makeAgent();
		const modelGuardrails: AgentModelGuardrailConfig[] = [
			{ kind: 'pii', id: 'pii_1', stage: 'before', response: 'block', type: 'all' },
		];
		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue({
			...makeRuntime(),
			modelGuardrails,
		});

		const runtime = await service.getRuntime({ agentId, projectId });

		expect(runtime.modelGuardrails).toBe(modelGuardrails);
	});

	it('carries the guardrail model from the reconstruction onto the cached runtime', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const agent = makeAgent();
		const guardrailModel = {} as LanguageModel;
		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue({
			...makeRuntime(),
			guardrailModel,
			guardrailModelId: 'openai/gpt-4o-mini',
		});

		const runtime = await service.getRuntime({ agentId, projectId });

		expect(runtime.guardrailModel).toBe(guardrailModel);
		expect(runtime.guardrailModelId).toBe('openai/gpt-4o-mini');
	});

	it('carries the guardrail workflow context from the reconstruction onto the cached runtime', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const agent = makeAgent();
		const guardrailWorkflowContext = { projectId: 'project-1' } as unknown as WorkflowToolContext;
		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue({
			...makeRuntime(),
			guardrailWorkflowContext,
		});

		const runtime = await service.getRuntime({ agentId, projectId });

		expect(runtime.guardrailWorkflowContext).toBe(guardrailWorkflowContext);
	});

	it('carries the guardrail review context from the reconstruction onto the cached runtime', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const agent = makeAgent();
		const guardrailApproval = {
			agentId: 'agent-1',
			projectId: 'project-1',
			published: false,
			integrations: [],
			configurations: [],
		} as unknown as ToolGuardrailApprovalContext;
		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue({
			...makeRuntime(),
			guardrailApproval,
		});

		const runtime = await service.getRuntime({ agentId, projectId });

		// Without this carry, every cache-backed run (chat, resume, task,
		// wake) drops the review routing identity.
		expect(runtime.guardrailApproval).toBe(guardrailApproval);
	});

	it('keeps task runtimes separate when background tasks are enabled and shares them when disabled', async () => {
		const { service, agentRepository, reconstructionService, goalBasedFlags } = makeService();
		const agent = makeAgent();
		const enabledFlags = { planToolsEnabled: false, backgroundTasksEnabled: true };
		goalBasedFlags.resolveFlags.mockResolvedValue(enabledFlags);
		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity
			.mockResolvedValueOnce(makeRuntime())
			.mockResolvedValueOnce(makeRuntime());

		await service.getRuntime({ agentId, projectId });
		// An explicit `true` is the default and shares the default runtime.
		await service.getRuntime({ agentId, projectId, allowBackgroundTasks: true });
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(1);

		await service.getRuntime({ agentId, projectId, allowBackgroundTasks: false });

		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(2);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenNthCalledWith(
			2,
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

		// When the flag is off, both interactive and task runtimes disable background tasks and share the entry.
		goalBasedFlags.resolveFlags.mockResolvedValue(defaultGoalBasedFlags);
		await service.getRuntime({ agentId, projectId });
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(2);
	});

	it('builds a test chat its own runtime with the simulation instrumentation', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const agent = makeAgent();
		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity
			.mockResolvedValueOnce(makeRuntime())
			.mockResolvedValueOnce(makeRuntime())
			.mockResolvedValueOnce(makeRuntime());
		const world = {
			worldId: 'world-1',
			backend: 'llm-mock' as const,
			handleRequest: vi.fn(),
			save: () => ({}),
		};
		const session = new SimulationSession({ testChatId: 'chat-1', world, capabilities: [] });
		const otherSession = new SimulationSession({ testChatId: 'chat-2', world, capabilities: [] });

		const live = await service.getRuntime({ agentId, projectId });
		const simulated = await service.getRuntime({ agentId, projectId, simulation: session });
		const sameChat = await service.getRuntime({ agentId, projectId, simulation: session });
		const otherChat = await service.getRuntime({ agentId, projectId, simulation: otherSession });

		expect(simulated).not.toBe(live);
		expect(sameChat).toBe(simulated);
		expect(otherChat).not.toBe(simulated);
		const instrumentation = reconstructionService.reconstructFromAgentEntity.mock.calls[1][5];
		expect(instrumentation?.toolCallInterceptor).toBe(session.interceptor);
		expect(instrumentation?.configureToolAdditionalData).toBeInstanceOf(Function);
		expect(reconstructionService.reconstructFromAgentEntity.mock.calls[0][5]).toBeUndefined();
	});

	it('defers closing an expired runtime until its active lease is released', async () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
			const { service, agentRepository, reconstructionService } = makeService();
			const expiredRuntime = makeRuntime();
			const freshRuntime = makeRuntime();

			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity
				.mockResolvedValueOnce(expiredRuntime)
				.mockResolvedValueOnce(freshRuntime);

			const leasedRuntime = await service.getRuntime({ agentId, projectId });
			vi.setSystemTime(Date.now() + 30 * 60 * 1000 + 1);
			const result = await service.getRuntime({ agentId, projectId });

			expect(expiredRuntime.agent.close).not.toHaveBeenCalled();
			expect(result.agent).toBe(freshRuntime.agent);

			service.releaseRuntimeLease(leasedRuntime.agent);
			expect(expiredRuntime.agent.close).toHaveBeenCalledOnce();
		} finally {
			vi.useRealTimers();
		}
	});

	it('keeps an actively accessed runtime cached past the absolute TTL and still evicts idle ones', async () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
			const { service, agentRepository, reconstructionService } = makeService();
			const runtime = makeRuntime();
			const rebuiltRuntime = makeRuntime();

			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity
				.mockResolvedValueOnce(runtime)
				.mockResolvedValueOnce(rebuiltRuntime);

			await service.getRuntime({ agentId, projectId });

			// Access at t+20min slides the 30min TTL forward.
			vi.setSystemTime(Date.now() + 20 * 60 * 1000);
			await service.getRuntime({ agentId, projectId });

			// t+40min — past the original t+30min deadline, still cached thanks to the slide.
			vi.setSystemTime(Date.now() + 20 * 60 * 1000);
			const stillCached = await service.getRuntime({ agentId, projectId });
			expect(stillCached.agent).toBe(runtime.agent);
			expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(1);

			// 30min without any access — evicted and reconstructed on next request.
			vi.setSystemTime(Date.now() + 30 * 60 * 1000 + 1);
			const fresh = await service.getRuntime({ agentId, projectId });
			expect(fresh.agent).toBe(rebuiltRuntime.agent);
			expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('re-checks baked-in tool access after the debounce window and rebuilds when a grant is revoked', async () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
			const { service, agentRepository, reconstructionService } = makeService();
			const user = mock<User>({ id: 'user-a' });
			const snapshot = { credentialIds: ['cred-1'], workflowIds: ['wf-1'] };
			const originalRuntime = { ...makeRuntime(), userToolAccessSnapshot: snapshot };
			const rebuiltRuntime = makeRuntime();

			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity
				.mockResolvedValueOnce(originalRuntime)
				.mockResolvedValueOnce(rebuiltRuntime);
			reconstructionService.userStillHasToolAccess.mockResolvedValue(true);

			const first = await service.getRuntime({ agentId, projectId, user });
			service.releaseRuntimeLease(first.agent);

			// Inside the debounce window: served without any re-check.
			vi.setSystemTime(Date.now() + 30 * 1000);
			const second = await service.getRuntime({ agentId, projectId, user });
			service.releaseRuntimeLease(second.agent);
			expect(second.agent).toBe(originalRuntime.agent);
			expect(reconstructionService.userStillHasToolAccess).not.toHaveBeenCalled();

			// Past the window with grants intact: re-checked, same instance kept.
			vi.setSystemTime(Date.now() + 2 * 60 * 1000);
			const third = await service.getRuntime({ agentId, projectId, user });
			service.releaseRuntimeLease(third.agent);
			expect(reconstructionService.userStillHasToolAccess).toHaveBeenCalledWith(
				snapshot,
				projectId,
				user,
			);
			expect(third.agent).toBe(originalRuntime.agent);

			// Grant revoked: the next re-check retires the runtime and rebuilds it.
			reconstructionService.userStillHasToolAccess.mockResolvedValue(false);
			vi.setSystemTime(Date.now() + 2 * 60 * 1000);
			const fourth = await service.getRuntime({ agentId, projectId, user });

			expect(fourth.agent).toBe(rebuiltRuntime.agent);
			expect(originalRuntime.agent.close).toHaveBeenCalledOnce();
			expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('keeps the cached runtime when a tool-access re-check fails and retries after the debounce window', async () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
			const { service, agentRepository, reconstructionService } = makeService();
			const user = mock<User>({ id: 'user-a' });
			const runtime = {
				...makeRuntime(),
				userToolAccessSnapshot: { credentialIds: ['cred-1'], workflowIds: ['wf-1'] },
			};

			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);
			reconstructionService.userStillHasToolAccess.mockRejectedValue(
				new Error('database unavailable'),
			);

			const initial = await service.getRuntime({ agentId, projectId, user });
			service.releaseRuntimeLease(initial.agent);
			vi.setSystemTime(Date.now() + 2 * 60 * 1000);

			const afterFailedRecheck = await service.getRuntime({ agentId, projectId, user });
			service.releaseRuntimeLease(afterFailedRecheck.agent);

			expect(afterFailedRecheck).toBe(initial);
			expect(afterFailedRecheck.agent).toBe(runtime.agent);
			expect(runtime.agent.close).not.toHaveBeenCalled();
			expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledOnce();

			const withinDebounceWindow = await service.getRuntime({ agentId, projectId, user });
			service.releaseRuntimeLease(withinDebounceWindow.agent);
			expect(reconstructionService.userStillHasToolAccess).toHaveBeenCalledOnce();

			reconstructionService.userStillHasToolAccess.mockResolvedValue(true);
			vi.setSystemTime(Date.now() + 2 * 60 * 1000);
			const afterRetry = await service.getRuntime({ agentId, projectId, user });
			service.releaseRuntimeLease(afterRetry.agent);

			expect(afterRetry).toBe(initial);
			expect(reconstructionService.userStillHasToolAccess).toHaveBeenCalledTimes(2);
			expect(runtime.agent.close).not.toHaveBeenCalled();
			expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledOnce();
		} finally {
			vi.useRealTimers();
		}
	});

	it('shares an in-flight tool-access re-check across concurrent cache hits', async () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
			const { service, agentRepository, reconstructionService } = makeService();
			const user = mock<User>({ id: 'user-a' });
			const runtime = {
				...makeRuntime(),
				userToolAccessSnapshot: { credentialIds: ['cred-1'], workflowIds: ['wf-1'] },
			};
			let resolveAccessCheck: (stillGranted: boolean) => void = () => {};
			const pendingAccessCheck = new Promise<boolean>((resolve) => {
				resolveAccessCheck = resolve;
			});

			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);
			reconstructionService.userStillHasToolAccess.mockReturnValue(pendingAccessCheck);

			const initial = await service.getRuntime({ agentId, projectId, user });
			service.releaseRuntimeLease(initial.agent);
			vi.setSystemTime(Date.now() + 2 * 60 * 1000);

			const first = service.getRuntime({ agentId, projectId, user });
			const second = service.getRuntime({ agentId, projectId, user });

			await vi.waitFor(() => {
				expect(reconstructionService.userStillHasToolAccess).toHaveBeenCalledOnce();
			});
			resolveAccessCheck(true);
			const [firstRuntime, secondRuntime] = await Promise.all([first, second]);

			expect(firstRuntime).toBe(secondRuntime);
			expect(firstRuntime.agent).toBe(runtime.agent);
			service.releaseRuntimeLease(firstRuntime.agent);
			service.releaseRuntimeLease(secondRuntime.agent);
		} finally {
			vi.useRealTimers();
		}
	});

	it('keeps the preview runtime separate and flags it for reconstruction', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const agent = makeAgent();
		const plainRuntime = makeRuntime();
		const previewRuntime = makeRuntime();

		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity
			.mockResolvedValueOnce(plainRuntime)
			.mockResolvedValueOnce(previewRuntime);

		const plain = await service.getRuntime({ agentId, projectId });
		const preview = await service.getRuntime({ agentId, projectId, previewChat: true });

		expect(plain.agent).toBe(plainRuntime.agent);
		expect(preview.agent).toBe(previewRuntime.agent);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(2);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenNthCalledWith(
			2,
			storedRunSource(agent),
			expect.anything(),
			'test',
			undefined,
			undefined,
			undefined,
			'manual',
			undefined,
			{ previewChat: true, goalBasedFlags: defaultGoalBasedFlags },
		);
	});

	describe('safe testing flag', () => {
		const user = { id: 'user-1' } as User;
		const reconstructOptions = (
			reconstruct: AgentRuntimeReconstructionService['reconstructFromAgentEntity'],
			call: number,
		) => vi.mocked(reconstruct).mock.calls[call][8];

		it('builds the preview runtime with the safe testing flag of the user', async () => {
			const { service, agentRepository, reconstructionService, safeTestingFlagGate } =
				makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());
			safeTestingFlagGate.isEnabled.mockResolvedValue(true);

			await service.getRuntime({ agentId, projectId, previewChat: true, user });

			expect(safeTestingFlagGate.isEnabled).toHaveBeenCalledWith(user);
			expect(reconstructOptions(reconstructionService.reconstructFromAgentEntity, 0)).toMatchObject(
				{ previewChat: true, safeTestingEnabled: true },
			);
		});

		it('builds a new preview runtime when the flag changes', async () => {
			const { service, agentRepository, reconstructionService, safeTestingFlagGate } =
				makeService();
			const guardedRuntime = makeRuntime();
			const plainRuntime = makeRuntime();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity
				.mockResolvedValueOnce(guardedRuntime)
				.mockResolvedValueOnce(plainRuntime);
			safeTestingFlagGate.isEnabled.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

			const first = await service.getRuntime({ agentId, projectId, previewChat: true, user });
			const second = await service.getRuntime({ agentId, projectId, previewChat: true, user });

			expect(first.agent).toBe(guardedRuntime.agent);
			expect(second.agent).toBe(plainRuntime.agent);
			expect(reconstructOptions(reconstructionService.reconstructFromAgentEntity, 1)).toMatchObject(
				{ safeTestingEnabled: false },
			);
		});

		it('uses the flag value of the caller and does not read the flag again', async () => {
			const { service, agentRepository, reconstructionService, safeTestingFlagGate } =
				makeService();
			const guardedRuntime = makeRuntime();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(guardedRuntime);
			// The flag reads as off now, as when a PostHog request fails.
			safeTestingFlagGate.isEnabled.mockResolvedValue(false);
			const params = { agentId, projectId, previewChat: true, user, safeTestingEnabled: true };

			const first = await service.getRuntime(params);
			const second = await service.getRuntime(params);

			expect(safeTestingFlagGate.isEnabled).not.toHaveBeenCalled();
			expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(1);
			expect(reconstructOptions(reconstructionService.reconstructFromAgentEntity, 0)).toMatchObject(
				{ previewChat: true, safeTestingEnabled: true },
			);
			expect(first.agent).toBe(guardedRuntime.agent);
			expect(second.agent).toBe(guardedRuntime.agent);
		});

		it('does not read the flag outside the preview chat', async () => {
			const { service, agentRepository, reconstructionService, safeTestingFlagGate } =
				makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());

			await service.getRuntime({ agentId, projectId, user });
			await service.getRuntime({ agentId, projectId, previewChat: true });

			expect(safeTestingFlagGate.isEnabled).not.toHaveBeenCalled();
			for (const call of [0, 1]) {
				expect(
					reconstructOptions(reconstructionService.reconstructFromAgentEntity, call),
				).not.toHaveProperty('safeTestingEnabled');
			}
		});
	});

	it('keeps draft runtimes separate by integration type', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const agent = makeAgent();
		const chatRuntime = makeRuntime();
		const n8nChatRuntime = makeRuntime();

		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity
			.mockResolvedValueOnce(chatRuntime)
			.mockResolvedValueOnce(n8nChatRuntime);

		const first = await service.getRuntime({ agentId, projectId });
		const second = await service.getRuntime({
			agentId,
			projectId,
			integrationType: 'n8n_chat',
		});

		expect(first.agent).toBe(chatRuntime.agent);
		expect(second.agent).toBe(n8nChatRuntime.agent);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(2);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenNthCalledWith(
			2,
			storedRunSource(agent),
			expect.anything(),
			'test',
			'n8n_chat',
			undefined,
			undefined,
			'manual',
			undefined,
			{ goalBasedFlags: defaultGoalBasedFlags },
		);
	});

	it('keys draft runtimes by user id so different users get separate runtimes, reused per user', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const agent = makeAgent();
		const userARuntime = makeRuntime();
		const userBRuntime = makeRuntime();
		const userA = mock<User>({ id: 'user-a' });
		const userB = mock<User>({ id: 'user-b' });

		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity
			.mockResolvedValueOnce(userARuntime)
			.mockResolvedValueOnce(userBRuntime);

		const forUserA = await service.getRuntime({ agentId, projectId, user: userA });
		const forUserAAgain = await service.getRuntime({ agentId, projectId, user: userA });
		const forUserB = await service.getRuntime({ agentId, projectId, user: userB });

		expect(forUserA.agent).toBe(userARuntime.agent);
		expect(forUserAAgain.agent).toBe(userARuntime.agent);
		expect(forUserB.agent).toBe(userBRuntime.agent);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(2);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenNthCalledWith(
			1,
			storedRunSource(agent),
			expect.anything(),
			'test',
			undefined,
			userA,
			undefined,
			'manual',
			undefined,
			{ goalBasedFlags: defaultGoalBasedFlags },
		);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenNthCalledWith(
			2,
			storedRunSource(agent),
			expect.anything(),
			'test',
			undefined,
			userB,
			undefined,
			'manual',
			undefined,
			{ goalBasedFlags: defaultGoalBasedFlags },
		);
	});

	it('reuses an attached runtime for the same principal and isolates different principals', async () => {
		const { service, agentRepository, reconstructionService } = makeService({
			sandboxEnabled: true,
		});
		const agent = makeAgent();
		const firstRuntime = makeRuntime();
		const secondRuntime = makeRuntime();
		const firstPrincipal = hashAgentSandboxPrincipal({ type: 'n8n-user', userId: 'user-a' });
		const secondPrincipal = hashAgentSandboxPrincipal({ type: 'n8n-user', userId: 'user-b' });

		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity
			.mockResolvedValueOnce(firstRuntime)
			.mockResolvedValueOnce(secondRuntime);

		const first = await service.getRuntime({
			agentId,
			projectId,
			sandboxPrincipalHash: firstPrincipal,
		});
		const repeated = await service.getRuntime({
			agentId,
			projectId,
			sandboxPrincipalHash: firstPrincipal,
		});
		const second = await service.getRuntime({
			agentId,
			projectId,
			sandboxPrincipalHash: secondPrincipal,
		});

		expect(repeated).toBe(first);
		expect(second).not.toBe(first);
		expect(
			reconstructionService.reconstructFromAgentEntity.mock.calls.map((call) => call[7]),
		).toEqual([firstPrincipal, secondPrincipal]);
	});

	it('requires a principal when sandbox workspaces are enabled', async () => {
		const enabled = makeService({ sandboxEnabled: true });
		await expect(enabled.service.getRuntime({ agentId, projectId })).rejects.toThrow(
			'workspace scope is missing',
		);
	});

	it('shares an in-flight runtime reconstruction for concurrent cache misses', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const agent = makeAgent();
		const runtime = makeRuntime();
		let resolveRuntime: (runtime: ReturnType<typeof makeRuntime>) => void = () => {};
		const pendingRuntime = new Promise<ReturnType<typeof makeRuntime>>((resolve) => {
			resolveRuntime = resolve;
		});

		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity.mockReturnValue(pendingRuntime);

		const first = service.getRuntime({ agentId, projectId });
		const second = service.getRuntime({ agentId, projectId });

		await vi.waitFor(() =>
			expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(1),
		);

		resolveRuntime(runtime);
		const [firstRuntime, secondRuntime] = await Promise.all([first, second]);

		expect(firstRuntime).toBe(secondRuntime);
		expect(firstRuntime.agent).toBe(runtime.agent);
	});

	it('clears failed in-flight runtime reconstructions so a later request can retry', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const agent = makeAgent();
		const runtime = makeRuntime();

		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity
			.mockRejectedValueOnce(new Error('compile failed'))
			.mockResolvedValueOnce(runtime);

		await expect(
			Promise.all([
				service.getRuntime({ agentId, projectId }),
				service.getRuntime({ agentId, projectId }),
			]),
		).rejects.toThrow('compile failed');

		await expect(service.getRuntime({ agentId, projectId })).resolves.toEqual(
			expect.objectContaining({ agent: runtime.agent }),
		);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(2);
	});

	it('drops invalidated in-flight reconstructions so stale runtimes are not cached', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const agent = makeAgent();
		const staleRuntime = makeRuntime();
		const freshRuntime = makeRuntime();
		let resolveStaleRuntime: (runtime: ReturnType<typeof makeRuntime>) => void = () => {};
		const staleRuntimeInitialization = new Promise<ReturnType<typeof makeRuntime>>((resolve) => {
			resolveStaleRuntime = resolve;
		});

		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity
			.mockReturnValueOnce(staleRuntimeInitialization)
			.mockResolvedValueOnce(freshRuntime);

		const staleRequest = service.getRuntime({ agentId, projectId });
		await Promise.resolve();

		service.clearRuntimes(agentId);

		await expect(service.getRuntime({ agentId, projectId })).resolves.toEqual(
			expect.objectContaining({ agent: freshRuntime.agent }),
		);

		resolveStaleRuntime(staleRuntime);
		await expect(staleRequest).rejects.toThrow(
			`Agent ${agentId} runtime initialization was invalidated`,
		);
		expect(staleRuntime.agent.close).toHaveBeenCalled();
		await expect(service.getRuntime({ agentId, projectId })).resolves.toEqual(
			expect.objectContaining({ agent: freshRuntime.agent }),
		);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(2);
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

			const runtime = await service.getRuntime({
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
				service.getRuntime({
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

			const runtime = await service.getRuntime({ agentId, projectId });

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
		const runtime = makeRuntime();

		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({ activeVersion: activeVersion as unknown as Agent['activeVersion'] }),
		);
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);

		await service.getRuntime({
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

		await service.getRuntime({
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
			await service.getRuntime({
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
		await expect(service.getRuntime({ agentId, projectId })).rejects.toThrow(
			`Agent ${agentId} not found`,
		);

		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		await expect(
			service.getRuntime({ agentId, projectId, usePublishedVersion: true }),
		).rejects.toThrow(OperationalError);
	});

	it('clears matching runtimes, closes them, and broadcasts the change to other processes', async () => {
		const { service, agentRepository, publisher, reconstructionService } = makeService();
		const runtime = makeRuntime();

		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);
		await service.getRuntime({ agentId, projectId });
		service.releaseRuntimeLease(runtime.agent);

		service.clearRuntimes(agentId);

		expect(runtime.agent.close).toHaveBeenCalled();
		await vi.waitFor(() =>
			expect(publisher.publishCommand).toHaveBeenCalledWith({
				command: 'agent-config-changed',
				payload: { agentId },
			}),
		);
		expect(agentRepository.bumpRuntimeRevision).toHaveBeenCalledWith(agentId);
	});

	it('still broadcasts when the revision bump fails', async () => {
		const { service, agentRepository, publisher } = makeService();
		agentRepository.bumpRuntimeRevision.mockRejectedValue(new Error('db down'));

		service.clearRuntimes(agentId);

		await vi.waitFor(() => expect(publisher.publishCommand).toHaveBeenCalled());
	});

	it('rebuilds when another process advanced the revision and its message was lost', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const stale = makeRuntime();
		const fresh = makeRuntime();
		agentRepository.findByIdAndProjectId
			.mockResolvedValueOnce(makeAgent())
			.mockResolvedValueOnce(makeAgent({ runtimeRevision: 1 }));
		reconstructionService.reconstructFromAgentEntity
			.mockResolvedValueOnce(stale)
			.mockResolvedValueOnce(fresh);

		const first = await service.getRuntime({ agentId, projectId });
		service.releaseRuntimeLease(first.agent);
		// No `agent-config-changed` reaches this process. Only the row changed.
		agentRepository.findRuntimeRevision.mockResolvedValue(1);

		const second = await service.getRuntime({ agentId, projectId });
		expect(second.agent).toBe(fresh.agent);
		expect(stale.agent.close).toHaveBeenCalled();

		const third = await service.getRuntime({ agentId, projectId });
		expect(third).toBe(second);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(2);
	});

	it('serves the cached runtime when the revision read fails', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());

		const first = await service.getRuntime({ agentId, projectId });
		agentRepository.findRuntimeRevision.mockRejectedValue(new Error('db down'));
		const second = await service.getRuntime({ agentId, projectId });

		expect(second).toBe(first);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(1);
	});

	it('handles peer cache invalidation without rebroadcasting', () => {
		const { service, publisher } = makeService();

		service.handleAgentConfigChanged({ agentId });

		expect(publisher.publishCommand).not.toHaveBeenCalled();
	});

	it('separates cached runtimes independently per goal-based flag and forwards resolved flags', async () => {
		const { service, agentRepository, reconstructionService, goalBasedFlags } = makeService();
		const controlRuntime = makeRuntime();
		const plansOnlyRuntime = makeRuntime();
		const bothRuntime = makeRuntime();

		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity
			.mockResolvedValueOnce(controlRuntime)
			.mockResolvedValueOnce(plansOnlyRuntime)
			.mockResolvedValueOnce(bothRuntime);

		const offFlags = { planToolsEnabled: false, backgroundTasksEnabled: false };
		const plansOnlyFlags = { planToolsEnabled: true, backgroundTasksEnabled: false };
		const bothFlags = { planToolsEnabled: true, backgroundTasksEnabled: true };

		goalBasedFlags.resolveFlags.mockResolvedValueOnce(offFlags);
		const first = await service.getRuntime({ agentId, projectId });
		service.releaseRuntimeLease(first.agent);

		goalBasedFlags.resolveFlags.mockResolvedValueOnce(plansOnlyFlags);
		const second = await service.getRuntime({ agentId, projectId });
		service.releaseRuntimeLease(second.agent);

		goalBasedFlags.resolveFlags.mockResolvedValueOnce(bothFlags);
		const third = await service.getRuntime({ agentId, projectId });
		service.releaseRuntimeLease(third.agent);

		expect(first.agent).toBe(controlRuntime.agent);
		expect(second.agent).toBe(plansOnlyRuntime.agent);
		expect(third.agent).toBe(bothRuntime.agent);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(3);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenNthCalledWith(
			2,
			expect.anything(),
			expect.anything(),
			expect.anything(),
			undefined,
			undefined,
			undefined,
			expect.anything(),
			undefined,
			expect.objectContaining({ goalBasedFlags: plansOnlyFlags }),
		);
		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenNthCalledWith(
			3,
			expect.anything(),
			expect.anything(),
			expect.anything(),
			undefined,
			undefined,
			undefined,
			expect.anything(),
			undefined,
			expect.objectContaining({ goalBasedFlags: bothFlags }),
		);
	});
});

describe('AgentRuntimeCacheService model override', () => {
	const override = { model: 'openai/gpt-4o', credential: 'cred-1' };

	async function build(params: Array<{ model: string; credential: string } | undefined>) {
		const { service, agentRepository, reconstructionService } = makeService();
		const agent = makeAgent();
		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		reconstructionService.reconstructFromAgentEntity.mockImplementation(async () => makeRuntime());
		for (const modelOverride of params) {
			await service.getRuntime({ agentId, projectId, modelOverride });
		}
		return { agent, reconstructionService };
	}

	it('reuses the runtime of an equal override', async () => {
		const { reconstructionService } = await build([override, { ...override }]);

		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(1);
	});

	it('builds a runtime for each model', async () => {
		const { reconstructionService } = await build([
			override,
			{ model: 'anthropic/claude-sonnet-4', credential: 'cred-2' },
		]);

		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(2);
	});

	it('builds another runtime for the same model with another credential', async () => {
		const { reconstructionService } = await build([
			override,
			{ ...override, credential: 'cred-9' },
		]);

		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(2);
	});

	it('does not share a runtime between a run with an override and a run without', async () => {
		const { reconstructionService } = await build([undefined, override, undefined, override]);

		expect(reconstructionService.reconstructFromAgentEntity).toHaveBeenCalledTimes(2);
	});

	it('builds the runtime from the override and leaves the agent unchanged', async () => {
		const { agent, reconstructionService } = await build([override]);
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
});
