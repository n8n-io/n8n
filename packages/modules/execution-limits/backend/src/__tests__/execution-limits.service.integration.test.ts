import { LicenseState } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { DatabaseConfig } from '@n8n/config';
import {
	DbLock,
	DbLockService,
	ProjectRepository,
	SettingsRepository,
	TransactionRunner,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';
import { createDeferredPromise, type IDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { sleep } from '@n8n/utils/sleep';

import { ExecutionLimitAudit } from '../execution-limit-audit.entity';
import { ExecutionLimitAuditRepository } from '../execution-limit-audit.repository';
import { ExecutionLimitInstanceUsage } from '../execution-limit-instance-usage.entity';
import { ExecutionLimitPolicy } from '../execution-limit-policy.entity';
import { ExecutionLimitUsage } from '../execution-limit-usage.entity';
import { ExecutionLimitAssignmentRepository } from '../execution-limit-assignment.repository';
import { ExecutionLimitAssignmentService } from '../execution-limit-assignment.service';
import { ExecutionLimitPolicyRepository } from '../execution-limit-policy.repository';
import { ExecutionLimitPolicyService } from '../execution-limit-policy.service';
import { ExecutionLimitWriter } from '../execution-limit.writer';
import { ExecutionLimitsSnapshot } from '../execution-limits-snapshot';
import type { ExecutionLimitsEventMap } from '../execution-limits.events';
import type { ExecutionLimits } from '../execution-limits.types';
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

const USER_ID = '0b0f6f3e-6a53-4f0c-9d3b-2f2a8f1c5e11';
const ACTOR = { userId: USER_ID, publicApi: false } as const;
const UNKNOWN_POLICY_ID = '0b0f6f3e-6a53-4f0c-9d3b-2f2a8f1c5e12';

describe('ExecutionLimitsService', () => {
	let service: ExecutionLimitsService;
	let policyService: ExecutionLimitPolicyService;
	let assignmentService: ExecutionLimitAssignmentService;
	let isLicensedSpy: ReturnType<typeof vi.spyOn>;
	const events: Array<ExecutionLimitsEventMap['execution-limit-audit-recorded']> = [];

	beforeAll(async () => {
		// Parallel writes must use separate Postgres connections, or the pool runs them in turn.
		Container.get(DatabaseConfig).postgresdb.poolSize = 4;
		await testModules.loadModules(['execution-limits'], {
			'execution-limits': async () => await import('../execution-limits.module.js'),
		});
		await testDb.init();
		service = Container.get(ExecutionLimitsService);
		policyService = Container.get(ExecutionLimitPolicyService);
		assignmentService = Container.get(ExecutionLimitAssignmentService);
		Container.get(EventService).on('execution-limit-audit-recorded', (event) => events.push(event));
	});

	beforeEach(async () => {
		isLicensedSpy = vi
			.spyOn(Container.get(LicenseState), 'isExecutionLimitsLicensed')
			.mockReturnValue(true);
		// The delete of a project also deletes its limit.
		await testDb.truncate(['Project', 'Settings', 'ExecutionLimitAudit']);
		await Container.get(DataSource).getRepository(ExecutionLimitPolicy).delete({});
		events.length = 0;
	});

	afterEach(() => {
		isLicensedSpy.mockRestore();
	});

	async function readAuditRows() {
		return await Container.get(DataSource).manager.find(ExecutionLimitAudit, {
			select: ['action', 'policyId', 'projectId', 'scope', 'before', 'after', 'updatedBy'],
			order: { id: 'ASC' },
		});
	}

	afterAll(async () => {
		await testDb.terminate();
	});

	const allPolicyRows = async () =>
		await Container.get(DataSource).getRepository(ExecutionLimitPolicy).find();
	// Leaves out the instance policy, which each write of the instance limit makes or changes.
	const policyRows = async () => {
		const instancePolicyIds = await scopePolicyIds('instance');
		return (await allPolicyRows()).filter(({ id }) => !instancePolicyIds.includes(id));
	};
	const assignments = () => Container.get(ExecutionLimitAssignmentRepository);
	const settingsRow = async () =>
		await Container.get(SettingsRepository).findByKey('features.executionLimits');
	const spyOnWriteLock = () => {
		const lockSpy = vi.spyOn(Container.get(DbLockService), 'lockInTransaction');
		onTestFinished(() => lockSpy.mockRestore());
		return lockSpy;
	};
	const reloadSnapshot = async () => await Container.get(ExecutionLimitsSnapshot).reload();
	const policyIdsOf = async (projectId: string) =>
		(await assignments().findAssignmentsOfProjects([projectId], {})).map(
			({ policyId }) => policyId,
		);
	const findPolicyRow = async (id: string) =>
		await Container.get(DataSource)
			.getRepository(ExecutionLimitPolicy)
			.findOne({
				where: { id },
				select: { id: true, name: true, periodUnit: true, maxExecutions: true },
			});
	const setProjectSpecific = async (projectId: string, limits: ExecutionLimits) => {
		await assignmentService.setProjectSpecificLimits(projectId, limits, ACTOR);
		const [policyId] = await policyIdsOf(projectId);
		return policyId;
	};
	const deleteProjectLimits = async (projectId: string) =>
		await Container.get(TransactionRunner).run(
			{},
			async (ctx) =>
				await assignmentService.removePolicyOfDeletedProject(projectId, USER_ID, undefined, ctx),
		);

	describe('instance limits', () => {
		const SETTINGS_KEY = 'features.executionLimits';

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

	describe('getApplicableLimits', () => {
		it('returns the saved instance limit from memory after each write', async () => {
			const project = await createTeamProject();

			await service.updateInstanceLimits({ periodUnit: 'day', maxExecutions: 1000 }, ACTOR);
			expect(service.getApplicableLimits(project.id, 'team')).toEqual({
				instance: { periodUnit: 'day', maxExecutions: 1000 },
				project: null,
			});

			await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: null }, ACTOR);
			expect(service.getApplicableLimits(project.id, 'team')?.instance).toBeNull();
		});

		it('returns the limit of the policy of a project after a snapshot reload', async () => {
			const [limited, free] = [await createTeamProject(), await createTeamProject()];
			await assignPolicyToProject(await insertPolicy({ maxExecutions: 25 }), limited.id);

			await reloadSnapshot();

			expect(service.getApplicableLimits(limited.id, 'team')?.project?.maxExecutions).toBe(25);
			expect(service.getApplicableLimits(free.id, 'team')?.project).toBeNull();
		});

		it('applies the lowest policy of a project with two rows, and names that policy', async () => {
			const project = await createTeamProject();
			const high = await insertPolicy({ name: 'High', maxExecutions: 500 });
			const low = await insertPolicy({ name: 'Low', maxExecutions: 20 });
			await assignPolicyToProject(high, project.id);
			await assignPolicyToProject(low, project.id);

			await reloadSnapshot();

			expect(service.getApplicableLimits(project.id, 'team')?.project).toMatchObject({
				maxExecutions: 20,
				policy: { id: low, name: 'Low' },
			});
		});

		it('accepts an instance limit below the policy of a project and keeps the policy', async () => {
			const project = await createTeamProject();
			await assignPolicyToProject(await insertPolicy({ maxExecutions: 500 }), project.id);

			await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 100 }, ACTOR);

			const limits = service.getApplicableLimits(project.id, 'team');
			expect(limits?.instance?.maxExecutions).toBe(100);
			expect(limits?.project?.maxExecutions).toBe(500);
		});
	});

	describe('audit', () => {
		it('records created on the first instance limit write and updated on each later write, with one event for each row', async () => {
			await service.updateInstanceLimits({ periodUnit: 'week', maxExecutions: 1000 }, ACTOR);
			await service.updateInstanceLimits({ periodUnit: 'week', maxExecutions: 500 }, ACTOR);
			await service.updateInstanceLimits({ periodUnit: 'week', maxExecutions: null }, ACTOR);

			const [policyId] = await scopePolicyIds('instance');
			const instance = { policyId, projectId: null, scope: 'instance', updatedBy: USER_ID };
			const values = (maxExecutions: number | null) => ({
				name: null,
				periodUnit: 'week',
				maxExecutions,
			});
			expect(events).toEqual([
				{ ...instance, action: 'created', before: null, after: values(1000) },
				{ ...instance, action: 'updated', before: values(1000), after: values(500) },
				{ ...instance, action: 'updated', before: values(500), after: values(null) },
			]);
			expect(await readAuditRows()).toEqual(events);
		});

		it('records created on the first instance limit write also with the default values', async () => {
			await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: null }, ACTOR);

			const [policyId] = await scopePolicyIds('instance');
			expect(await readAuditRows()).toEqual([
				{
					action: 'created',
					policyId,
					projectId: null,
					scope: 'instance',
					before: null,
					after: { name: null, periodUnit: 'month', maxExecutions: null },
					updatedBy: USER_ID,
				},
			]);
			expect(events).toHaveLength(1);
		});

		it('records and emits nothing for a write that changes no value', async () => {
			await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 1000 }, ACTOR);
			events.length = 0;
			const rowsBefore = await readAuditRows();

			await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 1000 }, ACTOR);

			expect(events).toEqual([]);
			expect(await readAuditRows()).toEqual(rowsBefore);
		});

		it('keeps the limit and emits nothing when the row cannot be recorded', async () => {
			vi.spyOn(Container.get(ExecutionLimitAuditRepository), 'append').mockRejectedValueOnce(
				new Error('The audit table is not available'),
			);

			await expect(
				service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 1000 }, ACTOR),
			).rejects.toThrow('The audit table is not available');

			expect(await service.getInstanceLimits()).toEqual({
				periodUnit: 'month',
				maxExecutions: null,
			});
			expect(events).toEqual([]);
		});

		describe('shared policy rows', () => {
			const shared = { projectId: null, scope: null, updatedBy: USER_ID };
			const values = (name: string, periodUnit: string, maxExecutions: number | null) => ({
				name,
				periodUnit,
				maxExecutions,
			});

			it('records created for a new and for a duplicated shared policy', async () => {
				const { id } = await policyService.createPolicy(
					{ name: 'Free tier', periodUnit: 'month', maxExecutions: 10 },
					ACTOR,
				);
				const { id: copyId } = await policyService.duplicatePolicy(id, 'Copy', ACTOR);

				expect(await readAuditRows()).toEqual([
					{
						...shared,
						action: 'created',
						policyId: id,
						before: null,
						after: values('Free tier', 'month', 10),
					},
					{
						...shared,
						action: 'created',
						policyId: copyId,
						before: null,
						after: values('Copy', 'month', 10),
					},
				]);
				expect(events).toEqual(await readAuditRows());
			});

			it('records updated with the values before and after, and nothing when the values stay the same', async () => {
				const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 10 });

				await policyService.updatePolicy(policyId, { name: 'Paid', periodUnit: 'week' }, ACTOR);
				await policyService.updatePolicy(policyId, { name: 'Paid', periodUnit: 'week' }, ACTOR);
				await policyService.updatePolicy(policyId, {}, ACTOR);

				expect(await readAuditRows()).toEqual([
					{
						...shared,
						action: 'updated',
						policyId,
						before: values('Free tier', 'month', 10),
						after: values('Paid', 'week', 10),
					},
				]);
				expect(events).toEqual(await readAuditRows());
			});

			it('records deleted with the values before the delete', async () => {
				const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 10 });

				await policyService.deletePolicy(policyId, ACTOR);

				expect(await readAuditRows()).toEqual([
					{
						...shared,
						action: 'deleted',
						policyId,
						before: values('Free tier', 'month', 10),
						after: null,
					},
				]);
				expect(events).toEqual(await readAuditRows());
			});

			it('records nothing for a rejected delete of a used policy', async () => {
				const project = await createTeamProject();
				const policyId = await insertPolicy({ name: 'Free tier' });
				await assignPolicyToProject(policyId, project.id);

				await expect(policyService.deletePolicy(policyId, ACTOR)).rejects.toThrow(ConflictError);

				expect(await readAuditRows()).toEqual([]);
				expect(events).toEqual([]);
			});

			it('stores no policy and emits nothing when the row of a policy create cannot be recorded', async () => {
				vi.spyOn(Container.get(ExecutionLimitAuditRepository), 'append').mockRejectedValueOnce(
					new Error('The audit table is not available'),
				);

				await expect(
					policyService.createPolicy(
						{ name: 'Free tier', periodUnit: 'month', maxExecutions: 10 },
						ACTOR,
					),
				).rejects.toThrow('The audit table is not available');

				expect(await policyRows()).toEqual([]);
				expect(events).toEqual([]);
			});
		});

		describe('assignment rows', () => {
			const values = (name: string | null, maxExecutions: number | null) => ({
				name,
				periodUnit: 'month',
				maxExecutions,
			});
			const ofProject = (projectId: string) => ({ projectId, scope: null, updatedBy: USER_ID });
			const ofScope = (scope: string) => ({ projectId: null, scope, updatedBy: USER_ID });
			const seedProjectSpecific = async (projectId: string, maxExecutions: number) => {
				const policyId = await insertPolicy({ name: null, maxExecutions });
				await assignPolicyToProject(policyId, projectId);

				return policyId;
			};
			const expectRowsAndEvents = async (rows: unknown[]) => {
				expect(await readAuditRows()).toEqual(rows);
				expect(events).toEqual(rows);
			};

			it('records assigned for a policy on a project with no limit', async () => {
				const project = await createTeamProject();
				const b = await insertPolicy({ name: 'B', maxExecutions: 20 });

				await assignmentService.assignPolicyToProjects(b, [project.id], ACTOR);

				await expectRowsAndEvents([
					{
						...ofProject(project.id),
						action: 'assigned',
						policyId: b,
						before: null,
						after: values('B', 20),
					},
				]);
			});

			it('records unassigned and then assigned for a policy on a project that has another policy', async () => {
				const project = await createTeamProject();
				const a = await insertPolicy({ name: 'A', maxExecutions: 10 });
				const b = await insertPolicy({ name: 'B', maxExecutions: 20 });
				await assignPolicyToProject(a, project.id);

				await assignmentService.assignPolicyToProjects(b, [project.id], ACTOR);

				await expectRowsAndEvents([
					{
						...ofProject(project.id),
						action: 'unassigned',
						policyId: a,
						before: values('A', 10),
						after: null,
					},
					{
						...ofProject(project.id),
						action: 'assigned',
						policyId: b,
						before: null,
						after: values('B', 20),
					},
				]);
			});

			it('records deleted and then assigned for a policy on a project with project-specific limits', async () => {
				const project = await createTeamProject();
				const own = await seedProjectSpecific(project.id, 5);
				const b = await insertPolicy({ name: 'B', maxExecutions: 20 });

				await assignmentService.assignPolicyToProjects(b, [project.id], ACTOR);

				await expectRowsAndEvents([
					{
						...ofProject(project.id),
						action: 'deleted',
						policyId: own,
						before: values(null, 5),
						after: null,
					},
					{
						...ofProject(project.id),
						action: 'assigned',
						policyId: b,
						before: null,
						after: values('B', 20),
					},
				]);
			});

			it('records created with the project for project-specific limits on a project with no limit', async () => {
				const project = await createTeamProject();

				await assignmentService.setProjectLimit(
					project.id,
					{ source: 'project', periodUnit: 'month', maxExecutions: 7 },
					ACTOR,
				);

				const [own] = await policyIdsOf(project.id);
				await expectRowsAndEvents([
					{
						...ofProject(project.id),
						action: 'created',
						policyId: own,
						before: null,
						after: values(null, 7),
					},
				]);
			});

			it('records unassigned and then created for project-specific limits on a project that has a policy', async () => {
				const project = await createTeamProject();
				const a = await insertPolicy({ name: 'A', maxExecutions: 10 });
				await assignPolicyToProject(a, project.id);

				await assignmentService.setProjectSpecificLimits(
					project.id,
					{ periodUnit: 'month', maxExecutions: 7 },
					ACTOR,
				);

				const [own] = await policyIdsOf(project.id);
				await expectRowsAndEvents([
					{
						...ofProject(project.id),
						action: 'unassigned',
						policyId: a,
						before: values('A', 10),
						after: null,
					},
					{
						...ofProject(project.id),
						action: 'created',
						policyId: own,
						before: null,
						after: values(null, 7),
					},
				]);
			});

			it('records updated for changed project-specific limits, and nothing for the same limits', async () => {
				const project = await createTeamProject();
				const own = await seedProjectSpecific(project.id, 5);
				const changed = { periodUnit: 'month', maxExecutions: 8 } as const;

				await assignmentService.setProjectSpecificLimits(project.id, changed, ACTOR);
				await assignmentService.setProjectSpecificLimits(project.id, changed, ACTOR);

				await expectRowsAndEvents([
					{
						...ofProject(project.id),
						action: 'updated',
						policyId: own,
						before: values(null, 5),
						after: values(null, 8),
					},
				]);
			});

			it('records unassigned for the removed policy of a project and deleted for removed project-specific limits', async () => {
				const [withPolicy, withOwn] = [await createTeamProject(), await createTeamProject()];
				const a = await insertPolicy({ name: 'A', maxExecutions: 10 });
				await assignPolicyToProject(a, withPolicy.id);
				const own = await seedProjectSpecific(withOwn.id, 5);

				await assignmentService.removeProjectLimits(withPolicy.id, ACTOR);
				await assignmentService.removeProjectLimits(withOwn.id, ACTOR);

				await expectRowsAndEvents([
					{
						...ofProject(withPolicy.id),
						action: 'unassigned',
						policyId: a,
						before: values('A', 10),
						after: null,
					},
					{
						...ofProject(withOwn.id),
						action: 'deleted',
						policyId: own,
						before: values(null, 5),
						after: null,
					},
				]);
			});

			it('records unassigned for a policy that unassignPolicyFromProjects removes', async () => {
				const project = await createTeamProject();
				const a = await insertPolicy({ name: 'A', maxExecutions: 10 });
				await assignPolicyToProject(a, project.id);

				await assignmentService.unassignPolicyFromProjects(a, [project.id], ACTOR);

				await expectRowsAndEvents([
					{
						...ofProject(project.id),
						action: 'unassigned',
						policyId: a,
						before: values('A', 10),
						after: null,
					},
				]);
			});

			it('records the rows of each project for a write on two projects', async () => {
				const [first, second] = [await createTeamProject(), await createTeamProject()];
				const b = await insertPolicy({ name: 'B', maxExecutions: 20 });

				await assignmentService.assignPolicyToProjects(b, [first.id, second.id], ACTOR);

				const [firstId, secondId] = [first.id, second.id].sort();
				const assigned = (projectId: string) => ({
					...ofProject(projectId),
					action: 'assigned',
					policyId: b,
					before: null,
					after: values('B', 20),
				});
				await expectRowsAndEvents([assigned(firstId), assigned(secondId)]);
			});

			it.each(['newProjects', 'personalProjects'] as const)(
				'records assigned for a policy on an empty %s scope, and unassigned and then assigned for another policy',
				async (scope) => {
					const a = await insertPolicy({ name: 'A', maxExecutions: 10 });
					const b = await insertPolicy({ name: 'B', maxExecutions: 20 });

					await assignmentService.assignPolicyToScope(a, scope, ACTOR);
					await assignmentService.assignPolicyToScope(b, scope, ACTOR);

					await expectRowsAndEvents([
						{
							...ofScope(scope),
							action: 'assigned',
							policyId: a,
							before: null,
							after: values('A', 10),
						},
						{
							...ofScope(scope),
							action: 'unassigned',
							policyId: a,
							before: values('A', 10),
							after: null,
						},
						{
							...ofScope(scope),
							action: 'assigned',
							policyId: b,
							before: null,
							after: values('B', 20),
						},
					]);
				},
			);

			it('records one assigned row and sends one event when the same policy is assigned to a scope again', async () => {
				const a = await insertPolicy({ name: 'A', maxExecutions: 10 });

				await assignmentService.assignPolicyToScope(a, 'newProjects', ACTOR);
				await assignmentService.assignPolicyToScope(a, 'newProjects', ACTOR);

				await expectRowsAndEvents([
					{
						...ofScope('newProjects'),
						action: 'assigned',
						policyId: a,
						before: null,
						after: values('A', 10),
					},
				]);
			});

			it('records unassigned for the removed policy of a scope, and nothing for a scope with no policy', async () => {
				const a = await insertPolicy({ name: 'A', maxExecutions: 10 });
				await assignPolicyToScope(a, 'newProjects');

				await assignmentService.unassignPolicyFromScope('personalProjects', ACTOR);
				await assignmentService.unassignPolicyFromScope('newProjects', ACTOR);

				await expectRowsAndEvents([
					{
						...ofScope('newProjects'),
						action: 'unassigned',
						policyId: a,
						before: values('A', 10),
						after: null,
					},
				]);
			});

			it('records nothing and does not reload for the same policy again, for a policy that the project does not have, and for the same project-specific limits', async () => {
				const [withPolicy, withOwn] = [await createTeamProject(), await createTeamProject()];
				const a = await insertPolicy({ name: 'A', maxExecutions: 10 });
				const other = await insertPolicy({ name: 'Other', maxExecutions: 10 });
				await assignPolicyToProject(a, withPolicy.id);
				await seedProjectSpecific(withOwn.id, 5);
				const refreshSpy = vi.spyOn(Container.get(ExecutionLimitsSnapshot), 'refreshAfterWrite');
				// A later test counts the reloads, so it must start with a new spy.
				onTestFinished(() => refreshSpy.mockRestore());

				await assignmentService.assignPolicyToProjects(a, [withPolicy.id], ACTOR);
				await assignmentService.unassignPolicyFromProjects(other, [withPolicy.id], ACTOR);
				await assignmentService.setProjectSpecificLimits(
					withOwn.id,
					{ periodUnit: 'month', maxExecutions: 5 },
					ACTOR,
				);

				await expectRowsAndEvents([]);
				expect(refreshSpy).not.toHaveBeenCalled();
			});

			it('keeps the assignments of a deleted project when the row cannot be recorded', async () => {
				const project = await createTeamProject();
				const own = await seedProjectSpecific(project.id, 5);
				vi.spyOn(Container.get(ExecutionLimitAuditRepository), 'append').mockRejectedValueOnce(
					new Error('The audit table is not available'),
				);

				await expect(deleteProjectLimits(project.id)).rejects.toThrow(
					'The audit table is not available',
				);

				expect(await policyIdsOf(project.id)).toEqual([own]);
				expect(await findPolicyRow(own)).not.toBeNull();
				expect(events).toEqual([]);
			});
		});

		it('emits one event for each row after the commit, and reloads the limits once for each write that records a row', async () => {
			const project = await createTeamProject();
			const refreshSpy = vi.spyOn(Container.get(ExecutionLimitsSnapshot), 'refreshAfterWrite');

			const { id } = await policyService.createPolicy(
				{ name: 'Free tier', periodUnit: 'month', maxExecutions: 10 },
				ACTOR,
			);
			await policyService.updatePolicy(id, { maxExecutions: 20 }, ACTOR);
			const { id: copyId } = await policyService.duplicatePolicy(id, 'Copy', ACTOR);
			await assignmentService.assignPolicyToProjects(id, [project.id], ACTOR);
			await assignmentService.unassignPolicyFromProjects(id, [project.id], ACTOR);
			await assignmentService.setProjectSpecificLimits(
				project.id,
				{ periodUnit: 'week', maxExecutions: 5 },
				ACTOR,
			);
			const [ownId] = await policyIdsOf(project.id);
			await assignmentService.removeProjectLimits(project.id, ACTOR);
			await assignmentService.assignPolicyToScope(id, 'newProjects', ACTOR);
			await assignmentService.unassignPolicyFromScope('newProjects', ACTOR);
			await policyService.deletePolicy(id, ACTOR);

			const policy = (name: string, maxExecutions: number) => ({
				name,
				periodUnit: 'month',
				maxExecutions,
			});
			const shared = { projectId: null, scope: null, updatedBy: USER_ID };
			const ofProject = { projectId: project.id, scope: null, updatedBy: USER_ID };
			const ofScope = { projectId: null, scope: 'newProjects', updatedBy: USER_ID };
			const own = { name: null, periodUnit: 'week', maxExecutions: 5 };
			expect(events).toEqual([
				{
					...shared,
					action: 'created',
					policyId: id,
					before: null,
					after: policy('Free tier', 10),
				},
				{
					...shared,
					action: 'updated',
					policyId: id,
					before: policy('Free tier', 10),
					after: policy('Free tier', 20),
				},
				{ ...shared, action: 'created', policyId: copyId, before: null, after: policy('Copy', 20) },
				{
					...ofProject,
					action: 'assigned',
					policyId: id,
					before: null,
					after: policy('Free tier', 20),
				},
				{
					...ofProject,
					action: 'unassigned',
					policyId: id,
					before: policy('Free tier', 20),
					after: null,
				},
				{ ...ofProject, action: 'created', policyId: ownId, before: null, after: own },
				{ ...ofProject, action: 'deleted', policyId: ownId, before: own, after: null },
				{
					...ofScope,
					action: 'assigned',
					policyId: id,
					before: null,
					after: policy('Free tier', 20),
				},
				{
					...ofScope,
					action: 'unassigned',
					policyId: id,
					before: policy('Free tier', 20),
					after: null,
				},
				{
					...shared,
					action: 'deleted',
					policyId: id,
					before: policy('Free tier', 20),
					after: null,
				},
			]);
			expect(await readAuditRows()).toEqual(events);
			expect(refreshSpy).toHaveBeenCalledTimes(10);
		});

		it('adds the login of a service account to the event and the row', async () => {
			await service.updateInstanceLimits(
				{ periodUnit: 'month', maxExecutions: 1000 },
				{ ...ACTOR, loginId: 'login-1' },
			);

			expect(events).toEqual([expect.objectContaining({ loginId: 'login-1' })]);
			expect(await Container.get(DataSource).manager.find(ExecutionLimitAudit)).toEqual([
				expect.objectContaining({ loginId: 'login-1' }),
			]);
		});
	});

	describe('policies', () => {
		describe('createPolicy', () => {
			it('stores the policy with a trimmed name', async () => {
				const policy = await policyService.createPolicy(
					{ name: '  Free tier  ', periodUnit: 'month', maxExecutions: 50 },
					ACTOR,
				);

				const { projectCount, ...stored } = policy;
				expect(stored).toEqual({
					id: expect.any(String),
					name: 'Free tier',
					periodUnit: 'month',
					maxExecutions: 50,
				});
				expect(projectCount).toBe(0);
				expect(await findPolicyRow(policy.id)).toEqual(stored);
			});

			it('rejects a name that another policy has, also after the trim', async () => {
				await insertPolicy({ name: 'Free tier' });

				await expect(
					policyService.createPolicy(
						{ name: ' Free tier ', periodUnit: 'month', maxExecutions: 10 },
						ACTOR,
					),
				).rejects.toThrow(ConflictError);

				expect(await policyRows()).toHaveLength(1);
			});

			it.each([
				['an empty name', ''],
				['a blank name', '   '],
				['a name with 129 characters', 'x'.repeat(129)],
			])('rejects %s', async (_, name) => {
				await expect(
					policyService.createPolicy({ name, periodUnit: 'month', maxExecutions: 10 }, ACTOR),
				).rejects.toThrow(BadRequestError);

				expect(await policyRows()).toEqual([]);
			});

			it('accepts a name with 128 characters', async () => {
				const name = 'x'.repeat(128);

				const policy = await policyService.createPolicy(
					{ name, periodUnit: 'month', maxExecutions: 10 },
					ACTOR,
				);

				expect(policy.name).toBe(name);
			});

			it.each([0, 1.5, 2_147_483_648])(
				'rejects the out of range maximum %d',
				async (maxExecutions) => {
					await expect(
						policyService.createPolicy(
							{ name: 'Policy', periodUnit: 'month', maxExecutions },
							ACTOR,
						),
					).rejects.toThrow(BadRequestError);

					expect(await policyRows()).toEqual([]);
				},
			);

			it('stores a policy with its period and no maximum, also below an instance limit', async () => {
				await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 100 }, ACTOR);

				const policy = await policyService.createPolicy(
					{ name: 'Unlimited', periodUnit: 'week', maxExecutions: null },
					ACTOR,
				);

				expect(await findPolicyRow(policy.id)).toEqual({
					id: policy.id,
					name: 'Unlimited',
					periodUnit: 'week',
					maxExecutions: null,
				});
			});

			it('rejects an unknown period', async () => {
				await expect(
					policyService.createPolicy(
						// @ts-expect-error A value that the type does not allow.
						{ name: 'Policy', periodUnit: 'year', maxExecutions: 10 },
						ACTOR,
					),
				).rejects.toThrow(BadRequestError);

				expect(await policyRows()).toEqual([]);
			});

			it('rejects a maximum above the instance limit and accepts one equal to it', async () => {
				await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 100 }, ACTOR);

				await expect(
					policyService.createPolicy(
						{ name: 'Above', periodUnit: 'month', maxExecutions: 101 },
						ACTOR,
					),
				).rejects.toThrow(BadRequestError);
				await expect(
					policyService.createPolicy(
						{ name: 'Equal', periodUnit: 'month', maxExecutions: 100 },
						ACTOR,
					),
				).resolves.toMatchObject({ name: 'Equal' });

				expect((await policyRows()).map(({ name }) => name)).toEqual(['Equal']);
			});

			it('compares the maximum with the instance limit only when the period fits in it', async () => {
				await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 100 }, ACTOR);
				const create = async (name: string, periodUnit: 'day' | 'week') =>
					await policyService.createPolicy({ name, periodUnit, maxExecutions: 101 }, ACTOR);

				await expect(create('Daily', 'day')).rejects.toThrow(BadRequestError);
				await expect(create('Weekly', 'week')).resolves.toMatchObject({ name: 'Weekly' });

				await service.updateInstanceLimits({ periodUnit: 'day', maxExecutions: 100 }, ACTOR);
				await expect(
					policyService.createPolicy(
						{ name: 'Monthly', periodUnit: 'month', maxExecutions: 1000 },
						ACTOR,
					),
				).resolves.toMatchObject({ name: 'Monthly' });
			});
		});

		describe('updatePolicy', () => {
			it('gives a new maximum to every project of the policy after one snapshot reload', async () => {
				const [first, second] = [await createTeamProject(), await createTeamProject()];
				const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 10 });
				await assignPolicyToProject(policyId, first.id);
				await assignPolicyToProject(policyId, second.id);
				await reloadSnapshot();

				await policyService.updatePolicy(policyId, { maxExecutions: 30 }, ACTOR);

				expect(service.getApplicableLimits(first.id, 'team')?.project?.maxExecutions).toBe(30);
				expect(service.getApplicableLimits(second.id, 'team')?.project?.maxExecutions).toBe(30);
			});

			it('renames a policy and keeps its maximum and its projects', async () => {
				const policyId = await insertPolicy({ name: 'Old', maxExecutions: 10 });
				await assignPolicyToProject(policyId, (await createTeamProject()).id);

				const policy = await policyService.updatePolicy(policyId, { name: ' New ' }, ACTOR);

				const { projectCount, ...stored } = policy;
				expect(stored).toEqual({
					id: policyId,
					name: 'New',
					periodUnit: 'month',
					maxExecutions: 10,
				});
				expect(projectCount).toBe(1);
				expect(await findPolicyRow(policyId)).toEqual(stored);
			});

			it('rejects a name that another policy has', async () => {
				await insertPolicy({ name: 'Taken' });
				const policyId = await insertPolicy({ name: 'Mine' });

				await expect(
					policyService.updatePolicy(policyId, { name: 'Taken' }, ACTOR),
				).rejects.toThrow(ConflictError);

				expect((await findPolicyRow(policyId))?.name).toBe('Mine');
			});

			it('rejects a maximum above the instance limit and stores nothing', async () => {
				const policyId = await insertPolicy({ maxExecutions: 10 });
				await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 100 }, ACTOR);

				await expect(
					policyService.updatePolicy(policyId, { maxExecutions: 101 }, ACTOR),
				).rejects.toThrow(BadRequestError);

				expect((await findPolicyRow(policyId))?.maxExecutions).toBe(10);
			});

			it('rejects a period change that puts the maximum above the instance limit', async () => {
				const policyId = await insertPolicy({ periodUnit: 'week', maxExecutions: 500 });
				await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 100 }, ACTOR);

				await expect(
					policyService.updatePolicy(policyId, { periodUnit: 'day' }, ACTOR),
				).rejects.toThrow(BadRequestError);

				expect((await findPolicyRow(policyId))?.periodUnit).toBe('week');
			});

			it('allows a rename when the maximum is already above a lowered instance limit', async () => {
				const policyId = await insertPolicy({ name: 'Old', maxExecutions: 500 });
				await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 100 }, ACTOR);

				await expect(
					policyService.updatePolicy(policyId, { name: 'New' }, ACTOR),
				).resolves.toMatchObject({ name: 'New', maxExecutions: 500 });
			});

			it('writes nothing for a change that keeps the name and the maximum', async () => {
				const policyId = await insertPolicy({ name: 'Same', maxExecutions: 10 });
				const updateSpy = vi.spyOn(
					Container.get(ExecutionLimitPolicyRepository),
					'updateSharedPolicy',
				);

				try {
					await policyService.updatePolicy(policyId, {}, ACTOR);
					await policyService.updatePolicy(policyId, { name: 'Same', maxExecutions: 10 }, ACTOR);
					await policyService.updatePolicy(policyId, { name: ' Same ' }, ACTOR);

					expect(updateSpy).not.toHaveBeenCalled();
				} finally {
					updateSpy.mockRestore();
				}
			});

			it.skipIf(process.env.DB_TYPE !== 'postgresdb')(
				'returns the stored id for a policy given by an id in upper case on Postgres',
				async () => {
					const policyId = await insertPolicy();

					const updated = await policyService.updatePolicy(
						policyId.toUpperCase(),
						{ maxExecutions: 20 },
						ACTOR,
					);

					expect(updated.id).toBe(policyId);
				},
			);

			it('rejects a policy that does not exist', async () => {
				await expect(
					policyService.updatePolicy(UNKNOWN_POLICY_ID, { name: 'New' }, ACTOR),
				).rejects.toThrow(NotFoundError);
			});
		});

		describe('changes of the period and the maximum', () => {
			it('changes the period and removes the maximum', async () => {
				const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 10 });

				await policyService.updatePolicy(
					policyId,
					{ periodUnit: 'day', maxExecutions: null },
					ACTOR,
				);

				expect(await findPolicyRow(policyId)).toMatchObject({
					periodUnit: 'day',
					maxExecutions: null,
				});
			});

			it('keeps the maximum when a change does not name it', async () => {
				const policyId = await insertPolicy({ maxExecutions: 10 });

				await policyService.updatePolicy(policyId, { periodUnit: 'week' }, ACTOR);

				expect(await findPolicyRow(policyId)).toMatchObject({
					periodUnit: 'week',
					maxExecutions: 10,
				});
			});

			it('does not change, copy or delete project-specific limits as a shared policy', async () => {
				const project = await createTeamProject();
				const own = await setProjectSpecific(project.id, {
					periodUnit: 'month',
					maxExecutions: 10,
				});

				await expect(policyService.updatePolicy(own, { name: 'Named' }, ACTOR)).rejects.toThrow(
					NotFoundError,
				);
				await expect(policyService.duplicatePolicy(own, 'Copy', ACTOR)).rejects.toThrow(
					NotFoundError,
				);
				await expect(policyService.deletePolicy(own, ACTOR)).rejects.toThrow(NotFoundError);
			});
		});

		describe('duplicatePolicy', () => {
			it('makes a policy with the same maximum, a new name and no assignment', async () => {
				const project = await createTeamProject();
				const source = await insertPolicy({ name: 'Source', maxExecutions: 40 });
				await assignPolicyToProject(source, project.id);

				const copy = await policyService.duplicatePolicy(source, ' Copy ', ACTOR);

				expect(copy).toEqual({
					id: expect.any(String),
					name: 'Copy',
					periodUnit: 'month',
					maxExecutions: 40,
					projectCount: 0,
				});
				expect(copy.id).not.toBe(source);
				expect((await assignments().findAllAssignments({})).map((row) => row.policyId)).toEqual([
					source,
				]);
			});

			it('rejects a name that another policy has, and a source that does not exist', async () => {
				const source = await insertPolicy({ name: 'Source' });

				await expect(policyService.duplicatePolicy(source, 'Source', ACTOR)).rejects.toThrow(
					ConflictError,
				);
				await expect(
					policyService.duplicatePolicy(UNKNOWN_POLICY_ID, 'Copy', ACTOR),
				).rejects.toThrow(NotFoundError);
				await expect(policyService.duplicatePolicy(source, '  ', ACTOR)).rejects.toThrow(
					BadRequestError,
				);
				expect(await policyRows()).toHaveLength(1);
			});

			it('rejects a copy above a lowered instance limit', async () => {
				const source = await insertPolicy({ maxExecutions: 500 });
				await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 100 }, ACTOR);

				await expect(policyService.duplicatePolicy(source, 'Copy', ACTOR)).rejects.toThrow(
					BadRequestError,
				);

				expect(await policyRows()).toHaveLength(1);
			});
		});

		describe('deletePolicy', () => {
			it('deletes a policy that no project or scope uses', async () => {
				const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 10 });

				await policyService.deletePolicy(policyId, ACTOR);

				expect(await policyRows()).toEqual([]);
			});

			it('rejects a policy that a project uses and keeps the limit', async () => {
				const project = await createTeamProject();
				const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 10 });
				await assignPolicyToProject(policyId, project.id);
				await reloadSnapshot();

				await expect(policyService.deletePolicy(policyId, ACTOR)).rejects.toThrow(ConflictError);

				expect(await policyRows()).toHaveLength(1);
				expect(await assignments().findAllAssignments({})).toHaveLength(1);
				expect(service.getApplicableLimits(project.id, 'team')?.project).not.toBeNull();
			});

			it('rejects a policy that the new-projects scope uses', async () => {
				const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 10 });
				await assignPolicyToScope(policyId, 'newProjects');

				await expect(policyService.deletePolicy(policyId, ACTOR)).rejects.toThrow(ConflictError);

				expect(await scopePolicyIds('newProjects')).toEqual([policyId]);
			});

			it('rejects a policy that the personal-projects scope uses', async () => {
				const policyId = await insertPolicy({ name: 'Personal cap', maxExecutions: 10 });
				await assignPolicyToScope(policyId, 'personalProjects');

				await expect(policyService.deletePolicy(policyId, ACTOR)).rejects.toThrow(ConflictError);

				expect(await scopePolicyIds('personalProjects')).toEqual([policyId]);
			});

			it('rejects a policy that does not exist', async () => {
				await expect(policyService.deletePolicy(UNKNOWN_POLICY_ID, ACTOR)).rejects.toThrow(
					NotFoundError,
				);
			});
		});
	});

	describe('project assignments', () => {
		it('replaces the policy of a project with the second policy', async () => {
			const project = await createTeamProject();
			const [first, second] = [await insertPolicy(), await insertPolicy()];

			await assignmentService.assignPolicyToProjects(first, [project.id], ACTOR);
			await assignmentService.assignPolicyToProjects(second, [project.id], ACTOR);

			expect(await policyIdsOf(project.id)).toEqual([second]);
		});

		it('assigns the policy one time when a project is given two times', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();

			await assignmentService.assignPolicyToProjects(policyId, [project.id, project.id], ACTOR);

			expect(await policyIdsOf(project.id)).toEqual([policyId]);
		});

		it('returns the policy that it assigned', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy({ name: 'Named', periodUnit: 'week', maxExecutions: 3 });

			await expect(
				assignmentService.assignPolicyToProjects(policyId, [project.id], ACTOR),
			).resolves.toEqual({ id: policyId, name: 'Named', periodUnit: 'week', maxExecutions: 3 });
		});

		it('gives the policy to each project', async () => {
			const [first, second] = [await createTeamProject(), await createTeamProject()];
			const policyId = await insertPolicy({ maxExecutions: 15 });

			await assignmentService.assignPolicyToProjects(policyId, [first.id, second.id], ACTOR);

			expect(await policyIdsOf(first.id)).toEqual([policyId]);
			expect(await policyIdsOf(second.id)).toEqual([policyId]);
			expect(service.getApplicableLimits(first.id, 'team')?.project?.maxExecutions).toBe(15);
			expect(service.getApplicableLimits(second.id, 'team')?.project?.maxExecutions).toBe(15);
		});

		it('replaces both policies of a project that has two', async () => {
			const project = await createTeamProject();
			const [high, low, next] = [
				await insertPolicy({ maxExecutions: 500 }),
				await insertPolicy({ maxExecutions: 5 }),
				await insertPolicy({ maxExecutions: 50 }),
			];
			await assignPolicyToProject(high, project.id);
			await assignPolicyToProject(low, project.id);

			await assignmentService.assignPolicyToProjects(next, [project.id], ACTOR);

			expect(await policyIdsOf(project.id)).toEqual([next]);
		});

		it('removes the other policy of a project that has this policy already', async () => {
			const project = await createTeamProject();
			const [applied, other] = [
				await insertPolicy({ maxExecutions: 5 }),
				await insertPolicy({ maxExecutions: 500 }),
			];
			await assignPolicyToProject(applied, project.id);
			await assignPolicyToProject(other, project.id);

			await assignmentService.assignPolicyToProjects(applied, [project.id], ACTOR);

			expect(await policyIdsOf(project.id)).toEqual([applied]);
		});

		it.skipIf(process.env.DB_TYPE !== 'postgresdb')(
			'assigns and unassigns a policy given by an id in upper case on Postgres',
			async () => {
				const project = await createTeamProject();
				const policyId = await insertPolicy();

				await assignmentService.assignPolicyToProjects(policyId.toUpperCase(), [project.id], ACTOR);
				expect(await policyIdsOf(project.id)).toEqual([policyId]);

				await assignmentService.unassignPolicyFromProjects(
					policyId.toUpperCase(),
					[project.id],
					ACTOR,
				);
				expect(await policyIdsOf(project.id)).toEqual([]);
			},
		);

		it('rejects an unknown project and assigns the policy to no project', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();

			await expect(
				assignmentService.assignPolicyToProjects(policyId, [project.id, 'unknown-project'], ACTOR),
			).rejects.toThrow('These projects do not exist: unknown-project');

			expect(await policyIdsOf(project.id)).toEqual([]);
		});

		it('rejects a personal project and assigns the policy to no project', async () => {
			const team = await createTeamProject();
			const projects = Container.get(ProjectRepository);
			const personal = await projects.save(projects.create({ name: 'Personal', type: 'personal' }));
			const policyId = await insertPolicy();

			await expect(
				assignmentService.assignPolicyToProjects(policyId, [team.id, personal.id], ACTOR),
			).rejects.toThrow(BadRequestError);

			expect(await policyIdsOf(team.id)).toEqual([]);
		});

		it('rejects a policy that does not exist', async () => {
			const project = await createTeamProject();

			await expect(
				assignmentService.assignPolicyToProjects(UNKNOWN_POLICY_ID, [project.id], ACTOR),
			).rejects.toThrow(NotFoundError);
		});

		it('removes the named policy from each matching project and leaves other assignments intact', async () => {
			const first = await createTeamProject();
			const second = await createTeamProject();
			const moved = await createTeamProject();
			const withOwn = await createTeamProject();
			const free = await createTeamProject();
			const policyA = await insertPolicy();
			const policyB = await insertPolicy();
			const own = await insertPolicy({ name: null });
			await assignPolicyToProject(policyA, first.id);
			await assignPolicyToProject(policyA, second.id);
			await assignPolicyToProject(policyB, moved.id);
			await assignPolicyToProject(own, withOwn.id);

			await assignmentService.unassignPolicyFromProjects(
				policyA,
				[first.id, second.id, moved.id, withOwn.id, free.id],
				ACTOR,
			);

			expect(await policyIdsOf(first.id)).toEqual([]);
			expect(await policyIdsOf(second.id)).toEqual([]);
			expect(await policyIdsOf(moved.id)).toEqual([policyB]);
			expect(await policyIdsOf(withOwn.id)).toEqual([own]);
			expect(await policyIdsOf(free.id)).toEqual([]);
		});

		it('lifts the limit of a deleted project after the delete commits', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy({ maxExecutions: 10 });
			await assignPolicyToProject(policyId, project.id);
			await reloadSnapshot();

			const announce = await deleteProjectLimits(project.id);
			await Container.get(ProjectRepository).delete({ id: project.id });
			expect(service.getApplicableLimits(project.id, 'team')?.project?.maxExecutions).toBe(10);
			await announce();

			expect(await policyIdsOf(project.id)).toEqual([]);
			expect(service.getApplicableLimits(project.id, 'team')?.project).toBeNull();
			const row = {
				action: 'unassigned',
				policyId,
				projectId: project.id,
				scope: null,
				before: { name: expect.any(String), periodUnit: 'month', maxExecutions: 10 },
				after: null,
				updatedBy: USER_ID,
			};
			expect(await readAuditRows()).toEqual([row]);
			expect(events).toEqual([row]);
		});

		it('deletes the project-specific limits of a deleted project', async () => {
			const project = await createTeamProject();
			const own = await insertPolicy({ name: null, periodUnit: 'week', maxExecutions: 10 });
			await assignPolicyToProject(own, project.id);

			await (await deleteProjectLimits(project.id))();

			expect(await findPolicyRow(own)).toBeNull();
			expect(await readAuditRows()).toEqual([
				{
					action: 'deleted',
					policyId: own,
					projectId: project.id,
					scope: null,
					before: { name: null, periodUnit: 'week', maxExecutions: 10 },
					after: null,
					updatedBy: USER_ID,
				},
			]);
		});

		it('takes no write lock for a deleted project with no policy', async () => {
			const project = await createTeamProject();
			const lockSpy = spyOnWriteLock();

			await (await deleteProjectLimits(project.id))();

			expect(events).toEqual([]);
			expect(await readAuditRows()).toEqual([]);
			expect(lockSpy).not.toHaveBeenCalled();
		});
	});

	describe('project-specific limits', () => {
		const limits = { periodUnit: 'week' as const, maxExecutions: 20 };

		it('creates a policy with no name and its assignment', async () => {
			const project = await createTeamProject();

			const result = await assignmentService.setProjectSpecificLimits(project.id, limits, ACTOR);

			const [policyId] = await policyIdsOf(project.id);
			expect(result).toEqual({ ...limits, policy: { id: policyId, name: null } });
			expect(await findPolicyRow(policyId)).toEqual({
				id: policyId,
				name: null,
				...limits,
			});
		});

		it('changes the same policy on a second call', async () => {
			const project = await createTeamProject();
			const own = await setProjectSpecific(project.id, limits);

			await assignmentService.setProjectSpecificLimits(
				project.id,
				{ periodUnit: 'day', maxExecutions: null },
				ACTOR,
			);

			expect(await policyIdsOf(project.id)).toEqual([own]);
			expect(await policyRows()).toHaveLength(1);
			expect(await findPolicyRow(own)).toMatchObject({
				periodUnit: 'day',
				maxExecutions: null,
			});
		});

		it('replaces a named policy of the project and keeps that policy', async () => {
			const project = await createTeamProject();
			const named = await insertPolicy();
			await assignPolicyToProject(named, project.id);

			const own = await setProjectSpecific(project.id, limits);

			expect(own).not.toBe(named);
			expect(await policyIdsOf(project.id)).toEqual([own]);
			expect(await findPolicyRow(named)).not.toBeNull();
		});

		it('deletes the project-specific limits when a named policy is assigned', async () => {
			const project = await createTeamProject();
			const own = await setProjectSpecific(project.id, limits);
			const named = await insertPolicy();

			await assignmentService.assignPolicyToProjects(named, [project.id], ACTOR);

			expect(await policyIdsOf(project.id)).toEqual([named]);
			expect(await findPolicyRow(own)).toBeNull();
		});

		it('does not unassign project-specific limits by policy id', async () => {
			const project = await createTeamProject();
			const own = await setProjectSpecific(project.id, limits);

			await expect(
				assignmentService.unassignPolicyFromProjects(own, [project.id], ACTOR),
			).rejects.toThrow(NotFoundError);

			expect(await policyIdsOf(project.id)).toEqual([own]);
		});

		it('removes the project-specific limits and the named policy assignment', async () => {
			const [withOwn, withNamed] = [await createTeamProject(), await createTeamProject()];
			const own = await setProjectSpecific(withOwn.id, limits);
			const named = await insertPolicy();
			await assignPolicyToProject(named, withNamed.id);

			await assignmentService.removeProjectLimits(withOwn.id, ACTOR);
			await assignmentService.removeProjectLimits(withNamed.id, ACTOR);

			expect(await findPolicyRow(own)).toBeNull();
			expect(await policyIdsOf(withNamed.id)).toEqual([]);
			expect(await findPolicyRow(named)).not.toBeNull();
		});

		it('rejects limits above the instance limit, for a personal project and for an unknown project', async () => {
			await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 10 }, ACTOR);
			const team = await createTeamProject();
			const projects = Container.get(ProjectRepository);
			const personal = await projects.save(projects.create({ name: 'Personal', type: 'personal' }));

			await expect(
				assignmentService.setProjectSpecificLimits(
					team.id,
					{ ...limits, periodUnit: 'month' },
					ACTOR,
				),
			).rejects.toThrow(BadRequestError);
			await expect(
				assignmentService.setProjectSpecificLimits(
					personal.id,
					{ ...limits, maxExecutions: 5 },
					ACTOR,
				),
			).rejects.toThrow(BadRequestError);
			await expect(
				assignmentService.setProjectSpecificLimits(
					'unknown-project',
					{ ...limits, maxExecutions: 5 },
					ACTOR,
				),
			).rejects.toThrow(NotFoundError);

			expect(await policyRows()).toEqual([]);
		});

		it('keeps limits above a lowered instance limit and checks each change', async () => {
			const project = await createTeamProject();
			const monthly = { periodUnit: 'month' as const, maxExecutions: 20 };
			await assignmentService.setProjectSpecificLimits(project.id, monthly, ACTOR);
			await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 10 }, ACTOR);

			await expect(
				assignmentService.setProjectSpecificLimits(project.id, monthly, ACTOR),
			).resolves.toMatchObject(monthly);
			await expect(
				assignmentService.setProjectSpecificLimits(
					project.id,
					{ ...monthly, periodUnit: 'day' },
					ACTOR,
				),
			).rejects.toThrow(BadRequestError);
			await expect(
				assignmentService.setProjectSpecificLimits(
					project.id,
					{ ...monthly, periodUnit: 'week' },
					ACTOR,
				),
			).resolves.toMatchObject({ ...monthly, periodUnit: 'week' });
		});

		describe('a project with project-specific limits and a named policy', () => {
			const oldOwn = { name: null, periodUnit: 'month' as const, maxExecutions: 50 };
			const seed = async () => {
				const project = await createTeamProject();
				const own = await insertPolicy(oldOwn);
				const named = await insertPolicy({ maxExecutions: 10 });
				await assignPolicyToProject(own, project.id);
				await assignPolicyToProject(named, project.id);

				return { projectId: project.id, own, named };
			};

			it('unassigns the named policy and leaves the project-specific limits in place', async () => {
				const { projectId, own, named } = await seed();

				await assignmentService.unassignPolicyFromProjects(named, [projectId], ACTOR);

				expect(await policyIdsOf(projectId)).toEqual([own]);
				expect(await findPolicyRow(named)).not.toBeNull();
				expect(await readAuditRows()).toEqual([
					expect.objectContaining({ action: 'unassigned', policyId: named, projectId }),
				]);
			});

			it('assign of another policy deletes the project-specific policy', async () => {
				const { projectId, own, named } = await seed();
				const next = await insertPolicy();

				await assignmentService.assignPolicyToProjects(next, [projectId], ACTOR);

				expect(await findPolicyRow(own)).toBeNull();
				expect((await policyRows()).map(({ id }) => id).sort()).toEqual([named, next].sort());
				expect(
					(await readAuditRows()).map(({ action, policyId }) => ({ action, policyId })),
				).toEqual([
					{ action: 'deleted', policyId: own },
					{ action: 'unassigned', policyId: named },
					{ action: 'assigned', policyId: next },
				]);
			});

			it('removeProjectLimits deletes the project-specific policy and the named assignment, and keeps the named policy', async () => {
				const { projectId, own, named } = await seed();

				await assignmentService.removeProjectLimits(projectId, ACTOR);

				expect(await findPolicyRow(own)).toBeNull();
				expect(await policyIdsOf(projectId)).toEqual([]);
				expect(await findPolicyRow(named)).not.toBeNull();
				expect(
					(await readAuditRows()).map(({ action, policyId }) => ({ action, policyId })),
				).toEqual([
					{ action: 'deleted', policyId: own },
					{ action: 'unassigned', policyId: named },
				]);
			});

			it('setProjectSpecificLimits changes that policy and makes it the only policy', async () => {
				const { projectId, own, named } = await seed();

				await assignmentService.setProjectSpecificLimits(projectId, limits, ACTOR);

				expect(await findPolicyRow(own)).toMatchObject(limits);
				expect(await findPolicyRow(named)).not.toBeNull();
				expect(await policyIdsOf(projectId)).toEqual([own]);
			});
		});
	});

	describe('project limit of a team project', () => {
		const createPersonalProject = async () => {
			const projects = Container.get(ProjectRepository);
			return await projects.save(projects.create({ name: 'Personal', type: 'personal' }));
		};

		it('reads null for a project with no assignment', async () => {
			const project = await createTeamProject();

			await expect(assignmentService.getProjectLimits(project.id)).resolves.toBeNull();
		});

		it('reads the project-specific limits with a null policy name', async () => {
			const project = await createTeamProject();
			const limits = { periodUnit: 'week' as const, maxExecutions: 20 };
			await assignmentService.setProjectSpecificLimits(project.id, limits, ACTOR);
			const [ownId] = await policyIdsOf(project.id);

			await expect(assignmentService.getProjectLimits(project.id)).resolves.toEqual({
				...limits,
				policy: { id: ownId, name: null },
			});
		});

		it('reads the id and name of a named policy', async () => {
			const project = await createTeamProject();
			const named = await insertPolicy({ name: 'Standard', periodUnit: 'day', maxExecutions: 7 });
			await assignPolicyToProject(named, project.id);

			await expect(assignmentService.getProjectLimits(project.id)).resolves.toEqual({
				periodUnit: 'day',
				maxExecutions: 7,
				policy: { id: named, name: 'Standard' },
			});
		});

		it('reads a maximum of null as is', async () => {
			const project = await createTeamProject();
			await assignmentService.setProjectSpecificLimits(
				project.id,
				{ periodUnit: 'month', maxExecutions: null },
				ACTOR,
			);

			await expect(assignmentService.getProjectLimits(project.id)).resolves.toMatchObject({
				periodUnit: 'month',
				maxExecutions: null,
				policy: { name: null },
			});
		});

		it('picks the named policy when it is stricter than the project-specific limits', async () => {
			const project = await createTeamProject();
			const own = await insertPolicy({ name: null, periodUnit: 'month', maxExecutions: 50 });
			const named = await insertPolicy({ name: 'Strict', periodUnit: 'month', maxExecutions: 10 });
			await assignPolicyToProject(own, project.id);
			await assignPolicyToProject(named, project.id);

			await expect(assignmentService.getProjectLimits(project.id)).resolves.toEqual({
				periodUnit: 'month',
				maxExecutions: 10,
				policy: { id: named, name: 'Strict' },
			});
		});

		it('picks the project-specific limits when they are stricter than the named policy', async () => {
			const project = await createTeamProject();
			const own = await insertPolicy({ name: null, periodUnit: 'month', maxExecutions: 10 });
			const named = await insertPolicy({ name: 'Loose', periodUnit: 'month', maxExecutions: 50 });
			await assignPolicyToProject(own, project.id);
			await assignPolicyToProject(named, project.id);

			await expect(assignmentService.getProjectLimits(project.id)).resolves.toEqual({
				periodUnit: 'month',
				maxExecutions: 10,
				policy: { id: own, name: null },
			});
		});

		it('compares policies with different periods by their daily rate', async () => {
			const project = await createTeamProject();
			const weekly = await insertPolicy({ name: 'Weekly', periodUnit: 'week', maxExecutions: 70 });
			const daily = await insertPolicy({ name: 'Daily', periodUnit: 'day', maxExecutions: 5 });
			await assignPolicyToProject(weekly, project.id);
			await assignPolicyToProject(daily, project.id);

			const result = await assignmentService.getProjectLimits(project.id);

			expect(result).toMatchObject({ policy: { id: daily, name: 'Daily' } });
		});

		it('reads the last write after a project-specific limit replaces a named policy', async () => {
			const project = await createTeamProject();
			const named = await insertPolicy({ name: 'Named', maxExecutions: 10 });
			await assignPolicyToProject(named, project.id);
			const limits = { periodUnit: 'month' as const, maxExecutions: 500 };

			await assignmentService.setProjectSpecificLimits(project.id, limits, ACTOR);

			await expect(assignmentService.getProjectLimits(project.id)).resolves.toMatchObject({
				...limits,
				policy: { name: null },
			});
		});

		it('setProjectLimit with source project sets project-specific limits', async () => {
			const project = await createTeamProject();

			const result = await assignmentService.setProjectLimit(
				project.id,
				{ source: 'project', periodUnit: 'week', maxExecutions: 20 },
				ACTOR,
			);

			const [ownId] = await policyIdsOf(project.id);
			expect(result).toEqual({
				periodUnit: 'week',
				maxExecutions: 20,
				policy: { id: ownId, name: null },
			});
			expect(await findPolicyRow(ownId)).toMatchObject({ name: null, maxExecutions: 20 });
		});

		it('setProjectLimit with source policy assigns the policy and returns its limits', async () => {
			const project = await createTeamProject();
			const named = await insertPolicy({ name: 'Standard', periodUnit: 'day', maxExecutions: 7 });

			const result = await assignmentService.setProjectLimit(
				project.id,
				{ source: 'policy', policyId: named },
				ACTOR,
			);

			expect(result).toEqual({
				periodUnit: 'day',
				maxExecutions: 7,
				policy: { id: named, name: 'Standard' },
			});
			expect(await policyIdsOf(project.id)).toEqual([named]);
		});

		it('setProjectLimit with source policy replaces project-specific limits', async () => {
			const project = await createTeamProject();
			const own = await setProjectSpecific(project.id, { periodUnit: 'week', maxExecutions: 5 });
			const named = await insertPolicy();

			await assignmentService.setProjectLimit(
				project.id,
				{ source: 'policy', policyId: named },
				ACTOR,
			);

			expect(await policyIdsOf(project.id)).toEqual([named]);
			expect(await findPolicyRow(own)).toBeNull();
		});

		it('setProjectLimit with source project replaces a named policy and keeps that policy', async () => {
			const project = await createTeamProject();
			const named = await insertPolicy();
			await assignPolicyToProject(named, project.id);

			await assignmentService.setProjectLimit(
				project.id,
				{ source: 'project', periodUnit: 'week', maxExecutions: 5 },
				ACTOR,
			);

			expect(await policyIdsOf(project.id)).not.toContain(named);
			expect(await findPolicyRow(named)).not.toBeNull();
		});

		it('setProjectLimit with source policy throws NotFoundError for an unknown policy', async () => {
			const project = await createTeamProject();

			await expect(
				assignmentService.setProjectLimit(
					project.id,
					{ source: 'policy', policyId: UNKNOWN_POLICY_ID },
					ACTOR,
				),
			).rejects.toThrow(NotFoundError);
			expect(await policyIdsOf(project.id)).toEqual([]);
		});

		it('setProjectLimit with source policy throws NotFoundError for the id of project-specific limits', async () => {
			const [source, target] = [await createTeamProject(), await createTeamProject()];
			const own = await setProjectSpecific(source.id, { periodUnit: 'week', maxExecutions: 5 });

			await expect(
				assignmentService.setProjectLimit(target.id, { source: 'policy', policyId: own }, ACTOR),
			).rejects.toThrow(NotFoundError);
			expect(await policyIdsOf(target.id)).toEqual([]);
		});

		it('setProjectLimit throws NotFoundError for an unknown project and BadRequestError for a personal project', async () => {
			const personal = await createPersonalProject();
			const named = await insertPolicy();

			await expect(
				assignmentService.setProjectLimit(
					'unknown-project',
					{ source: 'policy', policyId: named },
					ACTOR,
				),
			).rejects.toThrow(NotFoundError);
			await expect(
				assignmentService.setProjectLimit(
					personal.id,
					{ source: 'policy', policyId: named },
					ACTOR,
				),
			).rejects.toThrow(BadRequestError);
			await expect(
				assignmentService.setProjectLimit(
					personal.id,
					{ source: 'project', periodUnit: 'week', maxExecutions: 5 },
					ACTOR,
				),
			).rejects.toThrow(BadRequestError);
		});

		it('setProjectLimit with source project rejects a maximum above the instance limit', async () => {
			await service.updateInstanceLimits({ periodUnit: 'month', maxExecutions: 10 }, ACTOR);
			const project = await createTeamProject();

			await expect(
				assignmentService.setProjectLimit(
					project.id,
					{ source: 'project', periodUnit: 'month', maxExecutions: 11 },
					ACTOR,
				),
			).rejects.toThrow(BadRequestError);
			expect(await policyIdsOf(project.id)).toEqual([]);
		});

		it('getProjectLimits throws NotFoundError for an unknown project', async () => {
			await expect(assignmentService.getProjectLimits('unknown-project')).rejects.toThrow(
				NotFoundError,
			);
		});

		it('getProjectLimits reads null for a personal project when the personalProjects scope has no policy', async () => {
			const personal = await createPersonalProject();

			await expect(assignmentService.getProjectLimits(personal.id)).resolves.toBeNull();
		});

		it('getProjectLimits reads the personalProjects policy for a personal project', async () => {
			const personal = await createPersonalProject();
			const policyId = await insertPolicy({
				name: 'Personal cap',
				periodUnit: 'week',
				maxExecutions: 9,
			});
			await assignPolicyToScope(policyId, 'personalProjects');

			await expect(assignmentService.getProjectLimits(personal.id)).resolves.toEqual({
				periodUnit: 'week',
				maxExecutions: 9,
				policy: { id: policyId, name: 'Personal cap' },
			});
		});

		it('getProjectLimits ignores a direct assignment of a personal project', async () => {
			const personal = await createPersonalProject();
			const direct = await insertPolicy({ name: 'Direct', maxExecutions: 3 });
			await assignPolicyToProject(direct, personal.id);

			await expect(assignmentService.getProjectLimits(personal.id)).resolves.toBeNull();

			const scoped = await insertPolicy({ name: 'Scoped', maxExecutions: 40 });
			await assignPolicyToScope(scoped, 'personalProjects');

			await expect(assignmentService.getProjectLimits(personal.id)).resolves.toEqual({
				periodUnit: 'month',
				maxExecutions: 40,
				policy: { id: scoped, name: 'Scoped' },
			});
		});

		it('removeProjectLimits throws NotFoundError for an unknown project', async () => {
			await expect(assignmentService.removeProjectLimits('unknown-project', ACTOR)).rejects.toThrow(
				NotFoundError,
			);
		});

		it('removeProjectLimits throws BadRequestError for a personal project', async () => {
			const personal = await createPersonalProject();

			await expect(assignmentService.removeProjectLimits(personal.id, ACTOR)).rejects.toThrow(
				BadRequestError,
			);
		});

		it('removeProjectLimits emits no event and writes no audit row for an invalid project', async () => {
			await expect(assignmentService.removeProjectLimits('unknown-project', ACTOR)).rejects.toThrow(
				NotFoundError,
			);

			expect(events).toEqual([]);
			expect(await readAuditRows()).toEqual([]);
		});
	});

	describe('reading policies', () => {
		it('lists the named policies with their project counts, sorted by name', async () => {
			const project = await createTeamProject();
			const bravo = await insertPolicy({ name: 'Bravo' });
			await insertPolicy({ name: 'Alpha' });
			await insertPolicy({ name: null });
			await assignPolicyToProject(bravo, project.id);

			const page = await policyService.listPolicies({ offset: 0, limit: 10 });

			expect(page.count).toBe(2);
			expect(page.items.map(({ name, projectCount }) => [name, projectCount])).toEqual([
				['Alpha', 0],
				['Bravo', 1],
			]);
		});

		it('gets a policy with its project count', async () => {
			const project = await createTeamProject();
			const id = await insertPolicy({ name: 'Alpha' });
			await assignPolicyToProject(id, project.id);

			expect(await policyService.getPolicy(id)).toEqual({
				id,
				name: 'Alpha',
				periodUnit: 'month',
				maxExecutions: 100,
				projectCount: 1,
			});
		});

		it('throws NotFoundError for an unknown policy id', async () => {
			await expect(policyService.getPolicy(UNKNOWN_POLICY_ID)).rejects.toThrow(NotFoundError);
		});

		it('throws NotFoundError for a policy with no name', async () => {
			const id = await insertPolicy({ name: null });

			await expect(policyService.getPolicy(id)).rejects.toThrow(NotFoundError);
		});

		it('lists the projects of a policy', async () => {
			const project = await createTeamProject('Alpha');
			const id = await insertPolicy();
			await assignPolicyToProject(id, project.id);

			const page = await assignmentService.listProjectsOfPolicy(id, { offset: 0, limit: 10 });

			expect(page).toEqual({ items: [{ id: project.id, name: 'Alpha' }], count: 1 });
		});

		it('throws NotFoundError when it lists the projects of an unknown policy', async () => {
			await expect(
				assignmentService.listProjectsOfPolicy(UNKNOWN_POLICY_ID, { offset: 0, limit: 10 }),
			).rejects.toThrow(NotFoundError);
		});

		it('throws NotFoundError when it lists the projects of a policy with no name', async () => {
			const id = await insertPolicy({ name: null });

			await expect(
				assignmentService.listProjectsOfPolicy(id, { offset: 0, limit: 10 }),
			).rejects.toThrow(NotFoundError);
		});
	});

	describe('unassignPolicyFromProjects validation', () => {
		it('rejects an unknown project and removes the policy from no project', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();
			await assignPolicyToProject(policyId, project.id);

			await expect(
				assignmentService.unassignPolicyFromProjects(
					policyId,
					[project.id, 'unknown-project'],
					ACTOR,
				),
			).rejects.toThrow(NotFoundError);

			expect(await policyIdsOf(project.id)).toEqual([policyId]);
		});

		it('rejects a personal project and removes the policy from no project', async () => {
			const team = await createTeamProject();
			const projects = Container.get(ProjectRepository);
			const personal = await projects.save(projects.create({ name: 'Personal', type: 'personal' }));
			const policyId = await insertPolicy();
			await assignPolicyToProject(policyId, team.id);

			await expect(
				assignmentService.unassignPolicyFromProjects(policyId, [team.id, personal.id], ACTOR),
			).rejects.toThrow(BadRequestError);

			expect(await policyIdsOf(team.id)).toEqual([policyId]);
		});

		it('accepts a project id that appears twice', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();
			await assignPolicyToProject(policyId, project.id);

			await assignmentService.unassignPolicyFromProjects(policyId, [project.id, project.id], ACTOR);

			expect(await policyIdsOf(project.id)).toEqual([]);
		});
	});

	describe('scope assignments', () => {
		const scopePolicy = async () => await scopePolicyIds('newProjects');

		it('assigns a policy, replaces it with another and removes it', async () => {
			const [first, second] = [await insertPolicy(), await insertPolicy()];

			await assignmentService.assignPolicyToScope(first, 'newProjects', ACTOR);
			expect(await scopePolicy()).toEqual([first]);
			await assignmentService.assignPolicyToScope(second, 'newProjects', ACTOR);
			expect(await scopePolicy()).toEqual([second]);
			await assignmentService.unassignPolicyFromScope('newProjects', ACTOR);
			expect(await scopePolicy()).toEqual([]);
		});

		it('returns the id and name of the policy it assigns', async () => {
			const policyId = await insertPolicy({ name: 'Standard' });

			expect(await assignmentService.assignPolicyToScope(policyId, 'newProjects', ACTOR)).toEqual({
				id: policyId,
				name: 'Standard',
			});
		});

		it('rejects a policy that does not exist', async () => {
			await expect(
				assignmentService.assignPolicyToScope(UNKNOWN_POLICY_ID, 'newProjects', ACTOR),
			).rejects.toThrow(NotFoundError);
		});

		it('rejects the project-specific limits of a project and keeps the scope policy', async () => {
			const project = await createTeamProject();
			const own = await setProjectSpecific(project.id, { periodUnit: 'month', maxExecutions: 10 });

			await expect(
				assignmentService.assignPolicyToScope(own, 'newProjects', ACTOR),
			).rejects.toThrow(BadRequestError);
			expect(await scopePolicy()).toEqual([]);
		});

		it('reads the id and name of the scope policy, and null when the scope has none', async () => {
			const policyId = await insertPolicy({ name: 'Standard' });

			expect(await assignmentService.getScopePolicy('newProjects')).toBeNull();
			await assignmentService.assignPolicyToScope(policyId, 'newProjects', ACTOR);
			expect(await assignmentService.getScopePolicy('newProjects')).toEqual({
				id: policyId,
				name: 'Standard',
			});
		});

		it('leaves the projects that already have the policy as they are', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();
			await assignPolicyToProject(policyId, project.id);

			await assignmentService.assignPolicyToScope(policyId, 'newProjects', ACTOR);
			await assignmentService.unassignPolicyFromScope('newProjects', ACTOR);

			expect(await assignments().findAssignmentsOfProjects([project.id], {})).toHaveLength(1);
		});
	});

	describe('personal projects policy', () => {
		it('assigns a policy, replaces it with another and removes it', async () => {
			const [first, second] = [await insertPolicy(), await insertPolicy()];

			await assignmentService.assignPolicyToScope(first, 'personalProjects', ACTOR);
			expect(await scopePolicyIds('personalProjects')).toEqual([first]);
			await assignmentService.assignPolicyToScope(second, 'personalProjects', ACTOR);
			expect(await scopePolicyIds('personalProjects')).toEqual([second]);
			await assignmentService.unassignPolicyFromScope('personalProjects', ACTOR);
			expect(await scopePolicyIds('personalProjects')).toEqual([]);
		});

		it('rejects a policy that does not exist', async () => {
			await expect(
				assignmentService.assignPolicyToScope(UNKNOWN_POLICY_ID, 'personalProjects', ACTOR),
			).rejects.toThrow(NotFoundError);
		});

		it('gives personal projects the limit and leaves a team project without one', async () => {
			const [personal, team] = [await createPersonalProject(), await createTeamProject()];
			const policyId = await insertPolicy({ name: 'Personal cap', maxExecutions: 5 });

			await assignmentService.assignPolicyToScope(policyId, 'personalProjects', ACTOR);

			expect(service.getApplicableLimits(personal.id, 'personal')?.project).toMatchObject({
				maxExecutions: 5,
				policy: { id: policyId, name: 'Personal cap' },
			});
			expect(service.getApplicableLimits(team.id, 'team')?.project).toBeNull();

			await assignmentService.unassignPolicyFromScope('personalProjects', ACTOR);

			expect(service.getApplicableLimits(personal.id, 'personal')?.project).toBeNull();
		});

		it('updates the limit of personal projects when the assigned policy is updated', async () => {
			const personal = await createPersonalProject();
			const policyId = await insertPolicy({ name: 'Personal cap', maxExecutions: 5 });
			await assignmentService.assignPolicyToScope(policyId, 'personalProjects', ACTOR);

			await policyService.updatePolicy(
				policyId,
				{ name: 'Personal cap', periodUnit: 'month', maxExecutions: 12 },
				ACTOR,
			);

			expect(service.getApplicableLimits(personal.id, 'personal')?.project).toMatchObject({
				maxExecutions: 12,
				policy: { id: policyId, name: 'Personal cap' },
			});
		});
	});

	describe('new project policy', () => {
		it('gives a new team project the newProjects policy, reloads the limits in memory, and creates no settings row', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy({ maxExecutions: 10 });
			await assignPolicyToScope(policyId, 'newProjects');

			await assignmentService.assignPolicyToNewProject(project.id);

			expect(await policyIdsOf(project.id)).toEqual([policyId]);
			expect(service.getApplicableLimits(project.id, 'team')?.project?.maxExecutions).toBe(10);
			const row = {
				action: 'assigned',
				policyId,
				projectId: project.id,
				scope: null,
				before: null,
				after: { name: expect.any(String), periodUnit: 'month', maxExecutions: 10 },
				updatedBy: null,
			};
			expect(await readAuditRows()).toEqual([row]);
			expect(events).toEqual([expect.objectContaining(row)]);
			expect(await settingsRow()).toBeNull();
		});

		it('assigns no policy and takes no write lock when newProjects has no policy', async () => {
			const project = await createTeamProject();
			await assignPolicyToScope(await insertPolicy(), 'personalProjects');
			const lockSpy = spyOnWriteLock();

			await assignmentService.assignPolicyToNewProject(project.id);

			expect(await policyIdsOf(project.id)).toEqual([]);
			expect(lockSpy).not.toHaveBeenCalled();
		});

		it('keeps the policy of a project when newProjects changes later', async () => {
			const [first, second] = [await insertPolicy(), await insertPolicy()];
			await assignmentService.assignPolicyToScope(first, 'newProjects', ACTOR);
			const early = await createTeamProject();
			await assignmentService.assignPolicyToNewProject(early.id);

			await assignmentService.assignPolicyToScope(second, 'newProjects', ACTOR);
			const middle = await createTeamProject();
			await assignmentService.assignPolicyToNewProject(middle.id);

			await assignmentService.unassignPolicyFromScope('newProjects', ACTOR);
			const late = await createTeamProject();
			await assignmentService.assignPolicyToNewProject(late.id);

			expect(await policyIdsOf(early.id)).toEqual([first]);
			expect(await policyIdsOf(middle.id)).toEqual([second]);
			expect(await policyIdsOf(late.id)).toEqual([]);
		});

		it('assigns no policy after the newProjects scope is cleared', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();
			await assignPolicyToScope(policyId, 'newProjects');
			await assignmentService.unassignPolicyFromScope('newProjects', ACTOR);

			await assignmentService.assignPolicyToNewProject(project.id);

			expect(await policyIdsOf(project.id)).toEqual([]);
		});

		it('assigns no policy when the newProjects policy is removed before the lock', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();
			const findSpy = vi
				.spyOn(assignments(), 'findScopePolicyId')
				.mockResolvedValueOnce(policyId)
				.mockResolvedValueOnce(null);

			try {
				await expect(
					assignmentService.assignPolicyToNewProject(project.id),
				).resolves.toBeUndefined();
			} finally {
				findSpy.mockRestore();
			}

			expect(await policyIdsOf(project.id)).toEqual([]);
		});

		it('rejects a project that does not exist', async () => {
			await assignPolicyToScope(await insertPolicy(), 'newProjects');

			await expect(assignmentService.assignPolicyToNewProject('unknown-project')).rejects.toThrow();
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

	describe('telemetry reports', () => {
		type SavedEvent = ExecutionLimitsEventMap['execution-limit-policy-saved'];
		type AssignmentsEvent = ExecutionLimitsEventMap['execution-limit-policy-assignments-updated'];
		const saved: SavedEvent[] = [];
		const assignmentsUpdated: AssignmentsEvent[] = [];
		const limits: ExecutionLimits = { periodUnit: 'week', maxExecutions: 40 };

		beforeAll(() => {
			const eventService = Container.get(EventService);
			eventService.on('execution-limit-policy-saved', (event) => saved.push(event));
			eventService.on('execution-limit-policy-assignments-updated', (event) =>
				assignmentsUpdated.push(event),
			);
		});

		const clearReports = () => {
			saved.length = 0;
			assignmentsUpdated.length = 0;
		};

		beforeEach(clearReports);

		const newPolicy = async (maxExecutions: number | null = 20) =>
			await policyService.createPolicy(
				{ name: `Policy ${Math.random()}`, periodUnit: 'month', maxExecutions },
				ACTOR,
			);

		it('reports a created shared policy', async () => {
			const policy = await policyService.createPolicy(
				{ name: 'Free tier', periodUnit: 'month', maxExecutions: 50 },
				ACTOR,
			);

			expect(saved).toEqual([
				{
					...ACTOR,
					action: 'created',
					policyScope: 'shared',
					policyId: policy.id,
					periodUnit: 'month',
					maxExecutions: 50,
					projectCount: 0,
				},
			]);
			expect(assignmentsUpdated).toEqual([]);
		});

		it('reports an updated shared policy with its new values and project count', async () => {
			const policy = await newPolicy();
			const project = await createTeamProject();
			await assignmentService.assignPolicyToProjects(policy.id, [project.id], ACTOR);
			clearReports();

			await policyService.updatePolicy(policy.id, { periodUnit: 'week', maxExecutions: 30 }, ACTOR);

			expect(saved).toEqual([
				expect.objectContaining({
					action: 'updated',
					policyScope: 'shared',
					policyId: policy.id,
					periodUnit: 'week',
					maxExecutions: 30,
					projectCount: 1,
				}),
			]);
		});

		it('reports a duplicated policy with the id of the copy', async () => {
			const original = await newPolicy(25);
			clearReports();

			const copy = await policyService.duplicatePolicy(original.id, 'Copy', ACTOR);

			expect(saved).toEqual([
				expect.objectContaining({
					action: 'duplicated',
					policyScope: 'shared',
					policyId: copy.id,
					maxExecutions: 25,
					projectCount: 0,
				}),
			]);
			expect(copy.id).not.toBe(original.id);
		});

		it('reports a deleted policy with the values it had', async () => {
			const policy = await newPolicy(null);
			clearReports();

			await policyService.deletePolicy(policy.id, ACTOR);

			expect(saved).toEqual([
				expect.objectContaining({
					action: 'deleted',
					policyScope: 'shared',
					policyId: policy.id,
					periodUnit: 'month',
					maxExecutions: null,
					projectCount: 0,
				}),
			]);
		});

		it('reports the projects of an assign as a deduplicated count', async () => {
			const policy = await newPolicy();
			const [first, second] = [await createTeamProject(), await createTeamProject()];

			await assignmentService.assignPolicyToProjects(
				policy.id,
				[first.id, second.id, first.id],
				ACTOR,
			);

			expect(assignmentsUpdated).toEqual([
				{
					...ACTOR,
					action: 'assigned',
					target: 'projects',
					policyId: policy.id,
					projectCount: 2,
				},
			]);
		});

		it('reports an unassign of projects, counting a repeated id once', async () => {
			const policy = await newPolicy();
			const project = await createTeamProject();
			await assignmentService.assignPolicyToProjects(policy.id, [project.id], ACTOR);
			clearReports();

			await assignmentService.unassignPolicyFromProjects(
				policy.id,
				[project.id, project.id],
				ACTOR,
			);

			expect(assignmentsUpdated).toEqual([
				expect.objectContaining({
					action: 'unassigned',
					target: 'projects',
					policyId: policy.id,
					projectCount: 1,
				}),
			]);
		});

		it('reports the own limits that a shared policy replaces as deleted', async () => {
			const project = await createTeamProject();
			const policy = await newPolicy();
			await assignmentService.setProjectSpecificLimits(project.id, limits, ACTOR);
			clearReports();

			await assignmentService.assignPolicyToProjects(policy.id, [project.id], ACTOR);

			expect(saved).toEqual([
				expect.objectContaining({
					action: 'deleted',
					policyScope: 'project',
					periodUnit: 'week',
					maxExecutions: 40,
					projectCount: 0,
				}),
			]);
			expect(assignmentsUpdated).toEqual([
				expect.objectContaining({ action: 'assigned', policyId: policy.id, projectCount: 1 }),
			]);
		});

		it('reports one unassignment for each shared policy that an assign replaces', async () => {
			const [old, next] = [await newPolicy(), await newPolicy()];
			const [first, second, third] = [
				await createTeamProject(),
				await createTeamProject(),
				await createTeamProject(),
			];
			await assignmentService.assignPolicyToProjects(old.id, [first.id, second.id], ACTOR);
			await assignmentService.assignPolicyToProjects(next.id, [third.id], ACTOR);
			clearReports();

			await assignmentService.assignPolicyToProjects(
				next.id,
				[first.id, second.id, third.id],
				ACTOR,
			);

			expect(saved).toEqual([]);
			expect(assignmentsUpdated).toEqual([
				expect.objectContaining({ action: 'assigned', policyId: next.id, projectCount: 3 }),
				expect.objectContaining({ action: 'unassigned', policyId: old.id, projectCount: 2 }),
			]);
		});

		it('reports the shared policy that own limits replace as unassigned', async () => {
			const project = await createTeamProject();
			const policy = await newPolicy();
			await assignmentService.assignPolicyToProjects(policy.id, [project.id], ACTOR);
			clearReports();

			await assignmentService.setProjectSpecificLimits(project.id, limits, ACTOR);

			expect(saved).toEqual([
				expect.objectContaining({ action: 'created', policyScope: 'project' }),
			]);
			expect(assignmentsUpdated).toEqual([
				expect.objectContaining({
					action: 'unassigned',
					target: 'projects',
					policyId: policy.id,
					projectCount: 1,
				}),
			]);
		});

		it('reports no event when an unassign names no projects', async () => {
			const policy = await newPolicy();

			await assignmentService.unassignPolicyFromProjects(policy.id, [], ACTOR);

			expect(assignmentsUpdated).toEqual([]);
		});

		it('reports the first own limits of a project as created', async () => {
			const project = await createTeamProject();

			await assignmentService.setProjectSpecificLimits(project.id, limits, ACTOR);

			expect(saved).toEqual([
				{
					...ACTOR,
					action: 'created',
					policyScope: 'project',
					policyId: null,
					periodUnit: 'week',
					maxExecutions: 40,
					projectCount: 1,
				},
			]);
		});

		it('reports a change of own limits as updated', async () => {
			const project = await createTeamProject();
			await assignmentService.setProjectSpecificLimits(project.id, limits, ACTOR);
			clearReports();

			await assignmentService.setProjectSpecificLimits(
				project.id,
				{ periodUnit: 'day', maxExecutions: 5 },
				ACTOR,
			);

			expect(saved).toEqual([
				expect.objectContaining({
					action: 'updated',
					policyScope: 'project',
					policyId: null,
					periodUnit: 'day',
					maxExecutions: 5,
					projectCount: 1,
				}),
			]);
		});

		it('reports the removal of own limits with the old values', async () => {
			const project = await createTeamProject();
			await assignmentService.setProjectSpecificLimits(project.id, limits, ACTOR);
			clearReports();

			await assignmentService.removeProjectLimits(project.id, ACTOR);

			expect(saved).toEqual([
				expect.objectContaining({
					action: 'deleted',
					policyScope: 'project',
					policyId: null,
					periodUnit: 'week',
					maxExecutions: 40,
					projectCount: 0,
				}),
			]);
		});

		it('reports the removal of a shared policy as an unassignment', async () => {
			const project = await createTeamProject();
			const policy = await newPolicy();
			await assignmentService.assignPolicyToProjects(policy.id, [project.id], ACTOR);
			clearReports();

			await assignmentService.removeProjectLimits(project.id, ACTOR);

			expect(saved).toEqual([]);
			expect(assignmentsUpdated).toEqual([
				{
					...ACTOR,
					action: 'unassigned',
					target: 'projects',
					policyId: policy.id,
					projectCount: 1,
				},
			]);
		});

		it('reports the removal from the rows that it reads under the lock', async () => {
			const project = await createTeamProject();
			const policy = await newPolicy();
			await assignmentService.assignPolicyToProjects(policy.id, [project.id], ACTOR);
			clearReports();
			// The read before the lock sees project-specific limits that a later write replaced.
			const staleRead = vi.spyOn(assignments(), 'findAssignmentsOfProjects').mockResolvedValueOnce([
				{
					policyId: UNKNOWN_POLICY_ID,
					projectId: project.id,
					name: null,
					periodUnit: 'week',
					maxExecutions: 5,
				},
			]);

			try {
				await assignmentService.removeProjectLimits(project.id, ACTOR);
			} finally {
				staleRead.mockRestore();
			}

			expect(saved).toEqual([]);
			expect(assignmentsUpdated).toEqual([
				{
					...ACTOR,
					action: 'unassigned',
					target: 'projects',
					policyId: policy.id,
					projectCount: 1,
				},
			]);
		});

		it('reports nothing when the project has no limit to remove', async () => {
			const project = await createTeamProject();

			await assignmentService.removeProjectLimits(project.id, ACTOR);

			expect(saved).toEqual([]);
			expect(assignmentsUpdated).toEqual([]);
		});

		it('reports a policy assigned to the newProjects scope with no project count', async () => {
			const policy = await newPolicy();

			await assignmentService.assignPolicyToScope(policy.id, 'newProjects', ACTOR);

			expect(assignmentsUpdated).toEqual([
				{
					...ACTOR,
					action: 'assigned',
					target: 'newProjects',
					policyId: policy.id,
					projectCount: null,
				},
			]);
		});

		it('reports a policy removed from a scope with the id it had', async () => {
			const policy = await newPolicy();
			await assignmentService.assignPolicyToScope(policy.id, 'newProjects', ACTOR);
			clearReports();

			await assignmentService.unassignPolicyFromScope('newProjects', ACTOR);

			expect(assignmentsUpdated).toEqual([
				expect.objectContaining({
					action: 'unassigned',
					target: 'newProjects',
					policyId: policy.id,
					projectCount: null,
				}),
			]);
		});

		it('reports nothing when the scope has no policy to remove', async () => {
			await assignmentService.unassignPolicyFromScope('newProjects', ACTOR);
			clearReports();

			await assignmentService.unassignPolicyFromScope('newProjects', ACTOR);

			expect(assignmentsUpdated).toEqual([]);
		});

		it('reports an update of the instance limit with the instance values', async () => {
			await service.updateInstanceLimits({ periodUnit: 'week', maxExecutions: 1000 }, ACTOR);

			expect(saved).toEqual([
				{
					...ACTOR,
					action: 'updated',
					policyScope: 'instance',
					policyId: null,
					periodUnit: 'week',
					maxExecutions: 1000,
					projectCount: null,
				},
			]);
		});

		it('passes the public API client through to the report', async () => {
			const policy = await policyService.createPolicy(
				{ name: 'Public', periodUnit: 'month', maxExecutions: 10 },
				{ userId: USER_ID, publicApi: 'other' },
			);

			expect(saved).toEqual([
				expect.objectContaining({ userId: USER_ID, publicApi: 'other', policyId: policy.id }),
			]);
		});

		it('reports nothing when the write throws', async () => {
			await policyService.createPolicy(
				{ name: 'Taken', periodUnit: 'month', maxExecutions: 10 },
				ACTOR,
			);
			clearReports();

			await expect(
				policyService.createPolicy(
					{ name: 'Taken', periodUnit: 'month', maxExecutions: 10 },
					ACTOR,
				),
			).rejects.toThrow(ConflictError);

			expect(saved).toEqual([]);
		});

		it('reports nothing for the policy removal of a deleted project', async () => {
			const project = await createTeamProject();
			await setProjectSpecific(project.id, limits);
			clearReports();

			await deleteProjectLimits(project.id);

			expect(saved).toEqual([]);
			expect(assignmentsUpdated).toEqual([]);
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

				expect(limits).toEqual(service.getApplicableLimits(projectId, 'team')?.project);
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

	describe('write lock', () => {
		const unchanged = { result: undefined, changes: [] };

		// Waits until a second write waits for the write lock, so the test checks the lock and not
		// the timing. SQLite has no lock table, and its single write connection makes the second
		// write wait, so a short pause is enough there.
		const untilAWriteWaitsForTheLock = async () => {
			if (Container.get(DatabaseConfig).type !== 'postgresdb') return await sleep(50);
			for (let attempt = 0; attempt < 100; attempt++) {
				const [{ waiting }]: Array<{ waiting: number }> = await Container.get(DataSource).query(
					`SELECT count(*)::int AS waiting FROM pg_locks
					WHERE locktype = 'advisory' AND objid = $1 AND objsubid = 1 AND NOT granted
					AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
					[DbLock.EXECUTION_LIMITS],
				);
				if (waiting > 0) return;
				await sleep(20);
			}
			throw new Error('No write waits for the write lock');
		};

		// Runs a project delete that removes the policy of the project, resolves `lockTaken` once
		// it holds the write lock, and runs `finish` after `release`. The test end resolves
		// `release`, so a failed assertion does not leave the transaction open for the next test.
		const startProjectDelete = async (
			projectId: string,
			lockTaken: IDeferredPromise<void>,
			release: IDeferredPromise<void>,
			finish: () => Promise<void>,
		) => {
			const projectDelete = Container.get(TransactionRunner).run({}, async (ctx) => {
				const announce = await assignmentService.removePolicyOfDeletedProject(
					projectId,
					USER_ID,
					undefined,
					ctx,
				);
				lockTaken.resolve();
				await release.promise;
				await finish();
				return announce;
			});
			onTestFinished(async () => {
				release.resolve();
				await projectDelete.catch(() => {});
			});
			return await projectDelete;
		};

		it('runs two parallel limit writes one after the other, and creates no settings row', async () => {
			const writer = Container.get(ExecutionLimitWriter);
			const order: string[] = [];
			const firstEntered = createDeferredPromise();
			const releaseFirst = createDeferredPromise();
			onTestFinished(() => releaseFirst.resolve());

			const first = writer.commit(ACTOR, async () => {
				order.push('first');
				firstEntered.resolve();
				await releaseFirst.promise;
				order.push('first done');
				return unchanged;
			});
			await firstEntered.promise;
			const second = writer.commit(ACTOR, async () => {
				order.push('second');
				return unchanged;
			});
			await untilAWriteWaitsForTheLock();
			expect(order).toEqual(['first']);

			releaseFirst.resolve();
			await Promise.all([first, second]);

			expect(order).toEqual(['first', 'first done', 'second']);
			expect(await settingsRow()).toBeNull();
		});

		it('holds the lock of a project delete until its transaction commits, and creates no settings row', async () => {
			const project = await createTeamProject();
			await setProjectSpecific(project.id, { periodUnit: 'week', maxExecutions: 10 });
			const order: string[] = [];
			const lockTaken = createDeferredPromise();
			const releaseDelete = createDeferredPromise();

			const projectDelete = startProjectDelete(project.id, lockTaken, releaseDelete, async () => {
				order.push('delete done');
			});
			await lockTaken.promise;
			const write = Container.get(ExecutionLimitWriter).commit(ACTOR, async () => {
				order.push('write');
				return unchanged;
			});
			await untilAWriteWaitsForTheLock();
			expect(order).toEqual([]);

			releaseDelete.resolve();
			await (await projectDelete)();
			await write;

			expect(order).toEqual(['delete done', 'write']);
			expect(await policyIdsOf(project.id)).toEqual([]);
			expect(await settingsRow()).toBeNull();
		});

		it('releases the lock when a project delete transaction rolls back', async () => {
			const project = await createTeamProject();
			const policyId = await setProjectSpecific(project.id, {
				periodUnit: 'week',
				maxExecutions: 10,
			});
			const order: string[] = [];
			const lockTaken = createDeferredPromise();
			const releaseDelete = createDeferredPromise();

			const projectDelete = startProjectDelete(project.id, lockTaken, releaseDelete, async () => {
				order.push('delete failed');
				throw new Error('Project delete failed');
			});
			await lockTaken.promise;
			const write = Container.get(ExecutionLimitWriter).commit(ACTOR, async () => {
				order.push('write');
				return unchanged;
			});
			await untilAWriteWaitsForTheLock();
			expect(order).toEqual([]);

			releaseDelete.resolve();
			await expect(projectDelete).rejects.toThrow('Project delete failed');
			await write;

			expect(order).toEqual(['delete failed', 'write']);
			expect(await policyIdsOf(project.id)).toEqual([policyId]);
		});
	});
});
