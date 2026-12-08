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
import { ExecutionLimitInstanceUsage } from '../execution-limit-instance-usage.entity';
import { ExecutionLimitPolicy } from '../execution-limit-policy.entity';
import { ExecutionLimitUsage } from '../execution-limit-usage.entity';
import { ExecutionLimitAssignmentRepository } from '../execution-limit-assignment.repository';
import { ExecutionLimitAssignmentService } from '../execution-limit-assignment.service';
import { ExecutionLimitPolicyRepository } from '../execution-limit-policy.repository';
import { ExecutionLimitPolicyService } from '../execution-limit-policy.service';
import { ExecutionLimitsSnapshot } from '../execution-limits-snapshot';
import type { ExecutionLimitsEventMap } from '../execution-limits.events';
import type { ExecutionLimits } from '../execution-limits.types';
import { ExecutionLimitsService } from '../execution-limits.service';
import { periodRange, toUtcDay } from '../execution-usage-period';
import { ExecutionUsageService } from '../execution-usage.service';
import {
	assignPolicyToProject,
	assignPolicyToScope,
	insertPolicy,
	scopePolicyIds,
} from './policy-rows';

const USER_ID = '0b0f6f3e-6a53-4f0c-9d3b-2f2a8f1c5e11';
const UNKNOWN_POLICY_ID = '0b0f6f3e-6a53-4f0c-9d3b-2f2a8f1c5e12';

describe('ExecutionLimitsService', () => {
	let service: ExecutionLimitsService;
	let policyService: ExecutionLimitPolicyService;
	let assignmentService: ExecutionLimitAssignmentService;
	let isLicensedSpy: ReturnType<typeof vi.spyOn>;
	const events: Array<ExecutionLimitsEventMap['execution-limit-updated']> = [];

	beforeAll(async () => {
		await testModules.loadModules(['execution-limits'], {
			'execution-limits': async () => await import('../execution-limits.module.js'),
		});
		await testDb.init();
		service = Container.get(ExecutionLimitsService);
		policyService = Container.get(ExecutionLimitPolicyService);
		assignmentService = Container.get(ExecutionLimitAssignmentService);
		Container.get(EventService).on('execution-limit-updated', (event) => events.push(event));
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
			select: {
				entity: true,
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

	const policyRow = (
		policyId: string,
		field: 'name' | 'periodUnit' | 'maxExecutions',
		oldValue: string | number | null,
		newValue: string | number | null,
	) => ({
		entity: 'execution_limit_policy',
		projectId: null,
		policyId,
		field,
		oldValue,
		newValue,
		updatedBy: USER_ID,
	});
	const assignmentRow = (
		projectId: string,
		policyId: string,
		oldValue: string | null,
		newValue: string | null,
	) => ({
		entity: 'execution_limit_policy_assignment',
		projectId,
		policyId,
		field: 'policyId',
		oldValue,
		newValue,
		updatedBy: USER_ID,
	});
	const scopeRow = (policyId: string, oldValue: string | null, newValue: string | null) => ({
		entity: 'execution_limit_policy_scope_assignment',
		projectId: null,
		policyId,
		field: 'scope',
		oldValue,
		newValue,
		updatedBy: USER_ID,
	});
	/** Forgets the events and rows of the setup. Returns a reader for the rows that later writes add. */
	const startRecording = async () => {
		const rowsBefore = (await readAuditRows()).length;
		events.length = 0;
		return async () => (await readAuditRows()).slice(rowsBefore);
	};

	const policyRows = async () =>
		await Container.get(DataSource).getRepository(ExecutionLimitPolicy).find();
	const assignments = () => Container.get(ExecutionLimitAssignmentRepository);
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
		await assignmentService.setProjectSpecificLimits(projectId, limits, USER_ID);
		const [policyId] = await policyIdsOf(projectId);
		return policyId;
	};
	const deleteProjectLimits = async (projectId: string) =>
		await Container.get(TransactionRunner).run(
			{},
			async (ctx) =>
				await assignmentService.removePolicyOfDeletedProject(projectId, USER_ID, undefined, ctx),
		);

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

			await service.updateSettings({ periodUnit: 'day' }, USER_ID);

			expect(await service.getSettings()).toEqual({
				periodUnit: 'day',
				instanceMaxExecutions: 1000,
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

		it('reads an old settings row, then writes and audits it without the removed field', async () => {
			const settingsRepository = Container.get(SettingsRepository);
			await settingsRepository.upsertByKey(
				'features.executionLimits',
				JSON.stringify({
					periodUnit: 'week',
					instanceMaxExecutions: 100,
					defaultProjectMaxExecutions: 50,
				}),
				false,
				{},
			);

			expect(await service.getSettings()).toEqual({
				periodUnit: 'week',
				instanceMaxExecutions: 100,
			});

			await service.updateSettings({ instanceMaxExecutions: 200 }, USER_ID);

			const row = await settingsRepository.findByKey('features.executionLimits');
			expect(JSON.parse(row!.value)).toEqual({ periodUnit: 'week', instanceMaxExecutions: 200 });
			expect(await readAuditRows()).toEqual([
				expect.objectContaining({ field: 'instanceMaxExecutions' }),
			]);
			expect(events).toEqual([expect.objectContaining({ field: 'instanceMaxExecutions' })]);
		});
	});

	describe('getApplicableLimits', () => {
		it('returns the saved instance limit from memory after each write', async () => {
			const project = await createTeamProject();

			await service.updateSettings({ periodUnit: 'day', instanceMaxExecutions: 1000 }, USER_ID);
			expect(service.getApplicableLimits(project.id)).toEqual({
				instance: { periodUnit: 'day', maxExecutions: 1000 },
				project: null,
			});

			await service.updateSettings({ instanceMaxExecutions: null }, USER_ID);
			expect(service.getApplicableLimits(project.id)?.instance).toBeNull();
		});

		it('returns the limit of the policy of a project after a snapshot reload', async () => {
			const [limited, free] = [await createTeamProject(), await createTeamProject()];
			await assignPolicyToProject(await insertPolicy({ maxExecutions: 25 }), limited.id);

			await reloadSnapshot();

			expect(service.getApplicableLimits(limited.id)?.project?.maxExecutions).toBe(25);
			expect(service.getApplicableLimits(free.id)?.project).toBeNull();
		});

		it('applies the lowest policy of a project with two rows, and names that policy', async () => {
			const project = await createTeamProject();
			const high = await insertPolicy({ name: 'High', maxExecutions: 500 });
			const low = await insertPolicy({ name: 'Low', maxExecutions: 20 });
			await assignPolicyToProject(high, project.id);
			await assignPolicyToProject(low, project.id);

			await reloadSnapshot();

			expect(service.getApplicableLimits(project.id)?.project).toMatchObject({
				maxExecutions: 20,
				policy: { id: low, name: 'Low' },
			});
		});

		it('accepts an instance limit below the policy of a project and keeps the policy', async () => {
			const project = await createTeamProject();
			await assignPolicyToProject(await insertPolicy({ maxExecutions: 500 }), project.id);

			await service.updateSettings({ instanceMaxExecutions: 100 }, USER_ID);

			const limits = service.getApplicableLimits(project.id);
			expect(limits?.instance?.maxExecutions).toBe(100);
			expect(limits?.project?.maxExecutions).toBe(500);
		});
	});

	describe('audit', () => {
		it('records one row and emits one event for each setting that is set, changed or removed', async () => {
			await service.updateSettings({ periodUnit: 'week', instanceMaxExecutions: 1000 }, USER_ID);
			await service.updateSettings({ instanceMaxExecutions: 500 }, USER_ID);
			await service.updateSettings({ instanceMaxExecutions: null }, null);

			const instance = { entity: 'settings', projectId: null, policyId: null, updatedBy: USER_ID };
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

		it('reloads the limits in memory after each write', async () => {
			const project = await createTeamProject();
			const refreshSpy = vi.spyOn(Container.get(ExecutionLimitsSnapshot), 'refreshAfterWrite');

			const { id } = await policyService.createPolicy(
				{ name: 'Free tier', periodUnit: 'month', maxExecutions: 10 },
				USER_ID,
			);
			await policyService.updatePolicy(id, { maxExecutions: 20 }, USER_ID);
			await policyService.duplicatePolicy(id, 'Copy', USER_ID);
			await assignmentService.assignPolicyToProjects(id, [project.id], USER_ID);
			await assignmentService.unassignPolicyFromProjects(id, [project.id], USER_ID);
			await assignmentService.setProjectSpecificLimits(
				project.id,
				{ periodUnit: 'week', maxExecutions: 5 },
				USER_ID,
			);
			await assignmentService.removeProjectLimits(project.id, USER_ID);
			await assignmentService.assignPolicyToScope(id, 'newProjects', USER_ID);
			await assignmentService.unassignPolicyFromScope('newProjects', USER_ID);
			await policyService.deletePolicy(id, USER_ID);

			expect(refreshSpy).toHaveBeenCalledTimes(10);
		});

		it('records 4,700 rows in one append', async () => {
			const changes = Array.from({ length: 4_700 }, (_, i) => ({
				entity: 'settings' as const,
				projectId: null,
				policyId: null,
				field: 'instanceMaxExecutions' as const,
				oldValue: i,
				newValue: i + 1,
				updatedBy: USER_ID,
				loginId: 'login-1',
			}));

			await Container.get(ExecutionLimitAuditRepository).append(changes, {});

			expect(await Container.get(DataSource).manager.count(ExecutionLimitAudit)).toBe(4_700);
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
		describe('createPolicy', () => {
			it('stores the policy with a trimmed name', async () => {
				const policy = await policyService.createPolicy(
					{ name: '  Free tier  ', periodUnit: 'month', maxExecutions: 50 },
					USER_ID,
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
						USER_ID,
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
					policyService.createPolicy({ name, periodUnit: 'month', maxExecutions: 10 }, USER_ID),
				).rejects.toThrow(BadRequestError);

				expect(await policyRows()).toEqual([]);
			});

			it('accepts a name with 128 characters', async () => {
				const name = 'x'.repeat(128);

				const policy = await policyService.createPolicy(
					{ name, periodUnit: 'month', maxExecutions: 10 },
					USER_ID,
				);

				expect(policy.name).toBe(name);
			});

			it.each([0, 1.5, 2_147_483_648])(
				'rejects the out of range maximum %d',
				async (maxExecutions) => {
					await expect(
						policyService.createPolicy(
							{ name: 'Policy', periodUnit: 'month', maxExecutions },
							USER_ID,
						),
					).rejects.toThrow(BadRequestError);

					expect(await policyRows()).toEqual([]);
				},
			);

			it('stores a policy with its period and no maximum, also below an instance limit', async () => {
				await service.updateSettings({ instanceMaxExecutions: 100 }, USER_ID);

				const policy = await policyService.createPolicy(
					{ name: 'Unlimited', periodUnit: 'week', maxExecutions: null },
					USER_ID,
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
						USER_ID,
					),
				).rejects.toThrow(BadRequestError);

				expect(await policyRows()).toEqual([]);
			});

			it('rejects a maximum above the instance limit and accepts one equal to it', async () => {
				await service.updateSettings({ instanceMaxExecutions: 100 }, USER_ID);

				await expect(
					policyService.createPolicy(
						{ name: 'Above', periodUnit: 'month', maxExecutions: 101 },
						USER_ID,
					),
				).rejects.toThrow(BadRequestError);
				await expect(
					policyService.createPolicy(
						{ name: 'Equal', periodUnit: 'month', maxExecutions: 100 },
						USER_ID,
					),
				).resolves.toMatchObject({ name: 'Equal' });

				expect((await policyRows()).map(({ name }) => name)).toEqual(['Equal']);
			});

			it('compares the maximum with the instance limit only when the period fits in it', async () => {
				await service.updateSettings({ instanceMaxExecutions: 100 }, USER_ID);
				const create = async (name: string, periodUnit: 'day' | 'week') =>
					await policyService.createPolicy({ name, periodUnit, maxExecutions: 101 }, USER_ID);

				await expect(create('Daily', 'day')).rejects.toThrow(BadRequestError);
				await expect(create('Weekly', 'week')).resolves.toMatchObject({ name: 'Weekly' });

				await service.updateSettings({ periodUnit: 'day' }, USER_ID);
				await expect(
					policyService.createPolicy(
						{ name: 'Monthly', periodUnit: 'month', maxExecutions: 1000 },
						USER_ID,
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

				await policyService.updatePolicy(policyId, { maxExecutions: 30 }, USER_ID);

				expect(service.getApplicableLimits(first.id)?.project?.maxExecutions).toBe(30);
				expect(service.getApplicableLimits(second.id)?.project?.maxExecutions).toBe(30);
			});

			it('renames a policy and keeps its maximum and its projects', async () => {
				const policyId = await insertPolicy({ name: 'Old', maxExecutions: 10 });
				await assignPolicyToProject(policyId, (await createTeamProject()).id);

				const policy = await policyService.updatePolicy(policyId, { name: ' New ' }, USER_ID);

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
					policyService.updatePolicy(policyId, { name: 'Taken' }, USER_ID),
				).rejects.toThrow(ConflictError);

				expect((await findPolicyRow(policyId))?.name).toBe('Mine');
			});

			it('rejects a maximum above the instance limit and stores nothing', async () => {
				const policyId = await insertPolicy({ maxExecutions: 10 });
				await service.updateSettings({ instanceMaxExecutions: 100 }, USER_ID);

				await expect(
					policyService.updatePolicy(policyId, { maxExecutions: 101 }, USER_ID),
				).rejects.toThrow(BadRequestError);

				expect((await findPolicyRow(policyId))?.maxExecutions).toBe(10);
			});

			it('rejects a period change that puts the maximum above the instance limit', async () => {
				const policyId = await insertPolicy({ periodUnit: 'week', maxExecutions: 500 });
				await service.updateSettings({ instanceMaxExecutions: 100 }, USER_ID);

				await expect(
					policyService.updatePolicy(policyId, { periodUnit: 'day' }, USER_ID),
				).rejects.toThrow(BadRequestError);

				expect((await findPolicyRow(policyId))?.periodUnit).toBe('week');
			});

			it('allows a rename when the maximum is already above a lowered instance limit', async () => {
				const policyId = await insertPolicy({ name: 'Old', maxExecutions: 500 });
				await service.updateSettings({ instanceMaxExecutions: 100 }, USER_ID);

				await expect(
					policyService.updatePolicy(policyId, { name: 'New' }, USER_ID),
				).resolves.toMatchObject({ name: 'New', maxExecutions: 500 });
			});

			it('writes nothing for a change that keeps the name and the maximum', async () => {
				const policyId = await insertPolicy({ name: 'Same', maxExecutions: 10 });
				const updateSpy = vi.spyOn(
					Container.get(ExecutionLimitPolicyRepository),
					'updateSharedPolicy',
				);

				try {
					await policyService.updatePolicy(policyId, {}, USER_ID);
					await policyService.updatePolicy(policyId, { name: 'Same', maxExecutions: 10 }, USER_ID);
					await policyService.updatePolicy(policyId, { name: ' Same ' }, USER_ID);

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
						USER_ID,
					);

					expect(updated.id).toBe(policyId);
				},
			);

			it('rejects a policy that does not exist', async () => {
				await expect(
					policyService.updatePolicy(UNKNOWN_POLICY_ID, { name: 'New' }, USER_ID),
				).rejects.toThrow(NotFoundError);
			});
		});

		describe('changes of the period and the maximum', () => {
			it('changes the period and removes the maximum', async () => {
				const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 10 });

				await policyService.updatePolicy(
					policyId,
					{ periodUnit: 'day', maxExecutions: null },
					USER_ID,
				);

				expect(await findPolicyRow(policyId)).toMatchObject({
					periodUnit: 'day',
					maxExecutions: null,
				});
			});

			it('keeps the maximum when a change does not name it', async () => {
				const policyId = await insertPolicy({ maxExecutions: 10 });

				await policyService.updatePolicy(policyId, { periodUnit: 'week' }, USER_ID);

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

				await expect(policyService.updatePolicy(own, { name: 'Named' }, USER_ID)).rejects.toThrow(
					NotFoundError,
				);
				await expect(policyService.duplicatePolicy(own, 'Copy', USER_ID)).rejects.toThrow(
					NotFoundError,
				);
				await expect(policyService.deletePolicy(own, USER_ID)).rejects.toThrow(NotFoundError);
			});
		});

		describe('duplicatePolicy', () => {
			it('makes a policy with the same maximum, a new name and no assignment', async () => {
				const project = await createTeamProject();
				const source = await insertPolicy({ name: 'Source', maxExecutions: 40 });
				await assignPolicyToProject(source, project.id);

				const copy = await policyService.duplicatePolicy(source, ' Copy ', USER_ID);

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

				await expect(policyService.duplicatePolicy(source, 'Source', USER_ID)).rejects.toThrow(
					ConflictError,
				);
				await expect(
					policyService.duplicatePolicy(UNKNOWN_POLICY_ID, 'Copy', USER_ID),
				).rejects.toThrow(NotFoundError);
				await expect(policyService.duplicatePolicy(source, '  ', USER_ID)).rejects.toThrow(
					BadRequestError,
				);
				expect(await policyRows()).toHaveLength(1);
			});

			it('rejects a copy above a lowered instance limit', async () => {
				const source = await insertPolicy({ maxExecutions: 500 });
				await service.updateSettings({ instanceMaxExecutions: 100 }, USER_ID);

				await expect(policyService.duplicatePolicy(source, 'Copy', USER_ID)).rejects.toThrow(
					BadRequestError,
				);

				expect(await policyRows()).toHaveLength(1);
			});
		});

		describe('audit', () => {
			it('records a new policy as one row for each column, and emits each row', async () => {
				const { id } = await policyService.createPolicy(
					{ name: 'Free tier', periodUnit: 'month', maxExecutions: 10 },
					USER_ID,
				);

				const expected = [
					policyRow(id, 'name', null, 'Free tier'),
					policyRow(id, 'periodUnit', null, 'month'),
					policyRow(id, 'maxExecutions', null, 10),
				];
				expect(events).toEqual(expected);
				expect(await readAuditRows()).toEqual(expected);
			});

			it('records the name that the policy stores, with no space around it', async () => {
				const { id } = await policyService.createPolicy(
					{ name: '  Team A  ', periodUnit: 'month', maxExecutions: 10 },
					USER_ID,
				);

				expect(await readAuditRows()).toContainEqual(policyRow(id, 'name', null, 'Team A'));
			});

			it('records no row for a maximum that a new policy does not have', async () => {
				const { id } = await policyService.createPolicy(
					{ name: 'Unlimited', periodUnit: 'week', maxExecutions: null },
					USER_ID,
				);

				const expected = [
					policyRow(id, 'name', null, 'Unlimited'),
					policyRow(id, 'periodUnit', null, 'week'),
				];
				expect(events).toEqual(expected);
				expect(await readAuditRows()).toEqual(expected);
			});

			it('records one row for each column that an update changes', async () => {
				const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 10 });

				await policyService.updatePolicy(policyId, { maxExecutions: 20 }, USER_ID);

				const expected = [policyRow(policyId, 'maxExecutions', 10, 20)];
				expect(events).toEqual(expected);
				expect(await readAuditRows()).toEqual(expected);
			});

			it('records the login of a service account on each row of a new policy', async () => {
				await policyService.createPolicy(
					{ name: 'Free tier', periodUnit: 'month', maxExecutions: 10 },
					USER_ID,
					'login-1',
				);

				const stored = await Container.get(DataSource).manager.find(ExecutionLimitAudit);
				expect(stored).toHaveLength(3);
				expect(stored.map(({ loginId }) => loginId)).toEqual(['login-1', 'login-1', 'login-1']);
				expect(events.map(({ loginId }) => loginId)).toEqual(['login-1', 'login-1', 'login-1']);
			});

			it('records no row and emits no event for an update with the same values', async () => {
				const policyId = await insertPolicy({ name: 'Same', maxExecutions: 10 });

				await policyService.updatePolicy(policyId, { name: ' Same ', maxExecutions: 10 }, USER_ID);

				expect(events).toEqual([]);
				expect(await readAuditRows()).toEqual([]);
			});

			it('records a copy as one row for each column, with the id of the copy', async () => {
				const source = await insertPolicy({ name: 'Source', maxExecutions: 40 });

				const copy = await policyService.duplicatePolicy(source, 'Copy', USER_ID);

				const expected = [
					policyRow(copy.id, 'name', null, 'Copy'),
					policyRow(copy.id, 'periodUnit', null, 'month'),
					policyRow(copy.id, 'maxExecutions', null, 40),
				];
				expect(events).toEqual(expected);
				expect(await readAuditRows()).toEqual(expected);
			});

			it('records a deleted policy as one row for each column, with no new value', async () => {
				const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 10 });

				await policyService.deletePolicy(policyId, USER_ID);

				const expected = [
					policyRow(policyId, 'name', 'Free tier', null),
					policyRow(policyId, 'periodUnit', 'month', null),
					policyRow(policyId, 'maxExecutions', 10, null),
				];
				expect(events).toEqual(expected);
				expect(await readAuditRows()).toEqual(expected);
			});

			it('records no row for the delete of a policy that a project uses', async () => {
				const policyId = await insertPolicy({ name: 'Free tier' });
				await assignPolicyToProject(policyId, (await createTeamProject()).id);

				await expect(policyService.deletePolicy(policyId, USER_ID)).rejects.toThrow(ConflictError);

				expect(events).toEqual([]);
				expect(await readAuditRows()).toEqual([]);
			});

			it('keeps the policy and emits no event when the rows cannot be recorded', async () => {
				const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 10 });
				vi.spyOn(Container.get(ExecutionLimitAuditRepository), 'append').mockRejectedValueOnce(
					new Error('The audit table is not available'),
				);

				await expect(
					policyService.updatePolicy(policyId, { maxExecutions: 20 }, USER_ID),
				).rejects.toThrow('The audit table is not available');

				expect((await findPolicyRow(policyId))?.maxExecutions).toBe(10);
				expect(events).toEqual([]);
			});
		});

		describe('deletePolicy', () => {
			it('deletes a policy that no project or scope uses', async () => {
				const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 10 });

				await policyService.deletePolicy(policyId, USER_ID);

				expect(await policyRows()).toEqual([]);
			});

			it('rejects a policy that a project uses and keeps the limit', async () => {
				const project = await createTeamProject();
				const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 10 });
				await assignPolicyToProject(policyId, project.id);
				await reloadSnapshot();

				await expect(policyService.deletePolicy(policyId, USER_ID)).rejects.toThrow(ConflictError);

				expect(await policyRows()).toHaveLength(1);
				expect(await assignments().findAllAssignments({})).toHaveLength(1);
				expect(service.getApplicableLimits(project.id)?.project).not.toBeNull();
			});

			it('rejects a policy that the new-projects scope uses', async () => {
				const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 10 });
				await assignPolicyToScope(policyId, 'newProjects');

				await expect(policyService.deletePolicy(policyId, USER_ID)).rejects.toThrow(ConflictError);

				expect(await scopePolicyIds('newProjects')).toEqual([policyId]);
			});

			it('rejects a policy that does not exist', async () => {
				await expect(policyService.deletePolicy(UNKNOWN_POLICY_ID, USER_ID)).rejects.toThrow(
					NotFoundError,
				);
			});
		});
	});

	describe('project assignments', () => {
		describe('audit', () => {
			it('records an added row for a project that has no policy', async () => {
				const project = await createTeamProject();
				const policyId = await insertPolicy();
				const newRows = await startRecording();

				await assignmentService.assignPolicyToProjects(policyId, [project.id], USER_ID);

				const expected = [assignmentRow(project.id, policyId, null, policyId)];
				expect(events).toEqual(expected);
				expect(await newRows()).toEqual(expected);
			});

			it('records the removed policy, then the added policy', async () => {
				const project = await createTeamProject();
				const [first, second] = [await insertPolicy(), await insertPolicy()];
				await assignPolicyToProject(first, project.id);
				const newRows = await startRecording();

				await assignmentService.assignPolicyToProjects(second, [project.id], USER_ID);

				const expected = [
					assignmentRow(project.id, first, first, null),
					assignmentRow(project.id, second, null, second),
				];
				expect(events).toEqual(expected);
				expect(await newRows()).toEqual(expected);
			});

			it('records the removal of the project-specific limits, then their columns, then the added policy', async () => {
				const project = await createTeamProject();
				const own = await setProjectSpecific(project.id, { periodUnit: 'week', maxExecutions: 5 });
				const policyId = await insertPolicy();
				const newRows = await startRecording();

				await assignmentService.assignPolicyToProjects(policyId, [project.id], USER_ID);

				const expected = [
					assignmentRow(project.id, own, own, null),
					policyRow(own, 'periodUnit', 'week', null),
					policyRow(own, 'maxExecutions', 5, null),
					assignmentRow(project.id, policyId, null, policyId),
				];
				expect(events).toEqual(expected);
				expect(await newRows()).toEqual(expected);
			});

			it('records an added row for each project that gets the policy', async () => {
				const [first, second] = [await createTeamProject(), await createTeamProject()];
				const policyId = await insertPolicy();
				const newRows = await startRecording();

				await assignmentService.assignPolicyToProjects(policyId, [first.id, second.id], USER_ID);

				const added = [
					assignmentRow(first.id, policyId, null, policyId),
					assignmentRow(second.id, policyId, null, policyId),
				];
				expect(events).toHaveLength(2);
				expect(events).toEqual(expect.arrayContaining(added));
				expect(await newRows()).toEqual(events);
			});

			it('records no row for a project that has the policy already', async () => {
				const project = await createTeamProject();
				const policyId = await insertPolicy();
				await assignPolicyToProject(policyId, project.id);
				const newRows = await startRecording();

				await assignmentService.assignPolicyToProjects(policyId, [project.id], USER_ID);

				expect(events).toEqual([]);
				expect(await newRows()).toEqual([]);
			});

			it('records a removed row when a policy is taken from a project', async () => {
				const project = await createTeamProject();
				const policyId = await insertPolicy();
				await assignPolicyToProject(policyId, project.id);
				const newRows = await startRecording();

				await assignmentService.unassignPolicyFromProjects(policyId, [project.id], USER_ID);

				const expected = [assignmentRow(project.id, policyId, policyId, null)];
				expect(events).toEqual(expected);
				expect(await newRows()).toEqual(expected);
			});

			it('records no row when the policy is taken from a project that does not have it', async () => {
				const project = await createTeamProject();
				const [kept, other] = [await insertPolicy(), await insertPolicy()];
				await assignPolicyToProject(kept, project.id);
				const newRows = await startRecording();

				await assignmentService.unassignPolicyFromProjects(other, [project.id], USER_ID);

				expect(events).toEqual([]);
				expect(await newRows()).toEqual([]);
			});

			it('keeps the project without the policy and emits no event when the rows cannot be recorded', async () => {
				const project = await createTeamProject();
				const policyId = await insertPolicy();
				vi.spyOn(Container.get(ExecutionLimitAuditRepository), 'append').mockRejectedValueOnce(
					new Error('The audit table is not available'),
				);

				await expect(
					assignmentService.assignPolicyToProjects(policyId, [project.id], USER_ID),
				).rejects.toThrow('The audit table is not available');

				expect(await policyIdsOf(project.id)).toEqual([]);
				expect(events).toEqual([]);
			});
		});

		it('replaces the policy of a project with the second policy', async () => {
			const project = await createTeamProject();
			const [first, second] = [await insertPolicy(), await insertPolicy()];

			await assignmentService.assignPolicyToProjects(first, [project.id], USER_ID);
			await assignmentService.assignPolicyToProjects(second, [project.id], USER_ID);

			expect(await policyIdsOf(project.id)).toEqual([second]);
		});

		it('assigns the policy one time when a project is given two times', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();

			await assignmentService.assignPolicyToProjects(policyId, [project.id, project.id], USER_ID);

			expect(await policyIdsOf(project.id)).toEqual([policyId]);
		});

		it('returns the policy that it assigned', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy({ name: 'Named', periodUnit: 'week', maxExecutions: 3 });

			await expect(
				assignmentService.assignPolicyToProjects(policyId, [project.id], USER_ID),
			).resolves.toEqual({ id: policyId, name: 'Named', periodUnit: 'week', maxExecutions: 3 });
		});

		it('gives the policy to each project', async () => {
			const [first, second] = [await createTeamProject(), await createTeamProject()];
			const policyId = await insertPolicy({ maxExecutions: 15 });

			await assignmentService.assignPolicyToProjects(policyId, [first.id, second.id], USER_ID);

			expect(await policyIdsOf(first.id)).toEqual([policyId]);
			expect(await policyIdsOf(second.id)).toEqual([policyId]);
			expect(service.getApplicableLimits(first.id)?.project?.maxExecutions).toBe(15);
			expect(service.getApplicableLimits(second.id)?.project?.maxExecutions).toBe(15);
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

			await assignmentService.assignPolicyToProjects(next, [project.id], USER_ID);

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

			await assignmentService.assignPolicyToProjects(applied, [project.id], USER_ID);

			expect(await policyIdsOf(project.id)).toEqual([applied]);
		});

		it.skipIf(process.env.DB_TYPE !== 'postgresdb')(
			'assigns and unassigns a policy given by an id in upper case on Postgres',
			async () => {
				const project = await createTeamProject();
				const policyId = await insertPolicy();

				await assignmentService.assignPolicyToProjects(
					policyId.toUpperCase(),
					[project.id],
					USER_ID,
				);
				expect(await policyIdsOf(project.id)).toEqual([policyId]);

				await assignmentService.unassignPolicyFromProjects(
					policyId.toUpperCase(),
					[project.id],
					USER_ID,
				);
				expect(await policyIdsOf(project.id)).toEqual([]);
			},
		);

		it('rejects an unknown project and assigns the policy to no project', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();

			await expect(
				assignmentService.assignPolicyToProjects(
					policyId,
					[project.id, 'unknown-project'],
					USER_ID,
				),
			).rejects.toThrow('These projects do not exist: unknown-project');

			expect(await policyIdsOf(project.id)).toEqual([]);
		});

		it('rejects a personal project and assigns the policy to no project', async () => {
			const team = await createTeamProject();
			const projects = Container.get(ProjectRepository);
			const personal = await projects.save(projects.create({ name: 'Personal', type: 'personal' }));
			const policyId = await insertPolicy();

			await expect(
				assignmentService.assignPolicyToProjects(policyId, [team.id, personal.id], USER_ID),
			).rejects.toThrow(BadRequestError);

			expect(await policyIdsOf(team.id)).toEqual([]);
		});

		it('rejects a policy that does not exist', async () => {
			const project = await createTeamProject();

			await expect(
				assignmentService.assignPolicyToProjects(UNKNOWN_POLICY_ID, [project.id], USER_ID),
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
				USER_ID,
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
			expect(service.getApplicableLimits(project.id)?.project?.maxExecutions).toBe(10);
			expect(events).toEqual([]);
			await announce();

			expect(await policyIdsOf(project.id)).toEqual([]);
			expect(service.getApplicableLimits(project.id)?.project).toBeNull();
			const expected = [assignmentRow(project.id, policyId, policyId, null)];
			expect(events).toEqual(expected);
			expect(await readAuditRows()).toEqual(expected);
		});

		it('deletes the project-specific limits of a deleted project', async () => {
			const project = await createTeamProject();
			const own = await setProjectSpecific(project.id, { periodUnit: 'week', maxExecutions: 10 });
			const newRows = await startRecording();

			await (await deleteProjectLimits(project.id))();

			expect(await findPolicyRow(own)).toBeNull();
			const expected = [
				assignmentRow(project.id, own, own, null),
				policyRow(own, 'periodUnit', 'week', null),
				policyRow(own, 'maxExecutions', 10, null),
			];
			expect(events).toEqual(expected);
			expect(await newRows()).toEqual(expected);
		});

		it('takes no settings lock for a deleted project with no policy', async () => {
			const project = await createTeamProject();

			await (await deleteProjectLimits(project.id))();

			expect(events).toEqual([]);
			expect(await readAuditRows()).toEqual([]);
			// The lock creates the settings row, so no row means no lock.
			expect(
				await Container.get(SettingsRepository).findByKey('features.executionLimits'),
			).toBeNull();
		});
	});

	describe('project-specific limits', () => {
		const limits = { periodUnit: 'week' as const, maxExecutions: 20 };

		describe('audit', () => {
			it('records the columns of the new limits, then the added row', async () => {
				const project = await createTeamProject();
				const newRows = await startRecording();

				await assignmentService.setProjectSpecificLimits(
					project.id,
					{ periodUnit: 'week', maxExecutions: 5 },
					USER_ID,
				);

				const [own] = await policyIdsOf(project.id);
				const expected = [
					policyRow(own, 'periodUnit', null, 'week'),
					policyRow(own, 'maxExecutions', null, 5),
					assignmentRow(project.id, own, null, own),
				];
				expect(events).toEqual(expected);
				expect(await newRows()).toEqual(expected);
			});

			it('records the removed policy, the columns of the new limits, then the added row', async () => {
				const project = await createTeamProject();
				const policyId = await insertPolicy();
				await assignPolicyToProject(policyId, project.id);
				const newRows = await startRecording();

				await assignmentService.setProjectSpecificLimits(
					project.id,
					{ periodUnit: 'week', maxExecutions: 5 },
					USER_ID,
				);

				const [own] = await policyIdsOf(project.id);
				const expected = [
					assignmentRow(project.id, policyId, policyId, null),
					policyRow(own, 'periodUnit', null, 'week'),
					policyRow(own, 'maxExecutions', null, 5),
					assignmentRow(project.id, own, null, own),
				];
				expect(events).toEqual(expected);
				expect(await newRows()).toEqual(expected);
			});

			it('records only the changed columns when the limits change again', async () => {
				const project = await createTeamProject();
				const own = await setProjectSpecific(project.id, { periodUnit: 'week', maxExecutions: 5 });
				const newRows = await startRecording();

				await assignmentService.setProjectSpecificLimits(
					project.id,
					{ periodUnit: 'day', maxExecutions: 5 },
					USER_ID,
				);

				const expected = [policyRow(own, 'periodUnit', 'week', 'day')];
				expect(events).toEqual(expected);
				expect(await newRows()).toEqual(expected);
			});

			it('records no row when the limits stay the same', async () => {
				const project = await createTeamProject();
				await setProjectSpecific(project.id, { periodUnit: 'week', maxExecutions: 5 });
				const newRows = await startRecording();

				await assignmentService.setProjectSpecificLimits(
					project.id,
					{ periodUnit: 'week', maxExecutions: 5 },
					USER_ID,
				);

				expect(events).toEqual([]);
				expect(await newRows()).toEqual([]);
			});

			it('records the removal of project-specific limits, then their columns', async () => {
				const project = await createTeamProject();
				const own = await setProjectSpecific(project.id, { periodUnit: 'week', maxExecutions: 5 });
				const newRows = await startRecording();

				await assignmentService.removeProjectLimits(project.id, USER_ID);

				const expected = [
					assignmentRow(project.id, own, own, null),
					policyRow(own, 'periodUnit', 'week', null),
					policyRow(own, 'maxExecutions', 5, null),
				];
				expect(events).toEqual(expected);
				expect(await newRows()).toEqual(expected);
			});

			it('records a removed row for a shared policy that is removed from a project', async () => {
				const project = await createTeamProject();
				const policyId = await insertPolicy();
				await assignPolicyToProject(policyId, project.id);
				const newRows = await startRecording();

				await assignmentService.removeProjectLimits(project.id, USER_ID);

				const expected = [assignmentRow(project.id, policyId, policyId, null)];
				expect(events).toEqual(expected);
				expect(await newRows()).toEqual(expected);
			});

			it('records no row for a project that has no limit', async () => {
				const project = await createTeamProject();
				const newRows = await startRecording();

				await assignmentService.removeProjectLimits(project.id, USER_ID);

				expect(events).toEqual([]);
				expect(await newRows()).toEqual([]);
			});
		});

		it('creates a policy with no name and its assignment', async () => {
			const project = await createTeamProject();

			const result = await assignmentService.setProjectSpecificLimits(project.id, limits, USER_ID);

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
				USER_ID,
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

			await assignmentService.assignPolicyToProjects(named, [project.id], USER_ID);

			expect(await policyIdsOf(project.id)).toEqual([named]);
			expect(await findPolicyRow(own)).toBeNull();
		});

		it('does not unassign project-specific limits by policy id', async () => {
			const project = await createTeamProject();
			const own = await setProjectSpecific(project.id, limits);

			await expect(
				assignmentService.unassignPolicyFromProjects(own, [project.id], USER_ID),
			).rejects.toThrow(NotFoundError);

			expect(await policyIdsOf(project.id)).toEqual([own]);
		});

		it('removes the project-specific limits and the named policy assignment', async () => {
			const [withOwn, withNamed] = [await createTeamProject(), await createTeamProject()];
			const own = await setProjectSpecific(withOwn.id, limits);
			const named = await insertPolicy();
			await assignPolicyToProject(named, withNamed.id);

			await assignmentService.removeProjectLimits(withOwn.id, USER_ID);
			await assignmentService.removeProjectLimits(withNamed.id, USER_ID);

			expect(await findPolicyRow(own)).toBeNull();
			expect(await policyIdsOf(withNamed.id)).toEqual([]);
			expect(await findPolicyRow(named)).not.toBeNull();
		});

		it('rejects limits above the instance limit, for a personal project and for an unknown project', async () => {
			await service.updateSettings({ instanceMaxExecutions: 10 }, USER_ID);
			const team = await createTeamProject();
			const projects = Container.get(ProjectRepository);
			const personal = await projects.save(projects.create({ name: 'Personal', type: 'personal' }));

			await expect(
				assignmentService.setProjectSpecificLimits(
					team.id,
					{ ...limits, periodUnit: 'month' },
					USER_ID,
				),
			).rejects.toThrow(BadRequestError);
			await expect(
				assignmentService.setProjectSpecificLimits(
					personal.id,
					{ ...limits, maxExecutions: 5 },
					USER_ID,
				),
			).rejects.toThrow(BadRequestError);
			await expect(
				assignmentService.setProjectSpecificLimits(
					'unknown-project',
					{ ...limits, maxExecutions: 5 },
					USER_ID,
				),
			).rejects.toThrow(NotFoundError);

			expect(await policyRows()).toEqual([]);
		});

		it('keeps limits above a lowered instance limit and checks each change', async () => {
			const project = await createTeamProject();
			const monthly = { periodUnit: 'month' as const, maxExecutions: 20 };
			await assignmentService.setProjectSpecificLimits(project.id, monthly, USER_ID);
			await service.updateSettings({ instanceMaxExecutions: 10 }, USER_ID);

			await expect(
				assignmentService.setProjectSpecificLimits(project.id, monthly, USER_ID),
			).resolves.toMatchObject(monthly);
			await expect(
				assignmentService.setProjectSpecificLimits(
					project.id,
					{ ...monthly, periodUnit: 'day' },
					USER_ID,
				),
			).rejects.toThrow(BadRequestError);
			await expect(
				assignmentService.setProjectSpecificLimits(
					project.id,
					{ ...monthly, periodUnit: 'week' },
					USER_ID,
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

				await assignmentService.unassignPolicyFromProjects(named, [projectId], USER_ID);

				expect(await policyIdsOf(projectId)).toEqual([own]);
				expect(await findPolicyRow(named)).not.toBeNull();
			});

			it('assign of another policy deletes the project-specific policy', async () => {
				const { projectId, own, named } = await seed();
				const next = await insertPolicy();

				await assignmentService.assignPolicyToProjects(next, [projectId], USER_ID);

				expect(await findPolicyRow(own)).toBeNull();
				expect((await policyRows()).map(({ id }) => id).sort()).toEqual([named, next].sort());
			});

			it('removeProjectLimits deletes the project-specific policy and the named assignment, and keeps the named policy', async () => {
				const { projectId, own, named } = await seed();

				await assignmentService.removeProjectLimits(projectId, USER_ID);

				expect(await findPolicyRow(own)).toBeNull();
				expect(await policyIdsOf(projectId)).toEqual([]);
				expect(await findPolicyRow(named)).not.toBeNull();
			});

			it('setProjectSpecificLimits changes that policy and makes it the only policy', async () => {
				const { projectId, own, named } = await seed();

				await assignmentService.setProjectSpecificLimits(projectId, limits, USER_ID);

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
			await assignmentService.setProjectSpecificLimits(project.id, limits, USER_ID);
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
				USER_ID,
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

			await assignmentService.setProjectSpecificLimits(project.id, limits, USER_ID);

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
				USER_ID,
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
				USER_ID,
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
				USER_ID,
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
				USER_ID,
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
					USER_ID,
				),
			).rejects.toThrow(NotFoundError);
			expect(await policyIdsOf(project.id)).toEqual([]);
		});

		it('setProjectLimit with source policy throws NotFoundError for the id of project-specific limits', async () => {
			const [source, target] = [await createTeamProject(), await createTeamProject()];
			const own = await setProjectSpecific(source.id, { periodUnit: 'week', maxExecutions: 5 });

			await expect(
				assignmentService.setProjectLimit(target.id, { source: 'policy', policyId: own }, USER_ID),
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
					USER_ID,
				),
			).rejects.toThrow(NotFoundError);
			await expect(
				assignmentService.setProjectLimit(
					personal.id,
					{ source: 'policy', policyId: named },
					USER_ID,
				),
			).rejects.toThrow(BadRequestError);
			await expect(
				assignmentService.setProjectLimit(
					personal.id,
					{ source: 'project', periodUnit: 'week', maxExecutions: 5 },
					USER_ID,
				),
			).rejects.toThrow(BadRequestError);
		});

		it('setProjectLimit with source project rejects a maximum above the instance limit', async () => {
			await service.updateSettings({ instanceMaxExecutions: 10 }, USER_ID);
			const project = await createTeamProject();

			await expect(
				assignmentService.setProjectLimit(
					project.id,
					{ source: 'project', periodUnit: 'month', maxExecutions: 11 },
					USER_ID,
				),
			).rejects.toThrow(BadRequestError);
			expect(await policyIdsOf(project.id)).toEqual([]);
		});

		it('getProjectLimits throws NotFoundError for an unknown project', async () => {
			await expect(assignmentService.getProjectLimits('unknown-project')).rejects.toThrow(
				NotFoundError,
			);
		});

		it('getProjectLimits throws BadRequestError for a personal project', async () => {
			const personal = await createPersonalProject();

			await expect(assignmentService.getProjectLimits(personal.id)).rejects.toThrow(
				BadRequestError,
			);
		});

		it('removeProjectLimits throws NotFoundError for an unknown project', async () => {
			await expect(
				assignmentService.removeProjectLimits('unknown-project', USER_ID),
			).rejects.toThrow(NotFoundError);
		});

		it('removeProjectLimits throws BadRequestError for a personal project', async () => {
			const personal = await createPersonalProject();

			await expect(assignmentService.removeProjectLimits(personal.id, USER_ID)).rejects.toThrow(
				BadRequestError,
			);
		});

		it('removeProjectLimits emits no event and writes no audit row for an invalid project', async () => {
			await expect(
				assignmentService.removeProjectLimits('unknown-project', USER_ID),
			).rejects.toThrow(NotFoundError);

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
					USER_ID,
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
				assignmentService.unassignPolicyFromProjects(policyId, [team.id, personal.id], USER_ID),
			).rejects.toThrow(BadRequestError);

			expect(await policyIdsOf(team.id)).toEqual([policyId]);
		});

		it('accepts a project id that appears twice', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();
			await assignPolicyToProject(policyId, project.id);

			await assignmentService.unassignPolicyFromProjects(
				policyId,
				[project.id, project.id],
				USER_ID,
			);

			expect(await policyIdsOf(project.id)).toEqual([]);
		});
	});

	describe('scope assignments', () => {
		const scopePolicy = async () => await scopePolicyIds('newProjects');

		describe('audit', () => {
			it('records an added row for a scope that gets a policy', async () => {
				const policyId = await insertPolicy();
				const newRows = await startRecording();

				await assignmentService.assignPolicyToScope(policyId, 'newProjects', USER_ID);

				const expected = [scopeRow(policyId, null, 'newProjects')];
				expect(events).toEqual(expected);
				expect(await newRows()).toEqual(expected);
			});

			it('records the removed policy, then the added policy', async () => {
				const [first, second] = [await insertPolicy(), await insertPolicy()];
				await assignPolicyToScope(first, 'newProjects');
				const newRows = await startRecording();

				await assignmentService.assignPolicyToScope(second, 'newProjects', USER_ID);

				const expected = [
					scopeRow(first, 'newProjects', null),
					scopeRow(second, null, 'newProjects'),
				];
				expect(events).toEqual(expected);
				expect(await newRows()).toEqual(expected);
			});

			it('records no row when the scope has the policy already', async () => {
				const policyId = await insertPolicy();
				await assignPolicyToScope(policyId, 'newProjects');
				const newRows = await startRecording();

				await assignmentService.assignPolicyToScope(policyId, 'newProjects', USER_ID);

				expect(events).toEqual([]);
				expect(await newRows()).toEqual([]);
			});

			it('records a removed row when the policy is taken from the scope, and none the second time', async () => {
				const policyId = await insertPolicy();
				await assignPolicyToScope(policyId, 'newProjects');
				const newRows = await startRecording();

				await assignmentService.unassignPolicyFromScope('newProjects', USER_ID);
				await assignmentService.unassignPolicyFromScope('newProjects', USER_ID);

				const expected = [scopeRow(policyId, 'newProjects', null)];
				expect(events).toEqual(expected);
				expect(await newRows()).toEqual(expected);
			});
		});

		it('assigns a policy, replaces it with another and removes it', async () => {
			const [first, second] = [await insertPolicy(), await insertPolicy()];

			await assignmentService.assignPolicyToScope(first, 'newProjects', USER_ID);
			expect(await scopePolicy()).toEqual([first]);
			await assignmentService.assignPolicyToScope(second, 'newProjects', USER_ID);
			expect(await scopePolicy()).toEqual([second]);
			await assignmentService.unassignPolicyFromScope('newProjects', USER_ID);
			expect(await scopePolicy()).toEqual([]);
		});

		it('returns the id and name of the policy it assigns', async () => {
			const policyId = await insertPolicy({ name: 'Standard' });

			expect(await assignmentService.assignPolicyToScope(policyId, 'newProjects', USER_ID)).toEqual(
				{ id: policyId, name: 'Standard' },
			);
		});

		it('rejects a policy that does not exist', async () => {
			await expect(
				assignmentService.assignPolicyToScope(UNKNOWN_POLICY_ID, 'newProjects', USER_ID),
			).rejects.toThrow(NotFoundError);
		});

		it('rejects the project-specific limits of a project and keeps the scope policy', async () => {
			const project = await createTeamProject();
			const own = await setProjectSpecific(project.id, { periodUnit: 'month', maxExecutions: 10 });

			await expect(
				assignmentService.assignPolicyToScope(own, 'newProjects', USER_ID),
			).rejects.toThrow(BadRequestError);
			expect(await scopePolicy()).toEqual([]);
		});

		it('reads the id and name of the scope policy, and null when the scope has none', async () => {
			const policyId = await insertPolicy({ name: 'Standard' });

			expect(await assignmentService.getScopePolicy('newProjects')).toBeNull();
			await assignmentService.assignPolicyToScope(policyId, 'newProjects', USER_ID);
			expect(await assignmentService.getScopePolicy('newProjects')).toEqual({
				id: policyId,
				name: 'Standard',
			});
		});

		it('leaves the projects that already have the policy as they are', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();
			await assignPolicyToProject(policyId, project.id);

			await assignmentService.assignPolicyToScope(policyId, 'newProjects', USER_ID);
			await assignmentService.unassignPolicyFromScope('newProjects', USER_ID);

			expect(await assignments().findAssignmentsOfProjects([project.id], {})).toHaveLength(1);
		});
	});

	describe('new project policy', () => {
		const settingsRow = async () =>
			await Container.get(SettingsRepository).findByKey('features.executionLimits');

		it('gives a new team project the newProjects policy and reloads the limits in memory', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy({ maxExecutions: 10 });
			await assignPolicyToScope(policyId, 'newProjects');

			await assignmentService.assignPolicyToNewProject(project.id);

			expect(await policyIdsOf(project.id)).toEqual([policyId]);
			expect(service.getApplicableLimits(project.id)?.project?.maxExecutions).toBe(10);
			// A change that n8n made has no user.
			const expected = [
				{ ...assignmentRow(project.id, policyId, null, policyId), updatedBy: null },
			];
			expect(events).toEqual(expected);
			expect(await readAuditRows()).toEqual(expected);
		});

		it('assigns no policy and takes no settings lock when newProjects has no policy', async () => {
			const project = await createTeamProject();
			await assignPolicyToScope(await insertPolicy(), 'personalProjects');

			await assignmentService.assignPolicyToNewProject(project.id);

			expect(await policyIdsOf(project.id)).toEqual([]);
			expect(await settingsRow()).toBeNull();
		});

		it('keeps the policy of a project when newProjects changes later', async () => {
			const [first, second] = [await insertPolicy(), await insertPolicy()];
			await assignmentService.assignPolicyToScope(first, 'newProjects', USER_ID);
			const early = await createTeamProject();
			await assignmentService.assignPolicyToNewProject(early.id);

			await assignmentService.assignPolicyToScope(second, 'newProjects', USER_ID);
			const middle = await createTeamProject();
			await assignmentService.assignPolicyToNewProject(middle.id);

			await assignmentService.unassignPolicyFromScope('newProjects', USER_ID);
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
			await assignmentService.unassignPolicyFromScope('newProjects', USER_ID);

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
			await service.updateSettings({ instanceMaxExecutions: 100 }, USER_ID);
			await countToday(45, 5);

			expect(await service.getInstanceUsage()).toMatchObject({
				usage: { executions: 40 },
				maxExecutions: 100,
			});
		});

		it('uses the period unit of the settings', async () => {
			await service.updateSettings({ periodUnit: 'day' }, USER_ID);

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
				await service.updateSettings({ periodUnit: 'day', instanceMaxExecutions: 100 }, USER_ID);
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

				expect(limits).toEqual(service.getApplicableLimits(projectId)?.project);
				expect(limits).toMatchObject({ periodUnit: 'day', maxExecutions: 5 });
			});

			it('rejects an unknown project with NotFoundError and a personal project with BadRequestError', async () => {
				const projects = Container.get(ProjectRepository);
				const personal = await projects.save(
					projects.create({ name: 'Personal', type: 'personal' }),
				);

				await expect(service.getProjectUsage('unknown-project')).rejects.toThrow(NotFoundError);
				await expect(service.getProjectUsage(personal.id)).rejects.toThrow(BadRequestError);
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
						await assignmentService.removeProjectLimits(lost.projectId, USER_ID);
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
		});
	});
});
