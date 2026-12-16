import { setupN8nV2Harness, testData } from './helpers';

describe('N8nV2 project operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should send the user and the role as one item of the relations list and return success for an empty response',
			{
				resource: 'project',
				operation: 'addUsersToProject',
				projectId: 'project1',
				userId: 'user1',
				role: 'project:editor',
			},
			[
				{
					method: 'post',
					path: '/projects/project1/users',
					requestBody: { relations: [{ userId: 'user1', role: 'project:editor' }] },
					statusCode: 201,
					responseBody: '',
				},
			],
			[{ success: true }],
		),
	);

	harness.setupTest(
		testData(
			'should send the chosen role to the project user and return success for an empty response',
			{
				resource: 'project',
				operation: 'changeUserRoleInProject',
				projectId: 'project1',
				userId: 'user1',
				role: 'project:editor',
			},
			[
				{
					method: 'patch',
					path: '/projects/project1/users/user1',
					requestBody: { role: 'project:editor' },
					statusCode: 204,
					responseBody: '',
				},
			],
			[{ success: true }],
		),
	);
});
