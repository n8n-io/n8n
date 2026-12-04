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
			{ id, name: 'Free tier', periodUnit: 'day', maxExecutions: 25 },
			{},
		);

		const expected = { id, name: 'Free tier', periodUnit: 'day', maxExecutions: 25 };
		expect(await repository.findSharedPolicy(id, {})).toEqual(expected);
		expect(await repository.isPolicyNameUsed('Free tier', {})).toBe(true);
	});

	it('returns null for a policy that does not exist', async () => {
		expect(await repository.findSharedPolicy(randomUUID(), {})).toBeNull();
		expect(await repository.isPolicyNameUsed('Unknown', {})).toBe(false);
	});

	it('updates the name, the period and the maximum of a shared policy', async () => {
		const id = await insertPolicy({ name: 'Old', maxExecutions: 10 });
		const next = { name: 'New', periodUnit: 'week' as const, maxExecutions: null };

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
			{ name: 'Named', periodUnit: 'day', maxExecutions: 1 },
			{},
		);
		await repository.deleteSharedPolicies([id], {});

		expect(await repository.findSharedPolicy(id, {})).toBeNull();
		expect(await dataSource.getRepository(ExecutionLimitPolicy).findOneBy({ id })).toMatchObject({
			name: null,
			maxExecutions: 10,
		});
	});
});
