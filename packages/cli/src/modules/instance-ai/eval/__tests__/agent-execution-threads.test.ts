import type { AgentMessage, GenerateResult } from '@n8n/agents';
import type { AgentJsonConfig, InstanceAiEvalAgentExecutionRequest } from '@n8n/api-types';
import type { Logger, ModuleRegistry } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';
import type { GlobalConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { AgentEvaluationService } from '@/modules/agents/evaluation/agent-evaluation.service';
import type { AgentEvaluationPreparation } from '@/modules/agents/evaluation/agent-evaluation.contracts';

import { EvalAgentExecutionService } from '../agent-execution.service';
import { generateAgentScenarioSeed } from '../agent-scenario-seed';
import { createMcpMockFetch } from '../mcp-mock-fetch';
import { createLlmMockHandler } from '@/llm-mock/mock-handler';
import { asStreamingAgent } from './streaming-agent.fixture';

vi.mock('@/modules/agents/evaluation/agent-evaluation.service', () => ({
	AgentEvaluationService: class AgentEvaluationService {},
}));
vi.mock('@/utils/ai-proxy-fetch', () => ({ createAiProxyFetch: vi.fn(() => vi.fn()) }));
vi.mock('../agent-scenario-seed', () => ({ generateAgentScenarioSeed: vi.fn() }));
vi.mock('../mcp-mock-fetch', () => ({ createMcpMockFetch: vi.fn(() => vi.fn()) }));
vi.mock('@/llm-mock/mock-handler', () => ({ createLlmMockHandler: vi.fn() }));

const agentEvaluation = mock<AgentEvaluationService>();
const user = mock<User>({ id: 'user-1' });
const buildRuntime = vi.fn();

const config = {
	name: 'Order agent',
	model: 'openai/gpt-5',
	credential: 'cred-1',
	instructions: 'Help with orders.',
} as unknown as AgentJsonConfig;

const seed = {
	openingMessage: 'Where is order #123?',
	globalContext: 'Customer jane@example.com',
	toolHints: {},
	warnings: [],
};

const THREAD_A = '6f1c1d2e-0000-4000-8000-00000000000a';
const THREAD_B = '6f1c1d2e-0000-4000-8000-00000000000b';

function userText(text: string): AgentMessage {
	return { role: 'user', content: [{ type: 'text', text }] };
}

function reply(text: string, overrides: Partial<GenerateResult> = {}): GenerateResult {
	return {
		runId: `run-${text}`,
		messages: [{ role: 'assistant', content: [{ type: 'text', text }] }],
		toolCalls: [],
		finishReason: 'stop',
		getState: vi.fn(),
		...overrides,
	} as unknown as GenerateResult;
}

function buildService({ multiMain = false } = {}) {
	const moduleRegistry = mock<ModuleRegistry>();
	moduleRegistry.isActive.mockReturnValue(true);
	return new EvalAgentExecutionService(
		mock<Logger>(),
		mock<GlobalConfig>({ multiMainSetup: { enabled: multiMain } }),
		moduleRegistry,
		mock<OutboundHttp>(),
	);
}

/** The messages the agent saw on each `generate` call. */
function generateInputs(generate: ReturnType<typeof vi.fn>): unknown[] {
	return generate.mock.calls.map((call: unknown[]) => call[0]);
}

function turn(
	threadId: string,
	resourceId: string,
	message?: string,
	expectedTurn = 1,
): InstanceAiEvalAgentExecutionRequest {
	return {
		projectId: 'proj-1',
		scenarioHints: 'Customer asks about an order',
		thread: { threadId, resourceId, expectedTurn, ...(message !== undefined ? { message } : {}) },
	};
}

describe('EvalAgentExecutionService multi-turn threads', () => {
	let generate: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.clearAllMocks();
		Container.set(AgentEvaluationService, agentEvaluation);
		vi.mocked(generateAgentScenarioSeed).mockResolvedValue(seed);
		vi.mocked(createLlmMockHandler).mockReturnValue(vi.fn());
		const preparation: AgentEvaluationPreparation = {
			config,
			tools: [],
			skippedFeatures: [],
			buildRuntime,
		};
		agentEvaluation.prepare.mockResolvedValue({ preparation });
		agentEvaluation.evalBackgroundJobs.mockResolvedValue({
			running: 0,
			awaitingApproval: 0,
			unreceived: [],
		});
		generate = vi.fn();
		buildRuntime.mockImplementation(async () => ({
			agent: asStreamingAgent({ generate, close: vi.fn() }),
			runOptions: <T>(options: T) => options,
		}));
	});

	afterEach(() => {
		Container.reset();
	});

	it('opens a thread with the seeded opening message and echoes the thread', async () => {
		generate.mockResolvedValueOnce(reply('It ships tomorrow.'));

		const result = await buildService().executeWithLlmMock(
			'agent-1',
			user,
			turn(THREAD_A, 'user-a'),
		);

		expect(result.success).toBe(true);
		expect(result.finalText).toBe('It ships tomorrow.');
		expect(result.thread).toEqual({
			threadId: THREAD_A,
			resourceId: 'user-a',
			turn: 1,
			userMessage: seed.openingMessage,
		});
		expect(generateInputs(generate)).toEqual([[userText(seed.openingMessage)]]);
	});

	// The thread lives in this main's memory, so a later turn that the load
	// balancer sends to another main could not continue it.
	it('refuses a thread turn with more than one main', async () => {
		const result = await buildService({ multiMain: true }).executeWithLlmMock(
			'agent-1',
			user,
			turn(THREAD_A, 'user-a'),
		);

		expect(result.success).toBe(false);
		expect(result.errors).toEqual([expect.stringContaining('more than one main')]);
		expect(generate).not.toHaveBeenCalled();
	});

	it('keeps one thread across three turns: each turn sees the earlier ones', async () => {
		const service = buildService();
		generate
			.mockResolvedValueOnce(reply('It ships tomorrow.'))
			.mockResolvedValueOnce(reply('Changed to express.'))
			.mockResolvedValueOnce(reply('You are welcome.'));

		await service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a'));
		await service.executeWithLlmMock(
			'agent-1',
			user,
			turn(THREAD_A, 'user-a', 'Make it express', 2),
		);
		const third = await service.executeWithLlmMock(
			'agent-1',
			user,
			turn(THREAD_A, 'user-a', 'Thanks', 3),
		);

		expect(third.thread?.turn).toBe(3);
		expect(generateInputs(generate)[2]).toEqual([
			userText(seed.openingMessage),
			{ role: 'assistant', content: [{ type: 'text', text: 'It ships tomorrow.' }] },
			userText('Make it express'),
			{ role: 'assistant', content: [{ type: 'text', text: 'Changed to express.' }] },
			userText('Thanks'),
		]);
		// One world per simulated user: the seed (and the mocks it steers) is made once.
		expect(generateAgentScenarioSeed).toHaveBeenCalledTimes(1);
		expect(createMcpMockFetch).toHaveBeenCalledTimes(1);
	});

	it('reports only the tool calls of the current turn', async () => {
		const service = buildService();
		generate
			.mockResolvedValueOnce(
				reply('Found it.', { toolCalls: [{ tool: 'lookup', input: {}, output: {} }] }),
			)
			.mockResolvedValueOnce(reply('Done.'));

		await service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a'));
		const second = await service.executeWithLlmMock(
			'agent-1',
			user,
			turn(THREAD_A, 'user-a', 'Cancel it', 2),
		);

		expect(second.toolCalls).toEqual([]);
	});

	it('starts a new thread for the same user with no earlier messages but the same world', async () => {
		const service = buildService();
		generate
			.mockResolvedValueOnce(reply('Noted your nut allergy.'))
			.mockResolvedValueOnce(reply('Here is a nut-free menu.'));

		await service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a'));
		const second = await service.executeWithLlmMock(
			'agent-1',
			user,
			turn(THREAD_B, 'user-a', 'What can I order tonight?'),
		);

		expect(second.thread).toMatchObject({ threadId: THREAD_B, resourceId: 'user-a', turn: 1 });
		expect(generateInputs(generate)[1]).toEqual([userText('What can I order tonight?')]);
		expect(second.seed).toEqual(seed);
		expect(generateAgentScenarioSeed).toHaveBeenCalledTimes(1);
	});

	it('gives each simulated user its own world', async () => {
		const service = buildService();
		generate.mockResolvedValue(reply('Hi.'));

		await service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a'));
		await service.executeWithLlmMock('agent-1', user, turn(THREAD_B, 'user-b'));

		expect(generateAgentScenarioSeed).toHaveBeenCalledTimes(2);
	});

	it('refuses to continue a thread without a message', async () => {
		const service = buildService();
		generate.mockResolvedValue(reply('Hi.'));

		await service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a'));
		const result = await service.executeWithLlmMock(
			'agent-1',
			user,
			turn(THREAD_A, 'user-a', undefined, 2),
		);

		expect(result.success).toBe(false);
		expect(result.errors[0]).toMatch(/needs a message/);
		expect(generate).toHaveBeenCalledTimes(1);
	});

	it('refuses a thread that belongs to another simulated user', async () => {
		const service = buildService();
		generate.mockResolvedValue(reply('Hi.'));

		await service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a'));
		const result = await service.executeWithLlmMock(
			'agent-1',
			user,
			turn(THREAD_A, 'user-b', 'Hello', 2),
		);

		expect(result.success).toBe(false);
		expect(result.errors[0]).toMatch(/belongs to another resource/);
	});

	it('refuses a simulated user that was made for another Agent', async () => {
		const service = buildService();
		generate.mockResolvedValue(reply('Hi.'));

		await service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a'));
		const result = await service.executeWithLlmMock(
			'agent-2',
			user,
			turn(THREAD_B, 'user-a', 'Hello'),
		);

		expect(result.success).toBe(false);
		expect(result.errors[0]).toMatch(/another Agent/);
	});

	it('refuses to continue a thread for another user', async () => {
		const service = buildService();
		generate.mockResolvedValue(reply('Hi.'));
		const otherUser = mock<User>({ id: 'user-2' });

		await service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a'));
		const result = await service.executeWithLlmMock(
			'agent-1',
			otherUser,
			turn(THREAD_A, 'user-a', 'Hello', 2),
		);

		expect(result.success).toBe(false);
		expect(result.errors[0]).toMatch(/Eval thread .* belongs to another Agent or user/);
		expect(generate).toHaveBeenCalledTimes(1);
	});

	it('refuses a later turn of a thread the server does not know (unknown or expired)', async () => {
		const result = await buildService().executeWithLlmMock(
			'agent-1',
			user,
			turn(THREAD_A, 'user-a', 'Make it express', 2),
		);

		expect(result.success).toBe(false);
		expect(result.errors[0]).toMatch(/unknown or expired/);
		expect(generate).not.toHaveBeenCalled();
	});

	it('refuses a turn whose number does not follow the thread', async () => {
		const service = buildService();
		generate.mockResolvedValue(reply('Hi.'));

		await service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a'));
		const result = await service.executeWithLlmMock(
			'agent-1',
			user,
			turn(THREAD_A, 'user-a', 'Hello', 3),
		);

		expect(result.success).toBe(false);
		expect(result.errors[0]).toMatch(/is at turn 1, so the next turn is 2, not 3/);
		expect(generate).toHaveBeenCalledTimes(1);
	});

	it('refuses a second turn for a resource while one is running, and allows it after', async () => {
		const service = buildService();
		let finish: (result: GenerateResult) => void = () => {};
		generate
			.mockImplementationOnce(
				async () => await new Promise<GenerateResult>((resolve) => (finish = resolve)),
			)
			.mockResolvedValueOnce(reply('Second.'));

		const first = service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a'));
		await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
		const overlapping = await service.executeWithLlmMock(
			'agent-1',
			user,
			turn(THREAD_B, 'user-a', 'Hello'),
		);
		finish(reply('First.'));
		await first;
		const after = await service.executeWithLlmMock(
			'agent-1',
			user,
			turn(THREAD_B, 'user-a', 'Hello'),
		);

		expect(overlapping.success).toBe(false);
		expect(overlapping.errors[0]).toMatch(/turn already running/);
		expect(after.success).toBe(true);
	});

	it('drops the world after a final turn', async () => {
		const service = buildService();
		generate.mockResolvedValue(reply('Hi.'));
		const final = turn(THREAD_A, 'user-a');
		if (final.thread) final.thread.final = true;

		await service.executeWithLlmMock('agent-1', user, final);
		const continued = await service.executeWithLlmMock(
			'agent-1',
			user,
			turn(THREAD_A, 'user-a', 'Hello', 2),
		);
		await service.executeWithLlmMock('agent-1', user, turn(THREAD_B, 'user-a', 'Hello'));

		expect(continued.errors[0]).toMatch(/unknown or expired/);
		expect(generateAgentScenarioSeed).toHaveBeenCalledTimes(2);
	});

	it('releases a thread world without running a turn when a final request has no message', async () => {
		const service = buildService();
		generate.mockResolvedValue(reply('Hi.'));
		await service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a'));
		const release = turn(THREAD_A, 'user-a', undefined, 2);
		if (release.thread) release.thread.final = true;

		const released = await service.executeWithLlmMock('agent-1', user, release);
		const continued = await service.executeWithLlmMock(
			'agent-1',
			user,
			turn(THREAD_A, 'user-a', 'Hello', 2),
		);

		expect(released.success).toBe(true);
		expect(released.thread?.turn).toBe(1);
		expect(generate).toHaveBeenCalledTimes(1);
		expect(continued.errors[0]).toMatch(/unknown or expired/);
		expect(agentEvaluation.deleteEvalThreads).toHaveBeenCalledWith({
			projectId: 'proj-1',
			agentId: 'agent-1',
			userId: user.id,
			threadIds: [THREAD_A],
		});
	});

	it('persists each thread once, passes persistence even with memory off, and cleans up on final', async () => {
		const service = buildService();
		generate.mockResolvedValue(reply('Hi.'));
		agentEvaluation.ensureEvalThread.mockResolvedValue({
			n8nAgentSandbox: { projectId: 'proj-1', principalHash: 'hash-1' },
		});

		await service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a'));
		await service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a', 'Follow up', 2));
		const session2Final = turn(THREAD_B, 'user-a', 'New session');
		if (session2Final.thread) session2Final.thread.final = true;
		await service.executeWithLlmMock('agent-1', user, session2Final);

		expect(agentEvaluation.ensureEvalThread).toHaveBeenCalledTimes(2);
		expect(agentEvaluation.ensureEvalThread).toHaveBeenNthCalledWith(1, {
			threadId: THREAD_A,
			agentId: 'agent-1',
			agentName: config.name,
			projectId: 'proj-1',
			userId: user.id,
		});
		expect(agentEvaluation.ensureEvalThread).toHaveBeenNthCalledWith(2, {
			threadId: THREAD_B,
			agentId: 'agent-1',
			agentName: config.name,
			projectId: 'proj-1',
			userId: user.id,
		});
		expect(generate).toHaveBeenCalledTimes(3);
		for (const [index, call] of generate.mock.calls.entries()) {
			expect(call[1]).toMatchObject({
				persistence: {
					threadId: index === 2 ? THREAD_B : THREAD_A,
					resourceId: 'user-a',
					hostMetadata: { n8nAgentSandbox: { projectId: 'proj-1', principalHash: 'hash-1' } },
				},
			});
		}
		expect(agentEvaluation.deleteEvalThreads).toHaveBeenCalledTimes(1);
		expect(agentEvaluation.deleteEvalThreads).toHaveBeenCalledWith({
			projectId: 'proj-1',
			agentId: 'agent-1',
			userId: user.id,
			threadIds: [THREAD_A, THREAD_B],
		});
	});

	it('cleans up persisted threads on a failed final turn and returns structured error when ensureEvalThread throws', async () => {
		const service = buildService();
		generate.mockRejectedValueOnce(new Error('provider down'));
		const finalFail = turn(THREAD_A, 'user-a');
		if (finalFail.thread) finalFail.thread.final = true;

		const failedTurn = await service.executeWithLlmMock('agent-1', user, finalFail);
		expect(failedTurn.success).toBe(false);
		expect(agentEvaluation.deleteEvalThreads).toHaveBeenCalledWith({
			projectId: 'proj-1',
			agentId: 'agent-1',
			userId: user.id,
			threadIds: [THREAD_A],
		});

		agentEvaluation.ensureEvalThread.mockRejectedValueOnce(new Error('Session not found'));
		const persistError = await service.executeWithLlmMock(
			'agent-1',
			user,
			turn(THREAD_B, 'user-b'),
		);
		expect(persistError.success).toBe(false);
		expect(persistError.errors[0]).toMatch(/Failed to persist eval thread: Session not found/);
		expect(persistError.thread?.threadId).toBe(THREAD_B);
	});

	describe('when a world expires', () => {
		const IDLE_PAST_TTL_MS = 3 * 60 * 60 * 1000;

		beforeEach(() => {
			vi.useFakeTimers({ toFake: ['Date'] });
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('deletes the persisted threads of the expired world', async () => {
			const service = buildService();
			generate.mockResolvedValue(reply('Hi.'));
			agentEvaluation.deleteEvalThreads.mockResolvedValue(undefined);

			await service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a'));
			expect(agentEvaluation.deleteEvalThreads).not.toHaveBeenCalled();

			vi.setSystemTime(Date.now() + IDLE_PAST_TTL_MS);
			await service.executeWithLlmMock('agent-1', user, turn(THREAD_B, 'user-b'));

			expect(agentEvaluation.deleteEvalThreads).toHaveBeenCalledWith({
				projectId: 'proj-1',
				agentId: 'agent-1',
				userId: user.id,
				threadIds: [THREAD_A],
			});
		});

		it('persists a reused thread id only after its earlier cleanup finishes', async () => {
			const service = buildService();
			generate.mockResolvedValue(reply('Hi.'));
			let finishCleanup = () => {};
			agentEvaluation.deleteEvalThreads.mockImplementationOnce(
				async () =>
					await new Promise<void>((resolve) => {
						finishCleanup = resolve;
					}),
			);

			await service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a'));
			vi.setSystemTime(Date.now() + IDLE_PAST_TTL_MS);
			const resumed = service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a'));

			await vi.waitFor(() => expect(agentEvaluation.deleteEvalThreads).toHaveBeenCalledTimes(1));
			await new Promise((resolve) => setImmediate(resolve));
			expect(agentEvaluation.ensureEvalThread).toHaveBeenCalledTimes(1);

			finishCleanup();
			const result = await resumed;

			expect(result.success).toBe(true);
			expect(agentEvaluation.ensureEvalThread).toHaveBeenCalledTimes(2);
		});
	});

	it('does not add a failed turn to the thread', async () => {
		const service = buildService();
		generate
			.mockResolvedValueOnce(reply('It ships tomorrow.'))
			.mockRejectedValueOnce(new Error('provider down'))
			.mockResolvedValueOnce(reply('Express it is.'));

		await service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a'));
		const failed = await service.executeWithLlmMock(
			'agent-1',
			user,
			turn(THREAD_A, 'user-a', 'Make it express', 2),
		);
		await service.executeWithLlmMock(
			'agent-1',
			user,
			turn(THREAD_A, 'user-a', 'Make it express', 2),
		);

		expect(failed.success).toBe(false);
		expect(generateInputs(generate)[2]).toEqual([
			userText(seed.openingMessage),
			{ role: 'assistant', content: [{ type: 'text', text: 'It ships tomorrow.' }] },
			userText('Make it express'),
		]);
	});

	it('keeps only the text of a turn that needed approvals', async () => {
		const service = buildService();
		const suspended = reply('', {
			messages: [
				{
					role: 'assistant',
					content: [{ type: 'tool-call', toolCallId: 'tc-1', toolName: 'refund', input: {} }],
				},
			] as unknown as GenerateResult['messages'],
			pendingSuspend: [
				{ runId: 'run-1', toolCallId: 'tc-1', toolName: 'refund', input: {}, suspendPayload: {} },
			],
		});
		generate.mockResolvedValueOnce(suspended).mockResolvedValueOnce(reply('Anything else?'));
		const approve = vi.fn().mockResolvedValue(reply('Refunded.'));
		buildRuntime.mockImplementation(async () => ({
			agent: asStreamingAgent({ generate, approve, close: vi.fn() }),
			runOptions: <T>(options: T) => options,
		}));

		await service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a'));
		await service.executeWithLlmMock('agent-1', user, turn(THREAD_A, 'user-a', 'Thanks', 2));

		expect(generateInputs(generate)[1]).toEqual([
			userText(seed.openingMessage),
			{ role: 'assistant', content: [{ type: 'text', text: 'Refunded.' }] },
			userText('Thanks'),
		]);
	});

	it('keeps the single-shot request unchanged: a string input and no thread', async () => {
		generate.mockResolvedValueOnce(reply('It ships tomorrow.'));

		const result = await buildService().executeWithLlmMock('agent-1', user, {
			projectId: 'proj-1',
		});

		expect(generate).toHaveBeenCalledWith(seed.openingMessage, expect.anything());
		expect(result.thread).toBeUndefined();
	});
});
