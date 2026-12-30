import { failsWith, setupN8nV2Harness, testData } from './helpers';

const file = (name: string, status: string, conflict: boolean) => ({
	id: name,
	name,
	type: 'workflow',
	status,
	conflict,
});

describe('N8nV2 source control operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should return one item for each pending file',
			{ resource: 'sourceControl', operation: 'getSourceControlStatus' },
			[
				{
					method: 'get',
					path: '/source-control/status?direction=push',
					statusCode: 200,
					responseBody: { data: [file('first', 'created', false), file('second', 'new', false)] },
				},
			],
			[file('first', 'created', false), file('second', 'new', false)],
		),
	);

	harness.setupTest(
		failsWith(
			'The pull would overwrite local changes',
			testData(
				'should fail with a readable message when the pull has conflicts',
				{ resource: 'sourceControl', operation: 'pullSourceControl' },
				[
					{
						method: 'post',
						path: '/source-control/pull',
						statusCode: 409,
						responseBody: [file('first', 'modified', true)],
					},
				],
				[],
			),
		),
	);

	harness.setupTest(
		failsWith(
			'Invalid workflow ids: first',
			testData(
				'should fail with the reason that the server gives when it rejects the pull',
				{ resource: 'sourceControl', operation: 'pullSourceControl' },
				[
					{
						method: 'post',
						path: '/source-control/pull',
						statusCode: 400,
						responseBody: 'Invalid workflow ids: first',
					},
				],
				[],
			),
		),
	);
});
