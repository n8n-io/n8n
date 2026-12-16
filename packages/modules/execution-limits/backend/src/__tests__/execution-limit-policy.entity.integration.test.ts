import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';

import { ExecutionLimitPolicy } from '../execution-limit-policy.entity';
import { ExecutionLimitPolicyAssignment } from '../execution-limit-policy-assignment.entity';
import { ExecutionLimitPolicyScopeAssignment } from '../execution-limit-policy-scope-assignment.entity';
import { assignPolicyToProject, insertPolicy } from './policy-rows';

describe('ExecutionLimitPolicy entities', () => {
	let policies: Repository<ExecutionLimitPolicy>;
	let assignments: Repository<ExecutionLimitPolicyAssignment>;
	let scopeAssignments: Repository<ExecutionLimitPolicyScopeAssignment>;

	const countRows = async (policyId: string) => ({
		policies: await policies.countBy({ id: policyId }),
		projects: await assignments.countBy({ policyId }),
		scopes: await scopeAssignments.countBy({ policyId }),
	});

	beforeAll(async () => {
		await testModules.loadModules(['execution-limits'], {
			'execution-limits': async () => await import('../execution-limits.module.js'),
		});
		await testDb.init();
		const dataSource = Container.get(DataSource);
		policies = dataSource.getRepository(ExecutionLimitPolicy);
		assignments = dataSource.getRepository(ExecutionLimitPolicyAssignment);
		scopeAssignments = dataSource.getRepository(ExecutionLimitPolicyScopeAssignment);
	});

	beforeEach(async () => {
		await policies.delete({});
		await testDb.truncate(['Project']);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('reads a policy back with its name, period, maximum and dates', async () => {
		const id = await insertPolicy({ name: 'Free tier', periodUnit: 'week', maxExecutions: 250 });

		const policy = await policies.findOneByOrFail({ id });

		expect(policy).toMatchObject({
			id,
			name: 'Free tier',
			periodUnit: 'week',
			maxExecutions: 250,
		});
		expect(policy.createdAt).toBeInstanceOf(Date);
		expect(policy.updatedAt).toBeInstanceOf(Date);
	});

	it('reads a policy with no execution limit back', async () => {
		const id = await insertPolicy({ maxExecutions: null });

		expect(await policies.findOneByOrFail({ id })).toMatchObject({ maxExecutions: null });
	});

	it('reads a policy with no name back', async () => {
		const id = await insertPolicy({ name: null });

		expect(await policies.findOneByOrFail({ id })).toMatchObject({ name: null });
	});

	it.each(['instance', 'newProjects', 'personalProjects'] as const)(
		'reads a %s scope assignment back',
		async (scope) => {
			const policyId = await insertPolicy();
			await scopeAssignments.insert({ policyId, scope });

			const assignment = await scopeAssignments.findOneByOrFail({ policyId });

			expect(assignment).toMatchObject({ policyId, scope });
			expect(assignment.createdAt).toBeInstanceOf(Date);
		},
	);

	it('removes the assignments of a project when the project is deleted', async () => {
		const policyId = await insertPolicy();
		const project = await createTeamProject();
		await assignPolicyToProject(policyId, project.id);

		await testDb.truncate(['Project']);

		expect(await countRows(policyId)).toEqual({ policies: 1, projects: 0, scopes: 0 });
	});

	it('removes the rows of both assignment tables when the policy is deleted', async () => {
		const policyId = await insertPolicy();
		const project = await createTeamProject();
		await assignPolicyToProject(policyId, project.id);
		await scopeAssignments.insert({ policyId, scope: 'newProjects' });

		await policies.delete({ id: policyId });

		expect(await countRows(policyId)).toEqual({ policies: 0, projects: 0, scopes: 0 });
	});
});
