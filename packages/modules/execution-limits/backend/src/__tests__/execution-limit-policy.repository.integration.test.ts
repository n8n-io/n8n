import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { ExecutionLimitPolicy } from '../execution-limit-policy.entity';
import { ExecutionLimitPolicyAssignment } from '../execution-limit-policy-assignment.entity';
import { ExecutionLimitPolicyScopeAssignment } from '../execution-limit-policy-scope-assignment.entity';
import { ExecutionLimitPolicyRepository } from '../execution-limit-policy.repository';
import { assignPolicyToProject, assignPolicyToScope, insertPolicy } from './policy-rows';

describe('ExecutionLimitPolicyRepository', () => {
	let repository: ExecutionLimitPolicyRepository;
	let dataSource: DataSource;

	const projectsOf = async (policyId: string) =>
		(await dataSource.getRepository(ExecutionLimitPolicyAssignment).findBy({ policyId })).map(
			({ projectId }) => projectId,
		);

	const scopesOf = async (policyId: string) =>
		(await dataSource.getRepository(ExecutionLimitPolicyScopeAssignment).findBy({ policyId })).map(
			({ scope }) => scope,
		);

	beforeAll(async () => {
		await testModules.loadModules(['execution-limits'], {
			'execution-limits': async () => await import('../execution-limits.module.js'),
		});
		await testDb.init();
		repository = Container.get(ExecutionLimitPolicyRepository);
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await dataSource.getRepository(ExecutionLimitPolicy).delete({});
		await testDb.truncate(['Project']);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	describe('findProjectPolicies', () => {
		it('returns an empty list when no policy is assigned', async () => {
			expect(await repository.findProjectPolicies({})).toEqual([]);
		});

		it('returns one row for each assignment with the id, name, period and maximum of the policy', async () => {
			const [first, second] = [await createTeamProject(), await createTeamProject()];
			const policyId = await insertPolicy({
				name: 'Free tier',
				periodUnit: 'week',
				maxExecutions: 40,
			});
			await assignPolicyToProject(policyId, first.id);
			await assignPolicyToProject(policyId, second.id);

			const rows = await repository.findProjectPolicies({});

			expect(rows).toHaveLength(2);
			expect(rows).toEqual(
				expect.arrayContaining([
					{
						projectId: first.id,
						policyId,
						name: 'Free tier',
						periodUnit: 'week',
						maxExecutions: 40,
					},
					{
						projectId: second.id,
						policyId,
						name: 'Free tier',
						periodUnit: 'week',
						maxExecutions: 40,
					},
				]),
			);
		});

		it('returns a number for the maximum', async () => {
			const project = await createTeamProject();
			await assignPolicyToProject(await insertPolicy({ maxExecutions: 7 }), project.id);

			const [row] = await repository.findProjectPolicies({});

			expect(typeof row.maxExecutions).toBe('number');
		});

		it('returns null for a policy with no maximum, and null for the name of own limits', async () => {
			const project = await createTeamProject();
			await assignPolicyToProject(
				await insertPolicy({ name: null, maxExecutions: null }),
				project.id,
			);

			const [row] = await repository.findProjectPolicies({});

			expect(row).toMatchObject({ name: null, maxExecutions: null });
		});

		it('puts the policies of one project together, ordered by policy id', async () => {
			const [first, second] = [await createTeamProject(), await createTeamProject()];
			const policyIds = [
				await insertPolicy({ maxExecutions: 300 }),
				await insertPolicy({ maxExecutions: 20 }),
				await insertPolicy({ maxExecutions: null }),
			];
			for (const policyId of policyIds) {
				await assignPolicyToProject(policyId, first.id);
				await assignPolicyToProject(policyId, second.id);
			}

			const rows = await repository.findProjectPolicies({});

			const projectIds = rows.map(({ projectId }) => projectId);
			expect(projectIds).toEqual([...projectIds].sort());
			for (const projectId of [first.id, second.id]) {
				expect(
					rows.filter((row) => row.projectId === projectId).map(({ policyId }) => policyId),
				).toEqual([...policyIds].sort());
			}
		});

		it('returns only the rows of the given projects', async () => {
			const [first, second, third] = [
				await createTeamProject(),
				await createTeamProject(),
				await createTeamProject(),
			];
			const policyId = await insertPolicy();
			for (const project of [first, second, third]) {
				await assignPolicyToProject(policyId, project.id);
			}

			const rows = await repository.findProjectPolicies({}, [first.id, third.id, 'unknown']);

			expect(rows.map(({ projectId }) => projectId).sort()).toEqual([first.id, third.id].sort());
		});

		it('returns an empty list for an empty list of project ids', async () => {
			const project = await createTeamProject();
			await assignPolicyToProject(await insertPolicy(), project.id);

			expect(await repository.findProjectPolicies({}, [])).toEqual([]);
		});

		it('returns the same rows inside a transaction', async () => {
			const project = await createTeamProject();
			await assignPolicyToProject(await insertPolicy(), project.id);

			const rows = await Container.get(TransactionRunner).run(
				{},
				async (ctx) => await repository.findProjectPolicies(ctx),
			);

			expect(rows).toHaveLength(1);
		});

		it('leaves out a policy with no assignment and a policy with a scope assignment only', async () => {
			await insertPolicy();
			await assignPolicyToScope(await insertPolicy(), 'newProjects');

			expect(await repository.findProjectPolicies({})).toEqual([]);
		});
	});

	describe('policies', () => {
		it('inserts a policy and finds it by id and by name', async () => {
			const id = randomUUID();

			await repository.insertPolicy(
				{ id, name: 'Free tier', periodUnit: 'day', maxExecutions: 25 },
				{},
			);

			const expected = { id, name: 'Free tier', periodUnit: 'day', maxExecutions: 25 };
			expect(await repository.findPolicy(id, {})).toEqual(expected);
			expect(await repository.findPolicyByName('Free tier', {})).toEqual(expected);
		});

		it('returns null for a policy that does not exist', async () => {
			expect(await repository.findPolicy(randomUUID(), {})).toBeNull();
			expect(await repository.findPolicyByName('Unknown', {})).toBeNull();
		});

		it('updates the name, the period and the maximum of a policy', async () => {
			const id = await insertPolicy({ name: 'Old', maxExecutions: 10 });
			const next = { name: 'New', periodUnit: 'week' as const, maxExecutions: null };

			await repository.updatePolicy(id, next, {});

			expect(await repository.findPolicy(id, {})).toEqual({ id, ...next });
		});

		it('deletes a policy with its project and scope assignments', async () => {
			const project = await createTeamProject();
			const id = await insertPolicy();
			const other = await insertPolicy();
			await assignPolicyToProject(id, project.id);
			await assignPolicyToScope(id, 'newProjects');
			await assignPolicyToScope(other, 'personalProjects');

			await repository.deletePolicies([id], {});

			expect(await repository.findPolicy(id, {})).toBeNull();
			expect(await projectsOf(id)).toEqual([]);
			expect(await scopesOf(id)).toEqual([]);
			expect(await scopesOf(other)).toEqual(['personalProjects']);
		});

		it('deletes several policies, and nothing for an empty list', async () => {
			const [first, second, kept] = [
				await insertPolicy(),
				await insertPolicy(),
				await insertPolicy(),
			];

			await repository.deletePolicies([], {});
			await repository.deletePolicies([first, second], {});

			expect(await repository.findPolicy(first, {})).toBeNull();
			expect(await repository.findPolicy(second, {})).toBeNull();
			expect(await repository.findPolicy(kept, {})).not.toBeNull();
		});
	});

	describe('project assignments', () => {
		it('gives each project this policy only', async () => {
			const [first, second] = [await createTeamProject(), await createTeamProject()];
			const [old, next] = [await insertPolicy(), await insertPolicy()];
			await assignPolicyToProject(old, first.id);

			await repository.replacePoliciesOfProjects(next, [first.id, second.id], {});

			expect(await projectsOf(old)).toEqual([]);
			expect((await projectsOf(next)).sort()).toEqual([first.id, second.id].sort());
		});

		it('leaves the policies of other projects as they are', async () => {
			const [target, other] = [await createTeamProject(), await createTeamProject()];
			const [old, next] = [await insertPolicy(), await insertPolicy()];
			await assignPolicyToProject(old, other.id);

			await repository.replacePoliciesOfProjects(next, [target.id], {});

			expect(await projectsOf(old)).toEqual([other.id]);
		});

		it('replaces several policies of one project with one row', async () => {
			const project = await createTeamProject();
			const next = await insertPolicy();
			await assignPolicyToProject(await insertPolicy(), project.id);
			await assignPolicyToProject(await insertPolicy(), project.id);

			await repository.replacePoliciesOfProjects(next, [project.id], {});

			const rows = await repository.findProjectPolicies({});
			expect(rows.map(({ policyId }) => policyId)).toEqual([next]);
		});

		it('rejects a project that does not exist', async () => {
			const policyId = await insertPolicy();

			await expect(
				repository.replacePoliciesOfProjects(policyId, [randomUUID()], {}),
			).rejects.toThrow();
		});

		it('removes the policies of the given projects only', async () => {
			const [first, second] = [await createTeamProject(), await createTeamProject()];
			const policyId = await insertPolicy();
			await assignPolicyToProject(policyId, first.id);
			await assignPolicyToProject(policyId, second.id);

			await repository.deletePoliciesOfProjects([first.id, 'project-with-no-policy'], {});

			expect(await projectsOf(policyId)).toEqual([second.id]);
		});

		it('does nothing for an empty list of projects', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();
			await assignPolicyToProject(policyId, project.id);

			await repository.deletePoliciesOfProjects([], {});
			await repository.replacePoliciesOfProjects(policyId, [], {});

			expect(await projectsOf(policyId)).toEqual([project.id]);
		});

		it('runs the project locks without an error, for an existing and a missing project', async () => {
			const project = await createTeamProject();

			await expect(
				Container.get(TransactionRunner).run({}, async (ctx) => {
					await repository.lockProject(project.id, ctx);
					await repository.lockProject(randomUUID(), ctx);
					await repository.lockProjectsForAssignment([project.id, randomUUID()], ctx);
					await repository.lockProjectsForAssignment([], ctx);
				}),
			).resolves.toBeUndefined();
		});
	});

	describe('scope assignments', () => {
		it('finds no policy for a scope with none', async () => {
			expect(await repository.findScopePolicyId('newProjects', {})).toBeNull();
		});

		it('finds the policy of the scope and not the policy of the other scope', async () => {
			const [newProjects, personal] = [await insertPolicy(), await insertPolicy()];
			await assignPolicyToScope(newProjects, 'newProjects');
			await assignPolicyToScope(personal, 'personalProjects');

			expect(await repository.findScopePolicyId('newProjects', {})).toBe(newProjects);
			expect(await repository.findScopePolicyId('personalProjects', {})).toBe(personal);
		});

		it('finds the policy with the lowest maximum when the scope has several', async () => {
			const none = await insertPolicy({ maxExecutions: null });
			const high = await insertPolicy({ maxExecutions: 500 });
			const low = await insertPolicy({ maxExecutions: 5 });
			for (const policyId of [none, high, low]) await assignPolicyToScope(policyId, 'newProjects');

			expect(await repository.findScopePolicyId('newProjects', {})).toBe(low);
		});

		it('finds a policy with a maximum before a policy with no maximum', async () => {
			const none = await insertPolicy({ maxExecutions: null });
			const limited = await insertPolicy({ maxExecutions: 500 });
			await assignPolicyToScope(none, 'newProjects');
			await assignPolicyToScope(limited, 'newProjects');

			expect(await repository.findScopePolicyId('newProjects', {})).toBe(limited);
		});

		it('gives the scope this policy only', async () => {
			const [old, next] = [await insertPolicy(), await insertPolicy()];
			await assignPolicyToScope(old, 'newProjects');

			await repository.replaceScopePolicy(next, 'newProjects', {});

			expect(await scopesOf(old)).toEqual([]);
			expect(await scopesOf(next)).toEqual(['newProjects']);
		});

		it('leaves the other scope as it is when it replaces a scope policy', async () => {
			const [personal, next] = [await insertPolicy(), await insertPolicy()];
			await assignPolicyToScope(personal, 'personalProjects');

			await repository.replaceScopePolicy(next, 'newProjects', {});

			expect(await scopesOf(personal)).toEqual(['personalProjects']);
		});

		it('removes the policy of one scope only', async () => {
			const [newProjects, personal] = [await insertPolicy(), await insertPolicy()];
			await assignPolicyToScope(newProjects, 'newProjects');
			await assignPolicyToScope(personal, 'personalProjects');

			await repository.deleteScopePolicy('newProjects', {});

			expect(await repository.findScopePolicyId('newProjects', {})).toBeNull();
			expect(await repository.findScopePolicyId('personalProjects', {})).toBe(personal);
		});
	});
});
