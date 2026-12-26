import type { ExecutionLimitPeriodUnit } from '@n8n/api-types';
import type { LicenseState } from '@n8n/backend-common';
import { mockLogger } from '@n8n/backend-test-utils';
import type { EventService } from '@n8n/backend-services';
import { mock } from 'vitest-mock-extended';

import type { ExecutionLimitUsageRepository } from '../execution-limit-usage.repository';
import { ExecutionUsageCache, USAGE_REFRESH_INTERVAL_MS } from '../execution-usage-cache';
import { LoadedLimits, type ExecutionLimitsSnapshot } from '../execution-limits-snapshot';
import type { CachedUsageScope, UsageTotals } from '../execution-usage';

const NOW = new Date('2026-11-20T10:00:00.000Z');
const TODAY = '2026-11-20';
const FIRST_DAY = '2026-11-01';
const YESTERDAY = '2026-11-19';

type Units = {
	instance: ExecutionLimitPeriodUnit | null;
	projects: Array<[string, ExecutionLimitPeriodUnit]>;
	personal?: { periodUnit: ExecutionLimitPeriodUnit; maxExecutions: number | null } | null;
};

// Each call makes a new object, like a snapshot load.
const loadedLimits = ({ instance, projects, personal = null }: Units) =>
	new LoadedLimits(
		{ periodUnit: instance ?? 'month', maxExecutions: instance === null ? null : 1000 },
		new Map(
			projects.map(([projectId, periodUnit]) => [
				projectId,
				{ periodUnit, maxExecutions: 10, policy: { id: `policy-${projectId}`, name: null } },
			]),
		),
		personal && { ...personal, policy: { id: 'personal-policy', name: 'Personal cap' } },
	);

const UNITS: Units = {
	instance: 'month',
	projects: [
		['p1', 'month'],
		['p2', 'month'],
	],
};
const LIMITS = loadedLimits(UNITS);
const NO_LIMITS = loadedLimits({ instance: null, projects: [] });

const totals = (startedCount: number, blockedCount = 0, lastCountedAt: Date | null = null) =>
	({ startedCount, blockedCount, lastCountedAt }) satisfies UsageTotals;

const INSTANCE: CachedUsageScope = { type: 'instance' };
const teamProject = (projectId: string): CachedUsageScope => ({
	type: 'project',
	projectId,
	projectType: 'team',
});
const PROJECT: CachedUsageScope = teamProject('p1');

describe('ExecutionUsageCache', () => {
	const snapshot = mock<ExecutionLimitsSnapshot>();
	const repository = mock<ExecutionLimitUsageRepository>();
	const eventService = mock<EventService>();
	const licenseState = mock<LicenseState>();
	let logger: ReturnType<typeof mockLogger>;
	let cache: ExecutionUsageCache;

	const todayCalls = () =>
		repository.sumInstanceUsage.mock.calls.filter(([first, last]) => first === last);

	beforeEach(() => {
		vi.resetAllMocks();
		logger = mockLogger();
		vi.useFakeTimers();
		vi.setSystemTime(NOW);

		licenseState.isExecutionLimitsLicensed.mockReturnValue(true);
		snapshot.readLoaded.mockReturnValue(LIMITS);
		// Closed days end yesterday. Today is a range of one day that ends today.
		repository.sumInstanceUsage.mockImplementation(async (_first, last) =>
			last === TODAY ? totals(3, 1, new Date('2026-11-20T09:00:00.000Z')) : totals(100, 10),
		);
		repository.sumUsageOfLimitedProjects.mockImplementation(
			async (_first, last) =>
				new Map([
					[
						'p1',
						last === TODAY ? totals(2, 0, new Date('2026-11-20T09:30:00.000Z')) : totals(20, 5),
					],
				]),
		);

		repository.sumUsageOfPersonalProjects.mockResolvedValue(new Map());

		cache = new ExecutionUsageCache(snapshot, repository, eventService, licenseState, logger);
	});

	afterEach(() => {
		cache.stop();
		vi.useRealTimers();
	});

	it('knows nothing before a load', () => {
		expect(cache.read(INSTANCE, NOW)).toBeNull();
		expect(cache.read(PROJECT, NOW)).toBeNull();
	});

	describe('after a refresh', () => {
		it('adds the closed days and today for the instance', async () => {
			await cache.refresh();

			const usage = cache.read(INSTANCE, NOW);

			expect(usage?.executions).toBe(92);
			expect(usage?.lastCountedAt).toEqual(new Date('2026-11-20T09:00:00.000Z'));
			expect(usage?.period.firstDay).toBe(FIRST_DAY);
		});

		it('adds the closed days and today for a limited project', async () => {
			await cache.refresh();

			expect(cache.read(PROJECT, NOW)?.executions).toBe(17);
		});

		it('reads the closed range and today from the repository', async () => {
			await cache.refresh();

			expect(repository.sumInstanceUsage).toHaveBeenCalledWith(FIRST_DAY, YESTERDAY, {});
			expect(repository.sumInstanceUsage).toHaveBeenCalledWith(TODAY, TODAY, {});
			expect(repository.sumUsageOfLimitedProjects).toHaveBeenCalledWith(
				FIRST_DAY,
				YESTERDAY,
				{},
				'month',
			);
			// Today needs no unit filter: it is in the current period of every unit.
			expect(repository.sumUsageOfLimitedProjects).toHaveBeenCalledWith(
				TODAY,
				TODAY,
				{},
				undefined,
			);
		});

		it('reads no closed days on the first day of a period', async () => {
			vi.setSystemTime(new Date('2026-11-01T10:00:00.000Z'));

			await cache.refresh();

			expect(repository.sumInstanceUsage).toHaveBeenCalledExactlyOnceWith(
				'2026-11-01',
				'2026-11-01',
				{},
			);
			expect(cache.read(INSTANCE, new Date('2026-11-01T10:00:00.000Z'))).not.toBeNull();
		});

		it('emits a refreshed event with the duration', async () => {
			await cache.refresh();

			expect(eventService.emit).toHaveBeenCalledExactlyOnceWith('execution-limit-usage-refreshed', {
				durationMs: expect.any(Number),
				queried: true,
			});
		});
	});

	describe('closed days', () => {
		beforeEach(async () => {
			await cache.refresh();
			vi.clearAllMocks();
		});

		it('reads only today again on a steady refresh', async () => {
			await cache.refresh();

			expect(repository.sumInstanceUsage).toHaveBeenCalledExactlyOnceWith(TODAY, TODAY, {});
			expect(repository.sumUsageOfLimitedProjects).toHaveBeenCalledExactlyOnceWith(
				TODAY,
				TODAY,
				{},
				undefined,
			);
		});

		it('reads them again when the UTC day changes', async () => {
			vi.setSystemTime(new Date('2026-11-21T00:00:01.000Z'));

			await cache.refresh();

			expect(repository.sumInstanceUsage).toHaveBeenCalledWith(FIRST_DAY, TODAY, {});
			expect(repository.sumInstanceUsage).toHaveBeenCalledWith('2026-11-21', '2026-11-21', {});
		});

		it('reads them again when the limits were loaded again', async () => {
			snapshot.readLoaded.mockReturnValue(loadedLimits(UNITS));

			await cache.refresh();

			expect(repository.sumInstanceUsage).toHaveBeenCalledWith(FIRST_DAY, YESTERDAY, {});
		});
	});

	describe('scopes without a limit', () => {
		it.each([
			['no limit at all', NO_LIMITS],
			['limits not loaded', null],
		])('reads nothing and emits an unqueried refresh with %s', async (_name, limits) => {
			snapshot.readLoaded.mockReturnValue(limits);

			await cache.refresh();

			expect(repository.sumInstanceUsage).not.toHaveBeenCalled();
			expect(repository.sumUsageOfLimitedProjects).not.toHaveBeenCalled();
			expect(cache.read(INSTANCE, NOW)).toBeNull();
			expect(eventService.emit).toHaveBeenCalledExactlyOnceWith('execution-limit-usage-refreshed', {
				durationMs: expect.any(Number),
				queried: false,
			});
		});

		it('drops the loaded usage when the last limit is removed', async () => {
			await cache.refresh();
			snapshot.readLoaded.mockReturnValue(NO_LIMITS);

			await cache.refresh();

			expect(cache.read(INSTANCE, NOW)).toBeNull();
		});

		it('does not read project usage with only an instance limit', async () => {
			snapshot.readLoaded.mockReturnValue(loadedLimits({ ...UNITS, projects: [] }));

			await cache.refresh();

			expect(repository.sumUsageOfLimitedProjects).not.toHaveBeenCalled();
			expect(cache.read(INSTANCE, NOW)?.executions).toBe(92);
		});

		it('does not read instance usage with only project limits', async () => {
			snapshot.readLoaded.mockReturnValue(loadedLimits({ ...UNITS, instance: null }));

			await cache.refresh();

			expect(repository.sumInstanceUsage).not.toHaveBeenCalled();
			expect(cache.read(INSTANCE, NOW)).toBeNull();
			expect(cache.read(PROJECT, NOW)?.executions).toBe(17);
		});
	});

	describe('a failed refresh', () => {
		it('keeps the previous value and tells the event service', async () => {
			await cache.refresh();
			vi.clearAllMocks();
			repository.sumInstanceUsage.mockRejectedValueOnce(new Error('database is down'));

			await expect(cache.refresh()).resolves.toBeUndefined();

			expect(cache.read(INSTANCE, NOW)?.executions).toBe(92);
			expect(eventService.emit).toHaveBeenCalledExactlyOnceWith(
				'execution-limit-usage-refresh-failed',
				{},
			);
		});

		it('takes the next good refresh', async () => {
			await cache.refresh();
			repository.sumInstanceUsage.mockRejectedValueOnce(new Error('database is down'));
			await cache.refresh();
			vi.clearAllMocks();
			repository.sumInstanceUsage.mockImplementation(async (_first, last) =>
				last === TODAY ? totals(50) : totals(100, 10),
			);

			await cache.refresh();

			expect(cache.read(INSTANCE, NOW)?.executions).toBe(140);
			expect(eventService.emit).toHaveBeenCalledExactlyOnceWith('execution-limit-usage-refreshed', {
				durationMs: expect.any(Number),
				queried: true,
			});
		});

		it('logs an error for the first failure and then for the 13th', async () => {
			const scoped = logger.scoped('policy');
			repository.sumInstanceUsage.mockRejectedValue(new Error('database is down'));
			repository.sumUsageOfLimitedProjects.mockRejectedValue(new Error('database is down'));

			for (let i = 0; i < 13; i++) await cache.refresh();

			expect(scoped.error).toHaveBeenCalledTimes(2);
		});
	});

	describe('when the loaded usage is stale', () => {
		it('returns null after the period resets without a refresh', async () => {
			await cache.refresh();

			const resetsAt = cache.read(INSTANCE, NOW)!.period.resetsAt;

			expect(cache.read(INSTANCE, new Date(resetsAt.getTime() - 1))).not.toBeNull();
			expect(cache.read(INSTANCE, resetsAt)).toBeNull();
		});

		it('returns null for a scope whose limit uses another period unit than the load', async () => {
			await cache.refresh();
			snapshot.readLoaded.mockReturnValue(
				loadedLimits({
					instance: 'week',
					projects: [
						['p1', 'day'],
						['p2', 'month'],
					],
				}),
			);

			expect(cache.read(INSTANCE, NOW)).toBeNull();
			expect(cache.read(PROJECT, NOW)).toBeNull();
			expect(cache.read(teamProject('p2'), NOW)).not.toBeNull();
		});
	});

	describe('project scope', () => {
		beforeEach(async () => {
			await cache.refresh();
		});

		it('returns null for a project without a limit', () => {
			expect(cache.read(teamProject('unlimited'), NOW)).toBeNull();
		});

		it('returns zero usage for a limited project without rows', () => {
			const usage = cache.read(teamProject('p2'), NOW);

			expect(usage?.executions).toBe(0);
			expect(usage?.lastCountedAt).toBeNull();
		});

		it('returns null for a project that got its limit after the load', () => {
			snapshot.readLoaded.mockReturnValue(
				loadedLimits({ ...UNITS, projects: [...UNITS.projects, ['p3', 'month']] }),
			);

			expect(cache.read(teamProject('p3'), NOW)).toBeNull();
		});

		it('still returns the usage of a limited project after the limits were loaded again', () => {
			snapshot.readLoaded.mockReturnValue(loadedLimits(UNITS));

			expect(cache.read(PROJECT, NOW)?.executions).toBe(17);
		});
	});

	describe('personal projects policy', () => {
		const PERSONAL = { periodUnit: 'week', maxExecutions: 5 } as const;
		const WEEK_START = '2026-11-16';
		const personalProject = (projectId: string): CachedUsageScope => ({
			type: 'project',
			projectId,
			projectType: 'personal',
		});

		beforeEach(() => {
			snapshot.readLoaded.mockReturnValue(
				loadedLimits({ instance: null, projects: [['both', 'month']], personal: PERSONAL }),
			);
			repository.sumUsageOfLimitedProjects.mockImplementation(
				async (_first, last) => new Map([['both', last === TODAY ? totals(2) : totals(100)]]),
			);
			repository.sumUsageOfPersonalProjects.mockImplementation(
				async (_first, last) =>
					new Map([
						['both', last === TODAY ? totals(2) : totals(10)],
						['mine', last === TODAY ? totals(1) : totals(20)],
					]),
			);
		});

		it('reads the usage of personal projects for the closed days of its unit and for today', async () => {
			await cache.refresh();

			expect(repository.sumUsageOfPersonalProjects).toHaveBeenCalledWith(WEEK_START, YESTERDAY, {});
			expect(repository.sumUsageOfPersonalProjects).toHaveBeenCalledWith(TODAY, TODAY, {});
		});

		it.each([
			['a personal policy with no maximum', { periodUnit: 'week', maxExecutions: null } as const],
			['no personal policy', null],
		])('does not read the usage of personal projects with %s', async (_name, personal) => {
			snapshot.readLoaded.mockReturnValue(
				loadedLimits({ instance: null, projects: [['both', 'month']], personal }),
			);

			await cache.refresh();

			expect(repository.sumUsageOfPersonalProjects).not.toHaveBeenCalled();
			expect(repository.sumUsageOfLimitedProjects).toHaveBeenCalled();
		});

		it('gives the usage of a personal project and of a team project from the same refresh', async () => {
			await cache.refresh();

			expect(cache.read(personalProject('mine'), NOW)?.executions).toBe(21);
			expect(cache.read(teamProject('both'), NOW)?.executions).toBe(102);
		});

		it('reads each period unit once when the personal policy and the team projects differ', async () => {
			await cache.refresh();

			expect(repository.sumUsageOfPersonalProjects).toHaveBeenCalledTimes(2);
			expect(repository.sumUsageOfLimitedProjects).toHaveBeenCalledTimes(2);
			expect(repository.sumUsageOfLimitedProjects).toHaveBeenCalledWith(
				FIRST_DAY,
				YESTERDAY,
				{},
				'month',
			);
			expect(repository.sumUsageOfPersonalProjects).toHaveBeenCalledWith(WEEK_START, YESTERDAY, {});
		});

		it('reads a personal project with the unit and the period of the personal policy', async () => {
			await cache.refresh();

			expect(cache.read(personalProject('both'), NOW)).toMatchObject({
				executions: 12,
				period: { unit: 'week', firstDay: WEEK_START },
			});
		});

		it('reads the same project id as a team project when the scope has no project type', async () => {
			await cache.refresh();

			expect(
				cache.read({ type: 'project', projectId: 'both', projectType: null }, NOW),
			).toMatchObject({
				executions: 102,
				period: { unit: 'month' },
			});
			expect(cache.read({ type: 'project', projectId: 'mine', projectType: null }, NOW)).toBeNull();
		});

		it('returns null for a personal project after its policy changes the unit, until the next refresh', async () => {
			await cache.refresh();
			snapshot.readLoaded.mockReturnValue(
				loadedLimits({
					instance: null,
					projects: [['both', 'month']],
					personal: { periodUnit: 'month', maxExecutions: 5 },
				}),
			);

			expect(cache.read(personalProject('mine'), NOW)).toBeNull();

			await cache.refresh();

			expect(cache.read(personalProject('mine'), NOW)).toMatchObject({
				period: { unit: 'month' },
			});
		});

		it('returns zero usage for a personal project without rows', async () => {
			await cache.refresh();

			expect(cache.read(personalProject('new'), NOW)).toMatchObject({ executions: 0 });
		});
	});

	describe('a period for each scope', () => {
		const MIXED = loadedLimits({
			instance: 'week',
			projects: [
				['p1', 'day'],
				['p2', 'week'],
				['p3', 'month'],
			],
		});

		beforeEach(() => {
			snapshot.readLoaded.mockReturnValue(MIXED);
			repository.sumInstanceUsage.mockImplementation(async (first, last) =>
				last === TODAY ? totals(3) : first === '2026-11-16' ? totals(40) : totals(100),
			);
			repository.sumUsageOfLimitedProjects.mockImplementation(async (_first, last, _ctx, unit) => {
				if (last === TODAY) {
					return new Map([
						['p1', totals(2)],
						['p2', totals(4)],
						['p3', totals(6)],
					]);
				}
				if (unit === 'week') {
					return new Map([
						['p2', totals(10)],
						['p3', totals(999)],
					]);
				}
				if (unit === 'month') {
					return new Map([
						['p2', totals(888)],
						['p3', totals(30)],
					]);
				}
				return new Map();
			});
		});

		it('reads the closed days of each period unit that a limit uses', async () => {
			await cache.refresh();

			// The week of 2026-11-20 starts on Monday 2026-11-16. A day has no closed days.
			expect(repository.sumInstanceUsage).toHaveBeenCalledWith('2026-11-16', YESTERDAY, {});
			expect(repository.sumUsageOfLimitedProjects).toHaveBeenCalledWith(
				'2026-11-16',
				YESTERDAY,
				{},
				'week',
			);
			expect(repository.sumUsageOfLimitedProjects).toHaveBeenCalledWith(
				FIRST_DAY,
				YESTERDAY,
				{},
				'month',
			);
			expect(repository.sumUsageOfLimitedProjects).not.toHaveBeenCalledWith(
				TODAY,
				YESTERDAY,
				{},
				'day',
			);
		});

		it('gives each scope the usage and the period of its own unit', async () => {
			await cache.refresh();

			expect(cache.read(PROJECT, NOW)).toMatchObject({
				executions: 2,
				period: { unit: 'day' },
			});
			expect(cache.read(teamProject('p2'), NOW)).toMatchObject({
				executions: 14,
				period: { unit: 'week' },
			});
			expect(cache.read(teamProject('p3'), NOW)).toMatchObject({
				executions: 36,
				period: { unit: 'month' },
			});
			expect(cache.read(INSTANCE, NOW)).toMatchObject({
				executions: 43,
				period: { unit: 'week' },
			});
		});

		it('returns null for a daily scope at the end of the day, and keeps the weekly and monthly scopes', async () => {
			await cache.refresh();
			const tomorrow = new Date('2026-11-21T00:00:00.000Z');

			expect(cache.read(PROJECT, tomorrow)).toBeNull();
			expect(cache.read(teamProject('p2'), tomorrow)).not.toBeNull();
			expect(cache.read(teamProject('p3'), tomorrow)).not.toBeNull();
		});
	});

	describe('timers', () => {
		it('refreshes on start and on every interval until the stop', async () => {
			await cache.start();
			expect(todayCalls()).toHaveLength(1);

			await vi.advanceTimersByTimeAsync(USAGE_REFRESH_INTERVAL_MS);
			expect(todayCalls()).toHaveLength(2);

			await vi.advanceTimersByTimeAsync(USAGE_REFRESH_INTERVAL_MS);
			expect(todayCalls()).toHaveLength(3);

			cache.stop();
			await vi.advanceTimersByTimeAsync(USAGE_REFRESH_INTERVAL_MS * 2);
			expect(todayCalls()).toHaveLength(3);
		});

		it('skips querying and drops loaded usage when unlicensed even if limit rows remain', async () => {
			await cache.refresh();
			expect(cache.read(INSTANCE, NOW)?.executions).toBe(92);
			vi.clearAllMocks();

			licenseState.isExecutionLimitsLicensed.mockReturnValue(false);
			await cache.refresh();

			expect(repository.sumInstanceUsage).not.toHaveBeenCalled();
			expect(repository.sumUsageOfLimitedProjects).not.toHaveBeenCalled();
			expect(cache.read(INSTANCE, NOW)).toBeNull();
			expect(eventService.emit).toHaveBeenCalledExactlyOnceWith('execution-limit-usage-refreshed', {
				durationMs: expect.any(Number),
				queried: false,
			});
		});

		it('loads usage on the next tick once the license turns on after an unlicensed start', async () => {
			licenseState.isExecutionLimitsLicensed.mockReturnValue(false);

			await cache.start();
			expect(repository.sumInstanceUsage).not.toHaveBeenCalled();
			expect(cache.read(INSTANCE, NOW)).toBeNull();

			licenseState.isExecutionLimitsLicensed.mockReturnValue(true);
			await vi.advanceTimersByTimeAsync(USAGE_REFRESH_INTERVAL_MS);

			expect(cache.read(INSTANCE, NOW)?.executions).toBe(92);
		});
	});
});
