import { setupN8nV2Harness, testData } from './helpers';

describe('N8nV2 community package operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should encode the slash of a scoped package name in the path',
			{
				resource: 'communityPackage',
				operation: 'uninstallPackage',
				name: '@scope/n8n-nodes-example',
			},
			[
				{
					method: 'delete',
					path: '/community-packages/%40scope%2Fn8n-nodes-example',
					statusCode: 204,
					responseBody: '',
				},
			],
			[{ success: true }],
		),
	);
});
