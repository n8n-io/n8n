import { setupN8nV2Harness, testData } from './helpers';

describe('N8nV2 user operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should send the email and the role as the only item of the request list',
			{
				resource: 'user',
				operation: 'createUser',
				email: 'jane@example.com',
				options: { role: 'global:admin' },
			},
			[
				{
					method: 'post',
					path: '/users',
					requestBody: [{ email: 'jane@example.com', role: 'global:admin' }],
					statusCode: 201,
					responseBody: [{ user: { id: 'user1', email: 'jane@example.com' }, error: '' }],
				},
			],
			[{ user: { id: 'user1', email: 'jane@example.com' }, error: '' }],
		),
	);
});
