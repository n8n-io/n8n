import type { Logger } from '@n8n/backend-common';
import type { User, UserRepository } from '@n8n/db';
import { BadRequestError, ConflictError } from '@n8n/errors';
import { createDispatchReporter, type ClaimedTask } from '@n8n/scheduler';
import { mock } from 'vitest-mock-extended';

import type { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { userHasScopes } from '@/permissions.ee/check-access';

import type {
	ComparisonPlan,
	ModelComparisonPlanner,
} from '../../model-comparison/comparison-planner.service';
import type { ModelComparisonRunner } from '../../model-comparison/model-comparison-runner.service';
import type { ModelComparisonFlagGate } from '../../model-comparison-flag-gate';
import type {
	ComparisonRow,
	ModelComparisonRepository,
} from '../../repositories/model-comparison.repository';
import type {
	QualityCheckScheduleRepository,
	QualityCheckScheduleRow,
} from '../../repositories/quality-check-schedule.repository';
import type { QualityCheckJobRegistrar } from '../quality-check-job-registrar';
import { QualityCheckTaskHandler } from '../quality-check-task-handler';

vi.mock('@/permissions.ee/check-access', () => ({ userHasScopes: vi.fn() }));

const NOW = { model: 'openai/gpt-4o-mini', credential: 'c1' };
const A = { model: 'openai/gpt-4o', credential: 'c1' };
const B = { model: 'anthropic/claude-sonnet-4', credential: 'c2' };
const C = { model: 'google/gemini-2.5-pro', credential: 'c3' };

/** A completed manual comparison of one model against the model of now. */
const tried = (model: typeof A, createdAt: string, repeats = 1) =>
	({
		status: 'completed',
		trigger: 'manual',
		baseline: NOW,
		models: [model],
		repeats,
		createdAt: new Date(createdAt),
	}) as ComparisonRow;

describe('QualityCheckTaskHandler', () => {
	const logger = mock<Logger>();
	const schedules = mock<QualityCheckScheduleRepository>();
	const agents = mock<AgentRepository>();
	const users = mock<UserRepository>();
	const flagGate = mock<ModelComparisonFlagGate>();
	const planner = mock<ModelComparisonPlanner>();
	const runner = mock<ModelComparisonRunner>();
	const registrar = mock<QualityCheckJobRegistrar>();
	const comparisons = mock<ModelComparisonRepository>();
	const report = createDispatchReporter(() => {});
	const DISPATCHED = report.dispatched();
	const NOT_DISPATCHED = report.notDispatched();
	const user = mock<User>({ id: 'user-1', disabled: false });

	const handler = () =>
		new QualityCheckTaskHandler(
			logger,
			schedules,
			agents,
			users,
			flagGate,
			planner,
			runner,
			registrar,
			comparisons,
		);

	const task = { id: 1, jobId: 2, payload: { agentId: 'agent-1' } } as unknown as ClaimedTask;

	const schedule = (overrides: Partial<QualityCheckScheduleRow> = {}) =>
		({
			agentId: 'agent-1',
			projectId: 'project-1',
			cadence: 'weekly',
			spendCapUsd: 5,
			runAsUserId: 'user-1',
			...overrides,
		}) as QualityCheckScheduleRow;

	const outcome = () => schedules.recordOutcome.mock.calls.at(-1)?.[1];

	const PLAN = { estimatedCostUsd: 1 } as ComparisonPlan;

	beforeEach(() => {
		vi.clearAllMocks();
		logger.scoped.mockReturnValue(logger);
		schedules.find.mockResolvedValue(schedule());
		agents.findActiveVersionId.mockResolvedValue('version-1');
		users.findOne.mockResolvedValue(user);
		vi.mocked(userHasScopes).mockResolvedValue(true);
		flagGate.isEnabled.mockResolvedValue(true);
		planner.baselineOf.mockResolvedValue(NOW);
		planner.countCases.mockResolvedValue(2);
		planner.usableCandidates.mockImplementation(async (_user, _project, _agent, models) => models);
		planner.plan.mockResolvedValue(PLAN);
		// A was tried last, so it comes first.
		comparisons.listByAgent.mockResolvedValue([
			tried(B, '2026-12-01T10:00:00Z'),
			tried(A, '2026-12-02T10:00:00Z'),
		]);
		runner.start.mockResolvedValue({ id: 'cmp-9' });
	});

	it('starts a scheduled comparison with the cap of the schedule', async () => {
		const decision = await handler().execute(task, report);

		expect(runner.start).toHaveBeenCalledWith(
			user,
			'project-1',
			'agent-1',
			{ models: [A, B], repeats: 1 },
			// The plan of the cap check goes along, so the start does not plan again.
			{ trigger: 'schedule', spendCapUsd: 5, plan: PLAN },
		);
		expect(planner.plan).toHaveBeenCalledTimes(1);
		expect(decision).toBe(DISPATCHED);
		expect(outcome()).toMatchObject({
			lastOutcome: 'started',
			lastError: null,
			lastComparisonId: 'cmp-9',
			lastRunAt: expect.any(Date),
		});
	});

	it('removes a job whose schedule is gone, and records nothing', async () => {
		schedules.find.mockResolvedValue(null);
		registrar.reconcile.mockResolvedValue();

		const decision = await handler().execute(task, report);

		expect(decision).toBe(NOT_DISPATCHED);
		expect(registrar.reconcile).toHaveBeenCalledWith('agent-1');
		expect(schedules.recordOutcome).not.toHaveBeenCalled();
	});

	it('does not wait for the removal of a job whose schedule is gone', async () => {
		schedules.find.mockResolvedValue(null);
		registrar.reconcile.mockReturnValue(new Promise(() => {}));

		expect(await handler().execute(task, report)).toBe(NOT_DISPATCHED);
	});

	it('only logs a failed removal of a job whose schedule is gone', async () => {
		schedules.find.mockResolvedValue(null);
		registrar.reconcile.mockRejectedValue(new Error('db down'));

		expect(await handler().execute(task, report)).toBe(NOT_DISPATCHED);
		await vi.waitFor(() => expect(logger.warn).toHaveBeenCalled());
	});

	it('skips a check of an unpublished agent', async () => {
		agents.findActiveVersionId.mockResolvedValue(null);

		expect(await handler().execute(task, report)).toBe(NOT_DISPATCHED);
		expect(outcome()?.lastOutcome).toBe('skipped-unpublished');
		expect(runner.start).not.toHaveBeenCalled();
	});

	it.each([
		[
			'the schedule has no user',
			() => schedules.find.mockResolvedValue(schedule({ runAsUserId: null })),
		],
		['the user is gone', () => users.findOne.mockResolvedValue(null)],
		[
			'the user lost access to the project',
			() => vi.mocked(userHasScopes).mockResolvedValue(false),
		],
	])('skips a check when %s', async (_name, arrange) => {
		arrange();

		expect(await handler().execute(task, report)).toBe(NOT_DISPATCHED);
		expect(outcome()?.lastOutcome).toBe('skipped-no-user');
		expect(runner.start).not.toHaveBeenCalled();
	});

	it('checks that the user can run the agent in its project', async () => {
		await handler().execute(task, report);

		expect(userHasScopes).toHaveBeenCalledWith(user, ['agent:execute'], false, {
			projectId: 'project-1',
		});
	});

	it('skips a check when the flag is off for the user', async () => {
		flagGate.isEnabled.mockResolvedValue(false);

		await handler().execute(task, report);

		expect(outcome()?.lastOutcome).toBe('skipped-flag');
		expect(runner.start).not.toHaveBeenCalled();
	});

	it('checks a model that was tried after the save, with no new save', async () => {
		comparisons.listByAgent.mockResolvedValue([
			tried(B, '2026-12-01T10:00:00Z'),
			tried(A, '2026-12-02T10:00:00Z'),
			tried(C, '2026-12-03T10:00:00Z'),
		]);

		await handler().execute(task, report);

		expect(runner.start).toHaveBeenCalledWith(
			user,
			'project-1',
			'agent-1',
			{ models: [C, A, B], repeats: 1 },
			expect.anything(),
		);
	});

	it('skips a check when no model was tried on the model of the agent now', async () => {
		planner.baselineOf.mockResolvedValue(C);

		await handler().execute(task, report);

		expect(outcome()?.lastOutcome).toBe('skipped-no-models');
		expect(runner.start).not.toHaveBeenCalled();
	});

	it('drops a tried model whose credential the user can no longer use', async () => {
		planner.usableCandidates.mockResolvedValue([A]);

		await handler().execute(task, report);

		expect(runner.start).toHaveBeenCalledWith(
			user,
			'project-1',
			'agent-1',
			{ models: [A], repeats: 1 },
			expect.anything(),
		);
	});

	it('skips a check when no tried model is left', async () => {
		planner.usableCandidates.mockResolvedValue([]);

		await handler().execute(task, report);

		expect(outcome()?.lastOutcome).toBe('skipped-no-models');
		expect(runner.start).not.toHaveBeenCalled();
	});

	it.each([
		['above the cap', 6],
		['unknown', null],
	])('skips a check whose estimate is %s', async (_name, estimatedCostUsd) => {
		planner.plan.mockResolvedValue({ estimatedCostUsd } as ComparisonPlan);

		await handler().execute(task, report);

		expect(outcome()?.lastOutcome).toBe('skipped-over-cap');
		expect(runner.start).not.toHaveBeenCalled();
	});

	it('skips a check when a comparison of the agent already runs', async () => {
		runner.start.mockRejectedValue(
			new ConflictError('This agent already has a model comparison running.'),
		);

		expect(await handler().execute(task, report)).toBe(NOT_DISPATCHED);
		expect(outcome()).toMatchObject({
			lastOutcome: 'skipped-busy',
			lastError: 'This agent already has a model comparison running.',
		});
	});

	it('skips a check that the planner refuses', async () => {
		planner.plan.mockRejectedValue(new BadRequestError('Model comparisons need the MCP guard.'));

		await handler().execute(task, report);

		expect(outcome()).toMatchObject({
			lastOutcome: 'skipped-unavailable',
			lastError: 'Model comparisons need the MCP guard.',
		});
	});

	it('fits the check to the cases that the run-as user can read', async () => {
		await handler().execute(task, report);

		expect(planner.countCases).toHaveBeenCalledWith(user, 'project-1', 'agent-1');
	});

	it('fits the check to the run limit with fewer repeats', async () => {
		comparisons.listByAgent.mockResolvedValue([
			tried(B, '2026-12-01T10:00:00Z', 3),
			tried(A, '2026-12-02T10:00:00Z'),
		]);
		// (1 + 2) x 3 x 30 = 270 runs. With 2 repeats it is 180.
		planner.countCases.mockResolvedValue(30);

		await handler().execute(task, report);

		expect(runner.start).toHaveBeenCalledWith(
			user,
			'project-1',
			'agent-1',
			{ models: [A, B], repeats: 2 },
			expect.anything(),
		);
	});

	it('skips a check that cannot fit the run limit, with the reason', async () => {
		planner.countCases.mockResolvedValue(150);

		await handler().execute(task, report);

		expect(outcome()?.lastOutcome).toBe('skipped-unavailable');
		expect(outcome()?.lastError).toContain('gold cases');
		expect(runner.start).not.toHaveBeenCalled();
	});

	it('skips a check when the user who saved it is disabled', async () => {
		users.findOne.mockResolvedValue(mock<User>({ id: 'user-1', disabled: true }));

		await handler().execute(task, report);

		expect(outcome()?.lastOutcome).toBe('skipped-no-user');
		expect(runner.start).not.toHaveBeenCalled();
	});

	it('reports a started check as dispatched when its outcome cannot be written', async () => {
		schedules.recordOutcome.mockRejectedValue(new Error('db busy'));

		// A throw would make the scheduler retry, and the retry could start a second check.
		expect(await handler().execute(task, report)).toBe(DISPATCHED);
		expect(runner.start).toHaveBeenCalledTimes(1);
	});

	it('throws an unexpected error, so the scheduler retries', async () => {
		runner.start.mockRejectedValue(new Error('db down'));

		await expect(handler().execute(task, report)).rejects.toThrow('db down');
	});
});
