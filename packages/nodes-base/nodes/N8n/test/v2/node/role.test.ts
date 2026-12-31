import { setupN8nV2Harness, testData } from './helpers';

describe('N8nV2 role operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should return the global roles and the project roles in one item, as the API groups them',
			{ resource: 'role', operation: 'getAllRoles', options: { withUsageCount: true } },
			[
				{
					method: 'get',
					path: '/roles?withUsageCount=true',
					statusCode: 200,
					responseBody: {
						global: [
							{ slug: 'global:admin', roleType: 'global', usedByUsers: 1 },
							{ slug: 'global:member', roleType: 'global', usedByUsers: 4 },
						],
						project: [{ slug: 'project:viewer', roleType: 'project', usedByUsers: 2 }],
					},
				},
			],
			[
				{
					global: [
						{ slug: 'global:admin', roleType: 'global', usedByUsers: 1 },
						{ slug: 'global:member', roleType: 'global', usedByUsers: 4 },
					],
					project: [{ slug: 'project:viewer', roleType: 'project', usedByUsers: 2 }],
				},
			],
		),
	);

	harness.setupTest(
		testData(
			'should create a role with no scopes',
			{
				resource: 'role',
				operation: 'createRole',
				displayName: 'Basic access',
				roleType: 'global',
				scopes: [],
			},
			[
				{
					method: 'post',
					path: '/roles',
					requestBody: { displayName: 'Basic access', roleType: 'global', scopes: [] },
					statusCode: 201,
					responseBody: { slug: 'global:basic-access-1a2b3c' },
				},
			],
			[{ slug: 'global:basic-access-1a2b3c' }],
		),
	);

	harness.setupTest(
		testData(
			'should send the chosen scopes as a list and an empty description that removes the current one',
			{
				resource: 'role',
				operation: 'updateRole',
				roleSlug: 'project:reviewer-1a2b3c',
				displayName: 'Reviewer',
				description: '',
				scopes: ['workflow:read', 'execution:read'],
			},
			[
				{
					method: 'put',
					path: '/roles/project%3Areviewer-1a2b3c',
					requestBody: {
						displayName: 'Reviewer',
						description: '',
						scopes: ['workflow:read', 'execution:read'],
					},
					statusCode: 200,
					responseBody: { slug: 'project:reviewer-1a2b3c' },
				},
			],
			[{ slug: 'project:reviewer-1a2b3c' }],
		),
	);
});
