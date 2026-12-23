import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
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
	const rowExists = async (id: string) =>
		await dataSource.getRepository(ExecutionLimitPolicy).existsBy({ id });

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

	it('inserts a shared policy, finds it by id and sees its name as used', async () => {
		const id = randomUUID();

		await repository.insertSharedPolicy(
			{
				id,
				name: 'Free tier',
				description: 'For small teams',
				periodUnit: 'day',
				maxExecutions: 25,
			},
			{},
		);

		const expected = {
			id,
			name: 'Free tier',
			description: 'For small teams',
			periodUnit: 'day',
			maxExecutions: 25,
		};
		expect(await repository.findSharedPolicy(id, {})).toEqual(expected);
		expect(await repository.isPolicyNameUsed('Free tier', {})).toBe(true);
	});

	it('stores and reads a null description', async () => {
		const id = randomUUID();

		await repository.insertSharedPolicy(
			{ id, name: 'No text', description: null, periodUnit: 'day', maxExecutions: 25 },
			{},
		);

		expect((await repository.findSharedPolicy(id, {}))?.description).toBeNull();
	});

	it('returns null for a policy that does not exist', async () => {
		expect(await repository.findSharedPolicy(randomUUID(), {})).toBeNull();
		expect(await repository.isPolicyNameUsed('Unknown', {})).toBe(false);
	});

	it('updates the name, the description, the period and the maximum of a shared policy', async () => {
		const id = await insertPolicy({ name: 'Old', description: 'Old text', maxExecutions: 10 });
		const next = {
			name: 'New',
			description: null,
			periodUnit: 'week' as const,
			maxExecutions: null,
		};

		await repository.updateSharedPolicy(id, next, {});

		expect(await repository.findSharedPolicy(id, {})).toEqual({ id, ...next });
	});

	it('deletes a shared policy with its project and scope assignments', async () => {
		const project = await createTeamProject();
		const id = await insertPolicy();
		const other = await insertPolicy();
		await assignPolicyToProject(id, project.id);
		await assignPolicyToScope(id, 'newProjects');
		await assignPolicyToScope(other, 'personalProjects');

		await repository.deleteSharedPolicies([id], {});

		expect(await rowExists(id)).toBe(false);
		expect(await projectsOf(id)).toEqual([]);
		expect(await scopesOf(id)).toEqual([]);
		expect(await scopesOf(other)).toEqual(['personalProjects']);
	});

	it('deletes several shared policies, and nothing for an empty list', async () => {
		const [first, second, kept] = [
			await insertPolicy(),
			await insertPolicy(),
			await insertPolicy(),
		];

		await repository.deleteSharedPolicies([], {});
		await repository.deleteSharedPolicies([first, second], {});

		expect(await rowExists(first)).toBe(false);
		expect(await rowExists(second)).toBe(false);
		expect(await rowExists(kept)).toBe(true);
	});

	it('does not find, change or delete a policy with no name', async () => {
		const id = await insertPolicy({ name: null, maxExecutions: 10 });

		await repository.updateSharedPolicy(
			id,
			{ name: 'Named', description: null, periodUnit: 'day', maxExecutions: 1 },
			{},
		);
		await repository.deleteSharedPolicies([id], {});

		expect(await repository.findSharedPolicy(id, {})).toBeNull();
		expect(await dataSource.getRepository(ExecutionLimitPolicy).findOneBy({ id })).toMatchObject({
			name: null,
			maxExecutions: 10,
		});
	});

	describe('countPolicyUses', () => {
		it('counts the projects and the scopes of the policy only', async () => {
			const id = await insertPolicy({ name: 'Used' });
			const other = await insertPolicy({ name: 'Other' });
			await assignPolicyToProject(id, (await createTeamProject()).id);
			await assignPolicyToProject(id, (await createTeamProject()).id);
			await assignPolicyToProject(other, (await createTeamProject()).id);
			await assignPolicyToScope(id, 'newProjects');

			expect(await repository.countPolicyUses(id, {})).toEqual({ projects: 2, scopes: 1 });
		});

		it('returns zero for a policy that nothing uses', async () => {
			const id = await insertPolicy({ name: 'Unused' });

			expect(await repository.countPolicyUses(id, {})).toEqual({ projects: 0, scopes: 0 });
		});
	});

	describe('findSharedPoliciesWithProjectCount', () => {
		it('skips policies with no name', async () => {
			await insertPolicy({ name: null });
			await insertPolicy({ name: 'Alpha' });

			const { items, count } = await repository.findSharedPoliciesWithProjectCount(
				{ offset: 0, limit: 10 },
				{},
			);

			expect(items.map(({ name }) => name)).toEqual(['Alpha']);
			expect(count).toBe(1);
		});

		it('returns a project count of 0 for a policy with no projects', async () => {
			await insertPolicy({ name: 'Alpha' });

			const { items } = await repository.findSharedPoliciesWithProjectCount(
				{ offset: 0, limit: 10 },
				{},
			);

			expect(items).toEqual([expect.objectContaining({ name: 'Alpha', projectCount: 0 })]);
		});

		it('counts the projects of each policy as a number', async () => {
			const [alpha, bravo] = [
				await insertPolicy({ name: 'Alpha', description: 'First policy' }),
				await insertPolicy({ name: 'Bravo' }),
			];
			const [one, two, three] = [
				await createTeamProject(),
				await createTeamProject(),
				await createTeamProject(),
			];
			await assignPolicyToProject(alpha, one.id);
			await assignPolicyToProject(alpha, two.id);
			await assignPolicyToProject(bravo, three.id);

			const { items } = await repository.findSharedPoliciesWithProjectCount(
				{ offset: 0, limit: 10 },
				{},
			);

			expect(items).toEqual([
				{
					id: alpha,
					name: 'Alpha',
					description: 'First policy',
					periodUnit: 'month',
					maxExecutions: 100,
					projectCount: 2,
					scopes: [],
				},
				{
					id: bravo,
					name: 'Bravo',
					description: null,
					periodUnit: 'month',
					maxExecutions: 100,
					projectCount: 1,
					scopes: [],
				},
			]);
		});

		it('returns the scopes of each policy, sorted, without the instance scope', async () => {
			const [alpha, bravo, charlie] = [
				await insertPolicy({ name: 'Alpha' }),
				await insertPolicy({ name: 'Bravo' }),
				await insertPolicy({ name: 'Charlie' }),
			];
			await assignPolicyToScope(alpha, 'personalProjects');
			await assignPolicyToScope(alpha, 'newProjects');
			await assignPolicyToScope(bravo, 'instance');

			const { items } = await repository.findSharedPoliciesWithProjectCount(
				{ offset: 0, limit: 10 },
				{},
			);

			expect(items.map(({ id, scopes }) => [id, scopes])).toEqual([
				[alpha, ['newProjects', 'personalProjects']],
				[bravo, []],
				[charlie, []],
			]);
		});

		it('sorts by name', async () => {
			await insertPolicy({ name: 'Charlie' });
			await insertPolicy({ name: 'Alpha' });
			await insertPolicy({ name: 'Bravo' });

			const { items } = await repository.findSharedPoliciesWithProjectCount(
				{ offset: 0, limit: 10 },
				{},
			);

			expect(items.map(({ name }) => name)).toEqual(['Alpha', 'Bravo', 'Charlie']);
		});

		it('returns a page with offset and limit, and the total of named policies as count', async () => {
			await insertPolicy({ name: 'Alpha' });
			await insertPolicy({ name: 'Bravo' });
			await insertPolicy({ name: 'Charlie' });
			await insertPolicy({ name: null });

			const page = await repository.findSharedPoliciesWithProjectCount({ offset: 1, limit: 1 }, {});

			expect(page.items.map(({ name }) => name)).toEqual(['Bravo']);
			expect(page.count).toBe(3);
		});

		it('returns no items past the last page', async () => {
			await insertPolicy({ name: 'Alpha' });

			const page = await repository.findSharedPoliciesWithProjectCount(
				{ offset: 5, limit: 10 },
				{},
			);

			expect(page).toEqual({ items: [], count: 1 });
		});
	});

	describe('findSharedPolicyWithProjectCount', () => {
		it('finds a policy with its project count', async () => {
			const id = await insertPolicy({
				name: 'Alpha',
				description: 'First policy',
				periodUnit: 'day',
				maxExecutions: null,
			});
			const project = await createTeamProject();
			await assignPolicyToProject(id, project.id);

			expect(await repository.findSharedPolicyWithProjectCount(id, {})).toEqual({
				id,
				name: 'Alpha',
				description: 'First policy',
				periodUnit: 'day',
				maxExecutions: null,
				projectCount: 1,
				scopes: [],
			});
		});

		it('finds a policy with its scope', async () => {
			const id = await insertPolicy({ name: 'Alpha' });
			const other = await insertPolicy({ name: 'Bravo' });
			await assignPolicyToScope(id, 'personalProjects');
			await assignPolicyToScope(other, 'newProjects');

			const policy = await repository.findSharedPolicyWithProjectCount(id, {});

			expect(policy?.scopes).toEqual(['personalProjects']);
		});

		it('returns null for an unknown id', async () => {
			expect(await repository.findSharedPolicyWithProjectCount(randomUUID(), {})).toBeNull();
		});

		it('returns null for a policy with no name', async () => {
			const id = await insertPolicy({ name: null });

			expect(await repository.findSharedPolicyWithProjectCount(id, {})).toBeNull();
		});
	});
});
