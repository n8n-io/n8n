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
} from '@/modules/agents/evaluation/agent-evaluation.contracts';
import { AgentEvaluationService } from '@/modules/agents/evaluation/agent-evaluation.service';

import { EvalAgentExecutionService } from '../agent-execution.service';
import { generateAgentScenarioSeed } from '../agent-scenario-seed';
import { createLlmMockHandler } from '../mock-handler';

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
		generate = vi.fn();
		buildRuntime.mockImplementation(async () => ({ generate, close: vi.fn() }));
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
});
