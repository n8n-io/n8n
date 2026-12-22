import type { User } from '@n8n/db';
import { BadRequestError, ForbiddenError, NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { userHasScopes } from '@/permissions.ee/check-access';

import type { AgentRepository } from '@/modules/agents/repositories/agent.repository';

import type {
	ComparisonPlan,
	ModelComparisonPlanner,
} from '../../model-comparison/comparison-planner.service';
import type {
	ComparisonRow,
	ModelComparisonRepository,
} from '../../repositories/model-comparison.repository';
import type {
	QualityCheckScheduleRepository,
	QualityCheckScheduleRow,
} from '../../repositories/quality-check-schedule.repository';
import type { QualityCheckJobRegistrar } from '../quality-check-job-registrar';
import { QualityCheckScheduleService } from '../quality-check-schedule.service';

vi.mock('@/permissions.ee/check-access', () => ({ userHasScopes: vi.fn() }));

const NOW = { model: 'openai/gpt-4o-mini', credential: 'c1' };
const TRIED = { model: 'openai/gpt-4o', credential: 'c1' };

describe('QualityCheckScheduleService', () => {
	const user = mock<User>({ id: 'user-1' });
	const agents = mock<AgentRepository>();
	const schedules = mock<QualityCheckScheduleRepository>();
	const comparisons = mock<ModelComparisonRepository>();
	const planner = mock<ModelComparisonPlanner>();
	const registrar = mock<QualityCheckJobRegistrar>();
	const service = () =>
		new QualityCheckScheduleService(agents, schedules, comparisons, planner, registrar);

	const tried = {
		id: 'cmp-1',
		status: 'completed',
		trigger: 'manual',
		baseline: NOW,
		models: [TRIED],
		repeats: 1,
		createdAt: new Date(0),
	} as ComparisonRow;

	beforeEach(() => {
		vi.clearAllMocks();
		agents.existsByIdAndProjectId.mockResolvedValue(true);
		agents.findActiveVersionId.mockResolvedValue('version-1');
		registrar.isEnabled.mockReturnValue(true);
		registrar.nextRunAt.mockResolvedValue(null);
		planner.baselineOf.mockResolvedValue(NOW);
		planner.countCases.mockResolvedValue(2);
		planner.usableCandidates.mockImplementation(async (_user, _project, _agent, models) => models);
		vi.mocked(userHasScopes).mockResolvedValue(true);
		planner.plan.mockResolvedValue({ estimatedCostUsd: 0.4 } as ComparisonPlan);
		comparisons.listByAgent.mockResolvedValue([tried]);
		schedules.find.mockResolvedValue(null);
		schedules.upsert.mockImplementation(
			async (input) =>
				({
					...input,
					lastComparisonId: null,
					lastRunAt: null,
					lastOutcome: null,
					lastError: null,
				}) as QualityCheckScheduleRow,
		);
	});

	describe('save', () => {
		it('saves a weekly schedule as the user who saves it, after a plan of the tried models', async () => {
			const saved = await service().save(user, 'project-1', 'agent-1', {
				cadence: 'weekly',
				spendCapUsd: 5,
			});

			expect(schedules.upsert).toHaveBeenCalledWith({
				agentId: 'agent-1',
				projectId: 'project-1',
				cadence: 'weekly',
				spendCapUsd: 5,
				runAsUserId: 'user-1',
			});
			expect(planner.plan).toHaveBeenCalledWith(
				user,
				'project-1',
				'agent-1',
				{ models: [TRIED], repeats: 1 },
				{ resolveGoals: false },
			);
			expect(registrar.reconcile).toHaveBeenCalledWith('agent-1');
			expect(saved).toMatchObject({ cadence: 'weekly', spendCapUsd: 5 });
		});

		it('refuses a weekly schedule for an agent that is not published', async () => {
			agents.findActiveVersionId.mockResolvedValue(null);

			await expect(
				service().save(user, 'project-1', 'agent-1', { cadence: 'weekly', spendCapUsd: 5 }),
			).rejects.toThrow(BadRequestError);
			expect(schedules.upsert).not.toHaveBeenCalled();
		});

		it('refuses a weekly schedule when no model was tried', async () => {
			comparisons.listByAgent.mockResolvedValue([]);

			await expect(
				service().save(user, 'project-1', 'agent-1', { cadence: 'weekly', spendCapUsd: 5 }),
			).rejects.toThrow('Compare models once before you schedule checks.');
		});

		it('refuses a weekly schedule when the cost of a check cannot be estimated', async () => {
			planner.plan.mockResolvedValue({ estimatedCostUsd: null } as ComparisonPlan);

			await expect(
				service().save(user, 'project-1', 'agent-1', { cadence: 'monthly', spendCapUsd: 5 }),
			).rejects.toThrow(BadRequestError);
		});

		it('refuses a weekly schedule when the scheduler is off', async () => {
			registrar.isEnabled.mockReturnValue(false);

			await expect(
				service().save(user, 'project-1', 'agent-1', { cadence: 'weekly', spendCapUsd: 5 }),
			).rejects.toThrow(BadRequestError);
		});

		it('accepts a disabled schedule with nothing tried, on an unpublished agent, with the scheduler off', async () => {
			agents.findActiveVersionId.mockResolvedValue(null);
			comparisons.listByAgent.mockResolvedValue([]);
			registrar.isEnabled.mockReturnValue(false);

			const saved = await service().save(user, 'project-1', 'agent-1', {
				cadence: 'disabled',
				spendCapUsd: 3,
			});

			expect(schedules.upsert).toHaveBeenCalledWith(
				expect.objectContaining({ cadence: 'disabled', spendCapUsd: 3 }),
			);
			expect(comparisons.listByAgent).not.toHaveBeenCalled();
			expect(planner.plan).not.toHaveBeenCalled();
			expect(registrar.reconcile).toHaveBeenCalledWith('agent-1');
			expect(saved.nextRunAt).toBeNull();
		});

		it('refuses an agent of another project', async () => {
			agents.existsByIdAndProjectId.mockResolvedValue(false);

			await expect(
				service().save(user, 'project-1', 'agent-1', { cadence: 'weekly', spendCapUsd: 5 }),
			).rejects.toThrow(NotFoundError);
		});
	});

	describe('save within the limits', () => {
		it('refuses a cap below the estimate of a check, and names the estimate', async () => {
			planner.plan.mockResolvedValue({ estimatedCostUsd: 12.3 } as ComparisonPlan);

			await expect(
				service().save(user, 'project-1', 'agent-1', { cadence: 'weekly', spendCapUsd: 5 }),
			).rejects.toThrow('$12.30');
			expect(schedules.upsert).not.toHaveBeenCalled();
		});

		it('plans the check with fewer repeats when the runs are above the limit', async () => {
			comparisons.listByAgent.mockResolvedValue([{ ...tried, repeats: 3 }]);
			// (1 + 1) x 3 x 40 = 240 runs. With 2 repeats it is 160.
			planner.countCases.mockResolvedValue(40);

			await service().save(user, 'project-1', 'agent-1', { cadence: 'weekly', spendCapUsd: 5 });

			expect(planner.plan).toHaveBeenCalledWith(
				user,
				'project-1',
				'agent-1',
				{ models: [TRIED], repeats: 2 },
				{ resolveGoals: false },
			);
		});

		it('refuses a check that cannot fit the run limit, with what to change', async () => {
			planner.countCases.mockResolvedValue(150);

			await expect(
				service().save(user, 'project-1', 'agent-1', { cadence: 'weekly', spendCapUsd: 5 }),
			).rejects.toThrow('gold cases');
		});

		it('plans the check without a tried model whose credential the user cannot use', async () => {
			const OTHER = { model: 'anthropic/claude', credential: 'c-of-another-user' };
			comparisons.listByAgent.mockResolvedValue([
				tried,
				{ ...tried, id: 'cmp-2', models: [OTHER] },
			]);
			planner.usableCandidates.mockResolvedValue([TRIED]);

			await service().save(user, 'project-1', 'agent-1', { cadence: 'weekly', spendCapUsd: 5 });

			expect(planner.usableCandidates).toHaveBeenCalledWith(user, 'project-1', 'agent-1', [
				TRIED,
				OTHER,
			]);
			expect(planner.plan).toHaveBeenCalledWith(
				user,
				'project-1',
				'agent-1',
				{ models: [TRIED], repeats: 1 },
				{ resolveGoals: false },
			);
		});

		it('counts the models of a completed scheduled check as tried', async () => {
			const OTHER = { model: 'anthropic/claude', credential: 'c2' };
			// The user removed the manual comparisons. The scheduled check still shows both models.
			comparisons.listByAgent.mockResolvedValue([
				{ ...tried, id: 'check', trigger: 'schedule', models: [TRIED, OTHER] },
			]);

			await service().save(user, 'project-1', 'agent-1', { cadence: 'weekly', spendCapUsd: 5 });

			expect(planner.plan).toHaveBeenCalledWith(
				user,
				'project-1',
				'agent-1',
				{ models: [TRIED, OTHER], repeats: 1 },
				{ resolveGoals: false },
			);
		});

		it('refuses a check when the user can use no tried model', async () => {
			planner.usableCandidates.mockResolvedValue([]);

			await expect(
				service().save(user, 'project-1', 'agent-1', { cadence: 'weekly', spendCapUsd: 5 }),
			).rejects.toThrow(BadRequestError);
			expect(schedules.upsert).not.toHaveBeenCalled();
		});

		it('fits the check to the cases that the user can read', async () => {
			await service().save(user, 'project-1', 'agent-1', { cadence: 'weekly', spendCapUsd: 5 });

			expect(planner.countCases).toHaveBeenCalledWith(user, 'project-1', 'agent-1');
		});

		it('refuses checks from a user who cannot run the agent, who would run them', async () => {
			vi.mocked(userHasScopes).mockResolvedValue(false);

			await expect(
				service().save(user, 'project-1', 'agent-1', { cadence: 'weekly', spendCapUsd: 5 }),
			).rejects.toThrow(ForbiddenError);
			expect(userHasScopes).toHaveBeenCalledWith(user, ['agent:execute'], false, {
				projectId: 'project-1',
			});
			expect(schedules.upsert).not.toHaveBeenCalled();
		});

		it('turns checks off for an agent that has no model yet', async () => {
			planner.baselineOf.mockRejectedValue(new BadRequestError('The agent has no model.'));

			await service().save(user, 'project-1', 'agent-1', { cadence: 'disabled', spendCapUsd: 5 });

			expect(schedules.upsert).toHaveBeenCalledWith(
				expect.objectContaining({ cadence: 'disabled' }),
			);
		});
	});

	describe('get', () => {
		it('returns the schedule with its next run', async () => {
			const next = new Date('2026-12-21T09:00:00.000Z');
			schedules.find.mockResolvedValue({
				agentId: 'agent-1',
				cadence: 'weekly',
				spendCapUsd: 5,
				runAsUserId: 'user-1',
				lastRunAt: null,
				lastOutcome: null,
				lastError: null,
				lastComparisonId: null,
			} as QualityCheckScheduleRow);
			registrar.nextRunAt.mockResolvedValue(next);

			expect(await service().get('project-1', 'agent-1')).toEqual({
				agentId: 'agent-1',
				cadence: 'weekly',
				spendCapUsd: 5,
				runAsUserId: 'user-1',
				nextRunAt: next.toISOString(),
				lastRunAt: null,
				lastOutcome: null,
				lastError: null,
				lastComparisonId: null,
			});
		});

		it('returns null when the agent has no schedule', async () => {
			expect(await service().get('project-1', 'agent-1')).toBeNull();
		});
	});

	describe('remove', () => {
		it('removes the schedule and its job', async () => {
			await service().remove('project-1', 'agent-1');

			expect(schedules.remove).toHaveBeenCalledWith('agent-1');
			expect(registrar.reconcile).toHaveBeenCalledWith('agent-1');
		});
	});
});
