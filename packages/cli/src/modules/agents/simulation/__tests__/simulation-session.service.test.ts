import type { AgentJsonConfig } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { CredentialsFinderService, TelemetryProxy } from '@n8n/backend-services';
import type { User, WorkflowEntity, WorkflowRepository } from '@n8n/db';
import { PubSubMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mock } from 'vitest-mock-extended';

import type { AgentSkillRefsService } from '../../agent-skill-refs.service';
import type { ChatIntegrationRegistry } from '../../integrations/agent-chat-integration';
import type { ProjectAgent } from '../../entities/agent.entity';
import type { AgentExecutionThreadRepository } from '../../repositories/agent-execution-thread.repository';
import type { AgentExecutionRepository } from '../../repositories/agent-execution.repository';
import type { AgentRepository } from '../../repositories/agent.repository';
import type { SafeTestingFlagGate } from '../safe-testing-flag-gate';
import { SimulationBackendRegistry } from '../simulation-backend-registry';
import { LOST_WORLD_DETAILS, SimulationSessionService } from '../simulation-session.service';
import type { TestChatSimulatorFlag } from '../test-chat-simulator-flag';
import {
	type SimulatedAgent,
	type SimulationBackend,
	type SimulationWorld,
	SimulatorUnavailableError,
} from '../tool-simulation.contracts';
import type { TestChatModelService } from '../test-chat-model.service';
import { simulatorModel } from './simulator-model.fixture';

/** The detail a session without a world gives each blocked call. */
const detailOf = (session: unknown) =>
	(session as { unavailableDetail?: string }).unavailableDetail;

vi.mock('../../json-config/agent-document', () => ({
	toAgentDocument: (schema: AgentJsonConfig) => schema,
}));

const user = mock<User>({ id: 'user-1' });

const config = {
	name: 'Support bot',
	instructions: 'Help customers',
	model: 'anthropic/claude-sonnet-4-5',
	tools: [
		{
			type: 'node',
			name: 'Send Slack',
			node: { nodeType: 'n8n-nodes-base.slack', nodeTypeVersion: 2, nodeParameters: {} },
		},
		{
			type: 'node',
			name: 'Send Email',
			node: { nodeType: 'n8n-nodes-base.emailSend', nodeTypeVersion: 2, nodeParameters: {} },
		},
		{ type: 'workflow', name: 'Create ticket', workflow: 'Create ticket', workflowId: 'wf-1' },
		{ type: 'custom', id: 'custom-1' },
	],
	mcpServers: [
		{ name: 'linear', url: 'https://mcp.linear.app/mcp', transport: 'sse' },
		{ name: 'docs', url: 'https://mcp.example.com/mcp?key=s3cret-mcp-key' },
	],
	config: { webSearch: { enabled: true } },
} as unknown as AgentJsonConfig;

const world: SimulationWorld = {
	worldId: 'world-1',
	backend: 'llm-mock',
	handleRequest: vi.fn(),
};

function setup({
	flagOn = true,
	testChat,
	hasEarlierTurns = false,
	backend,
	otherBackend,
	engineV2 = false,
	agentConfig = config,
	integrations = [],
}: {
	flagOn?: boolean;
	/** Undefined: the thread does not exist yet. */
	testChat?: boolean;
	hasEarlierTurns?: boolean;
	backend?: SimulationBackend;
	/** Registered too. The flag picks `backend`. */
	otherBackend?: SimulationBackend;
	engineV2?: boolean;
	agentConfig?: AgentJsonConfig;
	integrations?: unknown[];
} = {}) {
	const flagGate = mock<SafeTestingFlagGate>();
	flagGate.isEnabled.mockResolvedValue(flagOn);
	const registry = new SimulationBackendRegistry();
	if (backend) registry.register(backend);
	if (otherBackend) registry.register(otherBackend);
	const simulatorFlag = mock<TestChatSimulatorFlag>();
	simulatorFlag.pick.mockResolvedValue({
		simulator: backend?.id === 'shared-simulation-layer' ? 'gym' : 'llm-mock',
	});
	const agentRepository = mock<AgentRepository>();
	agentRepository.findByIdAndProjectId.mockResolvedValue({
		id: 'agent-1',
		schema: agentConfig,
		tools: { 'custom-1': { descriptor: { name: 'my_code', description: 'Code' } } },
		integrations,
	} as unknown as ProjectAgent);
	const skillRefs = mock<AgentSkillRefsService>();
	skillRefs.refsForDraft.mockResolvedValue([] as never);
	const threadRepository = mock<AgentExecutionThreadRepository>();
	threadRepository.findTestChatState.mockResolvedValue(
		testChat === undefined ? undefined : { testChat, simulator: null, hadWorld: false },
	);
	let marked = testChat === true;
	threadRepository.markTestChat.mockImplementation(async (_id, simulator) => {
		const started = !marked;
		marked = true;
		return { simulator, started };
	});
	const executionRepository = mock<AgentExecutionRepository>();
	executionRepository.hasFinishedByThread.mockResolvedValue(hasEarlierTurns);
	const workflowRepository = mock<WorkflowRepository>();
	workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
		{
			id: 'wf-1',
			name: 'Create ticket',
			settings: engineV2 ? { engineType: 'v2' } : {},
		} as WorkflowEntity,
	]);
	const chatIntegrations = mock<ChatIntegrationRegistry>();
	chatIntegrations.get.mockImplementation(
		(type: string) =>
			(type === 'telegram' ? { conversationTools: ['do_not_respond'] } : undefined) as never,
	);
	const telemetry = mock<TelemetryProxy>();
	const logger = mock<Logger>();
	const service = new SimulationSessionService(
		logger,
		flagGate,
		registry,
		agentRepository,
		skillRefs,
		threadRepository,
		executionRepository,
		workflowRepository,
		chatIntegrations,
		mock<CredentialsFinderService>(),
		telemetry,
		simulatorFlag,
		mock<TestChatModelService>({ forChat: () => simulatorModel() }),
	);
	return {
		service,
		threadRepository,
		executionRepository,
		flagGate,
		workflowRepository,
		telemetry,
		logger,
		simulatorFlag,
	};
}

function llmBackend(): SimulationBackend {
	return {
		id: 'llm-mock',
		describeTools: vi.fn(async (agent: SimulatedAgent) =>
			agent.tools.map((tool) => ({
				toolName: tool.toolName,
				kind: tool.kind,
				testability: 'simulated' as const,
			})),
		),
		openWorld: vi.fn(async () => world),
	};
}

const openInput = {
	user,
	agentId: 'agent-1',
	projectId: 'project-1',
	testChatId: 'chat-1',
	message: 'Post the release note',
	testRunRequested: true,
};

describe('SimulationSessionService', () => {
	describe('when a turn ends before its agent started', () => {
		it.each([
			['with a world', undefined],
			['without a world', new Error('no model')],
		])('keeps a new test chat %s a test chat, with one start event', async (_, failure) => {
			const backend = llmBackend();
			if (failure) vi.mocked(backend.openWorld).mockRejectedValueOnce(failure);
			const { service, threadRepository, telemetry } = setup({ backend });
			const session = await service.openForDraftRun(openInput);

			await service.keepUnstartedTestChat(openInput, 'instance-ai');

			// No turn used the world, so a restart must not tell the user that it was lost.
			expect(threadRepository.markTestChat).toHaveBeenCalledExactlyOnceWith('chat-1', {
				simulator: 'llm-mock',
			});
			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.AGENT_TEST_RUN_STARTED,
				expect.objectContaining({
					world_opened: failure === undefined,
					thread_id: 'chat-1',
					source: 'instance-ai',
				}),
			);

			await service.keepUnstartedTestChat(openInput);
			await session?.markTestChat();
			expect(telemetry.track).toHaveBeenCalledTimes(1);
		});

		it('leaves a chat that runs live alone', async () => {
			const { service, threadRepository } = setup({ backend: llmBackend() });
			await service.openForDraftRun({ ...openInput, testRunRequested: false });

			await service.keepUnstartedTestChat(openInput);

			expect(threadRepository.markTestChat).not.toHaveBeenCalled();
		});

		it('drops the session of a turn that has no thread', async () => {
			const backend = { ...llmBackend(), closeWorld: vi.fn() };
			const { service, threadRepository, telemetry } = setup({ backend });
			await service.openForDraftRun(openInput);
			threadRepository.markTestChat.mockResolvedValue(undefined);

			await expect(service.keepUnstartedTestChat(openInput)).resolves.toBeUndefined();

			expect(await service.getSession(openInput)).toBeUndefined();
			expect(telemetry.track).not.toHaveBeenCalled();
		});
	});

	describe('when the turn stops while its world opens', () => {
		function hangingBackend() {
			const backend = llmBackend();
			vi.mocked(backend.openWorld).mockImplementationOnce(
				async ({ signal }) =>
					await new Promise((_resolve, reject) => {
						signal?.addEventListener('abort', () => reject(new Error('stopped')), { once: true });
					}),
			);
			return backend;
		}

		it('ends the turn with the reason of the stop, and the chat stays a test chat', async () => {
			const backend = hangingBackend();
			const { service, threadRepository, telemetry } = setup({ backend });
			const turn = new AbortController();

			const opening = service.openForDraftRun({ ...openInput, signal: turn.signal });
			await vi.waitFor(() => expect(backend.openWorld).toHaveBeenCalled());
			turn.abort();

			await expect(opening).rejects.toBe(turn.signal.reason);
			await service.keepUnstartedTestChat(openInput);
			// Without the marker, the next message would find a finished turn and refuse to run a test.
			expect(threadRepository.markTestChat).toHaveBeenCalledWith('chat-1', {
				simulator: 'llm-mock',
			});
			expect(telemetry.track).toHaveBeenCalledTimes(1);
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.AGENT_TEST_RUN_STARTED,
				expect.objectContaining({ world_opened: false }),
			);

			// The next turn opens a world, and no world was lost.
			threadRepository.findTestChatState.mockResolvedValue({
				testChat: true,
				simulator: { simulator: 'llm-mock' },
				hadWorld: false,
			});
			vi.mocked(backend.openWorld).mockRejectedValueOnce(
				new SimulatorUnavailableError('Check the model.'),
			);
			expect(detailOf(await service.openForDraftRun(openInput))).toBe('Check the model.');

			const next = await service.openForDraftRun(openInput);
			expect(next?.worldId).toBe('world-1');
			expect(vi.mocked(backend.openWorld).mock.lastCall?.[0]).not.toHaveProperty('lostWorld');
		});

		it('ends a turn without a thread as a normal stop, and keeps no session', async () => {
			const backend = hangingBackend();
			const { service, threadRepository } = setup({ backend });
			threadRepository.markTestChat.mockResolvedValue(undefined);
			const turn = new AbortController();

			const opening = service.openForDraftRun({ ...openInput, signal: turn.signal });
			await vi.waitFor(() => expect(backend.openWorld).toHaveBeenCalled());
			turn.abort();

			await expect(opening).rejects.toBe(turn.signal.reason);
			await service.keepUnstartedTestChat(openInput);
			expect(await service.getSession(openInput)).toBeUndefined();
		});

		it('reports no lost world on the turn after a reset and a stop', async () => {
			const backend = { ...hangingBackend(), saveWorld: vi.fn(async () => undefined) };
			const { service, threadRepository } = setup({ backend });
			threadRepository.findTestChatState.mockResolvedValue({
				testChat: true,
				simulator: { simulator: 'llm-mock' },
				hadWorld: true,
			});
			service.resetForTestChat({
				userId: 'user-1',
				projectId: 'project-1',
				agentId: 'agent-1',
				testChatId: 'chat-1',
			});
			const turn = new AbortController();

			const opening = service.openForDraftRun({ ...openInput, signal: turn.signal });
			await vi.waitFor(() => expect(backend.openWorld).toHaveBeenCalled());
			turn.abort();
			await expect(opening).rejects.toBe(turn.signal.reason);
			await service.openForDraftRun(openInput);

			expect(vi.mocked(backend.openWorld).mock.lastCall?.[0]).not.toHaveProperty('lostWorld');
		});

		it('does not stop another turn of the chat that waits for the same world', async () => {
			const backend = hangingBackend();
			const { service } = setup({ backend });
			const turn = new AbortController();

			const stopped = service.openForDraftRun({ ...openInput, signal: turn.signal });
			await vi.waitFor(() => expect(backend.openWorld).toHaveBeenCalled());
			const waiting = service.openForDraftRun(openInput);
			turn.abort();

			await expect(stopped).rejects.toBe(turn.signal.reason);
			expect((await waiting)?.worldId).toBe('world-1');
		});
	});

	it('keeps a draft run live with the flag on when no test run was asked for', async () => {
		const backend = llmBackend();
		const { service, flagGate } = setup({ backend });

		await expect(
			service.openForDraftRun({ ...openInput, testRunRequested: false }),
		).resolves.toBeUndefined();
		expect(flagGate.isEnabled).not.toHaveBeenCalled();
		expect(backend.openWorld).not.toHaveBeenCalled();
	});

	it('fails a message that asks for a test run when the flag is off, instead of running it live', async () => {
		const backend = llmBackend();
		const { service } = setup({ flagOn: false, backend });

		await expect(service.openForDraftRun(openInput)).rejects.toThrow(
			'Test runs are not available, so this message did not run.',
		);
		await expect(
			service.openForDraftRun({ ...openInput, testRunRequested: false }),
		).resolves.toBeUndefined();
		expect(backend.openWorld).not.toHaveBeenCalled();
	});

	it('keeps a test chat simulated after the flag turns off', async () => {
		const backend = llmBackend();
		const { service } = setup({ flagOn: false, testChat: true, backend });

		const session = await service.openForDraftRun(openInput);

		expect(session?.worldId).toBe('world-1');
		expect(backend.openWorld).toHaveBeenCalledWith(
			expect.objectContaining({ testChatId: 'chat-1' }),
		);
	});

	describe('a new world for a test chat with earlier turns', () => {
		/**
		 * A test chat that saved the simulator of `backend`, so its next turns use that backend.
		 * `hadWorld` is false for a chat whose earlier turns opened no world.
		 */
		function setupSavedChat(backend: SimulationBackend, hadWorld = true) {
			const ctx = setup({ testChat: true, backend });
			ctx.threadRepository.findTestChatState.mockResolvedValue({
				testChat: true,
				simulator: { simulator: backend.id === 'shared-simulation-layer' ? 'gym' : 'llm-mock' },
				hadWorld,
			});
			return ctx;
		}

		function statefulBackend(keepsState: boolean): SimulationBackend {
			return {
				...llmBackend(),
				id: 'shared-simulation-layer',
				saveWorld: vi.fn(async () => undefined),
				worldsKeepState: vi.fn(async () => keepsState),
			};
		}

		it('reports a lost world when the backend keeps state', async () => {
			const backend = statefulBackend(true);
			const { service } = setupSavedChat(backend);

			await service.openForDraftRun(openInput);

			expect(backend.openWorld).toHaveBeenCalledWith(
				expect.objectContaining({ lostWorld: 'world_missing' }),
			);
		});

		it('reports no lost world when the chat never had a world', async () => {
			const backend = statefulBackend(true);
			const { service } = setupSavedChat(backend, false);

			const session = await service.openForDraftRun(openInput);

			expect(session?.worldId).toBe('world-1');
			expect(vi.mocked(backend.openWorld).mock.calls[0][0]).not.toHaveProperty('lostWorld');
		});

		it('shows no lost-world message when the new world does not open either', async () => {
			const backend = statefulBackend(true);
			vi.mocked(backend.openWorld).mockRejectedValue(new Error('gym not loaded'));
			const { service } = setupSavedChat(backend);

			const session = await service.openForDraftRun(openInput);

			expect(session?.worldId).toBeUndefined();
			expect(detailOf(session)).toBe('The simulator could not start.');
			expect((session as unknown as { lostWorldDetail?: string }).lostWorldDetail).toBeUndefined();
		});

		it('tells the user about the lost world when a later turn opens the world after a failed open', async () => {
			const backend = statefulBackend(true);
			vi.mocked(backend.openWorld).mockRejectedValueOnce(new Error('gym not loaded'));
			const { service } = setupSavedChat(backend);

			const failed = await service.openForDraftRun(openInput);
			const opened = await service.openForDraftRun({ ...openInput, message: 'Try again' });

			expect(failed?.worldId).toBeUndefined();
			expect(opened?.worldId).toBe('world-1');
			expect(vi.mocked(backend.openWorld).mock.calls[1][0]).toEqual(
				expect.objectContaining({ lostWorld: 'world_missing' }),
			);
			expect((opened as unknown as { lostWorldDetail?: string }).lostWorldDetail).toBe(
				LOST_WORLD_DETAILS.world_missing,
			);
		});

		it('reports no lost world on the turn after a reset that came during an earlier turn', async () => {
			const backend = statefulBackend(true);
			const { service, threadRepository } = setupSavedChat(backend);
			let readThread!: () => void;
			const threadRead = new Promise<void>((resolve) => (readThread = resolve));
			const saved = await threadRepository.findTestChatState(openInput.testChatId);
			threadRepository.findTestChatState.mockImplementationOnce(async () => {
				await threadRead;
				return saved;
			});

			// The earlier turn started before the reset and is still opening its world.
			const earlier = service.openForDraftRun(openInput);
			await vi.waitFor(() => expect(threadRepository.findTestChatState).toHaveBeenCalledTimes(2));
			service.resetForTestChat({
				userId: openInput.user.id,
				projectId: openInput.projectId,
				agentId: openInput.agentId,
				testChatId: openInput.testChatId,
			});
			readThread();
			await earlier;
			// The reset dropped the world of the earlier turn, so the next turn opens a new one.
			await service.openForDraftRun({ ...openInput, message: 'Start again' });

			expect(backend.openWorld).toHaveBeenCalledTimes(2);
			for (const [input] of vi.mocked(backend.openWorld).mock.calls) {
				expect(input).not.toHaveProperty('lostWorld');
			}
		});

		it.each([
			['a backend whose worlds keep no state now', statefulBackend(false)],
			['a backend that cannot save its worlds', llmBackend()],
		])('reports no lost world for %s', async (_name, backend) => {
			const { service } = setupSavedChat(backend);

			await service.openForDraftRun(openInput);

			expect(vi.mocked(backend.openWorld).mock.calls[0][0]).not.toHaveProperty('lostWorld');
		});
	});

	it('opens one world for each test chat and reuses it on the next turn', async () => {
		const backend = llmBackend();
		const { service } = setup({ backend });

		const first = await service.openForDraftRun(openInput);
		const second = await service.openForDraftRun({ ...openInput, message: 'And again' });
		const otherChat = await service.openForDraftRun({ ...openInput, testChatId: 'chat-2' });

		expect(second).toBe(first);
		expect(otherChat).not.toBe(first);
		expect(backend.openWorld).toHaveBeenCalledTimes(2);
		expect(backend.openWorld).toHaveBeenCalledWith(
			expect.objectContaining({ firstMessage: 'Post the release note' }),
		);
	});

	it.each([
		['before', ''],
		['both', ''],
		[undefined, ''],
		['after', 'Post the release note'],
	])(
		'gives the simulator no message that a guardrail of the agent still has to check (stage %s)',
		async (stage, firstMessage) => {
			const backend = llmBackend();
			const pii = { id: 'g1', kind: 'pii', type: 'all', ...(stage && { stage }) };
			const { service } = setup({
				backend,
				agentConfig: {
					...config,
					config: { ...config.config, guardrails: { main: [pii] } },
				} as unknown as AgentJsonConfig,
			});

			await service.openForDraftRun(openInput);

			expect(backend.openWorld).toHaveBeenCalledWith(expect.objectContaining({ firstMessage }));
		},
	);

	it('blocks every call with simulator_unavailable when no backend is registered', async () => {
		const { service } = setup();

		const session = await service.openForDraftRun(openInput);

		// A missing session means a live run, which this path must never produce.
		expect(session).toBeDefined();
		expect(session?.worldId).toBeUndefined();
		const tools = await service.describeTools('agent-1', 'project-1', user);
		expect(tools).toContainEqual(
			expect.objectContaining({
				toolName: 'Send_Slack',
				testability: 'blocked',
				reason: 'simulator_unavailable',
			}),
		);
	});

	it('blocks every call when the world fails to open, without falling back', async () => {
		const backend = llmBackend();
		vi.mocked(backend.openWorld).mockRejectedValue(new Error('mock model not configured'));
		const { service } = setup({ backend });

		const session = await service.openForDraftRun(openInput);

		expect(session).toBeDefined();
		expect(session?.worldId).toBeUndefined();
		expect(detailOf(session)).toBe('The simulator could not start.');
	});

	it('shows why the simulator is unavailable when the backend says so', async () => {
		const backend = llmBackend();
		vi.mocked(backend.openWorld).mockRejectedValue(
			new SimulatorUnavailableError('The test world did not load on this instance.'),
		);
		const { service } = setup({ backend });

		const session = await service.openForDraftRun(openInput);

		expect(session?.worldId).toBeUndefined();
		expect(detailOf(session)).toBe('The test world did not load on this instance.');
	});

	it('opens the world again on the next turn after it failed to open', async () => {
		const backend = llmBackend();
		vi.mocked(backend.openWorld).mockRejectedValueOnce(new Error('mock model not configured'));
		const { service } = setup({ backend });

		const failed = await service.openForDraftRun(openInput);
		const retried = await service.openForDraftRun({ ...openInput, message: 'again' });
		const reused = await service.openForDraftRun({ ...openInput, message: 'and again' });

		expect(failed?.worldId).toBeUndefined();
		expect(retried).not.toBe(failed);
		expect(retried?.worldId).toBe('world-1');
		expect(reused).toBe(retried);
		expect(backend.openWorld).toHaveBeenCalledTimes(2);
	});

	it('keeps the same session while the world still fails to open', async () => {
		const backend = llmBackend();
		vi.mocked(backend.openWorld).mockRejectedValue(new Error('mock model not configured'));
		const { service } = setup({ backend });

		const first = await service.openForDraftRun(openInput);
		const second = await service.openForDraftRun({ ...openInput, message: 'again' });

		expect(second).toBe(first);
		expect(backend.openWorld).toHaveBeenCalledTimes(2);
	});

	it('lists which tools can be tested, with n8n blocks before the backend sees them', async () => {
		const backend = llmBackend();
		const { service } = setup({ backend });

		const tools = await service.describeTools('agent-1', 'project-1', user);

		expect(tools).toEqual([
			{ toolName: 'Send_Slack', kind: 'node', testability: 'simulated' },
			expect.objectContaining({
				toolName: 'Send_Email',
				testability: 'blocked',
				reason: 'not_simulatable',
			}),
			{ toolName: 'create-ticket', kind: 'workflow', testability: 'simulated' },
			expect.objectContaining({ toolName: 'my_code', kind: 'custom', testability: 'blocked' }),
			expect.objectContaining({ toolName: 'linear', kind: 'mcp', testability: 'blocked' }),
			{ toolName: 'docs', kind: 'mcp', testability: 'simulated' },
			{ toolName: 'web_search', kind: 'web_search', testability: 'simulated' },
		]);
		expect(backend.describeTools).toHaveBeenCalledWith(
			expect.objectContaining({
				tools: [
					expect.objectContaining({ toolName: 'Send_Slack' }),
					expect.objectContaining({ toolName: 'create-ticket' }),
					expect.objectContaining({ toolName: 'docs' }),
					expect.objectContaining({ toolName: 'web_search' }),
				],
			}),
			expect.anything(),
		);
	});

	it('blocks a workflow tool whose workflow runs on Engine v2', async () => {
		const backend = llmBackend();
		const { service } = setup({ backend, engineV2: true });

		const tools = await service.describeTools('agent-1', 'project-1', user);

		expect(tools).toContainEqual({
			toolName: 'create-ticket',
			kind: 'workflow',
			testability: 'blocked',
			reason: 'not_simulatable',
			detail: 'Test runs and evaluations do not support Engine v2 workflows yet.',
		});
		expect(backend.describeTools).toHaveBeenCalledWith(
			expect.objectContaining({
				tools: expect.not.arrayContaining([expect.objectContaining({ toolName: 'create-ticket' })]),
			}),
			expect.anything(),
		);
	});

	it('blocks a legacy workflow ref without an id whose workflow runs on Engine v2', async () => {
		const legacy = {
			...config,
			tools: [{ type: 'workflow', name: 'Create ticket', workflow: 'Create ticket' }],
		} as unknown as AgentJsonConfig;
		const { service, workflowRepository } = setup({
			backend: llmBackend(),
			engineV2: true,
			agentConfig: legacy,
		});

		const tools = await service.describeTools('agent-1', 'project-1', user);

		expect(workflowRepository.findManyByAgentToolReferences).toHaveBeenCalledWith(
			'project-1',
			[],
			['Create ticket'],
			true,
		);
		expect(tools).toContainEqual(
			expect.objectContaining({ toolName: 'create-ticket', testability: 'blocked' }),
		);
	});

	it('leaves disabled tools out of the list, as the runtime does', async () => {
		const withDisabled = {
			...config,
			tools: [
				...(config.tools ?? []),
				{
					type: 'node',
					name: 'Old Postgres',
					enabled: false,
					node: { nodeType: 'n8n-nodes-base.postgres', nodeTypeVersion: 2, nodeParameters: {} },
				},
			],
		} as unknown as AgentJsonConfig;
		const { service } = setup({ backend: llmBackend(), agentConfig: withDisabled });

		const tools = await service.describeTools('agent-1', 'project-1', user);

		expect(tools.map((tool) => tool.toolName)).not.toContain('Old_Postgres');
	});

	it('lists chat integration tools by the names the runtime gives them', async () => {
		const { service } = setup({
			backend: llmBackend(),
			integrations: [
				{ type: 'slack', credentialId: 'cred-a' },
				{ type: 'slack', credentialId: 'cred-b' },
			],
		});

		const tools = await service.describeTools('agent-1', 'project-1', user);

		const integrationTools = tools.filter((tool) => tool.kind === 'integration');
		expect(integrationTools.map((tool) => tool.toolName)).toEqual([
			'slack_context',
			'slack_action',
			'slack_2_context',
			'slack_2_action',
		]);
		expect(integrationTools.every((tool) => tool.testability === 'blocked')).toBe(true);
	});

	it('lists the conversation tools a chat integration adds as blocked', async () => {
		const { service } = setup({
			backend: llmBackend(),
			integrations: [
				{ type: 'telegram', credentialId: 'cred-a' },
				{ type: 'slack', credentialId: 'cred-b' },
			],
		});

		const tools = await service.describeTools('agent-1', 'project-1', user);

		const integrationTools = tools.filter((tool) => tool.kind === 'integration');
		expect(integrationTools.map((tool) => tool.toolName)).toEqual([
			'slack_context',
			'slack_action',
			'telegram_context',
			'telegram_action',
			'do_not_respond',
		]);
		expect(integrationTools.every((tool) => tool.testability === 'blocked')).toBe(true);
	});

	it('says the simulator is unavailable when it fails to describe the tools', async () => {
		const backend = llmBackend();
		vi.mocked(backend.describeTools).mockRejectedValue(new Error('timeout'));
		const { service } = setup({ backend });

		const tools = await service.describeTools('agent-1', 'project-1', user);

		expect(tools[0]).toMatchObject({
			toolName: 'Send_Slack',
			testability: 'blocked',
			reason: 'simulator_unavailable',
		});
	});

	it('lets the simulator describe a workflow tool that runs on the default engine', async () => {
		const { service } = setup({ backend: llmBackend() });

		const tools = await service.describeTools('agent-1', 'project-1', user);

		expect(tools).toContainEqual(
			expect.objectContaining({ toolName: 'create-ticket', testability: 'simulated' }),
		);
	});

	it('lists web search when it is enabled, also when the model would search natively', async () => {
		const { service } = setup({ backend: llmBackend() });

		const tools = await service.describeTools('agent-1', 'project-1', user);

		expect(tools).toContainEqual(
			expect.objectContaining({
				toolName: 'web_search',
				kind: 'web_search',
				testability: 'simulated',
			}),
		);
	});

	it('describes an MCP server to the simulator by name and origin, without its URL', async () => {
		const backend = llmBackend();
		const { service } = setup({ backend });

		await service.describeTools('agent-1', 'project-1', user);

		const described = JSON.stringify(vi.mocked(backend.describeTools).mock.calls[0][0]);
		expect(described).not.toContain('s3cret-mcp-key');
		expect(described).not.toContain('https://mcp.example.com/mcp');
		expect(vi.mocked(backend.describeTools).mock.calls[0][0].tools).toContainEqual({
			toolName: 'docs',
			kind: 'mcp',
			origin: 'https://mcp.example.com',
		});
	});

	it('marks a tool the backend leaves out as unsupported by the simulator', async () => {
		const backend = llmBackend();
		vi.mocked(backend.describeTools).mockResolvedValue([]);
		const { service } = setup({ backend });

		const tools = await service.describeTools('agent-1', 'project-1', user);

		expect(tools[0]).toMatchObject({
			toolName: 'Send_Slack',
			testability: 'blocked',
			reason: 'unsupported_by_simulator',
		});
	});

	it('marks the thread as a test chat, also when no simulator is set up', async () => {
		const { service, threadRepository } = setup();
		const session = await service.openForDraftRun(openInput);

		await session!.markTestChat();

		expect(threadRepository.markTestChat).toHaveBeenCalledWith(
			'chat-1',
			{ simulator: 'llm-mock' },
			false,
		);
	});

	it('marks that the chat had a world on the first turn of a session with a world only', async () => {
		const { service, threadRepository } = setup({ backend: llmBackend() });
		const session = await service.openForDraftRun(openInput);

		await session!.markTestChat();
		await session!.markTestChat();

		expect(threadRepository.markTestChat.mock.calls.map(([, , hadWorld]) => hadWorld)).toEqual([
			true,
			false,
		]);
	});

	describe('simulator of a test chat', () => {
		function gymBackend(): SimulationBackend {
			return {
				...llmBackend(),
				id: 'shared-simulation-layer',
				openWorld: vi.fn(async () => ({ ...world, backend: 'shared-simulation-layer' as const })),
			};
		}

		it('opens the world of a new chat on the backend that the flag picks', async () => {
			const llm = llmBackend();
			const gym = gymBackend();
			const { service, simulatorFlag, threadRepository } = setup({
				backend: llm,
				otherBackend: gym,
			});
			simulatorFlag.pick.mockResolvedValue({ simulator: 'gym', providers: ['slack'] });

			const session = await service.openForDraftRun(openInput);
			await session!.markTestChat();

			expect(gym.openWorld).toHaveBeenCalledWith(expect.objectContaining({ providers: ['slack'] }));
			expect(llm.openWorld).not.toHaveBeenCalled();
			expect(threadRepository.markTestChat).toHaveBeenCalledWith(
				'chat-1',
				{ simulator: 'gym', providers: ['slack'] },
				true,
			);
		});

		it('keeps the saved simulator of a chat when the flag changes', async () => {
			const llm = llmBackend();
			const gym = gymBackend();
			const { service, simulatorFlag, threadRepository } = setup({
				backend: llm,
				otherBackend: gym,
			});
			threadRepository.findTestChatState.mockResolvedValue({
				testChat: true,
				simulator: { simulator: 'gym' },
				hadWorld: true,
			});
			simulatorFlag.pick.mockResolvedValue({ simulator: 'llm-mock' });

			await service.openForDraftRun(openInput);

			expect(gym.openWorld).toHaveBeenCalled();
			expect(llm.openWorld).not.toHaveBeenCalled();
			expect(simulatorFlag.pick).not.toHaveBeenCalled();
		});

		it('keeps a chat from before the simulator column on the LLM mock, and saves that', async () => {
			const llm = llmBackend();
			const gym = gymBackend();
			const { service, simulatorFlag, threadRepository } = setup({
				backend: llm,
				otherBackend: gym,
			});
			threadRepository.findTestChatState.mockResolvedValue({
				testChat: true,
				simulator: null,
				hadWorld: true,
			});
			simulatorFlag.pick.mockResolvedValue({ simulator: 'gym' });

			const session = await service.openForDraftRun(openInput);
			await session!.markTestChat();

			expect(llm.openWorld).toHaveBeenCalled();
			expect(gym.openWorld).not.toHaveBeenCalled();
			expect(simulatorFlag.pick).not.toHaveBeenCalled();
			expect(threadRepository.markTestChat).toHaveBeenCalledWith(
				'chat-1',
				{ simulator: 'llm-mock' },
				true,
			);
		});

		it('fails the turn and drops the session when another main saved another simulator', async () => {
			const llm = llmBackend();
			const { service, threadRepository } = setup({ backend: llm });
			threadRepository.markTestChat.mockResolvedValue({
				simulator: { simulator: 'gym' },
				started: false,
			});
			const session = await service.openForDraftRun(openInput);

			await expect(session!.markTestChat()).rejects.toThrow('changed its simulator');

			const next = await service.openForDraftRun(openInput);
			expect(next).not.toBe(session);
		});

		it('blocks the tools when the backend of the simulator is not registered', async () => {
			const { service, simulatorFlag } = setup({ backend: llmBackend() });
			simulatorFlag.pick.mockResolvedValue({ simulator: 'gym' });

			const session = await service.openForDraftRun(openInput);

			expect(session?.worldId).toBeUndefined();
		});
	});

	it('tracks the start of a test run once, when the chat is first marked', async () => {
		const { service, telemetry } = setup({ backend: llmBackend() });
		const session = await service.openForDraftRun(openInput);

		await session!.markTestChat('chat');
		await session!.markTestChat('instance-ai');

		expect(telemetry.track).toHaveBeenCalledTimes(1);
		expect(telemetry.track).toHaveBeenCalledWith(TELEMETRY_EVENT.AGENTS.AGENT_TEST_RUN_STARTED, {
			agent_id: 'agent-1',
			project_id: 'project-1',
			user_id: 'user-1',
			thread_id: 'chat-1',
			source: 'chat',
			backend: 'llm-mock',
			world_opened: true,
			simulated_tool_count: 4,
			blocked_tool_count: 3,
			blocked_tools_by_reason: {
				unsupported_by_simulator: 0,
				simulator_unavailable: 0,
				not_simulatable: 3,
			},
		});
	});

	it.each([
		{ turnSource: 'instance-ai', tracked: 'instance-ai' },
		{ turnSource: undefined, tracked: 'unknown' },
	])(
		'tracks the source of the turn that starts the chat ($tracked), not of the turn that opened it',
		async ({ turnSource, tracked }) => {
			const { service, telemetry, threadRepository } = setup({ backend: llmBackend() });
			// The first turn opens the session, and fails before it starts.
			const opened = await service.openForDraftRun(openInput);
			threadRepository.markTestChat.mockRejectedValueOnce(new Error('database down'));
			await expect(opened!.markTestChat('chat')).rejects.toThrow('database down');

			const session = await service.openForDraftRun(openInput);
			await session!.markTestChat(turnSource);

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.AGENT_TEST_RUN_STARTED,
				expect.objectContaining({ thread_id: 'chat-1', source: tracked }),
			);
		},
	);

	it('marks the chat and starts the turn when telemetry throws', async () => {
		const { service, telemetry, threadRepository, logger } = setup({ backend: llmBackend() });
		telemetry.track.mockImplementation(() => {
			throw new Error('telemetry down');
		});
		const session = await service.openForDraftRun(openInput);

		await expect(session!.markTestChat()).resolves.toBeUndefined();
		await session!.markTestChat();

		expect(threadRepository.markTestChat).toHaveBeenCalledTimes(2);
		// The chat counts as marked, so the second turn does not track the start again.
		expect(telemetry.track).toHaveBeenCalledTimes(1);
		expect(logger.warn).toHaveBeenCalledWith(
			'[SafeTesting] Could not track a telemetry event',
			expect.objectContaining({ error: 'telemetry down' }),
		);
	});

	it('does not track the start when another main saved another simulator', async () => {
		const { service, telemetry, threadRepository } = setup({ backend: llmBackend() });
		threadRepository.markTestChat.mockResolvedValue({
			simulator: { simulator: 'gym' },
			started: false,
		});
		const session = await service.openForDraftRun(openInput);

		await expect(session!.markTestChat()).rejects.toThrow('changed its simulator');

		expect(telemetry.track).not.toHaveBeenCalled();
	});

	it('tracks a test run without a simulator as backend none', async () => {
		const { service, telemetry } = setup();
		const session = await service.openForDraftRun(openInput);

		await session!.markTestChat();

		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.AGENTS.AGENT_TEST_RUN_STARTED,
			expect.objectContaining({ backend: 'none', world_opened: false, simulated_tool_count: 0 }),
		);
	});

	it('keeps a marked chat a test run when a later message does not ask for one', async () => {
		const { service } = setup({ testChat: true });

		const session = await service.openForDraftRun({ ...openInput, testRunRequested: false });

		expect(session).toBeDefined();
	});

	it('keeps a marked chat a test run with the flag off', async () => {
		const { service } = setup({ flagOn: false, testChat: true });

		const session = await service.openForDraftRun(openInput);

		expect(session).toBeDefined();
		expect(session?.worldId).toBeUndefined();
	});

	it('fails the turn when the test chat marker matches no thread', async () => {
		const { service, threadRepository } = setup();
		threadRepository.markTestChat.mockResolvedValue(undefined);
		const session = await service.openForDraftRun(openInput);

		await expect(session!.markTestChat()).rejects.toThrow('Could not mark the test chat');
	});

	it('keeps a running test chat a test run when the flag reads off on a later turn', async () => {
		const backend = llmBackend();
		const { service, flagGate } = setup({ backend });
		const first = await service.openForDraftRun(openInput);
		flagGate.isEnabled.mockResolvedValue(false);

		await expect(service.openForDraftRun({ ...openInput, message: 'again' })).resolves.toBe(first);
		await expect(
			service.openForDraftRun({ ...openInput, testChatId: 'other-chat' }),
		).rejects.toThrow('Test runs are not available');
	});

	it('opens a new world for a test chat after a restart', async () => {
		const backend = llmBackend();
		const { service } = setup({ backend, testChat: true, hasEarlierTurns: true });

		const session = await service.openForDraftRun({ ...openInput, testRunRequested: false });

		expect(session?.worldId).toBe('world-1');
		expect(backend.openWorld).toHaveBeenCalledOnce();
	});

	it('refuses a test run on a chat that already ran live', async () => {
		const backend = llmBackend();
		const { service } = setup({ backend, hasEarlierTurns: true });

		await expect(service.openForDraftRun(openInput)).rejects.toThrow(
			'This chat runs live. Start a new chat to run a test.',
		);
		expect(backend.openWorld).not.toHaveBeenCalled();
	});

	it('opens one world when two turns of a new chat start together', async () => {
		const backend = llmBackend();
		const { service } = setup({ backend });

		const [first, second] = await Promise.all([
			service.openForDraftRun(openInput),
			service.openForDraftRun({ ...openInput, message: 'and this' }),
		]);

		expect(second).toBe(first);
		expect(backend.openWorld).toHaveBeenCalledTimes(1);
	});

	it('never lets a live open that started first answer a test request for the same chat', async () => {
		const backend = llmBackend();
		const { service } = setup({ backend });

		const [live, test] = await Promise.all([
			service.openForDraftRun({ ...openInput, testRunRequested: false }),
			service.openForDraftRun(openInput),
		]);

		expect(live).toBeUndefined();
		expect(test?.worldId).toBe('world-1');
	});

	it('fails a test request that waited on a live open when the flag is off', async () => {
		const { service } = setup({ flagOn: false, backend: llmBackend() });

		const results = await Promise.allSettled([
			service.openForDraftRun({ ...openInput, testRunRequested: false }),
			service.openForDraftRun(openInput),
		]);

		expect(results[0]).toEqual({ status: 'fulfilled', value: undefined });
		expect(results[1]).toMatchObject({ status: 'rejected' });
	});

	const resetInput = {
		userId: 'user-1',
		projectId: 'project-1',
		agentId: 'agent-1',
		testChatId: 'chat-1',
	};

	it('drops the session of a reset chat, closes its world and opens a new one on the next turn', async () => {
		const closeWorld = vi.fn(async () => {});
		const backend = { ...llmBackend(), closeWorld };
		const { service } = setup({ backend });
		const first = await service.openForDraftRun(openInput);
		const otherChat = await service.openForDraftRun({ ...openInput, testChatId: 'chat-2' });

		service.resetForTestChat(resetInput);

		await expect(service.getSession(openInput)).resolves.toBeUndefined();
		await expect(service.getSession({ ...openInput, testChatId: 'chat-2' })).resolves.toBe(
			otherChat,
		);
		await vi.waitFor(() => expect(closeWorld).toHaveBeenCalledWith('world-1'));
		expect(closeWorld).toHaveBeenCalledTimes(1);
		const second = await service.openForDraftRun(openInput);
		expect(second).not.toBe(first);
		expect(backend.openWorld).toHaveBeenCalledTimes(3);
	});

	it('resets the chat when another main relays a reset', () => {
		const handlers = Container.get(PubSubMetadata)
			.getHandlers()
			.filter(
				({ eventName, eventHandlerClass }) =>
					eventName === 'reset-agent-test-run' &&
					eventHandlerClass.name === 'SimulationSessionService',
			);

		expect(handlers).toEqual([
			expect.objectContaining({
				methodName: 'resetForTestChat',
				filter: { instanceType: 'main' },
			}),
		]);
	});

	it('does nothing when the reset chat has no session', () => {
		const closeWorld = vi.fn(async () => {});
		const { service } = setup({ backend: { ...llmBackend(), closeWorld } });

		expect(() => service.resetForTestChat(resetInput)).not.toThrow();
		expect(closeWorld).not.toHaveBeenCalled();
	});

	it('drops a world that was still opening when the chat was reset', async () => {
		const closeWorld = vi.fn(async () => {});
		let finishOpen: (opened: SimulationWorld) => void = () => {};
		const openWorld = vi.fn(
			async () => await new Promise<SimulationWorld>((resolve) => (finishOpen = resolve)),
		);
		const backend = { ...llmBackend(), openWorld, closeWorld };
		const { service } = setup({ backend });

		const pending = service.openForDraftRun(openInput);
		await vi.waitFor(() => expect(openWorld).toHaveBeenCalledTimes(1));
		service.resetForTestChat(resetInput);
		finishOpen(world);
		await pending;

		await vi.waitFor(() => expect(closeWorld).toHaveBeenCalledWith('world-1'));
		await expect(service.getSession(openInput)).resolves.toBeUndefined();
	});

	it('keeps the sessions of two agents apart when they share a chat ID', async () => {
		const { service } = setup({ backend: llmBackend() });

		const first = await service.openForDraftRun(openInput);
		const second = await service.openForDraftRun({ ...openInput, agentId: 'agent-2' });

		expect(second).not.toBe(first);
	});
});
