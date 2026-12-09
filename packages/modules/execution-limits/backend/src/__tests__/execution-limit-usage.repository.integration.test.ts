import { LicenseState } from '@n8n/backend-common';
import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { type ExecutionLedgerRow, type OperationContext, TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';

import { ExecutionLimitInstanceUsage } from '../execution-limit-instance-usage.entity';
import { ExecutionLimitPolicy } from '../execution-limit-policy.entity';
import { ExecutionLimitUsage } from '../execution-limit-usage.entity';
import { ExecutionLimitUsageFoldStep } from '../execution-limit-usage.fold-step';
import { ExecutionLimitUsageRepository } from '../execution-limit-usage.repository';
import { ExecutionLimitsService } from '../execution-limits.service';
import { ExecutionUsageCache } from '../execution-usage-cache';
import { ExecutionUsageService } from '../execution-usage.service';
import { ledgerRow } from './ledger-rows';
import { assignPolicyToProject, createPersonalProject, insertPolicy } from './policy-rows';

const ADMIN_USER_ID = '0b0f6f3e-6a53-4f0c-9d3b-2f2a8f1c5e21';

const FIRST_DAY = '2026-11-16';
const LAST_DAY = '2026-11-22';
const UPDATED_AT = new Date('2026-11-20T10:00:00.000Z');

describe('ExecutionLimitUsageRepository reads', () => {
	let usage: Repository<ExecutionLimitUsage>;
	let instanceUsage: Repository<ExecutionLimitInstanceUsage>;
	let repository: ExecutionLimitUsageRepository;
	let isLicensedSpy: ReturnType<typeof vi.spyOn>;

	const projectRow = (overrides: Partial<ExecutionLimitUsage> = {}) => ({
		projectId: 'project-1',
		day: '2026-11-19',
		entityType: 'workflow' as const,
		startedCount: 0,
		blockedCount: 0,
		updatedAt: UPDATED_AT,
		...overrides,
	});

	const instanceRow = (overrides: Partial<ExecutionLimitInstanceUsage> = {}) => ({
		day: '2026-11-19',
		entityType: 'workflow' as const,
		startedCount: 0,
		blockedCount: 0,
		updatedAt: UPDATED_AT,
		...overrides,
	});

	/** The totals of project-1, or `undefined` when it has no usage row in the range. */
	const sumProject1 = async (firstDay: string, lastDay: string, ctx: OperationContext = {}) =>
		(await repository.sumUsageOfProjects(['project-1'], firstDay, lastDay, ctx)).get('project-1');

	const addPolicy = async (projectId: string, maxExecutions = 100) =>
		await assignPolicyToProject(await insertPolicy({ maxExecutions }), projectId);

	const limitProject = async (maxExecutions = 100) => {
		const project = await createTeamProject();
		await addPolicy(project.id, maxExecutions);
		return project.id;
	};

	beforeAll(async () => {
		await testModules.loadModules(['execution-limits'], {
			'execution-limits': async () => await import('../execution-limits.module.js'),
		});
		await testDb.init();
		usage = Container.get(DataSource).getRepository(ExecutionLimitUsage);
		instanceUsage = Container.get(DataSource).getRepository(ExecutionLimitInstanceUsage);
		repository = Container.get(ExecutionLimitUsageRepository);
	});

	beforeEach(async () => {
		isLicensedSpy = vi
			.spyOn(Container.get(LicenseState), 'isExecutionLimitsLicensed')
			.mockReturnValue(true);
		await usage.clear();
		await instanceUsage.clear();
		// The delete of a project or a policy also deletes its assignments.
		await Container.get(DataSource).getRepository(ExecutionLimitPolicy).delete({});
		await testDb.truncate(['Project', 'Settings']);
	});

	afterEach(() => {
		isLicensedSpy.mockRestore();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('reads each scope from its own table and never adds the two', async () => {
		await usage.insert(projectRow({ startedCount: 4 }));
		await instanceUsage.insert(instanceRow({ startedCount: 4 }));

		const project = await sumProject1(FIRST_DAY, LAST_DAY);
		const instance = await repository.sumInstanceUsage(FIRST_DAY, LAST_DAY, {});

		expect(project?.startedCount).toBe(4);
		expect(instance.startedCount).toBe(4);
	});

	it('reads the project table only for a project, and the instance table only for the instance', async () => {
		await usage.insert(projectRow({ startedCount: 4 }));

		expect((await repository.sumInstanceUsage(FIRST_DAY, LAST_DAY, {})).startedCount).toBe(0);

		await usage.clear();
		await instanceUsage.insert(instanceRow({ startedCount: 7 }));

		expect(await sumProject1(FIRST_DAY, LAST_DAY)).toBeUndefined();
	});

	it('includes the first and the last day and leaves out the days around them', async () => {
		const days = ['2026-11-15', FIRST_DAY, '2026-11-19', LAST_DAY, '2026-11-23'];
		await usage.insert(days.map((day) => projectRow({ day, startedCount: 1 })));
		await instanceUsage.insert(days.map((day) => instanceRow({ day, startedCount: 1 })));

		const project = await sumProject1(FIRST_DAY, LAST_DAY);
		const instance = await repository.sumInstanceUsage(FIRST_DAY, LAST_DAY, {});

		expect(project?.startedCount).toBe(3);
		expect(instance.startedCount).toBe(3);
	});

	it('sums the started and the blocked counts as numbers', async () => {
		await usage.insert([
			projectRow({ day: '2026-11-18', startedCount: 5, blockedCount: 1 }),
			projectRow({ day: '2026-11-19', startedCount: 3, blockedCount: 2 }),
		]);

		expect(await sumProject1(FIRST_DAY, LAST_DAY)).toMatchObject({
			startedCount: 8,
			blockedCount: 3,
		});
	});

	it('leaves out the rows of agents and of other projects', async () => {
		await usage.insert([
			projectRow({ startedCount: 2 }),
			projectRow({ entityType: 'agent', startedCount: 10 }),
			projectRow({ projectId: 'project-2', startedCount: 20 }),
		]);
		await instanceUsage.insert([
			instanceRow({ startedCount: 2 }),
			instanceRow({ entityType: 'agent', startedCount: 10 }),
		]);

		const project = await sumProject1(FIRST_DAY, LAST_DAY);
		const instance = await repository.sumInstanceUsage(FIRST_DAY, LAST_DAY, {});

		expect(project?.startedCount).toBe(2);
		expect(instance.startedCount).toBe(2);
	});

	it('gives the latest counted time as a Date', async () => {
		const earlier = new Date('2026-11-18T08:00:00.000Z');
		await usage.insert([
			projectRow({ day: '2026-11-18', updatedAt: earlier }),
			projectRow({ day: '2026-11-19', updatedAt: UPDATED_AT }),
		]);
		await instanceUsage.insert(instanceRow({ updatedAt: UPDATED_AT }));

		const project = await sumProject1(FIRST_DAY, LAST_DAY);
		const instance = await repository.sumInstanceUsage(FIRST_DAY, LAST_DAY, {});

		expect(project?.lastCountedAt).toEqual(UPDATED_AT);
		expect(instance.lastCountedAt).toEqual(UPDATED_AT);
	});

	it('gives zero counts and no counted time for the instance, and no project entries, when the range has no row', async () => {
		const empty = { startedCount: 0, blockedCount: 0, lastCountedAt: null };

		expect(await repository.sumUsageOfProjects(['project-1'], FIRST_DAY, LAST_DAY, {})).toEqual(
			new Map(),
		);
		expect(await repository.sumInstanceUsage(FIRST_DAY, LAST_DAY, {})).toEqual(empty);
		expect(await repository.sumUsageOfLimitedProjects(FIRST_DAY, LAST_DAY, {})).toEqual(new Map());
	});

	it('gives zero counts for the instance, and no project entries, for a range that ends before it starts', async () => {
		await usage.insert(projectRow({ startedCount: 4 }));
		await instanceUsage.insert(instanceRow({ startedCount: 4 }));

		const instance = await repository.sumInstanceUsage(LAST_DAY, FIRST_DAY, {});

		expect(await sumProject1(LAST_DAY, FIRST_DAY)).toBeUndefined();
		expect(instance.startedCount).toBe(0);
		expect(await repository.sumUsageOfLimitedProjects(LAST_DAY, FIRST_DAY, {})).toEqual(new Map());
	});

	describe('sumUsageOfLimitedProjects', () => {
		it('sums each project that has a limit and leaves out the others', async () => {
			const limitedA = await limitProject();
			const limitedB = await limitProject();
			await usage.insert([
				projectRow({ projectId: limitedA, day: '2026-11-18', startedCount: 5, blockedCount: 1 }),
				projectRow({ projectId: limitedA, day: '2026-11-19', startedCount: 3 }),
				projectRow({ projectId: limitedA, day: '2026-11-23', startedCount: 50 }),
				projectRow({ projectId: limitedA, entityType: 'agent', startedCount: 50 }),
				projectRow({ projectId: limitedB, startedCount: 2 }),
				projectRow({ projectId: 'not-limited', startedCount: 9 }),
			]);

			const totals = await repository.sumUsageOfLimitedProjects(FIRST_DAY, LAST_DAY, {});

			expect([...totals.keys()].sort()).toEqual([limitedA, limitedB].sort());
			expect(totals.get(limitedA)).toEqual({
				startedCount: 8,
				blockedCount: 1,
				lastCountedAt: UPDATED_AT,
			});
			expect(totals.get(limitedB)).toMatchObject({ startedCount: 2, blockedCount: 0 });
		});

		it('sums a project with two policies one time', async () => {
			const projectId = await limitProject();
			await addPolicy(projectId, 200);
			await usage.insert(projectRow({ projectId, startedCount: 5 }));

			const totals = await repository.sumUsageOfLimitedProjects(FIRST_DAY, LAST_DAY, {});

			expect([...totals.keys()]).toEqual([projectId]);
			expect(totals.get(projectId)).toMatchObject({ startedCount: 5 });
		});

		it('leaves out a project whose policy has no maximum', async () => {
			const project = await createTeamProject();
			await assignPolicyToProject(await insertPolicy({ maxExecutions: null }), project.id);
			await usage.insert(projectRow({ projectId: project.id, startedCount: 5 }));

			expect(await repository.sumUsageOfLimitedProjects(FIRST_DAY, LAST_DAY, {})).toEqual(
				new Map(),
			);
		});

		it('leaves out a limited project that has no usage row in the range', async () => {
			await limitProject();

			expect(await repository.sumUsageOfLimitedProjects(FIRST_DAY, LAST_DAY, {})).toEqual(
				new Map(),
			);
		});

		it('filters to projects with a policy on the given period unit', async () => {
			const [weekly, monthly] = [await createTeamProject(), await createTeamProject()];
			await assignPolicyToProject(
				await insertPolicy({ periodUnit: 'week', maxExecutions: 100 }),
				weekly.id,
			);
			await assignPolicyToProject(
				await insertPolicy({ periodUnit: 'month', maxExecutions: 100 }),
				monthly.id,
			);
			await usage.insert([
				projectRow({ projectId: weekly.id, startedCount: 4 }),
				projectRow({ projectId: monthly.id, startedCount: 9 }),
			]);

			const weeklyTotals = await repository.sumUsageOfLimitedProjects(
				FIRST_DAY,
				LAST_DAY,
				{},
				'week',
			);
			const monthlyTotals = await repository.sumUsageOfLimitedProjects(
				FIRST_DAY,
				LAST_DAY,
				{},
				'month',
			);

			expect([...weeklyTotals.keys()]).toEqual([weekly.id]);
			expect(weeklyTotals.get(weekly.id)).toMatchObject({ startedCount: 4 });
			expect([...monthlyTotals.keys()]).toEqual([monthly.id]);
			expect(monthlyTotals.get(monthly.id)).toMatchObject({ startedCount: 9 });
		});
	});

	describe('sumUsageOfPersonalProjects', () => {
		it('sums each personal project, with no policy needed', async () => {
			const [first, second] = [await createPersonalProject(), await createPersonalProject()];
			await usage.insert([
				projectRow({ projectId: first.id, day: '2026-11-18', startedCount: 5, blockedCount: 1 }),
				projectRow({ projectId: first.id, day: '2026-11-19', startedCount: 3 }),
				projectRow({ projectId: second.id, startedCount: 2 }),
			]);

			const totals = await repository.sumUsageOfPersonalProjects(FIRST_DAY, LAST_DAY, {});

			expect([...totals.keys()].sort()).toEqual([first.id, second.id].sort());
			expect(totals.get(first.id)).toEqual({
				startedCount: 8,
				blockedCount: 1,
				lastCountedAt: UPDATED_AT,
			});
			expect(totals.get(second.id)).toMatchObject({ startedCount: 2, blockedCount: 0 });
		});

		it('leaves out team projects and usage rows whose project does not exist', async () => {
			const personal = await createPersonalProject();
			const team = await limitProject();
			await usage.insert([
				projectRow({ projectId: personal.id, startedCount: 1 }),
				projectRow({ projectId: team, startedCount: 9 }),
				projectRow({ projectId: 'missing-project', startedCount: 9 }),
			]);

			const totals = await repository.sumUsageOfPersonalProjects(FIRST_DAY, LAST_DAY, {});

			expect([...totals.keys()]).toEqual([personal.id]);
		});

		it('leaves out agent rows and days outside the range', async () => {
			const personal = await createPersonalProject();
			await usage.insert([
				projectRow({ projectId: personal.id, day: '2026-11-15', startedCount: 50 }),
				projectRow({ projectId: personal.id, day: FIRST_DAY, startedCount: 1 }),
				projectRow({ projectId: personal.id, day: LAST_DAY, startedCount: 2 }),
				projectRow({ projectId: personal.id, day: '2026-11-23', startedCount: 50 }),
				projectRow({ projectId: personal.id, entityType: 'agent', startedCount: 50 }),
			]);

			const totals = await repository.sumUsageOfPersonalProjects(FIRST_DAY, LAST_DAY, {});

			expect(totals.get(personal.id)).toMatchObject({ startedCount: 3 });
		});

		it('leaves out a personal project that has no usage row in the range', async () => {
			const personal = await createPersonalProject();
			await usage.insert(
				projectRow({ projectId: personal.id, day: '2026-11-01', startedCount: 4 }),
			);

			expect(await repository.sumUsageOfPersonalProjects(FIRST_DAY, LAST_DAY, {})).toEqual(
				new Map(),
			);
		});
	});

	it('reads inside a transaction on the connection of that transaction', async () => {
		await usage.insert(projectRow({ startedCount: 4 }));

		const totals = await Container.get(TransactionRunner).run(
			{},
			async (ctx) => await sumProject1(FIRST_DAY, LAST_DAY, ctx),
		);

		expect(totals?.startedCount).toBe(4);
	});

	describe('sumUsageOfProjects', () => {
		it('sums the workflow rows of the given projects in the range and leaves out other projects, days and agent rows', async () => {
			await usage.insert([
				projectRow({ projectId: 'a', day: FIRST_DAY, startedCount: 5, blockedCount: 1 }),
				projectRow({ projectId: 'a', day: LAST_DAY, startedCount: 3 }),
				projectRow({ projectId: 'a', day: '2026-11-23', startedCount: 50 }),
				projectRow({ projectId: 'a', entityType: 'agent', startedCount: 50 }),
				projectRow({ projectId: 'b', startedCount: 2 }),
				projectRow({ projectId: 'not-asked', startedCount: 9 }),
			]);

			const totals = await repository.sumUsageOfProjects(['a', 'b'], FIRST_DAY, LAST_DAY, {});

			expect([...totals.keys()].sort()).toEqual(['a', 'b']);
			expect(totals.get('a')).toEqual({
				startedCount: 8,
				blockedCount: 1,
				lastCountedAt: UPDATED_AT,
			});
			expect(totals.get('b')).toMatchObject({ startedCount: 2, blockedCount: 0 });
		});

		it('sums a project with no policy, and leaves out a project with no usage row in the range', async () => {
			await usage.insert(projectRow({ projectId: 'no-policy', startedCount: 4 }));

			const totals = await repository.sumUsageOfProjects(
				['no-policy', 'no-rows'],
				FIRST_DAY,
				LAST_DAY,
				{},
			);

			expect([...totals.keys()]).toEqual(['no-policy']);
		});

		it('reads nothing for an empty list of projects', async () => {
			await usage.insert(projectRow({ startedCount: 4 }));

			expect(await repository.sumUsageOfProjects([], FIRST_DAY, LAST_DAY, {})).toEqual(new Map());
		});
	});

	describe('after a fold', () => {
		const fold = async (...rows: ExecutionLedgerRow[]) =>
			await Container.get(TransactionRunner).run(
				{},
				async (ctx) => await Container.get(ExecutionLimitUsageFoldStep).fold(rows, ctx),
			);

		it('gives the same count from memory and from the database', async () => {
			const limits = Container.get(ExecutionLimitsService);
			const projectId = await limitProject();
			await limits.updateSettings(
				{ periodUnit: 'week', instanceMaxExecutions: 1000 },
				{
					userId: ADMIN_USER_ID,
					publicApi: false,
				},
			);
			const cache = Container.get(ExecutionUsageCache);
			const service = Container.get(ExecutionUsageService);

			const occurredAt = new Date();
			const blocked = ledgerRow({ projectId, occurredAt });
			await fold(
				ledgerRow({ projectId, occurredAt }),
				ledgerRow({ projectId, occurredAt }),
				blocked,
				ledgerRow({
					projectId,
					occurredAt,
					executionId: blocked.executionId,
					event: 'ended',
					outcome: 'blocked',
				}),
				ledgerRow({ projectId: 'not-limited', occurredAt }),
			);
			await cache.refresh();

			// The policy of the project counts per month, and the instance per week.
			for (const [scope, cachedScope, executions, period] of [
				[
					{ type: 'project', projectId },
					{ type: 'project', projectId, projectType: 'team' },
					2,
					'month',
				],
				[{ type: 'instance' }, { type: 'instance' }, 3, 'week'],
			] as const) {
				const cached = service.getCachedUsage(cachedScope);
				const stored = await service.getUsage({ scope, period });

				expect(cached).toEqual(stored);
				expect(cached?.executions).toBe(executions);
				expect(cached?.lastCountedAt).toBeInstanceOf(Date);
			}
		});
	});
});
