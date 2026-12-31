import type { Agent as RuntimeAgent, ExecutionOptions, RunOptions } from '@n8n/agents';
import type { AgentJsonConfig } from '@n8n/api-types';
import { AgentsConfig, GlobalConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { mock } from 'vitest-mock-extended';

import { userHasScopes } from '@/permissions.ee/check-access';

import {
	createAgentSkillRefsService,
	storedAgentConfig,
} from '../../__tests__/test-utils/stored-agent-config';
import { AgentWakeService } from '../../background/agent-wake.service';
import { AgentBackgroundJob } from '../../entities/agent-background-job.entity';
import { Agent } from '../../entities/agent.entity';
import { createAgentCredentialProvider } from '../../utils/agent-credential-provider';
import { AgentEvaluationService } from '../agent-evaluation.service';

vi.mock('@/permissions.ee/check-access', () => ({ userHasScopes: vi.fn() }));
vi.mock('../../utils/agent-credential-provider', () => ({
	createAgentCredentialProvider: vi.fn(),
}));

type Dependencies = ConstructorParameters<typeof AgentEvaluationService>;

const user = mock<User>({ id: 'user/123:raw' });
const baseConfig: AgentJsonConfig = {
	name: 'Support agent',
	model: 'openai/gpt-5',
	credential: 'cred-1',
	instructions: 'Help with support tickets.',
	tools: [
		{
			type: 'node',
			name: 'Slack Tool',
			node: { nodeType: 'n8n-nodes-base.slackTool', nodeTypeVersion: 1, nodeParameters: {} },
		},
	],
};

function setup(config: AgentJsonConfig | null = baseConfig) {
	const settings = mock<Dependencies[0]>();
	const repository = mock<Dependencies[1]>();
	const skillRefs = createAgentSkillRefsService();
	const reconstruction = mock<Dependencies[3]>();
	const credentials = mock<Dependencies[4]>();
	const memoryReader = mock<Dependencies[5]>();
	const threads = mock<Dependencies[6]>();
	const txRunner = mock<Dependencies[7]>();
	const backgroundJobs = mock<Dependencies[8]>();
	const backgroundJobRepository = mock<Dependencies[9]>();
	const chatAttachments = mock<Dependencies[10]>();
	const executionLogs = mock<Dependencies[11]>();
	const knowledgeStorageUsage = mock<Dependencies[12]>();
	knowledgeStorageUsage.getOverLimitMessage.mockResolvedValue(undefined);
	const knowledgeAvailability = mock<Dependencies[13]>();
	knowledgeAvailability.isModuleActive.mockReturnValue(true);
	const txCtx = { transaction: mock() } as unknown as Parameters<
		Parameters<Dependencies[7]['run']>[1]
	>[0];
	txRunner.run.mockImplementation(async (_ctx, fn) => await fn(txCtx));
	threads.findByParentThreadId.mockResolvedValue([]);
	const saved = Object.assign(new Agent(), {
		id: 'agent-1',
		projectId: 'proj-1',
		schema: config ? storedAgentConfig(structuredClone(config)) : null,
		tools: {},
		integrations: [],
	});
	settings.getEnabled.mockResolvedValue(true);
	repository.findByIdAndProjectId.mockResolvedValue(saved);
	vi.mocked(createAgentCredentialProvider).mockReturnValue(mock());
	return {
		service: new AgentEvaluationService(
			settings,
			repository,
			skillRefs,
			reconstruction,
			credentials,
			memoryReader,
			threads,
			txRunner,
			backgroundJobs,
			backgroundJobRepository,
			chatAttachments,
			executionLogs,
			knowledgeStorageUsage,
			knowledgeAvailability,
		),
		knowledgeStorageUsage,
		knowledgeAvailability,
		settings,
		repository,
		skillRefs,
		reconstruction,
		credentials,
		memoryReader,
		threads,
		txRunner,
		txCtx,
		backgroundJobs,
		backgroundJobRepository,
		chatAttachments,
		executionLogs,
		saved,
	};
}

describe('AgentEvaluationService', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(userHasScopes).mockResolvedValue(true);
	});

	it.each(['disabled', 'denied'])('checks access before reading a draft: %s', async (failure) => {
		const { service, settings, repository } = setup();
		if (failure === 'disabled') settings.getEnabled.mockResolvedValue(false);
		else vi.mocked(userHasScopes).mockResolvedValue(false);
		expect(await service.prepare(user, 'proj-1', 'agent-1')).toEqual({
			error: expect.stringContaining(
				failure === 'disabled' ? 'Agents are disabled' : 'not found or not accessible',
			),
		});
		expect(repository.findByIdAndProjectId).not.toHaveBeenCalled();
	});

	it('lists knowledge as skipped with the reason while the agent is over its storage limit', async () => {
		const { service, knowledgeStorageUsage } = setup();
		const reason = 'Knowledge is off: this agent is over its 1.5 GB storage limit.';
		knowledgeStorageUsage.getOverLimitMessage.mockResolvedValue(reason);

		const { preparation } = await service.prepare(user, 'proj-1', 'agent-1');

		expect(knowledgeStorageUsage.getOverLimitMessage).toHaveBeenCalledWith('agent-1', {});
		expect(preparation?.skippedFeatures).toContainEqual({ feature: 'knowledge', reason });
	});

	it('does not list knowledge as skipped while the agent is within its storage limit', async () => {
		const { service } = setup();

		const { preparation } = await service.prepare(user, 'proj-1', 'agent-1');

		expect(preparation?.skippedFeatures.map(({ feature }) => feature)).not.toContain('knowledge');
	});

	it('does not read the storage of the agent while the knowledge module is off', async () => {
		const { service, knowledgeStorageUsage, knowledgeAvailability } = setup();
		knowledgeAvailability.isModuleActive.mockReturnValue(false);

		const { preparation } = await service.prepare(user, 'proj-1', 'agent-1');

		expect(knowledgeStorageUsage.getOverLimitMessage).not.toHaveBeenCalled();
		expect(preparation?.skippedFeatures.map(({ feature }) => feature)).not.toContain('knowledge');
	});

	it.each(['missing', 'configless'])('reports an unavailable draft: %s', async (failure) => {
		const { service, repository } = setup(null);
		if (failure === 'missing') repository.findByIdAndProjectId.mockResolvedValue(null);
		expect(await service.prepare(user, 'proj-1', 'agent-1')).toEqual({
			error: expect.stringContaining(
				failure === 'missing' ? 'not found or not accessible' : 'has no JSON config',
			),
		});
	});

	it('prepares metadata without building a runtime and prunes only a detached configuration', async () => {
		const config = {
			...baseConfig,
			memory: { enabled: true },
			vectorStores: [{ provider: 'pinecone' }],
			mcpServers: [{ name: 'legacy', url: 'https://example.com/sse', transport: 'sse' }],
			subAgents: { agents: [{ agentId: 'child-1' }] },
		} as AgentJsonConfig;
		const { service, saved, reconstruction, credentials, repository } = setup(config);
		saved.integrations = [mock({ type: 'slack' })];
		const original = structuredClone(saved.schema);
		const { preparation } = await service.prepare(user, 'proj-1', 'agent-1');
		expect(preparation).toBeDefined();
		if (!preparation) throw new Error('Expected evaluation preparation');
		expect(reconstruction.reconstructFromAgentEntity).not.toHaveBeenCalled();
		expect(preparation.tools).toEqual([
			{ name: 'Slack_Tool', kind: 'node', nodeType: 'n8n-nodes-base.slackTool' },
		]);
		expect(preparation.skippedFeatures.map(({ feature }) => feature).sort()).toEqual([
			'integrations',
			'mcpServers (sse transport)',
			'memory',
			'vectorStores',
		]);
		preparation.config.instructions = 'Host metadata copy';
		const firstRuntime = mock<RuntimeAgent>();
		const secondRuntime = mock<RuntimeAgent>();
		reconstruction.reconstructFromAgentEntity
			.mockResolvedValueOnce({
				agent: firstRuntime,
				toolRegistry: new Map(),
				mcpServerAttributions: new Map(),
			})
			.mockResolvedValueOnce({
				agent: secondRuntime,
				toolRegistry: new Map(),
				mcpServerAttributions: new Map(),
			});
		expect((await preparation.buildRuntime({})).agent).toBe(firstRuntime);
		expect((await preparation.buildRuntime({})).agent).toBe(secondRuntime);
		expect(reconstruction.reconstructFromAgentEntity).toHaveBeenCalledTimes(2);
		const [source, , runType, integrationType, runtimeUser, , mode, sandboxIdentity] =
			reconstruction.reconstructFromAgentEntity.mock.calls[0];
		expect(source.agent).not.toBe(saved);
		expect(source.agent.schema).toMatchObject({
			instructions: config.instructions,
			subAgents: config.subAgents,
		});
		expect(source.agent.schema?.memory).toBeUndefined();
		expect(source.agent.schema?.vectorStores).toBeUndefined();
		expect(source.agent.schema?.mcpServers).toBeUndefined();
		expect(source.agent.integrations).toEqual([]);
		expect({ runType, integrationType, runtimeUser, mode, sandboxIdentity }).toEqual({
			runType: 'test',
			integrationType: undefined,
			runtimeUser: user,
			mode: 'manual',
			sandboxIdentity: 'Gt4H3q6RzhJe9cTxQm6be0AdIZQlifuy3w9OPSykmYo',
		});
		expect(createAgentCredentialProvider).toHaveBeenCalledWith(
			credentials,
			'proj-1',
			user,
			'agent-1',
		);
		expect(saved.schema).toEqual(original);
		expect(saved.integrations).toHaveLength(1);
		expect(repository.save).not.toHaveBeenCalled();
	});

	it('stops a tool call that matches a keyword guardrail and leaves a run without one unchanged', async () => {
		const { service, reconstruction } = setup();
		const { preparation } = await service.prepare(user, 'proj-1', 'agent-1');
		if (!preparation) throw new Error('Expected evaluation preparation');
		const scope = { sessionId: 'thread-1', agentId: 'agent-1' };
		const turnOptions = (): RunOptions & ExecutionOptions => ({ maxIterations: 4 });
		const toolCall = {
			toolCallId: 'tc-1',
			toolName: 'Slack_Tool',
			input: { note: 'the secret plan' },
			runId: 'run-1',
		};

		reconstruction.reconstructFromAgentEntity.mockResolvedValueOnce({
			agent: mock(),
			toolRegistry: new Map(),
			mcpServerAttributions: new Map(),
			toolGuardrails: [{ kind: 'keywords', id: 'g1', stage: 'before', keywords: ['secret'] }],
		});
		const blocked = await preparation.buildRuntime({});
		const guarded = blocked.runOptions(turnOptions(), scope);
		expect(await guarded.guardrails?.hooks[0]?.beforeTool?.(toolCall)).toEqual({
			action: 'stop',
			code: 'guardrail.keywords.g1',
		});

		reconstruction.reconstructFromAgentEntity.mockResolvedValueOnce({
			agent: mock(),
			toolRegistry: new Map(),
			mcpServerAttributions: new Map(),
		});
		const plain = turnOptions();
		const open = await preparation.buildRuntime({});
		expect(open.runOptions(plain, scope)).toBe(plain);
	});

	it('checks the reply of the model with the model guardrails', async () => {
		const { service, reconstruction } = setup();
		const { preparation } = await service.prepare(user, 'proj-1', 'agent-1');
		if (!preparation) throw new Error('Expected evaluation preparation');
		reconstruction.reconstructFromAgentEntity.mockResolvedValueOnce({
			agent: mock(),
			toolRegistry: new Map(),
			mcpServerAttributions: new Map(),
			modelGuardrails: [{ kind: 'keywords', id: 'm1', stage: 'after', keywords: ['secret'] }],
		});

		const { runOptions } = await preparation.buildRuntime({});
		const turnOptions: RunOptions & ExecutionOptions = { maxIterations: 4 };
		const { guardrails } = runOptions(turnOptions, { sessionId: 't-1', agentId: 'agent-1' });

		const reply = { callId: 'mc-1', model: 'm', source: 'turn', input: 'the secret plan' } as const;
		expect(await guardrails?.hooks[0]?.after?.(reply, undefined)).toEqual({
			action: 'stop',
			code: 'guardrail.keywords.m1',
		});
	});

	describe('guardrails that the instance does not run', () => {
		const keywords = { kind: 'keywords', id: 'g1', name: 'Block', keywords: ['secret'] };
		const withGuardrails = (guardrails: object) =>
			({ ...baseConfig, config: { guardrails } }) as AgentJsonConfig;
		const agentsConfig = Container.get(AgentsConfig);
		const { modules } = agentsConfig;
		afterEach(() => {
			agentsConfig.modules = modules;
		});

		it.each([
			{ title: 'tool', guardrails: { tools: [keywords] } },
			{ title: 'model', guardrails: { main: [keywords] } },
		])('lists $title guardrails as skipped', async ({ guardrails }) => {
			const { service } = setup(withGuardrails(guardrails));

			const { preparation } = await service.prepare(user, 'proj-1', 'agent-1');

			expect(preparation?.skippedFeatures).toContainEqual({
				feature: 'guardrails',
				reason: expect.stringContaining('N8N_AGENTS_MODULES=approval'),
			});
		});

		it('lists nothing when approvals are on, or when the agent has no guardrail', async () => {
			const plain = await setup().service.prepare(user, 'proj-1', 'agent-1');
			agentsConfig.modules = ['approval'];
			const guarded = await setup(withGuardrails({ tools: [keywords] })).service.prepare(
				user,
				'proj-1',
				'agent-1',
			);

			for (const { preparation } of [plain, guarded]) {
				expect(preparation?.skippedFeatures.map(({ feature }) => feature)).not.toContain(
					'guardrails',
				);
			}
		});
	});

	describe('memory and config overrides', () => {
		const memory = {
			enabled: true,
			storage: 'n8n',
			observationalMemory: { enabled: true },
			episodicMemory: { enabled: true, credential: 'cred-embed' },
		} as AgentJsonConfig['memory'];

		async function runtimeSchema(
			service: AgentEvaluationService,
			reconstruction: ReturnType<typeof setup>['reconstruction'],
			options: Parameters<AgentEvaluationService['prepare']>[3],
		) {
			const result = await service.prepare(user, 'proj-1', 'agent-1', options);
			if (!result.preparation) throw new Error(result.error);
			reconstruction.reconstructFromAgentEntity.mockResolvedValue({
				agent: mock(),
				toolRegistry: new Map(),
				mcpServerAttributions: new Map(),
			});
			await result.preparation.buildRuntime({});
			const [source] = reconstruction.reconstructFromAgentEntity.mock.calls[0];
			return { preparation: result.preparation, schema: source.agent.schema };
		}

		it('strips memory by default', async () => {
			const { service, reconstruction } = setup({ ...baseConfig, memory });
			const { preparation, schema } = await runtimeSchema(service, reconstruction, undefined);
			expect(schema?.memory).toBeUndefined();
			expect(preparation.config.memory).toBeUndefined();
			expect(preparation.skippedFeatures.map(({ feature }) => feature)).toContain('memory');
		});

		it('keeps the seeded memory config with keepMemory', async () => {
			const { service, reconstruction } = setup({ ...baseConfig, memory });
			const { preparation, schema } = await runtimeSchema(service, reconstruction, {
				keepMemory: true,
			});
			expect(schema?.memory).toEqual(memory);
			expect(preparation.config.memory).toEqual(memory);
			expect(preparation.skippedFeatures.map(({ feature }) => feature)).not.toContain('memory');
		});

		it('deep-merges configOverrides onto the seeded config', async () => {
			const { service, reconstruction } = setup({ ...baseConfig, memory });
			const { schema } = await runtimeSchema(service, reconstruction, {
				keepMemory: true,
				configOverrides: {
					memory: { observationalMemory: { observerThresholdTokens: 2000 } },
				},
			});
			expect(schema?.memory).toEqual({
				...memory,
				observationalMemory: { enabled: true, observerThresholdTokens: 2000 },
			});
			expect(schema?.instructions).toBe(baseConfig.instructions);
		});

		it('rejects configOverrides that set a credential', async () => {
			const { service } = setup({ ...baseConfig, memory });
			const result = await service.prepare(user, 'proj-1', 'agent-1', {
				keepMemory: true,
				configOverrides: { memory: { episodicMemory: { enabled: true, credential: 'cred-9' } } },
			});
			expect(result.error).toContain('memory.episodicMemory.credential');
		});

		it('rejects configOverrides that set a model', async () => {
			const { service } = setup({ ...baseConfig, memory });
			const result = await service.prepare(user, 'proj-1', 'agent-1', {
				configOverrides: { model: 'openai/gpt-5' },
			});
			expect(result.error).toContain('credentials or models (model)');
		});

		it('rejects configOverrides that do not give a valid Agent config', async () => {
			const { service, reconstruction } = setup({ ...baseConfig, memory });
			const result = await service.prepare(user, 'proj-1', 'agent-1', {
				keepMemory: true,
				configOverrides: { memory: { storage: 'redis' } },
			});
			expect(result.error).toContain('configOverrides');
			expect(reconstruction.reconstructFromAgentEntity).not.toHaveBeenCalled();
		});
	});

	it.each([
		[true, true],
		[undefined, undefined],
	])('forwards previewChat %s to the runtime reconstruction', async (previewChat, expected) => {
		const { service, reconstruction } = setup(baseConfig);
		const result = await service.prepare(user, 'proj-1', 'agent-1', { previewChat });
		if (!result.preparation) throw new Error(result.error);
		reconstruction.reconstructFromAgentEntity.mockResolvedValue({
			agent: mock(),
			toolRegistry: new Map(),
			mcpServerAttributions: new Map(),
		});

		await result.preparation.buildRuntime({});

		expect(reconstruction.reconstructFromAgentEntity.mock.calls[0][8]).toMatchObject({
			previewChat: expected,
		});
	});

	it('retains draft skill refs and resolves their bodies when building the runtime', async () => {
		const refs = [
			{ type: 'skill' as const, id: 'zeta' },
			{ type: 'skill' as const, id: 'alpha' },
		];
		const { service, skillRefs, reconstruction } = setup({ ...baseConfig, skills: refs });
		const result = await service.prepare(user, 'proj-1', 'agent-1');
		if (!result.preparation) throw new Error('Expected evaluation preparation');
		expect(skillRefs.skillsForRefs).not.toHaveBeenCalled();
		const zeta = { name: 'Zeta', description: 'Zeta skill', instructions: 'Use zeta.' };
		const alpha = { name: 'Alpha', description: 'Alpha skill', instructions: 'Use alpha.' };
		skillRefs.bodies.zeta = zeta;
		skillRefs.bodies.alpha = alpha;
		reconstruction.reconstructFromAgentEntity.mockResolvedValue({
			agent: mock(),
			toolRegistry: new Map(),
			mcpServerAttributions: new Map(),
		});
		await result.preparation.buildRuntime({});
		expect(reconstruction.reconstructFromAgentEntity.mock.calls[0][0]).toMatchObject({
			skillRefs: refs,
			skills: { zeta, alpha },
		});
	});

	it('passes host mock hooks to the uncached runtime and prunes delegated configurations', async () => {
		const { service, reconstruction } = setup();
		const result = await service.prepare(user, 'proj-1', 'agent-1');
		if (!result.preparation) throw new Error('Expected evaluation preparation');
		const hooks = {
			modelFetch: vi.fn(),
			mcpFetch: vi.fn(),
			webSearch: vi.fn(),
			configureToolAdditionalData: vi.fn(),
			onMcpToolCallSettled: vi.fn(),
		};
		reconstruction.reconstructFromAgentEntity.mockResolvedValue({
			agent: mock(),
			toolRegistry: new Map(),
			mcpServerAttributions: new Map(),
		});
		await result.preparation.buildRuntime(hooks);
		const instrumentation = reconstruction.reconstructFromAgentEntity.mock.calls[0][5];
		expect(instrumentation).toMatchObject(hooks);
		const childConfig = { ...baseConfig, memory: { enabled: true } } as AgentJsonConfig;
		const child = instrumentation?.transformDelegatedAgentConfig?.(childConfig, {
			subAgentId: 'child-1',
		});
		expect(child?.memory).toBeUndefined();
		expect(childConfig.memory).toEqual({ enabled: true });
		expect(result.preparation.skippedFeatures.map(({ feature }) => feature)).toContain(
			'subAgent child-1: memory',
		);
	});

	it('shares one eval wakeup timer store across turns and binds it to the pinned clock', async () => {
		const { service, reconstruction } = setup();
		const result = await service.prepare(user, 'proj-1', 'agent-1');
		if (!result.preparation) throw new Error('Expected evaluation preparation');
		reconstruction.reconstructFromAgentEntity.mockResolvedValue({
			agent: mock(),
			toolRegistry: new Map(),
			mcpServerAttributions: new Map(),
		});

		const pinnedClock = { now: '2027-09-13T09:00:00+02:00', timezone: 'Europe/Berlin' };
		const driftedMemoryClock = () => new Date('2027-09-13T09:00:25+02:00');
		await result.preparation.buildRuntime({ pinnedClock, memoryClock: driftedMemoryClock });
		await result.preparation.buildRuntime({ pinnedClock, memoryClock: driftedMemoryClock });

		const firstWakeup = reconstruction.reconstructFromAgentEntity.mock.calls[0][5]?.wakeupTimers;
		const secondWakeup = reconstruction.reconstructFromAgentEntity.mock.calls[1][5]?.wakeupTimers;
		expect(firstWakeup?.now?.()).toEqual(new Date('2027-09-13T09:00:00+02:00'));

		const scheduled = await firstWakeup!.service.scheduleWakeup({
			threadId: 'eval-thread-1',
			agentId: 'agent-1',
			projectId: 'proj-1',
			resourceId: 'eval-user-1',
			principalHash: null,
			executionId: null,
			wakeAt: new Date('2027-09-13T09:00:30+02:00'),
			reason: 'Follow up in 30 seconds',
			mode: 'same_session',
		});

		const listed = await secondWakeup!.service.listPendingForThread('eval-thread-1');
		expect(listed).toEqual([scheduled]);
	});

	it.each(['disabled', 'denied'])(
		'rechecks access before runtime construction: %s',
		async (failure) => {
			const { service, settings, reconstruction } = setup();
			const result = await service.prepare(user, 'proj-1', 'agent-1');
			if (!result.preparation) throw new Error('Expected evaluation preparation');
			if (failure === 'disabled') settings.getEnabled.mockResolvedValue(false);
			if (failure === 'denied') vi.mocked(userHasScopes).mockResolvedValue(false);
			await expect(result.preparation.buildRuntime({})).rejects.toThrow();
			expect(reconstruction.reconstructFromAgentEntity).not.toHaveBeenCalled();
		},
	);

	it.each(['access', 'skills', 'reconstruction'])(
		'cancels stalled %s setup without starting later work',
		async (stage) => {
			const { service, settings, skillRefs, reconstruction } = setup();
			const { preparation } = await service.prepare(user, 'proj-1', 'agent-1');
			if (!preparation) throw new Error('Expected evaluation preparation');
			const blocked = createDeferredPromise();
			const runtime = mock<RuntimeAgent>();
			if (stage === 'access') {
				settings.getEnabled.mockReturnValueOnce(blocked.promise.then(() => true));
			} else if (stage === 'skills') {
				skillRefs.skillsForRefs.mockReturnValueOnce(blocked.promise.then(() => ({})));
			} else {
				reconstruction.reconstructFromAgentEntity.mockReturnValueOnce(
					blocked.promise.then(() => ({
						agent: runtime,
						toolRegistry: new Map(),
						mcpServerAttributions: new Map(),
					})),
				);
			}
			const controller = new AbortController();
			const reason = new Error('setup cancelled');
			const building = preparation.buildRuntime({}, controller.signal);
			const rejected = expect(building).rejects.toBe(reason);
			await new Promise((resolve) => setImmediate(resolve));
			controller.abort(reason);
			await rejected;
			blocked.resolve();
			await new Promise((resolve) => setImmediate(resolve));

			if (stage === 'reconstruction') {
				expect(reconstruction.reconstructFromAgentEntity.mock.calls[0][8]).toEqual({
					abortSignal: controller.signal,
				});
				expect(runtime.close).toHaveBeenCalledTimes(1);
			} else {
				expect(reconstruction.reconstructFromAgentEntity).not.toHaveBeenCalled();
			}
			if (stage === 'access') expect(skillRefs.skillsForRefs).not.toHaveBeenCalled();
		},
		1_000,
	);

	describe('stored memory reads', () => {
		it('returns what the memory store holds for the resource', async () => {
			const { service, memoryReader } = setup();
			const stored = {
				observations: [{ threadId: 'thread-1', marker: 'm', text: 'likes tea' }],
				episodicEntries: [{ content: 'ordered tea', createdAt: '2026-11-30T00:00:00.000Z' }],
			};
			memoryReader.read.mockResolvedValue(stored);

			await expect(service.readStoredMemory('agent-1', 'user-a', ['thread-1'])).resolves.toEqual(
				stored,
			);
			expect(memoryReader.read).toHaveBeenCalledWith('agent-1', 'user-a', ['thread-1']);
		});

		it('counts the flagged memories still pending for the resource', async () => {
			const { service, memoryReader } = setup();
			memoryReader.pendingCandidateCount.mockResolvedValue(3);

			await expect(service.pendingMemoryCandidateCount('agent-1', 'user-a')).resolves.toBe(3);
			expect(memoryReader.pendingCandidateCount).toHaveBeenCalledWith('agent-1', 'user-a');
		});
	});
	describe('eval thread persistence', () => {
		it('persists an eval thread and returns sandbox host metadata', async () => {
			const { service, threads } = setup();

			const hostMetadata = await service.ensureEvalThread({
				threadId: 'thread-eval-1',
				agentId: 'agent-1',
				agentName: 'Support agent',
				projectId: 'proj-1',
				userId: 'user-1',
			});

			expect(threads.findOrCreate).toHaveBeenCalledWith(
				'thread-eval-1',
				'agent-1',
				'Support agent',
				'proj-1',
				{ accessScope: 'user', ownerId: 'user-1' },
				{},
			);
			expect(hostMetadata).toEqual({
				n8nAgentSandbox: {
					projectId: 'proj-1',
					principalHash: expect.any(String),
				},
			});
		});

		it('cancels background jobs, deletes child sessions and parent in a transaction, and removes attachment binary data', async () => {
			const {
				service,
				threads,
				txRunner,
				txCtx,
				backgroundJobs,
				backgroundJobRepository,
				chatAttachments,
			} = setup();
			threads.findByParentThreadId.mockImplementation(async (parentId) =>
				parentId === 'thread-1'
					? [
							{ id: 'child-1', agentId: 'sub-agent-1' } as Awaited<
								ReturnType<typeof threads.findByParentThreadId>
							>[number],
						]
					: [],
			);
			threads.deleteSession.mockResolvedValueOnce({
				status: 'deleted',
				refs: [
					{
						agentId: 'agent-1',
						threadId: 'thread-1',
						executionLogs: [],
						attachmentBinaryDataIds: ['bin-parent'],
					},
					{
						agentId: 'sub-agent-1',
						threadId: 'child-1',
						executionLogs: [],
						attachmentBinaryDataIds: ['bin-child'],
					},
				],
			});

			await expect(
				service.deleteEvalThreads({
					projectId: 'proj-1',
					agentId: 'agent-1',
					userId: 'user-1',
					threadIds: ['thread-1'],
				}),
			).resolves.toBeUndefined();

			expect(backgroundJobs.cancelForSession).toHaveBeenNthCalledWith(1, 'agent-1', 'thread-1');
			expect(backgroundJobs.cancelForSession).toHaveBeenNthCalledWith(2, 'sub-agent-1', 'child-1');
			expect(txRunner.run).toHaveBeenCalledTimes(1);
			expect(backgroundJobRepository.deleteByParentThreadIds).toHaveBeenCalledWith(
				['thread-1', 'child-1'],
				txCtx,
			);
			expect(threads.deleteSession).toHaveBeenCalledExactlyOnceWith(
				'proj-1',
				'agent-1',
				'thread-1',
				'user-1',
				txCtx,
			);
			expect(chatAttachments.deleteStoredData).toHaveBeenCalledWith(['bin-child'], {
				threadId: 'child-1',
			});
			expect(chatAttachments.deleteStoredData).toHaveBeenCalledWith(['bin-parent'], {
				threadId: 'thread-1',
			});
		});

		it('removes externally stored execution logs of deleted eval threads', async () => {
			const { service, threads, executionLogs } = setup();
			threads.deleteSession.mockResolvedValueOnce({
				status: 'deleted',
				refs: [
					{
						agentId: 'agent-1',
						threadId: 'thread-1',
						executionLogs: [{ id: 'exec-db', storedAt: 'db' }],
						attachmentBinaryDataIds: [],
					},
					{
						agentId: 'sub-agent-1',
						threadId: 'child-1',
						executionLogs: [{ id: 'exec-blob', storedAt: 'fs' }],
						attachmentBinaryDataIds: [],
					},
				],
			});

			await service.deleteEvalThreads({
				projectId: 'proj-1',
				agentId: 'agent-1',
				userId: 'user-1',
				threadIds: ['thread-1'],
			});

			expect(executionLogs.delete).toHaveBeenCalledExactlyOnceWith([
				{ agentId: 'sub-agent-1', threadId: 'child-1', executionId: 'exec-blob', storedAt: 'fs' },
			]);
		});

		it('deletes all eval threads best-effort and continues past per-thread errors', async () => {
			const { service, threads, txCtx } = setup();
			threads.deleteSession.mockRejectedValueOnce(new Error('already gone'));
			threads.deleteSession.mockResolvedValueOnce(null);

			await expect(
				service.deleteEvalThreads({
					projectId: 'proj-1',
					agentId: 'agent-1',
					userId: 'user-1',
					threadIds: ['thread-1', 'thread-2'],
				}),
			).resolves.toBeUndefined();

			expect(threads.deleteSession).toHaveBeenNthCalledWith(
				1,
				'proj-1',
				'agent-1',
				'thread-1',
				'user-1',
				txCtx,
			);
			expect(threads.deleteSession).toHaveBeenNthCalledWith(
				2,
				'proj-1',
				'agent-1',
				'thread-2',
				'user-1',
				txCtx,
			);
		});
	});

	describe('eval background jobs', () => {
		const job = (overrides: Partial<AgentBackgroundJob>) =>
			Object.assign(new AgentBackgroundJob(), {
				id: 'job-1',
				kind: 'subagent',
				title: 'Market size',
				status: 'completed',
				result: 'The market is large.',
				error: null,
				pauseRequestId: null,
				...overrides,
			});

		it('counts running and suspended jobs and lists the results the parent did not receive', async () => {
			const { service, backgroundJobs, backgroundJobRepository } = setup();
			backgroundJobs.listForThread.mockResolvedValue([
				job({ id: 'job-1', status: 'completed' }),
				job({ id: 'job-2', status: 'running' }),
				job({ id: 'job-3', status: 'suspended' }),
			]);
			backgroundJobRepository.findWakeableUnconsumed.mockResolvedValue([
				job({ id: 'job-1', status: 'completed' }),
				job({ id: 'job-3', status: 'suspended' }),
			]);

			const state = await service.evalBackgroundJobs('thread-1');

			expect(backgroundJobs.listForThread).toHaveBeenCalledWith('thread-1');
			expect(backgroundJobRepository.findWakeableUnconsumed).toHaveBeenCalledWith('thread-1', {});
			expect(state).toEqual({
				running: 1,
				awaitingApproval: 1,
				unreceived: [{ id: 'job-1', title: 'Market size', status: 'completed' }],
				wakeMessage: expect.stringContaining('The market is large.'),
			});
		});

		it('has no wake message when every result was received', async () => {
			const { service, backgroundJobs, backgroundJobRepository } = setup();
			backgroundJobs.listForThread.mockResolvedValue([]);
			backgroundJobRepository.findWakeableUnconsumed.mockResolvedValue([]);

			const state = await service.evalBackgroundJobs('thread-1');

			expect(state).toEqual({ running: 0, awaitingApproval: 0, unreceived: [] });
		});

		it('runs an eval wake as an active wake of the thread', async () => {
			const { service } = setup();
			const wakes = mock<AgentWakeService>();
			wakes.runAsActiveWake.mockImplementation(async (_threadId, run) => await run());
			Container.set(AgentWakeService, wakes);

			const result = await service.runEvalWake('thread-1', async () => 'reply');

			expect(result).toBe('reply');
			expect(wakes.runAsActiveWake).toHaveBeenCalledWith('thread-1', expect.any(Function));
		});

		it('marks delivered results as received', async () => {
			const { service, backgroundJobs } = setup();

			await service.consumeEvalBackgroundResults('thread-1', ['job-1']);

			expect(backgroundJobs.markMailConsumed).toHaveBeenCalledWith('thread-1', ['job-1']);
		});
	});

	describe('environmentTimeZone', () => {
		it("returns the pinned clock's zone", () => {
			const { service } = setup();

			expect(
				service.environmentTimeZone({ now: '2026-11-25T09:00:00Z', timezone: 'Europe/Berlin' }),
			).toBe('Europe/Berlin');
		});

		it('returns the instance zone when the pin sets no zone', () => {
			const { service } = setup();

			expect(service.environmentTimeZone({ now: '2026-11-25T09:00:00Z' })).toBe(
				Container.get(GlobalConfig).generic.timezone,
			);
		});
	});
});
