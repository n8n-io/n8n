import { ConflictError, NotFoundError } from '@n8n/errors';
import type { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import type { User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type {
	ComparisonRow,
	ModelComparisonRepository,
} from '../../repositories/model-comparison.repository';
import type {
	ModelComparisonRunRepository,
	RunRow,
} from '../../repositories/model-comparison-run.repository';
import type { ReadableSessions } from '../../gold-case/readable-sessions';
import type { GoldCaseRepository } from '../../repositories/gold-case.repository';
import type { ReplaySessions } from '../replay-sessions';
import { ModelComparisonService } from '../model-comparison.service';
import type { ModelComparisonRunner } from '../model-comparison-runner.service';

const comparison = (id: string, overrides: Partial<ComparisonRow> = {}) =>
	({
		id,
		agentId: 'agent-1',
		createdBy: 'user-1',
		status: 'completed',
		trigger: 'manual',
		spendCapUsd: null,
		baseline: { model: 'openai/gpt-4o-mini', credential: 'c1' },
		models: [
			{ model: 'openai/gpt-4o', credential: 'c1' },
			{ model: 'anthropic/claude-sonnet-4', credential: 'c2' },
		],
		repeats: 2,
		error: null,
		startedAt: null,
		finishedAt: null,
		replayedAt: null,
		createdAt: new Date('2026-12-04T10:00:00.000Z'),
		updatedAt: new Date('2026-12-04T10:00:00.000Z'),
		...overrides,
	}) as ComparisonRow;

const user = mock<User>({ id: 'user-1' });

const run = (id: string, status: RunRow['status']) =>
	({
		id,
		comparisonId: 'cmp-1',
		goldCaseId: 'case-1',
		originalThreadId: 'thread-1',
		caseTitle: 'Where is my order?',
		modelKey: 'openai/gpt-4o@c1',
		model: 'openai/gpt-4o',
		isBaseline: false,
		repeatIndex: 0,
		status,
		verdict: null,
		sessionId: null,
		deviations: 0,
	}) as RunRow;

describe('ModelComparisonService', () => {
	const comparisons = mock<ModelComparisonRepository>();
	const runs = mock<ModelComparisonRunRepository>();
	const runner = mock<ModelComparisonRunner>();
	const agents = mock<AgentRepository>();
	const readableSessions = mock<ReadableSessions>();
	const goldCases = mock<GoldCaseRepository>();
	const replaySessions = mock<ReplaySessions>();
	const service = () =>
		new ModelComparisonService(
			comparisons,
			runs,
			runner,
			agents,
			readableSessions,
			goldCases,
			replaySessions,
		);

	beforeEach(() => {
		vi.clearAllMocks();
		runs.listByComparison.mockResolvedValue([]);
		goldCases.findGoalsByThreads.mockResolvedValue(new Map());
		agents.existsByIdAndProjectId.mockResolvedValue(true);
		readableSessions.of.mockImplementation(async (_user, _project, _agent, ids) => new Set(ids));
	});

	describe('get', () => {
		it('builds the report of a comparison of the agent', async () => {
			comparisons.find.mockResolvedValue(comparison('cmp-1'));
			runs.listByComparison.mockResolvedValue([run('r1', 'completed'), run('r2', 'queued')]);

			const report = await service().get(user, 'project-1', 'agent-1', 'cmp-1');

			expect(comparisons.find).toHaveBeenCalledWith('agent-1', 'cmp-1');
			expect(report).toMatchObject({
				id: 'cmp-1',
				trigger: 'manual',
				totalRuns: 2,
				finishedRuns: 1,
			});
		});

		it('leaves out the title of a case whose session the user cannot read', async () => {
			comparisons.find.mockResolvedValue(
				comparison('cmp-1', {
					skipped: [
						{ goldCaseId: 'case-2', threadId: 'thread-2', caseTitle: 'Secret', reason: 'No goal.' },
					],
				}),
			);
			runs.listByComparison.mockResolvedValue([run('r1', 'completed')]);
			readableSessions.of.mockResolvedValue(new Set());

			const report = await service().get(user, 'project-1', 'agent-1', 'cmp-1');

			expect(readableSessions.of).toHaveBeenCalledWith('user-1', 'project-1', 'agent-1', [
				'thread-1',
				'thread-2',
			]);
			expect(report.cases.map(({ caseTitle }) => caseTitle)).toEqual(['']);
			expect(report.skipped.map(({ caseTitle }) => caseTitle)).toEqual(['']);
		});

		it('adds the goal of the gold case and the verdict reason, and leaves both out for a session the user cannot read', async () => {
			comparisons.find.mockResolvedValue(comparison('cmp-1'));
			runs.listByComparison.mockResolvedValue([
				{ ...run('r1', 'completed'), verdictReason: 'It found the order.' } as RunRow,
				{
					...run('r2', 'completed'),
					originalThreadId: 'thread-2',
					verdictReason: 'Private detail.',
				} as RunRow,
			]);
			goldCases.findGoalsByThreads.mockResolvedValue(
				new Map([
					['thread-1', 'Find the order'],
					['thread-2', 'Secret goal'],
				]),
			);
			readableSessions.of.mockResolvedValue(new Set(['thread-1']));

			const report = await service().get(user, 'project-1', 'agent-1', 'cmp-1');

			expect(goldCases.findGoalsByThreads).toHaveBeenCalledWith('agent-1', [
				'thread-1',
				'thread-2',
			]);
			const [readable, hidden] = report.cases;
			expect(readable.goal).toBe('Find the order');
			expect(readable.byModel['openai/gpt-4o@c1'][0].verdictReason).toBe('It found the order.');
			expect(hidden.goal).toBeNull();
			expect(hidden.byModel['openai/gpt-4o@c1'][0].verdictReason).toBeNull();
		});

		it('reads the current goal only for the cases whose runs have no saved goal', async () => {
			comparisons.find.mockResolvedValue(comparison('cmp-1'));
			runs.listByComparison.mockResolvedValue([
				{ ...run('r1', 'completed'), goal: 'Goal A' } as RunRow,
				{ ...run('r2', 'completed'), originalThreadId: 'thread-2', goal: null } as RunRow,
			]);
			goldCases.findGoalsByThreads.mockResolvedValue(
				new Map([
					['thread-1', 'Goal B'],
					['thread-2', 'Current goal'],
				]),
			);

			const report = await service().get(user, 'project-1', 'agent-1', 'cmp-1');

			expect(goldCases.findGoalsByThreads).toHaveBeenCalledWith('agent-1', ['thread-2']);
			expect(report.cases.map(({ goal }) => goal)).toEqual(['Goal A', 'Current goal']);
		});

		it('does not read the gold cases when every case has a saved goal', async () => {
			comparisons.find.mockResolvedValue(comparison('cmp-1'));
			runs.listByComparison.mockResolvedValue([
				{ ...run('r1', 'completed'), goal: 'Goal A' } as RunRow,
			]);

			const report = await service().get(user, 'project-1', 'agent-1', 'cmp-1');

			expect(goldCases.findGoalsByThreads).not.toHaveBeenCalled();
			expect(report.cases[0].goal).toBe('Goal A');
		});

		it('refuses a comparison that the agent does not have', async () => {
			comparisons.find.mockResolvedValue(null);

			await expect(service().get(user, 'project-1', 'agent-2', 'cmp-1')).rejects.toThrow(
				NotFoundError,
			);
		});
	});

	describe('list', () => {
		it('lists the comparisons of the agent with the progress of each, in one count query', async () => {
			comparisons.listByAgent.mockResolvedValue([
				comparison('cmp-2', { status: 'running', trigger: 'schedule' }),
				comparison('cmp-1'),
			]);
			runs.countByComparisons.mockResolvedValue(
				new Map([
					[
						'cmp-2',
						{
							total: 3,
							finished: 2,
							modelKeysWithRuns: ['openai/gpt-4o-mini@c1', 'anthropic/claude-sonnet-4@c2'],
						},
					],
				]),
			);

			const list = await service().list('project-1', 'agent-1');

			expect(comparisons.listByAgent).toHaveBeenCalledWith('agent-1');
			expect(runs.countByComparisons).toHaveBeenCalledTimes(1);
			expect(runs.countByComparisons).toHaveBeenCalledWith(['cmp-2', 'cmp-1']);
			expect(runs.listByComparison).not.toHaveBeenCalled();
			expect(list).toEqual([
				{
					id: 'cmp-2',
					status: 'running',
					trigger: 'schedule',
					createdAt: '2026-12-04T10:00:00.000Z',
					baselineModelKey: 'openai/gpt-4o-mini@c1',
					modelKeys: ['openai/gpt-4o@c1', 'anthropic/claude-sonnet-4@c2'],
					// The baseline is not a candidate, and a candidate with no run has no numbers.
					modelKeysWithRuns: ['anthropic/claude-sonnet-4@c2'],
					replaying: false,
					repeats: 2,
					totalRuns: 3,
					finishedRuns: 2,
				},
				expect.objectContaining({
					id: 'cmp-1',
					totalRuns: 0,
					finishedRuns: 0,
					modelKeysWithRuns: [],
				}),
			]);
		});
	});

	describe('list of a replay', () => {
		it('says that a comparison runs as a replay', async () => {
			comparisons.listByAgent.mockResolvedValue([
				comparison('replayed', {
					status: 'running',
					trigger: 'schedule',
					replayedAt: new Date('2026-12-05T10:00:00Z'),
				}),
				comparison('done', { replayedAt: new Date('2026-12-05T10:00:00Z') }),
				comparison('check', { status: 'running', trigger: 'schedule', replayedAt: null }),
			]);
			runs.countByComparisons.mockResolvedValue(new Map());

			const list = await service().list('project-1', 'agent-1');

			expect(list.map(({ id, replaying }) => [id, replaying])).toEqual([
				['replayed', true],
				['done', false],
				['check', false],
			]);
		});
	});

	describe('remove', () => {
		it('refuses a comparison that the agent does not have', async () => {
			comparisons.find.mockResolvedValue(null);

			await expect(service().remove('project-1', 'agent-1', 'cmp-1')).rejects.toThrow(
				NotFoundError,
			);
			expect(comparisons.remove).not.toHaveBeenCalled();
		});

		it('waits for the job of a running comparison to end, then removes it', async () => {
			comparisons.find
				.mockResolvedValueOnce(comparison('cmp-1', { status: 'running' }))
				.mockResolvedValueOnce(comparison('cmp-1', { status: 'cancelled' }));
			let ended = false;
			runner.stop.mockImplementation(async () => {
				await new Promise((resolve) => setTimeout(resolve, 10));
				ended = true;
			});
			comparisons.remove.mockImplementation(async () => {
				expect(ended).toBe(true);
				return true;
			});

			await service().remove('project-1', 'agent-1', 'cmp-1');

			expect(runner.stop).toHaveBeenCalledWith('agent-1', 'cmp-1');
			expect(comparisons.remove).toHaveBeenCalledWith('agent-1', 'cmp-1');
		});

		it('deletes the replay sessions of the runs after the comparison', async () => {
			comparisons.find.mockResolvedValue(comparison('cmp-1', { status: 'completed' }));
			runs.listByComparison.mockResolvedValue([
				{ ...run('r1', 'completed'), sessionId: 'session-1' } as RunRow,
				{ ...run('r2', 'cancelled'), sessionId: null } as RunRow,
			]);
			const order: string[] = [];
			comparisons.remove.mockImplementation(async () => {
				order.push('remove');
				return true;
			});
			replaySessions.delete.mockImplementation(async () => {
				order.push('sessions');
			});

			await service().remove('project-1', 'agent-1', 'cmp-1');

			expect(replaySessions.delete).toHaveBeenCalledWith('project-1', 'agent-1', [
				'session-1',
				null,
			]);
			expect(order).toEqual(['remove', 'sessions']);
		});

		it('refuses a comparison that is still running after the stop, and removes nothing', async () => {
			// The job did not end in time, or another main runs it.
			comparisons.find.mockResolvedValue(comparison('cmp-1', { status: 'running' }));
			runner.stop.mockResolvedValue();

			await expect(service().remove('project-1', 'agent-1', 'cmp-1')).rejects.toThrow(
				ConflictError,
			);
			expect(comparisons.remove).not.toHaveBeenCalled();
		});

		it('removes a finished comparison without stopping anything', async () => {
			comparisons.find.mockResolvedValue(comparison('cmp-1', { status: 'completed' }));
			comparisons.remove.mockResolvedValue(true);

			await service().remove('project-1', 'agent-1', 'cmp-1');

			expect(runner.stop).not.toHaveBeenCalled();
			expect(comparisons.remove).toHaveBeenCalledWith('agent-1', 'cmp-1');
		});
	});

	describe('an agent of another project', () => {
		beforeEach(() => {
			agents.existsByIdAndProjectId.mockResolvedValue(false);
		});

		it.each([
			['get', async () => await service().get(user, 'project-1', 'agent-1', 'cmp-1')],
			['list', async () => await service().list('project-1', 'agent-1')],
			['remove', async () => await service().remove('project-1', 'agent-1', 'cmp-1')],
			['cancel', async () => await service().cancel('project-1', 'agent-1', 'cmp-1')],
		])('refuses %s and touches nothing', async (_name, call) => {
			await expect(call()).rejects.toThrow(NotFoundError);

			expect(agents.existsByIdAndProjectId).toHaveBeenCalledWith('agent-1', 'project-1');
			expect(comparisons.find).not.toHaveBeenCalled();
			expect(comparisons.listByAgent).not.toHaveBeenCalled();
			expect(comparisons.remove).not.toHaveBeenCalled();
			expect(runner.cancel).not.toHaveBeenCalled();
			expect(runner.stop).not.toHaveBeenCalled();
		});
	});

	describe('cancel', () => {
		it('stops the job of a comparison of an agent of the project', async () => {
			runner.cancel.mockResolvedValue(true);

			expect(await service().cancel('project-1', 'agent-1', 'cmp-1')).toBe(true);

			expect(runner.cancel).toHaveBeenCalledWith('agent-1', 'cmp-1');
		});
	});
});
