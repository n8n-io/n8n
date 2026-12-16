import { setupN8nV2Harness, testData } from './helpers';

const preferenceId = '0b5c6f6e-3c1a-4c3e-9f5e-2f1d0c8a7b6e';
const preference = { id: preferenceId, content: 'Reply in German', scope: 'user' };

describe('N8nV2 AI preference operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should send the user scope by default, with the user ID, when creating a preference',
			{
				resource: 'aiPreference',
				operation: 'createAiPreference',
				content: 'Reply in German',
				options: { userId: 'user1' },
			},
			[
				{
					method: 'post',
					path: '/ai-preferences',
					requestBody: { content: 'Reply in German', scope: 'user', userId: 'user1' },
					statusCode: 201,
					responseBody: preference,
				},
			],
			[preference],
		),
	);

	harness.setupTest(
		testData(
			'should send no user ID when creating a user preference for yourself',
			{ resource: 'aiPreference', operation: 'createAiPreference', content: 'Reply in German' },
			[
				{
					method: 'post',
					path: '/ai-preferences',
					requestBody: { content: 'Reply in German', scope: 'user' },
					statusCode: 201,
					responseBody: preference,
				},
			],
			[preference],
		),
	);

	harness.setupTest(
		testData(
			'should send no user or project ID for an instance preference',
			{
				resource: 'aiPreference',
				operation: 'createAiPreference',
				content: 'Reply in German',
				scope: 'instance',
				projectId: 'project1',
				options: { userId: 'user1' },
			},
			[
				{
					method: 'post',
					path: '/ai-preferences',
					requestBody: { content: 'Reply in German', scope: 'instance' },
					statusCode: 201,
					responseBody: { ...preference, scope: 'instance' },
				},
			],
			[{ ...preference, scope: 'instance' }],
		),
	);

	harness.setupTest(
		testData(
			'should send no user ID from the options of the user scope for a project preference',
			{
				resource: 'aiPreference',
				operation: 'createAiPreference',
				content: 'Reply in German',
				scope: 'project',
				projectId: 'project1',
				options: { userId: 'user1' },
			},
			[
				{
					method: 'post',
					path: '/ai-preferences',
					requestBody: { content: 'Reply in German', scope: 'project', projectId: 'project1' },
					statusCode: 201,
					responseBody: { ...preference, scope: 'project' },
				},
			],
			[{ ...preference, scope: 'project' }],
		),
	);

	harness.setupTest(
		testData(
			'should send the user ID when updating a user preference',
			{
				resource: 'aiPreference',
				operation: 'updateAiPreference',
				aiPreferenceId: preferenceId,
				content: 'Reply in German',
				userId: 'user1',
			},
			[
				{
					method: 'put',
					path: `/ai-preferences/${preferenceId}`,
					requestBody: { content: 'Reply in German', scope: 'user', userId: 'user1' },
					statusCode: 200,
					responseBody: preference,
				},
			],
			[preference],
		),
	);

	harness.setupTest(
		testData(
			'should send only the project ID for a project preference when updating a preference',
			{
				resource: 'aiPreference',
				operation: 'updateAiPreference',
				aiPreferenceId: preferenceId,
				content: 'Reply in German',
				scope: 'project',
				userId: 'user1',
				projectId: 'project1',
			},
			[
				{
					method: 'put',
					path: `/ai-preferences/${preferenceId}`,
					requestBody: { content: 'Reply in German', scope: 'project', projectId: 'project1' },
					statusCode: 200,
					responseBody: { ...preference, scope: 'project' },
				},
			],
			[{ ...preference, scope: 'project' }],
		),
	);

	harness.setupTest(
		testData(
			'should send the preference ID in the request path when retrieving a preference',
			{ resource: 'aiPreference', operation: 'getAiPreference', aiPreferenceId: preferenceId },
			[
				{
					method: 'get',
					path: `/ai-preferences/${preferenceId}`,
					statusCode: 200,
					responseBody: preference,
				},
			],
			[preference],
		),
	);

	harness.setupTest(
		testData(
			'should send the scope and project ID filters in the query',
			{
				resource: 'aiPreference',
				operation: 'listAiPreferences',
				returnAll: true,
				options: { scope: 'project', projectId: 'project1' },
			},
			[
				{
					method: 'get',
					path: '/ai-preferences?projectId=project1&scope=project',
					statusCode: 200,
					responseBody: { data: [preference], nextCursor: null },
				},
			],
			[preference],
		),
	);

	harness.setupTest(
		testData(
			'should return success when deleting a preference',
			{ resource: 'aiPreference', operation: 'deleteAiPreference', aiPreferenceId: preferenceId },
			[
				{
					method: 'delete',
					path: `/ai-preferences/${preferenceId}`,
					statusCode: 204,
					responseBody: '',
				},
			],
			[{ success: true }],
		),
	);
});
