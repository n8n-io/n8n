import { setupN8nV2Harness, testData } from './helpers';

const folders = (from: number, count: number) =>
	Array.from({ length: count }, (_, index) => ({
		id: `folder${from + index}`,
		name: `Folder ${from + index}`,
	}));

describe('N8nV2 folder operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should get pages of 100 folders with skip and take until a short page when Return All is on',
			{
				resource: 'folder',
				operation: 'listFolders',
				projectId: 'project1',
				returnAll: true,
				options: { sortBy: 'name:asc' },
			},
			[
				{
					method: 'get',
					path: '/projects/project1/folders?sortBy=name%3Aasc&take=100&skip=0',
					statusCode: 200,
					responseBody: { count: 101, data: folders(0, 100) },
				},
				{
					method: 'get',
					path: '/projects/project1/folders?sortBy=name%3Aasc&take=100&skip=100',
					statusCode: 200,
					responseBody: { count: 101, data: folders(100, 1) },
				},
			],
			[...folders(0, 100), ...folders(100, 1)],
		),
	);
});
