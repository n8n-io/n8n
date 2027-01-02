import type { GlobalConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import { BadRequestError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { AgentConfigService } from '@/modules/agents/agent-config.service';
import type { AgentExecutionService } from '@/modules/agents/agent-execution.service';
import type { AgentExecutionRepository } from '@/modules/agents/repositories/agent-execution.repository';
import type { SafeTestingFlagGate } from '@/modules/agents/simulation/safe-testing-flag-gate';

import type { GoldCaseSource } from '../../gold-case/gold-case-source';
import type { ReadableSessions } from '../../gold-case/readable-sessions';
import type { SessionGoalChecker } from '../../session-goal/session-goal-checker.service';
import type { GoldCaseRepository, GoldCaseRow } from '../../repositories/gold-case.repository';
import {
	MAX_MODELS,
	MAX_REPEATS,
	MAX_RUNS_PER_COMPARISON,
	MIN_REPEATS,
	DEFAULT_REPEATS,
} from '../constants';
import type { ComparisonBudget } from '../comparison-budget';
import { ModelComparisonPlanner, UNREADABLE_SESSION_REASON } from '../comparison-planner.service';

const { createProviderMock } = vi.hoisted(() => ({ createProviderMock: vi.fn() }));
vi.mock('@/modules/agents/utils/agent-credential-provider', () => ({
	createAgentCredentialProvider: (...args: unknown[]) => createProviderMock(...args),
}));

const BASELINE = { model: 'openai/gpt-4o-mini', credential: 'cred-1' };
const CANDIDATE = { model: 'openai/gpt-4o', credential: 'cred-1' };
const OTHER = { model: 'anthropic/claude-sonnet-4', credential: 'cred-2' };

const goldRow = (id: string, overrides: Partial<GoldCaseRow> = {}) =>
	({
		id,
		agentId: 'agent-1',
		threadId: `thread-${id}`,
		state: 'gold',
		userMessages: [`Message of ${id}`],
		goal: `Goal of ${id}`,
		createdBy: 'user-1',
		...overrides,
	}) as GoldCaseRow;

const rows = (count: number) =>
	Array.from({ length: count }, (_, index) => goldRow(`c${String(index).padStart(3, '0')}`));

describe('ModelComparisonPlanner', () => {
	const user = mock<User>({ id: 'user-1' });
	const agentConfig = mock<AgentConfigService>();
	const source = mock<GoldCaseSource>();
	const goldCases = mock<GoldCaseRepository>();
	const getThreadDetail = vi.fn();
	const executionService = { getThreadDetail } as unknown as AgentExecutionService;
	const usage = mock<AgentExecutionRepository>();
	const checker = mock<SessionGoalChecker>();
	const globalConfig = { executions: { mode: 'regular' } } as unknown as GlobalConfig;
	const provider = { list: vi.fn() };
	const readableSessions = mock<ReadableSessions>();
	const budget = mock<ComparisonBudget>();
	const safeTestingFlagGate = mock<SafeTestingFlagGate>();

	const planner = () =>
		new ModelComparisonPlanner(
			agentConfig,
			source as never,
			goldCases,
			executionService,
			usage,
			checker,
			{} as never,
			globalConfig,
			readableSessions,
			budget,
			safeTestingFlagGate,
		);

	const plan = async (
		input: {
			models?: Array<{ model: string; credential: string }>;
			repeats?: number;
			goldCaseIds?: string[];
		},
		options: { resolveGoals: boolean; onlyCandidates?: boolean } = { resolveGoals: true },
	) =>
		await planner().plan(user, 'project-1', 'agent-1', { models: [CANDIDATE], ...input }, options);

	beforeEach(() => {
		vi.clearAllMocks();
		safeTestingFlagGate.isEnabled.mockResolvedValue(true);
		(globalConfig as { executions: { mode: string } }).executions.mode = 'regular';
		agentConfig.getConfig.mockResolvedValue({ ...BASELINE } as never);
		source.listForAgent.mockResolvedValue(rows(2));
		source.load.mockImplementation(async (_agent, ids) =>
			rows(5).filter((r) => ids.includes(r.id)),
		);
		createProviderMock.mockReturnValue(provider);
		readableSessions.of.mockImplementation(async (_user, _project, _agent, ids) => new Set(ids));
		budget.remainingUsd.mockResolvedValue(null);
		goldCases.setGoalIfEmpty.mockResolvedValue(true);
		provider.list.mockResolvedValue([{ id: 'cred-1' }, { id: 'cred-2' }]);
		usage.findUsageByThreadId.mockResolvedValue([{ cost: 0.1 }] as never);
		getThreadDetail.mockResolvedValue({
			thread: {
				id: 't',
				agentId: 'agent-1',
				agentName: 'Agent',
				title: null,
				sessionNumber: 1,
				createdAt: new Date(0),
				updatedAt: new Date(0),
			},
			executions: [],
		});
	});

	describe('the plan', () => {
		it('plans all gold cases of the agent with the baseline from the saved config', async () => {
			const result = await plan({});

			expect(result.baseline).toEqual(BASELINE);
			expect(result.candidates).toEqual([CANDIDATE]);
			expect(result.repeats).toBe(DEFAULT_REPEATS);
			expect(result.cases).toEqual([
				{
					goldCaseId: 'c000',
					threadId: 'thread-c000',
					caseTitle: 'Message of c000',
					goal: 'Goal of c000',
					userMessages: ['Message of c000'],
					originalCostUsd: 0.1,
				},
				expect.objectContaining({ goldCaseId: 'c001' }),
			]);
			expect(result.totalRuns).toBe(2 * 2 * DEFAULT_REPEATS);
			expect(result.safeTestingEnabled).toBe(true);
			expect(source.listForAgent).toHaveBeenCalledWith('agent-1');
		});

		it('plans only the named gold cases', async () => {
			const result = await plan({ goldCaseIds: ['c001', 'c003'] });

			expect(result.cases.map((c) => c.goldCaseId)).toEqual(['c001', 'c003']);
			expect(source.load).toHaveBeenCalledWith('agent-1', ['c001', 'c003']);
			expect(source.listForAgent).not.toHaveBeenCalled();
		});

		it('plans all gold cases when the list of ids is empty', async () => {
			await plan({ goldCaseIds: [] });

			expect(source.listForAgent).toHaveBeenCalled();
		});

		it('ignores a rejected case that the user names', async () => {
			source.load.mockResolvedValue([goldRow('c001')]);

			const result = await plan({ goldCaseIds: ['c001', 'rejected-one'] });

			expect(result.cases.map((c) => c.goldCaseId)).toEqual(['c001']);
		});

		it('cuts a long first message in the title of the case', async () => {
			source.listForAgent.mockResolvedValue([goldRow('c1', { userMessages: ['x'.repeat(300)] })]);

			const result = await plan({});

			expect(result.cases[0].caseTitle).toBe(`${'x'.repeat(140)}...`);
		});
	});

	describe('the limits', () => {
		it('passes with exactly the maximum number of runs', async () => {
			source.listForAgent.mockResolvedValue(rows(40));

			const result = await plan({
				models: [
					CANDIDATE,
					OTHER,
					{ ...CANDIDATE, credential: 'cred-2' },
					{ ...OTHER, credential: 'cred-1' },
				],
				repeats: 1,
			});

			expect(result.totalRuns).toBe(MAX_RUNS_PER_COMPARISON);
		});

		it('refuses one run more than the maximum, with the numbers', async () => {
			source.listForAgent.mockResolvedValue(rows(67));

			const result = plan({ models: [CANDIDATE, OTHER], repeats: 1 });

			await expect(result).rejects.toThrow(BadRequestError);
			await expect(result).rejects.toThrow(
				`This comparison needs 201 runs. The limit is ${MAX_RUNS_PER_COMPARISON}. Pick fewer cases, models or repeats.`,
			);
		});

		it('counts only the candidate runs for a replay, which keeps the baseline runs', async () => {
			usage.findUsageByThreadId.mockResolvedValue([{ cost: 0.1 }] as never);
			// 67 cases x 3 models is over the limit with the baseline, and 134 runs without it.
			source.listForAgent.mockResolvedValue(rows(67));

			const result = await plan(
				{ models: [CANDIDATE, OTHER], repeats: 1 },
				{ resolveGoals: true, onlyCandidates: true },
			);

			expect(result.totalRuns).toBe(67 * 2);
			expect(result.estimatedCostUsd).toBeCloseTo(0.1 * 67 * 2, 10);
		});

		it.each([MIN_REPEATS - 1, MAX_REPEATS + 1, 2.5])('refuses %s repeats', async (repeats) => {
			await expect(plan({ repeats })).rejects.toThrow(/repeats must be a whole number from/);
		});

		it('refuses an empty list of models', async () => {
			await expect(plan({ models: [] })).rejects.toThrow(/at least one model/);
		});

		it('refuses more than MAX_MODELS models', async () => {
			const models = Array.from({ length: MAX_MODELS + 1 }, (_, index) => ({
				...CANDIDATE,
				model: `openai/model-${index}`,
			}));
			await expect(plan({ models })).rejects.toThrow(`Pick at most ${MAX_MODELS} models`);
		});

		it('refuses a model that is in the list twice', async () => {
			await expect(plan({ models: [CANDIDATE, { ...CANDIDATE }] })).rejects.toThrow(
				/more than once/,
			);
		});

		it('refuses a model that is the baseline', async () => {
			await expect(plan({ models: [{ ...BASELINE }] })).rejects.toThrow(
				/is the model of the agent/,
			);
		});

		it('accepts the model of the baseline with another credential', async () => {
			const result = await plan({ models: [{ ...BASELINE, credential: 'cred-2' }] });

			expect(result.candidates).toHaveLength(1);
		});

		it('refuses a credential that the user cannot use', async () => {
			provider.list.mockResolvedValue([{ id: 'cred-2' }]);

			await expect(plan({ models: [CANDIDATE] })).rejects.toThrow(/cannot use the credential/);
		});

		it('refuses when there is no gold case', async () => {
			source.listForAgent.mockResolvedValue([]);

			await expect(plan({})).rejects.toThrow(/No gold case to replay/);
		});

		it('refuses when the agent has no model and credential', async () => {
			agentConfig.getConfig.mockResolvedValue({ name: 'x' } as never);

			await expect(plan({})).rejects.toThrow(/no model and credential/);
		});

		it('refuses when safe testing is off for the user, before any other check', async () => {
			safeTestingFlagGate.isEnabled.mockResolvedValue(false);

			await expect(plan({ models: [] })).rejects.toThrow(/safe testing/);
			expect(safeTestingFlagGate.isEnabled).toHaveBeenCalledWith(user);
			expect(agentConfig.getConfig).not.toHaveBeenCalled();
		});

		it('ignores the MCP_GUARD_HYDRATION env var', async () => {
			vi.stubEnv('MCP_GUARD_HYDRATION', 'plan');
			safeTestingFlagGate.isEnabled.mockResolvedValue(false);

			try {
				await expect(plan({})).rejects.toThrow(/safe testing/);
			} finally {
				vi.unstubAllEnvs();
			}
		});

		it('refuses in queue mode', async () => {
			(globalConfig as { executions: { mode: string } }).executions.mode = 'queue';

			await expect(plan({})).rejects.toThrow(/queue mode/);
		});
	});

	describe('the goals', () => {
		it('finds a missing goal once and stores it', async () => {
			source.listForAgent.mockResolvedValue([goldRow('c1', { goal: null })]);
			checker.check.mockResolvedValue({
				status: 'completed',
				goal: 'Find the order',
				verdict: 'achieved',
				reason: null,
				usage: null,
				latencyMs: 1,
			});

			const result = await plan({});

			expect(result.cases[0].goal).toBe('Find the order');
			expect(goldCases.setGoalIfEmpty).toHaveBeenCalledWith('c1', 'Find the order');
		});

		it('uses the goal that a user saved while the check ran', async () => {
			source.listForAgent.mockResolvedValue([goldRow('c1', { goal: null })]);
			checker.check.mockResolvedValue({
				status: 'completed',
				goal: 'Find the order',
				verdict: 'achieved',
				reason: null,
				usage: null,
				latencyMs: 1,
			});
			goldCases.setGoalIfEmpty.mockResolvedValue(false);
			goldCases.findGoalsByThreads.mockResolvedValue(new Map([['thread-c1', 'Cancel the order']]));

			const result = await plan({});

			expect(result.cases[0].goal).toBe('Cancel the order');
		});

		it('does not call the check for a case that has a goal', async () => {
			await plan({});

			expect(checker.check).not.toHaveBeenCalled();
		});

		it('skips a case whose goal stays unknown and lists it', async () => {
			source.listForAgent.mockResolvedValue([goldRow('c1', { goal: null }), goldRow('c2')]);
			checker.check.mockResolvedValue({
				status: 'completed',
				goal: null,
				verdict: 'inconclusive',
				reason: 'The session has no clear goal.',
				usage: null,
				latencyMs: 1,
			});

			const result = await plan({});

			expect(result.cases.map((c) => c.goldCaseId)).toEqual(['c2']);
			expect(result.skipped).toEqual([
				{
					goldCaseId: 'c1',
					threadId: 'thread-c1',
					caseTitle: 'Message of c1',
					reason: 'The session has no clear goal.',
				},
			]);
			expect(result.totalRuns).toBe(1 * 2 * DEFAULT_REPEATS);
		});

		it('skips a case whose original session is gone', async () => {
			source.listForAgent.mockResolvedValue([goldRow('c1', { goal: null }), goldRow('c2')]);
			getThreadDetail.mockResolvedValue(null);

			const result = await plan({});

			expect(result.skipped).toEqual([
				expect.objectContaining({ goldCaseId: 'c1', reason: expect.stringMatching(/no longer/) }),
			]);
			expect(checker.check).not.toHaveBeenCalled();
		});

		it('refuses when every case is skipped', async () => {
			source.listForAgent.mockResolvedValue([goldRow('c1', { goal: null })]);
			checker.check.mockResolvedValue({
				status: 'error',
				goal: null,
				verdict: null,
				reason: 'The checker failed.',
				usage: null,
				latencyMs: 1,
			});

			await expect(plan({})).rejects.toThrow(/No gold case to replay/);
		});

		it('says why the cases were skipped when every case is skipped', async () => {
			source.listForAgent.mockResolvedValue([goldRow('c1', { goal: null })]);
			checker.check.mockResolvedValue({
				status: 'error',
				goal: null,
				verdict: null,
				reason: 'The checker failed.',
				usage: null,
				latencyMs: 1,
			});

			await expect(plan({})).rejects.toThrow(/The checker failed\./);
		});

		it('returns every case as skipped from resolveGoals, so the job can store them', async () => {
			checker.check.mockResolvedValue({
				status: 'error',
				goal: null,
				verdict: null,
				reason: 'The checker failed.',
				usage: null,
				latencyMs: 1,
			});
			const planned = [
				{
					goldCaseId: 'c1',
					threadId: 'thread-c1',
					caseTitle: 'Message of c1',
					goal: '',
					userMessages: ['Message of c1'],
				},
			];

			const result = await planner().resolveGoals(user, 'project-1', 'agent-1', planned);

			expect(result.cases).toEqual([]);
			expect(result.skipped).toEqual([
				expect.objectContaining({ goldCaseId: 'c1', reason: 'The checker failed.' }),
			]);
		});

		it('does not find goals and does not skip a case when goals are not resolved', async () => {
			source.listForAgent.mockResolvedValue([goldRow('c1', { goal: null })]);

			const result = await plan({}, { resolveGoals: false });

			expect(checker.check).not.toHaveBeenCalled();
			expect(result.cases).toEqual([expect.objectContaining({ goldCaseId: 'c1', goal: '' })]);
			expect(result.skipped).toEqual([]);
		});
	});

	describe('the estimate', () => {
		it('adds the cost of the original sessions and multiplies it by the runs of each case', async () => {
			usage.findUsageByThreadId.mockResolvedValue([{ cost: 0.2 }, { cost: 0.1 }] as never);

			const result = await plan({ repeats: 3 });

			// 2 cases x 0.3 each, times 2 models (baseline + 1) times 3 repeats
			expect(result.estimatedCostUsd).toBeCloseTo(0.6 * 2 * 3, 10);
		});

		it('is unknown when a usage row has no price', async () => {
			usage.findUsageByThreadId.mockResolvedValue([{ cost: 0.2 }, { cost: null }] as never);

			expect((await plan({})).estimatedCostUsd).toBeNull();
		});

		it('is unknown when an original session has no usage', async () => {
			usage.findUsageByThreadId.mockResolvedValue([]);

			expect((await plan({})).estimatedCostUsd).toBeNull();
		});
	});

	describe('session access', () => {
		it('skips a case whose session the user cannot read, with no title', async () => {
			readableSessions.of.mockResolvedValue(new Set(['thread-c001']));

			const result = await plan({});

			expect(readableSessions.of).toHaveBeenCalledWith('user-1', 'project-1', 'agent-1', [
				'thread-c000',
				'thread-c001',
			]);
			expect(result.cases.map(({ goldCaseId }) => goldCaseId)).toEqual(['c001']);
			expect(result.skipped).toEqual([
				{
					goldCaseId: 'c000',
					threadId: 'thread-c000',
					caseTitle: '',
					reason: UNREADABLE_SESSION_REASON,
				},
			]);
		});

		it('replays no stored message of a session that the user cannot read', async () => {
			readableSessions.of.mockResolvedValue(new Set());

			await expect(plan({}, { resolveGoals: false })).rejects.toThrow(UNREADABLE_SESSION_REASON);
			expect(checker.check).not.toHaveBeenCalled();
		});
		it('counts only the cases whose session the user can read', async () => {
			readableSessions.of.mockResolvedValue(new Set(['thread-c001']));

			expect(await planner().countCases(user, 'project-1', 'agent-1')).toBe(1);
			expect(readableSessions.of).toHaveBeenCalledWith('user-1', 'project-1', 'agent-1', [
				'thread-c000',
				'thread-c001',
			]);
		});
	});

	describe('the budget', () => {
		it('starts a comparison that the monthly budget covers', async () => {
			budget.remainingUsd.mockResolvedValue(10);

			const result = await plan({});

			expect(result.estimatedCostUsd).toBeCloseTo(0.1 * 2 * DEFAULT_REPEATS * 2);
		});

		it('refuses a comparison that costs more than what is left of the budget', async () => {
			budget.remainingUsd.mockResolvedValue(0.05);

			await expect(plan({})).rejects.toThrow(/left of its monthly budget/);
		});

		it('refuses a comparison when the budget is used up, also with no estimate', async () => {
			usage.findUsageByThreadId.mockResolvedValue([]);
			budget.remainingUsd.mockResolvedValue(0);

			await expect(plan({})).rejects.toThrow(/monthly budget of the agent is used up/);
		});
	});
});
