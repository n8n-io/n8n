import { createTeamProject } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';

import { ExecutionLimitAssignmentService } from '../execution-limit-assignment.service';
import { ExecutionLimitPolicyRepository } from '../execution-limit-policy.repository';
import { ExecutionLimitPolicyService } from '../execution-limit-policy.service';
import { ExecutionLimitsService } from '../execution-limits.service';
import {
	assignPolicyToProject,
	assignPolicyToScope,
	insertPolicy,
	scopePolicyIds,
} from './policy-rows';
import {
	ACTOR,
	UNKNOWN_POLICY_ID,
	policyRows,
	assignments,
	reloadSnapshot,
	readLimits,
	findPolicyRow,
	setProjectSpecific,
	useServiceTestDb,
} from './service-setup';

describe('ExecutionLimitPolicyService', () => {
	let service: ExecutionLimitsService;
	let policyService: ExecutionLimitPolicyService;
	let assignmentService: ExecutionLimitAssignmentService;

	useServiceTestDb();

	beforeAll(() => {
		service = Container.get(ExecutionLimitsService);
		policyService = Container.get(ExecutionLimitPolicyService);
		assignmentService = Container.get(ExecutionLimitAssignmentService);
	});

	describe('policies', () => {
		describe('createPolicy', () => {
			it('stores the policy with a trimmed name', async () => {
				const policy = await policyService.createPolicy(
					{ name: '  Free tier  ', periodUnit: 'month', maxExecutions: 50 },
					ACTOR,
				);

				const { projectCount, scopes, ...stored } = policy;
				expect(stored).toEqual({
					id: expect.any(String),
					name: 'Free tier',
					description: null,
					periodUnit: 'month',
					maxExecutions: 50,
				});
				expect(projectCount).toBe(0);
				expect(scopes).toEqual([]);
				expect(await findPolicyRow(policy.id)).toEqual(stored);
			});

			it('stores a trimmed description and null for a blank one', async () => {
				const withText = await policyService.createPolicy(
					{ name: 'With', description: '  Plan A  ', periodUnit: 'month', maxExecutions: 5 },
					ACTOR,
				);
				const blank = await policyService.createPolicy(
					{ name: 'Blank', description: '   ', periodUnit: 'month', maxExecutions: 5 },
					ACTOR,
				);

				expect(withText.description).toBe('Plan A');
				expect((await findPolicyRow(withText.id))?.description).toBe('Plan A');
				expect(blank.description).toBeNull();
				expect((await findPolicyRow(blank.id))?.description).toBeNull();
			});

			it('rejects a description with 256 characters and stores nothing', async () => {
				await expect(
					policyService.createPolicy(
						{ name: 'Long', description: 'x'.repeat(256), periodUnit: 'month', maxExecutions: 5 },
						ACTOR,
					),
				).rejects.toThrow(BadRequestError);

				expect(await policyRows()).toEqual([]);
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
					description: null,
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

				expect(readLimits(first.id)?.project?.maxExecutions).toBe(30);
				expect(readLimits(second.id)?.project?.maxExecutions).toBe(30);
			});

			it('renames a policy and keeps its maximum and its projects', async () => {
				const policyId = await insertPolicy({ name: 'Old', maxExecutions: 10 });
				await assignPolicyToProject(policyId, (await createTeamProject()).id);

				const policy = await policyService.updatePolicy(policyId, { name: ' New ' }, ACTOR);

				const { projectCount, scopes, ...stored } = policy;
				expect(stored).toEqual({
					id: policyId,
					name: 'New',
					description: null,
					periodUnit: 'month',
					maxExecutions: 10,
				});
				expect(projectCount).toBe(1);
				expect(scopes).toEqual([]);
				expect(await findPolicyRow(policyId)).toEqual(stored);
			});

			it('writes a change of the description only', async () => {
				const policyId = await insertPolicy({ name: 'Same', description: 'Old text' });
				const updateSpy = vi.spyOn(
					Container.get(ExecutionLimitPolicyRepository),
					'updateSharedPolicy',
				);

				try {
					const policy = await policyService.updatePolicy(
						policyId,
						{ description: ' New text ' },
						ACTOR,
					);

					expect(updateSpy).toHaveBeenCalledTimes(1);
					expect(policy.description).toBe('New text');
					expect((await findPolicyRow(policyId))?.description).toBe('New text');
				} finally {
					updateSpy.mockRestore();
				}
			});

			it('removes the description with null and keeps it when a change does not name it', async () => {
				const policyId = await insertPolicy({ name: 'Same', description: 'Text' });

				await policyService.updatePolicy(policyId, { maxExecutions: 7 }, ACTOR);
				expect((await findPolicyRow(policyId))?.description).toBe('Text');

				await policyService.updatePolicy(policyId, { description: null }, ACTOR);
				expect((await findPolicyRow(policyId))?.description).toBeNull();
			});

			it('rejects a description with 256 characters and keeps the stored one', async () => {
				const policyId = await insertPolicy({ name: 'Same', description: 'Text' });

				await expect(
					policyService.updatePolicy(policyId, { description: 'x'.repeat(256) }, ACTOR),
				).rejects.toThrow(BadRequestError);

				expect((await findPolicyRow(policyId))?.description).toBe('Text');
			});

			it('returns the current scopes of the policy', async () => {
				const policyId = await insertPolicy({ name: 'Old' });
				await assignPolicyToScope(policyId, 'newProjects');

				const policy = await policyService.updatePolicy(policyId, { name: 'New' }, ACTOR);

				expect(policy.scopes).toEqual(['newProjects']);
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
			it('makes a policy with the same description and maximum, a new name and no assignment', async () => {
				const project = await createTeamProject();
				const source = await insertPolicy({
					name: 'Source',
					description: 'Source text',
					maxExecutions: 40,
				});
				await assignPolicyToProject(source, project.id);
				await assignPolicyToScope(source, 'newProjects');

				const copy = await policyService.duplicatePolicy(source, ' Copy ', ACTOR);

				expect(copy).toEqual({
					id: expect.any(String),
					name: 'Copy',
					description: 'Source text',
					periodUnit: 'month',
					maxExecutions: 40,
					projectCount: 0,
					scopes: [],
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
				expect(readLimits(project.id)?.project).not.toBeNull();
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
				description: null,
				periodUnit: 'month',
				maxExecutions: 100,
				projectCount: 1,
				scopes: [],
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
});
