import type { AgentMessage, GenerateResult } from '@n8n/agents';
import type { AgentJsonConfig, InstanceAiEvalAgentExecutionRequest } from '@n8n/api-types';
import type { Logger, ModuleRegistry } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';
import type { ExecutionsConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import type {
	AgentEvaluationBackgroundJobs,
	AgentEvaluationPreparation,
	AgentSubAgentUsageReport,
} from '@/modules/agents/evaluation/agent-evaluation.contracts';
import { AgentEvaluationService } from '@/modules/agents/evaluation/agent-evaluation.service';

import { EvalAgentExecutionService } from '../agent-execution.service';
import type { EvalSimGym } from '../sim-gym';
import { generateAgentScenarioSeed } from '../agent-scenario-seed';
import { createMcpMockFetch } from '../mcp-mock-fetch';
import { createLlmMockHandler } from '../mock-handler';
import { asStreamingAgent } from './streaming-agent.fixture';

import { createAiProxyFetch } from '@/utils/ai-proxy-fetch';

vi.mock('@/modules/agents/evaluation/agent-evaluation.service', () => ({
	AgentEvaluationService: class AgentEvaluationService {},
}));
vi.mock('@/utils/ai-proxy-fetch', () => ({ createAiProxyFetch: vi.fn(() => vi.fn()) }));
vi.mock('../agent-scenario-seed', () => ({ generateAgentScenarioSeed: vi.fn() }));
vi.mock('../mcp-mock-fetch', () => ({ createMcpMockFetch: vi.fn(() => vi.fn()) }));
vi.mock('../mock-handler', () => ({ createLlmMockHandler: vi.fn() }));

const agentEvaluation = mock<AgentEvaluationService>();
const user = mock<User>({ id: 'user-1' });
const buildRuntime = vi.fn();

const config = {
	name: 'Research agent',
	model: 'openai/gpt-5',
	credential: 'cred-1',
	instructions: 'Research topics with sub-agents.',
} as unknown as AgentJsonConfig;

const seed = {
	openingMessage: 'Research the EV market',
	globalContext: '',
	toolHints: {},
	warnings: [],
};

const THREAD_A = '6f1c1d2e-0000-4000-8000-00000000000a';
const WAKE_MESSAGE = '<background-jobs-settled>[]</background-jobs-settled>';

const NO_JOBS: AgentEvaluationBackgroundJobs = { running: 0, awaitingApproval: 0, unreceived: [] };
const RUNNING: AgentEvaluationBackgroundJobs = { running: 1, awaitingApproval: 0, unreceived: [] };
const SETTLED: AgentEvaluationBackgroundJobs = {
	running: 0,
	awaitingApproval: 0,
	unreceived: [{ id: 'job-1', title: 'Market size', status: 'completed' }],
	wakeMessage: WAKE_MESSAGE,
};

function userText(text: string): AgentMessage {
	return { role: 'user', content: [{ type: 'text', text }] };
}

function assistantText(text: string): AgentMessage {
	return { role: 'assistant', content: [{ type: 'text', text }] };
}

function reply(text: string, overrides: Partial<GenerateResult> = {}): GenerateResult {
	return {
		runId: `run-${text}`,
		messages: [assistantText(text)],
		toolCalls: [],
		finishReason: 'stop',
		getState: vi.fn(),
		...overrides,
	} as unknown as GenerateResult;
}

const delegated = reply('Research started. I will report back.', {
	toolCalls: [{ tool: 'delegate_subagent', input: { mode: 'background' }, output: {} }],
} as Partial<GenerateResult>);

const reported = reply('Final report: the EV market grows 20% a year.', {
	toolCalls: [{ tool: 'update_plan', input: {}, output: {} }],
} as Partial<GenerateResult>);

function buildService() {
	const executionsConfig = mock<ExecutionsConfig>();
	Object.defineProperty(executionsConfig, 'mode', { get: () => 'regular' });
	const moduleRegistry = mock<ModuleRegistry>();
	moduleRegistry.isActive.mockReturnValue(true);
	return new EvalAgentExecutionService(
		mock<Logger>(),
		executionsConfig,
		moduleRegistry,
		mock<OutboundHttp>(),
		mock<EvalSimGym>(),
	);
}

function generateInputs(generate: ReturnType<typeof vi.fn>): unknown[] {
	return generate.mock.calls.map((call: unknown[]) => call[0]);
}

const singleShot: InstanceAiEvalAgentExecutionRequest = { projectId: 'proj-1' };

function threadTurn(message?: string, expectedTurn = 1): InstanceAiEvalAgentExecutionRequest {
	return {
		projectId: 'proj-1',
		thread: {
			threadId: THREAD_A,
			resourceId: 'eval-user-a',
			expectedTurn,
			...(message !== undefined ? { message } : {}),
		},
	};
}

describe('EvalAgentExecutionService background sub-agent jobs', () => {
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
		agentEvaluation.ensureEvalThread.mockResolvedValue({});
		agentEvaluation.deleteEvalThreads.mockResolvedValue();
		agentEvaluation.consumeEvalBackgroundResults.mockResolvedValue();
		agentEvaluation.evalBackgroundJobs.mockResolvedValue(NO_JOBS);
		agentEvaluation.runEvalWake.mockImplementation(async (_threadId, run) => await run());
		generate = vi.fn();
		buildRuntime.mockImplementation(async () => ({
			agent: asStreamingAgent({ generate, close: vi.fn() }),
			runOptions: <T>(options: T) => options,
		}));
	});

	afterEach(() => {
		Container.reset();
	});

	it('returns the first reply unchanged when the turn starts no background jobs', async () => {
		generate.mockResolvedValueOnce(reply('Here you go.'));

		const result = await buildService().executeWithLlmMock('agent-1', user, singleShot);

		expect(result.finalText).toBe('Here you go.');
		expect(result.backgroundWakes).toBeUndefined();
		expect(generate).toHaveBeenCalledTimes(1);
	});

	it('runs a wake turn with the settled results and reports the final reply', async () => {
		agentEvaluation.evalBackgroundJobs
			.mockResolvedValueOnce(SETTLED)
			.mockResolvedValueOnce(NO_JOBS);
		generate.mockResolvedValueOnce(delegated).mockResolvedValueOnce(reported);

		const result = await buildService().executeWithLlmMock('agent-1', user, singleShot);

		expect(result.success).toBe(true);
		expect(result.finalText).toBe('Final report: the EV market grows 20% a year.');
		expect(result.toolCalls.map((call) => call.tool)).toEqual(['delegate_subagent', 'update_plan']);
		expect(result.backgroundWakes).toEqual({
			firstReplyText: 'Research started. I will report back.',
			wakes: [
				{
					jobs: [{ title: 'Market size', status: 'completed' }],
					finalText: 'Final report: the EV market grows 20% a year.',
					toolCallCount: 1,
				},
			],
		});
		expect(agentEvaluation.consumeEvalBackgroundResults).toHaveBeenCalledWith(expect.any(String), [
			'job-1',
		]);
	});

	it('gives the wake turn the earlier messages when memory is off', async () => {
		agentEvaluation.evalBackgroundJobs
			.mockResolvedValueOnce(SETTLED)
			.mockResolvedValueOnce(NO_JOBS);
		generate.mockResolvedValueOnce(delegated).mockResolvedValueOnce(reported);

		await buildService().executeWithLlmMock('agent-1', user, singleShot);

		expect(generateInputs(generate)[1]).toEqual([
			userText(seed.openingMessage),
			assistantText('Research started. I will report back.'),
			userText(WAKE_MESSAGE),
		]);
	});

	it('waits for running jobs before it wakes the parent', async () => {
		agentEvaluation.evalBackgroundJobs
			.mockResolvedValueOnce(RUNNING)
			.mockResolvedValueOnce(SETTLED)
			.mockResolvedValueOnce(NO_JOBS);
		generate.mockResolvedValueOnce(delegated).mockResolvedValueOnce(reported);

		const result = await buildService().executeWithLlmMock('agent-1', user, singleShot);

		expect(result.finalText).toBe('Final report: the EV market grows 20% a year.');
		expect(agentEvaluation.evalBackgroundJobs).toHaveBeenCalledTimes(3);
	});

	it('deletes the eval thread only after the wake turns end', async () => {
		const order: string[] = [];
		agentEvaluation.evalBackgroundJobs
			.mockResolvedValueOnce(SETTLED)
			.mockResolvedValueOnce(NO_JOBS);
		generate.mockResolvedValueOnce(delegated).mockImplementationOnce(async () => {
			order.push('wake');
			return reported;
		});
		agentEvaluation.deleteEvalThreads.mockImplementation(async () => {
			order.push('cleanup');
		});

		await buildService().executeWithLlmMock('agent-1', user, singleShot);

		expect(order).toEqual(['wake', 'cleanup']);
	});

	it('fails the run when jobs still run at the end of the budget', async () => {
		agentEvaluation.evalBackgroundJobs.mockResolvedValue(RUNNING);
		generate.mockResolvedValueOnce(delegated);

		const result = await buildService().executeWithLlmMock('agent-1', user, {
			...singleShot,
			timeoutMs: 50,
		});

		expect(result.success).toBe(false);
		expect(result.errors).toEqual([expect.stringContaining('1 background job(s) still running')]);
		expect(result.finalText).toBe('Research started. I will report back.');
		expect(agentEvaluation.deleteEvalThreads).toHaveBeenCalled();
	});

	it('fails the run when a background job waits for an approval', async () => {
		agentEvaluation.evalBackgroundJobs.mockResolvedValue({
			running: 0,
			awaitingApproval: 1,
			unreceived: [],
		});
		generate.mockResolvedValueOnce(delegated);

		const result = await buildService().executeWithLlmMock('agent-1', user, singleShot);

		expect(result.success).toBe(false);
		expect(result.errors).toEqual([expect.stringContaining('waits for an approval')]);
	});

	it('keeps the first reply and fails the run when reading the jobs fails', async () => {
		agentEvaluation.evalBackgroundJobs.mockRejectedValue(new Error('database is gone'));
		generate.mockResolvedValueOnce(delegated);

		const result = await buildService().executeWithLlmMock('agent-1', user, singleShot);

		expect(result.success).toBe(false);
		expect(result.finalText).toBe('Research started. I will report back.');
		expect(result.errors).toEqual([
			'Reading the background jobs of the eval thread failed: database is gone',
		]);
		expect(agentEvaluation.deleteEvalThreads).toHaveBeenCalled();
	});

	it('adds the model turns and usage of the wake to those of the first reply', async () => {
		agentEvaluation.evalBackgroundJobs
			.mockResolvedValueOnce(SETTLED)
			.mockResolvedValueOnce(NO_JOBS);
		generate
			.mockResolvedValueOnce({ ...delegated, usage: { promptTokens: 100, completionTokens: 10 } })
			.mockResolvedValueOnce({ ...reported, usage: { promptTokens: 300, completionTokens: 30 } });

		const result = await buildService().executeWithLlmMock('agent-1', user, singleShot);

		expect(result.usage).toEqual({ inputTokens: 400, outputTokens: 40 });
	});

	it('times the turn and its wakes as one turn, from its start to the end of the last wake', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const start = Date.parse('2026-12-15T10:00:00.000Z');
		vi.setSystemTime(start);
		agentEvaluation.evalBackgroundJobs
			.mockImplementationOnce(async () => {
				vi.setSystemTime(start + 5_000);
				return SETTLED;
			})
			.mockResolvedValueOnce(NO_JOBS);
		generate
			.mockImplementationOnce(async () => {
				vi.setSystemTime(start + 1_000);
				return { ...delegated, usage: { promptTokens: 100, completionTokens: 10, cost: 0.1 } };
			})
			.mockImplementationOnce(async () => {
				vi.setSystemTime(start + 7_000);
				return { ...reported, usage: { promptTokens: 300, completionTokens: 30, cost: 0.2 } };
			});

		try {
			const result = await buildService().executeWithLlmMock('agent-1', user, singleShot);

			expect(result.turnTimings).toEqual([
				{
					startedAt: '2026-12-15T10:00:00.000Z',
					// The first reply streams its delegation call at 1s.
					firstTokenMs: 1_000,
					firstToolCallMs: 1_000,
					endMs: 7_000,
					usage: { inputTokens: 400, outputTokens: 40, costUsd: expect.closeTo(0.3) },
				},
			]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('gives the turn the usage of the background sub-agents it waited for', async () => {
		agentEvaluation.evalBackgroundJobs
			.mockImplementationOnce(async () => {
				const instrumentation = buildRuntime.mock.calls[0][0] as {
					onSubAgentUsage: (report: AgentSubAgentUsageReport) => void;
				};
				instrumentation.onSubAgentUsage({
					subAgentId: 'agent-2',
					subAgentName: 'Researcher',
					mode: 'background',
					model: 'openai/gpt-5-mini',
					usage: { promptTokens: 700, completionTokens: 70, totalTokens: 770, cost: 0.3 },
				});
				return SETTLED;
			})
			.mockResolvedValueOnce(NO_JOBS);
		generate.mockResolvedValueOnce(delegated).mockResolvedValueOnce(reported);

		const result = await buildService().executeWithLlmMock('agent-1', user, singleShot);

		const background = {
			agent: 'agent-2',
			agentName: 'Researcher',
			mode: 'background',
			model: 'openai/gpt-5-mini',
			usage: { inputTokens: 700, outputTokens: 70, costUsd: 0.3 },
		};
		expect(result.subAgentUsage).toEqual([background]);
		expect(result.turnTimings).toHaveLength(1);
		expect(result.turnTimings?.[0].subAgentUsage).toEqual([background]);
		// The parent replies report no usage: none of the sub-agent's is added to it.
		expect(result.usage).toBeUndefined();
	});

	it('runs the wake turn as an active wake of the eval thread', async () => {
		const order: string[] = [];
		agentEvaluation.evalBackgroundJobs
			.mockResolvedValueOnce(SETTLED)
			.mockResolvedValueOnce(NO_JOBS);
		agentEvaluation.runEvalWake.mockImplementation(async (_threadId, run) => {
			order.push('wake start');
			const result = await run();
			order.push('wake end');
			return result;
		});
		generate.mockResolvedValueOnce(delegated).mockImplementationOnce(async () => {
			order.push('wake turn');
			return reported;
		});
		agentEvaluation.consumeEvalBackgroundResults.mockImplementation(async () => {
			order.push('consume');
		});

		await buildService().executeWithLlmMock('agent-1', user, singleShot);

		expect(order).toEqual(['wake start', 'wake turn', 'wake end', 'consume']);
	});

	it('stops with an error and runs no second wake when marking the results fails', async () => {
		agentEvaluation.evalBackgroundJobs.mockResolvedValue(SETTLED);
		agentEvaluation.consumeEvalBackgroundResults.mockRejectedValue(new Error('write failed'));
		generate.mockResolvedValueOnce(delegated).mockResolvedValueOnce(reported);

		const result = await buildService().executeWithLlmMock('agent-1', user, singleShot);

		expect(generate).toHaveBeenCalledTimes(2);
		expect(result.success).toBe(false);
		expect(result.finalText).toBe('Final report: the EV market grows 20% a year.');
		expect(result.errors).toEqual([
			'Marking the background results as received failed: write failed',
		]);
	});

	it('starts no wake when the budget ends as the jobs settle', async () => {
		agentEvaluation.evalBackgroundJobs.mockImplementation(async () => {
			await new Promise((resolve) => setTimeout(resolve, 80));
			return SETTLED;
		});
		generate.mockResolvedValueOnce(delegated);

		const result = await buildService().executeWithLlmMock('agent-1', user, {
			...singleShot,
			timeoutMs: 50,
		});

		expect(generate).toHaveBeenCalledTimes(1);
		expect(result.success).toBe(false);
		expect(result.errors).toEqual([
			'The eval budget ended before the Agent received the results of 1 background job(s)',
		]);
	});

	it('reports the configured budget when a wake turn runs out of time', async () => {
		agentEvaluation.evalBackgroundJobs.mockResolvedValue(SETTLED);
		generate
			.mockImplementationOnce(async () => {
				await new Promise((resolve) => setTimeout(resolve, 700));
				return delegated;
			})
			.mockImplementationOnce(
				async (_input: unknown, options: { abortSignal: AbortSignal }) =>
					await new Promise((_resolve, reject) => {
						options.abortSignal.addEventListener('abort', () => reject(new Error('aborted')));
					}),
			);

		const result = await buildService().executeWithLlmMock('agent-1', user, {
			...singleShot,
			timeoutMs: 1_600,
		});

		expect(result.success).toBe(false);
		expect(result.errors).toEqual(['Agent run exceeded its 2s eval budget and was stopped']);
	});

	it('keeps the wake exchange in the thread for the next turn', async () => {
		const service = buildService();
		agentEvaluation.evalBackgroundJobs
			.mockResolvedValueOnce(SETTLED)
			.mockResolvedValueOnce(NO_JOBS)
			.mockResolvedValue(NO_JOBS);
		generate
			.mockResolvedValueOnce(delegated)
			.mockResolvedValueOnce(reported)
			.mockResolvedValueOnce(reply('You are welcome.'));

		const first = await service.executeWithLlmMock('agent-1', user, threadTurn());
		await service.executeWithLlmMock('agent-1', user, threadTurn('Thanks', 2));

		expect(first.thread?.turn).toBe(1);
		expect(generateInputs(generate)[2]).toEqual([
			userText(seed.openingMessage),
			assistantText('Research started. I will report back.'),
			userText(WAKE_MESSAGE),
			assistantText('Final report: the EV market grows 20% a year.'),
			userText('Thanks'),
		]);
	});
	describe('calls that background sub-agents make while the harness waits', () => {
		const mcpConfig = {
			...config,
			mcpServers: [{ name: 'Search', url: 'https://search.example.com/mcp' }],
		} as unknown as AgentJsonConfig;

		/** Simulate a background sub-agent's mocked MCP call, as the runtime reports it. */
		async function subAgentMcpCall() {
			const mcpMockOptions = vi.mocked(createMcpMockFetch).mock.calls[0][0];
			mcpMockOptions.onToolCall({
				serverName: 'Search',
				toolName: 'search_market',
				args: { query: 'EV market' },
				result: { text: 'EV sales grow', isError: false },
			});
			const instrumentation = buildRuntime.mock.calls[0][0] as {
				onMcpToolCallSettled: (event: {
					serverName: string;
					toolName: string;
					modelToolName?: string;
					success: boolean;
				}) => Promise<void> | void;
			};
			await instrumentation.onMcpToolCallSettled({
				serverName: 'Search',
				toolName: 'search_market',
				modelToolName: 'Search_search_market',
				success: true,
			});
		}

		it('reports them in the wake turn that receives the results', async () => {
			agentEvaluation.prepare.mockResolvedValue({
				preparation: { config: mcpConfig, tools: [], skippedFeatures: [], buildRuntime },
			});
			agentEvaluation.evalBackgroundJobs
				.mockImplementationOnce(async () => {
					await subAgentMcpCall();
					return RUNNING;
				})
				.mockResolvedValueOnce(SETTLED)
				.mockResolvedValueOnce(NO_JOBS);
			generate.mockResolvedValueOnce(delegated).mockResolvedValueOnce(reported);

			const result = await buildService().executeWithLlmMock('agent-1', user, singleShot);

			expect(result.toolCalls.map((call) => call.tool)).toEqual([
				'delegate_subagent',
				'Search_search_market',
				'update_plan',
			]);
			expect(result.toolCalls[1]).toMatchObject({ kind: 'mcp', mocked: true });
			expect(result.toolCalls[1].interceptedRequests).toEqual([
				expect.objectContaining({ requestBody: { query: 'EV market' } }),
			]);
			expect(result.backgroundWakes?.wakes[0].toolCallCount).toBe(2);
		});

		it('reports them after the last wake turn when no further wake runs', async () => {
			agentEvaluation.prepare.mockResolvedValue({
				preparation: { config: mcpConfig, tools: [], skippedFeatures: [], buildRuntime },
			});
			agentEvaluation.evalBackgroundJobs
				.mockResolvedValueOnce(SETTLED)
				.mockImplementationOnce(async () => {
					await subAgentMcpCall();
					return NO_JOBS;
				});
			generate.mockResolvedValueOnce(delegated).mockResolvedValueOnce(reported);

			const result = await buildService().executeWithLlmMock('agent-1', user, singleShot);

			expect(result.toolCalls.map((call) => call.tool)).toEqual([
				'delegate_subagent',
				'update_plan',
				'Search_search_market',
			]);
			expect(result.backgroundWakes?.wakes[0].toolCallCount).toBe(2);
		});

		it('records their model calls, also after a wake turn', async () => {
			vi.mocked(createAiProxyFetch).mockReturnValue(async () => new Response('{}'));
			agentEvaluation.evalBackgroundJobs
				.mockResolvedValueOnce(SETTLED)
				.mockImplementationOnce(async () => {
					const instrumentation = buildRuntime.mock.calls[0][0] as {
						modelFetch: (url: string, init?: RequestInit) => Promise<Response>;
					};
					await instrumentation.modelFetch('https://api.openai.com/v1/sub-agent', {
						method: 'POST',
						body: '{}',
					});
					return NO_JOBS;
				});
			generate.mockResolvedValueOnce(delegated).mockResolvedValueOnce(reported);

			const result = await buildService().executeWithLlmMock('agent-1', user, singleShot);

			expect(result.modelTurns).toEqual([
				expect.objectContaining({ url: 'https://api.openai.com/v1/sub-agent' }),
			]);
		});
	});
});
