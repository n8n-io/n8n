import { createTeamProject } from '@n8n/backend-test-utils';
import { DatabaseConfig } from '@n8n/config';
import { DbLock, ProjectRepository, TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';
import { createDeferredPromise, type IDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { sleep } from '@n8n/utils/sleep';

import { ExecutionLimitAudit } from '../execution-limit-audit.entity';
import { ExecutionLimitAuditRepository } from '../execution-limit-audit.repository';
import { ExecutionLimitAssignmentService } from '../execution-limit-assignment.service';
import { ExecutionLimitPolicyService } from '../execution-limit-policy.service';
import { ExecutionLimitWriter } from '../execution-limit.writer';
import { ExecutionLimitsSnapshot } from '../execution-limits-snapshot';
import { ExecutionLimitsService } from '../execution-limits.service';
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
	UNKNOWN_POLICY_ID,
	events,
	readAuditRows,
	policyRows,
	assignments,
	settingsRow,
	spyOnWriteLock,
	reloadSnapshot,
	readLimits,
	policyIdsOf,
	findPolicyRow,
	setProjectSpecific,
	deleteProjectLimits,
	useServiceTestDb,
} from './service-setup';

describe('ExecutionLimitAssignmentService', () => {
	let service: ExecutionLimitsService;
	let policyService: ExecutionLimitPolicyService;
	let assignmentService: ExecutionLimitAssignmentService;

	useServiceTestDb();

	beforeAll(() => {
		service = Container.get(ExecutionLimitsService);
		policyService = Container.get(ExecutionLimitPolicyService);
		assignmentService = Container.get(ExecutionLimitAssignmentService);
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
				description: null,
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
							after: { ...values('A', 10), description: null },
						},
						{
							...ofScope(scope),
							action: 'unassigned',
							policyId: a,
							before: { ...values('A', 10), description: null },
							after: null,
						},
						{
							...ofScope(scope),
							action: 'assigned',
							policyId: b,
							before: null,
							after: { ...values('B', 20), description: null },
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
						after: { ...values('A', 10), description: null },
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
						before: { ...values('A', 10), description: null },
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
					after: { ...policy('Free tier', 10), description: null },
				},
				{
					...shared,
					action: 'updated',
					policyId: id,
					before: { ...policy('Free tier', 10), description: null },
					after: { ...policy('Free tier', 20), description: null },
				},
				{
					...shared,
					action: 'created',
					policyId: copyId,
					before: null,
					after: { ...policy('Copy', 20), description: null },
				},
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
					after: { ...policy('Free tier', 20), description: null },
				},
				{
					...ofScope,
					action: 'unassigned',
					policyId: id,
					before: { ...policy('Free tier', 20), description: null },
					after: null,
				},
				{
					...shared,
					action: 'deleted',
					policyId: id,
					before: { ...policy('Free tier', 20), description: null },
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
			).resolves.toEqual({
				id: policyId,
				name: 'Named',
				description: null,
				periodUnit: 'week',
				maxExecutions: 3,
			});
		});

		it('gives the policy to each project', async () => {
			const [first, second] = [await createTeamProject(), await createTeamProject()];
			const policyId = await insertPolicy({ maxExecutions: 15 });

			await assignmentService.assignPolicyToProjects(policyId, [first.id, second.id], ACTOR);

			expect(await policyIdsOf(first.id)).toEqual([policyId]);
			expect(await policyIdsOf(second.id)).toEqual([policyId]);
			expect(readLimits(first.id)?.project?.maxExecutions).toBe(15);
			expect(readLimits(second.id)?.project?.maxExecutions).toBe(15);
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
			expect(readLimits(project.id)?.project?.maxExecutions).toBe(10);
			await announce();

			expect(await policyIdsOf(project.id)).toEqual([]);
			expect(readLimits(project.id)?.project).toBeNull();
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
				description: null,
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

		it('returns the id, name, period and maximum of the policy it assigns', async () => {
			const policyId = await insertPolicy({
				name: 'Standard',
				periodUnit: 'week',
				maxExecutions: 7,
			});

			expect(await assignmentService.assignPolicyToScope(policyId, 'newProjects', ACTOR)).toEqual({
				id: policyId,
				name: 'Standard',
				description: null,
				periodUnit: 'week',
				maxExecutions: 7,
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

		it('reads the scope policy with its period and maximum, and null when the scope has none', async () => {
			const policyId = await insertPolicy({
				name: 'Standard',
				periodUnit: 'day',
				maxExecutions: null,
			});

			expect(await assignmentService.getScopePolicy('newProjects')).toBeNull();
			await assignmentService.assignPolicyToScope(policyId, 'newProjects', ACTOR);
			expect(await assignmentService.getScopePolicy('newProjects')).toEqual({
				id: policyId,
				name: 'Standard',
				description: null,
				periodUnit: 'day',
				maxExecutions: null,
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

			expect(readLimits(personal.id, 'personal')?.project).toMatchObject({
				maxExecutions: 5,
				policy: { id: policyId, name: 'Personal cap' },
			});
			expect(readLimits(team.id)?.project).toBeNull();

			await assignmentService.unassignPolicyFromScope('personalProjects', ACTOR);

			expect(readLimits(personal.id, 'personal')?.project).toBeNull();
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

			expect(readLimits(personal.id, 'personal')?.project).toMatchObject({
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
			expect(readLimits(project.id)?.project?.maxExecutions).toBe(10);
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
