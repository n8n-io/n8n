import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { ExecutionLimitAssignmentRepository } from '../execution-limit-assignment.repository';
import { ExecutionLimitPolicy } from '../execution-limit-policy.entity';
import { ExecutionLimitPolicyAssignment } from '../execution-limit-policy-assignment.entity';
import { ExecutionLimitPolicyScopeAssignment } from '../execution-limit-policy-scope-assignment.entity';
import { assignPolicyToProject, assignPolicyToScope, insertPolicy } from './policy-rows';

describe('ExecutionLimitAssignmentRepository', () => {
	let repository: ExecutionLimitAssignmentRepository;
	let dataSource: DataSource;

	const projectsOf = async (policyId: string) =>
		(await dataSource.getRepository(ExecutionLimitPolicyAssignment).findBy({ policyId })).map(
			({ projectId }) => projectId,
		);
	const policyIdsOf = async (projectId: string) =>
		(await repository.findAssignmentsOfProjects([projectId], {})).map(({ policyId }) => policyId);
	const scopesOf = async (policyId: string) =>
		(await dataSource.getRepository(ExecutionLimitPolicyScopeAssignment).findBy({ policyId })).map(
			({ scope }) => scope,
		);
	const rowExists = async (id: string) =>
		await dataSource.getRepository(ExecutionLimitPolicy).existsBy({ id });

	beforeAll(async () => {
		await testModules.loadModules(['execution-limits'], {
			'execution-limits': async () => await import('../execution-limits.module.js'),
		});
		await testDb.init();
		repository = Container.get(ExecutionLimitAssignmentRepository);
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await dataSource.getRepository(ExecutionLimitPolicy).delete({});
		await testDb.truncate(['Project']);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	describe('findAllAssignments and findAssignmentsOfProjects', () => {
		it('returns an empty list when no policy is assigned', async () => {
			expect(await repository.findAllAssignments({})).toEqual([]);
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

			const rows = await repository.findAllAssignments({});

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

			const [row] = await repository.findAllAssignments({});

			expect(typeof row.maxExecutions).toBe('number');
		});

		it('returns null for a policy with no maximum, and null for the name of project-specific limits', async () => {
			const project = await createTeamProject();
			await assignPolicyToProject(
				await insertPolicy({ name: null, maxExecutions: null }),
				project.id,
			);

			const [row] = await repository.findAllAssignments({});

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

			const rows = await repository.findAllAssignments({});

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

			const rows = await repository.findAssignmentsOfProjects([first.id, third.id, 'unknown'], {});

			expect(rows.map(({ projectId }) => projectId).sort()).toEqual([first.id, third.id].sort());
		});

		it('returns an empty list for an empty list of project ids', async () => {
			const project = await createTeamProject();
			await assignPolicyToProject(await insertPolicy(), project.id);

			expect(await repository.findAssignmentsOfProjects([], {})).toEqual([]);
		});

		it('returns the same rows inside a transaction', async () => {
			const project = await createTeamProject();
			await assignPolicyToProject(await insertPolicy(), project.id);

			const rows = await Container.get(TransactionRunner).run(
				{},
				async (ctx) => await repository.findAllAssignments(ctx),
			);

			expect(rows).toHaveLength(1);
		});

		it('leaves out a policy with no assignment and a policy with a scope assignment only', async () => {
			await insertPolicy();
			await assignPolicyToScope(await insertPolicy(), 'newProjects');

			expect(await repository.findAllAssignments({})).toEqual([]);
		});
	});

	describe('findPageOfProjectsWithPolicy', () => {
		it('returns one page of distinct project IDs sorted by ID, and the count of all projects with a policy', async () => {
			const projects = await Promise.all([1, 2, 3].map(async () => await createTeamProject()));
			await createTeamProject();
			const [named, unlimited] = [
				await insertPolicy(),
				await insertPolicy({ maxExecutions: null }),
			];
			await assignPolicyToProject(named, projects[0].id);
			await assignPolicyToProject(unlimited, projects[1].id);
			await assignPolicyToProject(await insertPolicy({ name: null }), projects[2].id);
			// A second row for one project must not give a second item.
			await assignPolicyToProject(unlimited, projects[0].id);
			const sortedIds = projects.map(({ id }) => id).sort();

			const first = await repository.findPageOfProjectsWithPolicy({ offset: 0, limit: 2 }, {});
			const second = await repository.findPageOfProjectsWithPolicy({ offset: 2, limit: 2 }, {});

			expect(first).toEqual({ items: sortedIds.slice(0, 2), count: 3 });
			expect(second).toEqual({ items: sortedIds.slice(2), count: 3 });
		});

		it('returns an empty page and a count of 0 when no project has a policy', async () => {
			await createTeamProject();

			expect(await repository.findPageOfProjectsWithPolicy({ offset: 0, limit: 10 }, {})).toEqual({
				items: [],
				count: 0,
			});
		});
	});

	describe('shared policy assignments', () => {
		it('gives each project this policy only', async () => {
			const [first, second] = [await createTeamProject(), await createTeamProject()];
			const [old, next] = [await insertPolicy(), await insertPolicy()];
			await assignPolicyToProject(old, first.id);

			await repository.assignSharedPolicyToProjects(next, [first.id, second.id], {});

			expect(await projectsOf(old)).toEqual([]);
			expect((await projectsOf(next)).sort()).toEqual([first.id, second.id].sort());
		});

		it('leaves the policies of other projects as they are', async () => {
			const [target, other] = [await createTeamProject(), await createTeamProject()];
			const [old, next] = [await insertPolicy(), await insertPolicy()];
			await assignPolicyToProject(old, other.id);

			await repository.assignSharedPolicyToProjects(next, [target.id], {});

			expect(await projectsOf(old)).toEqual([other.id]);
		});

		it('replaces several policies of one project with one row', async () => {
			const project = await createTeamProject();
			const next = await insertPolicy();
			await assignPolicyToProject(await insertPolicy(), project.id);
			await assignPolicyToProject(await insertPolicy(), project.id);

			await repository.assignSharedPolicyToProjects(next, [project.id], {});

			expect(await policyIdsOf(project.id)).toEqual([next]);
		});

		it('deletes the project-specific limits that it replaces', async () => {
			const project = await createTeamProject();
			const own = await insertPolicy({ name: null });
			await assignPolicyToProject(own, project.id);
			const shared = await insertPolicy();

			await repository.assignSharedPolicyToProjects(shared, [project.id], {});

			expect(await rowExists(own)).toBe(false);
			expect(await policyIdsOf(project.id)).toEqual([shared]);
		});

		it('rejects a project that does not exist', async () => {
			const policyId = await insertPolicy();

			await expect(
				repository.assignSharedPolicyToProjects(policyId, [randomUUID()], {}),
			).rejects.toThrow();
		});

		it('removes this policy from the given projects only', async () => {
			const [first, second, third] = [
				await createTeamProject(),
				await createTeamProject(),
				await createTeamProject(),
			];
			const [policyId, other] = [await insertPolicy(), await insertPolicy()];
			await assignPolicyToProject(policyId, first.id);
			await assignPolicyToProject(policyId, second.id);
			await assignPolicyToProject(other, third.id);

			await repository.unassignSharedPolicyFromProjects(policyId, [first.id, third.id], {});

			expect(await projectsOf(policyId)).toEqual([second.id]);
			expect(await projectsOf(other)).toEqual([third.id]);
		});

		it('does nothing for an empty list of projects', async () => {
			const project = await createTeamProject();
			const policyId = await insertPolicy();
			await assignPolicyToProject(policyId, project.id);

			await repository.unassignSharedPolicyFromProjects(policyId, [], {});
			await repository.assignSharedPolicyToProjects(policyId, [], {});

			expect(await projectsOf(policyId)).toEqual([project.id]);
		});
	});

	describe('project-specific limits', () => {
		const limits = { periodUnit: 'week' as const, maxExecutions: 20 };

		it('writes a policy with no name and its assignment, and finds the limits', async () => {
			const project = await createTeamProject();

			await repository.setProjectSpecificLimits(project.id, limits, {});

			const [row] = await repository.findAssignmentsOfProjects([project.id], {});
			expect(row).toMatchObject({ projectId: project.id, name: null, ...limits });
			expect(await repository.findProjectSpecificLimits(project.id, {})).toEqual(limits);
		});

		it('changes the same policy on a second write and replaces a shared policy', async () => {
			const project = await createTeamProject();
			await repository.setProjectSpecificLimits(project.id, limits, {});
			const [own] = await policyIdsOf(project.id);
			const shared = await insertPolicy();
			await assignPolicyToProject(shared, project.id);

			await repository.setProjectSpecificLimits(
				project.id,
				{ periodUnit: 'day', maxExecutions: null },
				{},
			);

			expect(await policyIdsOf(project.id)).toEqual([own]);
			expect(await rowExists(shared)).toBe(true);
			expect(await repository.findProjectSpecificLimits(project.id, {})).toEqual({
				periodUnit: 'day',
				maxExecutions: null,
			});
		});

		it('keeps one policy with no name when a project has several', async () => {
			const project = await createTeamProject();
			const [first, second] = [
				await insertPolicy({ name: null }),
				await insertPolicy({ name: null }),
			];
			await assignPolicyToProject(first, project.id);
			await assignPolicyToProject(second, project.id);

			await repository.setProjectSpecificLimits(project.id, limits, {});

			const [kept] = await policyIdsOf(project.id);
			expect([first, second]).toContain(kept);
			expect([await rowExists(first), await rowExists(second)].filter(Boolean)).toHaveLength(1);
		});

		it('removes the project-specific limits and leaves a shared policy as it is', async () => {
			const [withOwn, withShared] = [await createTeamProject(), await createTeamProject()];
			await repository.setProjectSpecificLimits(withOwn.id, limits, {});
			const [own] = await policyIdsOf(withOwn.id);
			const shared = await insertPolicy();
			await assignPolicyToProject(shared, withShared.id);

			await repository.removeProjectSpecificLimits([withOwn.id, withShared.id], {});

			expect(await rowExists(own)).toBe(false);
			expect(await repository.findProjectSpecificLimits(withOwn.id, {})).toBeNull();
			expect(await policyIdsOf(withShared.id)).toEqual([shared]);
		});

		it('setProjectSpecificLimits returns the id of the project-specific policy', async () => {
			const project = await createTeamProject();

			const id = await repository.setProjectSpecificLimits(project.id, limits, {});
			const again = await repository.setProjectSpecificLimits(project.id, limits, {});

			expect(await policyIdsOf(project.id)).toEqual([id]);
			expect(again).toBe(id);
		});

		it('removeAllAssignmentsOfProject removes the project-specific policy and every named assignment', async () => {
			const project = await createTeamProject();
			await repository.setProjectSpecificLimits(project.id, limits, {});
			const [own] = await policyIdsOf(project.id);
			const [named, otherNamed] = [await insertPolicy(), await insertPolicy()];
			await assignPolicyToProject(named, project.id);
			await assignPolicyToProject(otherNamed, project.id);

			await repository.removeAllAssignmentsOfProject(project.id, {});

			expect(await rowExists(own)).toBe(false);
			expect(await policyIdsOf(project.id)).toEqual([]);
			expect(await rowExists(named)).toBe(true);
			expect(await rowExists(otherNamed)).toBe(true);
		});

		it('removeAllAssignmentsOfProject leaves other projects as they are', async () => {
			const [target, other] = [await createTeamProject(), await createTeamProject()];
			await repository.setProjectSpecificLimits(other.id, limits, {});
			const [otherOwn] = await policyIdsOf(other.id);
			const shared = await insertPolicy();
			await assignPolicyToProject(shared, target.id);
			await assignPolicyToProject(shared, other.id);

			await repository.removeAllAssignmentsOfProject(target.id, {});

			expect(await projectsOf(shared)).toEqual([other.id]);
			expect(await policyIdsOf(other.id)).toEqual(expect.arrayContaining([otherOwn, shared]));
			expect(await rowExists(otherOwn)).toBe(true);
		});

		it('removeAllAssignmentsOfProject does nothing for a project with no assignment', async () => {
			const project = await createTeamProject();

			await expect(
				repository.removeAllAssignmentsOfProject(project.id, {}),
			).resolves.toBeUndefined();
		});
	});

	describe('scope assignments', () => {
		it('gives the scope this policy only', async () => {
			const [old, next] = [await insertPolicy(), await insertPolicy()];
			await assignPolicyToScope(old, 'newProjects');

			await repository.replaceScopeAssignment(next, 'newProjects', {});

			expect(await scopesOf(old)).toEqual([]);
			expect(await scopesOf(next)).toEqual(['newProjects']);
		});

		it('leaves the other scope as it is when it replaces a scope policy', async () => {
			const [personal, next] = [await insertPolicy(), await insertPolicy()];
			await assignPolicyToScope(personal, 'personalProjects');

			await repository.replaceScopeAssignment(next, 'newProjects', {});

			expect(await scopesOf(personal)).toEqual(['personalProjects']);
		});

		it('removes the policy of one scope only', async () => {
			const [newProjects, personal] = [await insertPolicy(), await insertPolicy()];
			await assignPolicyToScope(newProjects, 'newProjects');
			await assignPolicyToScope(personal, 'personalProjects');

			await repository.deleteScopeAssignment('newProjects', {});

			expect(await scopesOf(newProjects)).toEqual([]);
			expect(await scopesOf(personal)).toEqual(['personalProjects']);
		});

		it('finds no policy for a scope with no policy, also when another scope has one', async () => {
			await assignPolicyToScope(await insertPolicy(), 'personalProjects');

			expect(await repository.findScopePolicyId('newProjects', {})).toBeNull();
		});

		it('finds the policy of the given scope only', async () => {
			const [newProjects, personal] = [await insertPolicy(), await insertPolicy()];
			await assignPolicyToScope(newProjects, 'newProjects');
			await assignPolicyToScope(personal, 'personalProjects');

			expect(await repository.findScopePolicyId('newProjects', {})).toBe(newProjects);
		});

		it('rejects a second policy on a scope that has one', async () => {
			const [first, second] = [await insertPolicy(), await insertPolicy()];
			await assignPolicyToScope(first, 'newProjects');

			await expect(assignPolicyToScope(second, 'newProjects')).rejects.toThrow();
			expect(await repository.findScopePolicyId('newProjects', {})).toBe(first);
		});

		it('finds the same policy inside a transaction', async () => {
			const policyId = await insertPolicy();
			await assignPolicyToScope(policyId, 'newProjects');

			const found = await Container.get(TransactionRunner).run(
				{},
				async (ctx) => await repository.findScopePolicyId('newProjects', ctx),
			);

			expect(found).toBe(policyId);
		});
	});

	describe('instance limits', () => {
		const instancePolicyIds = async () =>
			(
				await dataSource
					.getRepository(ExecutionLimitPolicyScopeAssignment)
					.findBy({ scope: 'instance' })
			).map(({ policyId }) => policyId);

		it('finds no instance limits when no policy has the instance scope, also when another scope has one', async () => {
			await assignPolicyToScope(await insertPolicy(), 'newProjects');

			expect(await repository.findInstanceLimits({})).toBeNull();
		});

		it('finds the period and the maximum of the instance policy, with a null maximum as no maximum', async () => {
			const policyId = await insertPolicy({ name: null, periodUnit: 'day', maxExecutions: null });
			await assignPolicyToScope(policyId, 'instance');

			expect(await repository.findInstanceLimits({})).toEqual({
				periodUnit: 'day',
				maxExecutions: null,
			});
		});

		it('creates a policy with no name on the instance scope and returns null when there is no instance policy', async () => {
			const previous = await repository.setInstanceLimits(
				{ periodUnit: 'week', maxExecutions: 50 },
				{},
			);

			const [policyId] = await instancePolicyIds();
			expect(previous).toBeNull();
			expect(
				await dataSource.getRepository(ExecutionLimitPolicy).findOneBy({ id: policyId }),
			).toMatchObject({
				name: null,
				periodUnit: 'week',
				maxExecutions: 50,
			});
		});

		it('changes the same instance policy on a second write and returns its old limits', async () => {
			await repository.setInstanceLimits({ periodUnit: 'week', maxExecutions: 50 }, {});
			const [policyId] = await instancePolicyIds();

			const previous = await repository.setInstanceLimits(
				{ periodUnit: 'month', maxExecutions: null },
				{},
			);

			expect(previous).toEqual({ periodUnit: 'week', maxExecutions: 50 });
			expect(await instancePolicyIds()).toEqual([policyId]);
			expect(await repository.findInstanceLimits({})).toEqual({
				periodUnit: 'month',
				maxExecutions: null,
			});
		});

		it('leaves the policies of other scopes and projects as they are when it creates and when it changes the instance limits', async () => {
			const project = await createTeamProject();
			await repository.setProjectSpecificLimits(
				project.id,
				{ periodUnit: 'day', maxExecutions: 5 },
				{},
			);
			const scopePolicy = await insertPolicy();
			await assignPolicyToScope(scopePolicy, 'newProjects');

			await repository.setInstanceLimits({ periodUnit: 'week', maxExecutions: 50 }, {});
			await repository.setInstanceLimits({ periodUnit: 'month', maxExecutions: 60 }, {});

			expect(await repository.findProjectSpecificLimits(project.id, {})).toEqual({
				periodUnit: 'day',
				maxExecutions: 5,
			});
			expect(await repository.findScopePolicyId('newProjects', {})).toBe(scopePolicy);
		});
	});

	describe('policies with no name that are not the limits of one project', () => {
		it('leaves out a policy with no name that has a scope row, and keeps it when the project gets its own limits', async () => {
			const project = await createTeamProject();
			const instancePolicy = await insertPolicy({ name: null });
			await assignPolicyToScope(instancePolicy, 'instance');
			await assignPolicyToProject(instancePolicy, project.id);

			expect(await repository.findAllAssignments({})).toEqual([]);
			expect(await repository.findProjectSpecificLimits(project.id, {})).toBeNull();

			await repository.setProjectSpecificLimits(
				project.id,
				{ periodUnit: 'day', maxExecutions: 5 },
				{},
			);

			expect(await rowExists(instancePolicy)).toBe(true);
			expect(await scopesOf(instancePolicy)).toEqual(['instance']);
		});

		it('leaves out a policy with no name that two projects have, and keeps it when one project loses its own limits', async () => {
			const [first, second] = [await createTeamProject(), await createTeamProject()];
			const policyId = await insertPolicy({ name: null });
			await assignPolicyToProject(policyId, first.id);
			await assignPolicyToProject(policyId, second.id);

			expect(await repository.findAssignmentsOfProjects([first.id, second.id], {})).toEqual([]);

			await repository.removeProjectSpecificLimits([first.id], {});

			expect(await rowExists(policyId)).toBe(true);
		});
	});

	describe('findProjectsOfPolicy', () => {
		it('returns only the projects of that policy, as id and name', async () => {
			const [policy, other] = [await insertPolicy(), await insertPolicy()];
			const mine = await createTeamProject('Mine');
			const theirs = await createTeamProject('Theirs');
			await createTeamProject('Unassigned');
			await assignPolicyToProject(policy, mine.id);
			await assignPolicyToProject(other, theirs.id);

			const page = await repository.findProjectsOfPolicy(policy, { offset: 0, limit: 10 }, {});

			expect(page).toEqual({ items: [{ id: mine.id, name: 'Mine' }], count: 1 });
		});

		it('returns an empty page for a policy with no projects', async () => {
			const policy = await insertPolicy();

			const page = await repository.findProjectsOfPolicy(policy, { offset: 0, limit: 10 }, {});

			expect(page).toEqual({ items: [], count: 0 });
		});

		it('sorts by name, then by id', async () => {
			const policy = await insertPolicy();
			const charlie = await createTeamProject('Charlie');
			const twins = [await createTeamProject('Alpha'), await createTeamProject('Alpha')];
			const bravo = await createTeamProject('Bravo');
			for (const project of [charlie, ...twins, bravo]) {
				await assignPolicyToProject(policy, project.id);
			}

			const { items } = await repository.findProjectsOfPolicy(policy, { offset: 0, limit: 10 }, {});

			const [firstTwin, secondTwin] = twins.map(({ id }) => id).sort();
			expect(items.map(({ id }) => id)).toEqual([firstTwin, secondTwin, bravo.id, charlie.id]);
		});

		it('returns a page with offset and limit, and the total as count', async () => {
			const policy = await insertPolicy();
			for (const name of ['Alpha', 'Bravo', 'Charlie']) {
				await assignPolicyToProject(policy, (await createTeamProject(name)).id);
			}

			const page = await repository.findProjectsOfPolicy(policy, { offset: 1, limit: 1 }, {});

			expect(page.items.map(({ name }) => name)).toEqual(['Bravo']);
			expect(page.count).toBe(3);
		});
	});
});
