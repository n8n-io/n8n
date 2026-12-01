import type { CommandResult, WorkspaceFilesystem, WorkspaceSandbox } from '@n8n/agents/sandbox';
import type { Logger } from '@n8n/backend-common';
import type { AgentsConfig } from '@n8n/config';
import { mock } from 'vitest-mock-extended';
import type { InstanceSettings } from 'n8n-core';

import type { KnowledgeConsumerScope } from '@/modules/knowledge/knowledge-consumer-scope';
import type { KnowledgeRetrievalService } from '@/modules/knowledge/retrieval/knowledge-retrieval.service';
import type { SandboxSettingsService } from '@/services/sandbox-settings.service';

import type { Agent, ProjectAgent, ProjectScoped } from '../entities/agent.entity';
import type { AgentRuntimeCacheService } from '../agent-runtime-cache.service';
import {
	type AgentSandboxRuntime,
	AgentSandboxRuntimeService,
} from '../agent-sandbox-runtime.service';
import { AgentKnowledgeSandboxProvider } from '../knowledge-sandbox-provider.adapter';
import type { AgentRepository } from '../repositories/agent.repository';

const { createSandboxMock, createFilesystemMock } = vi.hoisted(() => ({
	createSandboxMock: vi.fn(),
	createFilesystemMock: vi.fn(),
}));

vi.mock('@n8n/agents/sandbox', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/agents/sandbox')>()),
	createSandbox: createSandboxMock,
	createFilesystem: createFilesystemMock,
}));

const scope: KnowledgeConsumerScope = { kind: 'agent', projectId: 'project-1', agentId: 'agent-1' };

function makeProvider(runtimeService: AgentSandboxRuntimeService) {
	const agentRepository = mock<AgentRepository>();
	const runtimeCacheService = mock<AgentRuntimeCacheService>();
	const knowledgeRetrievalService = mock<KnowledgeRetrievalService>();
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);

	return {
		provider: new AgentKnowledgeSandboxProvider(
			runtimeService,
			agentRepository,
			runtimeCacheService,
			knowledgeRetrievalService,
			logger,
		),
		agentRepository,
		runtimeCacheService,
		knowledgeRetrievalService,
		logger,
	};
}

describe('AgentKnowledgeSandboxProvider', () => {
	describe('delegation', () => {
		let runtimeService: ReturnType<typeof mock<AgentSandboxRuntimeService>>;
		let provider: AgentKnowledgeSandboxProvider;

		beforeEach(() => {
			runtimeService = mock<AgentSandboxRuntimeService>();
			({ provider } = makeProvider(runtimeService));
		});

		it('asserts the sandbox configuration for the project and agent of the scope', () => {
			provider.assertConfiguration(scope);

			expect(runtimeService.assertSandboxConfiguration).toHaveBeenCalledWith(
				'project-1',
				'agent-1',
			);
		});

		it('acquires the knowledge sandbox of the scope and returns the runtime handle untouched', async () => {
			const runtime = mock<AgentSandboxRuntime>({
				provider: 'daytona',
				cacheKey: 'daytona:knowledge:sandbox-1',
			});
			runtimeService.acquireKnowledgeSandbox.mockResolvedValue(runtime);

			await expect(provider.acquire(scope)).resolves.toBe(runtime);
			expect(runtimeService.acquireKnowledgeSandbox).toHaveBeenCalledWith('project-1', 'agent-1');
		});

		it('runs a command in the given sandbox with the given timeout', async () => {
			const sandbox = mock<WorkspaceSandbox>();
			const result = mock<CommandResult>({ exitCode: 0, stdout: 'ok' });
			runtimeService.executeSandboxCommand.mockResolvedValue(result);

			await expect(provider.executeCommand(sandbox, 'cat manifest', 120_000)).resolves.toBe(result);
			expect(runtimeService.executeSandboxCommand).toHaveBeenCalledWith(
				sandbox,
				'cat manifest',
				120_000,
			);
		});

		it('warms the knowledge sandbox of the scope', async () => {
			await provider.warm(scope);

			expect(runtimeService.warmKnowledgeSandbox).toHaveBeenCalledWith('project-1', 'agent-1');
		});

		it('destroys the knowledge sandbox of the scope', async () => {
			await provider.destroy(scope);

			expect(runtimeService.destroyKnowledgeSandbox).toHaveBeenCalledWith('project-1', 'agent-1');
		});
	});

	describe('refreshAgents', () => {
		type AgentProject = ProjectScoped<Pick<Agent, 'id' | 'projectId'>>;
		const agents: AgentProject[] = [
			{ id: 'agent-1', projectId: 'project-1' },
			{ id: 'agent-2', projectId: 'project-2' },
		];

		it('clears the runtimes of every agent, then checks the sandbox of each agent that still exists, one after another', async () => {
			const { provider, agentRepository, runtimeCacheService, knowledgeRetrievalService } =
				makeProvider(mock<AgentSandboxRuntimeService>());
			agentRepository.findProjectIdsByIds.mockResolvedValue(agents);
			const calls: string[] = [];
			runtimeCacheService.clearRuntimes.mockImplementation((agentId) => {
				calls.push(`clear:${agentId}`);
			});
			knowledgeRetrievalService.destroySandboxWithoutFiles.mockImplementation(
				async ({ agentId }) => {
					calls.push(`sandbox:${agentId}:start`);
					await new Promise((resolve) => setImmediate(resolve));
					calls.push(`sandbox:${agentId}:done`);
				},
			);

			await provider.refreshAgents(['agent-1', 'agent-2', 'agent-gone']);

			expect(agentRepository.findProjectIdsByIds).toHaveBeenCalledWith([
				'agent-1',
				'agent-2',
				'agent-gone',
			]);
			await vi.waitFor(() =>
				expect(knowledgeRetrievalService.destroySandboxWithoutFiles).toHaveBeenCalledTimes(2),
			);
			expect(knowledgeRetrievalService.destroySandboxWithoutFiles).toHaveBeenCalledWith({
				kind: 'agent',
				projectId: 'project-1',
				agentId: 'agent-1',
			});
			expect(knowledgeRetrievalService.destroySandboxWithoutFiles).toHaveBeenCalledWith({
				kind: 'agent',
				projectId: 'project-2',
				agentId: 'agent-2',
			});
			await vi.waitFor(() =>
				expect(calls).toEqual([
					'clear:agent-1',
					'clear:agent-2',
					'clear:agent-gone',
					'sandbox:agent-1:start',
					'sandbox:agent-1:done',
					'sandbox:agent-2:start',
					'sandbox:agent-2:done',
				]),
			);
		});

		it('resolves before the sandbox checks run, so a collection on many agents does not hold the request', async () => {
			const { provider, agentRepository, runtimeCacheService, knowledgeRetrievalService } =
				makeProvider(mock<AgentSandboxRuntimeService>());
			let releaseLookup: (found: AgentProject[]) => void = () => {};
			agentRepository.findProjectIdsByIds.mockReturnValue(
				new Promise((resolve) => {
					releaseLookup = resolve;
				}),
			);

			await expect(provider.refreshAgents(['agent-1'])).resolves.toBeUndefined();

			expect(runtimeCacheService.clearRuntimes).toHaveBeenCalledExactlyOnceWith('agent-1');
			expect(knowledgeRetrievalService.destroySandboxWithoutFiles).not.toHaveBeenCalled();

			releaseLookup(agents.slice(0, 1));

			await vi.waitFor(() =>
				expect(knowledgeRetrievalService.destroySandboxWithoutFiles).toHaveBeenCalledWith({
					kind: 'agent',
					projectId: 'project-1',
					agentId: 'agent-1',
				}),
			);
		});

		it('logs a failed sandbox check and still checks the agents after it, with the runtimes already cleared', async () => {
			const { provider, agentRepository, runtimeCacheService, knowledgeRetrievalService, logger } =
				makeProvider(mock<AgentSandboxRuntimeService>());
			agentRepository.findProjectIdsByIds.mockResolvedValue(agents);
			knowledgeRetrievalService.destroySandboxWithoutFiles.mockImplementation(
				async ({ agentId }) => {
					if (agentId === 'agent-1') throw new Error('database is locked');
				},
			);

			await expect(provider.refreshAgents(['agent-1', 'agent-2'])).resolves.toBeUndefined();

			expect(runtimeCacheService.clearRuntimes).toHaveBeenCalledTimes(2);
			await vi.waitFor(() =>
				expect(knowledgeRetrievalService.destroySandboxWithoutFiles).toHaveBeenCalledWith({
					kind: 'agent',
					projectId: 'project-2',
					agentId: 'agent-2',
				}),
			);
			expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
				'Failed to check the knowledge sandbox of a refreshed agent',
				{ agentId: 'agent-1', projectId: 'project-1', error: 'database is locked' },
			);
		});

		it('logs a failed agent lookup, with the runtimes already cleared', async () => {
			const { provider, agentRepository, runtimeCacheService, knowledgeRetrievalService, logger } =
				makeProvider(mock<AgentSandboxRuntimeService>());
			agentRepository.findProjectIdsByIds.mockRejectedValue(new Error('connection lost'));

			await expect(provider.refreshAgents(['agent-1'])).resolves.toBeUndefined();

			expect(runtimeCacheService.clearRuntimes).toHaveBeenCalledExactlyOnceWith('agent-1');
			await vi.waitFor(() =>
				expect(logger.warn).toHaveBeenCalledWith(
					'Failed to load the projects of refreshed agents',
					{
						agentIds: ['agent-1'],
						error: 'connection lost',
					},
				),
			);
			expect(knowledgeRetrievalService.destroySandboxWithoutFiles).not.toHaveBeenCalled();
		});
	});

	describe('sandbox identity', () => {
		// The restricted (egress: 'none') sandbox id of (instance-1, project-1, agent-1), pinned so a
		// scope change cannot silently orphan existing knowledge sandboxes.
		const knowledgeSandboxName = 'agent-kb-2aad0203-68a6-5485-bb9b-dd4e05f00e09';

		it('derives the same sandbox id from the scope as the runtime derives from the project and agent ids', async () => {
			const agentRepository = mock<AgentRepository>();
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				mock<ProjectAgent>({ id: 'agent-1', projectId: 'project-1' }),
			);
			const sandboxSettingsService = mock<SandboxSettingsService>();
			sandboxSettingsService.isAgentSandboxEnabled.mockReturnValue(true);
			sandboxSettingsService.getProvider.mockReturnValue('daytona');
			sandboxSettingsService.resolveDaytonaSandboxConfig.mockImplementation(
				async (_projectId, options) => ({
					...options,
					daytonaApiUrl: 'https://daytona.example',
					daytonaApiKey: 'test-key',
				}),
			);
			const sandbox = mock<WorkspaceSandbox & Required<Pick<WorkspaceSandbox, '_start'>>>({
				id: knowledgeSandboxName,
				provider: 'daytona',
			});
			sandbox._start.mockResolvedValue();
			createSandboxMock.mockResolvedValue(sandbox);
			createFilesystemMock.mockReturnValue(mock<WorkspaceFilesystem>());

			const { provider } = makeProvider(
				new AgentSandboxRuntimeService(
					{
						sandboxImage: 'daytonaio/sandbox:0.5.0',
						sandboxSnapshot: '',
						sandboxTimeout: 300_000,
						sandboxEphemeral: false,
						sandboxEgressPolicy: 'opt-out',
					} as AgentsConfig,
					mock<Logger>(),
					mock<InstanceSettings>({ instanceId: 'instance-1' }),
					agentRepository,
					sandboxSettingsService,
				),
			);

			const handle = await provider.acquire(scope);

			expect(createSandboxMock).toHaveBeenCalledWith(
				expect.objectContaining({
					provider: 'daytona',
					egress: 'none',
					id: knowledgeSandboxName,
					name: knowledgeSandboxName,
					labels: {
						'n8n-agents-knowledgebase': 'true',
						'n8n-project-id': 'project-1',
						'n8n-agent-id': 'agent-1',
						'n8n-agent-sandbox-kind': 'knowledge',
					},
				}),
				expect.anything(),
			);
			expect(handle.sandbox).toBe(sandbox);
		});
	});
});
