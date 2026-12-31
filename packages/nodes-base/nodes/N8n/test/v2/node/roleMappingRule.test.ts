import { setupN8nV2Harness, testData } from './helpers';

describe('N8nV2 role mapping rule operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should send the claim expression of a project rule as text, with the chosen projects',
			{
				resource: 'roleMappingRule',
				operation: 'createRoleMappingRule',
				type: 'project',
				expression: "{{ $claims.groups.includes('editors') }}",
				role: 'project:editor',
				projectIds: ['project1', 'project2'],
			},
			[
				{
					method: 'post',
					path: '/role-mapping-rules',
					requestBody: {
						type: 'project',
						expression: "{{ $claims.groups.includes('editors') }}",
						role: 'project:editor',
						projectIds: ['project1', 'project2'],
					},
					statusCode: 201,
					responseBody: { id: 'rule1' },
				},
			],
			[{ id: 'rule1' }],
		),
	);

	harness.setupTest(
		testData(
			'should not send projects for an instance rule',
			{
				resource: 'roleMappingRule',
				operation: 'createRoleMappingRule',
				type: 'instance',
				expression: "{{ $claims.groups.includes('admins') }}",
				role: 'global:admin',
				projectIds: ['project1'],
			},
			[
				{
					method: 'post',
					path: '/role-mapping-rules',
					requestBody: {
						type: 'instance',
						expression: "{{ $claims.groups.includes('admins') }}",
						role: 'global:admin',
					},
					statusCode: 201,
					responseBody: { id: 'rule2' },
				},
			],
			[{ id: 'rule2' }],
		),
	);
});
