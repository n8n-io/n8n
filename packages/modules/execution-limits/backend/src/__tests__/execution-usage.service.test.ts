import { mock } from 'vitest-mock-extended';

import type { ExecutionLimitUsageRepository } from '../execution-limit-usage.repository';
import type { ExecutionUsageCache } from '../execution-usage-cache';
import { ExecutionUsageService } from '../execution-usage.service';
import type { ExecutionUsage, UsageTotals } from '../execution-usage';

const TOTALS: UsageTotals = {
	startedCount: 7,
	blockedCount: 2,
	lastCountedAt: new Date('2026-11-19T10:00:00.000Z'),
};

describe('ExecutionUsageService', () => {
	const cache = mock<ExecutionUsageCache>();
	const repository = mock<ExecutionLimitUsageRepository>();
	let service: ExecutionUsageService;

	beforeEach(() => {
		vi.resetAllMocks();
		repository.sumUsageOfProjects.mockResolvedValue(new Map([['p1', TOTALS]]));
		repository.sumInstanceUsage.mockResolvedValue(TOTALS);
		service = new ExecutionUsageService(cache, repository);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	describe('getUsage', () => {
		it('reads only the project table for a project scope', async () => {
			const at = new Date('2026-11-18T12:00:00.000Z');

			const usage = await service.getUsage({
				scope: { type: 'project', projectId: 'p1' },
				period: 'week',
				at,
			});

			expect(repository.sumUsageOfProjects).toHaveBeenCalledExactlyOnceWith(
				['p1'],
				'2026-11-16',
				'2026-11-22',
				{},
			);
			expect(repository.sumInstanceUsage).not.toHaveBeenCalled();
			expect(usage.executions).toBe(5);
			expect(usage.lastCountedAt).toEqual(TOTALS.lastCountedAt);
		});

		it('gives 0 executions and no counted time for a project with no usage row in the period', async () => {
			repository.sumUsageOfProjects.mockResolvedValue(new Map());

			const usage = await service.getUsage({
				scope: { type: 'project', projectId: 'p1' },
				period: 'week',
				at: new Date('2026-11-18T12:00:00.000Z'),
			});

			expect(usage.executions).toBe(0);
			expect(usage.lastCountedAt).toBeNull();
		});

		it('reads only the instance table for an instance scope', async () => {
			const at = new Date('2026-11-18T12:00:00.000Z');

			const usage = await service.getUsage({ scope: { type: 'instance' }, period: 'month', at });

			expect(repository.sumInstanceUsage).toHaveBeenCalledExactlyOnceWith(
				'2026-11-01',
				'2026-11-30',
				{},
			);
			expect(repository.sumUsageOfProjects).not.toHaveBeenCalled();
			expect(usage.period.unit).toBe('month');
		});

		it('uses the current time when no time is given', async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-12-31T23:00:00.000Z'));

			await service.getUsage({ scope: { type: 'instance' }, period: 'day' });

			expect(repository.sumInstanceUsage).toHaveBeenCalledWith('2026-12-31', '2026-12-31', {});
		});
	});

	describe('getUsageOfProjects', () => {
		it('sums each period unit once and returns the usage of each project in the given order', async () => {
			const at = new Date('2026-11-18T12:00:00.000Z');
			repository.sumUsageOfProjects.mockImplementation(async (projectIds) => {
				return new Map(projectIds.map((projectId) => [projectId, TOTALS]));
			});

			const usage = await service.getUsageOfProjects(
				[
					{ projectId: 'weekly-1', period: 'week' },
					{ projectId: 'monthly', period: 'month' },
					{ projectId: 'weekly-2', period: 'week' },
				],
				at,
			);

			expect(repository.sumUsageOfProjects).toHaveBeenCalledTimes(2);
			expect(repository.sumUsageOfProjects).toHaveBeenCalledWith(
				['weekly-1', 'weekly-2'],
				'2026-11-16',
				'2026-11-22',
				{},
			);
			expect(repository.sumUsageOfProjects).toHaveBeenCalledWith(
				['monthly'],
				'2026-11-01',
				'2026-11-30',
				{},
			);
			expect(usage.map(({ scope, period }) => [scope, period.unit])).toEqual([
				[{ type: 'project', projectId: 'weekly-1' }, 'week'],
				[{ type: 'project', projectId: 'monthly' }, 'month'],
				[{ type: 'project', projectId: 'weekly-2' }, 'week'],
			]);
			expect(usage.map(({ executions }) => executions)).toEqual([5, 5, 5]);
		});

		it('returns 0 executions for a project with no usage rows in its period', async () => {
			repository.sumUsageOfProjects.mockResolvedValue(new Map());

			const [usage] = await service.getUsageOfProjects(
				[{ projectId: 'p1', period: 'day' }],
				new Date('2026-11-18T12:00:00.000Z'),
			);

			expect(usage).toMatchObject({ executions: 0, lastCountedAt: null });
		});

		it('moves to the next period at 00:00 UTC on the first day of a month', async () => {
			repository.sumUsageOfProjects.mockResolvedValue(new Map());
			const projects = [{ projectId: 'p1', period: 'month' as const }];

			const [lastMoment] = await service.getUsageOfProjects(
				projects,
				new Date('2026-11-30T23:59:59.999Z'),
			);
			const [firstMoment] = await service.getUsageOfProjects(
				projects,
				new Date('2026-12-01T00:00:00.000Z'),
			);

			expect(lastMoment.period).toMatchObject({ firstDay: '2026-11-01', lastDay: '2026-11-30' });
			expect(firstMoment.period).toMatchObject({ firstDay: '2026-12-01', lastDay: '2026-12-31' });
		});

		it('reads nothing when there are no projects', async () => {
			expect(await service.getUsageOfProjects([])).toEqual([]);
			expect(repository.sumUsageOfProjects).not.toHaveBeenCalled();
		});

		it('uses the current time when no time is given', async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-12-31T23:00:00.000Z'));
			repository.sumUsageOfProjects.mockResolvedValue(new Map());

			await service.getUsageOfProjects([{ projectId: 'p1', period: 'day' }]);

			expect(repository.sumUsageOfProjects).toHaveBeenCalledWith(
				['p1'],
				'2026-12-31',
				'2026-12-31',
				{},
			);
		});
	});

	describe('getCachedUsage', () => {
		it('returns what the cache returns, read at the current time', () => {
			vi.useFakeTimers();
			const now = new Date('2026-11-20T10:00:00.000Z');
			vi.setSystemTime(now);
			const usage = mock<ExecutionUsage>();
			cache.read.mockReturnValue(usage);
			const scope = { type: 'instance' } as const;

			expect(service.getCachedUsage(scope)).toBe(usage);
			expect(cache.read).toHaveBeenCalledExactlyOnceWith(scope, now);
		});

		it('returns null when the cache does not know the usage', () => {
			cache.read.mockReturnValue(null);

			expect(
				service.getCachedUsage({ type: 'project', projectId: 'p1', projectType: 'team' }),
			).toBeNull();
		});
	});
});
