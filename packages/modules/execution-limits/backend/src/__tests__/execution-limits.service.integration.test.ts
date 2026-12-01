import { DEFAULT_EXECUTION_LIMIT_SETTINGS } from '@n8n/api-types';
import { LicenseState } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { ProjectRepository, SettingsRepository, TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';

import { ExecutionLimitAudit } from '../execution-limit-audit.entity';
import { ExecutionLimitAuditRepository } from '../execution-limit-audit.repository';
import { ExecutionLimitPolicy } from '../execution-limit-policy.entity';
import { ExecutionLimitPolicyRepository } from '../execution-limit-policy.repository';
import { ExecutionLimitSettingsStore } from '../execution-limit-settings.store';
import type { ExecutionLimitsEventMap } from '../execution-limits.events';
import { ExecutionLimitsService } from '../execution-limits.service';
import { ExecutionLimitsSnapshot } from '../execution-limits-snapshot';
import { assignPolicyToProject, assignPolicyToScope, insertPolicy } from './policy-rows';

const USER_ID = '0b0f6f3e-6a53-4f0c-9d3b-2f2a8f1c5e11';
const UNKNOWN_POLICY_ID = '0b0f6f3e-6a53-4f0c-9d3b-2f2a8f1c5e12';

describe('ExecutionLimitsService', () => {
	let service: ExecutionLimitsService;
	let isLicensedSpy: ReturnType<typeof vi.spyOn>;
	const events: Array<ExecutionLimitsEventMap['execution-limit-updated']> = [];

	beforeAll(async () => {
		await testModules.loadModules(['execution-limits'], {
			'execution-limits': async () => await import('../execution-limits.module.js'),
		});
		await testDb.init();
		service = Container.get(ExecutionLimitsService);
		Container.get(EventService).on('execution-limit-updated', (event) => events.push(event));
	});

	beforeEach(async () => {
		isLicensedSpy = vi
			.spyOn(Container.get(LicenseState), 'isExecutionLimitsLicensed')
			.mockReturnValue(true);
		await testDb.truncate(['Project', 'Settings', 'ExecutionLimitAudit']);
		await Container.get(DataSource).getRepository(ExecutionLimitPolicy).delete({});
		events.length = 0;
	});

	afterEach(() => {
		isLicensedSpy.mockRestore();
	});

	async function readAuditRows() {
		return await Container.get(DataSource).manager.find(ExecutionLimitAudit, {
			select: {
				projectId: true,
				policyId: true,
				field: true,
				oldValue: true,
				newValue: true,
				updatedBy: true,
			},
			order: { id: 'ASC' },
		});
	}

	afterAll(async () => {
		await testDb.terminate();
	});

	const policyRows = async () =>
		await Container.get(DataSource).getRepository(ExecutionLimitPolicy).find();
	const repository = () => Container.get(ExecutionLimitPolicyRepository);
	const policyIdsOf = async (projectId: string) =>
		(await repository().findProjectPolicies({}, [projectId])).map(({ policyId }) => policyId);

	describe('settings', () => {
		it('reads the default settings when none were saved', async () => {
			expect(await service.getSettings()).toEqual(DEFAULT_EXECUTION_LIMIT_SETTINGS);
		});

		it('saves the first change on top of the default settings', async () => {
			const saved = await service.updateSettings({ instanceMaxExecutions: 1000 }, USER_ID);

			const expected = { ...DEFAULT_EXECUTION_LIMIT_SETTINGS, instanceMaxExecutions: 1000 };
			expect(saved).toEqual(expected);
			expect(await service.getSettings()).toEqual(expected);
		});

		it('keeps the settings that a change does not name', async () => {
			await service.updateSettings({ periodUnit: 'week', instanceMaxExecutions: 1000 }, USER_ID);

			await service.updateSettings({ instanceMaxExecutions: 500 }, USER_ID);

			expect(await service.getSettings()).toEqual({
				periodUnit: 'week',
				instanceMaxExecutions: 500,
			});
		});

		it('removes a limit that a change sets to null', async () => {
			await service.updateSettings({ instanceMaxExecutions: 1000 }, USER_ID);

			await service.updateSettings({ instanceMaxExecutions: null }, USER_ID);

			expect((await service.getSettings()).instanceMaxExecutions).toBeNull();
		});

		it('rejects a change that is not valid and stores nothing', async () => {
			await service.updateSettings({ instanceMaxExecutions: 1000 }, USER_ID);

			await expect(service.updateSettings({ instanceMaxExecutions: 0 }, USER_ID)).rejects.toThrow(
				BadRequestError,
			);

			expect((await service.getSettings()).instanceMaxExecutions).toBe(1000);
			expect(events).toHaveLength(1);
			expect(await readAuditRows()).toHaveLength(1);
		});

		const saveRowOfOlderVersion = async () =>
			await Container.get(SettingsRepository).upsertByKey(
				'features.executionLimits',
				JSON.stringify({
					periodUnit: 'week',
					instanceMaxExecutions: 1000,
					defaultProjectMaxExecutions: 50,
				}),
				false,
				{},
			);

		it('reads a row that an older version saved with a default project limit', async () => {
			await saveRowOfOlderVersion();

			const settings = await service.getSettings();

			expect(settings).toEqual({ periodUnit: 'week', instanceMaxExecutions: 1000 });
			expect(settings).not.toHaveProperty('defaultProjectMaxExecutions');
		});

		it('saves a change on top of a row that has a default project limit, without that key', async () => {
			await saveRowOfOlderVersion();

			const saved = await service.updateSettings({ instanceMaxExecutions: 500 }, USER_ID);

			expect(saved).toEqual({ periodUnit: 'week', instanceMaxExecutions: 500 });
			const row = await Container.get(SettingsRepository).findByKey('features.executionLimits');
			expect(JSON.parse(row?.value ?? '{}')).toEqual({
				periodUnit: 'week',
				instanceMaxExecutions: 500,
			});
		});
	});

	describe('getApplicableLimits', () => {
		it('returns the saved instance limit from memory after each write', async () => {
			const project = await createTeamProject();

			await service.updateSettings({ periodUnit: 'day', instanceMaxExecutions: 1000 }, USER_ID);
			expect(service.getApplicableLimits(project.id)).toEqual({
				periodUnit: 'day',
				instanceMaxExecutions: 1000,
				projectMaxExecutions: null,
				projectPeriodUnit: null,
				projectPolicy: null,
			});

			await service.updateSettings({ instanceMaxExecutions: null }, USER_ID);
			expect(service.getApplicableLimits(project.id)?.instanceMaxExecutions).toBeNull();
		});

		it('returns the limit of the policy of a project after a snapshot reload', async () => {
			const [limited, free] = [await createTeamProject(), await createTeamProject()];
			await assignPolicyToProject(await insertPolicy({ maxExecutions: 25 }), limited.id);

			await Container.get(ExecutionLimitsSnapshot).reload();

			expect(service.getApplicableLimits(limited.id)?.projectMaxExecutions).toBe(25);
			expect(service.getApplicableLimits(free.id)?.projectMaxExecutions).toBeNull();
		});
		it('applies the lowest policy of a project with two rows, and names that policy', async () => {
			const project = await createTeamProject();
			const high = await insertPolicy({ name: 'High', maxExecutions: 500 });
			const low = await insertPolicy({ name: 'Low', maxExecutions: 20 });
			await assignPolicyToProject(high, project.id);
			await assignPolicyToProject(low, project.id);

			await Container.get(ExecutionLimitsSnapshot).reload();

			expect(service.getApplicableLimits(project.id)).toMatchObject({
				projectMaxExecutions: 20,
				projectPolicy: { id: low, name: 'Low' },
			});
		});

		it('accepts an instance limit below the policy of a project and keeps the policy', async () => {
			const project = await createTeamProject();
			await assignPolicyToProject(await insertPolicy({ maxExecutions: 500 }), project.id);

			await service.updateSettings({ instanceMaxExecutions: 100 }, USER_ID);

			expect(service.getApplicableLimits(project.id)).toMatchObject({
				instanceMaxExecutions: 100,
				projectMaxExecutions: 500,
			});
		});
	});

	describe('audit', () => {
		it('records one row and emits one event for each setting that is set, changed or removed', async () => {
			await service.updateSettings({ periodUnit: 'week', instanceMaxExecutions: 1000 }, USER_ID);
			await service.updateSettings({ instanceMaxExecutions: 500 }, USER_ID);
			await service.updateSettings({ instanceMaxExecutions: null }, null);

			const instance = { projectId: null, policyId: null, updatedBy: USER_ID };
			expect(events).toEqual([
				{ ...instance, field: 'periodUnit', oldValue: 'month', newValue: 'week' },
				{ ...instance, field: 'instanceMaxExecutions', oldValue: null, newValue: 1000 },
				{ ...instance, field: 'instanceMaxExecutions', oldValue: 1000, newValue: 500 },
				{
					...instance,
					field: 'instanceMaxExecutions',
					oldValue: 500,
					newValue: null,
					updatedBy: null,
				},
			]);
			expect(await readAuditRows()).toEqual(events);
		});

		it('records and emits nothing for a write that changes no value', async () => {
			await service.updateSettings({ instanceMaxExecutions: 1000 }, USER_ID);
			events.length = 0;
			const rowsBefore = await readAuditRows();

			await service.updateSettings({ instanceMaxExecutions: 1000 }, USER_ID);

			expect(events).toEqual([]);
			expect(await readAuditRows()).toEqual(rowsBefore);
		});

		it('keeps the limit and emits nothing when the row cannot be recorded', async () => {
			vi.spyOn(Container.get(ExecutionLimitAuditRepository), 'append').mockRejectedValueOnce(
				new Error('The audit table is not available'),
			);

			await expect(
				service.updateSettings({ instanceMaxExecutions: 1000 }, USER_ID),
			).rejects.toThrow('The audit table is not available');

			expect((await service.getSettings()).instanceMaxExecutions).toBeNull();
			expect(events).toEqual([]);
		});

		it('adds the login of a service account to the event and the row', async () => {
			await service.updateSettings({ instanceMaxExecutions: 1000 }, USER_ID, 'login-1');

			expect(events).toEqual([expect.objectContaining({ loginId: 'login-1' })]);
			expect(await Container.get(DataSource).manager.find(ExecutionLimitAudit)).toEqual([
				expect.objectContaining({ loginId: 'login-1' }),
			]);
		});
	});

	describe('policies', () => {
		const reload = async () => await Container.get(ExecutionLimitsSnapshot).reload();

		describe('createPolicy', () => {
			it('stores the policy with a trimmed name and records one row and one event', async () => {
				const policy = await service.createPolicy(
					{ name: '  Free tier  ', periodUnit: 'month', maxExecutions: 50 },
					USER_ID,
				);

				expect(policy).toEqual({
					id: expect.any(String),
					name: 'Free tier',
					periodUnit: 'month',
					maxExecutions: 50,
				});
				expect(await repository().findPolicy(policy.id, {})).toEqual(policy);
				const expected = {
					projectId: null,
					policyId: policy.id,
					field: 'policy',
					oldValue: null,
					newValue: { name: 'Free tier', periodUnit: 'month', maxExecutions: 50 },
					updatedBy: USER_ID,
				};
				expect(await readAuditRows()).toEqual([expected]);
				expect(events).toEqual([expected]);
			});

			it('rejects a name that another policy has, also after the trim', async () => {
				await insertPolicy({ name: 'Free tier' });

				await expect(
					service.createPolicy(
						{ name: ' Free tier ', periodUnit: 'month', maxExecutions: 10 },
						USER_ID,
					),
				).rejects.toThrow(ConflictError);

				expect(await policyRows()).toHaveLength(1);
				expect(events).toEqual([]);
				expect(await readAuditRows()).toEqual([]);
			});

			it.each([
				['an empty name', ''],
				['a blank name', '   '],
				['a name with 129 characters', 'x'.repeat(129)],
			])('rejects %s', async (_, name) => {
				await expect(
					service.createPolicy({ name, periodUnit: 'month', maxExecutions: 10 }, USER_ID),
				).rejects.toThrow(BadRequestError);

				expect(await policyRows()).toEqual([]);
			});

			it('accepts a name with 128 characters', async () => {
				const name = 'x'.repeat(128);

				const policy = await service.createPolicy(
					{ name, periodUnit: 'month', maxExecutions: 10 },
					USER_ID,
				);

				expect(policy.name).toBe(name);
			});

			it.each([0, 1.5, 2_147_483_648])(
				'rejects the out of range maximum %d',
				async (maxExecutions) => {
					await expect(
						service.createPolicy({ name: 'Policy', periodUnit: 'month', maxExecutions }, USER_ID),
					).rejects.toThrow(BadRequestError);

					expect(await policyRows()).toEqual([]);
				},
			);

			it('stores a policy with its period and no maximum, also below an instance limit', async () => {
				await service.updateSettings({ instanceMaxExecutions: 100 }, USER_ID);

				const policy = await service.createPolicy(
					{ name: 'Unlimited', periodUnit: 'week', maxExecutions: null },
					USER_ID,
				);

				expect(await repository().findPolicy(policy.id, {})).toEqual({
					id: policy.id,
					name: 'Unlimited',
					periodUnit: 'week',
					maxExecutions: null,
				});
			});

			it('rejects an unknown period', async () => {
				await expect(
					service.createPolicy(
						// @ts-expect-error A value that the type does not allow.
						{ name: 'Policy', periodUnit: 'year', maxExecutions: 10 },
						USER_ID,
					),
				).rejects.toThrow(BadRequestError);

				expect(await policyRows()).toEqual([]);
			});

			it('rejects a maximum above the instance limit and accepts one equal to it', async () => {
				await service.updateSettings({ instanceMaxExecutions: 100 }, USER_ID);
				events.length = 0;

				await expect(
					service.createPolicy({ name: 'Above', periodUnit: 'month', maxExecutions: 101 }, USER_ID),
				).rejects.toThrow(BadRequestError);
				await expect(
					service.createPolicy({ name: 'Equal', periodUnit: 'month', maxExecutions: 100 }, USER_ID),
				).resolves.toMatchObject({ name: 'Equal' });

				expect((await policyRows()).map(({ name }) => name)).toEqual(['Equal']);
				expect(events).toHaveLength(1);
			});
		});

		describe('updatePolicy', () => {
			it('gives a new maximum to every project of the policy after one snapshot reload', async () => {
				const [first, second] = [await createTeamProject(), await createTeamProject()];
				const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 10 });
				await assignPolicyToProject(policyId, first.id);
				await assignPolicyToProject(policyId, second.id);
				await reload();

				await service.updatePolicy(policyId, { maxExecutions: 30 }, USER_ID);

				expect(service.getApplicableLimits(first.id)?.projectMaxExecutions).toBe(30);
				expect(service.getApplicableLimits(second.id)?.projectMaxExecutions).toBe(30);
				const expected = {
					projectId: null,
					policyId,
					field: 'policy',
					oldValue: { name: 'Free tier', periodUnit: 'month', maxExecutions: 10 },
					newValue: { name: 'Free tier', periodUnit: 'month', maxExecutions: 30 },
					updatedBy: USER_ID,
				};
				expect(await readAuditRows()).toEqual([expected]);
				expect(events).toEqual([expected]);
			});

			it('renames a policy and keeps its maximum', async () => {
				const policyId = await insertPolicy({ name: 'Old', maxExecutions: 10 });

				const policy = await service.updatePolicy(policyId, { name: ' New ' }, USER_ID);

				expect(policy).toEqual({
					id: policyId,
					name: 'New',
					periodUnit: 'month',
					maxExecutions: 10,
				});
				expect(await repository().findPolicy(policyId, {})).toEqual(policy);
			});

			it('rejects a name that another policy has', async () => {
				await insertPolicy({ name: 'Taken' });
				const policyId = await insertPolicy({ name: 'Mine' });

				await expect(service.updatePolicy(policyId, { name: 'Taken' }, USER_ID)).rejects.toThrow(
					ConflictError,
				);

				expect((await repository().findPolicy(policyId, {}))?.name).toBe('Mine');
			});

			it('rejects a maximum above the instance limit and stores nothing', async () => {
				const policyId = await insertPolicy({ maxExecutions: 10 });
				await service.updateSettings({ instanceMaxExecutions: 100 }, USER_ID);
				events.length = 0;

				await expect(
					service.updatePolicy(policyId, { maxExecutions: 101 }, USER_ID),
				).rejects.toThrow(BadRequestError);

				expect((await repository().findPolicy(policyId, {}))?.maxExecutions).toBe(10);
				expect(events).toEqual([]);
			});

			it('allows a rename when the maximum is already above a lowered instance limit', async () => {
				const policyId = await insertPolicy({ name: 'Old', maxExecutions: 500 });
				await service.updateSettings({ instanceMaxExecutions: 100 }, USER_ID);

				await expect(
					service.updatePolicy(policyId, { name: 'New' }, USER_ID),
				).resolves.toMatchObject({ name: 'New', maxExecutions: 500 });
			});

			it('records and emits nothing for a change that keeps the name and the maximum', async () => {
				const policyId = await insertPolicy({ name: 'Same', maxExecutions: 10 });

				await service.updatePolicy(policyId, {}, USER_ID);
				await service.updatePolicy(policyId, { name: 'Same', maxExecutions: 10 }, USER_ID);
				await service.updatePolicy(policyId, { name: ' Same ' }, USER_ID);

				expect(events).toEqual([]);
				expect(await readAuditRows()).toEqual([]);
			});

			it('rejects a policy that does not exist', async () => {
				await expect(
					service.updatePolicy(UNKNOWN_POLICY_ID, { name: 'New' }, USER_ID),
				).rejects.toThrow(NotFoundError);
			});
		});

		describe('changes of the period and the maximum', () => {
			it('changes the period and removes the maximum, and records both in one row', async () => {
				const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 10 });

				await service.updatePolicy(policyId, { periodUnit: 'day', maxExecutions: null }, USER_ID);

				expect(await readAuditRows()).toEqual([
					{
						projectId: null,
						policyId,
						field: 'policy',
						oldValue: { name: 'Free tier', periodUnit: 'month', maxExecutions: 10 },
						newValue: { name: 'Free tier', periodUnit: 'day', maxExecutions: null },
						updatedBy: USER_ID,
					},
				]);
			});

			it('keeps the maximum when a change does not name it', async () => {
				const policyId = await insertPolicy({ maxExecutions: 10 });

				await service.updatePolicy(policyId, { periodUnit: 'week' }, USER_ID);

				expect(await repository().findPolicy(policyId, {})).toMatchObject({
					periodUnit: 'week',
					maxExecutions: 10,
				});
			});

			it('does not change, copy or delete the own limits of a project as a named policy', async () => {
				const project = await createTeamProject();
				const own = await service.setOwnProjectLimits(
					project.id,
					{ periodUnit: 'month', maxExecutions: 10 },
					USER_ID,
				);

				await expect(service.updatePolicy(own.id, { name: 'Named' }, USER_ID)).rejects.toThrow(
					NotFoundError,
				);
				await expect(service.duplicatePolicy(own.id, 'Copy', USER_ID)).rejects.toThrow(
					NotFoundError,
				);
				await expect(service.deletePolicy(own.id, USER_ID)).rejects.toThrow(NotFoundError);
				await expect(service.assignPolicyToScope(own.id, 'newProjects', USER_ID)).rejects.toThrow(
					NotFoundError,
				);
			});
		});

		describe('duplicatePolicy', () => {
			it('makes a policy with the same maximum, a new name and no assignment', async () => {
				const project = await createTeamProject();
				const source = await insertPolicy({ name: 'Source', maxExecutions: 40 });
				await assignPolicyToProject(source, project.id);

				const copy = await service.duplicatePolicy(source, ' Copy ', USER_ID);

				expect(copy).toEqual({
					id: expect.any(String),
					name: 'Copy',
					periodUnit: 'month',
					maxExecutions: 40,
				});
				expect(copy.id).not.toBe(source);
				expect((await repository().findProjectPolicies({})).map((row) => row.policyId)).toEqual([
					source,
				]);
				expect(await readAuditRows()).toEqual([
					{
						projectId: null,
						policyId: copy.id,
						field: 'policy',
						oldValue: null,
						newValue: { name: 'Copy', periodUnit: 'month', maxExecutions: 40 },
						updatedBy: USER_ID,
					},
				]);
			});

			it('rejects a name that another policy has, and a source that does not exist', async () => {
				const source = await insertPolicy({ name: 'Source' });

				await expect(service.duplicatePolicy(source, 'Source', USER_ID)).rejects.toThrow(
					ConflictError,
				);
				await expect(service.duplicatePolicy(UNKNOWN_POLICY_ID, 'Copy', USER_ID)).rejects.toThrow(
					NotFoundError,
				);
				await expect(service.duplicatePolicy(source, '  ', USER_ID)).rejects.toThrow(
					BadRequestError,
				);
				expect(await policyRows()).toHaveLength(1);
			});

			it('rejects a copy above a lowered instance limit', async () => {
				const source = await insertPolicy({ maxExecutions: 500 });
				await service.updateSettings({ instanceMaxExecutions: 100 }, USER_ID);

				await expect(service.duplicatePolicy(source, 'Copy', USER_ID)).rejects.toThrow(
					BadRequestError,
				);

				expect(await policyRows()).toHaveLength(1);
			});
		});

		describe('deletePolicy', () => {
			it('records one policy row, removes the assignments and lifts the limit', async () => {
				const project = await createTeamProject();
				const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 10 });
				await assignPolicyToProject(policyId, project.id);
				await assignPolicyToScope(policyId, 'newProjects');
				await reload();

				await service.deletePolicy(policyId, USER_ID);

				expect(await policyRows()).toEqual([]);
				expect(await repository().findProjectPolicies({})).toEqual([]);
				expect(await repository().findScopePolicyId('newProjects', {})).toBeNull();
				expect(service.getApplicableLimits(project.id)?.projectMaxExecutions).toBeNull();
				const expected = {
					projectId: null,
					policyId,
					field: 'policy',
					oldValue: { name: 'Free tier', periodUnit: 'month', maxExecutions: 10 },
					newValue: null,
					updatedBy: USER_ID,
				};
				expect(await readAuditRows()).toEqual([expected]);
				expect(events).toEqual([expected]);
			});

			it('rejects a policy that does not exist', async () => {
				await expect(service.deletePolicy(UNKNOWN_POLICY_ID, USER_ID)).rejects.toThrow(
					NotFoundError,
				);
			});
		});
	});

	describe('project assignments', () => {
		const projectChange = (
			projectId: string,
			policyId: string | null,
			oldValue: string | null,
			newValue: string | null,
		) => ({
			projectId,
			policyId,
			field: 'projectPolicy',
			oldValue,
			newValue,
			updatedBy: USER_ID,
		});

		it('replaces the policy of a project with the second policy and keeps one row', async () => {
			const project = await createTeamProject();
			const [first, second] = [await insertPolicy(), await insertPolicy()];

			await service.assignPolicyToProjects(first, [project.id], USER_ID);
			await service.assignPolicyToProjects(second, [project.id], USER_ID);

			expect(await policyIdsOf(project.id)).toEqual([second]);
			expect(events).toEqual([
				projectChange(project.id, first, null, first),
				projectChange(project.id, second, first, second),
			]);
			expect(await readAuditRows()).toEqual(events);
		});

		it('assigns the policy one time when a project is given two times', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();

			await service.assignPolicyToProjects(policyId, [project.id, project.id], USER_ID);

			expect(await policyIdsOf(project.id)).toEqual([policyId]);
			expect(events).toEqual([projectChange(project.id, policyId, null, policyId)]);
		});

		it('records one row for each project, with no old policy for a project with none', async () => {
			const [first, second] = [await createTeamProject(), await createTeamProject()];
			const policyId = await insertPolicy({ maxExecutions: 15 });

			await service.assignPolicyToProjects(policyId, [first.id, second.id], USER_ID);

			expect(events).toEqual([
				projectChange(first.id, policyId, null, policyId),
				projectChange(second.id, policyId, null, policyId),
			]);
			expect(service.getApplicableLimits(first.id)?.projectMaxExecutions).toBe(15);
			expect(service.getApplicableLimits(second.id)?.projectMaxExecutions).toBe(15);
		});

		it('names the lowest policy as the old policy of a project with two rows, and leaves one row', async () => {
			const project = await createTeamProject();
			const [high, low, next] = [
				await insertPolicy({ maxExecutions: 500 }),
				await insertPolicy({ maxExecutions: 5 }),
				await insertPolicy({ maxExecutions: 50 }),
			];
			await assignPolicyToProject(high, project.id);
			await assignPolicyToProject(low, project.id);

			await service.assignPolicyToProjects(next, [project.id], USER_ID);

			expect(events).toEqual([
				projectChange(project.id, next, low, next),
				projectChange(project.id, high, high, null),
			]);
			expect(await policyIdsOf(project.id)).toEqual([next]);
		});

		it('records the other policy that a project loses when it has this policy already', async () => {
			const project = await createTeamProject();
			const [applied, other] = [
				await insertPolicy({ maxExecutions: 5 }),
				await insertPolicy({ maxExecutions: 500 }),
			];
			await assignPolicyToProject(applied, project.id);
			await assignPolicyToProject(other, project.id);

			await service.assignPolicyToProjects(applied, [project.id], USER_ID);

			expect(events).toEqual([projectChange(project.id, other, other, null)]);
			expect(await policyIdsOf(project.id)).toEqual([applied]);
		});

		it('records and emits nothing when the project has this policy already', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();
			await service.assignPolicyToProjects(policyId, [project.id], USER_ID);
			events.length = 0;
			const rowsBefore = await readAuditRows();

			await service.assignPolicyToProjects(policyId, [project.id], USER_ID);

			expect(events).toEqual([]);
			expect(await readAuditRows()).toEqual(rowsBefore);
		});

		it('rejects an unknown project and assigns the policy to no project', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();

			await expect(
				service.assignPolicyToProjects(policyId, [project.id, 'unknown-project'], USER_ID),
			).rejects.toThrow('These projects do not exist: unknown-project');

			expect(await policyIdsOf(project.id)).toEqual([]);
			expect(events).toEqual([]);
		});

		it('rejects a personal project and assigns the policy to no project', async () => {
			const team = await createTeamProject();
			const projects = Container.get(ProjectRepository);
			const personal = await projects.save(projects.create({ name: 'Personal', type: 'personal' }));
			const policyId = await insertPolicy();

			await expect(
				service.assignPolicyToProjects(policyId, [team.id, personal.id], USER_ID),
			).rejects.toThrow(BadRequestError);

			expect(await policyIdsOf(team.id)).toEqual([]);
			expect(events).toEqual([]);
		});

		it('rejects a policy that does not exist', async () => {
			const project = await createTeamProject();

			await expect(
				service.assignPolicyToProjects(UNKNOWN_POLICY_ID, [project.id], USER_ID),
			).rejects.toThrow(NotFoundError);
		});

		it('removes the policy of the given projects, one row for each, and ignores a project with none', async () => {
			const [first, second, free] = [
				await createTeamProject(),
				await createTeamProject(),
				await createTeamProject(),
			];
			const [policyA, policyB] = [await insertPolicy(), await insertPolicy()];
			await assignPolicyToProject(policyA, first.id);
			await assignPolicyToProject(policyB, second.id);

			await service.unassignPolicyFromProjects([first.id, second.id, free.id], USER_ID);

			expect(await policyIdsOf(first.id)).toEqual([]);
			expect(await policyIdsOf(second.id)).toEqual([]);
			expect(events).toEqual([
				projectChange(first.id, policyA, policyA, null),
				projectChange(second.id, policyB, policyB, null),
			]);
			expect(await readAuditRows()).toEqual(events);
		});

		it('records and emits nothing when no given project has a policy', async () => {
			const project = await createTeamProject();

			await service.unassignPolicyFromProjects([project.id, 'project-with-no-policy'], USER_ID);

			expect(events).toEqual([]);
			expect(await readAuditRows()).toEqual([]);
		});

		it('records the policy that a deleted project loses, in the transaction of the delete', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();
			await assignPolicyToProject(policyId, project.id);

			const announce = await Container.get(TransactionRunner).run(
				{},
				async (ctx) =>
					await service.recordPolicyOfDeletedProject(project.id, USER_ID, undefined, ctx),
			);
			expect(events).toEqual([]);
			await announce();

			expect(await policyIdsOf(project.id)).toEqual([]);
			expect(events).toEqual([projectChange(project.id, policyId, policyId, null)]);
			expect(await readAuditRows()).toEqual(events);
		});

		it('deletes the own limits of a deleted project, and records the removal', async () => {
			const project = await createTeamProject();
			const own = await service.setOwnProjectLimits(
				project.id,
				{ periodUnit: 'week', maxExecutions: 10 },
				USER_ID,
			);
			events.length = 0;

			const announce = await Container.get(TransactionRunner).run(
				{},
				async (ctx) =>
					await service.recordPolicyOfDeletedProject(project.id, USER_ID, undefined, ctx),
			);
			await announce();

			expect(await Container.get(ExecutionLimitPolicyRepository).findPolicy(own.id, {})).toBeNull();
			expect(events).toEqual([
				projectChange(project.id, own.id, own.id, null),
				{
					projectId: null,
					policyId: own.id,
					field: 'policy',
					oldValue: { name: null, periodUnit: 'week', maxExecutions: 10 },
					newValue: null,
					updatedBy: USER_ID,
				},
			]);
		});

		it('records nothing and takes no settings lock for a deleted project with no policy', async () => {
			const project = await createTeamProject();

			const announce = await Container.get(TransactionRunner).run(
				{},
				async (ctx) =>
					await service.recordPolicyOfDeletedProject(project.id, USER_ID, undefined, ctx),
			);
			await announce();

			expect(events).toEqual([]);
			expect(await readAuditRows()).toEqual([]);
			// The lock creates the settings row, so no row means no lock.
			expect(
				await Container.get(SettingsRepository).findByKey('features.executionLimits'),
			).toBeNull();
		});

		it('locks the deleted project before it reads the policies of the project', async () => {
			const project = await createTeamProject();
			const repository = Container.get(ExecutionLimitPolicyRepository);
			const lock = vi.spyOn(repository, 'lockProject');
			const read = vi.spyOn(repository, 'findProjectPolicies');

			try {
				await Container.get(TransactionRunner).run(
					{},
					async (ctx) =>
						await service.recordPolicyOfDeletedProject(project.id, USER_ID, undefined, ctx),
				);

				expect(lock).toHaveBeenCalledWith(project.id, expect.anything());
				expect(lock.mock.invocationCallOrder[0]).toBeLessThan(read.mock.invocationCallOrder[0]);
			} finally {
				lock.mockRestore();
				read.mockRestore();
			}
		});

		it.each([
			['an assignment', 'assign'],
			['an unassignment', 'unassign'],
			['the policy of a new project', 'newProject'],
			['own limits that are set', 'setOwn'],
			['own limits that are removed', 'removeOwn'],
		] as const)('locks the project before the settings row for %s', async (_, write) => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();
			await assignPolicyToScope(policyId, 'newProjects');
			if (write === 'removeOwn') {
				await service.setOwnProjectLimits(
					project.id,
					{ periodUnit: 'month', maxExecutions: 10 },
					USER_ID,
				);
			}
			const projectLock = vi.spyOn(
				Container.get(ExecutionLimitPolicyRepository),
				'lockProjectsForAssignment',
			);
			const settingsLock = vi.spyOn(Container.get(ExecutionLimitSettingsStore), 'lockAndRead');
			const writes = {
				assign: async () => await service.assignPolicyToProjects(policyId, [project.id], USER_ID),
				unassign: async () => await service.unassignPolicyFromProjects([project.id], USER_ID),
				newProject: async () => await service.assignNewProjectsPolicyTo(project.id),
				setOwn: async () =>
					await service.setOwnProjectLimits(
						project.id,
						{ periodUnit: 'month', maxExecutions: 10 },
						USER_ID,
					),
				removeOwn: async () => await service.removeOwnProjectLimits(project.id, USER_ID),
			};

			try {
				await writes[write]();

				expect(projectLock).toHaveBeenCalledWith([project.id], expect.anything());
				expect(projectLock.mock.invocationCallOrder[0]).toBeLessThan(
					settingsLock.mock.invocationCallOrder[0],
				);
			} finally {
				projectLock.mockRestore();
				settingsLock.mockRestore();
			}
		});
	});

	describe('own limits of a project', () => {
		const limits = { periodUnit: 'week' as const, maxExecutions: 20 };
		const ownPolicy = (policyId: string, values: object | null, old: object | null = null) => ({
			projectId: null,
			policyId,
			field: 'policy',
			oldValue: old,
			newValue: values,
			updatedBy: USER_ID,
		});
		const projectChange = (
			projectId: string,
			policyId: string,
			oldValue: string | null,
			newValue: string | null,
		) => ({
			projectId,
			policyId,
			field: 'projectPolicy',
			oldValue,
			newValue,
			updatedBy: USER_ID,
		});

		it('creates a policy with no name and its assignment, and records both', async () => {
			const project = await createTeamProject();

			const own = await service.setOwnProjectLimits(project.id, limits, USER_ID);

			expect(own).toEqual({ id: expect.any(String), name: null, ...limits });
			expect(await policyIdsOf(project.id)).toEqual([own.id]);
			expect(await readAuditRows()).toEqual([
				ownPolicy(own.id, { name: null, ...limits }),
				projectChange(project.id, own.id, null, own.id),
			]);
			expect(events).toEqual(await readAuditRows());
		});

		it('changes the same policy on a second call, with one row', async () => {
			const project = await createTeamProject();
			const own = await service.setOwnProjectLimits(project.id, limits, USER_ID);
			events.length = 0;

			const next = await service.setOwnProjectLimits(
				project.id,
				{ periodUnit: 'day', maxExecutions: null },
				USER_ID,
			);

			expect(next.id).toBe(own.id);
			expect(await policyRows()).toHaveLength(1);
			expect(events).toEqual([
				ownPolicy(
					own.id,
					{ name: null, periodUnit: 'day', maxExecutions: null },
					{ name: null, ...limits },
				),
			]);
		});

		it('replaces a named policy of the project and keeps that policy', async () => {
			const project = await createTeamProject();
			const named = await insertPolicy();
			await assignPolicyToProject(named, project.id);

			const own = await service.setOwnProjectLimits(project.id, limits, USER_ID);

			expect(await policyIdsOf(project.id)).toEqual([own.id]);
			expect(await repository().findPolicy(named, {})).not.toBeNull();
			expect(events).toContainEqual(projectChange(project.id, own.id, named, own.id));
		});

		it('deletes the own limits when a named policy is assigned, and records the removal', async () => {
			const project = await createTeamProject();
			const own = await service.setOwnProjectLimits(project.id, limits, USER_ID);
			const named = await insertPolicy();
			events.length = 0;

			await service.assignPolicyToProjects(named, [project.id], USER_ID);

			expect(await policyIdsOf(project.id)).toEqual([named]);
			expect(await repository().findPolicy(own.id, {})).toBeNull();
			expect(events).toEqual([
				projectChange(project.id, named, own.id, named),
				ownPolicy(own.id, null, { name: null, ...limits }),
			]);
		});

		it('deletes the own limits when the policy of the project is removed', async () => {
			const project = await createTeamProject();
			const own = await service.setOwnProjectLimits(project.id, limits, USER_ID);

			await service.unassignPolicyFromProjects([project.id], USER_ID);

			expect(await policyRows()).toEqual([]);
			expect(await policyIdsOf(project.id)).toEqual([]);
			expect(events).toContainEqual(ownPolicy(own.id, null, { name: null, ...limits }));
		});

		it('removes the own limits, and leaves a named policy as it is', async () => {
			const [withOwn, withNamed] = [await createTeamProject(), await createTeamProject()];
			const own = await service.setOwnProjectLimits(withOwn.id, limits, USER_ID);
			const named = await insertPolicy();
			await assignPolicyToProject(named, withNamed.id);
			events.length = 0;

			await service.removeOwnProjectLimits(withOwn.id, USER_ID);
			await service.removeOwnProjectLimits(withNamed.id, USER_ID);

			expect(await repository().findPolicy(own.id, {})).toBeNull();
			expect(await policyIdsOf(withNamed.id)).toEqual([named]);
			expect(events).toEqual([
				projectChange(withOwn.id, own.id, own.id, null),
				ownPolicy(own.id, null, { name: null, ...limits }),
			]);
		});

		it('rejects own limits above the instance limit, for a personal project and for an unknown project', async () => {
			await service.updateSettings({ instanceMaxExecutions: 10 }, USER_ID);
			const team = await createTeamProject();
			const projects = Container.get(ProjectRepository);
			const personal = await projects.save(projects.create({ name: 'Personal', type: 'personal' }));

			await expect(service.setOwnProjectLimits(team.id, limits, USER_ID)).rejects.toThrow(
				BadRequestError,
			);
			await expect(
				service.setOwnProjectLimits(personal.id, { ...limits, maxExecutions: 5 }, USER_ID),
			).rejects.toThrow(BadRequestError);
			await expect(
				service.setOwnProjectLimits('unknown-project', { ...limits, maxExecutions: 5 }, USER_ID),
			).rejects.toThrow(NotFoundError);

			expect(await policyRows()).toEqual([]);
		});

		describe('a project with own limits and a named policy', () => {
			const oldOwn = { name: null, periodUnit: 'month' as const, maxExecutions: 50 };
			const seed = async () => {
				const project = await createTeamProject();
				const own = await insertPolicy(oldOwn);
				const named = await insertPolicy({ maxExecutions: 10 });
				await assignPolicyToProject(own, project.id);
				await assignPolicyToProject(named, project.id);

				return { projectId: project.id, own, named };
			};

			it('unassign removes both, deletes the own policy and records each removal', async () => {
				const { projectId, own, named } = await seed();

				await service.unassignPolicyFromProjects([projectId], USER_ID);

				expect(events).toEqual([
					projectChange(projectId, named, named, null),
					projectChange(projectId, own, own, null),
					ownPolicy(own, null, oldOwn),
				]);
				expect(await policyIdsOf(projectId)).toEqual([]);
				expect((await policyRows()).map(({ id }) => id)).toEqual([named]);
			});

			it('assign of another policy deletes the own policy', async () => {
				const { projectId, own, named } = await seed();
				const next = await insertPolicy();

				await service.assignPolicyToProjects(next, [projectId], USER_ID);

				expect(events).toEqual([
					projectChange(projectId, next, named, next),
					projectChange(projectId, own, own, null),
					ownPolicy(own, null, oldOwn),
				]);
				expect((await policyRows()).map(({ id }) => id).sort()).toEqual([named, next].sort());
			});

			it('removeOwnProjectLimits deletes the own policy and keeps the named policy', async () => {
				const { projectId, own, named } = await seed();

				await service.removeOwnProjectLimits(projectId, USER_ID);

				expect(events).toEqual([
					projectChange(projectId, own, own, null),
					ownPolicy(own, null, oldOwn),
				]);
				expect(await policyIdsOf(projectId)).toEqual([named]);
			});

			it('setOwnProjectLimits changes the own policy and makes it the only policy', async () => {
				const { projectId, own, named } = await seed();

				const result = await service.setOwnProjectLimits(projectId, limits, USER_ID);

				expect(result).toEqual({ id: own, name: null, ...limits });
				expect(events).toEqual([
					ownPolicy(own, { name: null, ...limits }, oldOwn),
					projectChange(projectId, own, named, own),
				]);
				expect(await policyIdsOf(projectId)).toEqual([own]);
			});
		});
	});

	describe('scope assignments', () => {
		const scopeChange = (policyId: string, oldValue: string | null, newValue: string | null) => ({
			projectId: null,
			policyId,
			field: 'newProjectsPolicy',
			oldValue,
			newValue,
			updatedBy: USER_ID,
		});
		const scopePolicy = async () => await repository().findScopePolicyId('newProjects', {});

		it('assigns a policy, replaces it with another and removes it, one row for each step', async () => {
			const [first, second] = [await insertPolicy(), await insertPolicy()];

			await service.assignPolicyToScope(first, 'newProjects', USER_ID);
			expect(await scopePolicy()).toBe(first);
			await service.assignPolicyToScope(second, 'newProjects', USER_ID);
			expect(await scopePolicy()).toBe(second);
			await service.unassignPolicyFromScope('newProjects', USER_ID);
			expect(await scopePolicy()).toBeNull();

			expect(events).toEqual([
				scopeChange(first, null, first),
				scopeChange(second, first, second),
				scopeChange(second, second, null),
			]);
			expect(await readAuditRows()).toEqual(events);
		});

		it('records and emits nothing for the same policy again and for a group with no policy', async () => {
			const policyId = await insertPolicy();
			await service.assignPolicyToScope(policyId, 'newProjects', USER_ID);
			events.length = 0;

			await service.assignPolicyToScope(policyId, 'newProjects', USER_ID);
			await service.unassignPolicyFromScope('newProjects', USER_ID);
			events.length = 0;
			const rowsBefore = await readAuditRows();
			await service.unassignPolicyFromScope('newProjects', USER_ID);

			expect(events).toEqual([]);
			expect(await readAuditRows()).toEqual(rowsBefore);
		});

		it('rejects a policy that does not exist', async () => {
			await expect(
				service.assignPolicyToScope(UNKNOWN_POLICY_ID, 'newProjects', USER_ID),
			).rejects.toThrow(NotFoundError);
		});

		it('leaves the projects that already have the policy as they are', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();
			await assignPolicyToProject(policyId, project.id);

			await service.assignPolicyToScope(policyId, 'newProjects', USER_ID);
			await service.unassignPolicyFromScope('newProjects', USER_ID);

			expect(await repository().findProjectPolicies({}, [project.id])).toHaveLength(1);
		});
	});

	describe('policy of a new project', () => {
		it('assigns nothing and records nothing when no group policy is set', async () => {
			const project = await createTeamProject();

			await service.assignNewProjectsPolicyTo(project.id);

			expect(await policyIdsOf(project.id)).toEqual([]);
			expect(events).toEqual([]);
			expect(await readAuditRows()).toEqual([]);
		});

		it('assigns the group policy and records one row with no user', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy({ maxExecutions: 12 });
			await assignPolicyToScope(policyId, 'newProjects');

			await service.assignNewProjectsPolicyTo(project.id);

			expect(await policyIdsOf(project.id)).toEqual([policyId]);
			const expected = {
				projectId: project.id,
				policyId,
				field: 'projectPolicy',
				oldValue: null,
				newValue: policyId,
				updatedBy: null,
			};
			expect(events).toEqual([expected]);
			expect(await readAuditRows()).toEqual([expected]);
			expect(service.getApplicableLimits(project.id)?.projectMaxExecutions).toBe(12);
		});

		it('keeps the policy that the project has already and records nothing', async () => {
			const project = await createTeamProject();
			const [own, group] = [await insertPolicy(), await insertPolicy()];
			await assignPolicyToProject(own, project.id);
			await assignPolicyToScope(group, 'newProjects');

			await service.assignNewProjectsPolicyTo(project.id);

			expect(await policyIdsOf(project.id)).toEqual([own]);
			expect(events).toEqual([]);
			expect(await readAuditRows()).toEqual([]);
		});

		it('does not assign the policy of the personal projects group', async () => {
			const project = await createTeamProject();
			await assignPolicyToScope(await insertPolicy(), 'personalProjects');

			await service.assignNewProjectsPolicyTo(project.id);

			expect(await policyIdsOf(project.id)).toEqual([]);
		});
	});
});
