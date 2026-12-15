import { createTeamProject } from '@n8n/backend-test-utils';
import { SettingsRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { BadRequestError, NotFoundError } from '@n8n/errors';

import { ExecutionLimitInstanceUsage } from '../execution-limit-instance-usage.entity';
import { ExecutionLimitPolicy } from '../execution-limit-policy.entity';
import { ExecutionLimitUsage } from '../execution-limit-usage.entity';
import { ExecutionLimitAssignmentService } from '../execution-limit-assignment.service';
import { ExecutionLimitsService } from '../execution-limits.service';
import { periodRange, toUtcDay } from '../execution-usage-period';
import { ExecutionUsageService } from '../execution-usage.service';
import {
	assignPolicyToProject,
	assignPolicyToScope,
	createPersonalProject,
	insertPolicy,
	scopePolicyIds,
} from './policy-rows';

import {
	ACTOR,
	USER_ID,
	SETTINGS_KEY,
	events,
	readAuditRows,
	allPolicyRows,
	settingsRow,
	reloadSnapshot,
	readLimits,
	setProjectSpecific,
	useServiceTestDb,
} from './service-setup';

describe('ExecutionLimitsService', () => {
	let service: ExecutionLimitsService;
	let assignmentService: ExecutionLimitAssignmentService;

	useServiceTestDb();

	beforeAll(() => {
		service = Container.get(ExecutionLimitsService);
		assignmentService = Container.get(ExecutionLimitAssignmentService);
	});

	describe('instance limits', () => {
		it('reads a monthly period with no maximum when there is no instance policy', async () => {
			expect(await service.getInstanceLimits()).toEqual({
				periodUnit: 'month',
				maxExecutions: null,
			});
		});

		it('saves the limits in the instance policy, changes the same policy on each write, and creates no settings row', async () => {
			const saved = await service.updateInstanceLimits(
				{ periodUnit: 'week', maxExecutions: 1000 },
				ACTOR,
			);
			await service.updateInstanceLimits({ periodUnit: 'day', maxExecutions: null }, ACTOR);

			expect(saved).toEqual({ periodUnit: 'week', maxExecutions: 1000 });
			expect(await settingsRow()).toBeNull();
			expect(await service.getInstanceLimits()).toEqual({ periodUnit: 'day', maxExecutions: null });
			const [instancePolicy] = await allPolicyRows();
			expect(await allPolicyRows()).toEqual([
				expect.objectContaining({ name: null, periodUnit: 'day', maxExecutions: null }),
			]);
			expect(await scopePolicyIds('instance')).toEqual([instancePolicy.id]);
		});

		it('rejects a maximum that is not valid and stores nothing', async () => {
			await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 1000 }, ACTOR);

			await expect(
				service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 0 }, ACTOR),
			).rejects.toThrow(BadRequestError);

			expect(await service.getInstanceLimits()).toEqual({
				periodUnit: 'month',
				maxExecutions: 1000,
			});
			expect(events).toHaveLength(1);
			expect(await readAuditRows()).toHaveLength(1);
		});

		it('ignores the limit fields of the settings row, and a write leaves that row as it is', async () => {
			const settingsRepository = Container.get(SettingsRepository);
			const oldRow = JSON.stringify({ periodUnit: 'week', instanceMaxExecutions: 100 });
			await settingsRepository.upsertByKey(SETTINGS_KEY, oldRow, false, {});

			expect(await service.getInstanceLimits()).toEqual({
				periodUnit: 'month',
				maxExecutions: null,
			});

			await service.updateInstanceLimits({ periodUnit: 'day', maxExecutions: 200 }, ACTOR);

			const [instancePolicyId] = await scopePolicyIds('instance');
			expect((await settingsRepository.findByKey(SETTINGS_KEY))?.value).toBe(oldRow);
			expect(await readAuditRows()).toEqual([
				{
					action: 'created',
					policyId: instancePolicyId,
					projectId: null,
					scope: 'instance',
					before: null,
					after: { name: null, periodUnit: 'day', maxExecutions: 200 },
					updatedBy: USER_ID,
				},
			]);
		});
	});

	describe('applicable limits', () => {
		it('returns the saved instance limit from memory after each write', async () => {
			const project = await createTeamProject();

			await service.updateInstanceLimits({ periodUnit: 'day', maxExecutions: 1000 }, ACTOR);
			expect(readLimits(project.id)).toEqual({
				instance: { periodUnit: 'day', maxExecutions: 1000 },
				project: null,
			});

			await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: null }, ACTOR);
			expect(readLimits(project.id)?.instance).toBeNull();
		});

		it('returns the limit of the policy of a project after a snapshot reload', async () => {
			const [limited, free] = [await createTeamProject(), await createTeamProject()];
			await assignPolicyToProject(await insertPolicy({ maxExecutions: 25 }), limited.id);

			await reloadSnapshot();

			expect(readLimits(limited.id)?.project?.maxExecutions).toBe(25);
			expect(readLimits(free.id)?.project).toBeNull();
		});

		it('applies the lowest policy of a project with two rows, and names that policy', async () => {
			const project = await createTeamProject();
			const high = await insertPolicy({ name: 'High', maxExecutions: 500 });
			const low = await insertPolicy({ name: 'Low', maxExecutions: 20 });
			await assignPolicyToProject(high, project.id);
			await assignPolicyToProject(low, project.id);

			await reloadSnapshot();

			expect(readLimits(project.id)?.project).toMatchObject({
				maxExecutions: 20,
				policy: { id: low, name: 'Low' },
			});
		});

		it('accepts an instance limit below the policy of a project and keeps the policy', async () => {
			const project = await createTeamProject();
			await assignPolicyToProject(await insertPolicy({ maxExecutions: 500 }), project.id);

			await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 100 }, ACTOR);

			const limits = readLimits(project.id);
			expect(limits?.instance?.maxExecutions).toBe(100);
			expect(limits?.project?.maxExecutions).toBe(500);
		});
	});

	describe('instance usage', () => {
		// A fixed clock keeps the inserted day and the queried period in the same period.
		const NOW = new Date('2026-11-18T12:00:00.000Z');

		const countToday = async (startedCount: number, blockedCount = 0) => {
			await Container.get(DataSource)
				.getRepository(ExecutionLimitInstanceUsage)
				.insert({ day: toUtcDay(NOW), entityType: 'workflow', startedCount, blockedCount });
		};

		beforeEach(async () => {
			vi.useFakeTimers({ toFake: ['Date'] });
			vi.setSystemTime(NOW);
			await Container.get(DataSource).getRepository(ExecutionLimitInstanceUsage).clear();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('reads zero usage and no limit on a fresh instance', async () => {
			expect(await service.getInstanceUsage()).toEqual({
				usage: {
					scope: { type: 'instance' },
					period: periodRange('month', NOW),
					executions: 0,
					lastCountedAt: null,
				},
				maxExecutions: null,
			});
		});

		it('reads the usage when the instance has no limit', async () => {
			await countToday(7);

			expect(await service.getInstanceUsage()).toMatchObject({
				usage: { executions: 7 },
				maxExecutions: null,
			});
		});

		it('reads the usage with the instance limit', async () => {
			await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 100 }, ACTOR);
			await countToday(45, 5);

			expect(await service.getInstanceUsage()).toMatchObject({
				usage: { executions: 40 },
				maxExecutions: 100,
			});
		});

		it('uses the period of the instance policy', async () => {
			await service.updateInstanceLimits({ periodUnit: 'day', maxExecutions: null }, ACTOR);

			expect((await service.getInstanceUsage()).usage.period).toEqual(periodRange('day', NOW));
		});

		it('reads the database and not the cache of the limit check', async () => {
			const cachedRead = vi.spyOn(Container.get(ExecutionUsageService), 'getCachedUsage');
			await countToday(3);

			expect((await service.getInstanceUsage()).usage.executions).toBe(3);
			expect(cachedRead).not.toHaveBeenCalled();
		});
	});

	describe('project usage', () => {
		// A fixed clock keeps the inserted day and the queried period in the same period.
		const NOW = new Date('2026-11-18T12:00:00.000Z');

		const countToday = async (projectId: string, startedCount: number, blockedCount = 0) => {
			await Container.get(DataSource)
				.getRepository(ExecutionLimitUsage)
				.insert({
					projectId,
					day: toUtcDay(NOW),
					entityType: 'workflow',
					startedCount,
					blockedCount,
				});
		};

		const projectWithPolicy = async (
			policy: Partial<Pick<ExecutionLimitPolicy, 'name' | 'periodUnit' | 'maxExecutions'>>,
		) => {
			const project = await createTeamProject();
			const policyId = await insertPolicy(policy);
			await assignPolicyToProject(policyId, project.id);
			return { projectId: project.id, policyId };
		};

		beforeEach(async () => {
			vi.useFakeTimers({ toFake: ['Date'] });
			vi.setSystemTime(NOW);
			await Container.get(DataSource).getRepository(ExecutionLimitUsage).clear();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		describe('getProjectUsage', () => {
			it('reads the usage of a project over the period of its named policy', async () => {
				const { projectId, policyId } = await projectWithPolicy({
					name: 'Team',
					periodUnit: 'week',
					maxExecutions: 50,
				});
				await countToday(projectId, 12, 2);

				expect(await service.getProjectUsage(projectId)).toEqual({
					projectId,
					usage: {
						scope: { type: 'project', projectId },
						period: periodRange('week', NOW),
						executions: 10,
						lastCountedAt: expect.any(Date),
					},
					limits: {
						periodUnit: 'week',
						maxExecutions: 50,
						policy: { id: policyId, name: 'Team' },
					},
				});
			});

			it('names the policy with no name of a project with its own limits', async () => {
				const project = await createTeamProject();
				const policyId = await setProjectSpecific(project.id, {
					periodUnit: 'day',
					maxExecutions: 5,
				});

				expect((await service.getProjectUsage(project.id)).limits).toEqual({
					periodUnit: 'day',
					maxExecutions: 5,
					policy: { id: policyId, name: null },
				});
			});

			it('returns null usage and null limits for a project with no policy, even when it has executions and the instance has a period', async () => {
				await service.updateInstanceLimits({ periodUnit: 'day', maxExecutions: 100 }, ACTOR);
				const project = await createTeamProject();
				await countToday(project.id, 4);

				expect(await service.getProjectUsage(project.id)).toEqual({
					projectId: project.id,
					usage: null,
					limits: null,
				});
			});

			it('returns 0 executions for a project with no usage in the period', async () => {
				const { projectId } = await projectWithPolicy({});

				expect((await service.getProjectUsage(projectId)).usage?.executions).toBe(0);
			});

			it('uses the same policy as the limit check for a project with two policies', async () => {
				const { projectId } = await projectWithPolicy({ periodUnit: 'month', maxExecutions: 300 });
				await assignPolicyToProject(
					await insertPolicy({ periodUnit: 'day', maxExecutions: 5 }),
					projectId,
				);
				await reloadSnapshot();

				const { limits } = await service.getProjectUsage(projectId);

				expect(limits).toEqual(readLimits(projectId)?.project);
				expect(limits).toMatchObject({ periodUnit: 'day', maxExecutions: 5 });
			});

			it('returns null usage and null limits for a personal project when the personalProjects scope has no policy', async () => {
				const personal = await createPersonalProject();
				await countToday(personal.id, 4);

				expect(await service.getProjectUsage(personal.id)).toEqual({
					projectId: personal.id,
					usage: null,
					limits: null,
				});
			});

			it('returns the usage of a personal project against the personalProjects policy', async () => {
				const personal = await createPersonalProject();
				const policyId = await insertPolicy({
					name: 'Personal cap',
					periodUnit: 'week',
					maxExecutions: 50,
				});
				await assignPolicyToScope(policyId, 'personalProjects');
				await countToday(personal.id, 12, 2);

				expect(await service.getProjectUsage(personal.id)).toEqual({
					projectId: personal.id,
					usage: {
						scope: { type: 'project', projectId: personal.id },
						period: periodRange('week', NOW),
						executions: 10,
						lastCountedAt: expect.any(Date),
					},
					limits: {
						periodUnit: 'week',
						maxExecutions: 50,
						policy: { id: policyId, name: 'Personal cap' },
					},
				});
			});

			it('returns the usage of a personal project when the personalProjects policy has no maximum', async () => {
				const personal = await createPersonalProject();
				const policyId = await insertPolicy({ name: 'Personal', maxExecutions: null });
				await assignPolicyToScope(policyId, 'personalProjects');
				await countToday(personal.id, 7);

				expect(await service.getProjectUsage(personal.id)).toMatchObject({
					usage: { executions: 7 },
					limits: { maxExecutions: null, policy: { id: policyId, name: 'Personal' } },
				});
			});

			it('rejects an unknown project with NotFoundError', async () => {
				await expect(service.getProjectUsage('unknown-project')).rejects.toThrow(NotFoundError);
			});
		});

		describe('listProjectUsage', () => {
			it('lists only projects with a policy, each over its own period, with the count of all of them', async () => {
				const weekly = await projectWithPolicy({ periodUnit: 'week', maxExecutions: 50 });
				const unlimited = await projectWithPolicy({ periodUnit: 'month', maxExecutions: null });
				await createTeamProject();
				await countToday(weekly.projectId, 7);

				const { items, count } = await service.listProjectUsage({ offset: 0, limit: 10 });

				expect(count).toBe(2);
				expect(items.map(({ projectId }) => projectId)).toEqual(
					[weekly.projectId, unlimited.projectId].sort(),
				);
				const byId = new Map(items.map((item) => [item.projectId, item]));
				expect(byId.get(weekly.projectId)).toMatchObject({
					usage: { period: periodRange('week', NOW), executions: 7 },
					limits: { periodUnit: 'week', maxExecutions: 50 },
				});
				expect(byId.get(unlimited.projectId)).toMatchObject({
					usage: { period: periodRange('month', NOW), executions: 0 },
					limits: { periodUnit: 'month', maxExecutions: null },
				});
			});

			it('returns the page that offset and limit select', async () => {
				const ids = [
					(await projectWithPolicy({})).projectId,
					(await projectWithPolicy({})).projectId,
					(await projectWithPolicy({})).projectId,
				].sort();

				const page = await service.listProjectUsage({ offset: 1, limit: 1 });

				expect(page.count).toBe(3);
				expect(page.items.map(({ projectId }) => projectId)).toEqual([ids[1]]);
			});

			it('leaves out a project that loses its policy after the page read, and keeps it in the count', async () => {
				const kept = await projectWithPolicy({});
				const lost = await projectWithPolicy({});
				const findLimitsOfProjects = assignmentService.findLimitsOfProjects.bind(assignmentService);
				// The policy is removed between the page read and the policy read.
				vi.spyOn(assignmentService, 'findLimitsOfProjects').mockImplementationOnce(
					async (projectIds) => {
						await assignmentService.removeProjectLimits(lost.projectId, ACTOR);
						return await findLimitsOfProjects(projectIds);
					},
				);

				const page = await service.listProjectUsage({ offset: 0, limit: 10 });

				expect(page.count).toBe(2);
				expect(page.items.map(({ projectId }) => projectId)).toEqual([kept.projectId]);
			});

			it('returns an empty page when no project has a policy', async () => {
				await createTeamProject();

				expect(await service.listProjectUsage({ offset: 0, limit: 10 })).toEqual({
					items: [],
					count: 0,
				});
			});

			it('leaves out personal projects, even when the personalProjects scope has a policy', async () => {
				const personal = await createPersonalProject();
				await assignPolicyToScope(await insertPolicy(), 'personalProjects');

				expect(await service.listProjectUsage({ offset: 0, limit: 10 })).toEqual({
					items: [],
					count: 0,
				});
				expect(await service.getProjectUsage(personal.id)).toMatchObject({
					limits: { policy: { name: expect.any(String) } },
				});
			});
		});
	});
});
