import type { Logger } from '@n8n/backend-common';
import type { OperationContext, TransactionRunner, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { BadRequestError, ConflictError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { AgentExecutionThreadRepository } from '@/modules/agents/repositories/agent-execution-thread.repository';
import type { AgentExecutionRepository } from '@/modules/agents/repositories/agent-execution.repository';
import type { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { HttpGuardService } from '@/modules/mcp-guard/http-guard.service';
import { McpGuardService } from '@/modules/mcp-guard/mcp-guard.service';
import { ReplayRecording, ReplayStore } from '@/modules/mcp-guard/replay-store';

import type {
	GoldCaseConversation,
	GoldCaseConversationRunner,
} from '../../gold-case/gold-case-conversation.service';
import type { GoldCaseRepository } from '../../repositories/gold-case.repository';
import type {
	ComparisonRow,
	ModelComparisonRepository,
} from '../../repositories/model-comparison.repository';
import type {
	ModelComparisonRunRepository,
	NewRun,
	RunRow,
} from '../../repositories/model-comparison-run.repository';
import type { SessionGoalChecker } from '../../session-goal/session-goal-checker.service';
import { BUDGET_USED_UP, type ComparisonBudget } from '../comparison-budget';
import type { ComparisonPlan, ModelComparisonPlanner } from '../comparison-planner.service';
import {
	SPEND_CAP_USED_UP,
	HEARTBEAT_INTERVAL_MS,
	MAX_PARALLEL_RUNS,
	MAX_RUNNING_COMPARISONS,
	STALE_AFTER_MS,
	STOP_TIMEOUT_MS,
} from '../constants';
import { ModelComparisonRunner, NO_RECORDING_REASON } from '../model-comparison-runner.service';
import type { ReplaySessions } from '../replay-sessions';

const { mcpEndRun, httpEndRun } = vi.hoisted(() => ({
	mcpEndRun: vi.fn(),
	httpEndRun: vi.fn(),
}));

const BASELINE = { model: 'openai/gpt-4o-mini', credential: 'cred-1' };
const CANDIDATE = { model: 'openai/gpt-4o', credential: 'cred-1' };
const OTHER = { model: 'anthropic/claude-sonnet-4', credential: 'cred-2' };
/** An earlier scheduled check of the candidate. */
const OLD_CHECK = {
	id: 'old',
	createdBy: 'user-0',
	trigger: 'schedule',
	status: 'completed',
	baseline: BASELINE,
	models: [CANDIDATE],
} as unknown as ComparisonRow;

const SESSION = {
	thread: {
		id: 's',
		agentId: 'agent-1',
		agentName: 'Agent',
		title: null,
		sessionNumber: 1,
		createdAt: new Date(0),
		updatedAt: new Date(0),
	},
	executions: [],
} as GoldCaseConversation['session'];

const plan = (overrides: Partial<ComparisonPlan> = {}): ComparisonPlan => ({
	baseline: BASELINE,
	candidates: [CANDIDATE],
	repeats: 2,
	cases: [
		{
			goldCaseId: 'case-1',
			threadId: 'thread-1',
			caseTitle: 'Where is my order?',
			goal: 'Find the order',
			userMessages: ['Where is my order?'],
		},
	],
	skipped: [],
	totalRuns: 4,
	estimatedCostUsd: null,
	safeTestingEnabled: true,
	...overrides,
});

type ConversationOptions = Parameters<GoldCaseConversationRunner['run']>[2];

describe('ModelComparisonRunner', () => {
	const user = mock<User>({ id: 'user-1' });
	const planner = mock<ModelComparisonPlanner>();
	const comparisons = mock<ModelComparisonRepository>();
	const runs = mock<ModelComparisonRunRepository>();
	const executionRepository = mock<AgentExecutionRepository>();
	const goalChecker = mock<SessionGoalChecker>();
	const threads = mock<AgentExecutionThreadRepository>();
	const budget = mock<ComparisonBudget>();
	const goldCases = mock<GoldCaseRepository>();
	const agents = mock<AgentRepository>();
	const txContext = { tx: 'replay' } as unknown as OperationContext;
	const txRunner = mock<TransactionRunner>();
	const replaySessions = mock<ReplaySessions>();
	const logger = mock<Logger>();
	const conversationRun = vi.fn<GoldCaseConversationRunner['run']>();
	const conversation = { run: conversationRun } as unknown as GoldCaseConversationRunner;

	let replayStore: ReplayStore;
	let rows: Map<string, RunRow>;
	let calls: number;
	let events: string[];
	// What a test does inside a conversation, after the guard hook ran. `index` is the order of the call.
	let behavior: (index: number, sessionId: string, options: ConversationOptions) => Promise<void>;
	let outcome: (index: number) => Partial<GoldCaseConversation>;

	// One instance for a test: it holds the jobs that `cancel` aborts.
	let instance: ModelComparisonRunner | undefined;
	const runner = () =>
		(instance ??= new ModelComparisonRunner(
			logger,
			planner,
			comparisons,
			runs,
			conversation,
			replayStore,
			executionRepository,
			goalChecker,
			threads,
			budget,
			goldCases,
			agents,
			txRunner,
			replaySessions,
		));

	const start = async (models = [CANDIDATE]) =>
		await runner().start(user, 'project-1', 'agent-1', { models });

	const comparisonStatuses = () =>
		comparisons.update.mock.calls.map(([, patch]) => patch.status).filter(Boolean);

	const finished = async () =>
		await vi.waitFor(() => {
			expect(comparisonStatuses().some((s) => s !== 'running')).toBe(true);
		});

	const rowPatches = (runId: string) =>
		runs.update.mock.calls.filter(([id]) => id === runId).map(([, patch]) => patch);

	const lastPatch = (runId: string) => rowPatches(runId).at(-1);

	beforeEach(() => {
		vi.clearAllMocks();
		replayStore = new ReplayStore();
		instance = undefined;
		rows = new Map();
		calls = 0;
		events = [];
		behavior = async () => {};
		outcome = () => ({});

		threads.renameOwned.mockResolvedValue(true);
		goldCases.findThreadIds.mockResolvedValue(new Set());
		threads.markReplay.mockResolvedValue(true);
		agents.existsByIdAndProjectId.mockResolvedValue(true);
		txRunner.run.mockImplementation(async (_ctx, work) => await work(txContext));
		mcpEndRun.mockReset().mockResolvedValue(undefined);
		httpEndRun.mockReset().mockResolvedValue(undefined);
		Container.set(McpGuardService, { endRun: mcpEndRun } as unknown as McpGuardService);
		Container.set(HttpGuardService, { endRun: httpEndRun } as unknown as HttpGuardService);
		comparisons.listScheduledIdsBefore.mockResolvedValue([]);
		comparisons.remove.mockResolvedValue(true);
		comparisons.removeIfFinished.mockResolvedValue(true);
		planner.plan.mockResolvedValue(plan());
		planner.resolveGoals.mockImplementation(async (_user, _project, _agent, cases) => ({
			cases,
			skipped: [],
		}));
		comparisons.createIfIdle.mockResolvedValue({ id: 'cmp-1' } as ComparisonRow);
		budget.isUsedUp.mockResolvedValue(false);
		comparisons.update.mockResolvedValue();
		comparisons.touch.mockResolvedValue();
		comparisons.hasUnfinished.mockResolvedValue(false);
		comparisons.markStaleAsFailed.mockResolvedValue(0);
		comparisons.find.mockResolvedValue({ id: 'cmp-1' } as ComparisonRow);
		runs.insertMany.mockImplementation(async (input: NewRun[]) => {
			input.forEach((row, index) => {
				rows.set(`run-${index}`, { ...row, id: `run-${index}`, status: 'queued' } as RunRow);
			});
			return [...rows.values()];
		});
		runs.update.mockImplementation(async (id, patch) => {
			const row = rows.get(id);
			if (row) Object.assign(row, patch);
		});
		runs.listByComparison.mockImplementation(async () => [...rows.values()]);
		executionRepository.findUsageByThreadId.mockResolvedValue([
			{
				id: 'e1',
				cost: 0.1,
				promptTokens: 10,
				completionTokens: 5,
				totalTokens: 15,
				duration: 100,
			},
		] as never);
		executionRepository.findChildUsageByParentIds.mockResolvedValue([]);
		executionRepository.findToolCallTimeByIds.mockResolvedValue(new Map());
		goalChecker.check.mockResolvedValue({
			status: 'completed',
			goal: 'Find the order',
			verdict: 'achieved',
			reason: 'It did.',
			usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, cost: 0.02 },
			latencyMs: 5,
		});
		conversationRun.mockImplementation(async (_seed, _ctx, options) => {
			const index = calls++;
			const sessionId = `session-${index}`;
			events.push(`start:${index}`);
			await options?.beforeFirstTurn?.(sessionId);
			await behavior(index, sessionId, options);
			await options?.afterFirstTurn?.(sessionId);
			events.push(`end:${index}`);
			return {
				sessionId,
				turns: [{ userMessage: 'Hi', response: 'Hello', executionId: 'e1' }],
				stopReason: 'goal_reached',
				session: SESSION,
				...outcome(index),
			} as GoldCaseConversation;
		});
	});

	it('labels the replay session of each run with its model and number', async () => {
		await start();
		await finished();

		const labels = threads.renameOwned.mock.calls.map(([, , threadId, title]) => [threadId, title]);
		expect(labels).toEqual(
			expect.arrayContaining([
				['session-0', 'Replay: openai/gpt-4o-mini #1'],
				['session-1', 'Replay: openai/gpt-4o-mini #2'],
				['session-2', 'Replay: openai/gpt-4o #1'],
				['session-3', 'Replay: openai/gpt-4o #2'],
			]),
		);
		expect(threads.renameOwned).toHaveBeenCalledWith(
			'agent-1',
			'user-1',
			'session-0',
			expect.any(String),
			{},
		);
	});

	it('marks each replay session as a replay once its first turn has ended', async () => {
		await start();
		await finished();

		expect(threads.markReplay.mock.calls.map(([threadId]) => threadId).sort()).toEqual([
			'session-0',
			'session-1',
			'session-2',
			'session-3',
		]);
	});

	it('stores the session of a run before its first turn, so the report can show it live', async () => {
		const storedBeforeTheTurn: boolean[] = [];
		behavior = async (index, sessionId) => {
			storedBeforeTheTurn.push(
				rowPatches(`run-${index}`).some((patch) => patch?.sessionId === sessionId),
			);
		};

		await start();
		await finished();

		expect(storedBeforeTheTurn).toHaveLength(4);
		expect(storedBeforeTheTurn.every(Boolean)).toBe(true);
	});

	it('keeps a run when its session cannot be labelled', async () => {
		threads.renameOwned.mockRejectedValue(new Error('db down'));

		await start();
		await finished();

		expect(lastPatch('run-0')).toMatchObject({ status: 'completed' });
		expect(logger.warn).toHaveBeenCalled();
	});

	it('returns the id while the job still finds the goals, and before the job ends', async () => {
		let goalsFound: () => void = () => {};
		const goals = new Promise<void>((resolve) => {
			goalsFound = resolve;
		});
		planner.resolveGoals.mockImplementation(async (_user, _project, _agent, cases) => {
			await goals;
			return { cases, skipped: [] };
		});
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		behavior = async (index) => {
			if (index === 0) await gate;
		};

		const result = await start();

		expect(result).toEqual({ id: 'cmp-1' });
		expect(planner.plan).toHaveBeenCalledWith(
			user,
			'project-1',
			'agent-1',
			{ models: [CANDIDATE] },
			{ resolveGoals: false },
		);
		expect(runs.insertMany).not.toHaveBeenCalled();
		goalsFound();
		await vi.waitFor(() =>
			expect(comparisons.update).toHaveBeenCalledWith(
				'cmp-1',
				expect.objectContaining({ status: 'running' }),
			),
		);
		expect(comparisonStatuses()).not.toContain('completed');
		release();
		await finished();
		expect(comparisonStatuses().at(-1)).toBe('completed');
	});

	it('creates the comparison and the queued runs of the plan in order', async () => {
		await start();
		await finished();

		expect(comparisons.createIfIdle).toHaveBeenCalledWith({
			agentId: 'agent-1',
			createdBy: 'user-1',
			baseline: BASELINE,
			models: [CANDIDATE],
			repeats: 2,
			skipped: [],
			trigger: 'manual',
			spendCapUsd: null,
		});
		const inserted = runs.insertMany.mock.calls[0][0];
		expect(inserted.map((r) => `${r.isBaseline ? 'base' : 'cand'}#${r.repeatIndex}`)).toEqual([
			'base#0',
			'base#1',
			'cand#0',
			'cand#1',
		]);
		expect(inserted[2]).toMatchObject({
			comparisonId: 'cmp-1',
			goldCaseId: 'case-1',
			originalThreadId: 'thread-1',
			caseTitle: 'Where is my order?',
			modelKey: 'openai/gpt-4o@cred-1',
			model: 'openai/gpt-4o',
			isBaseline: false,
		});
	});

	it('stores the goal of each case on its runs, so a later edit of the goal does not change them', async () => {
		planner.resolveGoals.mockImplementation(async (_user, _project, _agent, cases) => ({
			cases: cases.map((item) => ({ ...item, goal: 'Resolved goal' })),
			skipped: [],
		}));

		await start();
		await finished();

		const inserted = runs.insertMany.mock.calls[0][0];
		expect(inserted).toHaveLength(4);
		expect(inserted.every((row) => row.goal === 'Resolved goal')).toBe(true);
	});

	it('stores the user messages of each case on its runs, so a later turn of the chat does not change them', async () => {
		await start();
		await finished();

		const inserted = runs.insertMany.mock.calls[0][0];
		expect(inserted).toHaveLength(4);
		expect(inserted.every((row) => row.userMessages?.join('|') === 'Where is my order?')).toBe(
			true,
		);
	});

	it('finds the goals in the job, stores the skipped cases and makes runs for the others only', async () => {
		const kept = plan().cases[0];
		const missing = { ...kept, goldCaseId: 'c9', threadId: 't9', goal: '' };
		planner.plan.mockResolvedValue(plan({ cases: [kept, missing] }));
		const skipped = [
			{ goldCaseId: 'c9', threadId: 't9', caseTitle: kept.caseTitle, reason: 'No goal.' },
		];
		planner.resolveGoals.mockResolvedValue({ cases: [kept], skipped });

		await start();
		await finished();

		expect(comparisons.createIfIdle).toHaveBeenCalledWith(expect.objectContaining({ skipped: [] }));
		expect(planner.resolveGoals).toHaveBeenCalledWith(user, 'project-1', 'agent-1', [
			kept,
			missing,
		]);
		expect(comparisons.update).toHaveBeenCalledWith('cmp-1', { skipped });
		const inserted = runs.insertMany.mock.calls[0][0];
		expect(new Set(inserted.map((row) => row.goldCaseId))).toEqual(new Set(['case-1']));
		expect(comparisonStatuses().at(-1)).toBe('completed');
	});

	it('stores the skipped cases, then fails the comparison, when no case has a goal', async () => {
		const skipped = [
			{ goldCaseId: 'case-1', threadId: 'thread-1', caseTitle: 'Case', reason: 'No goal.' },
		];
		planner.resolveGoals.mockResolvedValue({ cases: [], skipped });

		await start();
		await finished();

		expect(comparisons.update).toHaveBeenCalledWith('cmp-1', { skipped });
		expect(comparisons.update).toHaveBeenCalledWith(
			'cmp-1',
			expect.objectContaining({
				status: 'failed',
				error: 'No gold case to replay: every gold case was skipped. No goal.',
			}),
		);
		const order = comparisons.update.mock.calls.map(([, patch]) => patch);
		expect(order.findIndex((patch) => 'skipped' in patch)).toBeLessThan(
			order.findIndex((patch) => patch.status === 'failed'),
		);
		expect(runs.insertMany).not.toHaveBeenCalled();
		expect(conversationRun).not.toHaveBeenCalled();
	});

	it('ends the comparison as cancelled when the cancel comes during the goal step', async () => {
		let goalsFound: () => void = () => {};
		const goals = new Promise<void>((resolve) => {
			goalsFound = resolve;
		});
		const skipped = [
			{ goldCaseId: 'case-1', threadId: 'thread-1', caseTitle: 'Case', reason: 'No goal.' },
		];
		planner.resolveGoals.mockImplementation(async () => {
			await goals;
			return { cases: [], skipped };
		});

		await start();
		expect(await runner().cancel('agent-1', 'cmp-1')).toBe(true);
		goalsFound();
		await finished();

		expect(comparisonStatuses().at(-1)).toBe('cancelled');
		expect(conversationRun).not.toHaveBeenCalled();
	});

	describe('one comparison at a time', () => {
		const hold = () => {
			let release: () => void = () => {};
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			behavior = async () => await gate;
			return () => release();
		};

		it('refuses a second comparison of an agent while the first runs, and starts one after it ends', async () => {
			const release = hold();
			await start();
			comparisons.hasUnfinished.mockResolvedValueOnce(true);

			await expect(start()).rejects.toThrow(ConflictError);
			await expect(
				(async () => {
					comparisons.hasUnfinished.mockResolvedValueOnce(true);
					return await start();
				})(),
			).rejects.toThrow('Wait for it to end or cancel it.');
			expect(comparisons.createIfIdle).toHaveBeenCalledTimes(1);
			expect(comparisons.hasUnfinished).toHaveBeenCalledWith('agent-1');

			release();
			await finished();
			comparisons.createIfIdle.mockResolvedValue({ id: 'cmp-2' } as ComparisonRow);
			expect(await start()).toEqual({ id: 'cmp-2' });
		});

		it('refuses a start when the locked check finds a comparison of another main, and keeps no slot', async () => {
			comparisons.createIfIdle.mockResolvedValueOnce(null);

			await expect(start()).rejects.toBeInstanceOf(ConflictError);

			comparisons.createIfIdle.mockResolvedValueOnce({ id: 'cmp-9' } as ComparisonRow);
			expect(await start()).toEqual({ id: 'cmp-9' });
		});

		it('ends the comparisons with no heartbeat before it checks the agent', async () => {
			await start();

			expect(comparisons.markStaleAsFailed.mock.invocationCallOrder[0]).toBeLessThan(
				comparisons.hasUnfinished.mock.invocationCallOrder[0],
			);
		});

		it('refuses a second start of an agent that comes while the first one is still checked', async () => {
			// The first start has not written its row yet, so the database check passes for both.
			const [first, second] = await Promise.allSettled([start(), start()]);

			expect(first.status).toBe('fulfilled');
			expect(second).toMatchObject({ status: 'rejected', reason: expect.any(ConflictError) });
			expect(comparisons.createIfIdle).toHaveBeenCalledTimes(1);
			await finished();
		});

		it('counts the starts that are still checked against MAX_RUNNING_COMPARISONS', async () => {
			const release = hold();
			let next = 0;
			comparisons.createIfIdle.mockImplementation(
				async () => ({ id: `cmp-${next++}` }) as ComparisonRow,
			);

			const results = await Promise.allSettled(
				Array.from(
					{ length: MAX_RUNNING_COMPARISONS + 1 },
					async (_, index) =>
						await runner().start(user, 'project-1', `agent-${index}`, { models: [CANDIDATE] }),
				),
			);

			expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(1);
			expect(comparisons.createIfIdle).toHaveBeenCalledTimes(MAX_RUNNING_COMPARISONS);
			release();
		});

		it('refuses a comparison when MAX_RUNNING_COMPARISONS jobs run on this instance', async () => {
			const release = hold();
			let next = 0;
			comparisons.createIfIdle.mockImplementation(
				async () => ({ id: `cmp-${next++}` }) as ComparisonRow,
			);
			for (let index = 0; index < MAX_RUNNING_COMPARISONS; index++) await start();

			await expect(start()).rejects.toThrow('Too many model comparisons are running.');
			expect(comparisons.createIfIdle).toHaveBeenCalledTimes(MAX_RUNNING_COMPARISONS);
			release();
		});
	});

	it('does not create anything when the plan is refused', async () => {
		planner.plan.mockRejectedValue(new BadRequestError('The guard is off.'));

		await expect(start()).rejects.toThrow('The guard is off.');
		expect(comparisons.createIfIdle).not.toHaveBeenCalled();
	});

	it('finishes the first baseline run of a case before any other run of that case starts', async () => {
		await start();
		await finished();

		expect(events[0]).toBe('start:0');
		expect(events.indexOf('end:0')).toBeLessThan(events.indexOf('start:1'));
		expect(events.indexOf('end:0')).toBeLessThan(events.indexOf('start:2'));
		expect(events.indexOf('end:0')).toBeLessThan(events.indexOf('start:3'));
	});

	it('saves the recording of the first baseline run under comparisonId:goldCaseId', async () => {
		behavior = async (index, sessionId) => {
			if (index === 0)
				replayStore.recordingFor(`agent-1-${sessionId}`)?.record('k1', { a: 1 }, false);
		};

		await start();
		await finished();

		const recording = await replayStore.loadRecording('cmp-1:case-1');
		expect(recording?.entries()).toEqual([{ key: 'k1', overlay: { a: 1 }, shallow: false }]);
	});

	it('runs the candidates on the model override and the baseline on the saved model', async () => {
		await start();
		await finished();

		const overrides = conversationRun.mock.calls.map(([, , options]) => options?.modelOverride);
		expect(overrides.filter((o) => o === undefined)).toHaveLength(2);
		expect(overrides.filter((o) => o?.model === CANDIDATE.model)).toEqual([CANDIDATE, CANDIDATE]);
	});

	it('records the first start of each candidate on the comparison, and not of the baseline', async () => {
		await start();
		await finished();

		const recorded = comparisons.recordCandidateStart.mock.calls;
		expect(recorded).toHaveLength(2);
		for (const [comparisonId, modelKey, at] of recorded) {
			expect(comparisonId).toBe('cmp-1');
			expect(modelKey).toBe(`${CANDIDATE.model}@${CANDIDATE.credential}`);
			expect(at).toBeInstanceOf(Date);
		}
	});

	it('hands the goal and the user messages of the case to the conversation', async () => {
		await start();
		await finished();

		expect(conversationRun).toHaveBeenCalledWith(
			{ goal: 'Find the order', userMessages: ['Where is my order?'] },
			{ agentId: 'agent-1', projectId: 'project-1', user },
			expect.objectContaining({ abortSignal: expect.any(AbortSignal) }),
		);
	});

	it('starts a replay from the recording for every other run and reports the reads', async () => {
		behavior = async (index, sessionId) => {
			const guardRun = `agent-1-${sessionId}`;
			if (index === 0) {
				replayStore.recordingFor(guardRun)?.record('k1', { a: 1 }, false);
			} else {
				const session = replayStore.replayFor(guardRun);
				expect(session?.report().recordedReads).toBe(1);
				session?.noteServed('k1');
				if (index === 1) session?.noteDeviation('k9');
			}
		};

		await start();
		await finished();

		expect(lastPatch('run-0')).toMatchObject({ readsRecorded: 1, readsServed: 0, deviations: 0 });
		expect(lastPatch('run-1')).toMatchObject({ readsRecorded: 1, readsServed: 1, deviations: 1 });
		expect(lastPatch('run-2')).toMatchObject({ readsRecorded: 1, readsServed: 1, deviations: 0 });
	});

	it('stops the replay session of a run, also when the run throws', async () => {
		behavior = async (index) => {
			if (index === 1) throw new Error('boom');
		};

		await start();
		await finished();

		expect(replayStore.replayFor('agent-1-session-1')).toBeUndefined();
		expect(replayStore.recordingFor('agent-1-session-0')).toBeUndefined();
		expect(lastPatch('run-1')).toMatchObject({ status: 'failed', error: 'boom' });
		expect(lastPatch('run-2')).toMatchObject({ status: 'completed' });
		expect(comparisonStatuses().at(-1)).toBe('completed');
	});

	it('adds up the usage of the turns and of the delegated runs of the replay session', async () => {
		executionRepository.findUsageByThreadId.mockResolvedValue([
			{
				id: 'e1',
				cost: 0.2,
				promptTokens: 100,
				completionTokens: 10,
				totalTokens: 110,
				duration: 1000,
			},
			{
				id: 'e2',
				cost: 0.1,
				promptTokens: 50,
				completionTokens: 5,
				totalTokens: 55,
				duration: 500,
			},
		] as never);
		executionRepository.findChildUsageByParentIds.mockResolvedValue([
			{
				id: 'c1',
				parentExecutionId: 'e1',
				cost: 0.05,
				promptTokens: 20,
				completionTokens: 2,
				totalTokens: 22,
				duration: 300,
			},
		] as never);

		await start();
		await finished();

		expect(executionRepository.findUsageByThreadId).toHaveBeenCalledWith('session-0');
		expect(executionRepository.findChildUsageByParentIds).toHaveBeenCalledWith(['e1', 'e2']);
		const patch = lastPatch('run-0');
		expect(patch?.costUsd).toBeCloseTo(0.35, 10);
		expect(patch).toMatchObject({
			promptTokens: 170,
			completionTokens: 17,
			totalTokens: 187,
			latencyMs: 1800,
		});
	});

	it('takes the time of the model: the time of each run without the time inside its tool calls', async () => {
		executionRepository.findUsageByThreadId.mockResolvedValue([
			{ id: 'e1', cost: 0.2, duration: 1000 },
			{ id: 'e2', cost: 0.1, duration: 500 },
		] as never);
		executionRepository.findChildUsageByParentIds.mockResolvedValue([
			{ id: 'c1', parentExecutionId: 'e1', cost: 0.05, duration: 300 },
		] as never);
		executionRepository.findToolCallTimeByIds.mockResolvedValue(
			new Map([
				['e1', 700],
				['e2', 0],
				['c1', 100],
			]),
		);

		await start();
		await finished();

		expect(executionRepository.findToolCallTimeByIds).toHaveBeenCalledWith(['e1', 'e2', 'c1']);
		// The delegated run happens inside a tool call of e1, so its own model time adds to the total.
		expect(lastPatch('run-0')).toMatchObject({ latencyMs: 300 + 500 + 200 });
	});

	it('never takes a negative time when the tool calls outlast the run', async () => {
		executionRepository.findUsageByThreadId.mockResolvedValue([
			{ id: 'e1', cost: 0.2, duration: 100 },
		] as never);
		executionRepository.findToolCallTimeByIds.mockResolvedValue(new Map([['e1', 250]]));

		await start();
		await finished();

		expect(lastPatch('run-0')).toMatchObject({ latencyMs: 0 });
	});

	it('gives an unknown cost when a usage row has no price, and keeps the tokens', async () => {
		executionRepository.findUsageByThreadId.mockResolvedValue([
			{
				id: 'e1',
				cost: 0.2,
				promptTokens: 100,
				completionTokens: 10,
				totalTokens: 110,
				duration: 1000,
			},
			{
				id: 'e2',
				cost: null,
				promptTokens: 50,
				completionTokens: 5,
				totalTokens: 55,
				duration: 500,
			},
		] as never);

		await start();
		await finished();

		expect(lastPatch('run-0')).toMatchObject({ costUsd: null, totalTokens: 165 });
	});

	it.each(['agent_error', 'setup_error'] as const)(
		'marks a run failed when the conversation stops on %s, and goes on with the others',
		async (stopReason) => {
			outcome = (index) =>
				index === 1 ? { stopReason, error: 'The agent failed.', session: null } : {};

			await start();
			await finished();

			expect(lastPatch('run-1')).toMatchObject({
				status: 'failed',
				stopReason,
				error: 'The agent failed.',
			});
			expect(lastPatch('run-2')).toMatchObject({ status: 'completed' });
		},
	);

	it('cancels the other runs of a case when its recording run fails, and runs no replay', async () => {
		outcome = (index) =>
			index === 0 ? { stopReason: 'agent_error', error: 'The agent failed.', session: null } : {};

		await start();
		await finished();

		expect(calls).toBe(1);
		expect(lastPatch('run-0')).toMatchObject({ status: 'failed' });
		for (const id of ['run-1', 'run-2', 'run-3']) {
			expect(lastPatch(id)).toMatchObject({ status: 'cancelled', error: NO_RECORDING_REASON });
		}
		expect(comparisonStatuses().at(-1)).toBe('completed');
	});

	it('cancels the other runs of a case when its recording is not saved', async () => {
		behavior = async (index, sessionId) => {
			if (index === 0)
				replayStore.recordingFor(`agent-1-${sessionId}`)?.record('k1', { a: 1 }, false);
		};
		vi.spyOn(replayStore, 'saveRecording').mockRejectedValue(new Error('db down'));

		await start();
		await finished();

		expect(calls).toBe(1);
		expect(lastPatch('run-1')).toMatchObject({ status: 'cancelled', error: NO_RECORDING_REASON });
	});

	it('runs nothing and fails the comparison when the budget is used up before a run', async () => {
		budget.isUsedUp.mockResolvedValue(true);

		await start();
		await finished();

		expect(calls).toBe(0);
		for (const id of ['run-0', 'run-1', 'run-2', 'run-3']) {
			expect(lastPatch(id)).toMatchObject({ status: 'cancelled', error: BUDGET_USED_UP });
		}
		expect(comparisons.update).toHaveBeenCalledWith('cmp-1', {
			status: 'failed',
			error: BUDGET_USED_UP,
			finishedAt: expect.any(Date),
		});
	});

	it('writes a run that the budget stopped as cancelled, not as a failure of the model', async () => {
		outcome = (index) =>
			index === 1 ? { stopReason: 'agent_error', error: 'Budget reached.', session: null } : {};
		// The budget is left until the second run fails on it.
		let usedUp = false;
		behavior = async (index) => {
			if (index === 1) usedUp = true;
		};
		budget.isUsedUp.mockImplementation(async () => usedUp);

		await start();
		await finished();

		expect(lastPatch('run-0')).toMatchObject({ status: 'completed' });
		expect(lastPatch('run-1')).toMatchObject({ status: 'cancelled', error: BUDGET_USED_UP });
		expect(comparisonStatuses().at(-1)).toBe('failed');
	});

	it('keeps the budget used up when a slower check of another run reads it as not used up', async () => {
		let slowCheck: (value: boolean) => void = () => {};
		budget.isUsedUp
			.mockResolvedValueOnce(false)
			.mockImplementationOnce(
				async () =>
					await new Promise<boolean>((resolve) => {
						slowCheck = resolve;
					}),
			)
			.mockImplementationOnce(async () => {
				// The fast check sees the used up budget. The slow one ends after it.
				setTimeout(() => slowCheck(false), 10);
				return true;
			})
			.mockResolvedValue(false);

		await start();
		await finished();

		expect(calls).toBe(1);
		for (const id of ['run-1', 'run-2', 'run-3']) {
			expect(lastPatch(id)).toMatchObject({ status: 'cancelled', error: BUDGET_USED_UP });
		}
	});

	it('grades every run against the goal of the case', async () => {
		await start();
		await finished();

		expect(goalChecker.check).toHaveBeenCalledTimes(4);
		for (const [, , goal] of goalChecker.check.mock.calls) expect(goal).toBe('Find the order');
	});

	it.each(['turn_limit', 'stuck', 'needs_approval', 'goal_reached'] as const)(
		'marks a run completed when the conversation stops on %s',
		async (stopReason) => {
			outcome = () => ({ stopReason });

			await start();
			await finished();

			expect(lastPatch('run-0')).toMatchObject({ status: 'completed', stopReason });
		},
	);

	it('stores the verdict, the reason, the turns and the cost of the goal check', async () => {
		await start();
		await finished();

		expect(goalChecker.check).toHaveBeenCalledWith(
			SESSION,
			{ agentId: 'agent-1', projectId: 'project-1', user },
			'Find the order',
		);
		expect(lastPatch('run-0')).toMatchObject({
			status: 'completed',
			sessionId: 'session-0',
			verdict: 'achieved',
			verdictReason: 'It did.',
			judgeCostUsd: 0.02,
			turns: 1,
		});
	});

	it('does not run the goal check when there is no session, and leaves the verdict empty', async () => {
		outcome = () => ({ session: null });

		await start();
		await finished();

		expect(goalChecker.check).not.toHaveBeenCalled();
		expect(lastPatch('run-0')).toMatchObject({ status: 'completed', verdict: null });
	});

	it('leaves the verdict empty when the goal check did not run', async () => {
		goalChecker.check.mockResolvedValue({
			status: 'error',
			goal: null,
			verdict: null,
			reason: 'The checker failed.',
			usage: null,
			latencyMs: 1,
		});

		await start();
		await finished();

		expect(lastPatch('run-0')).toMatchObject({
			verdict: null,
			verdictReason: 'The checker failed.',
			judgeCostUsd: null,
		});
	});

	it('runs at most MAX_PARALLEL_RUNS runs of a case at the same time', async () => {
		planner.plan.mockResolvedValue(
			plan({ candidates: [CANDIDATE, OTHER], repeats: 3, totalRuns: 9 }),
		);
		let active = 0;
		let peak = 0;
		behavior = async (index) => {
			if (index === 0) return;
			active += 1;
			peak = Math.max(peak, active);
			await new Promise((resolve) => setTimeout(resolve, 5));
			active -= 1;
		};

		await start([CANDIDATE, OTHER]);
		await finished();

		expect(peak).toBe(MAX_PARALLEL_RUNS);
		expect(calls).toBe(9);
	});

	it('cancels: aborts the runs in flight, cancels the rest and ends the comparison as cancelled', async () => {
		planner.plan.mockResolvedValue(
			plan({ candidates: [CANDIDATE, OTHER], repeats: 3, totalRuns: 9 }),
		);
		behavior = async (index, _sessionId, options) => {
			if (index === 0) return;
			await new Promise<void>((_resolve, reject) => {
				options?.abortSignal?.addEventListener('abort', () => reject(new Error('aborted')));
			});
		};
		await start([CANDIDATE, OTHER]);
		await vi.waitFor(() => expect(calls).toBe(4));

		const cancelled = await runner().cancel('agent-1', 'cmp-1');
		await finished();

		expect(cancelled).toBe(true);
		expect(comparisonStatuses().at(-1)).toBe('cancelled');
		expect(calls).toBe(4);
		const statuses = [...rows.values()].map((row) => row.status);
		expect(statuses.filter((s) => s === 'completed')).toHaveLength(1);
		expect(statuses.filter((s) => s === 'cancelled')).toHaveLength(8);
		expect(rows.get('run-0')?.status).toBe('completed');
	});

	it('does not cancel a comparison of another agent or one that is not running', async () => {
		comparisons.find.mockResolvedValue(null);

		expect(await runner().cancel('agent-2', 'cmp-1')).toBe(false);
	});

	it('ends the comparison as failed when a step outside a run fails', async () => {
		comparisons.update.mockRejectedValueOnce(new Error('db down'));

		await start();
		await vi.waitFor(() =>
			expect(comparisons.update).toHaveBeenCalledWith(
				'cmp-1',
				expect.objectContaining({ status: 'failed', error: 'db down' }),
			),
		);
	});

	it('writes a run as cancelled when the cancel comes during the goal check', async () => {
		goalChecker.check.mockImplementationOnce(async () => {
			await runner().cancel('agent-1', 'cmp-1');
			return {
				status: 'completed',
				goal: 'Find the order',
				verdict: 'achieved',
				reason: 'It did.',
				usage: null,
				latencyMs: 1,
			};
		});

		await start();
		await finished();

		expect(rowPatches('run-0').map((patch) => patch.status)).not.toContain('completed');
		expect(lastPatch('run-0')).toMatchObject({ status: 'cancelled', sessionId: 'session-0' });
		expect(comparisonStatuses().at(-1)).toBe('cancelled');
	});

	it('ends the guard run of every replayed session, so its gym tenant is deleted', async () => {
		await start();
		await finished();

		const runIds = [
			'agent-1-session-0',
			'agent-1-session-1',
			'agent-1-session-2',
			'agent-1-session-3',
		];
		for (const runId of runIds) {
			expect(mcpEndRun).toHaveBeenCalledWith(runId);
			expect(httpEndRun).toHaveBeenCalledWith(runId);
		}
	});

	it('ends the guard run of a run that throws', async () => {
		behavior = async (index) => {
			if (index === 1) throw new Error('boom');
		};

		await start();
		await finished();

		expect(mcpEndRun).toHaveBeenCalledWith('agent-1-session-1');
		expect(httpEndRun).toHaveBeenCalledWith('agent-1-session-1');
	});

	it('keeps a run when its guard run cannot be ended', async () => {
		mcpEndRun.mockRejectedValue(new Error('gym down'));

		await start();
		await finished();

		expect(lastPatch('run-0')).toMatchObject({ status: 'completed' });
		expect(httpEndRun).toHaveBeenCalled();
		expect(logger.warn).toHaveBeenCalled();
	});

	describe('stop', () => {
		it('waits until the job has written its last row', async () => {
			behavior = async (_index, _sessionId, options) => {
				await new Promise<void>((_resolve, reject) => {
					options?.abortSignal?.addEventListener('abort', () => reject(new Error('aborted')));
				});
			};
			await start();
			await vi.waitFor(() => expect(calls).toBe(1));

			await runner().stop('agent-1', 'cmp-1');

			expect(comparisonStatuses().at(-1)).toBe('cancelled');
			const writes = runs.update.mock.calls.length + comparisons.update.mock.calls.length;
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(runs.update.mock.calls.length + comparisons.update.mock.calls.length).toBe(writes);
		});

		it('does nothing for a comparison with no job', async () => {
			await runner().stop('agent-1', 'cmp-1');

			expect(comparisons.update).not.toHaveBeenCalled();
		});

		it('stops waiting after STOP_TIMEOUT_MS when the job does not end', async () => {
			// The run ignores the abort until the test releases it.
			let release: () => void = () => {};
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			behavior = async () => await gate;
			await start();
			await vi.waitFor(() => expect(calls).toBe(1));
			vi.useFakeTimers({ toFake: ['setTimeout'] });
			try {
				const stopped = runner().stop('agent-1', 'cmp-1');
				await vi.advanceTimersByTimeAsync(STOP_TIMEOUT_MS);
				await stopped;
			} finally {
				vi.useRealTimers();
			}

			expect(logger.warn).toHaveBeenCalledWith(
				'[ModelComparison] A cancelled job did not end in time',
				{ comparisonId: 'cmp-1' },
			);
			expect(comparisonStatuses()).not.toContain('cancelled');

			// The job ends when its run ends, so the test leaves no work behind.
			release();
			await vi.waitFor(() => expect(comparisonStatuses().at(-1)).toBe('cancelled'));
		});
	});

	describe('heartbeat and stale comparisons', () => {
		afterEach(() => {
			runner().stopSweep();
			vi.useRealTimers();
		});

		it('writes a heartbeat while the job runs, and stops when it ends', async () => {
			vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
			let release: () => void = () => {};
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			behavior = async () => await gate;
			await start();
			await vi.waitFor(() => expect(calls).toBe(1));

			vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 2);
			expect(comparisons.touch).toHaveBeenCalledTimes(2);
			expect(comparisons.touch).toHaveBeenCalledWith('cmp-1');

			release();
			await finished();
			vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 2);
			expect(comparisons.touch).toHaveBeenCalledTimes(2);
		});

		it('ends the comparisons with no heartbeat for STALE_AFTER_MS, at start and then again', async () => {
			vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], now: 1_000_000_000 });

			await runner().cleanupInterrupted();

			expect(comparisons.markStaleAsFailed).toHaveBeenCalledTimes(1);
			const [cutoff, error] = comparisons.markStaleAsFailed.mock.calls[0];
			expect(cutoff.getTime()).toBe(1_000_000_000 - STALE_AFTER_MS);
			expect(error).toMatch(/restarted or stopped/);

			vi.advanceTimersByTime(STALE_AFTER_MS);
			expect(comparisons.markStaleAsFailed).toHaveBeenCalledTimes(2);

			runner().stopSweep();
			vi.advanceTimersByTime(STALE_AFTER_MS * 2);
			expect(comparisons.markStaleAsFailed).toHaveBeenCalledTimes(2);
		});

		it('keeps going when the sweep fails', async () => {
			comparisons.markStaleAsFailed.mockRejectedValue(new Error('db down'));

			await expect(runner().cleanupInterrupted()).resolves.toBeUndefined();
			expect(logger.warn).toHaveBeenCalled();
		});
	});

	describe('replay', () => {
		const stored = (goldCaseId: string, isBaseline: boolean): RunRow =>
			({
				id: `old-${goldCaseId}-${isBaseline}`,
				comparisonId: 'cmp-1',
				goldCaseId,
				isBaseline,
				status: 'completed',
				sessionId: `old-session-${goldCaseId}-${isBaseline}`,
			}) as RunRow;

		const replay = async (goldCaseIds?: string[]) =>
			await runner().replay(user, 'project-1', 'agent-1', 'cmp-1', { goldCaseIds });

		beforeEach(() => {
			comparisons.find.mockResolvedValue({
				id: 'cmp-1',
				models: [CANDIDATE],
				repeats: 2,
				status: 'completed',
			} as ComparisonRow);
			runs.listByComparison.mockResolvedValue([stored('case-1', true), stored('case-1', false)]);
			runs.deleteCandidateRuns.mockResolvedValue();
			comparisons.claimForReplay.mockResolvedValue(true);
			vi.spyOn(replayStore, 'loadRecording').mockResolvedValue(new ReplayRecording());
		});

		it('replaces the runs of the tried model on the examples, and replays the stored reads', async () => {
			await replay();
			await finished();

			expect(planner.plan).toHaveBeenCalledWith(
				user,
				'project-1',
				'agent-1',
				{ models: [CANDIDATE], repeats: 2, goldCaseIds: ['case-1'] },
				{ resolveGoals: false, onlyCandidates: true },
			);
			expect(comparisons.claimForReplay).toHaveBeenCalledWith('agent-1', 'cmp-1');
			// The delete and the insert share one transaction.
			expect(runs.deleteCandidateRuns).toHaveBeenCalledWith('cmp-1', ['case-1'], txContext);
			expect(runs.insertMany).toHaveBeenCalledWith(expect.any(Array), txContext);
			// Only the tried model runs again, as many times as the comparison repeats.
			const inserted = runs.insertMany.mock.calls[0][0];
			expect(inserted).toHaveLength(2);
			expect(
				inserted.every((row) => !row.isBaseline && row.modelKey.startsWith('openai/gpt-4o')),
			).toBe(true);
			expect(conversationRun).toHaveBeenCalledTimes(2);
			expect(replayStore.loadRecording).toHaveBeenCalledWith('cmp-1:case-1');
			// The claim set it to `running`.
			expect(comparisonStatuses()).toEqual(['completed']);
		});

		it('deletes the sessions of the replaced runs after the new runs are stored', async () => {
			runs.listByComparison.mockResolvedValue([
				stored('case-1', true),
				stored('case-1', false),
				stored('case-2', false),
			]);
			const order: string[] = [];
			runs.insertMany.mockImplementation(async () => {
				order.push('insert');
				return [];
			});
			replaySessions.delete.mockImplementation(async () => {
				order.push('sessions');
			});

			await replay(['case-1']);
			await finished();

			// The baseline session and the session of the case that is not replayed stay.
			expect(replaySessions.delete).toHaveBeenCalledWith('project-1', 'agent-1', [
				'old-session-case-1-false',
			]);
			expect(order).toEqual(['insert', 'sessions']);
		});

		it('replays only the examples that were asked for', async () => {
			runs.listByComparison.mockResolvedValue([
				stored('case-1', false),
				stored('case-2', false),
				stored('case-3', false),
			]);

			await replay(['case-2']);
			await finished();

			expect(planner.plan).toHaveBeenCalledWith(
				user,
				'project-1',
				'agent-1',
				expect.objectContaining({ goldCaseIds: ['case-2'] }),
				{ resolveGoals: false, onlyCandidates: true },
			);
		});

		it('refuses while another comparison of the agent runs, and changes nothing', async () => {
			comparisons.hasUnfinished.mockResolvedValue(true);

			await expect(replay()).rejects.toBeInstanceOf(ConflictError);

			expect(runs.deleteCandidateRuns).not.toHaveBeenCalled();
		});

		it('refuses a comparison that does not exist', async () => {
			comparisons.find.mockResolvedValue(null);

			await expect(replay()).rejects.toThrow('not found');
		});

		it('refuses a comparison with no example for the tried model', async () => {
			runs.listByComparison.mockResolvedValue([stored('case-1', true)]);

			await expect(replay()).rejects.toBeInstanceOf(BadRequestError);
			expect(runs.deleteCandidateRuns).not.toHaveBeenCalled();
		});

		it('refuses an example whose recording is gone, and keeps its old runs', async () => {
			vi.spyOn(replayStore, 'loadRecording').mockResolvedValue(undefined);

			await expect(replay()).rejects.toThrow('recorded reads');
			expect(runs.deleteCandidateRuns).not.toHaveBeenCalled();
			expect(comparisons.update).toHaveBeenCalledWith('cmp-1', {
				status: 'completed',
				error: undefined,
				startedAt: undefined,
				finishedAt: undefined,
			});
		});

		it('sets the comparison back to how it ended when the plan is refused', async () => {
			const startedAt = new Date(1);
			const finishedAt = new Date(2);
			comparisons.find.mockResolvedValue({
				id: 'cmp-1',
				models: [CANDIDATE],
				repeats: 2,
				status: 'failed',
				error: 'Old error',
				startedAt,
				finishedAt,
			} as ComparisonRow);
			planner.plan.mockRejectedValue(new BadRequestError('Over the budget'));

			await expect(replay()).rejects.toThrow('Over the budget');

			expect(comparisons.update).toHaveBeenCalledWith('cmp-1', {
				status: 'failed',
				error: 'Old error',
				startedAt,
				finishedAt,
			});
			expect(runs.deleteCandidateRuns).not.toHaveBeenCalled();
		});

		it('refuses when another replay has claimed the comparison, and plans nothing', async () => {
			comparisons.claimForReplay.mockResolvedValue(false);

			await expect(replay()).rejects.toBeInstanceOf(ConflictError);

			expect(planner.plan).not.toHaveBeenCalled();
			expect(comparisons.update).not.toHaveBeenCalled();
		});

		it('refuses an agent of another project before it reads the comparison', async () => {
			agents.existsByIdAndProjectId.mockResolvedValue(false);

			await expect(replay()).rejects.toThrow('not found');

			expect(comparisons.find).not.toHaveBeenCalled();
			expect(comparisons.claimForReplay).not.toHaveBeenCalled();
		});

		it('keeps the old runs and fails the comparison when no example has a goal', async () => {
			planner.resolveGoals.mockResolvedValue({
				cases: [],
				skipped: [
					{ goldCaseId: 'case-1', threadId: 'thread-1', caseTitle: '', reason: 'No goal.' },
				],
			});

			await replay();
			await finished();

			expect(comparisonStatuses()).toEqual(['failed']);
			expect(runs.deleteCandidateRuns).not.toHaveBeenCalled();
			expect(runs.insertMany).not.toHaveBeenCalled();
			expect(replaySessions.delete).not.toHaveBeenCalled();
		});

		it('fails the comparison when the new runs cannot be stored, and runs nothing', async () => {
			runs.insertMany.mockRejectedValue(new Error('insert failed'));

			await replay();
			await finished();

			expect(comparisonStatuses()).toEqual(['failed']);
			expect(runs.deleteCandidateRuns).toHaveBeenCalledWith('cmp-1', ['case-1'], txContext);
			expect(conversationRun).not.toHaveBeenCalled();
			// The transaction rolled back, so the old runs still point at their sessions.
			expect(replaySessions.delete).not.toHaveBeenCalled();
		});

		it('judges and stores the new runs with the goal saved when the comparison started', async () => {
			runs.listByComparison.mockResolvedValue([
				{ ...stored('case-1', true), goal: 'Goal A' },
				{ ...stored('case-1', false), goal: 'Goal A' },
			]);
			// The user changed the goal of the gold case after the comparison started.
			planner.plan.mockResolvedValue(
				plan({ cases: [{ ...plan().cases[0], goal: 'Goal B' }], candidates: [CANDIDATE] }),
			);

			await replay();
			await finished();

			const inserted = runs.insertMany.mock.calls[0][0];
			expect(inserted).toHaveLength(2);
			expect(inserted.every((row) => row.goal === 'Goal A')).toBe(true);
			expect(goalChecker.check).toHaveBeenCalledTimes(2);
			for (const [, , goal] of goalChecker.check.mock.calls) expect(goal).toBe('Goal A');
			for (const [seed] of conversationRun.mock.calls) expect(seed.goal).toBe('Goal A');
			expect(planner.resolveGoals).not.toHaveBeenCalledWith(
				expect.anything(),
				expect.anything(),
				expect.anything(),
				[expect.objectContaining({ goldCaseId: 'case-1' })],
			);
		});

		it('runs the new runs with the user messages saved when the comparison started', async () => {
			runs.listByComparison.mockResolvedValue([
				{
					...stored('case-1', true),
					goal: 'Goal A',
					caseTitle: 'Saved title',
					userMessages: ['First', 'Second'],
				},
				{
					...stored('case-1', false),
					goal: 'Goal A',
					caseTitle: 'Saved title',
					userMessages: ['First', 'Second'],
				},
			]);
			// The user continued the chat of the gold case after the comparison started.
			planner.plan.mockResolvedValue(
				plan({
					cases: [
						{
							...plan().cases[0],
							caseTitle: 'New title',
							userMessages: ['First', 'Second', 'Third'],
						},
					],
				}),
			);

			await replay();
			await finished();

			const inserted = runs.insertMany.mock.calls[0][0];
			expect(inserted).toHaveLength(2);
			for (const row of inserted) {
				expect(row.userMessages).toEqual(['First', 'Second']);
				expect(row.caseTitle).toBe('Saved title');
			}
			expect(conversationRun).toHaveBeenCalledTimes(2);
			for (const [seed] of conversationRun.mock.calls) {
				expect(seed.userMessages).toEqual(['First', 'Second']);
			}
		});

		it('uses the current user messages for an example whose runs have no saved messages', async () => {
			runs.listByComparison.mockResolvedValue([
				{ ...stored('case-1', true), goal: 'Goal A', userMessages: null },
				{ ...stored('case-1', false), goal: 'Goal A', userMessages: null },
			]);

			await replay();
			await finished();

			const inserted = runs.insertMany.mock.calls[0][0];
			expect(inserted.every((row) => row.userMessages?.join('|') === 'Where is my order?')).toBe(
				true,
			);
			for (const [seed] of conversationRun.mock.calls) {
				expect(seed.userMessages).toEqual(['Where is my order?']);
			}
		});

		it('finds the current goal for an example whose runs have no saved goal', async () => {
			// Runs of a comparison from before the goal was saved on the runs.
			runs.listByComparison.mockResolvedValue([
				{ ...stored('case-1', true), goal: null },
				{ ...stored('case-1', false), goal: null },
			]);
			planner.plan.mockResolvedValue(plan({ cases: [{ ...plan().cases[0], goal: 'Goal B' }] }));

			await replay();
			await finished();

			expect(planner.resolveGoals).toHaveBeenCalledWith(user, 'project-1', 'agent-1', [
				expect.objectContaining({ goldCaseId: 'case-1', goal: 'Goal B' }),
			]);
			const inserted = runs.insertMany.mock.calls[0][0];
			expect(inserted.every((row) => row.goal === 'Goal B')).toBe(true);
			for (const [, , goal] of goalChecker.check.mock.calls) expect(goal).toBe('Goal B');
		});

		it('ends the comparison as cancelled when it is cancelled during the replay', async () => {
			let release: () => void = () => {};
			behavior = async (_index, _sessionId, options) => {
				await new Promise<void>((resolve, reject) => {
					release = resolve;
					options?.abortSignal?.addEventListener('abort', () => reject(new Error('aborted')));
				});
			};

			await replay();
			await vi.waitFor(() => expect(conversationRun).toHaveBeenCalled());
			await runner().cancel('agent-1', 'cmp-1');
			release();
			await finished();

			expect(comparisonStatuses().at(-1)).toBe('cancelled');
		});
	});
	describe('scheduled checks', () => {
		const startScheduled = async (spendCapUsd: number) =>
			await runner().start(
				user,
				'project-1',
				'agent-1',
				{ models: [CANDIDATE] },
				{ trigger: 'schedule', spendCapUsd },
			);

		it('stores a manual comparison with no cap', async () => {
			await start();
			await finished();

			expect(comparisons.createIfIdle).toHaveBeenCalledWith(
				expect.objectContaining({ trigger: 'manual', spendCapUsd: null }),
			);
		});

		it('starts with the plan that the caller already made, and does not plan again', async () => {
			const made = plan();
			await runner().start(
				user,
				'project-1',
				'agent-1',
				{ models: [CANDIDATE] },
				{ trigger: 'schedule', spendCapUsd: 10, plan: made },
			);
			await finished();

			expect(planner.plan).not.toHaveBeenCalled();
			expect(comparisons.createIfIdle).toHaveBeenCalledWith(
				expect.objectContaining({ models: made.candidates, repeats: made.repeats }),
			);
		});

		it('stores the trigger and the cap of a scheduled check', async () => {
			await startScheduled(3);
			await finished();

			expect(comparisons.createIfIdle).toHaveBeenCalledWith(
				expect.objectContaining({ trigger: 'schedule', spendCapUsd: 3 }),
			);
		});

		it('stops starting runs when the spend cap is used up', async () => {
			// Each run costs 0.1 and its goal check 0.02, so the first run alone reaches the cap.
			await startScheduled(0.1);
			await finished();

			expect(calls).toBe(1);
			expect(lastPatch('run-0')).toMatchObject({ status: 'completed' });
			for (const id of ['run-1', 'run-2', 'run-3']) {
				expect(lastPatch(id)).toMatchObject({ status: 'cancelled', error: SPEND_CAP_USED_UP });
			}
			expect(comparisons.update).toHaveBeenCalledWith('cmp-1', {
				status: 'completed',
				error: SPEND_CAP_USED_UP,
				finishedAt: expect.any(Date),
			});
		});

		it('adds the cost of the goal check to the spend', async () => {
			// 0.1 for the run is below the cap, and 0.02 for the goal check reaches it.
			await startScheduled(0.11);
			await finished();

			expect(calls).toBe(1);
		});

		it('counts a run with no price at the cost of the original session of its case', async () => {
			executionRepository.findUsageByThreadId.mockResolvedValue([
				{ id: 'e1', cost: null, promptTokens: 1, completionTokens: 1, totalTokens: 2, duration: 1 },
			] as never);
			const [planned] = plan().cases;
			planner.plan.mockResolvedValue(plan({ cases: [{ ...planned, originalCostUsd: 2 }] }));

			await startScheduled(1.5);
			await finished();

			expect(calls).toBe(1);
			expect(lastPatch('run-1')).toMatchObject({ status: 'cancelled', error: SPEND_CAP_USED_UP });
		});

		it('counts the known charges of a run that has one unpriced part', async () => {
			// The turn cost $6, its delegated run has no price. The original session cost $0.01.
			executionRepository.findUsageByThreadId.mockResolvedValue([
				{ id: 'e1', cost: 6, promptTokens: 1, completionTokens: 1, totalTokens: 2, duration: 1 },
			] as never);
			executionRepository.findChildUsageByParentIds.mockResolvedValue([
				{ id: 'c1', cost: null, promptTokens: 1, completionTokens: 1, totalTokens: 2, duration: 1 },
			] as never);
			const [planned] = plan().cases;
			planner.plan.mockResolvedValue(plan({ cases: [{ ...planned, originalCostUsd: 0.01 }] }));

			await startScheduled(5);
			await finished();

			expect(calls).toBe(1);
			expect(lastPatch('run-0')).toMatchObject({ costUsd: null });
			expect(lastPatch('run-1')).toMatchObject({ status: 'cancelled', error: SPEND_CAP_USED_UP });
		});

		it('runs every run when the spend stays below the cap', async () => {
			await startScheduled(10);
			await finished();

			expect(calls).toBe(4);
			expect(comparisonStatuses().at(-1)).toBe('completed');
		});

		it('has no cap for a manual comparison', async () => {
			executionRepository.findUsageByThreadId.mockResolvedValue([
				{ id: 'e1', cost: 50, promptTokens: 1, completionTokens: 1, totalTokens: 2, duration: 1 },
			] as never);

			await start();
			await finished();

			expect(calls).toBe(4);
		});

		it('deletes the earlier scheduled comparisons and their sessions when a check ends', async () => {
			comparisons.listScheduledIdsBefore.mockResolvedValue(['old']);
			comparisons.find.mockResolvedValue(OLD_CHECK);
			runs.listByComparison.mockImplementation(async (id) =>
				id === 'old'
					? ([{ sessionId: 's1' }, { sessionId: null }, { sessionId: 's2' }] as RunRow[])
					: [...rows.values()],
			);

			await startScheduled(10);
			await vi.waitFor(() => expect(comparisons.removeIfFinished).toHaveBeenCalled());

			expect(comparisons.listScheduledIdsBefore).toHaveBeenCalledWith('agent-1', 'cmp-1');
			expect(replaySessions.delete).toHaveBeenCalledWith('project-1', 'agent-1', ['s1', 's2']);
			expect(comparisons.removeIfFinished).toHaveBeenCalledWith('agent-1', 'old');
			expect(comparisons.removeIfFinished).not.toHaveBeenCalledWith('agent-1', 'cmp-1');
		});

		it('keeps a session of an earlier check that a gold case reads', async () => {
			comparisons.listScheduledIdsBefore.mockResolvedValue(['old']);
			comparisons.find.mockResolvedValue(OLD_CHECK);
			runs.listByComparison.mockImplementation(async (id) =>
				id === 'old'
					? ([{ sessionId: 's1' }, { sessionId: 's2' }] as RunRow[])
					: [...rows.values()],
			);
			goldCases.findThreadIds.mockResolvedValue(new Set(['s1']));

			await startScheduled(10);
			await vi.waitFor(() => expect(comparisons.removeIfFinished).toHaveBeenCalled());

			expect(goldCases.findThreadIds).toHaveBeenCalledWith('agent-1', ['s1', 's2']);
			expect(replaySessions.delete).toHaveBeenCalledWith('project-1', 'agent-1', ['s2']);
			expect(comparisons.removeIfFinished).toHaveBeenCalledWith('agent-1', 'old');
		});

		it('keeps the earlier checks when the cap stops a check before a model runs', async () => {
			comparisons.listScheduledIdsBefore.mockResolvedValue(['old']);
			comparisons.find.mockResolvedValue(OLD_CHECK);

			// The first run (of the model of now) alone reaches the cap.
			await startScheduled(0.1);
			await finished();
			await new Promise((resolve) => setImmediate(resolve));

			expect(comparisons.removeIfFinished).not.toHaveBeenCalled();
		});

		it('keeps an earlier check against another baseline', async () => {
			comparisons.listScheduledIdsBefore.mockResolvedValue(['old']);
			// The older check compared another model of now against the same candidate.
			comparisons.find.mockResolvedValue({ ...OLD_CHECK, baseline: OTHER });

			await startScheduled(10);
			await finished();
			await new Promise((resolve) => setImmediate(resolve));

			expect(comparisons.removeIfFinished).not.toHaveBeenCalled();
			expect(replaySessions.delete).not.toHaveBeenCalled();
		});

		it('keeps an earlier check that holds a model this check left out', async () => {
			comparisons.listScheduledIdsBefore.mockResolvedValue(['old']);
			comparisons.find.mockResolvedValue({ ...OLD_CHECK, models: [CANDIDATE, OTHER] });

			await startScheduled(10);
			await finished();
			await new Promise((resolve) => setImmediate(resolve));

			expect(comparisons.removeIfFinished).not.toHaveBeenCalled();
			expect(replaySessions.delete).not.toHaveBeenCalled();
		});

		it('keeps an earlier check, and its sessions, when a replay claimed it', async () => {
			comparisons.listScheduledIdsBefore.mockResolvedValue(['old']);
			comparisons.find.mockResolvedValue(OLD_CHECK);
			comparisons.removeIfFinished.mockResolvedValue(false);
			runs.listByComparison.mockImplementation(async (id) =>
				id === 'old' ? ([{ sessionId: 's1' }] as RunRow[]) : [...rows.values()],
			);

			await startScheduled(10);
			await vi.waitFor(() => expect(comparisons.removeIfFinished).toHaveBeenCalled());
			await new Promise((resolve) => setImmediate(resolve));

			expect(replaySessions.delete).not.toHaveBeenCalled();
		});

		it('does not delete anything when a manual comparison ends', async () => {
			await start();
			await finished();
			await new Promise((resolve) => setImmediate(resolve));

			expect(comparisons.listScheduledIdsBefore).not.toHaveBeenCalled();
			expect(comparisons.removeIfFinished).not.toHaveBeenCalled();
		});

		it('does not charge the cap for runs that were cancelled before they started', async () => {
			executionRepository.findUsageByThreadId.mockResolvedValue([
				{ id: 'e1', cost: null, promptTokens: 1, completionTokens: 1, totalTokens: 2, duration: 1 },
			] as never);
			const [first] = plan().cases;
			const second = { ...first, goldCaseId: 'case-2', threadId: 'thread-2' };
			planner.plan.mockResolvedValue(
				plan({
					cases: [
						{ ...first, originalCostUsd: 1 },
						{ ...second, originalCostUsd: 1 },
					],
				}),
			);
			// The recording run of the first case fails, so its 3 other runs are cancelled unstarted.
			outcome = (index) =>
				index === 0 ? { stopReason: 'agent_error', error: 'The agent failed.', session: null } : {};

			await startScheduled(3.5);
			await finished();

			// Only the failed recording run spent money, so the second case still runs.
			expect(calls).toBeGreaterThan(1);
		});

		it.each([
			[
				'fails',
				() => {
					planner.resolveGoals.mockResolvedValue({ cases: [], skipped: [] });
				},
			],
			[
				'runs out of budget',
				() => {
					budget.isUsedUp.mockResolvedValue(true);
				},
			],
		])('keeps the earlier checks when a check %s', async (_name, arrange) => {
			arrange();
			comparisons.listScheduledIdsBefore.mockResolvedValue(['old']);

			await startScheduled(10);
			await finished();
			await new Promise((resolve) => setImmediate(resolve));

			expect(comparisons.removeIfFinished).not.toHaveBeenCalled();
		});
	});
});
